/**
 * Single-pass evaluation for the dashboard expressions that do not need a
 * retained column array: min/max/mean/std/count of col('…') and comparisons
 * of those aggregates joined by && or ||.
 */
import type { CsvRowIndex } from './csvRowIndex';
import {
    emptyRunningStats,
    pushRunningStat,
    runningMean,
    runningStd,
    scanIndexSync,
    type RowScanner,
    type RunningStats
} from './csvScan';
import type { DashboardDef, DashboardWidget } from './dashboard';
import { ROW_NUM_NAME } from './vsplotter';

export type StreamAgg = 'min' | 'max' | 'mean' | 'std' | 'count';

type Atom = { agg: StreamAgg; col: string };
type CmpOp = '<=' | '>=' | '==' | '!=' | '<' | '>';
type Cmp = { left: Atom; op: CmpOp; right: number };
type Parsed =
    | { kind: 'atom'; atom: Atom }
    | { kind: 'cmp'; cmp: Cmp }
    | { kind: 'and'; parts: Cmp[] }
    | { kind: 'or'; parts: Cmp[] };

const AGG_NAMES = ['min', 'max', 'mean', 'std', 'count'] as const;

const ATOM_RE = /^(min|max|mean|std|count)\(\s*col\(\s*(['"])([\s\S]*?)\2\s*\)\s*\)$/;
const CMP_RE = /^(min|max|mean|std|count)\(\s*col\(\s*(['"])([\s\S]*?)\2\s*\)\s*\)\s*(<=|>=|==|!=|<|>)\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/;

function parseAtom(text: string): Atom | undefined {
    const m = ATOM_RE.exec(text.trim());
    if (!m) {
        return undefined;
    }
    return { agg: m[1] as StreamAgg, col: m[3] };
}

function parseCmp(text: string): Cmp | undefined {
    const m = CMP_RE.exec(text.trim());
    if (!m) {
        return undefined;
    }
    const right = Number(m[5]);
    if (!Number.isFinite(right)) {
        return undefined;
    }
    return {
        left: { agg: m[1] as StreamAgg, col: m[3] },
        op: m[4] as CmpOp,
        right
    };
}

/** Parse a streamable expression, or return undefined when it needs a full column. */
export function parseStreamableDashExpr(expr: string): Parsed | undefined {
    const text = expr.trim();
    if (!text || text.includes('=>') || text.includes('src(')) {
        return undefined;
    }
    if (text.includes('&&') && text.includes('||')) {
        return undefined;
    }
    if (text.includes('&&')) {
        const parts = text.split('&&').map(p => parseCmp(p));
        if (parts.every((p): p is Cmp => !!p)) {
            return { kind: 'and', parts };
        }
        return undefined;
    }
    if (text.includes('||')) {
        const parts = text.split('||').map(p => parseCmp(p));
        if (parts.every((p): p is Cmp => !!p)) {
            return { kind: 'or', parts };
        }
        return undefined;
    }
    const cmp = parseCmp(text);
    if (cmp) {
        return { kind: 'cmp', cmp };
    }
    const atom = parseAtom(text);
    if (atom) {
        return { kind: 'atom', atom };
    }
    return undefined;
}

export function streamableDashExpr(expr: string | undefined): boolean {
    return typeof expr === 'string' && expr.length > 0 && !!parseStreamableDashExpr(expr);
}

/** A planned streaming evaluation: feed `scanner` one pass, then read `result()`. */
export type StreamableExprPlan = { scanner: RowScanner; result(): unknown };

function aggValue(stats: RunningStats | undefined, agg: StreamAgg): number {
    if (!stats || stats.count === 0) {
        return agg === 'count' ? 0 : NaN;
    }
    switch (agg) {
        case 'count': return stats.count;
        case 'min': return stats.min;
        case 'max': return stats.max;
        case 'mean': return runningMean(stats);
        default: return runningStd(stats);
    }
}

function compare(left: number, op: CmpOp, right: number): boolean {
    switch (op) {
        case '<': return left < right;
        case '>': return left > right;
        case '<=': return left <= right;
        case '>=': return left >= right;
        case '==': return left === right;
        case '!=': return left !== right;
        default: return false;
    }
}

function atomsOf(parsed: Parsed): Atom[] {
    if (parsed.kind === 'atom') {
        return [parsed.atom];
    }
    if (parsed.kind === 'cmp') {
        return [parsed.cmp.left];
    }
    return parsed.parts.map(p => p.left);
}

/**
 * Plan `expr` as one scanner, or return `undefined` when it is outside the
 * whitelist. Values follow `analysis.ts`: only finite numbers count, so blank
 * cells and text are skipped exactly as `col()` sees them after a full parse.
 */
export function planStreamableExpr(expr: string): StreamableExprPlan | undefined {
    const parsed = parseStreamableDashExpr(expr);
    if (!parsed) {
        return undefined;
    }
    const atoms = atomsOf(parsed);
    const names = Array.from(new Set(atoms.map(a => a.col)));
    const stats = new Map<string, RunningStats>();
    for (const name of names) {
        stats.set(name, emptyRunningStats());
    }
    const scanner: RowScanner = {
        columns: names.filter(n => n !== ROW_NUM_NAME),
        visit(ordinal, row) {
            for (const name of names) {
                const raw = name === ROW_NUM_NAME ? ordinal + 1 : row[name];
                if (typeof raw === 'number' && Number.isFinite(raw)) {
                    pushRunningStat(stats.get(name)!, raw);
                }
            }
        }
    };
    const result = (): unknown => {
        const valueOf = (atom: Atom) => aggValue(stats.get(atom.col), atom.agg);
        if (parsed.kind === 'atom') {
            return valueOf(parsed.atom);
        }
        const cmpVal = (cmp: Cmp) => compare(valueOf(cmp.left), cmp.op, cmp.right);
        if (parsed.kind === 'cmp') {
            return cmpVal(parsed.cmp);
        }
        if (parsed.kind === 'and') {
            return parsed.parts.every(cmpVal);
        }
        return parsed.parts.some(cmpVal);
    };
    return { scanner, result };
}

/**
 * Evaluate `expr` with one column scan. Returns `undefined` when `expr` is
 * outside the whitelist (caller should parse the file).
 */
export function tryEvalStreamableExpr(index: CsvRowIndex, expr: string): unknown | undefined {
    const plan = planStreamableExpr(expr);
    if (!plan) {
        return undefined;
    }
    scanIndexSync(index, [plan.scanner]);
    return plan.result();
}

export function streamableAggNames(): readonly string[] {
    return AGG_NAMES;
}

function widgetIsLazySafe(widget: DashboardWidget): boolean {
    switch (widget.type) {
        case 'markdown':
        case 'grid':
            return true;
        case 'plot':
            return !widget.plotComputedColumns
                && typeof widget.annotations !== 'string';
        case 'stat':
        case 'check':
        case 'events':
        case 'compare':
            return true;
        case 'kpis':
            return widget.items.every(item => widgetIsLazySafe(item));
        case 'gate':
            return typeof widget.annotations !== 'string'
                && (widget.checks || []).every(check => widgetIsLazySafe(check));
        case 'verdict':
        case 'rollup':
            return true;
        default:
            return false;
    }
}

/**
 * True when a JSON dashboard can open from an offset index. Checks and stats
 * that cannot stream still render from the preview and offer a full-file
 * action. HTML/hook dashboards, formula plots, and string plot annotations
 * stay on the size-gate.
 */
export function dashboardDefIsLazySafe(def: Pick<DashboardDef, 'widgets' | 'html' | 'hook'>): boolean {
    if (def.html || def.hook) {
        return false;
    }
    const widgets = def.widgets;
    if (!widgets || widgets.length === 0) {
        return false;
    }
    return widgets.every(widgetIsLazySafe);
}
