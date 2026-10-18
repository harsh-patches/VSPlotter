/**
 * Host-side chart decorations: authored {@link PlotDecorConfig} → computed
 * {@link PlotDecorBundle} for `media/plot-decor.js` `buildDecorPlugins`.
 */
import {
    mean,
    median,
    max as seriesMax,
    min as seriesMin,
    regions,
    sigmaWindowStats,
    type EventPoint
} from './analysis';
import {
    evalLimitGate,
    isParamBoundRef,
    isValidLimitSpec,
    isValidReferenceLine,
    isValidSigmaBounds,
    type LimitSpec,
    type ReferenceLine,
    type SigmaBounds
} from './dashboard';
import { buildDashExprCtx, evalDashExpr, type ExprTable } from './cli/evalDashExpr';
import { expressionsAllowed } from './exprTrust';

/** Declarative chart decorations. Same vocabulary as the dashboard plot widget. */
export type PlotDecorConfig = {
    limits?: LimitSpec | LimitSpec[];
    sigmaBounds?: SigmaBounds | SigmaBounds[];
    referenceLines?: ReferenceLine | ReferenceLine[];
    annotations?: string | EventPoint[];
};

/** Computed shape consumed by `plot-decor.js` (plus optional host warnings). */
export type PlotDecorBundle = {
    overlays?: Array<{
        min?: number;
        max?: number;
        warnMin?: number;
        warnMax?: number;
        label?: string;
        scale?: string;
        status?: 'pass' | 'warn' | 'fail';
        series?: string;
    }>;
    annotations?: Array<{ x: number; xEnd?: number; kind?: string; color?: string; series?: string }>;
    bands?: Array<
        | {
              mode: 'control';
              center: number | (number | null)[];
              lower: number | (number | null)[];
              upper: number | (number | null)[];
              k: number;
              scale?: string;
              series?: string;
          }
        | {
              mode: 'series';
              values: (number | null)[];
              half: number | (number | null)[];
              k: number;
              scale?: string;
              series?: string;
          }
    >;
    refLines?: Array<{
        value: number;
        label?: string;
        color?: string;
        scale?: string;
        series?: string;
    }>;
    /** Host-eval / unresolved-params messages for the Decorations tab. */
    warnings?: string[];
};

export type ComputePlotDecorOptions = {
    isOverlay?: boolean;
    /** X column name for expression `col()` / event default-X. */
    xName?: string;
    /** Dense enum label lists so annotation expressions compare CSV labels (`"FAIL"`), not codes. */
    enumLabels?: Readonly<Record<string, readonly string[]>>;
};

const LIMIT_FAIL_COLOR = 'rgba(241,76,76,0.16)';
const REFLINE_STATS = {
    min: seriesMin,
    max: seriesMax,
    mean,
    median
} as const;

function asList<T>(v: T | T[] | undefined): T[] {
    if (v === undefined) {
        return [];
    }
    return Array.isArray(v) ? v : [v];
}

function isFiniteNum(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

function finiteBound(v: unknown): number | undefined {
    return isFiniteNum(v) ? v : undefined;
}

function firstYName(series: { name: string }[], xName?: string): string | undefined {
    for (const s of series) {
        if (xName && s.name === xName) {
            continue;
        }
        return s.name;
    }
    return series[0]?.name;
}

function seriesByName(
    series: { name: string; values: (number | null)[] }[],
    name: string | undefined
): (number | null)[] | undefined {
    if (!name) {
        return undefined;
    }
    const hit = series.find(s => s.name === name);
    return hit ? hit.values : undefined;
}

function optionalScale(scale: string | undefined): string | undefined {
    return typeof scale === 'string' && scale.length > 0 ? scale : undefined;
}

function hasFiniteStat(arr: Array<number | null>): boolean {
    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (typeof v === 'number' && Number.isFinite(v)) {
            return true;
        }
    }
    return false;
}

function rollingHalf(stdArr: Array<number | null>, k: number): Array<number | null> {
    const out: Array<number | null> = new Array(stdArr.length);
    for (let i = 0; i < stdArr.length; i++) {
        const s = stdArr[i];
        out[i] = typeof s === 'number' && Number.isFinite(s) ? k * s : null;
    }
    return out;
}

function rollingControlBounds(
    meanArr: Array<number | null>,
    stdArr: Array<number | null>,
    k: number
): { center: Array<number | null>; lower: Array<number | null>; upper: Array<number | null> } {
    const n = meanArr.length;
    const center: Array<number | null> = meanArr.slice();
    const lower: Array<number | null> = new Array(n);
    const upper: Array<number | null> = new Array(n);
    for (let i = 0; i < n; i++) {
        const m = meanArr[i];
        const s = stdArr[i];
        if (typeof m === 'number' && Number.isFinite(m) && typeof s === 'number' && Number.isFinite(s)) {
            lower[i] = m - k * s;
            upper[i] = m + k * s;
        } else {
            lower[i] = null;
            upper[i] = null;
        }
    }
    return { center, lower, upper };
}

function isValidPlotAnnotationPoint(v: unknown): v is EventPoint {
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
        return false;
    }
    const o = v as Record<string, unknown>;
    if (!isFiniteNum(o.x)) {
        return false;
    }
    if (o.xEnd !== undefined && (!isFiniteNum(o.xEnd) || o.xEnd < o.x)) {
        return false;
    }
    return true;
}

function toBundleAnnotation(ev: {
    x: number;
    xEnd?: number;
    kind?: string;
    color?: string;
    series?: string;
}): { x: number; xEnd?: number; kind?: string; color?: string; series?: string } {
    const out: { x: number; xEnd?: number; kind?: string; color?: string; series?: string } = { x: ev.x };
    if (isFiniteNum(ev.xEnd)) {
        out.xEnd = ev.xEnd;
    }
    if (typeof ev.kind === 'string' && ev.kind.length > 0) {
        out.kind = ev.kind;
    }
    if (typeof ev.color === 'string' && ev.color.length > 0) {
        out.color = ev.color;
    }
    if (typeof ev.series === 'string' && ev.series.length > 0) {
        out.series = ev.series;
    }
    return out;
}

/** Mirror {@link isValidLimitSpec} (plots may omit column; `{{params}}` bounds are valid). */
export function isValidPlotLimitSpec(v: unknown): v is LimitSpec {
    return isValidLimitSpec(v, false);
}

/** Mirror {@link isValidSigmaBounds}, requiring `k` finite and `> 0` when set. */
export function isValidPlotSigmaBounds(v: unknown): v is SigmaBounds {
    if (!isValidSigmaBounds(v)) {
        return false;
    }
    if (v.k !== undefined && !(isFiniteNum(v.k) && v.k > 0)) {
        return false;
    }
    return true;
}

/** Mirror {@link isValidReferenceLine}, requiring a finite `value` or a non-empty `column`. */
export function isValidPlotReferenceLine(v: unknown): v is ReferenceLine {
    if (!isValidReferenceLine(v)) {
        return false;
    }
    if (isFiniteNum(v.value)) {
        return true;
    }
    return typeof v.column === 'string' && v.column.length > 0;
}

/** String expression or an array of points with finite `x` (and `xEnd >= x` when set). */
export function isValidPlotAnnotations(v: unknown): v is string | EventPoint[] {
    if (typeof v === 'string') {
        return true;
    }
    if (!Array.isArray(v)) {
        return false;
    }
    return v.every(isValidPlotAnnotationPoint);
}

/** True when `v` is a well-formed {@link PlotDecorConfig} (including `{}`). */
export function isValidPlotDecorConfig(v: unknown): v is PlotDecorConfig {
    if (v === undefined) {
        return true;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
        return false;
    }
    const d = v as PlotDecorConfig;
    if (d.limits !== undefined) {
        const list = asList(d.limits);
        if (!list.length || !list.every(isValidPlotLimitSpec)) {
            return false;
        }
    }
    if (d.sigmaBounds !== undefined) {
        const list = asList(d.sigmaBounds);
        if (!list.length || !list.every(isValidPlotSigmaBounds)) {
            return false;
        }
    }
    if (d.referenceLines !== undefined) {
        const list = asList(d.referenceLines);
        if (!list.length || !list.every(isValidPlotReferenceLine)) {
            return false;
        }
    }
    if (d.annotations !== undefined && !isValidPlotAnnotations(d.annotations)) {
        return false;
    }
    return true;
}

function specColumnResolves(column: string | undefined, columns: ReadonlySet<string>): boolean {
    if (column === undefined || column.length === 0) {
        return true;
    }
    return columns.has(column);
}

function pruneList<T extends { column?: string }>(
    items: T | T[] | undefined,
    columns: ReadonlySet<string>
): T | T[] | undefined {
    if (items === undefined) {
        return undefined;
    }
    const list = asList(items).filter(s => specColumnResolves(s.column, columns));
    if (list.length === 0) {
        return undefined;
    }
    return Array.isArray(items) ? list : list[0];
}

/**
 * Drop authored decorations whose `column` no longer resolves (do not retarget).
 * Expression / literal annotations are kept (x-space; they do not bind a Y column).
 */
export function prunePlotDecorForColumns(
    decor: PlotDecorConfig | undefined,
    columns: ReadonlySet<string>
): PlotDecorConfig | undefined {
    if (!decor) {
        return undefined;
    }
    const next: PlotDecorConfig = {};
    const limits = pruneList(decor.limits, columns);
    if (limits !== undefined) {
        next.limits = limits;
    }
    const sigma = pruneList(decor.sigmaBounds, columns);
    if (sigma !== undefined) {
        next.sigmaBounds = sigma;
    }
    const refs = pruneList(decor.referenceLines, columns);
    if (refs !== undefined) {
        next.referenceLines = refs;
    }
    if (decor.annotations !== undefined) {
        next.annotations = decor.annotations;
    }
    return Object.keys(next).length > 0 ? next : undefined;
}

function bundleHasDrawable(b: PlotDecorBundle): boolean {
    return !!(
        (b.overlays && b.overlays.length) ||
        (b.annotations && b.annotations.length) ||
        (b.bands && b.bands.length) ||
        (b.refLines && b.refLines.length)
    );
}

function buildExprTable(
    series: { name: string; values: (number | null)[] }[],
    xValues: (number | null)[],
    xName?: string,
    enumLabels?: Readonly<Record<string, readonly string[]>>
): ExprTable {
    const cols: Record<string, (string | number | null)[]> = {};
    for (const s of series) {
        const labels = enumLabels?.[s.name];
        if (labels && labels.length) {
            cols[s.name] = s.values.map(v => {
                if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < labels.length) {
                    return labels[v];
                }
                return v;
            });
        } else {
            cols[s.name] = s.values;
        }
    }
    if (xName && !cols[xName]) {
        cols[xName] = xValues;
    }
    const headers = Object.keys(cols);
    const rowCount = Math.max(xValues.length, ...series.map(s => s.values.length), 0);
    return { file: '', headers, cols, rowCount };
}

function evaluateAnnotationExpr(
    expr: string,
    series: { name: string; values: (number | null)[] }[],
    xValues: (number | null)[],
    xName: string | undefined,
    warnings: string[],
    enumLabels?: Readonly<Record<string, readonly string[]>>
): Array<{ x: number; xEnd?: number; kind?: string; color?: string; series?: string }> {
    const trimmed = expr.trim();
    if (!trimmed) {
        return [];
    }
    // Restricted Mode: annotation expressions are arbitrary JS run in the host.
    // Skip them (decorative) rather than failing the whole plot.
    if (!expressionsAllowed()) {
        warnings.push('Workspace is untrusted — annotation expressions are restricted');
        return [];
    }
    try {
        const table = buildExprTable(series, xValues, xName, enumLabels);
        const tablesByAbs = new Map<string, ExprTable>();
        const ctx = buildDashExprCtx({
            primary: table,
            tablesByAbs,
            dashboardX: xName
        });
        const result = evalDashExpr(trimmed, ctx);
        if (!Array.isArray(result)) {
            warnings.push('Annotation expression did not return an array');
            return [];
        }
        const out: Array<{ x: number; xEnd?: number; kind?: string; color?: string; series?: string }> = [];
        for (const item of result) {
            if (isValidPlotAnnotationPoint(item)) {
                out.push(toBundleAnnotation(item as {
                    x: number;
                    xEnd?: number;
                    kind?: string;
                    color?: string;
                    series?: string;
                }));
            }
        }
        return out;
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`Annotation expression: ${msg}`);
        return [];
    }
}

/**
 * Compute a drawable decoration bundle from authored config and post-transform series.
 * Returns `undefined` when there is nothing to draw and no warnings.
 */
export function computePlotDecor(
    config: PlotDecorConfig | undefined,
    series: { name: string; values: (number | null)[] }[],
    xValues: (number | null)[],
    options?: ComputePlotDecorOptions
): PlotDecorBundle | undefined {
    if (!config) {
        return undefined;
    }
    const warnings: string[] = [];
    const overlays: NonNullable<PlotDecorBundle['overlays']> = [];
    const annotations: NonNullable<PlotDecorBundle['annotations']> = [];
    const bands: NonNullable<PlotDecorBundle['bands']> = [];
    const refLines: NonNullable<PlotDecorBundle['refLines']> = [];
    const defaultCol = firstYName(series, options?.xName);
    const isOverlay = options?.isOverlay === true;

    if (typeof config.annotations === 'string') {
        annotations.push(
            ...evaluateAnnotationExpr(
                config.annotations,
                series,
                xValues,
                options?.xName,
                warnings,
                options?.enumLabels
            )
        );
    } else if (Array.isArray(config.annotations)) {
        for (const ev of config.annotations) {
            if (isValidPlotAnnotationPoint(ev)) {
                annotations.push(toBundleAnnotation(ev));
            }
        }
    }

    for (const raw of asList(config.limits)) {
        const bounds = [raw.min, raw.max, raw.warnMin, raw.warnMax];
        if (bounds.some(b => isParamBoundRef(b))) {
            warnings.push(
                `Limit${raw.column ? ` on "${raw.column}"` : ''}: {{params}} bound cannot resolve on a chart (no params toolbar)`
            );
            continue;
        }
        const min = finiteBound(raw.min);
        const max = finiteBound(raw.max);
        const warnMin = finiteBound(raw.warnMin);
        const warnMax = finiteBound(raw.warnMax);
        if (min === undefined && max === undefined) {
            continue;
        }
        const colName = (raw.column && raw.column.length > 0 ? raw.column : defaultCol) || '';
        const vals = seriesByName(series, colName) ?? [];
        const gate = evalLimitGate(
            { min, max, warnMin, warnMax },
            vals
        );
        const status = gate.status;
        if (status === 'fail') {
            const outOfSpec = (v: unknown) => {
                if (!isFiniteNum(v)) {
                    return false;
                }
                if (min !== undefined && v < min) {
                    return true;
                }
                if (max !== undefined && v > max) {
                    return true;
                }
                return false;
            };
            const failRegions = regions(xValues, vals, outOfSpec);
            for (const ev of failRegions) {
                annotations.push({
                    x: ev.x,
                    xEnd: isFiniteNum(ev.xEnd) ? ev.xEnd : undefined,
                    kind: 'limit-fail',
                    color: LIMIT_FAIL_COLOR
                });
            }
        }
        const overlay: NonNullable<PlotDecorBundle['overlays']>[number] = {
            status,
            series: colName || undefined
        };
        if (min !== undefined) {
            overlay.min = min;
        }
        if (max !== undefined) {
            overlay.max = max;
        }
        if (warnMin !== undefined) {
            overlay.warnMin = warnMin;
        }
        if (warnMax !== undefined) {
            overlay.warnMax = warnMax;
        }
        if (raw.label) {
            overlay.label = raw.label;
        }
        const sc = optionalScale(raw.scale);
        if (sc) {
            overlay.scale = sc;
        }
        overlays.push(overlay);
    }

    if (!isOverlay) {
        for (const cfg of asList(config.sigmaBounds)) {
            const colName = (cfg.column && cfg.column.length > 0 ? cfg.column : defaultCol) || '';
            const vals = seriesByName(series, colName);
            if (!vals) {
                continue;
            }
            const stats = sigmaWindowStats(vals, cfg.window);
            const k = isFiniteNum(cfg.k) && cfg.k > 0 ? cfg.k : 2;
            const sc = optionalScale(cfg.scale);
            const mode = cfg.mode === 'series' ? 'series' : 'control';
            if (stats.kind === 'rolling') {
                if (!hasFiniteStat(stats.std)) {
                    continue;
                }
                if (mode === 'series') {
                    const band: Extract<NonNullable<PlotDecorBundle['bands']>[number], { mode: 'series' }> = {
                        mode: 'series',
                        values: vals,
                        half: rollingHalf(stats.std, k),
                        k,
                        series: colName || undefined
                    };
                    if (sc) {
                        band.scale = sc;
                    }
                    bands.push(band);
                    continue;
                }
                const bounds = rollingControlBounds(stats.mean, stats.std, k);
                const band: Extract<NonNullable<PlotDecorBundle['bands']>[number], { mode: 'control' }> = {
                    mode: 'control',
                    center: bounds.center,
                    lower: bounds.lower,
                    upper: bounds.upper,
                    k,
                    series: colName || undefined
                };
                if (sc) {
                    band.scale = sc;
                }
                bands.push(band);
                continue;
            }
            if (!isFiniteNum(stats.std)) {
                continue;
            }
            if (mode === 'series') {
                const band: Extract<NonNullable<PlotDecorBundle['bands']>[number], { mode: 'series' }> = {
                    mode: 'series',
                    values: vals,
                    half: k * stats.std,
                    k,
                    series: colName || undefined
                };
                if (sc) {
                    band.scale = sc;
                }
                bands.push(band);
                continue;
            }
            if (!isFiniteNum(stats.mean)) {
                continue;
            }
            const lower = stats.mean - k * stats.std;
            const upper = stats.mean + k * stats.std;
            if (!isFiniteNum(lower) || !isFiniteNum(upper)) {
                continue;
            }
            const band: Extract<NonNullable<PlotDecorBundle['bands']>[number], { mode: 'control' }> = {
                mode: 'control',
                center: stats.mean,
                lower,
                upper,
                k,
                series: colName || undefined
            };
            if (sc) {
                band.scale = sc;
            }
            bands.push(band);
        }
    }

    for (const cfg of asList(config.referenceLines)) {
        if (!cfg) {
            continue;
        }
        const colName = (cfg.column && cfg.column.length > 0 ? cfg.column : defaultCol) || '';
        let value = cfg.value;
        if (!isFiniteNum(value)) {
            const vals = seriesByName(series, colName);
            if (!vals) {
                continue;
            }
            const statName =
                cfg.stat && cfg.stat in REFLINE_STATS ? cfg.stat : 'max';
            const reducer = REFLINE_STATS[statName];
            value = reducer(vals);
        }
        if (!isFiniteNum(value)) {
            continue;
        }
        const line: NonNullable<PlotDecorBundle['refLines']>[number] = {
            value,
            series: colName || undefined
        };
        if (cfg.label) {
            line.label = cfg.label;
        }
        if (cfg.color) {
            line.color = cfg.color;
        }
        const sc = optionalScale(cfg.scale);
        if (sc) {
            line.scale = sc;
        }
        refLines.push(line);
    }

    const bundle: PlotDecorBundle = {};
    if (overlays.length) {
        bundle.overlays = overlays;
    }
    if (annotations.length) {
        bundle.annotations = annotations;
    }
    if (bands.length) {
        bundle.bands = bands;
    }
    if (refLines.length) {
        bundle.refLines = refLines;
    }
    if (warnings.length) {
        bundle.warnings = warnings;
    }
    if (!bundleHasDrawable(bundle) && !warnings.length) {
        return undefined;
    }
    return bundle;
}
