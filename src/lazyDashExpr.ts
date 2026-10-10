/**
 * Single-pass evaluation for the dashboard expressions that do not need a
 * retained column array: min/max/mean/std/count of col('…') and comparisons
 * of those aggregates joined by && or ||.
 */
import { readCsvRowBlock, type CsvRowIndex } from './csvRowIndex';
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

type ColStats = { count: number; min: number; max: number; sum: number; sumSq: number };

function emptyStats(): ColStats {
    return { count: 0, min: Infinity, max: -Infinity, sum: 0, sumSq: 0 };
}

function aggValue(stats: ColStats | undefined, agg: StreamAgg): number {
    if (!stats || stats.count === 0) {
        return agg === 'count' ? 0 : NaN;
    }
    if (agg === 'count') {
        return stats.count;
    }
    if (agg === 'min') {
        return stats.min;
    }
    if (agg === 'max') {
        return stats.max;
    }
    if (agg === 'mean') {
        return stats.sum / stats.count;
    }
    const mean = stats.sum / stats.count;
    return Math.sqrt(Math.max(0, stats.sumSq / stats.count - mean * mean));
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
 * Evaluate `expr` with one column scan. Returns `undefined` when `expr` is
 * outside the whitelist (caller should parse the file).
 */
export function tryEvalStreamableExpr(index: CsvRowIndex, expr: string): unknown | undefined {
    const parsed = parseStreamableDashExpr(expr);
    if (!parsed) {
        return undefined;
    }
    const atoms = atomsOf(parsed);
    const names = Array.from(new Set(atoms.map(a => a.col)));
    const stats = new Map<string, ColStats>();
    for (const name of names) {
        stats.set(name, emptyStats());
    }
    const physical = names.filter(n => n !== ROW_NUM_NAME);
    const block = 8192;
    for (let start = 0; start < index.rowCount; start += block) {
        const rows = readCsvRowBlock(index, start, block, {
            convertNumericColumns: true,
            columnsToInclude: physical.length ? physical : undefined
        });
        for (let i = 0; i < rows.length; i++) {
            const ordinal = start + i;
            for (const name of names) {
                const raw = name === ROW_NUM_NAME ? ordinal + 1 : rows[i][name];
                const n = typeof raw === 'number' ? raw : Number(raw);
                if (!Number.isFinite(n)) {
                    continue;
                }
                const s = stats.get(name)!;
                s.count++;
                if (n < s.min) {
                    s.min = n;
                }
                if (n > s.max) {
                    s.max = n;
                }
                s.sum += n;
                s.sumSq += n * n;
            }
        }
    }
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
}

export function streamableAggNames(): readonly string[] {
    return AGG_NAMES;
}

function detailsAreStreamable(widget: {
    detail?: string;
    detailPass?: string;
    detailFail?: string;
    detailWarn?: string;
}): boolean {
    const fields = [widget.detail, widget.detailPass, widget.detailFail, widget.detailWarn];
    return fields.every(f => f === undefined || f.length === 0 || streamableDashExpr(f));
}

function checkIsLazySafe(widget: {
    value?: string;
    limits?: unknown;
    timing?: unknown;
    when?: unknown;
    detail?: string;
    detailPass?: string;
    detailFail?: string;
    detailWarn?: string;
}): boolean {
    if (widget.when || widget.timing) {
        return false;
    }
    if (!detailsAreStreamable(widget)) {
        return false;
    }
    if (widget.value && widget.value.length > 0) {
        return streamableDashExpr(widget.value);
    }
    return !!widget.limits;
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
            return streamableDashExpr(widget.value);
        case 'check':
            return checkIsLazySafe(widget);
        case 'kpis':
            return widget.items.every(item => widgetIsLazySafe(item));
        case 'gate':
            return typeof widget.annotations !== 'string'
                && checkIsLazySafe(widget)
                && (widget.checks || []).every(checkIsLazySafe);
        case 'verdict':
        case 'rollup':
            return true;
        default:
            return false;
    }
}

/**
 * True when every JSON widget can be served from an offset index (plots, grids,
 * and single-pass stats/checks). HTML/hook dashboards stay on the size-gate.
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
