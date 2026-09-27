/**
 * Data-driven plot axis windows (`opts.scales.*.rangeFrom`).
 *
 * Resolved on the host into a numeric `range: [min, max]` before uPlot sees the
 * options. The saved settings object is not modified. The webview then turns
 * that pair into a zoomable home window (see media/plot-scale-range.js).
 */

export const SCALE_RANGE_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'] as const;

export type ScaleRangeOp = (typeof SCALE_RANGE_OPS)[number];

export type ScaleRangeWhen = {
    column: string;
    op: ScaleRangeOp;
    value: string | number;
};

export type ScaleRangeFrom = {
    /** Column whose min/max becomes the window. Scale `x` defaults to the plot X column. */
    column?: string;
    /** Optional row filter. Omit to use every finite value in `column`. */
    when?: ScaleRangeWhen;
};

export type ScaleRangeColumn = ReadonlyArray<string | number | null | undefined>;

export type ScaleRangeContext = {
    xColumn?: string;
    /** Axis-unit series (datetime seconds, enum indices, computed columns). */
    axisSeries: Readonly<Record<string, ScaleRangeColumn>>;
    /** Original file values, used for label comparisons and unplotted columns. */
    rawColumns: Readonly<Record<string, ScaleRangeColumn>>;
};

type ScaleBag = Record<string, Record<string, unknown> | undefined>;

function isOp(v: unknown): v is ScaleRangeOp {
    return typeof v === 'string' && (SCALE_RANGE_OPS as readonly string[]).includes(v);
}

function asFinite(v: unknown): number | null {
    if (typeof v === 'number') {
        return Number.isFinite(v) ? v : null;
    }
    if (typeof v === 'string' && v.trim() !== '') {
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

function cellsEqual(cell: unknown, value: string | number): boolean {
    if (cell === null || cell === undefined || cell === '') {
        return false;
    }
    const cellNum = asFinite(cell);
    const valNum = asFinite(value);
    if (cellNum !== null && valNum !== null) {
        return cellNum === valNum;
    }
    return String(cell) === String(value);
}

/** True when one row's when-column cell satisfies the comparison. */
export function scaleRangeWhenMatches(cell: unknown, when: ScaleRangeWhen): boolean {
    if (when.op === 'eq') {
        return cellsEqual(cell, when.value);
    }
    if (when.op === 'ne') {
        return !cellsEqual(cell, when.value);
    }
    const cellNum = asFinite(cell);
    const valNum = asFinite(when.value);
    if (cellNum === null || valNum === null) {
        return false;
    }
    switch (when.op) {
        case 'gt':
            return cellNum > valNum;
        case 'gte':
            return cellNum >= valNum;
        case 'lt':
            return cellNum < valNum;
        case 'lte':
            return cellNum <= valNum;
        default:
            return false;
    }
}

function parseWhen(raw: unknown): ScaleRangeWhen | undefined | null {
    if (raw === null || raw === undefined) {
        return undefined;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const when = raw as Record<string, unknown>;
    const column = typeof when.column === 'string' ? when.column.trim() : '';
    if (!column || !isOp(when.op)) {
        return null;
    }
    const value = when.value;
    if (typeof value !== 'string' && typeof value !== 'number') {
        return null;
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
        return null;
    }
    return { column, op: when.op, value };
}

/** Column names referenced by `rangeFrom` (measure and optional when-column). */
export function collectScaleRangeColumnNames(scales: unknown): string[] {
    if (!scales || typeof scales !== 'object' || Array.isArray(scales)) {
        return [];
    }
    const names: string[] = [];
    for (const scale of Object.values(scales as Record<string, unknown>)) {
        if (!scale || typeof scale !== 'object' || Array.isArray(scale)) {
            continue;
        }
        const parsed = parseScaleRangeFrom((scale as Record<string, unknown>).rangeFrom);
        if (!parsed) {
            continue;
        }
        if (parsed.column) {
            names.push(parsed.column);
        }
        if (parsed.when) {
            names.push(parsed.when.column);
        }
    }
    return names;
}

/** Parse a scale's `rangeFrom` object. `null` means the field was present but invalid. */
export function parseScaleRangeFrom(raw: unknown): ScaleRangeFrom | undefined | null {
    if (raw === null || raw === undefined) {
        return undefined;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    const column = typeof obj.column === 'string' ? obj.column.trim() : '';
    const when = parseWhen(obj.when);
    if (when === null) {
        return null;
    }
    const out: ScaleRangeFrom = {};
    if (column) {
        out.column = column;
    }
    if (when) {
        out.when = when;
    }
    return out;
}

/**
 * Row filter sees file values (enum/text labels). Axis indices would not match `eq: "RUN"`.
 * Fall back to the axis series only when the column was not in the file table.
 */
function whenSeries(name: string, ctx: ScaleRangeContext): ScaleRangeColumn | undefined {
    const raw = ctx.rawColumns[name];
    if (raw && raw.length) {
        return raw;
    }
    const axis = ctx.axisSeries[name];
    if (axis && axis.length) {
        return axis;
    }
    return undefined;
}

function pickMeasure(
    measureName: string,
    whenName: string | undefined,
    ctx: ScaleRangeContext
): { values: Array<number | null>; whenValues?: ScaleRangeColumn } | { error: string } {
    const whenValues = whenName ? whenSeries(whenName, ctx) : undefined;
    if (whenName && !whenValues) {
        return { error: `when column "${whenName}" was not found` };
    }
    const axis = ctx.axisSeries[measureName];
    const raw = ctx.rawColumns[measureName];
    if (whenValues) {
        if (axis && axis.length === whenValues.length) {
            return { values: axis.map(asFinite), whenValues };
        }
        if (raw && raw.length === whenValues.length) {
            return { values: raw.map(asFinite), whenValues };
        }
        if ((axis && axis.length) || (raw && raw.length)) {
            return { error: `column "${measureName}" could not be aligned with "${whenName}"` };
        }
        return { error: `unknown column "${measureName}"` };
    }
    const src = axis && axis.length ? axis : raw;
    if (!src || !src.length) {
        return { error: `unknown column "${measureName}"` };
    }
    return { values: src.map(asFinite) };
}

function describeWhen(when: ScaleRangeWhen): string {
    return `${when.column} ${when.op} ${JSON.stringify(when.value)}`;
}

function scaleHasHome(scale: Record<string, unknown> | undefined): boolean {
    if (!scale) {
        return false;
    }
    if (parseScaleRangeFrom(scale.rangeFrom)) {
        return true;
    }
    const range = scale.range;
    if (!Array.isArray(range) || range.length < 2) {
        return false;
    }
    const loSet = range[0] !== null && range[0] !== undefined;
    const hiSet = range[1] !== null && range[1] !== undefined;
    return loSet || hiSet;
}

/**
 * If both `y` and `numeric` exist, copy a home window onto the scale that lacks one
 * so a single-chart `numeric` range also applies to subplot / overlay scale `y`.
 */
function mirrorYAndNumeric(scales: ScaleBag): void {
    const y = scales.y;
    const numeric = scales.numeric;
    if (!y || !numeric || typeof y !== 'object' || typeof numeric !== 'object') {
        return;
    }
    const yHome = scaleHasHome(y);
    const nHome = scaleHasHome(numeric);
    if (yHome === nHome) {
        return;
    }
    const from = nHome ? numeric : y;
    const to = nHome ? y : numeric;
    if (from.range !== undefined && to.range === undefined) {
        to.range = from.range;
    }
    if (from.rangeFrom !== undefined && to.rangeFrom === undefined) {
        to.rangeFrom = from.rangeFrom;
    }
    if (from.auto !== undefined && to.auto === undefined) {
        to.auto = from.auto;
    }
}

/**
 * Resolve every `rangeFrom` on `opts.scales` into `range: [min, max]`.
 * Replaces `opts.scales` with a shallow copy so saved settings are not mutated.
 * Returns warning strings (empty when every request resolved or none were set).
 */
export function applyScaleRangeFrom(
    opts: { scales?: unknown },
    ctx: ScaleRangeContext
): string[] {
    const scalesIn = opts.scales;
    if (!scalesIn || typeof scalesIn !== 'object' || Array.isArray(scalesIn)) {
        return [];
    }
    const scales: ScaleBag = {};
    for (const [key, value] of Object.entries(scalesIn as ScaleBag)) {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            scales[key] = { ...value };
        } else {
            scales[key] = value;
        }
    }
    opts.scales = scales;
    mirrorYAndNumeric(scales);

    const warnings: string[] = [];
    for (const [key, scale] of Object.entries(scales)) {
        if (!scale || typeof scale !== 'object') {
            continue;
        }
        if (scale.rangeFrom === null || scale.rangeFrom === undefined) {
            continue;
        }
        const parsed = parseScaleRangeFrom(scale.rangeFrom);
        delete scale.rangeFrom;
        if (!parsed) {
            warnings.push(`Scale ${key}: rangeFrom is invalid`);
            continue;
        }
        const measureName = parsed.column || (key === 'x' ? ctx.xColumn : undefined);
        if (!measureName) {
            warnings.push(`Scale ${key}: rangeFrom needs a column`);
            delete scale.range;
            scale.auto = true;
            continue;
        }
        const picked = pickMeasure(measureName, parsed.when?.column, ctx);
        if ('error' in picked) {
            warnings.push(`Scale ${key}: ${picked.error}`);
            delete scale.range;
            scale.auto = true;
            continue;
        }
        let lo = Infinity;
        let hi = -Infinity;
        let matched = 0;
        const n = parsed.when
            ? Math.min(picked.values.length, picked.whenValues ? picked.whenValues.length : 0)
            : picked.values.length;
        for (let i = 0; i < n; i++) {
            if (parsed.when && picked.whenValues && !scaleRangeWhenMatches(picked.whenValues[i], parsed.when)) {
                continue;
            }
            matched++;
            const v = picked.values[i];
            if (v === null) {
                continue;
            }
            if (v < lo) {
                lo = v;
            }
            if (v > hi) {
                hi = v;
            }
        }
        if (parsed.when && matched === 0) {
            warnings.push(`Scale ${key}: no rows matched ${describeWhen(parsed.when)}`);
            delete scale.range;
            scale.auto = true;
            continue;
        }
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
            warnings.push(`Scale ${key}: no finite values in "${measureName}" for the home range`);
            delete scale.range;
            scale.auto = true;
            continue;
        }
        scale.range = [lo, hi];
        scale.auto = false;
    }
    return warnings;
}
