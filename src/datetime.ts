import uPlot from '../media/lib/uPlot';

/** How the plot X column is typed in settings JSON / UI. */
export type XColumnType = 'auto' | 'datetime' | 'text' | 'number';

/** Display timezone for time-axis tick labels (stored X values are always UTC epoch seconds). */
export type DatetimeTimezone = 'utc' | 'local';

/** Resolved processing mode for the X column after applying settings + workspace gate. */
export type ResolvedXColumnMode = 'datetime' | 'number' | 'text' | 'heuristic';

const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

const DATETIME_HEADER_RE =
    /^(date|time|timestamp|datetime|ts|dt)$|_(at|time|ts|date)$/i;

/**
 * True when a column header commonly denotes a datetime field.
 */
export function isDatetimeHeaderHint(header: string): boolean {
    const h = header.trim();
    if (!h) {
        return false;
    }
    if (DATETIME_HEADER_RE.test(h)) {
        return true;
    }
    const lower = h.toLowerCase();
    return lower === 'date' || lower.endsWith('_at') || lower.endsWith('_time') || lower.endsWith('_ts');
}

function sampleNonEmpty(values: (string | number | null | undefined)[], limit = 100): (string | number)[] {
    const out: (string | number)[] = [];
    for (const v of values) {
        if (v === null || v === undefined || v === '') {
            continue;
        }
        out.push(v);
        if (out.length >= limit) {
            break;
        }
    }
    return out;
}

function looksLikeEpochNumber(n: number): boolean {
    const a = Math.abs(n);
    return a >= 1e9 && a < 1e14;
}

function stringLooksLikeDatetime(s: string): boolean {
    const t = s.trim();
    if (!t) {
        return false;
    }
    if (ISO_DATE_ONLY_RE.test(t) || ISO_DATETIME_RE.test(t)) {
        return true;
    }
    // Date.parse treats bare integers as years (e.g. "0" → 2000-01-01); only accept epoch-length numerics.
    if (/^-?\d+(\.\d+)?$/.test(t)) {
        const n = Number(t);
        return !isNaN(n) && looksLikeEpochNumber(n);
    }
    const parsed = Date.parse(t);
    return !isNaN(parsed);
}

/**
 * Infer whether a column holds datetime values from samples and header name.
 */
export function inferDatetimeColumn(
    samples: (string | number | null | undefined)[],
    header: string
): { kind: 'datetime' | 'text' } {
    const nonEmpty = sampleNonEmpty(samples);
    if (nonEmpty.length === 0) {
        return { kind: 'text' };
    }

    const first = nonEmpty[0];
    if (typeof first === 'number' && !isNaN(first)) {
        const nums = nonEmpty.filter((v): v is number => typeof v === 'number' && !isNaN(v));
        if (nums.length > 0 && nums.every(looksLikeEpochNumber)) {
            return { kind: 'datetime' };
        }
        return { kind: 'text' };
    }

    let parseable = 0;
    const slice = nonEmpty.slice(0, 100);
    for (const v of slice) {
        if (typeof v === 'string' && stringLooksLikeDatetime(v)) {
            parseable++;
        }
    }
    const ratio = parseable / slice.length;
    const headerHint = isDatetimeHeaderHint(header);
    if (ratio >= 0.9 || (ratio >= 0.7 && headerHint)) {
        return { kind: 'datetime' };
    }
    return { kind: 'text' };
}

export function detectEpochUnit(values: (string | number | null | undefined)[]): 's' | 'ms' {
    for (const v of values) {
        if (typeof v === 'number' && !isNaN(v) && looksLikeEpochNumber(v)) {
            return Math.abs(v) > 1e11 ? 'ms' : 's';
        }
    }
    return 's';
}

/**
 * Parse one cell to Unix seconds (uPlot time scale), or null when unparseable.
 */
export function parseDatetimeValue(
    raw: string | number | null | undefined,
    _format?: string,
    epochUnit?: 's' | 'ms'
): number | null {
    if (raw === null || raw === undefined || raw === '') {
        return null;
    }
    if (typeof raw === 'number') {
        if (isNaN(raw)) {
            return null;
        }
        if (!looksLikeEpochNumber(raw)) {
            return null;
        }
        const unit = epochUnit ?? (Math.abs(raw) > 1e11 ? 'ms' : 's');
        return unit === 'ms' ? raw / 1000 : raw;
    }
    const s = String(raw).trim();
    if (!s) {
        return null;
    }
    if (ISO_DATE_ONLY_RE.test(s)) {
        const t = Date.parse(s + 'T00:00:00.000Z');
        return isNaN(t) ? null : t / 1000;
    }
    const t = Date.parse(s);
    return isNaN(t) ? null : t / 1000;
}

/**
 * Parse a full column to Unix seconds per row.
 */
export function parseDatetimeSeries(
    values: (string | number | null | undefined)[],
    format?: string
): (number | null)[] {
    const epochUnit = detectEpochUnit(values);
    return values.map(v => parseDatetimeValue(v, format, epochUnit));
}

/**
 * Resolve how the plot X column should be processed.
 */
export function resolveXColumnMode(
    settings: { x: string; xColumnType?: XColumnType; datetimeFormat?: string },
    datetimeColumnsEnabled: boolean,
    values: (string | number | null | undefined)[]
): ResolvedXColumnMode {
    const t = settings.xColumnType ?? 'auto';
    if (t === 'datetime') {
        return 'datetime';
    }
    if (t === 'text') {
        return 'text';
    }
    if (t === 'number') {
        return 'number';
    }
    if (!datetimeColumnsEnabled) {
        return 'heuristic';
    }
    const inf = inferDatetimeColumn(values, settings.x);
    return inf.kind === 'datetime' ? 'datetime' : 'heuristic';
}

/**
 * Sort aligned uPlot data by X (ascending); null X values sort last.
 */
export function sortAlignedDataByX(data: uPlot.AlignedData): uPlot.AlignedData {
    const xSeries = data[0];
    if (!xSeries || xSeries.length < 2) {
        return data;
    }
    const indices = [...Array(xSeries.length).keys()].sort((a, b) => {
        const xa = xSeries[a] as number | null | undefined;
        const xb = xSeries[b] as number | null | undefined;
        if (xa === null || xa === undefined) {
            if (xb === null || xb === undefined) {
                return 0;
            }
            return 1;
        }
        if (xb === null || xb === undefined) {
            return -1;
        }
        return (xa as number) - (xb as number);
    });
    return data.map(series => indices.map(i => series[i])) as uPlot.AlignedData;
}
