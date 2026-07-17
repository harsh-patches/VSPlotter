/**
 * Dashboard model shared by all three authoring layers (JSON, HTML template, JS hook).
 *
 * This module is intentionally free of `vscode` and other host-only imports so it can be
 * unit-tested and (its types) reused by the webview. The host (extension.ts) resolves each
 * widget into concrete plot/grid payloads; the webview evaluates `stat`/`events`/`annotations`
 * expressions in its sandbox.
 */

import type { EventPoint } from './analysis';

/** Reserved top-level key in `.vscode/vsplotter.json` for dashboard definitions. */
export const VS_DASHBOARDS_CONFIG_KEY = '__dashboards__';

/** Reserved top-level key for HTML dashboard template sources (scaffolding). */
export const VS_TEMPLATES_CONFIG_KEY = '__templates__';

/** MIME type for embedded dashboard manifests in HTML templates. */
export const VSP_DASHBOARD_MIME = 'application/vnd.vsplotter+json';

/** Placeholder in manifest `files` paths expanded to the extension install directory. */
export const EXTENSION_PATH_PLACEHOLDER = '{{EXTENSION}}';

export type DashboardMode = 'per-file' | 'aggregate' | 'both' | 'sections' | 'composite';
export type DashboardLayout = 'grid' | 'rows' | 'columns';

/** Optional file binding: basename, path suffix, or absolute path of a matched CSV. */
export type WidgetSource = string;

export interface MarkdownWidget {
    type: 'markdown';
    text: string;
    span?: number;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

export interface StatWidget {
    type: 'stat';
    label: string;
    /** Sandboxed expression returning a scalar (evaluated in the webview). */
    value: string;
    /** Optional number format: integer count of decimals, or a d3-ish token left to the webview. */
    format?: string;
    span?: number;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

export interface EventsWidget {
    type: 'events';
    title: string;
    /** Sandboxed expression returning an EventPoint[] (evaluated in the webview). */
    value: string;
    span?: number;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

/** Plot widget body mirrors PlotSettings; extra `annotations` overlays detected events. */
export interface PlotWidget {
    type: 'plot';
    span?: number;
    title?: string;
    x?: string;
    y?: string[];
    opts?: Record<string, unknown>;
    subplots?: string;
    subplotGroups?: string[][];
    plotComputedColumns?: Record<string, unknown>;
    plotComputedColumnPrefix?: string;
    overlayAlignMode?: string;
    xColumnType?: string;
    datetimeTimezone?: string;
    /** Expression returning EventPoint[] or a literal array; rendered as vertical lines / bands. */
    annotations?: string | EventPoint[];
    /** Shade a ±k·σ band around a column (defaults k=2, column=first y; see {@link SigmaBounds.mode}). */
    sigmaBounds?: SigmaBounds | SigmaBounds[];
    /** Horizontal reference line(s) at a column stat or constant (see {@link ReferenceLine}). */
    referenceLines?: ReferenceLine | ReferenceLine[];
    /**
     * Declarative min/max spec corridor(s): dashed limit lines, green/red Y zones,
     * and out-of-spec fail-interval annotations (see {@link LimitSpec}).
     */
    limits?: LimitSpec | LimitSpec[];
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

/**
 * Declarative acceptance / plot limit for a numeric column.
 * Pass when series min ≥ `min` (if set) and series max ≤ `max` (if set).
 * At least one of `min` / `max` is required. HTML: `limits-column` / `limits-min` /
 * `limits-max` / `limits-label`.
 */
export interface LimitSpec {
    /** Column to gate (required on checks; defaults to first Y on plots). */
    column?: string;
    /** Lower bound (inclusive). */
    min?: number;
    /** Upper bound (inclusive). */
    max?: number;
    /** Optional caption drawn near the limit line(s). */
    label?: string;
    /** uPlot scale key; defaults to `numeric` (shared non-enum Y). */
    scale?: string;
}

/** Result of evaluating a {@link LimitSpec} against a numeric series. */
export interface LimitGateResult {
    passed: boolean;
    seriesMin: number;
    seriesMax: number;
    /** Default detail string (measured extrema). */
    detail: string;
}

/**
 * ±σ band spec for dashboard plots.
 * - `mode: "control"` (default): horizontal mean ± k·σ process-control band.
 * - `mode: "series"`: tube following the column values at y ± k·σ (global population σ).
 */
export interface SigmaBounds {
    column?: string;
    k?: number;
    /** uPlot scale key; defaults to `numeric` (shared non-enum Y). Overlays/subplots may need `y`. */
    scale?: string;
    /** `"control"` = horizontal μ±kσ (default); `"series"` = curve-following y±kσ tube. */
    mode?: 'control' | 'series';
}

/**
 * Horizontal reference line for dashboard plots.
 * Prefer `value` for an explicit constant; otherwise reduce `column` with `stat`
 * (defaults: first Y series, `stat: "max"`).
 */
export interface ReferenceLine {
    /** Column to reduce (defaults to first Y series). Ignored when `value` is set. */
    column?: string;
    /** Reducer over `column`: `min` | `max` | `mean` | `median`. */
    stat?: 'min' | 'max' | 'mean' | 'median';
    /** Explicit Y constant; when finite, overrides `stat` / `column`. */
    value?: number;
    /** uPlot scale key; defaults to `numeric` (shared non-enum Y). Overlays/subplots may need `y`. */
    scale?: string;
    /** Optional caption drawn near the line. */
    label?: string;
    /** Optional CSS stroke color override. */
    color?: string;
}

/** Grid widget body mirrors GridSettings. */
export interface GridWidget {
    type: 'grid';
    span?: number;
    title?: string;
    gridOptions?: Record<string, unknown>;
    userOptions?: Record<string, unknown>;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

/**
 * Pass/fail acceptance check: either a boolean `value` expression (truthy = pass)
 * or a declarative {@link LimitSpec} (`limits`). At least one is required.
 */
export interface CheckWidget {
    type: 'check';
    label: string;
    /** Sandboxed boolean expression (evaluated in the webview); truthy = PASS. */
    value?: string;
    /** Declarative column min/max gate (alternative to `value`). */
    limits?: LimitSpec;
    /** Optional expression rendered as supporting detail (e.g. the measured value). */
    detail?: string;
    /** Optional number format applied to `detail` when it resolves to a number. */
    format?: string;
    span?: number;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

export type DashboardWidget =
    | MarkdownWidget
    | StatWidget
    | EventsWidget
    | PlotWidget
    | GridWidget
    | CheckWidget;

export interface DashboardDef {
    /** Display name (the config map key). */
    name: string;
    title?: string;
    /** Regex tested against absolute file paths to pick files. */
    match?: string;
    /** Alternative selector (glob) tested by the host. */
    glob?: string;
    /**
     * Explicit absolute (or `{{EXTENSION}}`-relative) file paths.
     * When present after merge, bypasses `match`/`glob`.
     */
    files?: string[];
    mode?: DashboardMode;
    layout?: DashboardLayout;
    columns?: number;
    /** Default X column bound into expression context (crossings/transitions/etc.); falls back to row index. */
    x?: string;
    widgets?: DashboardWidget[];
    /** Bundled/relative HTML template path (Layer 2). Overrides `widgets` for layout. */
    html?: string;
    /** Relative JS hook module path (Layer 3). Overrides `widgets`. */
    hook?: string;
}

/** Partial config from an embedded HTML `<script type="application/vnd.vsplotter+json">` block. */
export type EmbeddedDashboardConfig = Pick<
    DashboardDef,
    'title' | 'mode' | 'x' | 'match' | 'glob' | 'layout' | 'columns' | 'files'
>;

/** Entry under `__templates__` in `.vscode/vsplotter.json`. */
export interface DashboardTemplateDef {
    /** Display name (the config map key). */
    name: string;
    /** Workspace-relative path to an HTML template source file. */
    html: string;
    description?: string;
    title?: string;
}

/** Catalog entry from `media/data/dashboards/templates/index.json`. */
export interface BundledTemplateCatalogEntry {
    id: string;
    label: string;
    description: string;
    file: string;
    category: string;
}

const WIDGET_TYPES = new Set(['markdown', 'stat', 'events', 'plot', 'grid', 'check']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const VALID_MODES = new Set(['per-file', 'aggregate', 'both', 'sections', 'composite']);
const VALID_LAYOUTS = new Set(['grid', 'rows', 'columns']);

function isValidFilesArray(v: unknown): v is string[] {
    return Array.isArray(v) && v.length > 0 && v.every(f => typeof f === 'string' && f.length > 0);
}

/**
 * Validate a {@link LimitSpec}. When `requireColumn` is true (checks), `column` must
 * be a non-empty string; plots may omit it and default to the first Y series.
 */
export function isValidLimitSpec(v: unknown, requireColumn = false): v is LimitSpec {
    if (!isPlainObject(v)) {
        return false;
    }
    const hasMin = v.min !== undefined;
    const hasMax = v.max !== undefined;
    if (!hasMin && !hasMax) {
        return false;
    }
    if (hasMin && (typeof v.min !== 'number' || !Number.isFinite(v.min))) {
        return false;
    }
    if (hasMax && (typeof v.max !== 'number' || !Number.isFinite(v.max))) {
        return false;
    }
    if (hasMin && hasMax && (v.min as number) > (v.max as number)) {
        return false;
    }
    if (v.column !== undefined && (typeof v.column !== 'string' || v.column.length === 0)) {
        return false;
    }
    if (requireColumn && (typeof v.column !== 'string' || v.column.length === 0)) {
        return false;
    }
    if (v.label !== undefined && typeof v.label !== 'string') {
        return false;
    }
    if (v.scale !== undefined && typeof v.scale !== 'string') {
        return false;
    }
    return true;
}

/**
 * Evaluate a limit against a numeric series (NaN / non-finite values ignored).
 * Pass when `(min == null || seriesMin >= min) && (max == null || seriesMax <= max)`.
 */
export function evalLimitGate(
    limit: LimitSpec,
    series: Array<number | null | undefined | string>
): LimitGateResult {
    let seriesMin = Infinity;
    let seriesMax = -Infinity;
    let count = 0;
    for (let i = 0; i < series.length; i++) {
        const raw = series[i];
        // Skip null/undefined before Number() — Number(null) === 0.
        if (raw === null || raw === undefined || raw === '') {
            continue;
        }
        const n = typeof raw === 'number' ? raw : Number(raw);
        if (!Number.isFinite(n)) {
            continue;
        }
        count++;
        if (n < seriesMin) {
            seriesMin = n;
        }
        if (n > seriesMax) {
            seriesMax = n;
        }
    }
    if (count === 0) {
        seriesMin = NaN;
        seriesMax = NaN;
    }
    const hasMin = typeof limit.min === 'number' && Number.isFinite(limit.min);
    const hasMax = typeof limit.max === 'number' && Number.isFinite(limit.max);
    const minOk = !hasMin || (Number.isFinite(seriesMin) && seriesMin >= (limit.min as number));
    const maxOk = !hasMax || (Number.isFinite(seriesMax) && seriesMax <= (limit.max as number));
    const passed = minOk && maxOk;
    const parts: string[] = [];
    if (hasMin) {
        parts.push(`min=${Number.isFinite(seriesMin) ? seriesMin : 'n/a'}`);
    }
    if (hasMax) {
        parts.push(`max=${Number.isFinite(seriesMax) ? seriesMax : 'n/a'}`);
    }
    return {
        passed,
        seriesMin,
        seriesMax,
        detail: parts.length ? parts.join(', ') : `min=${seriesMin}, max=${seriesMax}`
    };
}

/** Validate a single widget object. */
export function isValidWidget(w: unknown): w is DashboardWidget {
    if (!isPlainObject(w) || typeof w.type !== 'string' || !WIDGET_TYPES.has(w.type)) {
        return false;
    }
    if (w.source !== undefined && typeof w.source !== 'string') {
        return false;
    }
    switch (w.type) {
        case 'markdown':
            return typeof w.text === 'string';
        case 'stat':
            return typeof w.label === 'string' && typeof w.value === 'string';
        case 'events':
            return typeof w.title === 'string' && typeof w.value === 'string';
        case 'plot': {
            if (w.y !== undefined && !Array.isArray(w.y)) {
                return false;
            }
            if (w.limits !== undefined) {
                const list = Array.isArray(w.limits) ? w.limits : [w.limits];
                if (!list.length || !list.every(l => isValidLimitSpec(l, false))) {
                    return false;
                }
            }
            return true;
        }
        case 'grid':
            return true;
        case 'check': {
            if (typeof w.label !== 'string') {
                return false;
            }
            const hasValue = typeof w.value === 'string' && w.value.length > 0;
            const hasLimits = w.limits !== undefined && isValidLimitSpec(w.limits, true);
            if (w.limits !== undefined && !hasLimits) {
                return false;
            }
            return hasValue || hasLimits;
        }
        default:
            return false;
    }
}

/** Validate a dashboard definition (name is supplied separately by {@link parseDashboards}). */
export function isValidDashboard(obj: unknown): boolean {
    if (!isPlainObject(obj)) {
        return false;
    }
    if (obj.html !== undefined && typeof obj.html !== 'string') {
        return false;
    }
    if (obj.hook !== undefined && typeof obj.hook !== 'string') {
        return false;
    }
    if (obj.match !== undefined && typeof obj.match !== 'string') {
        return false;
    }
    if (obj.glob !== undefined && typeof obj.glob !== 'string') {
        return false;
    }
    if (obj.files !== undefined && !isValidFilesArray(obj.files)) {
        return false;
    }
    if (obj.mode !== undefined && !VALID_MODES.has(obj.mode as string)) {
        return false;
    }
    if (obj.layout !== undefined && !VALID_LAYOUTS.has(obj.layout as string)) {
        return false;
    }
    if (obj.widgets !== undefined) {
        if (!Array.isArray(obj.widgets)) {
            return false;
        }
        if (!obj.widgets.every(isValidWidget)) {
            return false;
        }
    }
    // A dashboard must declare at least one of: widgets, html, hook.
    return obj.widgets !== undefined || obj.html !== undefined || obj.hook !== undefined;
}

/**
 * Parse the `__dashboards__` config value (a map of name -> definition) into an array
 * with `name` filled in. Invalid definitions are skipped (with the name recorded via console).
 */
export function parseDashboards(raw: unknown): DashboardDef[] {
    if (!isPlainObject(raw)) {
        return [];
    }
    const out: DashboardDef[] = [];
    for (const [name, def] of Object.entries(raw)) {
        if (isValidDashboard(def)) {
            out.push({ ...(def as object), name } as DashboardDef);
        } else {
            console.warn(`Skipping invalid dashboard definition "${name}"`);
        }
    }
    return out;
}

/** Whether the config object contains a dashboards section. */
export function hasDashboardsSection(config: unknown): boolean {
    return isPlainObject(config) && isPlainObject(config[VS_DASHBOARDS_CONFIG_KEY]);
}

/** Pick a unique `__dashboards__` map key from a preferred label. */
export function uniqueDashboardName(preferred: string, existing: Set<string>): string {
    if (!existing.has(preferred)) {
        return preferred;
    }
    let n = 2;
    while (existing.has(`${preferred} (${n})`)) {
        n++;
    }
    return `${preferred} (${n})`;
}

/** Pick a unique display title among existing titles (same numbering as {@link uniqueDashboardName}). */
export function uniqueDashboardTitle(preferred: string, existing: Set<string>): string {
    return uniqueDashboardName(preferred, existing);
}

/**
 * Serialize a {@link DashboardDef} to the plain object stored under `__dashboards__`
 * (runtime `name` omitted). Nested widgets are deep-cloned via JSON round-trip.
 */
export function dashboardDefToConfigValue(def: DashboardDef): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (def.title !== undefined) {
        out.title = def.title;
    }
    if (def.match !== undefined) {
        out.match = def.match;
    }
    if (def.glob !== undefined) {
        out.glob = def.glob;
    }
    if (def.files !== undefined) {
        out.files = JSON.parse(JSON.stringify(def.files));
    }
    if (def.mode !== undefined) {
        out.mode = def.mode;
    }
    if (def.layout !== undefined) {
        out.layout = def.layout;
    }
    if (def.columns !== undefined) {
        out.columns = def.columns;
    }
    if (def.x !== undefined) {
        out.x = def.x;
    }
    if (def.widgets !== undefined) {
        out.widgets = JSON.parse(JSON.stringify(def.widgets));
    }
    if (def.html !== undefined) {
        out.html = def.html;
    }
    if (def.hook !== undefined) {
        out.hook = def.hook;
    }
    return out;
}

/**
 * Build a duplicated `__dashboards__` entry: unique map key (and title when set),
 * same `html` / `hook` paths, deep-cloned value.
 */
export function duplicateDashboardDef(
    def: DashboardDef,
    existingNames: Set<string>,
    existingTitles?: Set<string>
): { name: string; value: Record<string, unknown> } {
    const name = uniqueDashboardName(def.name, existingNames);
    const value = dashboardDefToConfigValue(def);
    if (typeof value.title === 'string' && value.title.length > 0) {
        const titles = new Set(existingTitles ?? []);
        // Original title stays on the source entry — treat it as taken.
        titles.add(value.title);
        value.title = uniqueDashboardTitle(value.title, titles);
    }
    return { name, value };
}

/** Flat template variables for `{{file.*}}` / `{{data.*}}` interpolation. */
export interface TemplateVars {
    'file.path': string;
    'file.basename': string;
    'file.dir': string;
    'data.rowCount': number;
    'data.headers': string;
    [key: string]: string | number;
}

/** Build the standard variable map for a single file. */
export function buildTemplateVars(
    filePath: string,
    rowCount: number,
    headers: string[]
): TemplateVars {
    const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    const basename = slash >= 0 ? filePath.slice(slash + 1) : filePath;
    const dir = slash >= 0 ? filePath.slice(0, slash) : '';
    return {
        'file.path': filePath,
        'file.basename': basename,
        'file.dir': dir,
        'data.rowCount': rowCount,
        'data.headers': headers.join(', ')
    };
}

/**
 * Value-only interpolation of `{{ key }}` tokens. Unknown keys are left untouched.
 * This performs no code execution; logic belongs in expressions/hooks.
 */
export function interpolateTemplate(text: string, vars: Record<string, string | number>): string {
    return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key: string) => {
        const v = vars[key];
        return v === undefined || v === null ? match : String(v);
    });
}

/** Validate optional fields from an embedded HTML dashboard manifest. */
export function isValidEmbeddedDashboardConfig(obj: unknown): obj is EmbeddedDashboardConfig {
    if (!isPlainObject(obj)) {
        return false;
    }
    if (obj.title !== undefined && typeof obj.title !== 'string') {
        return false;
    }
    if (obj.mode !== undefined && !VALID_MODES.has(obj.mode as string)) {
        return false;
    }
    if (obj.layout !== undefined && !VALID_LAYOUTS.has(obj.layout as string)) {
        return false;
    }
    if (obj.x !== undefined && typeof obj.x !== 'string') {
        return false;
    }
    if (obj.match !== undefined && typeof obj.match !== 'string') {
        return false;
    }
    if (obj.glob !== undefined && typeof obj.glob !== 'string') {
        return false;
    }
    if (obj.columns !== undefined && (typeof obj.columns !== 'number' || !Number.isFinite(obj.columns))) {
        return false;
    }
    if (obj.files !== undefined && !isValidFilesArray(obj.files)) {
        return false;
    }
    return true;
}

const EMBEDDED_MANIFEST_RE =
    /<script\b[^>]*\btype\s*=\s*["']application\/vnd\.vsplotter\+json["'][^>]*>\s*([\s\S]*?)\s*<\/script>/i;

/**
 * Parse and strip an embedded `<script type="application/vnd.vsplotter+json">` block.
 * Malformed JSON or invalid config yields `config: undefined` (body still stripped when a tag matched).
 */
export function parseEmbeddedDashboardManifest(html: string): {
    config: EmbeddedDashboardConfig | undefined;
    body: string;
} {
    const match = EMBEDDED_MANIFEST_RE.exec(html);
    if (!match) {
        return { config: undefined, body: html };
    }
    const body = (html.slice(0, match.index) + html.slice(match.index + match[0].length)).trimStart();
    let parsed: unknown;
    try {
        parsed = JSON.parse(match[1]);
    } catch (err) {
        console.warn('Invalid embedded dashboard manifest JSON:', err);
        return { config: undefined, body };
    }
    if (!isValidEmbeddedDashboardConfig(parsed)) {
        console.warn('Skipping invalid embedded dashboard manifest');
        return { config: undefined, body };
    }
    const config: EmbeddedDashboardConfig = {};
    if (parsed.title !== undefined) {
        config.title = parsed.title;
    }
    if (parsed.mode !== undefined) {
        config.mode = parsed.mode;
    }
    if (parsed.layout !== undefined) {
        config.layout = parsed.layout;
    }
    if (parsed.x !== undefined) {
        config.x = parsed.x;
    }
    if (parsed.match !== undefined) {
        config.match = parsed.match;
    }
    if (parsed.glob !== undefined) {
        config.glob = parsed.glob;
    }
    if (parsed.columns !== undefined) {
        config.columns = parsed.columns;
    }
    if (parsed.files !== undefined) {
        config.files = parsed.files;
    }
    return { config, body };
}

/** True when HTML looks like a static Export Dashboard snapshot (not a live template). */
export function isExportedDashboardHtml(html: string): boolean {
    const head = html.slice(0, 512).toLowerCase();
    if (head.includes('<!doctype')) {
        return true;
    }
    return (
        /class\s*=\s*["'][^"']*\bexport-doc\b/i.test(html) ||
        /class\s*=\s*["'][^"']*\bexport-header\b/i.test(html)
    );
}

/** Normalize a path for comparison (resolve relative against baseDir when provided). */
export function normalizeDashboardHtmlPath(p: string, baseDir?: string): string {
    const joined = baseDir && !isAbsolutePath(p) ? joinPath(baseDir, p) : p;
    return normalizePathSeparators(joined);
}

function isAbsolutePath(p: string): boolean {
    return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
}

function joinPath(base: string, rel: string): string {
    const b = base.replace(/[/\\]+$/, '');
    const r = rel.replace(/^[/\\]+/, '');
    return `${b}/${r}`;
}

function normalizePathSeparators(p: string): string {
    return p.replace(/\\/g, '/').replace(/\/+/g, '/');
}

/** Whether two html paths refer to the same file (relative vs absolute, slash style). */
export function dashboardHtmlPathsEqual(a: string, b: string, workspaceRoot?: string): boolean {
    return normalizeDashboardHtmlPath(a, workspaceRoot) === normalizeDashboardHtmlPath(b, workspaceRoot);
}

/** Return all dashboard defs whose `html` field resolves to `htmlPath`. */
export function findDashboardDefsForHtmlPath(
    defs: DashboardDef[],
    htmlPath: string,
    baseDir: string
): DashboardDef[] {
    const target = normalizeDashboardHtmlPath(htmlPath, baseDir);
    return defs.filter(d => {
        if (!d.html) {
            return false;
        }
        return normalizeDashboardHtmlPath(d.html, baseDir) === target;
    });
}

/**
 * Field-level merge: explicit JSON fields win; omitted JSON fields fall through to embedded.
 * `name` and `html` always come from `json`.
 */
export function mergeDashboardDef(
    json: DashboardDef,
    embedded?: EmbeddedDashboardConfig
): DashboardDef {
    const pick = <K extends keyof EmbeddedDashboardConfig>(
        key: K
    ): EmbeddedDashboardConfig[K] | undefined => {
        if (json[key] !== undefined) {
            return json[key] as EmbeddedDashboardConfig[K];
        }
        return embedded?.[key];
    };
    const out: DashboardDef = {
        name: json.name,
        html: json.html,
        hook: json.hook,
        widgets: json.widgets
    };
    const title = pick('title');
    if (title !== undefined) {
        out.title = title;
    }
    const mode = pick('mode');
    if (mode !== undefined) {
        out.mode = mode;
    }
    const layout = pick('layout');
    if (layout !== undefined) {
        out.layout = layout;
    }
    const x = pick('x');
    if (x !== undefined) {
        out.x = x;
    }
    const match = pick('match');
    if (match !== undefined) {
        out.match = match;
    }
    const glob = pick('glob');
    if (glob !== undefined) {
        out.glob = glob;
    }
    const columns = pick('columns');
    if (columns !== undefined) {
        out.columns = columns;
    }
    const files = pick('files');
    if (files !== undefined) {
        out.files = files;
    }
    return out;
}

/** Expand `{{EXTENSION}}` placeholders in file path lists. */
export function substituteExtensionPaths(files: string[], extensionPath: string): string[] {
    const root = normalizePathSeparators(extensionPath.replace(/[/\\]+$/, ''));
    return files.map(f => {
        if (f.includes(EXTENSION_PATH_PLACEHOLDER)) {
            return normalizePathSeparators(
                f.split(EXTENSION_PATH_PLACEHOLDER).join(root)
            );
        }
        return f;
    });
}

/**
 * Default `{{EXTENSION}}` sample files for a bundled template slug.
 * Blank (and unknown) slugs return undefined — those use workspace `match` instead.
 */
export function defaultBundledTemplateFiles(slug: string): string[] | undefined {
    const ext = EXTENSION_PATH_PLACEHOLDER;
    if (/blank/i.test(slug)) {
        return undefined;
    }
    // More specific slugs first (`split-run` contains "run").
    if (/showcase|feature/i.test(slug)) {
        return [
            `${ext}/media/data/dashboards/runs/run_001.csv`,
            `${ext}/media/data/dashboards/split/telemetry.csv`,
            `${ext}/media/data/dashboards/split/process.csv`,
            `${ext}/media/data/sampledata.csv`
        ];
    }
    if (/split/i.test(slug)) {
        return [
            `${ext}/media/data/dashboards/split/telemetry.csv`,
            `${ext}/media/data/dashboards/split/process.csv`
        ];
    }
    if (/finance/i.test(slug)) {
        return [`${ext}/media/data/finance/GOOG.csv`];
    }
    if (/run/i.test(slug) || /report/i.test(slug)) {
        return [1, 2, 3, 4].map(
            n => `${ext}/media/data/dashboards/runs/run_00${n}.csv`
        );
    }
    return undefined;
}

function applyBundledTemplateModeDefaults(next: EmbeddedDashboardConfig, slug: string): void {
    if (/showcase|feature/i.test(slug)) {
        next.mode = next.mode || 'composite';
        next.x = next.x || 'Time';
    } else if (/split/i.test(slug)) {
        next.mode = next.mode || 'composite';
        next.x = next.x || 'Time';
    } else if (/finance/i.test(slug)) {
        next.mode = next.mode || 'per-file';
        next.x = next.x || 'Date';
    } else if (/run/i.test(slug) || /report/i.test(slug)) {
        next.mode = next.mode || 'per-file';
        next.x = next.x || 'Time';
    }
}

/**
 * Rewrite a bundled template's embedded manifest for workspace use:
 * keep / restore `{{EXTENSION}}` sample `files` for every non-blank starter so
 * demos resolve against bundled CSVs; drop other absolute `files`; blank keeps
 * workspace `match` only.
 */
export function prepareManifestForWorkspace(html: string, slug: string): string {
    const { config, body } = parseEmbeddedDashboardManifest(html);
    const next: EmbeddedDashboardConfig = { ...(config || {}) };
    const isBlank = /blank/i.test(slug);

    if (next.files) {
        const extFiles = next.files.filter(
            f => typeof f === 'string' && f.includes(EXTENSION_PATH_PLACEHOLDER)
        );
        if (extFiles.length > 0) {
            next.files = extFiles;
        } else {
            delete next.files;
        }
    }

    if (!isBlank && (!next.files || next.files.length === 0)) {
        const bundled = defaultBundledTemplateFiles(slug);
        if (bundled) {
            next.files = bundled;
        }
    }

    if (isBlank) {
        delete next.files;
        if (!next.match && !next.glob) {
            next.match = '.*\\.(csv|tsv)$';
        }
        next.mode = next.mode || 'per-file';
    } else {
        applyBundledTemplateModeDefaults(next, slug);
        if ((!next.files || next.files.length === 0) && !next.match && !next.glob) {
            next.match = '.*\\.(csv|tsv)$';
            next.mode = next.mode || 'per-file';
        }
    }

    const script =
        `<script type="${VSP_DASHBOARD_MIME}" id="vsp-dashboard">\n` +
        `${JSON.stringify(next, null, 2)}\n` +
        `</script>\n\n`;
    return script + body;
}

/** Build a synthetic DashboardDef from an embedded manifest (or defaults) for ad-hoc opens. */
export function buildAdHocDashboardDef(
    htmlPath: string,
    embedded?: EmbeddedDashboardConfig
): DashboardDef {
    const slash = Math.max(htmlPath.lastIndexOf('/'), htmlPath.lastIndexOf('\\'));
    const basename = slash >= 0 ? htmlPath.slice(slash + 1) : htmlPath;
    const stem = basename.replace(/\.html?$/i, '') || 'Dashboard';
    const base: DashboardDef = {
        name: stem,
        title: embedded?.title || stem,
        html: htmlPath,
        mode: embedded?.mode || 'per-file'
    };
    return mergeDashboardDef(base, embedded);
}

/** Validate a `__templates__` entry (name supplied by {@link parseTemplates}). */
export function isValidTemplate(obj: unknown): boolean {
    if (!isPlainObject(obj)) {
        return false;
    }
    if (typeof obj.html !== 'string' || !obj.html.length) {
        return false;
    }
    if (obj.description !== undefined && typeof obj.description !== 'string') {
        return false;
    }
    if (obj.title !== undefined && typeof obj.title !== 'string') {
        return false;
    }
    return true;
}

/** Parse the `__templates__` config value into an array with `name` filled in. */
export function parseTemplates(raw: unknown): DashboardTemplateDef[] {
    if (!isPlainObject(raw)) {
        return [];
    }
    const out: DashboardTemplateDef[] = [];
    for (const [name, def] of Object.entries(raw)) {
        if (isValidTemplate(def)) {
            const d = def as Record<string, unknown>;
            out.push({
                name,
                html: d.html as string,
                description: typeof d.description === 'string' ? d.description : undefined,
                title: typeof d.title === 'string' ? d.title : undefined
            });
        } else {
            console.warn(`Skipping invalid template definition "${name}"`);
        }
    }
    return out;
}

/** Whether the config object contains a templates section. */
export function hasTemplatesSection(config: unknown): boolean {
    return isPlainObject(config) && isPlainObject(config[VS_TEMPLATES_CONFIG_KEY]);
}

/** Slugify a template label for a default filename (e.g. "Run Report" → "run-report"). */
export function slugifyTemplateName(label: string): string {
    return label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'dashboard';
}
