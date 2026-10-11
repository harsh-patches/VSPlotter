/**
 * Full-file dashboard checks that reduce to a constant-memory scan of a CSV
 * offset index: limits, equals / latest, timing gates, monotonic, uniform
 * step, and crossing counts. Anything else stays on the preview.
 */
import { forwardDelta, type MonoDirection } from './analysis';
import { readCsvRowBlock, type CsvRowIndex } from './csvRowIndex';
import {
    evalLimitGate,
    interpolateParamsInLimit,
    isValidLimitSpec,
    isValidTimingSpec,
    type GateStatus,
    type LimitSpec,
    type TimingSpec
} from './dashboard';
import { exprResultToStatus } from './cli/evalDashExpr';
import { tryEvalStreamableExpr } from './lazyDashExpr';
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

const BLOCK = 8192;

function finiteNum(v: unknown): number | null {
    if (typeof v === 'number' && Number.isFinite(v)) {
        return v;
    }
    if (typeof v === 'string' && v.trim() !== '') {
        const n = Number(v);
        if (Number.isFinite(n)) {
            return n;
        }
    }
    return null;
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

type ScanRow = Record<string, string | number | null | undefined>;

function forEachRow(
    index: CsvRowIndex,
    columns: string[],
    visit: (ordinal: number, row: ScanRow) => void
): void {
    const physical = columns.filter(c => c && c !== ROW_NUM_NAME);
    for (let start = 0; start < index.rowCount; start += BLOCK) {
        const rows = readCsvRowBlock(index, start, BLOCK, {
            convertNumericColumns: true,
            columnsToInclude: physical.length ? physical : undefined
        });
        for (let i = 0; i < rows.length; i++) {
            visit(start + i, rows[i] as ScanRow);
        }
    }
}

function cell(row: ScanRow, name: string, ordinal: number): unknown {
    if (name === ROW_NUM_NAME) {
        return ordinal + 1;
    }
    return row[name];
}

function streamLimits(
    index: CsvRowIndex,
    limit: LimitSpec,
    params: Record<string, number | string>
): LazyCheckResult {
    const resolved = interpolateParamsInLimit(limit, params);
    const column = resolved.column || '';
    let seriesMin = Infinity;
    let seriesMax = -Infinity;
    let count = 0;
    forEachRow(index, [column], (_ord, row) => {
        const n = finiteNum(row[column]);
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
    });
    const gate = evalLimitGate(resolved, count ? [seriesMin, seriesMax] : []);
    return { fullFile: true, state: gate.status, detail: gate.detail };
}

function streamCompare(index: CsvRowIndex, spec: CompareCheck): LazyCheckResult {
    let matched = 0;
    let last: unknown = undefined;
    const n = index.rowCount;
    forEachRow(index, [spec.column], (ordinal, row) => {
        const v = cell(row, spec.column, ordinal);
        last = v === undefined ? null : v;
        if (compare(v === undefined ? null : v, spec.op, spec.literal)) {
            matched++;
        }
    });
    if (spec.latest) {
        const ok = n > 0 && compare(last === undefined ? null : last, spec.op, spec.literal);
        return {
            fullFile: true,
            state: ok ? 'pass' : 'fail',
            detail: n > 0 ? String(last) : 'empty'
        };
    }
    const ok = n > 0 && matched === n;
    return {
        fullFile: true,
        state: ok ? 'pass' : 'fail',
        detail: `${matched}/${n}`
    };
}

function streamMonotonic(index: CsvRowIndex, column: string, opts: MonoOpts, xName?: string): LazyCheckResult {
    let prev: number | null = null;
    let breaks = 0;
    const cols = xName && xName !== column ? [column, xName] : [column];
    forEachRow(index, cols, (ordinal, row) => {
        const y = finiteNum(cell(row, column, ordinal));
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
    });
    const truncated = breaks > CHECK_FAILURE_CAP;
    return {
        fullFile: true,
        state: breaks === 0 ? 'pass' : 'fail',
        detail: `${breaks} breaks`,
        failuresTruncated: truncated || undefined
    };
}

function streamStep(index: CsvRowIndex, column: string, opts: StepOpts): LazyCheckResult {
    let prev: number | null = null;
    let bad = 0;
    if (!Number.isFinite(opts.step)) {
        return { fullFile: true, state: 'fail', detail: '0 bad steps' };
    }
    forEachRow(index, [column], (ordinal, row) => {
        const y = finiteNum(cell(row, column, ordinal));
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
    });
    return {
        fullFile: true,
        state: bad === 0 ? 'pass' : 'fail',
        detail: `${bad} bad steps`,
        failuresTruncated: bad > CHECK_FAILURE_CAP || undefined
    };
}

function streamCrossings(index: CsvRowIndex, spec: CrossOpts, xName?: string): LazyCheckResult {
    let prev: { x: number; y: number } | null = null;
    let count = 0;
    const cols = xName && xName !== spec.column ? [spec.column, xName] : [spec.column];
    if (!Number.isFinite(spec.level)) {
        return { fullFile: true, state: spec.max >= 0 ? 'pass' : 'fail', detail: '0 crossings' };
    }
    forEachRow(index, cols, (ordinal, row) => {
        const y = finiteNum(cell(row, spec.column, ordinal));
        if (y === null) {
            return;
        }
        const x = xName ? finiteNum(cell(row, xName, ordinal)) : null;
        const pt = { x: xAt(x, ordinal), y };
        if (prev) {
            const rising = prev.y < spec.level && y >= spec.level && (spec.dir === 'rising' || spec.dir === 'both');
            const falling = prev.y > spec.level && y <= spec.level && (spec.dir === 'falling' || spec.dir === 'both');
            if (rising || falling) {
                count++;
            }
        }
        prev = pt;
    });
    return {
        fullFile: true,
        state: count <= spec.max ? 'pass' : 'fail',
        detail: `${count} crossings`,
        failuresTruncated: count > CHECK_FAILURE_CAP || undefined
    };
}

function streamTiming(
    index: CsvRowIndex,
    spec: TimingSpec,
    xName: string | undefined
): LazyCheckResult {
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

    forEachRow(index, cols, (ordinal, row) => {
        const rawX = xName ? finiteNum(cell(row, xName, ordinal)) : null;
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
    });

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
}

function streamExpr(index: CsvRowIndex, expr: string, severity?: 'error' | 'warn'): LazyCheckResult | undefined {
    const streamed = tryEvalStreamableExpr(index, expr);
    if (streamed === undefined) {
        return undefined;
    }
    return {
        fullFile: true,
        state: exprResultToStatus(streamed, severity),
        detail: typeof streamed === 'number' ? String(streamed) : null
    };
}

/**
 * Full-file result for a structured check, or undefined when the check has to
 * stay on the preview (percentile, when, arbitrary expressions, hooks).
 * Precedence matches the page: when, then timing, then limits, then value.
 */
export function tryStreamDashboardCheck(
    index: CsvRowIndex,
    widget: CheckLike,
    xName: string | undefined,
    params: Record<string, number | string> = {}
): LazyCheckResult | undefined {
    if (widget.when) {
        return undefined;
    }
    if (widget.timing && isValidTimingSpec(widget.timing)) {
        return streamTiming(index, widget.timing, xName);
    }
    if (widget.limits && isValidLimitSpec(widget.limits, true)) {
        return streamLimits(index, widget.limits, params);
    }
    if (typeof widget.value === 'string' && widget.value.length) {
        const cmp = parseCompareCheck(widget.value);
        if (cmp) {
            return streamCompare(index, cmp);
        }
        const mono = parseMonotonic(widget.value);
        if (mono) {
            return streamMonotonic(index, mono.column, mono.opts, xName);
        }
        const step = parseStep(widget.value);
        if (step) {
            return streamStep(index, step.column, step.opts);
        }
        const cross = parseCrossings(widget.value);
        if (cross) {
            return streamCrossings(index, cross, xName);
        }
        return streamExpr(index, widget.value, widget.severity);
    }
    return undefined;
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
 * Map `absoluteFile + '\\0' + lazyCheckKey(widget)` → streamed result.
 * Param-bound limits are omitted so a live parameter change is not stale.
 */
export function precomputeLazyCheckResults(
    widgets: CheckLike[] | undefined,
    indexes: Map<string, CsvRowIndex>,
    files: string[],
    xName: string | undefined,
    params: Record<string, number | string>
): Record<string, LazyCheckResult> {
    const out: Record<string, LazyCheckResult> = {};
    const record = (widget: CheckLike) => {
        const checkish = widget.type === 'check'
            || widget.limits || widget.timing || widget.value;
        if (!checkish || limitsUseParamRef(widget.limits)) {
            return;
        }
        const targets = widget.source
            ? files.filter(f => f === widget.source || f.endsWith(widget.source as string))
            : files;
        for (const file of targets) {
            const index = indexes.get(file);
            if (!index) {
                continue;
            }
            const streamed = tryStreamDashboardCheck(index, widget, xName, params);
            if (streamed) {
                out[file + '\0' + lazyCheckKey(widget)] = streamed;
            }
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
