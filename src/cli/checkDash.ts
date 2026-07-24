import * as fs from 'fs';
import * as path from 'path';
import {
    evalLimitGate,
    evalTimingGate,
    extractAndResolveHtmlIncludes,
    isValidLimitSpec,
    isValidTimingSpec,
    parseEmbeddedDashboardManifest,
    type CheckWidget,
    type DashboardWidget,
    type LimitSpec,
    type TimingSpec
} from '../dashboard';
import { parseFile, UserSettings, type PlotFileData } from '../vsplotter';
import {
    resolveCliDashboardFiles,
    type ResolvedCliDashboard
} from './resolveDash';

export type CheckItemResult = {
    label: string;
    status: 'pass' | 'warn' | 'fail' | 'skip';
    detail?: string;
    kind: 'limits' | 'timing' | 'expr' | 'when' | 'unknown';
};

export type CheckDashResult = {
    /** HTML path, catalog#name, or source label. */
    templatePath: string;
    files: string[];
    checks: CheckItemResult[];
    verdict: 'PASS' | 'WARN' | 'FAIL' | 'SKIP';
    /** Abs-path parse cache for reuse with emit (--check + --pdf/--out). */
    parseCache: Map<string, PlotFileData>;
};

export type CheckDashOptions = {
    extensionRoot: string;
    resolved: ResolvedCliDashboard;
    fileOverrides?: string[];
    allowWarn?: boolean;
    /** When true, SKIP checks count as failure. */
    strict?: boolean;
    /** Optional shared parse cache (abs path → PlotFileData). */
    parseCache?: Map<string, PlotFileData>;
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
function parseVspChecks(htmlBody: string): ParsedCheck[] {
    const body = stripHtmlComments(htmlBody);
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
            attrs['when-window-source'] !== undefined ||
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

/** Collect declarative checks from JSON `widgets` (includes already expanded). */
export function parseJsonChecks(widgets: DashboardWidget[] | undefined): ParsedCheck[] {
    if (!widgets || !widgets.length) {
        return [];
    }
    const checks: ParsedCheck[] = [];
    for (const w of widgets) {
        if (!w || w.type !== 'check') {
            continue;
        }
        const cw = w as CheckWidget;
        const label = cw.label || 'check';
        const source = typeof cw.source === 'string' ? cw.source : undefined;

        // Precedence matches the webview: when > timing > limits > value
        if (cw.when) {
            checks.push({ label, source, skipKind: 'when' });
            continue;
        }
        if (cw.timing && isValidTimingSpec(cw.timing)) {
            checks.push({ label, source, timing: cw.timing });
            continue;
        }
        if (cw.limits && isValidLimitSpec(cw.limits, true)) {
            checks.push({ label, source, limits: cw.limits });
            continue;
        }
        if (typeof cw.value === 'string' && cw.value.trim().length > 0) {
            checks.push({ label, source, skipKind: 'expr' });
            continue;
        }
        checks.push({ label, source });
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

function collectChecks(resolved: ResolvedCliDashboard): ParsedCheck[] {
    const fromJson = parseJsonChecks(resolved.def.widgets);
    // HTML Layer 2 overrides JSON layout in the IDE; still evaluate both so a
    // JSON pack + HTML shell does not drop declarative JSON checks.
    let fromHtml: ParsedCheck[] = [];
    let htmlBody = resolved.htmlBody;
    if (!htmlBody && resolved.htmlPath && fs.existsSync(resolved.htmlPath)) {
        const loaded = parseEmbeddedDashboardManifest(
            fs.readFileSync(resolved.htmlPath, 'utf8')
        );
        htmlBody = loaded.body;
    }

    let fromIncludes: ParsedCheck[] = [];
    if (htmlBody) {
        fromHtml = parseVspChecks(htmlBody);
        if (/<vsp-include\b/i.test(htmlBody)) {
            const extracted = extractAndResolveHtmlIncludes(
                htmlBody,
                resolved.catalog,
                resolved.searchRoots
            );
            // Soft-fail on include errors for check: still evaluate what we can.
            if (extracted.errors.length === 0) {
                for (const widgets of Object.values(extracted.htmlIncludes)) {
                    fromIncludes = fromIncludes.concat(parseJsonChecks(widgets));
                }
            } else {
                for (const widgets of Object.values(extracted.htmlIncludes || {})) {
                    fromIncludes = fromIncludes.concat(parseJsonChecks(widgets));
                }
            }
        }
    }
    return fromHtml.concat(fromJson).concat(fromIncludes);
}

export async function checkDashboard(opts: CheckDashOptions): Promise<CheckDashResult> {
    const { resolved } = opts;
    const xCol = resolved.def.x;
    const files = resolveCliDashboardFiles(
        resolved.def,
        opts.extensionRoot,
        opts.fileOverrides
    );

    const tableCache = opts.parseCache || new Map<string, PlotFileData>();
    const maxTableRows = new UserSettings().dashboardMaxTableRows ?? 100000;
    const truncatedForCheck = new Set<string>();
    const loadTable = async (filePath: string): Promise<PlotFileData> => {
        const abs = path.resolve(filePath);
        let t = tableCache.get(abs);
        if (!t) {
            t = await parseFile(abs, { convertNumericColumns: true, allowPrompt: false });
            tableCache.set(abs, t);
        }
        // Match CLI embed / IDE dashboard table RPC: evaluate gates on the same
        // truncated prefix that offline HTML/PDF widgets will see.
        if (maxTableRows > 0 && t.rowData.length > maxTableRows) {
            if (!truncatedForCheck.has(abs)) {
                truncatedForCheck.add(abs);
                console.warn(
                    `[vsplotter] Warning: check uses first ${maxTableRows} of ` +
                        `${t.rowData.length} rows for ${path.basename(abs)} ` +
                        `(dashboard.maxTableRows); matches CLI embed truncation.`
                );
            }
            return {
                headers: t.headers,
                rowData: t.rowData.slice(0, maxTableRows),
                columnTypes: t.columnTypes
            };
        }
        return t;
    };

    const basenameCounts = new Map<string, number>();
    for (const f of files) {
        const b = path.basename(f);
        basenameCounts.set(b, (basenameCounts.get(b) || 0) + 1);
    }
    const byBasename = new Map<string, string>();
    for (const f of files) {
        const b = path.basename(f);
        if ((basenameCounts.get(b) || 0) === 1) {
            byBasename.set(b, f);
        }
    }

    const resolveSource = (source?: string): string | undefined => {
        if (!source) {
            return files[0];
        }
        if (byBasename.has(source)) {
            return byBasename.get(source);
        }
        // Path-qualified sources only: require a separator so bare basenames
        // (e.g. run_001.csv) go through the ambiguous-basename branch below.
        const hasSep = source.includes('/') || source.includes('\\');
        if (hasSep) {
            for (const f of files) {
                const norm = f.replace(/\\/g, '/');
                if (norm.endsWith('/' + source.replace(/\\/g, '/'))) {
                    return f;
                }
            }
        }
        const abs = path.resolve(source);
        if (fs.existsSync(abs)) {
            return abs;
        }
        // Exact basename among files — refuse silent ambiguity.
        const basenameHits = files.filter(f => path.basename(f) === source);
        if (basenameHits.length === 1) {
            return basenameHits[0];
        }
        if (basenameHits.length > 1) {
            console.warn(
                `[vsplotter] Warning: ambiguous check source "${source}" matches ` +
                    `${basenameHits.length} files; using ${basenameHits[0]}`
            );
            return basenameHits[0];
        }
        return files[0];
    };

    const parsed = collectChecks(resolved);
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
            detail: 'no declarative limits/timing'
        });
        verdict = worst(verdict, 'skip');
    }

    if (opts.strict && checks.some(c => c.status === 'skip')) {
        verdict = 'FAIL';
    }

    return {
        templatePath: resolved.sourceLabel,
        files,
        checks,
        verdict,
        parseCache: tableCache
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
