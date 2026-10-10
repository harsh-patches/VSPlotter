/**
 * Threshold-switched lazy plots: stream a min/max envelope from a CSV offset
 * index and re-read an x-window on zoom. Same index grids already use.
 *
 * See docs/plans/plan-lazy-plots-dashboards.md.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
    buildCsvRowIndex,
    isCsvLikePath,
    readCsvRowBlock,
    type CsvColumnTypes,
    type CsvRowIndex
} from './csvRowIndex';
import {
    decimatePlotData,
    type DecimateResult,
    type DecimationMode
} from './plotDecimate';
import {
    plotFileRowCount,
    ROW_NUM_NAME,
    type PlotFileData,
    type RowItems
} from './vsplotter';

function fileSizeMb(filePath: string): number {
    try {
        return fs.statSync(filePath).size / (1024 * 1024);
    } catch {
        return 0;
    }
}

/** Coarse x sample stride (rows). Window lookup expands by one stride. */
export const COARSE_X_STRIDE = 1024;

/** Rows per emitted `plot-series` chunk. */
export const PLOT_SERIES_CHUNK_ROWS = 100_000;

const SCAN_BLOCK = 8192;

export type PlotLoadMode = 'eager' | 'lazy';

export type PlotColumns = { x: string; y: string[] };

export type CoarseXIndex = {
    rows: Uint32Array;
    x: Float64Array;
    stride: number;
};

export type StreamPlotEnvelope = {
    envelope: DecimateResult;
    /** Picked source rows (envelope order). Empty when the caller must not retain rows. */
    rows: RowItems[];
    indices: number[];
    coarseX: CoarseXIndex;
    monotonic: boolean;
    xMin: number;
    xMax: number;
};

export type PlotSeriesManifest = {
    sourcePath: string;
    rowCount: number;
    chunkRows: number;
    x: string;
    y: string[];
    monotonic: boolean;
    coarse: { stride: number; rows: number[]; x: number[] };
    xMin: number;
    xMax: number;
};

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

function finiteNum(v: unknown): number | null {
    if (typeof v === 'number' && Number.isFinite(v)) {
        return v;
    }
    if (typeof v === 'string' && v.trim() !== '') {
        const n = Number(v);
        if (Number.isFinite(n)) {
            return n;
        }
        const parsed = Date.parse(v);
        if (Number.isFinite(parsed)) {
            return parsed / 1000;
        }
    }
    return null;
}

function cell(row: RowItems, header: string, ordinal: number): string | number | null {
    if (header === ROW_NUM_NAME) {
        return ordinal + 1;
    }
    const v = row[header];
    return v === undefined ? null : v;
}

function copyRow(row: RowItems, columns: string[], ordinal: number): RowItems {
    const out: RowItems = {};
    out[ROW_NUM_NAME] = ordinal + 1;
    for (const h of columns) {
        if (h === ROW_NUM_NAME) {
            continue;
        }
        out[h] = cell(row, h, ordinal);
    }
    return out;
}

type Extremum = { index: number; value: number; row: RowItems };

function forEachBlock(
    index: CsvRowIndex,
    start: number,
    end: number,
    columns: string[],
    visit: (ordinal: number, row: RowItems) => void
): void {
    const cols = columns.filter(c => c !== ROW_NUM_NAME);
    for (let at = start; at < end; at += SCAN_BLOCK) {
        const limit = Math.min(SCAN_BLOCK, end - at);
        const rows = readCsvRowBlock(index, at, limit, {
            convertNumericColumns: true,
            columnsToInclude: cols.length ? cols : undefined
        });
        for (let i = 0; i < rows.length; i++) {
            visit(at + i, rows[i]);
        }
    }
}

/**
 * One forward pass. Bucket extrema match {@link decimatePlotData} for numeric
 * series (first finite min, first finite max, endpoints always kept).
 */
export function streamPlotEnvelope(
    index: CsvRowIndex,
    columns: PlotColumns,
    maxPoints: number,
    mode: DecimationMode = 'minmax',
    /** Half-open row slice. Omit to scan the whole file. */
    range?: { start: number; end: number }
): StreamPlotEnvelope {
    const fileRows = index.rowCount;
    const scanStart = Math.max(0, range?.start ?? 0);
    const scanEnd = Math.min(fileRows, Math.max(scanStart, range?.end ?? fileRows));
    const total = scanEnd - scanStart;
    const yNames = columns.y.filter(y => y && y !== columns.x);
    const yCount = Math.max(1, yNames.length);
    const keepAll = mode === 'off' || !(maxPoints > 0) || total <= maxPoints;
    const strideMode = mode === 'stride' && !keepAll;
    const ySeriesForBuckets = Math.max(1, yNames.length || 1);
    const buckets = keepAll || strideMode
        ? 1
        : Math.max(1, Math.floor(maxPoints / Math.max(1, 2 * ySeriesForBuckets)));
    const bucketSize = Math.max(1, Math.ceil(total / buckets));
    const stride = strideMode ? Math.ceil(total / maxPoints) : 0;

    const extrema: Array<Array<{ min?: Extremum; max?: Extremum }>> = [];
    if (!keepAll && !strideMode) {
        for (let b = 0; b < buckets; b++) {
            const row: Array<{ min?: Extremum; max?: Extremum }> = [];
            for (let s = 0; s < yCount; s++) {
                row.push({});
            }
            extrema.push(row);
        }
    }

    const strideSnaps = new Map<number, RowItems>();
    const allRows: RowItems[] = keepAll ? [] : [];
    const colList = [columns.x, ...yNames];
    const coarseRows: number[] = [];
    const coarseX: number[] = [];
    let xMin = Infinity;
    let xMax = -Infinity;
    let prevCoarse: number | null = null;
    let monotonic = true;
    let sawCoarse = 0;

    const rememberCoarse = (ordinal: number, xNum: number | null) => {
        const take = ordinal === 0 || ordinal === total - 1 || ordinal % COARSE_X_STRIDE === 0;
        if (!take || xNum === null) {
            return;
        }
        coarseRows.push(ordinal);
        coarseX.push(xNum);
        if (prevCoarse !== null && xNum < prevCoarse) {
            monotonic = false;
        }
        prevCoarse = xNum;
        sawCoarse++;
    };

    forEachBlock(index, scanStart, scanEnd, colList, (ordinal, row) => {
        const local = ordinal - scanStart;
        const snap = copyRow(row, colList, ordinal);
        const xNum = finiteNum(cell(snap, columns.x, ordinal));
        if (xNum !== null) {
            if (xNum < xMin) {
                xMin = xNum;
            }
            if (xNum > xMax) {
                xMax = xNum;
            }
        }
        if (!range) {
            rememberCoarse(ordinal, xNum);
        }
        if (keepAll) {
            allRows.push(snap);
            return;
        }
        if (strideMode) {
            if (local % stride === 0 || local === total - 1) {
                strideSnaps.set(ordinal, snap);
            }
            return;
        }
        if (local === 0 || local === total - 1) {
            strideSnaps.set(ordinal, snap);
        }
        const b = Math.min(buckets - 1, Math.floor(local / bucketSize));
        const seriesNames = yNames.length ? yNames : [columns.x];
        for (let s = 0; s < seriesNames.length; s++) {
            const v = finiteNum(cell(snap, seriesNames[s], ordinal));
            if (v === null) {
                continue;
            }
            const slot = extrema[b][s];
            if (!slot.min || v < slot.min.value) {
                slot.min = { index: ordinal, value: v, row: snap };
            }
            if (!slot.max || v > slot.max.value) {
                slot.max = { index: ordinal, value: v, row: snap };
            }
        }
    });

    if (sawCoarse < 2) {
        monotonic = false;
    }

    const picked = new Map<number, RowItems>();
    if (keepAll) {
        for (let i = 0; i < allRows.length; i++) {
            picked.set(i, allRows[i]);
        }
    } else if (strideMode) {
        for (const [i, row] of strideSnaps) {
            picked.set(i, row);
        }
    } else {
        for (const [i, row] of strideSnaps) {
            picked.set(i, row);
        }
        for (const bucket of extrema) {
            for (const slot of bucket) {
                if (slot.min) {
                    picked.set(slot.min.index, slot.min.row);
                }
                if (slot.max) {
                    picked.set(slot.max.index, slot.max.row);
                }
            }
        }
        if (total > 0 && !picked.has(0)) {
            /* endpoint snap is recorded in the scan */
        }
    }

    const indices = Array.from(picked.keys()).sort((a, b) => a - b);
    const rows = indices.map(i => picked.get(i)!);
    const aligned = rowsToAligned(rows, columns);
    const envelope = decimatePlotData(aligned, keepAll ? 0 : Number.MAX_SAFE_INTEGER, 'off');
    envelope.downsampled = !keepAll && indices.length < total;
    envelope.totalPoints = range ? total : fileRows;
    envelope.drawnPoints = aligned[0]?.length ?? 0;
    envelope.indices = indices;

    const coarse: CoarseXIndex = {
        rows: Uint32Array.from(coarseRows),
        x: Float64Array.from(coarseX),
        stride: COARSE_X_STRIDE
    };
    return {
        envelope,
        rows,
        indices,
        coarseX: coarse,
        monotonic,
        xMin: Number.isFinite(xMin) ? xMin : 0,
        xMax: Number.isFinite(xMax) ? xMax : 0
    };
}

function rowsToAligned(rows: RowItems[], columns: PlotColumns): (number | null)[][] {
    const yNames = columns.y.filter(y => y && y !== columns.x);
    const names = [columns.x, ...(yNames.length ? yNames : [])];
    const cols: (number | null)[][] = names.map(() => new Array(rows.length));
    for (let i = 0; i < rows.length; i++) {
        const ordinal = typeof rows[i][ROW_NUM_NAME] === 'number'
            ? (rows[i][ROW_NUM_NAME] as number) - 1
            : i;
        for (let c = 0; c < names.length; c++) {
            cols[c][i] = finiteNum(cell(rows[i], names[c], ordinal));
        }
    }
    if (cols.length === 1) {
        cols.push(cols[0].slice());
    }
    return cols;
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
    const stride = Math.max(1, coarse.stride || COARSE_X_STRIDE);
    let start = first <= 0 ? 0 : coarse.rows[Math.max(0, first - 1)];
    let end = last < 0
        ? 0
        : (last + 1 < coarse.rows.length ? coarse.rows[last + 1] + 1 : rowCount);
    start = Math.max(0, start - stride);
    end = Math.min(rowCount, end + stride);
    if (end < start) {
        end = start;
    }
    return { start, end };
}

/**
 * Read `[range.start, range.end)` and decimate. `maxPoints <= 0` returns every
 * sample in the range (export). Indices in the result are relative to the slice.
 */
export function readPlotWindow(
    index: CsvRowIndex,
    columns: PlotColumns,
    range: { start: number; end: number },
    maxPoints: number,
    mode: DecimationMode = 'minmax'
): DecimateResult & { rows: RowItems[] } {
    const start = Math.max(0, range.start);
    const end = Math.min(index.rowCount, Math.max(start, range.end));
    const sliceCount = end - start;
    if (sliceCount <= 0) {
        const empty = decimatePlotData([[], []], maxPoints, mode);
        return { ...empty, rows: [] };
    }
    const streamed = streamPlotEnvelope(index, columns, maxPoints, mode, { start, end });
    return { ...streamed.envelope, rows: streamed.rows };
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

export function writePlotSeriesDir(
    index: CsvRowIndex,
    columns: PlotColumns,
    meta: { monotonic: boolean; coarseX: CoarseXIndex; xMin: number; xMax: number },
    outDir: string,
    chunkRows: number = PLOT_SERIES_CHUNK_ROWS
): PlotSeriesManifest {
    fs.mkdirSync(outDir, { recursive: true });
    const size = Math.max(1, chunkRows);
    const yNames = columns.y.filter(y => y && y !== columns.x);
    const colList = [columns.x, ...yNames];
    const chunkCount = Math.max(1, Math.ceil(index.rowCount / size));
    for (let c = 0; c < chunkCount; c++) {
        const start = c * size;
        const block = readCsvRowBlock(index, start, size, {
            convertNumericColumns: true,
            columnsToInclude: colList.filter(h => h !== ROW_NUM_NAME)
        });
        const rows = block.map((row, i) => copyRow(row, colList, start + i));
        const name = String(c).padStart(4, '0') + '.json';
        fs.writeFileSync(
            path.join(outDir, name),
            JSON.stringify({ start, rows }),
            'utf8'
        );
    }
    const manifest: PlotSeriesManifest = {
        sourcePath: index.file,
        rowCount: index.rowCount,
        chunkRows: size,
        x: columns.x,
        y: yNames,
        monotonic: meta.monotonic,
        coarse: coarseToJson(meta.coarseX),
        xMin: meta.xMin,
        xMax: meta.xMax
    };
    fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
    return manifest;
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

/** Decimate a row range from `plot-series` chunks (CSV fallback). */
export function readPlotWindowFromChunks(
    dir: string,
    manifest: PlotSeriesManifest,
    range: { start: number; end: number },
    maxPoints: number,
    mode: DecimationMode = 'minmax'
): { rows: RowItems[]; envelope: DecimateResult } {
    const start = Math.max(0, range.start);
    const end = Math.min(manifest.rowCount, Math.max(start, range.end));
    const columns: PlotColumns = { x: manifest.x, y: manifest.y };
    const rows: RowItems[] = [];
    if (end <= start) {
        const empty = decimatePlotData([[], []], maxPoints, mode);
        return { rows: [], envelope: empty };
    }
    const size = Math.max(1, manifest.chunkRows);
    const firstChunk = Math.floor(start / size);
    const lastChunk = Math.floor((end - 1) / size);
    for (let c = firstChunk; c <= lastChunk; c++) {
        const name = String(c).padStart(4, '0') + '.json';
        const file = path.join(dir, name);
        if (!fs.existsSync(file)) {
            continue;
        }
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { start?: number; rows?: RowItems[] };
        const base = parsed.start ?? c * size;
        const chunkRows = parsed.rows || [];
        for (let i = 0; i < chunkRows.length; i++) {
            const ordinal = base + i;
            if (ordinal >= start && ordinal < end) {
                rows.push(chunkRows[i]);
            }
        }
    }
    const aligned = rowsToAligned(rows, columns);
    const ds = decimatePlotData(aligned, maxPoints, mode);
    const kept = ds.indices ? ds.indices.map(i => rows[i]).filter(Boolean) : rows;
    return { rows: kept, envelope: ds };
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

export function assertPlotColumns(index: CsvRowIndex, columns: PlotColumns): void {
    const known = new Set(index.headers);
    known.add(ROW_NUM_NAME);
    const missing = [columns.x, ...columns.y].filter(c => c && !known.has(c));
    if (missing.length) {
        throw new Error(
            `Cannot lazy-plot missing column(s): ${missing.join(', ')}. ` +
            'Computed formula columns are skipped on large CSV plots — plot the source columns, ' +
            'or open the file below vsplotter.largeFiles.lazyGridThresholdMb.'
        );
    }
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

/** Stream plotted columns in a row range as CSV. Returns the number of data rows written. */
export function writePlotWindowCsv(
    index: CsvRowIndex,
    columns: PlotColumns,
    range: { start: number; end: number },
    write: (chunk: string) => void,
    opts: { headers: string[]; delimiter?: string; bom?: boolean } 
): number {
    const delimiter = opts.delimiter && opts.delimiter !== 'auto' ? opts.delimiter : ',';
    const start = Math.max(0, range.start);
    const end = Math.min(index.rowCount, Math.max(start, range.end));
    const yNames = columns.y.filter(y => y && y !== columns.x);
    const names = [columns.x, ...yNames];
    let out = opts.bom ? '\uFEFF' : '';
    out += opts.headers.map(h => csvEscape(h, delimiter)).join(delimiter) + '\r\n';
    write(out);
    let written = 0;
    const physical = names.filter(n => n !== ROW_NUM_NAME);
    for (let at = start; at < end; at += SCAN_BLOCK) {
        const rows = readCsvRowBlock(index, at, Math.min(SCAN_BLOCK, end - at), {
            convertNumericColumns: true,
            columnsToInclude: physical.length ? physical : undefined
        });
        let chunk = '';
        for (let i = 0; i < rows.length; i++) {
            const ordinal = at + i;
            const cells = names.map(name => csvEscape(cell(rows[i], name, ordinal), delimiter));
            chunk += cells.join(delimiter) + '\r\n';
            written++;
        }
        if (chunk) {
            write(chunk);
        }
    }
    return written;
}
