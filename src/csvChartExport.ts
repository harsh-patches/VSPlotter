/**
 * Host-side chart CSV export: slice full PlotInfo by the live x-window (no decimation)
 * and serialize RFC 4180 CSV. Used by IDE Copy/Save so exports match source resolution
 * even when the webview only holds a decimated draw buffer.
 */
import { sliceAlignedByX } from './plotDecimate';
import {
    PLOT_COMPUTED_ID_PREFIX,
    type EnumAxisConfig,
    type EnumMap,
    type PlotInfo
} from './vsplotter';

export const CSV_CHUNK_ROWS = 5000;
export const CSV_COPY_CONFIRM_ROWS = 50000;
export const CSV_COPY_MAX_ROWS = 200000;

const CRLF = '\r\n';
const BOM = '\uFEFF';

export type ChartCsvSerializeOptions = {
    delimiter?: string;
    bom?: boolean;
    chunkRows?: number;
};

export type AssembledChartCsv = {
    headers: string[];
    rows: (string | number)[][];
    delimiter: string;
    basename: string;
    /** Source series length before window filter (for diagnostics). */
    sourceRowCount: number;
};

function isEmptyCell(value: unknown): boolean {
    if (value === null || value === undefined) {
        return true;
    }
    if (typeof value === 'number' && Number.isNaN(value)) {
        return true;
    }
    return false;
}

/** RFC 4180 quoting. null / undefined / NaN → empty field. */
export function escapeCsvValue(value: unknown, delimiter: string = ','): string {
    const delim = delimiter === null || delimiter === undefined || delimiter === '' ? ',' : String(delimiter);
    if (isEmptyCell(value)) {
        return '';
    }
    const s = String(value);
    const needsQuote =
        s.indexOf(delim) !== -1 ||
        s.indexOf('"') !== -1 ||
        s.indexOf('\n') !== -1 ||
        s.indexOf('\r') !== -1 ||
        s !== s.trim();
    if (!needsQuote) {
        return s;
    }
    return '"' + s.replace(/"/g, '""') + '"';
}

export function serializeCsvRows(
    rows: ReadonlyArray<ReadonlyArray<unknown>>,
    options: ChartCsvSerializeOptions = {}
): string {
    const delimiter =
        options.delimiter === null || options.delimiter === undefined || options.delimiter === ''
            ? ','
            : String(options.delimiter);
    const bom = !!options.bom;
    if (!rows || !rows.length) {
        return bom ? BOM : '';
    }
    const lines: string[] = [];
    for (const row of rows) {
        const cells: string[] = [];
        const r = row || [];
        for (let j = 0; j < r.length; j++) {
            cells.push(escapeCsvValue(r[j], delimiter));
        }
        lines.push(cells.join(delimiter));
    }
    return (bom ? BOM : '') + lines.join(CRLF) + CRLF;
}

/**
 * Yield ~chunkRows data-row strings. Headers appear in the first chunk only.
 * A zero-row table still yields a header line.
 */
export function* csvChunks(
    headers: ReadonlyArray<unknown>,
    rowIterable: Iterable<ReadonlyArray<unknown>>,
    options: ChartCsvSerializeOptions = {}
): Generator<string, void, unknown> {
    const delimiter =
        options.delimiter === null || options.delimiter === undefined || options.delimiter === ''
            ? ','
            : String(options.delimiter);
    const bom = options.bom !== undefined ? !!options.bom : true;
    const chunkRows = options.chunkRows && options.chunkRows > 0 ? options.chunkRows : CSV_CHUNK_ROWS;
    const headerRow = Array.isArray(headers) ? [...headers] : [];
    const iter = rowIterable ?? [];

    let batch: unknown[][] = [];
    let first = true;
    const flush = (): string => {
        const rows = first ? [headerRow, ...batch] : batch;
        const text = serializeCsvRows(rows, { delimiter, bom: first && bom });
        first = false;
        batch = [];
        return text;
    };
    for (const row of iter) {
        batch.push([...(row || [])]);
        if (batch.length >= chunkRows) {
            yield flush();
        }
    }
    if (first || batch.length > 0) {
        yield flush();
    }
}

/** Unix seconds → ISO 8601. `timezone` is `'utc'` (default) or `'local'` (offset). */
export function formatDatetimeIso(seconds: unknown, timezone?: string): string {
    if (seconds === null || seconds === undefined || typeof seconds !== 'number' || !Number.isFinite(seconds)) {
        return '';
    }
    const d = new Date(seconds * 1000);
    if (isNaN(d.getTime())) {
        return '';
    }
    if (timezone !== 'local') {
        return d.toISOString();
    }
    const pad = (n: number, w = 2): string => {
        let s = String(n);
        while (s.length < w) {
            s = '0' + s;
        }
        return s;
    };
    const tzMin = -d.getTimezoneOffset();
    const sign = tzMin >= 0 ? '+' : '-';
    const abs = Math.abs(tzMin);
    const off = sign + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60);
    return (
        d.getFullYear() +
        '-' +
        pad(d.getMonth() + 1) +
        '-' +
        pad(d.getDate()) +
        'T' +
        pad(d.getHours()) +
        ':' +
        pad(d.getMinutes()) +
        ':' +
        pad(d.getSeconds()) +
        '.' +
        pad(d.getMilliseconds(), 3) +
        off
    );
}

export function exportBasename(filePath: string | undefined | null): string {
    if (!filePath || typeof filePath !== 'string') {
        return 'export';
    }
    const s = filePath.replace(/\\/g, '/').trim();
    if (!s || s === 'Loading...') {
        return 'export';
    }
    const slash = s.lastIndexOf('/');
    let name = slash >= 0 ? s.slice(slash + 1) : s;
    name = name.replace(/\.[^.]+$/, '');
    return name || 'export';
}

function stripComputedPrefix(label: string, prefix: string | undefined): string {
    if (typeof label !== 'string' || !label) {
        return label;
    }
    const pfx = prefix && prefix.length > 0 ? prefix : PLOT_COMPUTED_ID_PREFIX;
    if (pfx && label.startsWith(pfx) && label.length > pfx.length) {
        return label.slice(pfx.length);
    }
    return label;
}

type SeriesOpt = { label?: string; scale?: string };

function enumColumnKeyForSeries(
    seriesIndex: number,
    info: PlotInfo,
    seriesOpts: SeriesOpt[],
    dataLen: number,
    prefix: string | undefined
): string | undefined {
    const settings = info.settings || ({} as PlotInfo['settings']);
    if (seriesIndex === 0) {
        return settings.x;
    }
    const series = seriesOpts[seriesIndex];
    if (series && series.scale && info.enumLabels && info.enumLabels[series.scale]) {
        return series.scale;
    }
    const y = Array.isArray(settings.y) ? settings.y : [];
    if (y.length && dataLen === y.length + 1) {
        return y[seriesIndex - 1];
    }
    const label = series && series.label;
    if (typeof label === 'string' && y.length) {
        for (let k = 0; k < y.length; k++) {
            const yk = y[k];
            const disp = stripComputedPrefix(yk, prefix);
            if (label === yk || label === disp || label.endsWith(': ' + yk) || label.endsWith(': ' + disp)) {
                return yk;
            }
        }
    }
    return undefined;
}

function enumLabelForValue(
    key: string,
    value: number,
    enumLabels: EnumMap | undefined,
    enumAxisConfigs: EnumAxisConfig[] | undefined
): string | undefined {
    const labels = enumLabels && enumLabels[key];
    if (Array.isArray(labels)) {
        const i = Math.round(value);
        if (labels[i] !== null && labels[i] !== undefined && labels[i] !== '') {
            return labels[i];
        }
    }
    const configs = enumAxisConfigs || [];
    for (const cfg of configs) {
        if (!cfg || cfg.axisName !== key) {
            continue;
        }
        if (cfg.valueLabels) {
            const k = String(Math.trunc(value));
            if (Object.prototype.hasOwnProperty.call(cfg.valueLabels, k)) {
                return cfg.valueLabels[k];
            }
            if (cfg.defaultLabel !== null && cfg.defaultLabel !== undefined) {
                return cfg.defaultLabel;
            }
        }
        if (Array.isArray(cfg.labels)) {
            const i = Math.round(value);
            if (cfg.labels[i] !== null && cfg.labels[i] !== undefined && cfg.labels[i] !== '') {
                return cfg.labels[i];
            }
        }
    }
    return undefined;
}

function csvCellFromSeries(
    seriesIndex: number,
    value: unknown,
    info: PlotInfo,
    seriesOpts: SeriesOpt[],
    dataLen: number,
    prefix: string | undefined
): string | number {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'number' && Number.isNaN(value)) {
        return '';
    }
    if (seriesIndex === 0 && info.xIsDatetime) {
        const tz = info.datetimeTimezone === 'local' ? 'local' : 'utc';
        return formatDatetimeIso(value, tz);
    }
    const key = enumColumnKeyForSeries(seriesIndex, info, seriesOpts, dataLen, prefix);
    if (key && typeof value === 'number' && Number.isFinite(value)) {
        const label = enumLabelForValue(key, value, info.enumLabels, info.enumAxisConfigs);
        if (label !== undefined) {
            return label;
        }
    }
    if (typeof value === 'string' || typeof value === 'number') {
        return value;
    }
    return String(value);
}

function chartExportBasename(info: PlotInfo, filePath?: string | null): string {
    const files = info.filenames;
    if (files && files.length === 1) {
        return exportBasename(files[0]);
    }
    if (files && files.length > 1) {
        return 'overlay';
    }
    return exportBasename(filePath);
}

export type AssembleChartCsvOptions = {
    /** Inclusive x-window. Omit or pass non-finite to export every row. */
    xmin?: number;
    xmax?: number;
    delimiter?: string;
    /** Fallback basename when `info.filenames` is empty. */
    filePath?: string | null;
    /** Override computed-column prefix (defaults to settings / PLOT_COMPUTED_ID_PREFIX). */
    plotComputedColumnPrefix?: string;
};

/**
 * Build CSV headers + rows from full PlotInfo, optionally restricted to [xmin, xmax].
 * Does not mutate `info.data`. Never decimates.
 */
export function assembleChartCsvFromPlotInfo(
    info: PlotInfo,
    options: AssembleChartCsvOptions = {}
): AssembledChartCsv | null {
    if (!info || !info.data || !info.data.length) {
        return null;
    }
    const aligned = info.data as unknown as (number | null)[][];
    const sourceRowCount = aligned[0]?.length ?? 0;
    const xmin = options.xmin;
    const xmax = options.xmax;
    const useWindow = Number.isFinite(xmin) && Number.isFinite(xmax);
    const data = useWindow
        ? sliceAlignedByX(aligned, xmin as number, xmax as number)
        : aligned;
    const xs = data[0] || [];
    const seriesOpts = ((info.opts && info.opts.series) || []) as SeriesOpt[];
    const prefix =
        options.plotComputedColumnPrefix ??
        info.settings?.plotComputedColumnPrefix ??
        PLOT_COMPUTED_ID_PREFIX;
    const headers: string[] = [];
    for (let s = 0; s < data.length; s++) {
        const lab = seriesOpts[s] && seriesOpts[s].label;
        headers.push(
            stripComputedPrefix(
                lab !== null && lab !== undefined && lab !== '' ? String(lab) : s === 0 ? 'X' : 'Y' + s,
                prefix
            )
        );
    }
    const rows: (string | number)[][] = [];
    for (let i = 0; i < xs.length; i++) {
        const row: (string | number)[] = [];
        for (let s = 0; s < data.length; s++) {
            const col = data[s];
            row.push(csvCellFromSeries(s, col ? col[i] : null, info, seriesOpts, data.length, prefix));
        }
        rows.push(row);
    }
    const delimiter =
        options.delimiter && options.delimiter.length > 0 && options.delimiter !== 'auto'
            ? options.delimiter
            : ',';
    return {
        headers,
        rows,
        delimiter,
        basename: chartExportBasename(info, options.filePath),
        sourceRowCount
    };
}

/** Convenience: serialize assembled chart CSV to a single string. */
export function serializeAssembledChartCsv(
    assembled: AssembledChartCsv,
    options: { bom?: boolean } = {}
): string {
    return serializeCsvRows([assembled.headers, ...assembled.rows], {
        delimiter: assembled.delimiter,
        bom: !!options.bom
    });
}
