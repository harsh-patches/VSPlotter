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
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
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

/** Pass/fail acceptance check: `value` is a boolean expression, truthy = pass. */
export interface CheckWidget {
    type: 'check';
    label: string;
    /** Sandboxed boolean expression (evaluated in the webview); truthy = PASS. */
    value: string;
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

const WIDGET_TYPES = new Set(['markdown', 'stat', 'events', 'plot', 'grid', 'check']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const VALID_MODES = new Set(['per-file', 'aggregate', 'both', 'sections', 'composite']);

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
        case 'plot':
            return w.y === undefined || Array.isArray(w.y);
        case 'grid':
            return true;
        case 'check':
            return typeof w.label === 'string' && typeof w.value === 'string';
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
    if (obj.mode !== undefined && !VALID_MODES.has(obj.mode as string)) {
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
