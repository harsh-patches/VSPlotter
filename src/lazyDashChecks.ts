/**
 * Full-file dashboard checks that reduce to a constant-memory scan of a CSV
 * offset index: limits, equals / latest, timing gates, monotonic, uniform
 * step, and crossing counts. Anything else stays on the preview.
 */
import { forwardDelta, type MonoDirection } from './analysis';
import type { CsvRowIndex } from './csvRowIndex';
import { scanIndexSync, type RowScanner } from './csvScan';
import {
    evalLimitGate,
    interpolateParamsInLimit,
    isValidLimitSpec,
    isValidTimingSpec,
    resolveMatchedSource,
    type GateStatus,
    type LimitSpec,
    type TimingSpec
} from './dashboard';
import { exprResultToStatus } from './cli/evalDashExpr';
import { planStreamableExpr } from './lazyDashExpr';
import { ROW_NUM_NAME } from './vsplotter';

export const CHECK_FAILURE_CAP = 10_000;

export type LazyCheckResult = {
    fullFile: true;
    state: 'pass' | 'warn' | 'fail' | 'err';
    detail: string | null;
    failuresTruncated?: boolean;
};

export type CheckLike = {
    type?: string;
    label?: string;
    value?: string;
    limits?: LimitSpec;
    timing?: TimingSpec;
    when?: unknown;
    severity?: 'error' | 'warn';
    format?: string;
    source?: string;
    title?: string;
    checks?: CheckLike[];
    items?: CheckLike[];
};

type CompareOp = '===' | '!==' | '>' | '<' | '<=' | '>=';

type CompareCheck = {
    column: string;
    op: CompareOp;
    literal: string | number;
    latest: boolean;
};

/** `analysis.ts` semantics: only values already typed as finite numbers count. */
function typedNum(v: unknown): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** `evalLimitGate` semantics: skip blanks, then `Number()` (numeric text counts). */
function limitNum(v: unknown): number | null {
    if (v === null || v === undefined || v === '') {
        return null;
    }
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
}

function xAt(x: number | null, index: number): number {
    return x === null ? index : x;
}

function worse(a: GateStatus, b: GateStatus): GateStatus {
    const rank = { pass: 0, warn: 1, fail: 2 };
    return rank[b] > rank[a] ? b : a;
}

function unescapeCol(body: string): string {
    return body.replace(/\\'/g, "'").replace(/\\\\/g, '\\');
}

function parseLiteral(text: string): string | number {
    const quoted = text.match(/^'((?:\\'|[^'])*)'$/);
    if (quoted) {
        return unescapeCol(quoted[1]);
    }
    const n = Number(text);
    if (Number.isFinite(n) && String(n) === text.trim()) {
        return n;
    }
    return text;
}

/** Equals / Latest equals expressions written by the dashboard editor. */
export function parseCompareCheck(expr: string): CompareCheck | undefined {
    const op = '(===|!==|>=|<=|>|<)';
    const col = "col\\('((?:\\\\.|[^'])*)'\\)";
    const latest = expr.match(new RegExp('^' + col + '\\[data\\.rowCount - 1\\] ' + op + ' (.*)$'));
    if (latest) {
        return {
            column: unescapeCol(latest[1]),
            op: latest[2] as CompareOp,
            literal: parseLiteral(latest[3]),
            latest: true
        };
    }
    const all = expr.match(new RegExp(
        '^data\\.rowCount > 0 && countWhere\\(' + col + ', v => v ' + op + ' (.*)\\) === data\\.rowCount$'
    ));
    if (all) {
        return {
            column: unescapeCol(all[1]),
            op: all[2] as CompareOp,
            literal: parseLiteral(all[3]),
            latest: false
        };
    }
    return undefined;
}

function compare(v: unknown, op: CompareOp, literal: string | number): boolean {
    switch (op) {
        case '===': return v === literal;
        case '!==': return v !== literal;
        case '>': return (v as number) > (literal as number);
        case '<': return (v as number) < (literal as number);
        case '<=': return (v as number) <= (literal as number);
        case '>=': return (v as number) >= (literal as number);
        default: return false;
    }
}

type MonoOpts = { direction: MonoDirection; tol: number; modulus?: number };
type StepOpts = { step: number; tol: number; modulus?: number };
type CrossOpts = { column: string; level: number; dir: 'rising' | 'falling' | 'both'; max: number };

function parseOptsObject(text: string): Record<string, string | number> {
    const out: Record<string, string | number> = {};
    const body = text.trim().replace(/^\{/, '').replace(/\}$/, '');
    if (!body.trim()) {
        return out;
    }
    for (const part of body.split(',')) {
        const m = part.trim().match(/^(\w+)\s*:\s*(.+)$/);
        if (!m) {
            continue;
        }
        const raw = m[2].trim().replace(/^['"]|['"]$/g, '');
        const n = Number(raw);
        out[m[1]] = Number.isFinite(n) && String(n) === raw ? n : raw;
    }
    return out;
}

function parseMonotonic(expr: string): { column: string; opts: MonoOpts } | undefined {
    const m = expr.match(/^isMonotonic\(\s*col\('((?:\\.|[^'])*)'\)\s*(?:,\s*(\{[^}]*\}))?\s*\)$/);
    if (!m) {
        return undefined;
    }
    const opts = m[2] ? parseOptsObject(m[2]) : {};
    const direction = opts.direction;
    const allowed: MonoDirection[] = ['increasing', 'nondecreasing', 'decreasing', 'nonincreasing'];
    return {
        column: unescapeCol(m[1]),
        opts: {
            direction: typeof direction === 'string' && (allowed as string[]).includes(direction)
                ? direction as MonoDirection
                : 'nondecreasing',
            tol: typeof opts.tol === 'number' ? opts.tol : 0,
            modulus: typeof opts.modulus === 'number' ? opts.modulus : undefined
        }
    };
}

function parseStep(expr: string): { column: string; opts: StepOpts } | undefined {
    const m = expr.match(/^uniformStep\(\s*col\('((?:\\.|[^'])*)'\)\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(?:,\s*(\{[^}]*\}))?\s*\)$/);
    if (!m) {
        return undefined;
    }
    const opts = m[3] ? parseOptsObject(m[3]) : {};
    return {
        column: unescapeCol(m[1]),
        opts: {
            step: Number(m[2]),
            tol: typeof opts.tol === 'number' ? opts.tol : 0,
            modulus: typeof opts.modulus === 'number' ? opts.modulus : undefined
        }
    };
}

function parseCrossings(expr: string): CrossOpts | undefined {
    const m = expr.match(/^crossings\(\s*col\('((?:\\.|[^'])*)'\)\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*,\s*'((?:\\'|[^'])*)')?\s*\)\.length <= ([+-]?(?:\d+\.?\d*|\.\d+))$/);
    if (!m) {
        return undefined;
    }
    const dir = m[3] ? unescapeCol(m[3]) : 'both';
    if (dir !== 'rising' && dir !== 'falling' && dir !== 'both') {
        return undefined;
    }
    return {
        column: unescapeCol(m[1]),
        level: Number(m[2]),
        dir,
        max: Number(m[4])
    };
}

function monoOk(delta: number, direction: MonoDirection, modulus: number | undefined, tol: number): boolean {
    if (typeof modulus === 'number' && Number.isFinite(modulus) && modulus > 0) {
        const half = modulus / 2;
        switch (direction) {
            case 'increasing': return delta > 0 && delta <= half;
            case 'nondecreasing': return delta >= 0 && delta <= half;
            case 'decreasing': return delta > half;
            case 'nonincreasing': return delta === 0 || delta > half;
            default: return false;
        }
    }
    switch (direction) {
        case 'increasing': return delta > tol;
        case 'nondecreasing': return delta >= -tol;
        case 'decreasing': return delta < -tol;
        case 'nonincreasing': return delta <= tol;
        default: return false;
    }
}

function kmpFail(seq: Array<string | number>): number[] {
    const fail = new Array<number>(seq.length).fill(0);
    let j = 0;
    for (let i = 1; i < seq.length; i++) {
        while (j > 0 && seq[i] !== seq[j]) {
            j = fail[j - 1];
        }
        if (seq[i] === seq[j]) {
            j++;
        }
        fail[i] = j;
    }
    return fail;
}

type ScanRow = Record<string, unknown>;

/** One streamed check: feed `scanner` a pass over the file, then call `finish`. */
export type CheckPlan = { scanner: RowScanner; finish(): LazyCheckResult };

function cell(row: ScanRow, name: string, ordinal: number): unknown {
    if (name === ROW_NUM_NAME) {
        return ordinal + 1;
    }
    return row[name];
}

function planLimits(limit: LimitSpec, params: Record<string, number | string>): CheckPlan {
    const resolved = interpolateParamsInLimit(limit, params);
    const column = resolved.column || '';
    let seriesMin = Infinity;
    let seriesMax = -Infinity;
    let count = 0;
    return {
        scanner: {
            columns: [column],
            visit: (ordinal, row) => {
                const n = limitNum(cell(row, column, ordinal));
                if (n === null) {
                    return;
                }
                count++;
                if (n < seriesMin) {
                    seriesMin = n;
                }
                if (n > seriesMax) {
                    seriesMax = n;
                }
            }
        },
        finish: () => {
            const gate = evalLimitGate(resolved, count ? [seriesMin, seriesMax] : []);
            return { fullFile: true, state: gate.status, detail: gate.detail };
        }
    };
}

function planCompare(spec: CompareCheck): CheckPlan {
    let matched = 0;
    let seen = 0;
    let last: unknown = undefined;
    return {
        scanner: {
            columns: [spec.column],
            visit: (ordinal, row) => {
                const raw = cell(row, spec.column, ordinal);
                const v = raw === undefined ? null : raw;
                seen++;
                last = v;
                if (compare(v, spec.op, spec.literal)) {
                    matched++;
                }
            }
        },
        finish: () => {
            if (spec.latest) {
                const ok = seen > 0 && compare(last === undefined ? null : last, spec.op, spec.literal);
                return {
                    fullFile: true,
                    state: ok ? 'pass' : 'fail',
                    detail: seen > 0 ? String(last) : 'empty'
                };
            }
            const ok = seen > 0 && matched === seen;
            return { fullFile: true, state: ok ? 'pass' : 'fail', detail: `${matched}/${seen}` };
        }
    };
}

function planMonotonic(column: string, opts: MonoOpts): CheckPlan {
    let prev: number | null = null;
    let breaks = 0;
    return {
        scanner: {
            columns: [column],
            visit: (ordinal, row) => {
                const y = typedNum(cell(row, column, ordinal));
                if (y === null) {
                    return;
                }
                if (prev !== null) {
                    const d = forwardDelta(prev, y, opts.modulus);
                    if (!monoOk(d, opts.direction, opts.modulus, opts.tol)) {
                        breaks++;
                    }
                }
                prev = y;
            }
        },
        finish: () => ({
            fullFile: true,
            state: breaks === 0 ? 'pass' : 'fail',
            detail: `${breaks} breaks`,
            failuresTruncated: breaks > CHECK_FAILURE_CAP || undefined
        })
    };
}

function planStep(column: string, opts: StepOpts): CheckPlan | undefined {
    if (!Number.isFinite(opts.step)) {
        return undefined;
    }
    let prev: number | null = null;
    let bad = 0;
    return {
        scanner: {
            columns: [column],
            visit: (ordinal, row) => {
                const y = typedNum(cell(row, column, ordinal));
                if (y === null) {
                    return;
                }
                if (prev !== null) {
                    const d = forwardDelta(prev, y, opts.modulus);
                    if (Math.abs(d - opts.step) > opts.tol) {
                        bad++;
                    }
                }
                prev = y;
            }
        },
        finish: () => ({
            fullFile: true,
            state: bad === 0 ? 'pass' : 'fail',
            detail: `${bad} bad steps`,
            failuresTruncated: bad > CHECK_FAILURE_CAP || undefined
        })
    };
}

function planCrossings(spec: CrossOpts): CheckPlan {
    let prev: number | null = null;
    let count = 0;
    const levelOk = Number.isFinite(spec.level);
    return {
        scanner: {
            columns: levelOk ? [spec.column] : [],
            visit: (ordinal, row) => {
                if (!levelOk) {
                    return;
                }
                const y = typedNum(cell(row, spec.column, ordinal));
                if (y === null) {
                    return;
                }
                if (prev !== null) {
                    const rising = prev < spec.level && y >= spec.level && (spec.dir === 'rising' || spec.dir === 'both');
                    const falling = prev > spec.level && y <= spec.level && (spec.dir === 'falling' || spec.dir === 'both');
                    if (rising || falling) {
                        count++;
                    }
                }
                prev = y;
            }
        },
        finish: () => ({
            fullFile: true,
            state: count <= spec.max ? 'pass' : 'fail',
            detail: `${count} crossings`,
            failuresTruncated: count > CHECK_FAILURE_CAP || undefined
        })
    };
}

function planTiming(spec: TimingSpec, xName: string | undefined): CheckPlan {
    const column = spec.column;
    const cols = [column];
    if (xName && xName !== column) {
        cols.push(xName);
    }
    const seq = Array.isArray(spec.sequence) ? spec.sequence : [];
    const fail = seq.length ? kmpFail(seq) : [];
    let seqLen = 0;
    let seqOk = seq.length === 0;
    let haveState = false;
    let prevState: string | number | null = null;

    let x0: number | null = null;
    let enterX: number | null = null;
    let enterSeen = false;

    const holdValue = spec.hold !== undefined ? spec.hold : spec.enter;
    const trackHold = holdValue !== undefined && (
        Number.isFinite(spec.holdMin as number) ||
        Number.isFinite(spec.holdMax as number) ||
        Number.isFinite(spec.warnHoldMin as number)
    );
    let inHold = false;
    let holdStartX = 0;
    let bestHold = 0;
    let lastOrd = -1;
    let lastX = 0;

    let beenFrom = false;
    let leaveX: number | null = null;
    let gap: number | null = null;
    const trackGap = spec.from !== undefined && spec.to !== undefined && (
        Number.isFinite(spec.gapMax as number) || Number.isFinite(spec.warnGapMax as number)
    );

    const visit = (ordinal: number, row: ScanRow) => {
        const rawX = xName ? limitNum(cell(row, xName, ordinal)) : null;
        const x = xAt(rawX, ordinal);
        if (x0 === null && rawX !== null) {
            x0 = rawX;
        }
        lastOrd = ordinal;
        lastX = x;
        const y = cell(row, column, ordinal);
        const present = y !== null && y !== undefined && !(typeof y === 'number' && !Number.isFinite(y));

        if (spec.enter !== undefined && !enterSeen && y === spec.enter) {
            enterSeen = true;
            enterX = x;
        }

        if (trackHold && holdValue !== undefined) {
            const on = y === holdValue;
            if (on && !inHold) {
                inHold = true;
                holdStartX = x;
            } else if (!on && inHold) {
                const width = x - holdStartX;
                if (width > bestHold) {
                    bestHold = width;
                }
                inHold = false;
            }
        }

        if (trackGap && gap === null && present) {
            if (y === spec.from) {
                beenFrom = true;
            } else if (beenFrom && leaveX === null) {
                leaveX = x;
            }
            if (leaveX !== null && y === spec.to) {
                gap = x - leaveX;
            }
        }

        if (seq.length && present && (!haveState || y !== prevState)) {
            const token = y as string | number;
            while (seqLen > 0 && token !== seq[seqLen]) {
                seqLen = fail[seqLen - 1];
            }
            if (token === seq[seqLen]) {
                seqLen++;
            }
            if (seqLen === seq.length) {
                seqOk = true;
            }
            prevState = token;
            haveState = true;
        }
    };

    const finish = (): LazyCheckResult => {
        if (trackHold && inHold && lastOrd >= 0) {
            const width = lastX - holdStartX;
            if (width > bestHold) {
                bestHold = width;
            }
        }

        let status: GateStatus = 'pass';
        const parts: string[] = [];
        const xOrigin = x0 === null ? 0 : x0;
        if (spec.enter !== undefined && (Number.isFinite(spec.within as number) || Number.isFinite(spec.warnWithin as number))) {
            if (!enterSeen || enterX === null) {
                status = worse(status, 'fail');
                parts.push(`enter ${String(spec.enter)}: missing`);
            } else {
                const elapsed = enterX - xOrigin;
                parts.push(`enter@${elapsed}`);
                if (Number.isFinite(spec.within as number) && elapsed > (spec.within as number)) {
                    status = worse(status, 'fail');
                } else if (Number.isFinite(spec.warnWithin as number) && elapsed > (spec.warnWithin as number)) {
                    status = worse(status, 'warn');
                }
            }
        }
        if (trackHold) {
            parts.push(`hold(${String(holdValue)})=${bestHold}`);
            if (Number.isFinite(spec.holdMin as number) && bestHold < (spec.holdMin as number)) {
                status = worse(status, 'fail');
            } else if (Number.isFinite(spec.warnHoldMin as number) && bestHold < (spec.warnHoldMin as number)) {
                status = worse(status, 'warn');
            }
            if (Number.isFinite(spec.holdMax as number) && bestHold > (spec.holdMax as number)) {
                status = worse(status, 'fail');
            }
        }
        if (seq.length) {
            parts.push(seqOk ? 'sequence ok' : 'sequence miss');
            if (!seqOk) {
                status = worse(status, 'fail');
            }
        }
        if (trackGap) {
            if (gap === null) {
                status = worse(status, 'fail');
                parts.push(`gap ${String(spec.from)}→${String(spec.to)}: n/a`);
            } else {
                parts.push(`gap=${gap}`);
                if (Number.isFinite(spec.gapMax as number) && gap > (spec.gapMax as number)) {
                    status = worse(status, 'fail');
                } else if (Number.isFinite(spec.warnGapMax as number) && gap > (spec.warnGapMax as number)) {
                    status = worse(status, 'warn');
                }
            }
        }
        return {
            fullFile: true,
            state: status,
            detail: parts.length ? parts.join('; ') : (spec.label || 'timing')
        };
    };
    return { scanner: { columns: cols, visit }, finish };
}

function planExpr(expr: string, severity?: 'error' | 'warn'): CheckPlan | undefined {
    const plan = planStreamableExpr(expr);
    if (!plan) {
        return undefined;
    }
    return {
        scanner: plan.scanner,
        finish: () => {
            const streamed = plan.result();
            return {
                fullFile: true,
                state: exprResultToStatus(streamed, severity),
                detail: typeof streamed === 'number' ? String(streamed) : null
            };
        }
    };
}

/** True for value expressions the editor writes as structured checks (equals, monotonic, step, crossings). */
export function isStructuredValueCheck(value: string): boolean {
    return !!(parseCompareCheck(value) || parseMonotonic(value) || parseStep(value) || parseCrossings(value));
}

/**
 * Plan a structured check as one scanner, or return undefined when it has to
 * stay on the preview (percentile, when, arbitrary expressions, hooks).
 * Precedence matches the page: when, then timing, then limits, then value.
 */
export function planDashboardCheck(
    widget: CheckLike,
    xName: string | undefined,
    params: Record<string, number | string> = {}
): CheckPlan | undefined {
    if (widget.when) {
        return undefined;
    }
    if (widget.timing && isValidTimingSpec(widget.timing)) {
        return planTiming(widget.timing, xName);
    }
    if (widget.limits && isValidLimitSpec(widget.limits, true)) {
        return planLimits(widget.limits, params);
    }
    if (typeof widget.value === 'string' && widget.value.length) {
        const cmp = parseCompareCheck(widget.value);
        if (cmp) {
            return planCompare(cmp);
        }
        const mono = parseMonotonic(widget.value);
        if (mono) {
            return planMonotonic(mono.column, mono.opts);
        }
        const step = parseStep(widget.value);
        if (step) {
            return planStep(step.column, step.opts);
        }
        const cross = parseCrossings(widget.value);
        if (cross) {
            return planCrossings(cross);
        }
        return planExpr(widget.value, widget.severity);
    }
    return undefined;
}

/** Full-file result for one check (one pass), or undefined when it cannot stream. */
export function tryStreamDashboardCheck(
    index: CsvRowIndex,
    widget: CheckLike,
    xName: string | undefined,
    params: Record<string, number | string> = {}
): LazyCheckResult | undefined {
    const plan = planDashboardCheck(widget, xName, params);
    if (!plan) {
        return undefined;
    }
    scanIndexSync(index, [plan.scanner]);
    return plan.finish();
}

/** Stable identity for a precomputed check result. Keep in sync with dashboard.js. */
export function lazyCheckKey(widget: CheckLike): string {
    return JSON.stringify({
        label: widget.label || '',
        value: widget.value || '',
        limits: widget.limits || null,
        timing: widget.timing || null,
        when: widget.when || null,
        severity: widget.severity || '',
        format: widget.format || ''
    });
}

function limitsUseParamRef(limit: LimitSpec | undefined): boolean {
    if (!limit) {
        return false;
    }
    for (const key of ['min', 'max', 'warnMin', 'warnMax'] as const) {
        if (typeof limit[key] === 'string') {
            return true;
        }
    }
    return false;
}

/**
 * Flatten the check widgets a dashboard can precompute: top-level checks, KPI
 * items, gate primaries, and gate children. Param-bound limits are left out so
 * a live parameter change is never answered from a stale result.
 */
export function collectPrecomputableChecks(widgets: CheckLike[] | undefined): CheckLike[] {
    const out: CheckLike[] = [];
    const record = (widget: CheckLike) => {
        const checkish = widget.type === 'check'
            || widget.limits || widget.timing || widget.value;
        if (checkish && !limitsUseParamRef(widget.limits)) {
            out.push(widget);
        }
    };
    const visit = (list: CheckLike[] | undefined) => {
        for (const widget of list || []) {
            if (widget.type === 'kpis' && widget.items) {
                visit(widget.items);
                continue;
            }
            if (widget.type === 'gate') {
                const hasPrimary = (widget.value && String(widget.value).length)
                    || widget.limits || widget.timing || widget.when;
                if (hasPrimary) {
                    record({
                        type: 'check',
                        label: widget.label || widget.title || 'Gate',
                        value: widget.value,
                        limits: widget.limits,
                        timing: widget.timing,
                        when: widget.when,
                        severity: widget.severity,
                        format: widget.format,
                        source: widget.source
                    });
                }
                visit(widget.checks);
                continue;
            }
            record(widget);
        }
    };
    visit(widgets);
    return out;
}

/** The files a check reads: its resolved `source`, or every dashboard file. */
export function checkTargetFiles(widget: CheckLike, files: string[]): string[] {
    if (!widget.source) {
        return files;
    }
    const hit = resolveMatchedSource(widget.source, files);
    return hit ? [hit] : [];
}

/** Plans for every streamable check on one file, keyed like {@link precomputeLazyCheckResults}. */
export function planChecksForFile(
    checks: CheckLike[],
    file: string,
    files: string[],
    xName: string | undefined,
    params: Record<string, number | string>
): Map<string, CheckPlan> {
    const plans = new Map<string, CheckPlan>();
    for (const widget of checks) {
        if (!checkTargetFiles(widget, files).includes(file)) {
            continue;
        }
        const key = file + '\0' + lazyCheckKey(widget);
        if (plans.has(key)) {
            continue;
        }
        const plan = planDashboardCheck(widget, xName, params);
        if (plan) {
            plans.set(key, plan);
        }
    }
    return plans;
}

/**
 * Map `file + '\\0' + lazyCheckKey(widget)` → streamed result. Each indexed
 * file is read once for all of its checks.
 */
export function precomputeLazyCheckResults(
    widgets: CheckLike[] | undefined,
    indexes: Map<string, CsvRowIndex>,
    files: string[],
    xName: string | undefined,
    params: Record<string, number | string>
): Record<string, LazyCheckResult> {
    const out: Record<string, LazyCheckResult> = {};
    const checks = collectPrecomputableChecks(widgets);
    for (const file of files) {
        const index = indexes.get(file);
        if (!index) {
            continue;
        }
        const plans = planChecksForFile(checks, file, files, xName, params);
        scanIndexSync(index, Array.from(plans.values(), p => p.scanner));
        for (const [key, plan] of plans) {
            out[key] = plan.finish();
        }
    }
    return out;
}
