/**
 * Node-side dashboard expression evaluator for CLI `dash --check`.
 * Mirrors media/dashboard.js buildCtx / evalExpr over src/analysis.ts.
 */
import * as path from 'path';
import * as vm from 'vm';
import * as A from '../analysis';
import { resolveMatchedSource } from '../dashboard';
import { plotFileColumn, plotFileRowCount, type PlotFileData } from '../vsplotter';
import { rowsToCols } from './cliTables';

/**
 * Wall-clock cap for a single dashboard/annotation expression. Expressions operate
 * on already-materialized arrays, so legitimate ones finish in milliseconds; the cap
 * stops a runaway (e.g. an infinite loop) from hanging `dash --check` or the host.
 * NOTE: this bounds CPU time, not memory — a huge allocation still needs a worker.
 */
export const DASH_EXPR_TIMEOUT_MS = 5000;

export type ExprTable = {
    file: string;
    headers: string[];
    cols: Record<string, (string | number | null)[]>;
    rowCount: number;
};

/** Cap large event arrays returned from host `evalExpr` RPCs (where / crossings / …). */
export const EVAL_EXPR_MAX_EVENTS = 10_000;

/**
 * Build an ExprTable that **shares** column array references from `data.cols`
 * (no `.slice()`). Callers that mutate columns must clone first.
 */
export function plotFileDataToExprTable(file: string, data: PlotFileData): ExprTable {
    const abs = path.resolve(file);
    const cols = data.cols
        ? Object.fromEntries(
            data.headers.map(h => [h, plotFileColumn(data, h) as (string | number | null)[]])
        )
        : rowsToCols(data.headers, data.rowData as Record<string, unknown>[]);
    return {
        file: abs,
        headers: data.headers.slice(),
        cols,
        rowCount: plotFileRowCount(data)
    };
}

/**
 * Cap large arrays in an evalExpr result (events widgets often return where/crossings).
 * Attaches non-enumerable `truncated` / `total` when truncated.
 */
export function capEvalExprResult(
    result: unknown,
    maxEvents: number = EVAL_EXPR_MAX_EVENTS
): unknown {
    if (!Array.isArray(result) || result.length <= maxEvents || maxEvents <= 0) {
        return result;
    }
    const capped = result.slice(0, maxEvents);
    Object.defineProperty(capped, 'truncated', { value: true, enumerable: false });
    Object.defineProperty(capped, 'total', { value: result.length, enumerable: false });
    return capped;
}

function basenameOf(p: string): string {
    return path.basename(p);
}

function dirOf(p: string): string {
    return path.dirname(p);
}

function numericCol(
    table: ExprTable,
    name: string | undefined
): Array<number | null | undefined> | undefined {
    if (!name || !table.cols[name]) {
        return undefined;
    }
    return table.cols[name].map(v => {
        if (v === null || v === undefined || v === '') {
            return null;
        }
        const n = typeof v === 'number' ? v : Number(v);
        return Number.isFinite(n) ? n : null;
    });
}

function makeStats(): Record<string, unknown> {
    return {
        min: A.min,
        max: A.max,
        mean: A.mean,
        median: A.median,
        std: A.std,
        sum: A.sum,
        count: A.count,
        variance: A.variance,
        stdSample: A.stdSample,
        percentile: A.percentile,
        quantiles: A.quantiles,
        histogram: A.histogram,
        corr: A.corr,
        rolling: A.rolling,
        cumsum: A.cumsum,
        linfit: A.linfit,
        decimate: A.decimate,
        resample: A.resample,
        numeric: A.numeric,
        delta: A.delta,
        pct: A.pct
    };
}

function bindEvents(defaultX: A.NumericSeries | undefined): Record<string, unknown> {
    return {
        crossings: (y: A.NumericSeries, level: number, dir?: A.CrossDirection) =>
            A.crossings(defaultX, y, level, dir),
        firstCross: (y: A.NumericSeries, level: number, dir?: A.CrossDirection) =>
            A.firstCross(defaultX, y, level, dir),
        lastCross: (y: A.NumericSeries, level: number, dir?: A.CrossDirection) =>
            A.lastCross(defaultX, y, level, dir),
        transitions: (y: A.AnySeries) => A.transitions(defaultX, y),
        pulses: (y: A.NumericSeries, level: number) => A.pulses(defaultX, y, level),
        peaks: (y: A.NumericSeries, opts?: A.PeakOptions) => A.peaks(defaultX, y, opts),
        plateaus: (y: A.NumericSeries, tol: number) => A.plateaus(defaultX, y, tol),
        outliers: (y: A.NumericSeries, k?: number) => A.outliers(defaultX, y, k),
        dwell: (y: A.AnySeries, value: number | string) => A.dwell(defaultX, y, value),
        countWhere: (y: A.AnySeries, pred: A.SeriesPredicate) => A.countWhere(y, pred),
        regions: (y: A.AnySeries, pred: A.SeriesPredicate) => A.regions(defaultX, y, pred),
        where: (y: A.AnySeries, pred: A.SeriesPredicate) => A.where(defaultX, y, pred),
        firstWhere: (y: A.AnySeries, pred: A.SeriesPredicate) => A.firstWhere(defaultX, y, pred),
        timeWhen: (y: A.AnySeries, pred: A.SeriesPredicate) => A.timeWhen(defaultX, y, pred),
        maxDwell: (y: A.AnySeries, value: number | string) => A.maxDwell(defaultX, y, value),
        maxRegionWidth: (y: A.AnySeries, pred: A.SeriesPredicate) =>
            A.maxRegionWidth(defaultX, y, pred),
        timeUntil: (y: A.AnySeries, from: string | number, to: string | number) =>
            A.timeUntil(defaultX, y, from, to),
        statePath: (y: A.AnySeries) => A.statePath(y),
        matchesSequence: (y: A.AnySeries, seq: ReadonlyArray<string | number>) =>
            A.matchesSequence(y, seq),
        forwardDelta: A.forwardDelta,
        uniformStep: (y: A.NumericSeries, step: number, opts?: A.StepOptions) =>
            A.uniformStep(y, step, opts),
        stepViolations: (y: A.NumericSeries, step: number, opts?: A.StepOptions) =>
            A.stepViolations(defaultX, y, step, opts),
        isMonotonic: (y: A.NumericSeries, opts?: A.MonoOptions) => A.isMonotonic(y, opts),
        monotonicViolations: (y: A.NumericSeries, opts?: A.MonoOptions) =>
            A.monotonicViolations(defaultX, y, opts),
        implies: (n: number, ante: A.IndexPredicate, cons: A.IndexPredicate) =>
            A.implies(n, ante, cons),
        violationCount: (n: number, ante: A.IndexPredicate, cons: A.IndexPredicate) =>
            A.violationCount(n, ante, cons),
        violations: (n: number, ante: A.IndexPredicate, cons: A.IndexPredicate) =>
            A.violations(defaultX, n, ante, cons),
        withColor: A.withColor
    };
}

export type BuildDashExprCtxOptions = {
    primary: ExprTable;
    /** Absolute path → table (all matched dashboard files). */
    tablesByAbs: Map<string, ExprTable>;
    dashboardX?: string;
    params?: Record<string, number | string>;
    baselineFile?: string;
};

function resolveTableName(
    name: string,
    tablesByAbs: Map<string, ExprTable>
): ExprTable | undefined {
    const abs = path.resolve(name);
    if (tablesByAbs.has(abs)) {
        return tablesByAbs.get(abs);
    }
    // Same precedence as checkDash / webview resolveFile (incl. stem suffix).
    const files = Array.from(tablesByAbs.keys());
    const matched = resolveMatchedSource(name, files);
    if (matched) {
        return tablesByAbs.get(path.resolve(matched));
    }
    return undefined;
}

function buildSrcHandle(
    table: ExprTable,
    tablesByAbs: Map<string, ExprTable>,
    params: Record<string, number | string>,
    dashboardX?: string
): Record<string, unknown> {
    const defaultX = numericCol(table, dashboardX);
    const col = (name: string) => (table.cols[name] ? table.cols[name] : []);
    const stats = makeStats();
    const events = bindEvents(defaultX);
    const handle: Record<string, unknown> = {
        col,
        file: { path: table.file, basename: basenameOf(table.file), dir: dirOf(table.file) },
        data: { rowCount: table.rowCount, headers: table.headers },
        stats,
        events,
        params
    };
    Object.assign(handle, stats, events);
    return handle;
}

/** Build the sandbox context for a primary table (mirrors webview buildCtx). */
export function buildDashExprCtx(opts: BuildDashExprCtxOptions): Record<string, unknown> {
    const { primary, tablesByAbs, dashboardX, params = {}, baselineFile } = opts;
    const defaultX = numericCol(primary, dashboardX);
    const col = (name: string) => (primary.cols[name] ? primary.cols[name] : []);
    const stats = makeStats();
    const events = bindEvents(defaultX);
    const linfitExpr = (a: A.NumericSeries, b?: A.NumericSeries) =>
        b === undefined ? A.linfit(defaultX, a) : A.linfit(a, b);

    const ctx: Record<string, unknown> = {
        col,
        x: col,
        file: {
            path: primary.file,
            basename: basenameOf(primary.file),
            dir: dirOf(primary.file)
        },
        data: { rowCount: primary.rowCount, headers: primary.headers },
        stats,
        events,
        Math,
        src: (name: string) => {
            const t = resolveTableName(String(name), tablesByAbs);
            if (!t) {
                throw new Error(
                    `src('${name}'): unresolved file — include it in the dashboard files ` +
                        '(pass --files for composite / multi-file checks)'
                );
            }
            return buildSrcHandle(t, tablesByAbs, params, dashboardX);
        },
        params
    };
    Object.assign(ctx, stats, events, { linfit: linfitExpr });

    if (baselineFile) {
        const base = tablesByAbs.get(path.resolve(baselineFile));
        if (base) {
            ctx.baseline = buildSrcHandle(base, tablesByAbs, params, dashboardX);
        }
    }
    return ctx;
}

/**
 * Evaluate a dashboard expression. This is a trusted-workspace evaluator with full
 * Node reach (NOT a security sandbox — callers gate it on workspace trust). It runs
 * inside a `vm` context so a wall-clock {@link DASH_EXPR_TIMEOUT_MS} timeout can
 * interrupt a runaway expression. The ctx object is the sandbox, so free identifiers
 * resolve through it exactly as the previous `with (__ctx)` form did; host values in
 * ctx (arrays from `col()`, `Math`, …) keep their identity.
 */
const _dashExprScriptCache = new Map<string, vm.Script>();

function compileDashExpr(expr: string): vm.Script {
    let script = _dashExprScriptCache.get(expr);
    if (!script) {
        script = new vm.Script('with (__ctx) { (' + expr + '); }', {
            filename: 'vsplotter-dash-expr'
        });
        _dashExprScriptCache.set(expr, script);
    }
    return script;
}

export function evalDashExpr(expr: string, ctx: Record<string, unknown>): unknown {
    const sandbox: Record<string, unknown> = { __ctx: ctx };
    // Compiled Script is cached per expression (repeated src()/baseline/annotation
    // evaluations reuse it); a fresh context per call keeps evaluations isolated.
    return compileDashExpr(expr).runInNewContext(sandbox, { timeout: DASH_EXPR_TIMEOUT_MS });
}

/** Format a detail value the way the webview roughly does for checks. */
export function formatExprDetail(value: unknown, format?: string): string {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'number' && Number.isFinite(value) && format) {
        const digits = Number(format);
        if (Number.isFinite(digits) && digits >= 0) {
            return value.toFixed(digits);
        }
    }
    if (typeof value === 'object') {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    return String(value);
}

/** Map an expression result to a gate status (mirrors webview evalCheck). */
export function exprResultToStatus(
    v: unknown,
    severity?: 'error' | 'warn'
): 'pass' | 'warn' | 'fail' {
    if (v === 'pass' || v === 'warn' || v === 'fail') {
        return v;
    }
    if (v) {
        return 'pass';
    }
    return severity === 'warn' ? 'warn' : 'fail';
}
