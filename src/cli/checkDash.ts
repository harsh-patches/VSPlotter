import * as fs from 'fs';
import * as path from 'path';
import {
    evalLimitGate,
    evalTimingGate,
    isValidLimitSpec,
    isValidTimingSpec,
    parseEmbeddedDashboardManifest,
    substituteExtensionPaths,
    type LimitSpec,
    type TimingSpec
} from '../dashboard';
import { parseFile, type PlotFileData } from '../vsplotter';

export type CheckItemResult = {
    label: string;
    status: 'pass' | 'warn' | 'fail' | 'skip';
    detail?: string;
    kind: 'limits' | 'timing' | 'expr' | 'when' | 'unknown';
};

export type CheckDashResult = {
    templatePath: string;
    files: string[];
    checks: CheckItemResult[];
    verdict: 'PASS' | 'WARN' | 'FAIL' | 'SKIP';
};

export type CheckDashOptions = {
    extensionRoot: string;
    templatePath: string;
    fileOverrides?: string[];
    allowWarn?: boolean;
    /** When true, SKIP checks count as failure. */
    strict?: boolean;
};

type ParsedCheck = {
    label: string;
    source?: string;
    limits?: LimitSpec;
    timing?: TimingSpec;
    /** expr / when / other non-declarative — CLI skips these. */
    skipKind?: 'expr' | 'when';
};

/** Strip HTML comments so skeleton examples in templates are not evaluated. */
function stripHtmlComments(html: string): string {
    return html.replace(/<!--[\s\S]*?-->/g, '');
}

/** Very small HTML attribute reader for <vsp-check …> tags (no full DOM). */
function parseVspChecks(html: string): ParsedCheck[] {
    const body = stripHtmlComments(parseEmbeddedDashboardManifest(html).body);
    const re = /<vsp-check\b([^>]*)>(?:<\/vsp-check>)?/gi;
    const checks: ParsedCheck[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(body)) !== null) {
        const attrs = parseAttrs(m[1] || '');
        const label = attrs.label || attrs['limits-label'] || 'check';
        const source = attrs.source;
        const hasExpr = attrs.expr !== undefined && String(attrs.expr).trim().length > 0;
        const hasWhen =
            attrs['when-column'] !== undefined ||
            attrs['when-measure-column'] !== undefined ||
            attrs['when-equals'] !== undefined ||
            attrs['when-measure-agg'] !== undefined;

        let limits: LimitSpec | undefined;
        if (attrs['limits-column']) {
            const candidate: Record<string, unknown> = {
                column: attrs['limits-column']
            };
            for (const [k, dest] of [
                ['limits-min', 'min'],
                ['limits-max', 'max'],
                ['limits-warn-min', 'warnMin'],
                ['limits-warn-max', 'warnMax']
            ] as const) {
                if (attrs[k] !== undefined && attrs[k] !== '') {
                    const n = Number(attrs[k]);
                    if (Number.isFinite(n)) {
                        candidate[dest] = n;
                    }
                }
            }
            if (attrs['limits-label']) {
                candidate.label = attrs['limits-label'];
            }
            if (isValidLimitSpec(candidate, true)) {
                limits = candidate;
            }
        }

        let timing: TimingSpec | undefined;
        if (attrs['timing-column']) {
            const candidate: Record<string, unknown> = {
                column: attrs['timing-column']
            };
            if (attrs['timing-enter'] !== undefined) {
                candidate.enter = coerceScalar(attrs['timing-enter']);
            }
            if (attrs['timing-within'] !== undefined) {
                const n = Number(attrs['timing-within']);
                if (Number.isFinite(n)) {
                    candidate.within = n;
                }
            }
            if (attrs['timing-hold'] !== undefined) {
                candidate.hold = coerceScalar(attrs['timing-hold']);
            }
            if (isValidTimingSpec(candidate)) {
                timing = candidate;
            }
        }

        if (!limits && !timing) {
            if (hasExpr) {
                checks.push({ label, source, skipKind: 'expr' });
                continue;
            }
            if (hasWhen) {
                checks.push({ label, source, skipKind: 'when' });
                continue;
            }
        }

        checks.push({ label, source, limits, timing });
    }
    return checks;
}

function parseAttrs(raw: string): Record<string, string> {
    const out: Record<string, string> = {};
    const re = /([:@A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
        out[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
    }
    return out;
}

function coerceScalar(v: string): string | number {
    const n = Number(v);
    return Number.isFinite(n) && String(n) === v ? n : v;
}

function seriesFromTable(data: PlotFileData, column: string): Array<number | null | undefined | string> {
    return data.rowData.map(row => row[column] as number | null | undefined | string);
}

function xSeries(data: PlotFileData, xCol?: string): Array<number | null | undefined> {
    if (!xCol || !data.headers.includes(xCol)) {
        return data.rowData.map((_, i) => i);
    }
    return data.rowData.map(row => {
        const v = row[xCol];
        if (v === null || v === undefined || v === '') {
            return null;
        }
        const n = typeof v === 'number' ? v : Number(v);
        return Number.isFinite(n) ? n : null;
    });
}

function worst(
    a: CheckDashResult['verdict'],
    b: CheckItemResult['status']
): CheckDashResult['verdict'] {
    const rank = { SKIP: 0, PASS: 1, WARN: 2, FAIL: 3 } as const;
    const mapStatus = {
        skip: 'SKIP',
        pass: 'PASS',
        warn: 'WARN',
        fail: 'FAIL'
    } as const;
    const bs = mapStatus[b];
    return rank[bs] > rank[a] ? bs : a;
}

export async function checkDashboard(opts: CheckDashOptions): Promise<CheckDashResult> {
    const html = fs.readFileSync(opts.templatePath, 'utf8');
    const { config } = parseEmbeddedDashboardManifest(html);
    const xCol = config?.x;

    let files: string[] = [];
    if (opts.fileOverrides && opts.fileOverrides.length > 0) {
        files = opts.fileOverrides.map(f => path.resolve(f));
    } else if (config?.files && config.files.length > 0) {
        files = substituteExtensionPaths([...config.files], opts.extensionRoot).map(f =>
            path.resolve(f)
        );
    }

    const tableCache = new Map<string, PlotFileData>();
    const loadTable = async (filePath: string): Promise<PlotFileData> => {
        const abs = path.resolve(filePath);
        let t = tableCache.get(abs);
        if (!t) {
            t = await parseFile(abs, { convertNumericColumns: true, allowPrompt: false });
            tableCache.set(abs, t);
        }
        return t;
    };

    const byBasename = new Map<string, string>();
    for (const f of files) {
        byBasename.set(path.basename(f), f);
    }

    const resolveSource = (source?: string): string | undefined => {
        if (!source) {
            return files[0];
        }
        if (byBasename.has(source)) {
            return byBasename.get(source);
        }
        const abs = path.resolve(source);
        if (fs.existsSync(abs)) {
            return abs;
        }
        return files[0];
    };

    const parsed = parseVspChecks(html);
    const checks: CheckItemResult[] = [];
    let verdict: CheckDashResult['verdict'] = parsed.length ? 'PASS' : 'SKIP';

    for (const c of parsed) {
        if (c.skipKind) {
            checks.push({
                label: c.label,
                status: 'skip',
                kind: c.skipKind,
                detail:
                    c.skipKind === 'expr'
                        ? 'expr checks require the browser sandbox; skipped in CLI'
                        : 'when-checks need the dashboard runtime; skipped in CLI'
            });
            verdict = worst(verdict, 'skip');
            continue;
        }

        const file = resolveSource(c.source);
        if (!file || !fs.existsSync(file)) {
            checks.push({
                label: c.label,
                status: 'fail',
                kind: 'unknown',
                detail: `source file not found (${c.source || 'default'})`
            });
            verdict = worst(verdict, 'fail');
            continue;
        }

        const data = await loadTable(file);

        if (c.limits && c.limits.column) {
            const series = seriesFromTable(data, c.limits.column);
            const r = evalLimitGate(c.limits, series);
            checks.push({
                label: c.label,
                status: r.status,
                kind: 'limits',
                detail: r.detail
            });
            verdict = worst(verdict, r.status);
            continue;
        }

        if (c.timing) {
            const series = seriesFromTable(data, c.timing.column);
            const xs = xSeries(data, xCol);
            // evalTimingGate(spec, xSeries, ySeries)
            const r = evalTimingGate(c.timing, xs, series);
            checks.push({
                label: c.label,
                status: r.status,
                kind: 'timing',
                detail: r.detail
            });
            verdict = worst(verdict, r.status);
            continue;
        }

        checks.push({
            label: c.label,
            status: 'skip',
            kind: 'unknown',
            detail: 'no declarative limits/timing attributes'
        });
        verdict = worst(verdict, 'skip');
    }

    if (opts.strict && checks.some(c => c.status === 'skip')) {
        verdict = 'FAIL';
    }

    return {
        templatePath: opts.templatePath,
        files,
        checks,
        verdict
    };
}

/** Exit code: 0 PASS (or WARN with --allow-warn); 1 otherwise. */
export function checkExitCode(result: CheckDashResult, allowWarn: boolean): number {
    if (result.verdict === 'PASS') {
        return 0;
    }
    if (result.verdict === 'WARN' && allowWarn) {
        return 0;
    }
    return 1;
}
