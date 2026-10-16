/**
 * Threshold-switched lazy plots: stream a min/max envelope from a CSV offset
 * index and re-read an x-window on zoom. Same index grids already use.
 *
 * See docs/plans/plan-lazy-plots-dashboards.md.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
    buildCsvRowIndex,
    csvIndexChanged,
    isCsvLikePath,
    readCsvRowBlock,
    type CsvColumnTypes,
    type CsvRowIndex
} from './csvRowIndex';
import {
    emptyRunningStats,
    pushRunningStat,
    runningMean,
    runningStd,
    scanIndexAsync,
    scanIndexSync,
    SCAN_BLOCK_ROWS,
    type RowScanner,
    type RunningStats,
    type ScanAsyncOptions
} from './csvScan';
import {
    detectEpochUnit,
    parseDatetimeValue,
    resolveXColumnMode,
    type XColumnType
} from './datetime';
import {
    decimatePlotData,
    type DecimateResult,
    type DecimationMode
} from './plotDecimate';
import {
    createPlotInfo,
    plotFileRowCount,
    plotTreeDataProvider,
    ROW_NUM_NAME,
    type PlotFileData,
    type PlotInfo,
    type PlotSettings,
    type RowItems
} from './vsplotter';

function fileSizeMb(filePath: string): number {
    try {
        return fs.statSync(filePath).size / (1024 * 1024);
    } catch {
        return 0;
    }
}

/** Coarse x sample stride (rows) for window lookup. */
export const COARSE_X_STRIDE = 1024;

/** Rows per emitted `plot-series` chunk. */
export const PLOT_SERIES_CHUNK_ROWS = 100_000;

/** Manifest format written by {@link createPlotSeriesWriter} (columnar chunks). */
export const PLOT_SERIES_VERSION = 2;

/** Rows sampled to decide whether the X column is a datetime and in which epoch unit. */
const X_PROBE_ROWS = 1000;

export type PlotLoadMode = 'eager' | 'lazy';

/** How X cells become chart values. Matches `processFileData` for that column. */
export type XAxisSpec =
    | { kind: 'number' }
    | { kind: 'datetime'; format?: string; epochUnit: 's' | 'ms' };

export type PlotColumns = { x: string; y: string[]; xAxis?: XAxisSpec };

export type CoarseXIndex = {
    rows: Uint32Array;
    x: Float64Array;
    stride: number;
};

/** Whole-file statistics for one Y series (finite values only). */
export type SeriesStats = { count: number; min: number; max: number; mean: number; std: number };

export type StreamPlotEnvelope = {
    envelope: DecimateResult;
    /** Picked source rows (envelope order). */
    rows: RowItems[];
    indices: number[];
    coarseX: CoarseXIndex;
    /** True when every finite X is >= the previous finite X (checked on every row). */
    monotonic: boolean;
    xMin: number;
    xMax: number;
    /** Per-Y statistics over the scanned rows (σ bands, reference lines, status line). */
    stats: Record<string, SeriesStats>;
};

export type PlotSeriesManifest = {
    version?: number;
    sourcePath: string;
    /** Size and mtime of the source when the series was written; `serve` re-checks them. */
    sourceSize?: number;
    sourceMtimeMs?: number;
    rowCount: number;
    chunkRows: number;
    x: string;
    y: string[];
    xAxis?: XAxisSpec;
    monotonic: boolean;
    coarse: { stride: number; rows: number[]; x: number[] };
    xMin: number;
    xMax: number;
    /** Point budget the envelope was built with (zoom answers use the same budget). */
    maxPoints?: number;
    mode?: DecimationMode;
    /** Y columns per subplot panel, so zoom answers can fill each panel. */
    subplots?: string[][];
};

/** Split `[x, ...y]` window data into the manifest's subplot panels. */
export function subplotDataFor(
    manifest: Pick<PlotSeriesManifest, 'y' | 'subplots'>,
    data: (number | null)[][]
): { data: (number | null)[][] }[] | undefined {
    if (!manifest.subplots || !manifest.subplots.length) {
        return undefined;
    }
    return manifest.subplots.map(group => ({
        data: [data[0], ...group.map(name => {
            const i = manifest.y.indexOf(name);
            return i >= 0 && data[i + 1] ? data[i + 1] : data[0].map(() => null);
        })]
    }));
}

/** Subplot Y groups of a built chart (undefined for a single panel). */
export function subplotGroupsOf(info: { subplots?: { yColumns?: string[] }[] }): string[][] | undefined {
    if (!info.subplots || !info.subplots.length) {
        return undefined;
    }
    return info.subplots.map(sp => (sp.yColumns || []).slice());
}

export function decidePlotLoadMode(
    filePath: string,
    thresholdMb: number,
    maxPoints: number
): PlotLoadMode {
    if (!(maxPoints > 0) || !filePath || !isCsvLikePath(filePath)) {
        return 'eager';
    }
    if (thresholdMb <= 0 || fileSizeMb(filePath) >= thresholdMb) {
        return 'lazy';
    }
    return 'eager';
}

/** Y cell → chart value, the way `processFileData` reads a numeric column. */
function yValue(v: unknown): number | null {
    if (v === null || v === undefined || v === '') {
        return null;
    }
    if (typeof v === 'number') {
        return Number.isNaN(v) ? null : v;
    }
    const n = Number(v);
    return Number.isNaN(n) ? null : n;
}

function finite(v: number | null): v is number {
    return v !== null && Number.isFinite(v);
}

/** X cell → chart value for `spec` (row numbers are always `ordinal + 1`). */
export function xValueFor(
    columns: PlotColumns
): (raw: unknown, ordinal: number) => number | null {
    if (columns.x === ROW_NUM_NAME) {
        return (_raw, ordinal) => ordinal + 1;
    }
    const spec = columns.xAxis;
    if (spec && spec.kind === 'datetime') {
        return raw => parseDatetimeValue(
            raw as string | number | null | undefined,
            spec.format,
            spec.epochUnit
        );
    }
    return raw => yValue(raw);
}

type Picked = { row: RowItems; x: number | null; ys: (number | null)[] };

type Extremum = { index: number; value: number; picked: Picked };

/** Receives every scanned row's chart values (used to write `plot-series/`). */
export type PlotRowSink = (ordinal: number, x: number | null, ys: (number | null)[]) => void;

export type EnvelopeOptions = {
    /** Half-open row slice. Omit to scan the whole file. */
    range?: { start: number; end: number };
    sink?: PlotRowSink;
};

type EnvelopeScan = {
    scanner: RowScanner;
    /** Feed already-converted values (chunk fallback). */
    visitValues(ordinal: number, x: number | null, ys: (number | null)[], row: () => RowItems): void;
    finish(): StreamPlotEnvelope;
};

/**
 * Bucket extrema match {@link decimatePlotData} for numeric series (first
 * finite min, first finite max, endpoints always kept).
 */
function createEnvelopeScan(
    fileRows: number,
    columns: PlotColumns,
    maxPoints: number,
    mode: DecimationMode,
    opts: EnvelopeOptions
): EnvelopeScan {
    const range = opts.range;
    const scanStart = Math.max(0, range?.start ?? 0);
    const scanEnd = Math.min(fileRows, Math.max(scanStart, range?.end ?? fileRows));
    const total = scanEnd - scanStart;
    const yNames = columns.y.filter(y => y && y !== columns.x);
    const seriesCount = Math.max(1, yNames.length);
    const keepAll = mode === 'off' || !(maxPoints > 0) || total <= maxPoints;
    const strideMode = mode === 'stride' && !keepAll;
    const buckets = keepAll || strideMode
        ? 1
        : Math.max(1, Math.floor(maxPoints / Math.max(1, 2 * seriesCount)));
    const bucketSize = Math.max(1, Math.ceil(total / buckets));
    const stride = strideMode ? Math.ceil(total / maxPoints) : 0;

    const extrema: Array<Array<{ min?: Extremum; max?: Extremum }>> = [];
    if (!keepAll && !strideMode) {
        for (let b = 0; b < buckets; b++) {
            const slots: Array<{ min?: Extremum; max?: Extremum }> = [];
            for (let s = 0; s < seriesCount; s++) {
                slots.push({});
            }
            extrema.push(slots);
        }
    }

    const fixed = new Map<number, Picked>();
    const stats = yNames.map(() => emptyRunningStats());
    const coarseRows: number[] = [];
    const coarseX: number[] = [];
    let xMin = Infinity;
    let xMax = -Infinity;
    let prevX: number | null = null;
    let monotonic = true;
    let sawX = 0;
    const toX = xValueFor(columns);

    const visitValues = (
        ordinal: number,
        x: number | null,
        ys: (number | null)[],
        rowOf: () => RowItems
    ) => {
        const local = ordinal - scanStart;
        if (finite(x)) {
            if (x < xMin) {
                xMin = x;
            }
            if (x > xMax) {
                xMax = x;
            }
            if (prevX !== null && x < prevX) {
                monotonic = false;
            }
            prevX = x;
            sawX++;
            if (!range && (ordinal === 0 || ordinal === total - 1 || ordinal % COARSE_X_STRIDE === 0)) {
                coarseRows.push(ordinal);
                coarseX.push(x);
            }
        }
        for (let s = 0; s < yNames.length; s++) {
            const v = ys[s];
            if (finite(v)) {
                pushRunningStat(stats[s], v);
            }
        }
        opts.sink?.(ordinal, x, ys);
        // `ys` may be a reused scratch array: copy it only for rows that are kept.
        if (keepAll) {
            fixed.set(ordinal, { row: rowOf(), x, ys: ys.slice() });
            return;
        }
        if (strideMode) {
            if (local % stride === 0 || local === total - 1) {
                fixed.set(ordinal, { row: rowOf(), x, ys: ys.slice() });
            }
            return;
        }
        let picked: Picked | undefined;
        if (local === 0 || local === total - 1) {
            picked = { row: rowOf(), x, ys: ys.slice() };
            fixed.set(ordinal, picked);
        }
        const b = Math.min(buckets - 1, Math.floor(local / bucketSize));
        const slots = extrema[b];
        const count = yNames.length ? ys.length : 1;
        for (let s = 0; s < count; s++) {
            const v = yNames.length ? ys[s] : x;
            if (v === null || !Number.isFinite(v)) {
                continue;
            }
            const slot = slots[s];
            const isMin = !slot.min || v < slot.min.value;
            const isMax = !slot.max || v > slot.max.value;
            if (!isMin && !isMax) {
                continue;
            }
            if (!picked) {
                picked = { row: rowOf(), x, ys: ys.slice() };
            }
            if (isMin) {
                slot.min = { index: ordinal, value: v, picked };
            }
            if (isMax) {
                slot.max = { index: ordinal, value: v, picked };
            }
        }
    };

    const scratch: (number | null)[] = new Array(yNames.length).fill(null);
    let current: RowItems = {};
    const currentRow = () => current;
    const scanner: RowScanner = {
        columns: [columns.x, ...yNames].filter(c => c && c !== ROW_NUM_NAME),
        visit(ordinal, row) {
            const x = toX(row[columns.x], ordinal);
            for (let s = 0; s < yNames.length; s++) {
                const name = yNames[s];
                scratch[s] = name === ROW_NUM_NAME ? ordinal + 1 : yValue(row[name]);
            }
            current = row;
            visitValues(ordinal, x, scratch, currentRow);
        }
    };

    const finish = (): StreamPlotEnvelope => {
        const picked = new Map<number, Picked>(fixed);
        for (const bucket of extrema) {
            for (const slot of bucket) {
                if (slot.min) {
                    picked.set(slot.min.index, slot.min.picked);
                }
                if (slot.max) {
                    picked.set(slot.max.index, slot.max.picked);
                }
            }
        }
        const indices = Array.from(picked.keys()).sort((a, b) => a - b);
        const chosen = indices.map(i => picked.get(i)!);
        const data: (number | null)[][] = [chosen.map(p => p.x)];
        if (yNames.length) {
            for (let s = 0; s < yNames.length; s++) {
                data.push(chosen.map(p => p.ys[s]));
            }
        } else {
            data.push(data[0].slice());
        }
        const envelope: DecimateResult = {
            data,
            downsampled: !keepAll && indices.length < total,
            totalPoints: range ? total : fileRows,
            drawnPoints: indices.length,
            indices
        };
        const seriesStats: Record<string, SeriesStats> = {};
        yNames.forEach((name, s) => {
            seriesStats[name] = toSeriesStats(stats[s]);
        });
        return {
            envelope,
            rows: chosen.map(p => p.row),
            indices,
            coarseX: {
                rows: Uint32Array.from(coarseRows),
                x: Float64Array.from(coarseX),
                stride: COARSE_X_STRIDE
            },
            monotonic: monotonic && sawX >= 2,
            xMin: Number.isFinite(xMin) ? xMin : 0,
            xMax: Number.isFinite(xMax) ? xMax : 0,
            stats: seriesStats
        };
    };

    return { scanner, visitValues, finish };
}

function toSeriesStats(s: RunningStats): SeriesStats {
    return {
        count: s.count,
        min: s.count ? s.min : NaN,
        max: s.count ? s.max : NaN,
        mean: runningMean(s),
        std: runningStd(s)
    };
}

/** One forward pass over the index (or `opts.range`) → envelope, coarse x, and statistics. */
export function streamPlotEnvelope(
    index: CsvRowIndex,
    columns: PlotColumns,
    maxPoints: number,
    mode: DecimationMode = 'minmax',
    opts: EnvelopeOptions | { start: number; end: number } = {}
): StreamPlotEnvelope {
    const o = normalizeEnvelopeOptions(opts);
    const scan = createEnvelopeScan(index.rowCount, columns, maxPoints, mode, o);
    scanIndexSync(index, [scan.scanner], o.range);
    return scan.finish();
}

/** {@link streamPlotEnvelope} that yields to the event loop between blocks (VS Code host). */
export async function streamPlotEnvelopeAsync(
    index: CsvRowIndex,
    columns: PlotColumns,
    maxPoints: number,
    mode: DecimationMode = 'minmax',
    opts: EnvelopeOptions & Omit<ScanAsyncOptions, 'range'> = {}
): Promise<StreamPlotEnvelope> {
    const scan = createEnvelopeScan(index.rowCount, columns, maxPoints, mode, opts);
    await scanIndexAsync(index, [scan.scanner], {
        range: opts.range,
        onProgress: opts.onProgress,
        isCancelled: opts.isCancelled
    });
    return scan.finish();
}

function normalizeEnvelopeOptions(opts: EnvelopeOptions | { start: number; end: number }): EnvelopeOptions {
    if ('start' in opts && 'end' in opts && typeof opts.start === 'number') {
        return { range: { start: opts.start, end: opts.end } };
    }
    return opts as EnvelopeOptions;
}

/** Map a zoom window to a half-open row range. Full span when x is not monotonic. */
export function rowRangeForXWindow(
    coarse: CoarseXIndex,
    rowCount: number,
    xmin: number,
    xmax: number,
    monotonic: boolean
): { start: number; end: number } {
    if (!monotonic || coarse.x.length === 0 || !(rowCount > 0)) {
        return { start: 0, end: Math.max(0, rowCount) };
    }
    const lo = Math.min(xmin, xmax);
    const hi = Math.max(xmin, xmax);
    const xs = coarse.x;
    let first = xs.length;
    let low = 0;
    let high = xs.length - 1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (xs[mid] >= lo) {
            first = mid;
            high = mid - 1;
        } else {
            low = mid + 1;
        }
    }
    let last = -1;
    low = 0;
    high = xs.length - 1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (xs[mid] <= hi) {
            last = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    // X is non-decreasing on every row, so the samples just outside the window
    // bound every row inside it. No extra padding is needed.
    const start = Math.min(rowCount, first <= 0 ? 0 : coarse.rows[first - 1]);
    const end = Math.min(rowCount, last + 1 < coarse.rows.length ? coarse.rows[last + 1] + 1 : rowCount);
    return { start, end: Math.max(start, end) };
}

/**
 * Narrow a coarse row range to the rows whose X lies in `[lo, hi]`, plus one
 * neighbour on each side so lines reach the plot edges. X is monotonic, so only
 * the two edge segments (at most two coarse strides each) are read.
 */
export function refineRangeToXWindow(
    readX: (start: number, end: number) => (number | null)[],
    range: { start: number; end: number },
    lo: number,
    hi: number,
    stride: number = COARSE_X_STRIDE
): { start: number; end: number } {
    if (range.end - range.start <= 2) {
        return range;
    }
    const edge = Math.max(1, 2 * stride);
    let start = range.start;
    const headEnd = Math.min(range.end, range.start + edge);
    const head = readX(range.start, headEnd);
    const firstIn = head.findIndex(x => x !== null && Number.isFinite(x) && x >= lo);
    if (firstIn > 0) {
        start = range.start + firstIn - 1;
    } else if (firstIn < 0 && headEnd === range.end) {
        start = Math.max(range.start, range.end - 1);
    }
    let end = range.end;
    const tailStart = Math.max(start, range.end - edge);
    const tail = readX(tailStart, range.end);
    let lastIn = -1;
    for (let i = tail.length - 1; i >= 0; i--) {
        const x = tail[i];
        if (x !== null && Number.isFinite(x) && x <= hi) {
            lastIn = i;
            break;
        }
    }
    if (lastIn >= 0 && lastIn < tail.length - 1) {
        end = tailStart + lastIn + 2;
    }
    return { start, end: Math.max(start, Math.min(range.end, end)) };
}

/** X values for rows `[start, end)` read from the index. */
export function indexXReader(index: CsvRowIndex, columns: PlotColumns): (start: number, end: number) => (number | null)[] {
    const toX = xValueFor(columns);
    return (start, end) => {
        if (end <= start) {
            return [];
        }
        const rows = readCsvRowBlock(index, start, end - start, {
            convertNumericColumns: true,
            columnsToInclude: columns.x === ROW_NUM_NAME ? [] : [columns.x]
        });
        return rows.map((row, i) => toX(row[columns.x], start + i));
    };
}

/** Row range for a zoom window: coarse lookup, then exact edges when X is monotonic. */
export function windowRowRange(
    index: CsvRowIndex,
    columns: PlotColumns,
    coarse: CoarseXIndex,
    xmin: number,
    xmax: number,
    monotonic: boolean
): { start: number; end: number } {
    const range = rowRangeForXWindow(coarse, index.rowCount, xmin, xmax, monotonic);
    if (!monotonic) {
        return range;
    }
    return refineRangeToXWindow(indexXReader(index, columns), range, Math.min(xmin, xmax), Math.max(xmin, xmax), coarse.stride);
}

/**
 * Read `[range.start, range.end)` and decimate. `maxPoints <= 0` returns every
 * sample in the range. Indices in the result are file ordinals.
 */
export function readPlotWindow(
    index: CsvRowIndex,
    columns: PlotColumns,
    range: { start: number; end: number },
    maxPoints: number,
    mode: DecimationMode = 'minmax'
): DecimateResult & { rows: RowItems[] } {
    const streamed = streamPlotEnvelope(index, columns, maxPoints, mode, { range: clampRange(index, range) });
    return { ...streamed.envelope, rows: streamed.rows };
}

/** {@link readPlotWindow} that yields between blocks. */
export async function readPlotWindowAsync(
    index: CsvRowIndex,
    columns: PlotColumns,
    range: { start: number; end: number },
    maxPoints: number,
    mode: DecimationMode = 'minmax',
    progress?: Omit<ScanAsyncOptions, 'range'>
): Promise<DecimateResult & { rows: RowItems[] }> {
    const streamed = await streamPlotEnvelopeAsync(index, columns, maxPoints, mode, {
        ...progress,
        range: clampRange(index, range)
    });
    return { ...streamed.envelope, rows: streamed.rows };
}

function clampRange(index: CsvRowIndex, range: { start: number; end: number }): { start: number; end: number } {
    const start = Math.max(0, Math.min(index.rowCount, range.start));
    return { start, end: Math.min(index.rowCount, Math.max(start, range.end)) };
}

export function plotFileDataFromRows(
    headers: string[],
    rows: RowItems[],
    columnTypes?: CsvColumnTypes
): PlotFileData {
    const head = headers.slice();
    if (!head.includes(ROW_NUM_NAME)) {
        head.unshift(ROW_NUM_NAME);
    }
    return {
        headers: head,
        rowData: rows,
        columnTypes: columnTypes ? { ...columnTypes } : undefined
    };
}

export function coarseToJson(coarse: CoarseXIndex): { stride: number; rows: number[]; x: number[] } {
    return {
        stride: coarse.stride,
        rows: Array.from(coarse.rows),
        x: Array.from(coarse.x)
    };
}

export function coarseFromJson(raw: { stride?: number; rows?: number[]; x?: number[] }): CoarseXIndex {
    const rows = raw.rows || [];
    const x = raw.x || [];
    return {
        stride: raw.stride && raw.stride > 0 ? raw.stride : COARSE_X_STRIDE,
        rows: Uint32Array.from(rows),
        x: Float64Array.from(x)
    };
}

type ColumnarChunk = { start: number; x: (number | null)[]; ys: Record<string, (number | null)[]> };

function chunkName(c: number): string {
    return String(c).padStart(4, '0') + '.json';
}

export type PlotSeriesWriter = {
    sink: PlotRowSink;
    finish(meta: {
        monotonic: boolean;
        coarseX: CoarseXIndex;
        xMin: number;
        xMax: number;
        maxPoints?: number;
        mode?: DecimationMode;
        subplots?: string[][];
        /** Full-range envelope (`[x, ...y]`) so `serve` answers "home" without a scan. */
        home?: (number | null)[][];
    }): PlotSeriesManifest;
};

/**
 * Columnar `plot-series/` chunks (`{ start, x, ys }`, chart values) written
 * while the envelope pass runs, so the source is read only once.
 */
export function createPlotSeriesWriter(
    index: CsvRowIndex,
    columns: PlotColumns,
    outDir: string,
    chunkRows: number = PLOT_SERIES_CHUNK_ROWS
): PlotSeriesWriter {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    const size = Math.max(1, chunkRows);
    const yNames = columns.y.filter(y => y && y !== columns.x);
    let current: ColumnarChunk | undefined;
    let currentIndex = -1;
    let written = 0;
    const flush = () => {
        if (current) {
            fs.writeFileSync(path.join(outDir, chunkName(currentIndex)), JSON.stringify(current), 'utf8');
            written++;
            current = undefined;
        }
    };
    const sink: PlotRowSink = (ordinal, x, ys) => {
        const c = Math.floor(ordinal / size);
        if (c !== currentIndex) {
            flush();
            currentIndex = c;
            const fresh: ColumnarChunk = { start: ordinal, x: [], ys: {} };
            for (const name of yNames) {
                fresh.ys[name] = [];
            }
            current = fresh;
        }
        const chunk = current!;
        chunk.x.push(finite(x) ? x : null);
        yNames.forEach((name, s) => {
            const v = ys[s];
            chunk.ys[name].push(finite(v) ? v : null);
        });
    };
    return {
        sink,
        finish(meta) {
            flush();
            if (written === 0) {
                fs.writeFileSync(
                    path.join(outDir, chunkName(0)),
                    JSON.stringify({ start: 0, x: [], ys: Object.fromEntries(yNames.map(n => [n, []])) }),
                    'utf8'
                );
            }
            const manifest: PlotSeriesManifest = {
                version: PLOT_SERIES_VERSION,
                sourcePath: index.file,
                sourceSize: index.size,
                sourceMtimeMs: index.mtimeMs,
                rowCount: index.rowCount,
                chunkRows: size,
                x: columns.x,
                y: yNames,
                xAxis: columns.xAxis,
                monotonic: meta.monotonic,
                coarse: coarseToJson(meta.coarseX),
                xMin: meta.xMin,
                xMax: meta.xMax,
                maxPoints: meta.maxPoints,
                mode: meta.mode,
                subplots: meta.subplots
            };
            if (meta.home) {
                fs.writeFileSync(path.join(outDir, 'home.json'), JSON.stringify(meta.home), 'utf8');
            }
            fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
            return manifest;
        }
    };
}

/** The full-range envelope written beside the manifest, if any. */
export function readPlotSeriesHome(dir: string): (number | null)[][] | undefined {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'home.json'), 'utf8'));
        return Array.isArray(parsed) && parsed.every(Array.isArray) ? parsed : undefined;
    } catch {
        return undefined;
    }
}

/** Write `plot-series/` in a separate pass (prefer {@link createPlotSeriesWriter} during the envelope pass). */
export function writePlotSeriesDir(
    index: CsvRowIndex,
    columns: PlotColumns,
    meta: { monotonic: boolean; coarseX: CoarseXIndex; xMin: number; xMax: number },
    outDir: string,
    chunkRows: number = PLOT_SERIES_CHUNK_ROWS
): PlotSeriesManifest {
    const writer = createPlotSeriesWriter(index, columns, outDir, chunkRows);
    const toX = xValueFor(columns);
    const yNames = columns.y.filter(y => y && y !== columns.x);
    scanIndexSync(index, [{
        columns: [columns.x, ...yNames].filter(c => c && c !== ROW_NUM_NAME),
        visit(ordinal, row) {
            writer.sink(
                ordinal,
                toX(row[columns.x], ordinal),
                yNames.map(name => (name === ROW_NUM_NAME ? ordinal + 1 : yValue(row[name])))
            );
        }
    }]);
    return writer.finish(meta);
}

export function readPlotSeriesManifest(dir: string): PlotSeriesManifest | undefined {
    try {
        const raw = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8');
        const parsed = JSON.parse(raw) as PlotSeriesManifest;
        if (!parsed || typeof parsed.rowCount !== 'number') {
            return undefined;
        }
        return parsed;
    } catch {
        return undefined;
    }
}

/**
 * True when `index` (re-opened from `manifest.sourcePath`) is the file the
 * series was written from. A rewritten or truncated source must not be read
 * with the manifest's row ranges.
 */
export function manifestMatchesIndex(manifest: PlotSeriesManifest, index: CsvRowIndex): boolean {
    if (index.rowCount !== manifest.rowCount) {
        return false;
    }
    if (typeof manifest.sourceSize === 'number' && manifest.sourceSize !== index.size) {
        return false;
    }
    if (typeof manifest.sourceMtimeMs === 'number' && manifest.sourceMtimeMs !== index.mtimeMs) {
        return false;
    }
    return true;
}

/** X values for rows `[start, end)` read from `plot-series` chunks. */
export function chunkXReader(dir: string, manifest: PlotSeriesManifest): (start: number, end: number) => (number | null)[] {
    const size = Math.max(1, manifest.chunkRows);
    const columns: PlotColumns = { x: manifest.x, y: manifest.y, xAxis: manifest.xAxis };
    const toX = xValueFor(columns);
    return (start, end) => {
        const out: (number | null)[] = [];
        for (let c = Math.floor(start / size); end > start && c <= Math.floor((end - 1) / size); c++) {
            const file = path.join(dir, chunkName(c));
            if (!fs.existsSync(file)) {
                continue;
            }
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ColumnarChunk> & { rows?: RowItems[] };
            const base = parsed.start ?? c * size;
            const n = Array.isArray(parsed.x) ? parsed.x.length : (parsed.rows || []).length;
            for (let i = 0; i < n; i++) {
                const ordinal = base + i;
                if (ordinal >= start && ordinal < end) {
                    out.push(Array.isArray(parsed.x)
                        ? parsed.x[i]
                        : toX((parsed.rows || [])[i][manifest.x], ordinal));
                }
            }
        }
        return out;
    };
}

/** Decimate a row range from `plot-series` chunks (CSV fallback), one chunk in memory at a time. */
export function readPlotWindowFromChunks(
    dir: string,
    manifest: PlotSeriesManifest,
    range: { start: number; end: number },
    maxPoints: number,
    mode: DecimationMode = 'minmax'
): { envelope: DecimateResult } {
    const start = Math.max(0, range.start);
    const end = Math.min(manifest.rowCount, Math.max(start, range.end));
    const columns: PlotColumns = { x: manifest.x, y: manifest.y, xAxis: manifest.xAxis };
    const scan = createEnvelopeScan(manifest.rowCount, columns, maxPoints, mode, { range: { start, end } });
    const size = Math.max(1, manifest.chunkRows);
    const yNames = columns.y.filter(y => y && y !== columns.x);
    if (end > start) {
        for (let c = Math.floor(start / size); c <= Math.floor((end - 1) / size); c++) {
            const file = path.join(dir, chunkName(c));
            if (!fs.existsSync(file)) {
                continue;
            }
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ColumnarChunk> & { rows?: RowItems[] };
            const base = parsed.start ?? c * size;
            if (Array.isArray(parsed.x)) {
                const xs = parsed.x;
                for (let i = 0; i < xs.length; i++) {
                    const ordinal = base + i;
                    if (ordinal < start || ordinal >= end) {
                        continue;
                    }
                    const ys = yNames.map(n => (parsed.ys && parsed.ys[n] ? parsed.ys[n][i] ?? null : null));
                    scan.visitValues(ordinal, xs[i], ys, () => {
                        const row: RowItems = { [ROW_NUM_NAME]: ordinal + 1, [columns.x]: xs[i] };
                        yNames.forEach((n, s) => {
                            row[n] = ys[s];
                        });
                        return row;
                    });
                }
            } else {
                // Version 1 chunks: `{ start, rows }` of raw row objects.
                const rows = parsed.rows || [];
                for (let i = 0; i < rows.length; i++) {
                    const ordinal = base + i;
                    if (ordinal < start || ordinal >= end) {
                        continue;
                    }
                    scan.scanner.visit(ordinal, rows[i]);
                }
            }
        }
    }
    return { envelope: scan.finish().envelope };
}

/** Preview rows for a dashboard table without retaining the rest of the file. */
export function readPreviewPlotFileData(
    index: CsvRowIndex,
    maxRows: number,
    columnsToInclude?: string[]
): { data: PlotFileData; totalRows: number; truncated: boolean } {
    const totalRows = index.rowCount;
    const n = maxRows > 0 ? Math.min(maxRows, totalRows) : totalRows;
    const rows = n > 0
        ? readCsvRowBlock(index, 0, n, {
            convertNumericColumns: true,
            columnsToInclude
        })
        : [];
    return {
        data: plotFileDataFromRows(index.headers, rows, index.columnTypes),
        totalRows,
        truncated: maxRows > 0 && totalRows > maxRows
    };
}

export function openCsvIndex(filePath: string, delimiter?: string): CsvRowIndex {
    const delim = delimiter && delimiter !== 'auto' ? delimiter : undefined;
    return buildCsvRowIndex(filePath, { delimiter: delim, inferColumnTypes: true });
}

/** True when a lazy chart should switch (index built, more points than the budget). */
export function lazyPlotWorthIndexing(index: CsvRowIndex, maxPoints: number): boolean {
    return maxPoints > 0 && index.rowCount > maxPoints;
}

/**
 * True when every plotted name is a CSV header (or the row-number column).
 * Formula ids are not in the file, so the caller should parse the whole file
 * and evaluate them. Lazy loading is an optimization, not a requirement.
 */
export function plotUsesSourceColumns(index: CsvRowIndex, columns: PlotColumns): boolean {
    const known = new Set(index.headers);
    known.add(ROW_NUM_NAME);
    return [columns.x, ...columns.y].every(c => !c || known.has(c));
}

/** Plot settings fields that decide whether a plot can stream from the index. */
export type LazyPlotSettingsLike = {
    x: string;
    y: string[];
    xColumnType?: XColumnType;
    datetimeFormat?: string;
    plotComputedColumns?: Record<string, unknown>;
    decor?: {
        sigmaBounds?: unknown;
        referenceLines?: unknown;
        annotations?: unknown;
        limits?: unknown;
    };
};

export type LazyPlotPlan =
    | { ok: true; columns: PlotColumns; xColumnType: 'datetime' | 'number' }
    | { ok: false; reason: string };

function asArray(v: unknown): Record<string, unknown>[] {
    if (v === undefined || v === null) {
        return [];
    }
    return (Array.isArray(v) ? v : [v]).filter(
        (item): item is Record<string, unknown> => !!item && typeof item === 'object'
    );
}

/**
 * Decide whether a plot can use the offset index. Lazy reads keep the chart
 * identical to a full parse only when every value converts row by row: numeric
 * Y columns, a numeric or datetime X, and decorations that need nothing but
 * whole-file min/max/mean/σ. Anything else (enum text, computed columns,
 * rolling σ, median lines, expression annotations) is parsed in full.
 */
export function planLazyPlot(
    index: CsvRowIndex,
    settings: LazyPlotSettingsLike,
    opts: { datetimeColumnsEnabled: boolean; decimationMode: DecimationMode }
): LazyPlotPlan {
    if (settings.plotComputedColumns && Object.keys(settings.plotComputedColumns).length) {
        return { ok: false, reason: 'computed columns' };
    }
    const columns: PlotColumns = { x: settings.x || ROW_NUM_NAME, y: (settings.y || []).slice() };
    if (!plotUsesSourceColumns(index, columns)) {
        return { ok: false, reason: 'a plotted column is not in the file' };
    }
    const types = index.columnTypes || {};
    for (const y of columns.y) {
        if (y && y !== ROW_NUM_NAME && y !== columns.x && types[y] !== 'number') {
            return { ok: false, reason: `${y} is not numeric` };
        }
    }
    let xColumnType: 'datetime' | 'number' = 'number';
    if (columns.x !== ROW_NUM_NAME) {
        const sample = readCsvRowBlock(index, 0, Math.min(X_PROBE_ROWS, index.rowCount), {
            convertNumericColumns: true,
            columnsToInclude: [columns.x]
        }).map(r => r[columns.x] as string | number | null);
        const resolved = resolveXColumnMode(
            { x: columns.x, xColumnType: settings.xColumnType, datetimeFormat: settings.datetimeFormat },
            opts.datetimeColumnsEnabled,
            sample
        );
        if (resolved === 'datetime') {
            xColumnType = 'datetime';
            columns.xAxis = {
                kind: 'datetime',
                format: settings.datetimeFormat,
                epochUnit: detectEpochUnit(sample)
            };
        } else if (resolved === 'text' || types[columns.x] !== 'number') {
            return { ok: false, reason: `${columns.x} is not numeric` };
        } else {
            columns.xAxis = { kind: 'number' };
        }
    } else {
        columns.xAxis = { kind: 'number' };
    }
    const decor = settings.decor;
    if (decor) {
        if (typeof decor.annotations === 'string') {
            return { ok: false, reason: 'expression annotations' };
        }
        if (asArray(decor.sigmaBounds).some(b => b.window !== undefined)) {
            return { ok: false, reason: 'rolling σ bands' };
        }
        if (asArray(decor.referenceLines).some(l => !Number.isFinite(l.value as number) && l.stat === 'median')) {
            return { ok: false, reason: 'median reference lines' };
        }
        if (opts.decimationMode === 'stride' && (decor.limits !== undefined || decor.referenceLines !== undefined)) {
            return { ok: false, reason: 'stride decimation drops the extremes limits need' };
        }
    }
    return { ok: true, columns, xColumnType };
}

/**
 * Settings for `createPlotInfo` over envelope rows: pins the X mode the
 * stream used, and turns whole-file reference-line stats into constants.
 */
export function lazyPlotSettings<T extends LazyPlotSettingsLike>(
    settings: T,
    plan: Extract<LazyPlotPlan, { ok: true }>,
    stats: Record<string, SeriesStats>
): T {
    // Keep the prototype (PlotSettings is a class) while changing a few fields.
    const next = Object.assign(Object.create(Object.getPrototypeOf(settings)), settings) as T;
    if (!settings.xColumnType || settings.xColumnType === 'auto') {
        next.xColumnType = plan.xColumnType;
    }
    const lines = settings.decor?.referenceLines;
    if (lines !== undefined) {
        const defaultCol = plan.columns.y.filter(y => y !== plan.columns.x)[0];
        const mapped = asArray(lines).map(line => {
            if (Number.isFinite(line.value as number)) {
                return line;
            }
            const col = typeof line.column === 'string' && line.column ? line.column : defaultCol;
            const st = col ? stats[col] : undefined;
            const stat = typeof line.stat === 'string' ? line.stat : 'max';
            const value = st ? (stat === 'min' ? st.min : stat === 'mean' ? st.mean : st.max) : NaN;
            return Number.isFinite(value) ? { ...line, value } : line;
        });
        next.decor = { ...settings.decor, referenceLines: Array.isArray(lines) ? mapped : mapped[0] };
    }
    return next;
}

type BandLike = {
    mode?: string;
    series?: string;
    k?: number;
    center?: unknown;
    lower?: unknown;
    upper?: unknown;
    half?: unknown;
};

/**
 * Replace σ bands computed from envelope rows with whole-file μ and σ. Bands
 * carry their column and k, so each is rebuilt in place.
 */
export function applyWholeFileSigma(
    decor: { bands?: BandLike[] } | undefined,
    stats: Record<string, SeriesStats>,
    defaultColumn?: string
): void {
    if (!decor || !decor.bands) {
        return;
    }
    for (const band of decor.bands) {
        const col = band.series || defaultColumn;
        const st = col ? stats[col] : undefined;
        const k = typeof band.k === 'number' && band.k > 0 ? band.k : 2;
        if (!st || !Number.isFinite(st.mean) || !Number.isFinite(st.std)) {
            continue;
        }
        if (band.mode === 'series') {
            if (typeof band.half === 'number') {
                band.half = k * st.std;
            }
        } else if (typeof band.center === 'number') {
            band.center = st.mean;
            band.lower = st.mean - k * st.std;
            band.upper = st.mean + k * st.std;
        }
    }
}

/**
 * Build the chart from streamed envelope rows so it matches a full parse:
 * pinned X mode, whole-file reference lines and σ bands. The user's own
 * settings stay on the result (they are what Save and the plot tree persist).
 */
export async function plotInfoFromEnvelope(
    file: string,
    settings: PlotSettings,
    enumerateStrings: boolean,
    index: CsvRowIndex,
    plan: Extract<LazyPlotPlan, { ok: true }>,
    streamed: Pick<StreamPlotEnvelope, 'rows' | 'stats'>,
    opts: { skipTreeAdd?: boolean } = {}
): Promise<PlotInfo> {
    const effective = lazyPlotSettings(settings, plan, streamed.stats);
    const info = await createPlotInfo(
        file,
        effective,
        enumerateStrings,
        plotFileDataFromRows(index.headers, streamed.rows, index.columnTypes),
        { allowPrompt: false },
        true
    );
    applyWholeFileSigma(
        info.decor as { bands?: BandLike[] } | undefined,
        streamed.stats,
        plan.columns.y.filter(y => y !== plan.columns.x)[0]
    );
    info.settings = settings;
    info.rowCount = index.rowCount;
    if (!opts.skipTreeAdd) {
        plotTreeDataProvider.addItem(file, settings);
    }
    return info;
}

export function envelopeRowCount(data: PlotFileData): number {
    return plotFileRowCount(data);
}

function csvEscape(value: unknown, delimiter: string): string {
    if (value === null || value === undefined) {
        return '';
    }
    const s = String(value);
    if (s.includes(delimiter) || s.includes('"') || s.includes('\n') || s.includes('\r')) {
        return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
}

/**
 * Stream plotted columns for rows whose X lies in `[xRange.lo, xRange.hi]` as
 * CSV (the visible window, not the padded row range). Returns rows written.
 */
export async function writePlotWindowCsv(
    index: CsvRowIndex,
    columns: PlotColumns,
    range: { start: number; end: number },
    write: (chunk: string) => void | Promise<void>,
    opts: {
        headers: string[];
        delimiter?: string;
        bom?: boolean;
        xRange?: { lo: number; hi: number };
        formatX?: (x: number) => string;
        isStale?: () => boolean;
    }
): Promise<number> {
    const delimiter = opts.delimiter && opts.delimiter !== 'auto' ? opts.delimiter : ',';
    const { start, end } = clampRange(index, range);
    const yNames = columns.y.filter(y => y && y !== columns.x);
    const toX = xValueFor(columns);
    let out = opts.bom ? '﻿' : '';
    out += opts.headers.map(h => csvEscape(h, delimiter)).join(delimiter) + '\r\n';
    await write(out);
    let written = 0;
    const physical = [columns.x, ...yNames].filter(n => n !== ROW_NUM_NAME);
    for (let at = start; at < end; at += SCAN_BLOCK_ROWS) {
        if (opts.isStale?.()) {
            throw new Error('The chart was reloaded while saving; the export was stopped.');
        }
        const rows = readCsvRowBlock(index, at, Math.min(SCAN_BLOCK_ROWS, end - at), {
            convertNumericColumns: true,
            columnsToInclude: physical.length ? physical : undefined
        });
        let chunk = '';
        for (let i = 0; i < rows.length; i++) {
            const ordinal = at + i;
            const x = toX(rows[i][columns.x], ordinal);
            if (opts.xRange && (!finite(x) || x < opts.xRange.lo || x > opts.xRange.hi)) {
                continue;
            }
            const xCell = finite(x) && opts.formatX ? opts.formatX(x) : (columns.x === ROW_NUM_NAME ? ordinal + 1 : rows[i][columns.x]);
            const cells = [csvEscape(xCell, delimiter)];
            for (const name of yNames) {
                cells.push(csvEscape(name === ROW_NUM_NAME ? ordinal + 1 : rows[i][name], delimiter));
            }
            chunk += cells.join(delimiter) + '\r\n';
            written++;
        }
        if (chunk) {
            await write(chunk);
        }
        await new Promise<void>(resolve => setImmediate(resolve));
    }
    return written;
}

/** Short stable id for a directory name (sanitized names collide; hashes do not). */
export function stableDirKey(label: string, identity: string): string {
    const safe = label.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 40) || 'series';
    const hash = crypto.createHash('sha1').update(identity).digest('hex').slice(0, 12);
    return `${safe}-${hash}`;
}

/** True when the CSV behind `index` was modified after it was indexed. */
export function lazyIndexIsStale(index: CsvRowIndex): boolean {
    return csvIndexChanged(index);
}
