import * as fs from 'fs';
import * as path from 'path';
import {
    evalLimitGate,
    evalTimingGate,
    evalWhenGate,
    extractAndResolveHtmlIncludes,
    interpolateParamsInLimit,
    isValidLimitSpec,
    isValidTimingSpec,
    isValidWindowMeasureSpec,
    paramDefaults,
    parseEmbeddedDashboardManifest,
    resolveCheckDetailExpr,
    resolveMatchedSource,
    type CheckWidget,
    type DashboardWidget,
    type LimitSpec,
    type TimingSpec,
    type WindowMeasureSpec
} from '../dashboard';
import { collectCheckWidgets } from '../dashboardEditor';
import { isCsvLikePath } from '../csvRowIndex';
import { scanIndexSync } from '../csvScan';
import { planStreamableExpr, type StreamableExprPlan } from '../lazyDashExpr';
import {
    isStructuredValueCheck,
    lazyCheckKey,
    planDashboardCheck,
    type CheckLike,
    type CheckPlan,
    type LazyCheckResult
} from '../lazyDashChecks';
import { decidePlotLoadMode, openCsvIndex } from '../lazyPlotHost';
import { parseFile, plotFileColumn, plotFileRowCount, UserSettings, type PlotFileData } from '../vsplotter';
import {
    cliInfoLog,
    cliParseUsesProgress,
    createCliParseProgressReporter
} from './cliLog';
import {
    buildDashExprCtx,
    evalDashExpr,
    exprResultToStatus,
    formatExprDetail,
    plotFileDataToExprTable
} from './evalDashExpr';
import {
    resolveCliDashboardFiles,
    type ResolvedCliDashboard
} from './resolveDash';

export type CheckItemResult = {
    label: string;
    status: 'pass' | 'warn' | 'fail' | 'skip';
    detail?: string;
    kind: 'limits' | 'timing' | 'expr' | 'when' | 'unknown';
    /** Matched file this row was evaluated against (multi-file sections/aggregate/both). */
    file?: string;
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
    /** Suppress progress lines (e.g. when stdout carries `--json`). */
    quiet?: boolean;
};

type ParsedCheck = {
    label: string;
    source?: string;
    limits?: LimitSpec;
    timing?: TimingSpec;
    when?: WindowMeasureSpec;
    value?: string;
    severity?: 'error' | 'warn';
    detail?: string;
    detailPass?: string;
    detailFail?: string;
    detailWarn?: string;
    format?: string;
    /** Unresolved `<vsp-include>` — always FAIL in --check. */
    includeError?: string;
};

/** Strip HTML comments so skeleton examples in templates are not evaluated. */
function stripHtmlComments(html: string): string {
    return html.replace(/<!--[\s\S]*?-->/g, '');
}

/** Decode common HTML entities in attribute values (file source, not DOM). */
function decodeHtmlEntities(s: string): string {
    return s
        .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) =>
            String.fromCodePoint(parseInt(h, 16))
        )
        .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
}

function parseAttrs(raw: string): Record<string, string> {
    const out: Record<string, string> = {};
    // Allow `>` inside quoted values (expr="a > 0") — do not stop at the first `>`.
    const re = /([:@A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
        out[m[1]] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
    }
    return out;
}

/**
 * Extract `<vsp-check …>` opening tags without truncating on `>` inside quotes.
 * Returns the attribute string for each tag (self-closing or not).
 */
function iterVspCheckAttrBlocks(htmlBody: string): string[] {
    const body = stripHtmlComments(htmlBody);
    const out: string[] = [];
    const lower = body.toLowerCase();
    let from = 0;
    while (from < body.length) {
        const start = lower.indexOf('<vsp-check', from);
        if (start < 0) {
            break;
        }
        // Ensure word boundary after tag name
        const afterName = start + '<vsp-check'.length;
        if (afterName < body.length && /[\w-]/.test(body[afterName])) {
            from = afterName;
            continue;
        }
        let i = afterName;
        let quote: '"' | "'" | null = null;
        while (i < body.length) {
            const ch = body[i];
            if (quote) {
                if (ch === quote) {
                    quote = null;
                }
                i++;
                continue;
            }
            if (ch === '"' || ch === "'") {
                quote = ch;
                i++;
                continue;
            }
            if (ch === '>') {
                out.push(body.slice(afterName, i));
                from = i + 1;
                break;
            }
            i++;
        }
        if (i >= body.length) {
            break;
        }
    }
    return out;
}

function coerceScalar(v: string): string | number {
    const n = Number(v);
    return Number.isFinite(n) && String(n) === v.trim() ? n : v;
}

function attrNum(attrs: Record<string, string>, name: string): number | undefined {
    if (attrs[name] === undefined || attrs[name] === '') {
        return undefined;
    }
    const n = Number(attrs[name]);
    return Number.isFinite(n) ? n : undefined;
}

/** Mirror media/dashboard.js whenFromNode for HTML <vsp-check> tags. */
function whenFromAttrs(attrs: Record<string, string>): WindowMeasureSpec | undefined {
    const wSrc = attrs['when-window-source'];
    const wCol = attrs['when-window-column'];
    const wEq = attrs['when-window-equals'];
    const mSrc = attrs['when-measure-source'];
    const mCol = attrs['when-measure-column'];
    const agg = attrs['when-measure-agg'] || 'max';
    if (!wSrc || !wCol || wEq === undefined || wEq === '' || !mSrc || !mCol) {
        return undefined;
    }
    const measure: WindowMeasureSpec['measure'] = {
        source: mSrc,
        column: mCol,
        agg: (agg === 'min' || agg === 'mean' || agg === 'max' ? agg : 'max') as 'min' | 'max' | 'mean'
    };
    const min = attrNum(attrs, 'when-measure-min');
    if (min !== undefined) {
        measure.min = min;
    }
    const max = attrNum(attrs, 'when-measure-max');
    if (max !== undefined) {
        measure.max = max;
    }
    const warnMin = attrNum(attrs, 'when-measure-warn-min');
    if (warnMin !== undefined) {
        measure.warnMin = warnMin;
    }
    const warnMax = attrNum(attrs, 'when-measure-warn-max');
    if (warnMax !== undefined) {
        measure.warnMax = warnMax;
    }
    const candidate = {
        window: { source: wSrc, column: wCol, equals: coerceScalar(wEq) },
        measure
    };
    return isValidWindowMeasureSpec(candidate) ? candidate : undefined;
}

/** Very small HTML attribute reader for <vsp-check …> tags (no full DOM). */
function parseVspChecks(htmlBody: string): ParsedCheck[] {
    const checks: ParsedCheck[] = [];
    for (const attrBlock of iterVspCheckAttrBlocks(htmlBody)) {
        const attrs = parseAttrs(attrBlock);
        const label = attrs.label || attrs['limits-label'] || 'check';
        const source = attrs.source;
        const exprRaw = attrs.expr ?? attrs.value;
        const value =
            exprRaw !== undefined && String(exprRaw).trim().length > 0
                ? String(exprRaw).trim()
                : undefined;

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

        const when = whenFromAttrs(attrs);
        const severity =
            attrs.severity === 'warn' || attrs.severity === 'error'
                ? (attrs.severity as 'warn' | 'error')
                : undefined;

        // Precedence matches the webview: when > timing > limits > value
        if (when || timing || limits || value) {
            checks.push({
                label,
                source,
                when,
                timing: when ? undefined : timing,
                limits: when || timing ? undefined : limits,
                value: when || timing || limits ? undefined : value,
                severity,
                detail: attrs.detail,
                detailPass: attrs['detail-pass'],
                detailFail: attrs['detail-fail'],
                detailWarn: attrs['detail-warn'],
                format: attrs.format
            });
        }
    }
    return checks;
}

/** Collect checks from JSON `widgets` (includes already expanded; flattens gate / kpis). */
export function parseJsonChecks(widgets: DashboardWidget[] | undefined): ParsedCheck[] {
    if (!widgets || !widgets.length) {
        return [];
    }
    const checks: ParsedCheck[] = [];
    for (const cw of collectCheckWidgets(widgets)) {
        const label = cw.label || 'check';
        const source = typeof cw.source === 'string' ? cw.source : undefined;
        const base: ParsedCheck = {
            label,
            source,
            severity: cw.severity,
            detail: cw.detail,
            detailPass: cw.detailPass,
            detailFail: cw.detailFail,
            detailWarn: cw.detailWarn,
            format: cw.format
        };

        // Precedence matches the webview: when > timing > limits > value.
        // Invalid `when` falls through so timing/limits/value still apply.
        if (cw.when && isValidWindowMeasureSpec(cw.when)) {
            checks.push({ ...base, when: cw.when });
            continue;
        }
        if (cw.timing && isValidTimingSpec(cw.timing)) {
            checks.push({ ...base, timing: cw.timing });
            continue;
        }
        if (cw.limits && isValidLimitSpec(cw.limits, true)) {
            checks.push({ ...base, limits: cw.limits });
            continue;
        }
        if (typeof cw.value === 'string' && cw.value.trim().length > 0) {
            checks.push({ ...base, value: cw.value.trim() });
            continue;
        }
        checks.push(base);
    }
    return checks;
}

function seriesFromTable(data: PlotFileData, column: string): Array<number | null | undefined | string> {
    return plotFileColumn(data, column) as Array<number | null | undefined | string>;
}

function xSeries(data: PlotFileData, xCol?: string): Array<number | null | undefined> {
    const n = plotFileRowCount(data);
    if (!xCol || !data.headers.includes(xCol)) {
        return Array.from({ length: n }, (_, i) => i);
    }
    return plotFileColumn(data, xCol).map(v => {
        if (v === null || v === undefined || v === '') {
            return null;
        }
        const num = typeof v === 'number' ? v : Number(v);
        return Number.isFinite(num) ? num : null;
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
            if (extracted.errors.length) {
                for (const err of extracted.errors) {
                    console.warn(`[vsplotter] Warning: check include error — ${err}`);
                    fromIncludes.push({
                        label: 'include',
                        includeError: err
                    });
                }
            }
            for (const widgets of Object.values(extracted.htmlIncludes || {})) {
                fromIncludes = fromIncludes.concat(parseJsonChecks(widgets));
            }
        }
    }
    return fromHtml.concat(fromJson).concat(fromIncludes);
}

export async function checkDashboard(opts: CheckDashOptions): Promise<CheckDashResult> {
    const { resolved } = opts;
    const xCol = resolved.def.x;
    const params = paramDefaults(resolved.def.params);
    const files = resolveCliDashboardFiles(
        resolved.def,
        opts.extensionRoot,
        opts.fileOverrides
    );

    const tableCache = opts.parseCache || new Map<string, PlotFileData>();
    const quiet = opts.quiet === true;
    const fileTotal = files.length;
    const loadTable = async (filePath: string, index?: number): Promise<PlotFileData> => {
        const abs = path.resolve(filePath);
        let t = tableCache.get(abs);
        if (!t) {
            const label = path.basename(abs);
            const useProgress = cliParseUsesProgress(abs);
            if (!quiet) {
                const prefix =
                    index !== undefined && fileTotal > 1 ? `${index + 1}/${fileTotal}: ` : '';
                cliInfoLog('dash', `loading ${prefix}${label}…`);
            }
            t = await parseFile(abs, {
                convertNumericColumns: true,
                allowPrompt: false,
                storeColumnar: true,
                onProgress:
                    !quiet && useProgress
                        ? createCliParseProgressReporter(label)
                        : undefined
            });
            tableCache.set(abs, t);
            if (!quiet && !useProgress) {
                cliInfoLog('dash', `${label}: ${plotFileRowCount(t)} rows`);
            }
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

    /**
     * Resolve a check/when source against matched files.
     * Returns `undefined` when an explicit source cannot be matched (do not
     * silently fall back to files[0] — that evaluates the wrong CSV).
     * When `source` is omitted, uses `preferred` (the section/file being
     * evaluated) or the first matched file.
     * Matching mirrors webview `resolveFile` via {@link resolveMatchedSource}
     * (exact → path suffix → basename → loose endsWith → stem suffix).
     */
    const resolveSource = (source?: string, preferred?: string): string | undefined => {
        if (!source) {
            return preferred || files[0];
        }
        if (preferred && resolveMatchedSource(source, files, preferred)) {
            return resolveMatchedSource(source, files, preferred);
        }
        if (byBasename.has(source)) {
            return byBasename.get(source);
        }
        const abs = path.resolve(source);
        if (fs.existsSync(abs)) {
            return abs;
        }
        const hit = resolveMatchedSource(source, files, preferred);
        if (hit) {
            return hit;
        }
        return undefined;
    };

    // Prefetch files that are not lazy CSVs. Large CSV checks stream from the
    // offset index; a full parse happens only when a check cannot stream.
    const tablesByAbs = new Map<string, ReturnType<typeof plotFileDataToExprTable>>();
    const lazyThreshold = new UserSettings().lazyGridThresholdMb;
    const isLazyCsv = (filePath: string): boolean =>
        isCsvLikePath(filePath) && decidePlotLoadMode(filePath, lazyThreshold, 1) === 'lazy';
    if (!quiet && files.length) {
        cliInfoLog(
            'dash',
            `checking ${files.length} source file${files.length === 1 ? '' : 's'}…`
        );
    }
    for (let i = 0; i < files.length; i++) {
        const f = files[i];
        if (isLazyCsv(f)) {
            if (!quiet) {
                cliInfoLog('dash', `${path.basename(f)}: lazy index (full parse only if a check needs it)`);
            }
            continue;
        }
        const data = await loadTable(f, i);
        const abs = path.resolve(f);
        tablesByAbs.set(abs, plotFileDataToExprTable(abs, data));
    }

    const parsed = collectChecks(resolved);
    const checks: CheckItemResult[] = [];
    let verdict: CheckDashResult['verdict'] = parsed.length ? 'PASS' : 'SKIP';

    const mode = resolved.def.mode || 'per-file';
    const evaluatePerFile =
        (mode === 'sections' || mode === 'aggregate' || mode === 'both') && files.length > 1;

    /** Load every matched file's table (src() and composite expressions read peers). */
    const ensureAllTables = async () => {
        for (let i = 0; i < files.length; i++) {
            const abs = path.resolve(files[i]);
            if (!tablesByAbs.has(abs)) {
                tablesByAbs.set(abs, plotFileDataToExprTable(abs, await loadTable(files[i], i)));
            }
        }
    };

    const streamWidgetFor = (c: ParsedCheck): CheckLike | undefined => {
        if (c.includeError || c.when) {
            return undefined;
        }
        if (c.timing) {
            return { type: 'check', label: c.label, timing: c.timing, severity: c.severity };
        }
        if (c.limits && c.limits.column) {
            return { type: 'check', label: c.label, limits: c.limits, severity: c.severity };
        }
        if (c.value) {
            return { type: 'check', label: c.label, value: c.value, severity: c.severity };
        }
        return undefined;
    };

    // Large CSVs: plan every streamable check (and streamable detail
    // expressions) per file, then read each file once. Small files keep the
    // full parse so their results are exactly what they were before.
    const streamedChecks = new Map<string, LazyCheckResult>();
    const streamedExprs = new Map<string, unknown>();
    const contextsForPlan: Array<string | undefined> = evaluatePerFile ? files : [undefined];
    const plansByFile = new Map<string, { checks: Map<string, CheckPlan>; exprs: Map<string, StreamableExprPlan> }>();
    for (const ctxFile of contextsForPlan) {
        for (const c of parsed) {
            const widget = streamWidgetFor(c);
            const file = widget ? resolveSource(c.source, ctxFile) : undefined;
            if (!widget || !file || !fs.existsSync(file) || !isLazyCsv(file)) {
                continue;
            }
            let entry = plansByFile.get(file);
            if (!entry) {
                entry = { checks: new Map(), exprs: new Map() };
                plansByFile.set(file, entry);
            }
            const key = lazyCheckKey(widget);
            if (!entry.checks.has(key)) {
                const plan = planDashboardCheck(widget, xCol, params);
                if (plan) {
                    entry.checks.set(key, plan);
                }
            }
            for (const expr of [c.detail, c.detailPass, c.detailWarn, c.detailFail]) {
                if (typeof expr === 'string' && expr && !entry.exprs.has(expr)) {
                    const plan = planStreamableExpr(expr);
                    if (plan) {
                        entry.exprs.set(expr, plan);
                    }
                }
            }
        }
    }
    for (const [file, entry] of plansByFile) {
        if (!entry.checks.size) {
            continue;
        }
        if (!quiet) {
            cliInfoLog(
                'dash',
                `${path.basename(file)}: streaming ${entry.checks.size} check${entry.checks.size === 1 ? '' : 's'} in one pass…`
            );
        }
        const index = openCsvIndex(file);
        try {
            scanIndexSync(index, [
                ...Array.from(entry.checks.values(), p => p.scanner),
                ...Array.from(entry.exprs.values(), p => p.scanner)
            ]);
        } finally {
            index.close();
        }
        for (const [key, plan] of entry.checks) {
            streamedChecks.set(file + '\0' + key, plan.finish());
        }
        for (const [expr, plan] of entry.exprs) {
            streamedExprs.set(file + '\0' + expr, plan.result());
        }
    }
    const streamedFor = (file: string, c: ParsedCheck): LazyCheckResult | undefined => {
        const widget = streamWidgetFor(c);
        return widget ? streamedChecks.get(file + '\0' + lazyCheckKey(widget)) : undefined;
    };

    const evaluateOne = async (c: ParsedCheck, preferred?: string): Promise<CheckItemResult> => {
        const fileTag = preferred;
        if (c.includeError) {
            return {
                label: c.label,
                status: 'fail',
                kind: 'unknown',
                detail: c.includeError,
                file: fileTag
            };
        }

        if (c.when) {
            const winFile = resolveSource(c.when.window.source, preferred);
            const measFile = resolveSource(c.when.measure.source, preferred);
            if (!winFile || !fs.existsSync(winFile) || !measFile || !fs.existsSync(measFile)) {
                return {
                    label: c.label,
                    status: 'fail',
                    kind: 'when',
                    detail: `when source unresolved (window=${c.when.window.source}, measure=${c.when.measure.source})`,
                    file: fileTag
                };
            }
            const winData = await loadTable(winFile);
            const measData = await loadTable(measFile);
            const winXName = c.when.window.x || xCol;
            const measXName = c.when.measure.x || xCol;
            const r = evalWhenGate(
                c.when,
                xSeries(winData, winXName),
                seriesFromTable(winData, c.when.window.column),
                xSeries(measData, measXName),
                seriesFromTable(measData, c.when.measure.column)
            );
            return {
                label: c.label,
                status: r.status,
                kind: 'when',
                detail: r.detail,
                file: fileTag
            };
        }

        if (c.timing) {
            const file = resolveSource(c.source, preferred);
            if (!file || !fs.existsSync(file)) {
                return {
                    label: c.label,
                    status: 'fail',
                    kind: 'timing',
                    detail: `source file not found (${c.source || 'default'})`,
                    file: fileTag
                };
            }
            const streamedTiming = streamedFor(file, c);
            if (streamedTiming) {
                return {
                    label: c.label,
                    status: streamedTiming.state === 'err' ? 'fail' : streamedTiming.state,
                    kind: 'timing',
                    detail: streamedTiming.detail || undefined,
                    file: fileTag
                };
            }
            const data = await loadTable(file);
            const series = seriesFromTable(data, c.timing.column);
            const xs = xSeries(data, xCol);
            const r = evalTimingGate(c.timing, xs, series);
            return {
                label: c.label,
                status: r.status,
                kind: 'timing',
                detail: r.detail,
                file: fileTag
            };
        }

        if (c.limits && c.limits.column) {
            const file = resolveSource(c.source, preferred);
            if (!file || !fs.existsSync(file)) {
                return {
                    label: c.label,
                    status: 'fail',
                    kind: 'limits',
                    detail: `source file not found (${c.source || 'default'})`,
                    file: fileTag
                };
            }
            const streamedLimits = streamedFor(file, c);
            if (streamedLimits) {
                return {
                    label: c.label,
                    status: streamedLimits.state === 'err' ? 'fail' : streamedLimits.state,
                    kind: 'limits',
                    detail: streamedLimits.detail || undefined,
                    file: fileTag
                };
            }
            const data = await loadTable(file);
            const limits = interpolateParamsInLimit(c.limits, params);
            const colName = limits.column || c.limits.column;
            if (!colName) {
                return {
                    label: c.label,
                    status: 'fail',
                    kind: 'limits',
                    detail: 'limits.column required',
                    file: fileTag
                };
            }
            const series = seriesFromTable(data, colName);
            const r = evalLimitGate({ ...limits, column: colName }, series);
            return {
                label: c.label,
                status: r.status,
                kind: 'limits',
                detail: r.detail,
                file: fileTag
            };
        }

        if (c.value) {
            const file = resolveSource(c.source, preferred);
            if (!file || !fs.existsSync(file)) {
                return {
                    label: c.label,
                    status: 'fail',
                    kind: 'expr',
                    detail: `source file not found (${c.source || 'default'})`,
                    file: fileTag
                };
            }
            const streamed = streamedFor(file, c);
            if (streamed && isStructuredValueCheck(c.value)) {
                return {
                    label: c.label,
                    status: streamed.state === 'err' ? 'fail' : streamed.state,
                    kind: 'expr',
                    detail: streamed.detail || undefined,
                    file: fileTag
                };
            }
            if (streamed) {
                const status = streamed.state === 'err' ? 'fail' : streamed.state;
                const detailExpr = resolveCheckDetailExpr(c, status);
                const detailKey = detailExpr ? file + '\0' + detailExpr : '';
                if (!detailExpr || streamedExprs.has(detailKey)) {
                    return {
                        label: c.label,
                        status,
                        kind: 'expr',
                        detail: detailExpr ? formatExprDetail(streamedExprs.get(detailKey), c.format) : undefined,
                        file: fileTag
                    };
                }
            }
            const abs = path.resolve(file);
            const detailExprs = [c.detail, c.detailPass, c.detailWarn, c.detailFail];
            if ([c.value, ...detailExprs].some(e => typeof e === 'string' && e.includes('src('))) {
                await ensureAllTables();
            }
            let primary = tablesByAbs.get(abs);
            if (!primary) {
                const data = await loadTable(file);
                primary = plotFileDataToExprTable(abs, data);
                tablesByAbs.set(abs, primary);
            }
            try {
                const ctx = buildDashExprCtx({
                    primary,
                    tablesByAbs,
                    dashboardX: xCol,
                    params
                });
                const v = evalDashExpr(c.value, ctx);
                const status = exprResultToStatus(v, c.severity);
                let detail: string | undefined;
                const detailExpr = resolveCheckDetailExpr(c, status);
                if (detailExpr) {
                    try {
                        detail = formatExprDetail(evalDashExpr(detailExpr, ctx), c.format);
                    } catch (e) {
                        detail = `err: ${e instanceof Error ? e.message : String(e)}`;
                    }
                }
                return {
                    label: c.label,
                    status,
                    kind: 'expr',
                    detail,
                    file: fileTag
                };
            } catch (e) {
                return {
                    label: c.label,
                    status: 'fail',
                    kind: 'expr',
                    detail: `err: ${e instanceof Error ? e.message : String(e)}`,
                    file: fileTag
                };
            }
        }

        return {
            label: c.label,
            status: 'skip',
            kind: 'unknown',
            detail: 'no when/timing/limits/expr gate',
            file: fileTag
        };
    };

    const contexts: Array<string | undefined> = evaluatePerFile ? files : [undefined];
    for (const ctxFile of contexts) {
        for (const c of parsed) {
            if (c.includeError && ctxFile && ctxFile !== files[0]) {
                continue;
            }
            const row = await evaluateOne(c, ctxFile);
            checks.push(row);
            verdict = worst(verdict, row.status);
        }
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
