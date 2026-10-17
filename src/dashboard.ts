/**
 * Dashboard model shared by all three authoring layers (JSON, HTML template, JS hook).
 *
 * This module is intentionally free of `vscode` and other host-only imports so it can be
 * unit-tested and (its types) reused by the webview. The host (extension.ts) resolves each
 * widget into concrete plot/grid payloads; the webview evaluates `stat`/`events`/`annotations`
 * expressions in its sandbox.
 */

import * as fs from 'fs';
import * as path from 'path';
import {
    maxDwell,
    matchesSequence,
    max as seriesMaxOf,
    mean as seriesMeanOf,
    min as seriesMinOf,
    regions,
    timeUntil,
    timeWhen,
    type EventPoint
} from './analysis';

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
    /** Stable id for check links and Edit layout (assigned on first Edit / Save). */
    id?: string;
    text: string;
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis default to 3. */
    minSpan?: number;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

export interface StatWidget {
    type: 'stat';
    id?: string;
    label: string;
    /** Sandboxed expression returning a scalar (evaluated in the webview). */
    value: string;
    /** Optional number format: integer count of decimals, or a d3-ish token left to the webview. */
    format?: string;
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis default to 3. */
    minSpan?: number;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

export interface EventsWidget {
    type: 'events';
    id?: string;
    title: string;
    /** Sandboxed expression returning an EventPoint[] (evaluated in the webview). */
    value: string;
    /**
     * X column for detectors in `value` (falls back to dashboard `x`, then sample index).
     * Same meaning as plot widget `x`.
     */
    x?: string;
    /**
     * Table columns to show (`#`, `x`, `kind`, `y`, `from`, `to`).
     * Default: transitions → `#`/`x`/`from`/`to`; otherwise `#`/`x`/`kind`/`y`,
     * omitting `kind` when every event shares the same kind.
     */
    columns?: string[];
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis default to 3. */
    minSpan?: number;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

/** Plot widget body mirrors PlotSettings; extra `annotations` overlays detected events. */
export interface PlotWidget {
    type: 'plot';
    id?: string;
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis default to 3. */
    minSpan?: number;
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
    /**
     * Integer → string maps for X/Y columns (sparse codes kept as numeric data).
     * Same shape as PlotSettings.enumMap.
     */
    enumMap?: Record<string, { values: Record<string, string>; default?: string }>;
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

/** Graded gate outcome used by limits / timing / when checks. */
export type GateStatus = 'pass' | 'warn' | 'fail';

/**
 * Declarative acceptance / plot limit for a numeric column.
 * Pass when series min ≥ `min` (if set) and series max ≤ `max` (if set).
 * Optional `warnMin` / `warnMax` form a soft band inside the hard bounds.
 * At least one of `min` / `max` is required. HTML: `limits-column` / `limits-min` /
 * `limits-max` / `limits-warn-min` / `limits-warn-max` / `limits-label`.
 */
/** Number or `{{params.name}}` reference used in limit bounds. */
export type LimitBound = number | string;

export interface LimitSpec {
    /** Column to gate (required on checks; defaults to first Y on plots). */
    column?: string;
    /** Lower bound (inclusive). May be `{{params.name}}`. */
    min?: LimitBound;
    /** Upper bound (inclusive). May be `{{params.name}}`. */
    max?: LimitBound;
    /** Soft lower bound (inclusive); warn when seriesMin < warnMin but hard still OK. */
    warnMin?: LimitBound;
    /** Soft upper bound (inclusive); warn when seriesMax > warnMax but hard still OK. */
    warnMax?: LimitBound;
    /** Optional caption drawn near the limit line(s). */
    label?: string;
    /** uPlot scale key; defaults to `numeric` (shared non-enum Y). */
    scale?: string;
}

/** Result of evaluating a {@link LimitSpec} against a numeric series. */
export interface LimitGateResult {
    /** Graded status; `passed` is true only when status is `pass`. */
    status: GateStatus;
    passed: boolean;
    seriesMin: number;
    seriesMax: number;
    /** Default detail string (measured extrema). */
    detail: string;
}

/**
 * Declarative timing / state-path gate for a categorical (or numeric enum) column.
 * HTML: `timing-column`, `timing-enter`, `timing-within`, `timing-hold-*`,
 * `timing-sequence`, `timing-from` / `timing-to` / `timing-gap-max`, plus soft `timing-warn-*`.
 */
export interface TimingSpec {
    column: string;
    /** Value that must appear; gated by `within` / `warnWithin` when set. */
    enter?: string | number;
    /** Max elapsed from series start x0 to first enter. */
    within?: number;
    /** Soft twin of `within` → WARN if warnWithin < elapsed ≤ within (hard still OK). */
    warnWithin?: number;
    /** Value for continuous-hold gates (defaults to `enter` when hold bounds are set). */
    hold?: string | number;
    holdMin?: number;
    holdMax?: number;
    warnHoldMin?: number;
    /** Contiguous subsequence of the state path. */
    sequence?: Array<string | number>;
    /** After leaving `from`, must reach `to` within `gapMax` (see {@link timeUntil}). */
    from?: string | number;
    to?: string | number;
    gapMax?: number;
    warnGapMax?: number;
    label?: string;
}

/** Result of evaluating a {@link TimingSpec}. */
export interface TimingGateResult {
    status: GateStatus;
    passed: boolean;
    detail: string;
    metrics: Record<string, number | string | boolean | null | undefined>;
}

/**
 * Cross-file (or dual-column) window+measure gate: aggregate a measure column
 * over x-intervals where a window column equals a value, then apply limit-like bounds.
 */
export interface WindowMeasureSpec {
    window: {
        source: string;
        column: string;
        equals: string | number;
        /** X column; defaults to the dashboard `x`. */
        x?: string;
    };
    measure: {
        source: string;
        column: string;
        x?: string;
        agg: 'min' | 'max' | 'mean';
        min?: number;
        max?: number;
        warnMin?: number;
        warnMax?: number;
    };
}

/** Result of evaluating a {@link WindowMeasureSpec} against resolved series. */
export interface WhenGateResult {
    status: GateStatus;
    passed: boolean;
    detail: string;
    value: number;
    regionCount: number;
    sampleCount: number;
}

/**
 * ±σ band spec for dashboard plots.
 * - `mode: "control"` (default): horizontal mean ± k·σ process-control band.
 *   With {@link SigmaBounds.window}, a Bollinger-style rolling μ±kσ tube.
 * - `mode: "series"`: tube following the column values at y ± k·σ (global population σ).
 *   With {@link SigmaBounds.window}, half-width is k × rolling σ.
 */
export interface SigmaBounds {
    column?: string;
    k?: number;
    /** uPlot scale key; defaults to `numeric` (shared non-enum Y). Overlays/subplots may need `y`. */
    scale?: string;
    /** `"control"` = horizontal μ±kσ (default); `"series"` = curve-following y±kσ tube. */
    mode?: 'control' | 'series';
    /**
     * Trailing sample count for rolling μ/σ (≥ 2). Omit for global μ/σ over the
     * whole column (same as `rolling()` window semantics).
     */
    window?: number;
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
    id?: string;
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis default to 3. */
    minSpan?: number;
    title?: string;
    gridOptions?: Record<string, unknown>;
    userOptions?: Record<string, unknown>;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

/**
 * Acceptance check: freeform `value` expr and/or declarative `limits` / `timing` / `when`.
 * Evaluation precedence: `when` > `timing` > `limits` > `value`. At least one gate required.
 */
export interface CheckWidget {
    type: 'check';
    id?: string;
    label: string;
    /** Sandboxed expression: truthy = PASS, or `'pass'|'warn'|'fail'` string. */
    value?: string;
    /** Declarative column min/max gate. */
    limits?: LimitSpec;
    /** Declarative timing / state-path gate. */
    timing?: TimingSpec;
    /** Declarative cross-file window+measure gate. */
    when?: WindowMeasureSpec;
    /**
     * Soft-fail for boolean `value` only: falsy results become WARN instead of FAIL.
     * Ignored when the expression returns an explicit `'pass'|'warn'|'fail'` string.
     */
    severity?: 'error' | 'warn';
    /**
     * Optional expression rendered as supporting detail for every outcome
     * (e.g. the measured value). Used when no state-specific detail applies.
     */
    detail?: string;
    /** Opt-in detail expression when the check is PASS (falls back to {@link detail}). */
    detailPass?: string;
    /** Opt-in detail expression when the check is FAIL (falls back to {@link detail}). */
    detailFail?: string;
    /** Opt-in detail expression when the check is WARN (falls back to {@link detail}). */
    detailWarn?: string;
    /** Optional number format applied to detail expressions when they resolve to a number. */
    format?: string;
    /**
     * Drill-down target: the `title`/`id` of another widget to scroll to and flash
     * when the check is clicked (e.g. a plot showing the gated column).
     */
    link?: string;
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis default to 3. */
    minSpan?: number;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

/**
 * Pick the detail expression for a check outcome.
 * State-specific fields (`detailPass` / `detailFail` / `detailWarn`) win; otherwise `detail`.
 */
export function resolveCheckDetailExpr(
    widget: {
        detail?: string;
        detailPass?: string;
        detailFail?: string;
        detailWarn?: string;
    },
    state: 'pass' | 'warn' | 'fail' | 'err'
): string | undefined {
    if (state === 'pass' && typeof widget.detailPass === 'string' && widget.detailPass.length) {
        return widget.detailPass;
    }
    if (state === 'fail' && typeof widget.detailFail === 'string' && widget.detailFail.length) {
        return widget.detailFail;
    }
    if (state === 'warn' && typeof widget.detailWarn === 'string' && widget.detailWarn.length) {
        return widget.detailWarn;
    }
    if (typeof widget.detail === 'string' && widget.detail.length) {
        return widget.detail;
    }
    return undefined;
}

/** True when the author supplied any custom detail expression (state-specific or shared). */
export function checkHasCustomDetail(widget: {
    detail?: string;
    detailPass?: string;
    detailFail?: string;
    detailWarn?: string;
}): boolean {
    return (typeof widget.detail === 'string' && widget.detail.length > 0)
        || (typeof widget.detailPass === 'string' && widget.detailPass.length > 0)
        || (typeof widget.detailFail === 'string' && widget.detailFail.length > 0)
        || (typeof widget.detailWarn === 'string' && widget.detailWarn.length > 0);
}

/** One declared column in a {@link CompareWidget}. */
export interface CompareColumn {
    /** Column header shown in the compare table. */
    label: string;
    /** Sandboxed expression evaluated per matched file, returning a scalar. */
    expr: string;
    /** Optional number format applied to the resolved value. */
    format?: string;
}

/**
 * Multi-run comparison table (aggregate, the aggregate half of both, or once above
 * sections): rows are matched files, columns are the declared expressions. When a
 * `baseline` is set, each cell shows the value and its delta vs the baseline row,
 * colored by optional `limits`.
 */
export interface CompareWidget {
    type: 'compare';
    id?: string;
    title?: string;
    /** One column per declared expression. */
    columns: CompareColumn[];
    /** Optional limit(s) applied to each cell value for pass/warn/fail coloring. */
    limits?: LimitSpec | LimitSpec[];
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis default to 3. */
    minSpan?: number;
    /** Bind this widget to a specific matched file (basename / path suffix / absolute). */
    source?: WidgetSource;
}

/**
 * JSON gate card: one check ↔ plot shell with shared `limits` (worst extra check wins).
 * Not a nested `group`. HTML Gate Card CSS lives on `.dash-gate-card`.
 */
export interface GateWidget {
    type: 'gate';
    id?: string;
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis default to 3. */
    minSpan?: number;
    source?: WidgetSource;
    title?: string;
    /** Supporting note under the category kicker (HTML `.recipe-note`). */
    note?: string;
    /** Primary check label (defaults to `title`); rendered at 12px like HTML `vsp-check`. */
    label?: string;
    x?: string;
    y?: string[];
    opts?: Record<string, unknown>;
    annotations?: string | EventPoint[];
    sigmaBounds?: SigmaBounds | SigmaBounds[];
    referenceLines?: ReferenceLine | ReferenceLine[];
    /** Shared spec corridor (plot overlay + primary check). Column defaults to first Y. */
    limits?: LimitSpec;
    timing?: TimingSpec;
    when?: WindowMeasureSpec;
    value?: string;
    format?: string;
    severity?: 'error' | 'warn';
    detail?: string;
    detailPass?: string;
    detailFail?: string;
    detailWarn?: string;
    /** Extra checks on the same card (worst status wins). */
    checks?: CheckWidget[];
}

/** In-body PASS/WARN/FAIL rollup card (export header verdict is separate). */
export interface VerdictWidget {
    type: 'verdict';
    id?: string;
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis/rollup default to 3. */
    minSpan?: number;
    source?: WidgetSource;
    title?: string;
}

/**
 * Runtime include boundary stamped on expanded clones. Not an authoring field
 * and not written back by {@link dashboardDefToConfigValue}.
 */
export interface IncludeScopeStamp {
    /** Include ref (catalog key or fragment path) that authored this widget. */
    origin: string;
    /** Ancestor include refs, outermost first. */
    ancestors: string[];
}

/**
 * PASS/WARN/FAIL card for a subset of checks.
 * `widgets` names check, gate, or kpis ids. Omit it only inside an include:
 * the card then counts checks from that include (including nested includes).
 */
export interface RollupWidget {
    type: 'rollup';
    id?: string;
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis/rollup default to 3. */
    minSpan?: number;
    title?: string;
    /** Check, gate, or kpis ids. Omit to count the enclosing include. */
    widgets?: string[];
    /** Set by include expansion or `<vsp-include rollup>`. */
    includeScope?: IncludeScopeStamp;
}

/** One draggable band of stat/check cards (cap 8 items). */
export interface KpisWidget {
    type: 'kpis';
    id?: string;
    span?: number;
    /** Floor for editor width chips; omitted gate/verdict/kpis default to 3. */
    minSpan?: number;
    source?: WidgetSource;
    title?: string;
    items: Array<StatWidget | CheckWidget>;
}

export type DashboardWidget =
    | MarkdownWidget
    | StatWidget
    | EventsWidget
    | PlotWidget
    | GridWidget
    | CheckWidget
    | CompareWidget
    | GateWidget
    | VerdictWidget
    | KpisWidget
    | RollupWidget;

/** Optional report metadata shown in the live header and HTML export. */
export interface DashboardReportMeta {
    /** Run / build identifier echoed in the header. */
    runId?: string;
    /** Secondary title line under the dashboard title. */
    subtitle?: string;
    /** Arbitrary key/value pairs rendered as a metadata table. */
    fields?: Record<string, string>;
    /** Relative or absolute path / URL for a logo image in the export header. */
    logo?: string;
}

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
    /**
     * When false, do not show under File Explorer matching files.
     * When true or omitted, show under each explorer file matched by `files` / `match` / `glob`.
     */
    fileExplorer?: boolean;
    /**
     * When true (default for `sections` with more than one file), show a table of
     * contents linking to each file section. Set false to opt out.
     */
    toc?: boolean;
    mode?: DashboardMode;
    layout?: DashboardLayout;
    columns?: number;
    /** Default X column bound into expression context (crossings/transitions/etc.); falls back to row index. */
    x?: string;
    /** Optional report metadata for header / export. */
    report?: DashboardReportMeta;
    /**
     * Baseline file designation for multi-run comparison (basename, path fragment,
     * or absolute path). Resolved against the dashboard file list.
     */
    baseline?: string;
    /**
     * Declarative toolbar parameters available as `params.name` in expressions.
     */
    params?: DashboardParamDef[];
    /**
     * Compose widgets from other registered dashboards (by map key) and/or JSON
     * fragment files (relative/absolute paths). Expanded at parse/load time into
     * {@link widgets}; parent owns match/mode/layout/params.
     */
    include?: string[];
    /**
     * JSON widget list (Layer 1). After {@link parseDashboardsWithErrors} expands
     * `include`, this holds the effective (merged) widgets used at open/export.
     */
    widgets?: DashboardWidget[];
    /**
     * Authoring-time local widgets before include expansion. Set only when
     * `include` was present so {@link dashboardDefToConfigValue} can round-trip
     * without duplicating included widgets into the config file.
     */
    localWidgets?: DashboardWidget[];
    /** Bundled/relative HTML template path (Layer 2). Overrides `widgets` for layout. */
    html?: string;
    /** Relative JS hook module path (Layer 3). Overrides `widgets`. */
    hook?: string;
    /**
     * Runtime-only: generic / unsaved dashboard. Never written to `__dashboards__`.
     */
    ephemeral?: boolean;
}

/**
 * JSON fragment file shape for dashboard `include` paths.
 * Fragments are not registered under `__dashboards__` and stay out of the tree.
 */
export interface DashboardFragment {
    widgets?: DashboardWidget[];
    include?: string[];
}

/** Options for {@link parseDashboardsWithErrors} / {@link parseDashboards}. */
export interface ParseDashboardsOptions {
    /** Search roots for fragment file includes (see {@link dashboardAssetSearchRoots}). */
    searchRoots?: readonly string[];
}

/** Declarative dashboard parameter control. */
export interface DashboardParamDef {
    name: string;
    type: 'number' | 'select' | 'column' | 'range';
    default?: number | string;
    label?: string;
    min?: number;
    max?: number;
    step?: number;
    /** For `select`: fixed option list. */
    options?: Array<string | number | { value: string | number; label?: string }>;
    /** For `column`: optional source file basename/path to read headers from. */
    source?: string;
}

/** Partial config from an embedded HTML `<script type="application/vnd.vsplotter+json">` block. */
export type EmbeddedDashboardConfig = Pick<
    DashboardDef,
    'title' | 'mode' | 'x' | 'match' | 'glob' | 'layout' | 'columns' | 'files' |
    'fileExplorer' | 'toc' | 'report' | 'baseline' | 'params'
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

/** Quick-pick row for {@link buildShowSampleDashboardPicks} (no vscode dependency). */
export interface SampleDashboardPickItem {
    /** Separator label when `separator` is true; otherwise the pick label. */
    label: string;
    separator?: boolean;
    description?: string;
    detail?: string;
    def?: DashboardDef;
}

const LATE_HTML_SAMPLE_NAMES = new Set([
    'live refresh dashboard',
    'feature showcase'
]);

/**
 * Authoring layer for Show Sample Dashboard grouping.
 * Hook wins over html when both are set (same precedence as open/export).
 */
export function sampleDashboardAuthoringKind(d: DashboardDef): 'json' | 'hook' | 'html' {
    if (d.hook) {
        return 'hook';
    }
    if (d.html) {
        return 'html';
    }
    return 'json';
}

/**
 * Build Show Sample Dashboard quick-pick rows grouped by authoring layer:
 * JSON samples → JS hooks → HTML samples (example-json HTML first, then remaining
 * bundled templates). Live Refresh and Feature Showcase stay last within HTML.
 * Skips catalog templates already referenced by `html` path or shadowed by name.
 */
export function buildShowSampleDashboardPicks(
    defs: DashboardDef[],
    catalog: BundledTemplateCatalogEntry[],
    options?: { liveRefreshName?: string }
): SampleDashboardPickItem[] {
    const liveName = options?.liveRefreshName || 'Live Refresh Dashboard';
    const referencedHtml = new Set(
        defs.map(d => d.html).filter((h): h is string => typeof h === 'string' && h.length > 0)
    );
    const sampleNames = new Set(defs.map(d => d.name.toLowerCase()));

    const jsonDefs = defs.filter(d => sampleDashboardAuthoringKind(d) === 'json');
    const hookDefs = defs.filter(d => sampleDashboardAuthoringKind(d) === 'hook');
    const htmlFromExample = defs.filter(d => sampleDashboardAuthoringKind(d) === 'html');

    const catalogHtml: SampleDashboardPickItem[] = [];
    for (const t of catalog) {
        if (t.id === 'blank') {
            continue;
        }
        const html = `templates/${t.file}`;
        if (referencedHtml.has(html) || sampleNames.has(t.label.toLowerCase())) {
            continue;
        }
        catalogHtml.push({
            label: t.label,
            description: t.category,
            detail: t.description,
            def: { name: t.label, title: t.label, html }
        });
    }

    const describeExample = (d: DashboardDef): string => {
        if (d.name === liveName) {
            return 'live demo · creates a writable workspace CSV';
        }
        const kind = sampleDashboardAuthoringKind(d);
        if (kind === 'html') {
            return `${d.mode || 'per-file'} · html`;
        }
        if (kind === 'hook') {
            return `${d.mode || 'per-file'} · hook`;
        }
        return d.mode || 'per-file';
    };

    const toPick = (d: DashboardDef): SampleDashboardPickItem => ({
        label: d.name,
        description: describeExample(d),
        def: d
    });

    const lateHtml: DashboardDef[] = [];
    const earlyHtml: DashboardDef[] = [];
    for (const d of htmlFromExample) {
        if (LATE_HTML_SAMPLE_NAMES.has(d.name.toLowerCase())) {
            lateHtml.push(d);
        } else {
            earlyHtml.push(d);
        }
    }
    // Stable late order: Live Refresh then Feature Showcase when both present.
    lateHtml.sort((a, b) => {
        const ai = a.name.toLowerCase() === 'live refresh dashboard' ? 0 : 1;
        const bi = b.name.toLowerCase() === 'live refresh dashboard' ? 0 : 1;
        return ai - bi;
    });

    const items: SampleDashboardPickItem[] = [];
    if (jsonDefs.length > 0) {
        items.push({ label: 'JSON samples', separator: true });
        items.push(...jsonDefs.map(toPick));
    }
    if (hookDefs.length > 0) {
        items.push({ label: 'JS hooks', separator: true });
        items.push(...hookDefs.map(toPick));
    }
    if (earlyHtml.length > 0 || catalogHtml.length > 0 || lateHtml.length > 0) {
        items.push({ label: 'HTML samples', separator: true });
        items.push(...earlyHtml.map(toPick));
        items.push(...catalogHtml);
        items.push(...lateHtml.map(toPick));
    }
    return items;
}

const WIDGET_TYPES = new Set([
    'markdown',
    'stat',
    'events',
    'plot',
    'grid',
    'check',
    'compare',
    'gate',
    'verdict',
    'kpis',
    'rollup'
]);

const WIDGET_ID_RE = /^[a-zA-Z0-9._-]+$/;

const VALID_PARAM_TYPES = new Set(['number', 'select', 'column', 'range']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const VALID_MODES = new Set(['per-file', 'aggregate', 'both', 'sections', 'composite']);
const VALID_LAYOUTS = new Set(['grid', 'rows', 'columns']);

function isValidFilesArray(v: unknown): v is string[] {
    return Array.isArray(v) && v.length > 0 && v.every(f => typeof f === 'string' && f.length > 0);
}

function isFiniteBound(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

/** True when `v` is a `{{params.name}}` template reference. */
export function isParamBoundRef(v: unknown): v is string {
    return typeof v === 'string' && /^\s*\{\{\s*params\.[\w-]+\s*\}\}\s*$/.test(v);
}

/** True when `v` is a finite number or a `{{params.name}}` reference. */
export function isLimitBound(v: unknown): v is LimitBound {
    return isFiniteBound(v) || isParamBoundRef(v);
}

/**
 * Validate a {@link LimitSpec}. When `requireColumn` is true (checks), `column` must
 * be a non-empty string; plots may omit it and default to the first Y series.
 * Bounds may be numbers or `{{params.name}}` strings; numeric ordering is checked
 * only when both sides of a comparison are numbers.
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
    if (hasMin && !isLimitBound(v.min)) {
        return false;
    }
    if (hasMax && !isLimitBound(v.max)) {
        return false;
    }
    if (hasMin && hasMax && isFiniteBound(v.min) && isFiniteBound(v.max) && v.min > v.max) {
        return false;
    }
    const hasWarnMin = v.warnMin !== undefined;
    const hasWarnMax = v.warnMax !== undefined;
    if (hasWarnMin && !isLimitBound(v.warnMin)) {
        return false;
    }
    if (hasWarnMax && !isLimitBound(v.warnMax)) {
        return false;
    }
    if (
        hasWarnMin &&
        hasWarnMax &&
        isFiniteBound(v.warnMin) &&
        isFiniteBound(v.warnMax) &&
        v.warnMin > v.warnMax
    ) {
        return false;
    }
    // Soft band must lie inside the hard band when both sides are numeric.
    if (hasWarnMin && hasMin && isFiniteBound(v.warnMin) && isFiniteBound(v.min) && v.warnMin < v.min) {
        return false;
    }
    if (hasWarnMax && hasMax && isFiniteBound(v.warnMax) && isFiniteBound(v.max) && v.warnMax > v.max) {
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
 * Hard fail outside `min`/`max`; warn when hard OK but outside `warnMin`/`warnMax`.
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
    const hasMin = isFiniteBound(limit.min);
    const hasMax = isFiniteBound(limit.max);
    const hasWarnMin = isFiniteBound(limit.warnMin);
    const hasWarnMax = isFiniteBound(limit.warnMax);
    const minOk = !hasMin || (Number.isFinite(seriesMin) && seriesMin >= (limit.min as number));
    const maxOk = !hasMax || (Number.isFinite(seriesMax) && seriesMax <= (limit.max as number));
    let status: GateStatus = minOk && maxOk ? 'pass' : 'fail';
    if (status === 'pass') {
        const warnMinOk = !hasWarnMin || (Number.isFinite(seriesMin) && seriesMin >= (limit.warnMin as number));
        const warnMaxOk = !hasWarnMax || (Number.isFinite(seriesMax) && seriesMax <= (limit.warnMax as number));
        if (!warnMinOk || !warnMaxOk) {
            status = 'warn';
        }
    }
    const parts: string[] = [];
    if (hasMin || hasWarnMin) {
        parts.push(`min=${Number.isFinite(seriesMin) ? seriesMin : 'n/a'}`);
    }
    if (hasMax || hasWarnMax) {
        parts.push(`max=${Number.isFinite(seriesMax) ? seriesMax : 'n/a'}`);
    }
    return {
        status,
        passed: status === 'pass',
        seriesMin,
        seriesMax,
        detail: parts.length ? parts.join(', ') : `min=${seriesMin}, max=${seriesMax}`
    };
}

function isScalarValue(v: unknown): v is string | number {
    return typeof v === 'string' || typeof v === 'number';
}

/** Validate a {@link TimingSpec}. */
export function isValidTimingSpec(v: unknown): v is TimingSpec {
    if (!isPlainObject(v)) {
        return false;
    }
    if (typeof v.column !== 'string' || v.column.length === 0) {
        return false;
    }
    if (v.label !== undefined && typeof v.label !== 'string') {
        return false;
    }
    if (v.enter !== undefined && !isScalarValue(v.enter)) {
        return false;
    }
    if (v.hold !== undefined && !isScalarValue(v.hold)) {
        return false;
    }
    if (v.from !== undefined && !isScalarValue(v.from)) {
        return false;
    }
    if (v.to !== undefined && !isScalarValue(v.to)) {
        return false;
    }
    for (const key of ['within', 'warnWithin', 'holdMin', 'holdMax', 'warnHoldMin', 'gapMax', 'warnGapMax'] as const) {
        if (v[key] !== undefined && !isFiniteBound(v[key])) {
            return false;
        }
    }
    if (v.sequence !== undefined) {
        if (!Array.isArray(v.sequence) || v.sequence.length === 0) {
            return false;
        }
        if (!v.sequence.every(isScalarValue)) {
            return false;
        }
    }
    if (
        isFiniteBound(v.within) &&
        isFiniteBound(v.warnWithin) &&
        (v.warnWithin as number) > (v.within as number)
    ) {
        return false;
    }
    if (
        isFiniteBound(v.holdMin) &&
        isFiniteBound(v.warnHoldMin) &&
        (v.warnHoldMin as number) < (v.holdMin as number)
    ) {
        return false;
    }
    if (
        isFiniteBound(v.gapMax) &&
        isFiniteBound(v.warnGapMax) &&
        (v.warnGapMax as number) > (v.gapMax as number)
    ) {
        return false;
    }
    if (isFiniteBound(v.holdMin) && isFiniteBound(v.holdMax) && (v.holdMin as number) > (v.holdMax as number)) {
        return false;
    }

    const hasEnterGate =
        v.enter !== undefined && (isFiniteBound(v.within) || isFiniteBound(v.warnWithin));
    const holdValue = v.hold !== undefined ? v.hold : v.enter;
    const hasHoldGate =
        holdValue !== undefined &&
        (isFiniteBound(v.holdMin) || isFiniteBound(v.holdMax) || isFiniteBound(v.warnHoldMin));
    const hasSequence = Array.isArray(v.sequence) && v.sequence.length > 0;
    const hasGapGate =
        v.from !== undefined &&
        v.to !== undefined &&
        (isFiniteBound(v.gapMax) || isFiniteBound(v.warnGapMax));
    return hasEnterGate || hasHoldGate || hasSequence || hasGapGate;
}

function firstFiniteX(xSeries: Array<number | null | undefined | string> | undefined, len: number): number {
    if (xSeries) {
        for (let i = 0; i < len; i++) {
            const raw = xSeries[i];
            if (raw === null || raw === undefined || raw === '') {
                continue;
            }
            const n = typeof raw === 'number' ? raw : Number(raw);
            if (Number.isFinite(n)) {
                return n;
            }
        }
    }
    return 0;
}

function toNumericSeries(
    series: Array<number | null | undefined | string> | undefined,
    len: number
): Array<number | null | undefined> {
    const out: Array<number | null | undefined> = [];
    for (let i = 0; i < len; i++) {
        const raw = series ? series[i] : i;
        if (raw === null || raw === undefined || raw === '') {
            out.push(null);
            continue;
        }
        const n = typeof raw === 'number' ? raw : Number(raw);
        out.push(Number.isFinite(n) ? n : null);
    }
    return out;
}

function worseStatus(a: GateStatus, b: GateStatus): GateStatus {
    const rank = { pass: 0, warn: 1, fail: 2 };
    return rank[b] > rank[a] ? b : a;
}

/**
 * Evaluate a {@link TimingSpec} against aligned x/y series.
 * Fail beats warn beats pass across present constraints.
 */
export function evalTimingGate(
    spec: TimingSpec,
    xSeries: Array<number | null | undefined | string> | undefined,
    ySeries: Array<number | null | undefined | string>
): TimingGateResult {
    const y = ySeries as Array<string | number | null | undefined>;
    const xNum = toNumericSeries(xSeries, y.length);
    const x0 = firstFiniteX(xSeries, y.length);
    let status: GateStatus = 'pass';
    const parts: string[] = [];
    const metrics: TimingGateResult['metrics'] = {};

    if (spec.enter !== undefined && (isFiniteBound(spec.within) || isFiniteBound(spec.warnWithin))) {
        const t = timeWhen(xNum, y, v => v === spec.enter);
        metrics.enterAt = t;
        if (t === null) {
            status = worseStatus(status, 'fail');
            parts.push(`enter ${String(spec.enter)}: missing`);
        } else {
            const elapsed = t - x0;
            metrics.enterElapsed = elapsed;
            parts.push(`enter@${elapsed}`);
            if (isFiniteBound(spec.within) && elapsed > (spec.within as number)) {
                status = worseStatus(status, 'fail');
            } else if (isFiniteBound(spec.warnWithin) && elapsed > (spec.warnWithin as number)) {
                status = worseStatus(status, 'warn');
            }
        }
    }

    const holdValue = spec.hold !== undefined ? spec.hold : spec.enter;
    if (
        holdValue !== undefined &&
        (isFiniteBound(spec.holdMin) || isFiniteBound(spec.holdMax) || isFiniteBound(spec.warnHoldMin))
    ) {
        const dwell = maxDwell(xNum, y, holdValue);
        metrics.maxDwell = dwell;
        parts.push(`hold(${String(holdValue)})=${dwell}`);
        if (isFiniteBound(spec.holdMin) && dwell < (spec.holdMin as number)) {
            status = worseStatus(status, 'fail');
        } else if (isFiniteBound(spec.warnHoldMin) && dwell < (spec.warnHoldMin as number)) {
            status = worseStatus(status, 'warn');
        }
        if (isFiniteBound(spec.holdMax) && dwell > (spec.holdMax as number)) {
            status = worseStatus(status, 'fail');
        }
    }

    if (Array.isArray(spec.sequence) && spec.sequence.length > 0) {
        const ok = matchesSequence(y, spec.sequence);
        metrics.sequenceOk = ok;
        parts.push(ok ? `sequence ok` : `sequence miss`);
        if (!ok) {
            status = worseStatus(status, 'fail');
        }
    }

    if (
        spec.from !== undefined &&
        spec.to !== undefined &&
        (isFiniteBound(spec.gapMax) || isFiniteBound(spec.warnGapMax))
    ) {
        const gap = timeUntil(xNum, y, spec.from, spec.to);
        metrics.gap = gap;
        if (gap === null) {
            status = worseStatus(status, 'fail');
            parts.push(`gap ${String(spec.from)}→${String(spec.to)}: n/a`);
        } else {
            parts.push(`gap=${gap}`);
            if (isFiniteBound(spec.gapMax) && gap > (spec.gapMax as number)) {
                status = worseStatus(status, 'fail');
            } else if (isFiniteBound(spec.warnGapMax) && gap > (spec.warnGapMax as number)) {
                status = worseStatus(status, 'warn');
            }
        }
    }

    return {
        status,
        passed: status === 'pass',
        detail: parts.length ? parts.join('; ') : (spec.label || 'timing'),
        metrics
    };
}

const WHEN_AGGS = new Set(['min', 'max', 'mean']);

/** Validate a {@link WindowMeasureSpec}. */
export function isValidWindowMeasureSpec(v: unknown): v is WindowMeasureSpec {
    if (!isPlainObject(v)) {
        return false;
    }
    if (!isPlainObject(v.window) || !isPlainObject(v.measure)) {
        return false;
    }
    const w = v.window;
    const m = v.measure;
    if (typeof w.source !== 'string' || !w.source.length) {
        return false;
    }
    if (typeof w.column !== 'string' || !w.column.length) {
        return false;
    }
    if (!isScalarValue(w.equals)) {
        return false;
    }
    if (w.x !== undefined && (typeof w.x !== 'string' || !w.x.length)) {
        return false;
    }
    if (typeof m.source !== 'string' || !m.source.length) {
        return false;
    }
    if (typeof m.column !== 'string' || !m.column.length) {
        return false;
    }
    if (m.x !== undefined && (typeof m.x !== 'string' || !m.x.length)) {
        return false;
    }
    if (typeof m.agg !== 'string' || !WHEN_AGGS.has(m.agg)) {
        return false;
    }
    const hasMin = m.min !== undefined;
    const hasMax = m.max !== undefined;
    if (!hasMin && !hasMax) {
        return false;
    }
    if (hasMin && !isFiniteBound(m.min)) {
        return false;
    }
    if (hasMax && !isFiniteBound(m.max)) {
        return false;
    }
    if (hasMin && hasMax && (m.min as number) > (m.max as number)) {
        return false;
    }
    if (m.warnMin !== undefined && !isFiniteBound(m.warnMin)) {
        return false;
    }
    if (m.warnMax !== undefined && !isFiniteBound(m.warnMax)) {
        return false;
    }
    if (
        m.warnMin !== undefined &&
        m.warnMax !== undefined &&
        (m.warnMin as number) > (m.warnMax as number)
    ) {
        return false;
    }
    if (m.warnMin !== undefined && hasMin && (m.warnMin as number) < (m.min as number)) {
        return false;
    }
    if (m.warnMax !== undefined && hasMax && (m.warnMax as number) > (m.max as number)) {
        return false;
    }
    return true;
}

/**
 * Core window+measure evaluation against already-resolved series.
 * Empty windows or empty masked samples → fail.
 */
export function evalWhenGate(
    spec: WindowMeasureSpec,
    windowX: Array<number | null | undefined | string> | undefined,
    windowY: Array<number | null | undefined | string>,
    measureX: Array<number | null | undefined | string> | undefined,
    measureY: Array<number | null | undefined | string>
): WhenGateResult {
    const wY = windowY as Array<string | number | null | undefined>;
    const wX = toNumericSeries(windowX, wY.length);
    const wins = regions(wX, wY, v => v === spec.window.equals);
    if (!wins.length) {
        return {
            status: 'fail',
            passed: false,
            detail: `no windows where ${spec.window.column}=${String(spec.window.equals)}`,
            value: NaN,
            regionCount: 0,
            sampleCount: 0
        };
    }
    const mY = measureY;
    const mX = toNumericSeries(measureX, mY.length);
    const masked: number[] = [];
    for (let i = 0; i < mY.length; i++) {
        const xv = mX[i];
        if (xv === null || xv === undefined || !Number.isFinite(xv)) {
            continue;
        }
        let inWin = false;
        for (const r of wins) {
            const lo = r.x;
            const hi = r.xEnd ?? r.x;
            if (xv >= lo && xv <= hi) {
                inWin = true;
                break;
            }
        }
        if (!inWin) {
            continue;
        }
        const raw = mY[i];
        if (raw === null || raw === undefined || raw === '') {
            continue;
        }
        const n = typeof raw === 'number' ? raw : Number(raw);
        if (Number.isFinite(n)) {
            masked.push(n);
        }
    }
    if (!masked.length) {
        return {
            status: 'fail',
            passed: false,
            detail: `no measure samples in ${wins.length} window(s)`,
            value: NaN,
            regionCount: wins.length,
            sampleCount: 0
        };
    }
    let value: number;
    if (spec.measure.agg === 'min') {
        value = seriesMinOf(masked);
    } else if (spec.measure.agg === 'mean') {
        value = seriesMeanOf(masked);
    } else {
        value = seriesMaxOf(masked);
    }
    // Gate on the aggregate (not masked extrema) for min/max/mean semantics.
    const hasMin = isFiniteBound(spec.measure.min);
    const hasMax = isFiniteBound(spec.measure.max);
    const hasWarnMin = isFiniteBound(spec.measure.warnMin);
    const hasWarnMax = isFiniteBound(spec.measure.warnMax);
    let status: GateStatus = 'pass';
    if ((hasMin && !(value >= (spec.measure.min as number))) ||
        (hasMax && !(value <= (spec.measure.max as number)))) {
        status = 'fail';
    } else if (
        (hasWarnMin && !(value >= (spec.measure.warnMin as number))) ||
        (hasWarnMax && !(value <= (spec.measure.warnMax as number)))
    ) {
        status = 'warn';
    }
    return {
        status,
        passed: status === 'pass',
        detail: `${spec.measure.agg}=${value} (${masked.length} samples, ${wins.length} window(s))`,
        value,
        regionCount: wins.length,
        sampleCount: masked.length
    };
}

/** Validate a {@link SigmaBounds} shape. */
export function isValidSigmaBounds(v: unknown): v is SigmaBounds {
    if (!isPlainObject(v)) {
        return false;
    }
    if (v.column !== undefined && typeof v.column !== 'string') {
        return false;
    }
    if (v.k !== undefined && !isFiniteBound(v.k)) {
        return false;
    }
    if (v.scale !== undefined && typeof v.scale !== 'string') {
        return false;
    }
    if (v.mode !== undefined && v.mode !== 'control' && v.mode !== 'series') {
        return false;
    }
    if (v.window !== undefined && (!isFiniteBound(v.window) || v.window < 2)) {
        return false;
    }
    return true;
}

/** Validate a {@link ReferenceLine} shape (needs a `value` or a `column` to reduce). */
export function isValidReferenceLine(v: unknown): v is ReferenceLine {
    if (!isPlainObject(v)) {
        return false;
    }
    if (v.column !== undefined && typeof v.column !== 'string') {
        return false;
    }
    if (v.stat !== undefined && !['min', 'max', 'mean', 'median'].includes(v.stat as string)) {
        return false;
    }
    if (v.value !== undefined && !isFiniteBound(v.value)) {
        return false;
    }
    if (v.scale !== undefined && typeof v.scale !== 'string') {
        return false;
    }
    if (v.label !== undefined && typeof v.label !== 'string') {
        return false;
    }
    if (v.color !== undefined && typeof v.color !== 'string') {
        return false;
    }
    return isFiniteBound(v.value) || typeof v.column === 'string';
}

/** Validate a plot `annotations` field: a sandboxed expression string or a literal array. */
function isValidAnnotations(v: unknown): boolean {
    return typeof v === 'string' || Array.isArray(v);
}

function isValidPlotEnumMapLocal(v: unknown): boolean {
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
        return false;
    }
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length === 0) {
        return false;
    }
    for (const [col, map] of entries) {
        if (typeof col !== 'string' || !col.length || !map || typeof map !== 'object' || Array.isArray(map)) {
            return false;
        }
        const m = map as Record<string, unknown>;
        if (!m.values || typeof m.values !== 'object' || Array.isArray(m.values)) {
            return false;
        }
        const vals = Object.entries(m.values as Record<string, unknown>);
        if (vals.length === 0) {
            return false;
        }
        for (const [, label] of vals) {
            if (typeof label !== 'string') {
                return false;
            }
        }
        if (m.default !== undefined && typeof m.default !== 'string') {
            return false;
        }
    }
    return true;
}

function validatePlotOverlays(w: Record<string, unknown>): boolean {
    if (w.sigmaBounds !== undefined) {
        const list = Array.isArray(w.sigmaBounds) ? w.sigmaBounds : [w.sigmaBounds];
        if (!list.length || !list.every(isValidSigmaBounds)) {
            return false;
        }
    }
    if (w.referenceLines !== undefined) {
        const list = Array.isArray(w.referenceLines) ? w.referenceLines : [w.referenceLines];
        if (!list.length || !list.every(isValidReferenceLine)) {
            return false;
        }
    }
    if (w.annotations !== undefined && !isValidAnnotations(w.annotations)) {
        return false;
    }
    if (w.enumMap !== undefined && !isValidPlotEnumMapLocal(w.enumMap)) {
        return false;
    }
    return true;
}

function isValidCheckFields(w: Record<string, unknown>, requireGate: boolean): boolean {
    if (typeof w.label !== 'string') {
        return false;
    }
    const hasValue = typeof w.value === 'string' && w.value.length > 0;
    const hasLimits = w.limits !== undefined && isValidLimitSpec(w.limits, true);
    if (w.limits !== undefined && !hasLimits) {
        return false;
    }
    const hasTiming = w.timing !== undefined && isValidTimingSpec(w.timing);
    if (w.timing !== undefined && !hasTiming) {
        return false;
    }
    const hasWhen = w.when !== undefined && isValidWindowMeasureSpec(w.when);
    if (w.when !== undefined && !hasWhen) {
        return false;
    }
    if (w.severity !== undefined && w.severity !== 'error' && w.severity !== 'warn') {
        return false;
    }
    if (w.link !== undefined && typeof w.link !== 'string') {
        return false;
    }
    if (w.detail !== undefined && typeof w.detail !== 'string') {
        return false;
    }
    if (w.detailPass !== undefined && typeof w.detailPass !== 'string') {
        return false;
    }
    if (w.detailFail !== undefined && typeof w.detailFail !== 'string') {
        return false;
    }
    if (w.detailWarn !== undefined && typeof w.detailWarn !== 'string') {
        return false;
    }
    if (w.format !== undefined && typeof w.format !== 'string') {
        return false;
    }
    if (requireGate) {
        return hasValue || hasLimits || hasTiming || hasWhen;
    }
    return true;
}

function isValidOptionalWidgetId(id: unknown): boolean {
    return id === undefined || (typeof id === 'string' && id.length > 0 && WIDGET_ID_RE.test(id));
}

function isValidOptionalWidgetSpan(v: unknown): boolean {
    // Out-of-range and fractional spans load; render and save clamp them to 1–4.
    return v === undefined || (typeof v === 'number' && Number.isFinite(v));
}

function isValidRollupShape(w: Record<string, unknown>): boolean {
    if (w.source !== undefined) {
        return false;
    }
    if (w.title !== undefined && typeof w.title !== 'string') {
        return false;
    }
    if (w.widgets === undefined) {
        return true;
    }
    if (!Array.isArray(w.widgets) || w.widgets.length < 1) {
        return false;
    }
    const seen = new Set<string>();
    for (const id of w.widgets) {
        if (typeof id !== 'string' || !WIDGET_ID_RE.test(id) || seen.has(id)) {
            return false;
        }
        seen.add(id);
    }
    return true;
}

/** Validate a single widget object. */
export function isValidWidget(w: unknown): w is DashboardWidget {
    if (!isPlainObject(w) || typeof w.type !== 'string' || !WIDGET_TYPES.has(w.type)) {
        return false;
    }
    if (w.source !== undefined && typeof w.source !== 'string') {
        return false;
    }
    if (!isValidOptionalWidgetId(w.id)) {
        return false;
    }
    if (!isValidOptionalWidgetSpan(w.span) || !isValidOptionalWidgetSpan(w.minSpan)) {
        return false;
    }
    switch (w.type) {
        case 'markdown':
            return typeof w.text === 'string';
        case 'stat':
            return typeof w.label === 'string' && typeof w.value === 'string';
        case 'events':
            if (w.x !== undefined && (typeof w.x !== 'string' || !w.x.length)) {
                return false;
            }
            if (w.columns !== undefined) {
                if (!Array.isArray(w.columns) || w.columns.length === 0) {
                    return false;
                }
                if (!w.columns.every((c: unknown) => typeof c === 'string' && (c as string).length > 0)) {
                    return false;
                }
            }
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
            return validatePlotOverlays(w);
        }
        case 'grid':
            return true;
        case 'check':
            return isValidCheckFields(w, true);
        case 'verdict':
            return w.title === undefined || typeof w.title === 'string';
        case 'rollup':
            return isValidRollupShape(w);
        case 'kpis': {
            if (w.title !== undefined && typeof w.title !== 'string') {
                return false;
            }
            if (!Array.isArray(w.items) || w.items.length < 1 || w.items.length > 8) {
                return false;
            }
            return w.items.every((item: unknown) => {
                if (!isPlainObject(item) || (item.type !== 'stat' && item.type !== 'check')) {
                    return false;
                }
                return isValidWidget(item);
            });
        }
        case 'gate': {
            if (w.title !== undefined && typeof w.title !== 'string') {
                return false;
            }
            if (w.note !== undefined && typeof w.note !== 'string') {
                return false;
            }
            if (w.label !== undefined && typeof w.label !== 'string') {
                return false;
            }
            if (w.x !== undefined && (typeof w.x !== 'string' || !w.x.length)) {
                return false;
            }
            if (w.y !== undefined && !Array.isArray(w.y)) {
                return false;
            }
            if (w.limits !== undefined && !isValidLimitSpec(w.limits, false)) {
                return false;
            }
            if (w.timing !== undefined && !isValidTimingSpec(w.timing)) {
                return false;
            }
            if (w.when !== undefined && !isValidWindowMeasureSpec(w.when)) {
                return false;
            }
            if (w.value !== undefined && (typeof w.value !== 'string' || !w.value.length)) {
                return false;
            }
            if (w.severity !== undefined && w.severity !== 'error' && w.severity !== 'warn') {
                return false;
            }
            for (const key of ['detail', 'detailPass', 'detailFail', 'detailWarn', 'format'] as const) {
                if (w[key] !== undefined && typeof w[key] !== 'string') {
                    return false;
                }
            }
            if (!validatePlotOverlays(w)) {
                return false;
            }
            if (w.checks !== undefined) {
                if (!Array.isArray(w.checks) || w.checks.length > 8) {
                    return false;
                }
                const extraOk = w.checks.every((c: unknown) => {
                    if (!isPlainObject(c)) {
                        return false;
                    }
                    const asCheck = c.type === 'check' ? c : { ...c, type: 'check' };
                    return isValidWidget(asCheck);
                });
                if (!extraOk) {
                    return false;
                }
            }
            const hasPrimary =
                (typeof w.value === 'string' && w.value.length > 0) ||
                w.limits !== undefined ||
                w.timing !== undefined ||
                w.when !== undefined;
            const hasExtras = Array.isArray(w.checks) && w.checks.length > 0;
            return hasPrimary || hasExtras;
        }
        case 'compare': {
            if (w.title !== undefined && typeof w.title !== 'string') {
                return false;
            }
            if (!Array.isArray(w.columns) || w.columns.length === 0) {
                return false;
            }
            for (const c of w.columns) {
                if (!isPlainObject(c) || typeof c.label !== 'string' || !c.label.length) {
                    return false;
                }
                if (typeof c.expr !== 'string' || !c.expr.length) {
                    return false;
                }
                if (c.format !== undefined && typeof c.format !== 'string') {
                    return false;
                }
            }
            if (w.limits !== undefined) {
                const list = Array.isArray(w.limits) ? w.limits : [w.limits];
                if (!list.length || !list.every(l => isValidLimitSpec(l, false))) {
                    return false;
                }
            }
            return true;
        }
        default:
            return false;
    }
}

/** Validate a {@link DashboardReportMeta}. */
export function isValidReportMeta(v: unknown): v is DashboardReportMeta {
    if (!isPlainObject(v)) {
        return false;
    }
    if (v.runId !== undefined && typeof v.runId !== 'string') {
        return false;
    }
    if (v.subtitle !== undefined && typeof v.subtitle !== 'string') {
        return false;
    }
    if (v.logo !== undefined && typeof v.logo !== 'string') {
        return false;
    }
    if (v.fields !== undefined) {
        if (!isPlainObject(v.fields)) {
            return false;
        }
        for (const val of Object.values(v.fields)) {
            if (typeof val !== 'string') {
                return false;
            }
        }
    }
    return true;
}

/** Validate a single {@link DashboardParamDef}. */
export function isValidParamDef(v: unknown): v is DashboardParamDef {
    if (!isPlainObject(v)) {
        return false;
    }
    if (typeof v.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.name)) {
        return false;
    }
    if (typeof v.type !== 'string' || !VALID_PARAM_TYPES.has(v.type)) {
        return false;
    }
    if (v.label !== undefined && typeof v.label !== 'string') {
        return false;
    }
    if (v.default !== undefined && typeof v.default !== 'number' && typeof v.default !== 'string') {
        return false;
    }
    for (const key of ['min', 'max', 'step'] as const) {
        if (v[key] !== undefined && !isFiniteBound(v[key])) {
            return false;
        }
    }
    if (v.source !== undefined && (typeof v.source !== 'string' || !v.source.length)) {
        return false;
    }
    if (v.type === 'select') {
        if (!Array.isArray(v.options) || v.options.length === 0) {
            return false;
        }
        for (const opt of v.options) {
            if (typeof opt === 'string' || typeof opt === 'number') {
                continue;
            }
            if (isPlainObject(opt) && (typeof opt.value === 'string' || typeof opt.value === 'number')) {
                continue;
            }
            return false;
        }
    }
    return true;
}

/** Validate an array of {@link DashboardParamDef}s (names must be unique). */
export function isValidParamDefs(v: unknown): v is DashboardParamDef[] {
    if (!Array.isArray(v)) {
        return false;
    }
    const seen = new Set<string>();
    for (const p of v) {
        if (!isValidParamDef(p)) {
            return false;
        }
        if (seen.has(p.name)) {
            return false;
        }
        seen.add(p.name);
    }
    return true;
}

/**
 * Validate a dashboard definition, returning a human-readable reason when invalid
 * (or null when valid). {@link isValidDashboard} is the boolean wrapper.
 */
export function dashboardValidationError(obj: unknown): string | null {
    if (!isPlainObject(obj)) {
        return 'definition must be an object';
    }
    if (obj.title !== undefined && typeof obj.title !== 'string') {
        return '"title" must be a string';
    }
    if (obj.html !== undefined && typeof obj.html !== 'string') {
        return '"html" must be a string';
    }
    if (obj.hook !== undefined && typeof obj.hook !== 'string') {
        return '"hook" must be a string';
    }
    if (obj.match !== undefined && typeof obj.match !== 'string') {
        return '"match" must be a string';
    }
    if (obj.glob !== undefined && typeof obj.glob !== 'string') {
        return '"glob" must be a string';
    }
    if (obj.files !== undefined && !isValidFilesArray(obj.files)) {
        return '"files" must be a non-empty array of non-empty strings';
    }
    if (obj.fileExplorer !== undefined && typeof obj.fileExplorer !== 'boolean') {
        return '"fileExplorer" must be a boolean';
    }
    if (obj.toc !== undefined && typeof obj.toc !== 'boolean') {
        return '"toc" must be a boolean';
    }
    if (obj.mode !== undefined && !VALID_MODES.has(obj.mode as string)) {
        return `"mode" must be one of: ${[...VALID_MODES].join(', ')}`;
    }
    if (obj.layout !== undefined && !VALID_LAYOUTS.has(obj.layout as string)) {
        return `"layout" must be one of: ${[...VALID_LAYOUTS].join(', ')}`;
    }
    if (obj.x !== undefined && typeof obj.x !== 'string') {
        return '"x" must be a string';
    }
    if (obj.columns !== undefined && (typeof obj.columns !== 'number' || !Number.isFinite(obj.columns))) {
        return '"columns" must be a finite number';
    }
    if (obj.report !== undefined && !isValidReportMeta(obj.report)) {
        return '"report" must be an object of runId/subtitle/logo strings and a string map "fields"';
    }
    if (obj.baseline !== undefined && (typeof obj.baseline !== 'string' || !obj.baseline.length)) {
        return '"baseline" must be a non-empty string';
    }
    if (obj.params !== undefined && !isValidParamDefs(obj.params)) {
        return '"params" must be an array of unique, valid parameter definitions';
    }
    if (obj.include !== undefined) {
        const includeErr = includeArrayValidationError(obj.include);
        if (includeErr) {
            return includeErr;
        }
    }
    if (obj.widgets !== undefined) {
        if (!Array.isArray(obj.widgets)) {
            return '"widgets" must be an array';
        }
        for (let i = 0; i < obj.widgets.length; i++) {
            if (!isValidWidget(obj.widgets[i])) {
                const t = isPlainObject(obj.widgets[i]) ? (obj.widgets[i] as { type?: unknown }).type : undefined;
                return `widget #${i + 1}${typeof t === 'string' ? ` (type "${t}")` : ''} is invalid`;
            }
        }
    }
    // include is JSON-widget composition only — not with html/hook layers.
    if (obj.include !== undefined && (obj.html !== undefined || obj.hook !== undefined)) {
        return '"include" cannot be combined with "html" or "hook"';
    }
    // A dashboard must declare at least one of: widgets, html, hook, include.
    if (
        obj.widgets === undefined &&
        obj.html === undefined &&
        obj.hook === undefined &&
        obj.include === undefined
    ) {
        return 'must declare at least one of "widgets", "html", "hook", or "include"';
    }
    return null;
}

/** Validate an `include` string array. */
function includeArrayValidationError(include: unknown): string | null {
    if (!Array.isArray(include) || include.length === 0) {
        return '"include" must be a non-empty array of non-empty strings';
    }
    for (let i = 0; i < include.length; i++) {
        if (typeof include[i] !== 'string' || !(include[i] as string).length) {
            return `"include[${i}]" must be a non-empty string`;
        }
    }
    return null;
}

/**
 * Validate a dashboard fragment file object (`widgets` and/or nested `include`).
 * Returns an error string, or null when valid.
 */
export function dashboardFragmentValidationError(obj: unknown): string | null {
    if (!isPlainObject(obj)) {
        return 'fragment must be an object';
    }
    if (obj.include !== undefined) {
        const includeErr = includeArrayValidationError(obj.include);
        if (includeErr) {
            return includeErr;
        }
    }
    if (obj.widgets !== undefined) {
        if (!Array.isArray(obj.widgets)) {
            return '"widgets" must be an array';
        }
        for (let i = 0; i < obj.widgets.length; i++) {
            if (!isValidWidget(obj.widgets[i])) {
                const t = isPlainObject(obj.widgets[i]) ? (obj.widgets[i] as { type?: unknown }).type : undefined;
                return `widget #${i + 1}${typeof t === 'string' ? ` (type "${t}")` : ''} is invalid`;
            }
        }
    }
    if (obj.widgets === undefined && obj.include === undefined) {
        return 'fragment must declare at least one of "widgets" or "include"';
    }
    // Reject dashboard chrome keys that belong on a full def, not a fragment.
    for (const key of Object.keys(obj)) {
        if (key !== 'widgets' && key !== 'include') {
            return `fragment must not declare "${key}" (only "widgets" and "include" are allowed)`;
        }
    }
    return null;
}

/** Whether `obj` is a valid dashboard fragment. */
export function isValidDashboardFragment(obj: unknown): boolean {
    return dashboardFragmentValidationError(obj) === null;
}

/** Validate a dashboard definition (name is supplied separately by {@link parseDashboards}). */
export function isValidDashboard(obj: unknown): boolean {
    return dashboardValidationError(obj) === null;
}

/** A dashboard definition that failed validation, with the reason and (optional) config path. */
export interface DashboardParseError {
    name: string;
    reason: string;
    /** Config file path where the definition lives, when known. */
    path?: string;
}

/** A rendered check, for {@link rollupIncludesCheck}. */
export interface RollupCheckRef {
    /** Top-level check id, or the owning gate / kpis id. */
    ownerId?: string;
    includeOrigin?: string;
    includeAncestors?: string[];
}

function readIncludeScope(w: DashboardWidget): IncludeScopeStamp | undefined {
    const raw = (w as RollupWidget).includeScope;
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    if (typeof raw.origin !== 'string' || !raw.origin.length) {
        return undefined;
    }
    const ancestors = Array.isArray(raw.ancestors)
        ? raw.ancestors.filter((a): a is string => typeof a === 'string' && a.length > 0)
        : [];
    return { origin: raw.origin, ancestors };
}

/**
 * True when a check counts toward this rollup.
 * An id list matches `ownerId`. A bare rollup matches its include origin,
 * including checks brought in by nested includes (their ancestor list).
 */
export function rollupIncludesCheck(rollup: RollupWidget, entry: RollupCheckRef): boolean {
    const ids = rollup.widgets;
    if (Array.isArray(ids) && ids.length > 0) {
        return typeof entry.ownerId === 'string' && entry.ownerId.length > 0 && ids.includes(entry.ownerId);
    }
    const origin = readIncludeScope(rollup)?.origin;
    if (!origin) {
        return false;
    }
    if (entry.includeOrigin === origin) {
        return true;
    }
    return Array.isArray(entry.includeAncestors) && entry.includeAncestors.includes(origin);
}

function rollupTargetContributesCheck(w: DashboardWidget): boolean {
    if (w.type === 'check') {
        return true;
    }
    if (w.type === 'gate') {
        if (w.limits || w.timing || w.when || (typeof w.value === 'string' && w.value.length > 0)) {
            return true;
        }
        return Array.isArray(w.checks) && w.checks.some(c => c && c.type === 'check');
    }
    if (w.type === 'kpis') {
        return Array.isArray(w.items) && w.items.some(item => item && item.type === 'check');
    }
    return false;
}

/**
 * Validate rollup cards against a widget list.
 * `trustIncludeScope` is set only after include expansion stamps scopes.
 * A bare rollup (no `widgets`) is valid only then, and only when that stamp is present.
 */
export function rollupScopeError(
    widgets: DashboardWidget[] | undefined,
    opts?: { trustIncludeScope?: boolean }
): string | null {
    if (!widgets || !widgets.length) {
        return null;
    }
    const trust = opts?.trustIncludeScope === true;
    const byId = new Map<string, DashboardWidget[]>();
    for (const w of widgets) {
        if (!w || typeof w.id !== 'string' || !w.id.length) {
            continue;
        }
        const list = byId.get(w.id) || [];
        list.push(w);
        byId.set(w.id, list);
    }
    for (let i = 0; i < widgets.length; i++) {
        const w = widgets[i];
        if (!w || w.type !== 'rollup') {
            continue;
        }
        const where = `rollup #${i + 1}${w.title ? ` ("${w.title}")` : ''}`;
        const ids = w.widgets;
        if (ids === undefined) {
            if (!trust || !readIncludeScope(w)) {
                return `${where} requires a widgets list (a bare rollup must live inside an include)`;
            }
            continue;
        }
        for (const id of ids) {
            const hits = byId.get(id) || [];
            if (hits.length === 0) {
                return `${where} references unknown id "${id}"`;
            }
            if (hits.length > 1) {
                return `${where} id "${id}" matches more than one widget`;
            }
            if (!rollupTargetContributesCheck(hits[0])) {
                return `${where} id "${id}" must be a check, gate, or kpis band with a check`;
            }
        }
    }
    return null;
}

/**
 * Parse the `__dashboards__` config value (a map of name -> definition), returning both the
 * valid definitions (with `name` filled in) and structured errors for the invalid ones.
 * When a def has `include`, widgets are expanded (includes first, then local widgets).
 */
export function parseDashboardsWithErrors(
    raw: unknown,
    configPath?: string,
    options?: ParseDashboardsOptions
): { dashboards: DashboardDef[]; errors: DashboardParseError[] } {
    if (!isPlainObject(raw)) {
        return { dashboards: [], errors: [] };
    }
    const searchRoots = options?.searchRoots ?? [];
    const dashboards: DashboardDef[] = [];
    const errors: DashboardParseError[] = [];
    const catalog = new Map<string, DashboardDef>();

    // Pass 1: structural validate and build catalog (unexpanded).
    for (const [name, def] of Object.entries(raw)) {
        const reason = dashboardValidationError(def);
        if (reason === null) {
            const entry = { ...(def as object), name } as DashboardDef;
            catalog.set(name, entry);
        } else {
            errors.push(configPath ? { name, reason, path: configPath } : { name, reason });
        }
    }

    // Pass 2: expand includes into effective widgets, then check rollup scope.
    for (const [name, entry] of catalog) {
        if (!entry.include?.length) {
            const scopeErr = rollupScopeError(entry.widgets);
            if (scopeErr) {
                errors.push(configPath ? { name, reason: scopeErr, path: configPath } : { name, reason: scopeErr });
                continue;
            }
            dashboards.push(entry);
            continue;
        }
        const localWidgets = entry.widgets
            ? (JSON.parse(JSON.stringify(entry.widgets)) as DashboardWidget[])
            : [];
        const expanded = expandDashboardIncludes(entry, catalog, searchRoots);
        if (expanded.error) {
            errors.push(
                configPath
                    ? { name, reason: expanded.error, path: configPath }
                    : { name, reason: expanded.error }
            );
            continue;
        }
        const scopeErr = rollupScopeError(expanded.widgets, { trustIncludeScope: true });
        if (scopeErr) {
            errors.push(configPath ? { name, reason: scopeErr, path: configPath } : { name, reason: scopeErr });
            continue;
        }
        dashboards.push({
            ...entry,
            localWidgets,
            widgets: expanded.widgets,
            include: entry.include
        });
    }
    return { dashboards, errors };
}

/**
 * Parse the `__dashboards__` config value (a map of name -> definition) into an array
 * with `name` filled in. Invalid definitions are skipped (with the name recorded via console).
 */
export function parseDashboards(
    raw: unknown,
    options?: ParseDashboardsOptions
): DashboardDef[] {
    const { dashboards, errors } = parseDashboardsWithErrors(raw, undefined, options);
    for (const e of errors) {
        console.warn(`Skipping invalid dashboard definition "${e.name}": ${e.reason}`);
    }
    return dashboards;
}

/**
 * Depth-first expand of `include` refs (registered dashboard names, then fragment files)
 * followed by the def's own local `widgets`.
 */
export function expandDashboardIncludes(
    def: Pick<DashboardDef, 'name' | 'include' | 'widgets' | 'html' | 'hook'>,
    catalog: ReadonlyMap<string, DashboardDef>,
    searchRoots: readonly string[],
    stack: string[] = []
): { widgets: DashboardWidget[]; error?: string } {
    const label = def.name || '<anonymous>';
    if (stack.includes(label)) {
        return {
            widgets: [],
            error: `include cycle detected: ${[...stack, label].join(' → ')}`
        };
    }

    const nextStack = [...stack, label];
    const out: DashboardWidget[] = [];

    if (def.include?.length) {
        for (const ref of def.include) {
            const resolved = resolveIncludeRef(ref, catalog, searchRoots, nextStack);
            if (resolved.error) {
                return { widgets: [], error: resolved.error };
            }
            out.push(...resolved.widgets);
        }
    }

    if (def.widgets?.length) {
        out.push(...cloneWidgets(def.widgets));
    }

    return { widgets: out };
}

function cloneWidgets(widgets: DashboardWidget[]): DashboardWidget[] {
    const cloned = JSON.parse(JSON.stringify(widgets)) as DashboardWidget[];
    for (const w of cloned) {
        if (w && typeof w === 'object' && 'includeScope' in w) {
            delete (w as RollupWidget).includeScope;
        }
    }
    return cloned;
}

/** Record `ref` as the include that contributed these widgets (nested origins keep their author). */
function stampIncludeRef(widgets: DashboardWidget[], ref: string): void {
    if (!ref) {
        return;
    }
    for (const w of widgets) {
        const existing = readIncludeScope(w);
        if (!existing) {
            (w as RollupWidget).includeScope = { origin: ref, ancestors: [] };
            continue;
        }
        if (existing.origin === ref || existing.ancestors.includes(ref)) {
            continue;
        }
        existing.ancestors.unshift(ref);
        (w as RollupWidget).includeScope = existing;
    }
}

/**
 * Resolve one include entry: `__dashboards__` map key first, else fragment JSON path.
 */
function resolveIncludeRef(
    ref: string,
    catalog: ReadonlyMap<string, DashboardDef>,
    searchRoots: readonly string[],
    stack: string[]
): { widgets: DashboardWidget[]; error?: string } {
    const named = catalog.get(ref);
    if (named) {
        const hasCompose =
            (named.include?.length ?? 0) > 0 ||
            (named.localWidgets?.length ?? 0) > 0 ||
            // Unexpanded (or no-include) entries keep authoring widgets on `widgets`.
            (named.localWidgets === undefined && (named.widgets?.length ?? 0) > 0);
        if (!hasCompose) {
            return {
                widgets: [],
                error: `include "${ref}" has no widgets to compose` +
                    (named.html !== undefined || named.hook !== undefined
                        ? ' (html/hook-only dashboard)'
                        : '')
            };
        }
        // Prefer authoring-local widgets when the entry was already expanded.
        const local =
            named.localWidgets !== undefined ? named.localWidgets : named.widgets;
        const expanded = expandDashboardIncludes(
            {
                name: named.name,
                include: named.include,
                widgets: local
            },
            catalog,
            searchRoots,
            stack
        );
        if (!expanded.error) {
            stampIncludeRef(expanded.widgets, ref);
        }
        return expanded;
    }

    const abs = resolveDashboardAssetPath(ref, searchRoots);
    if (!abs) {
        return {
            widgets: [],
            error: `include "${ref}" not found (no dashboard named "${ref}" and no fragment file under search roots)`
        };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(abs, 'utf-8'));
    } catch (err) {
        return {
            widgets: [],
            error: `include "${ref}" failed to read/parse ${abs}: ${
                err instanceof Error ? err.message : String(err)
            }`
        };
    }
    const fragErr = dashboardFragmentValidationError(parsed);
    if (fragErr) {
        return { widgets: [], error: `include "${ref}" fragment invalid: ${fragErr}` };
    }
    const frag = parsed as DashboardFragment;
    // Use the file path as the stack label so cycles through files are detectable.
    const expanded = expandDashboardIncludes(
        {
            name: `file:${abs}`,
            include: frag.include,
            widgets: frag.widgets
        },
        catalog,
        searchRoots,
        stack
    );
    if (!expanded.error) {
        stampIncludeRef(expanded.widgets, ref);
    }
    return expanded;
}

/** Attribute stamped on resolved `<vsp-include>` tags for webview island lookup. */
export const VSP_INCLUDE_ID_ATTR = 'data-vsp-include-id';

/**
 * Scan an HTML dashboard body for `<vsp-include src|dashboard="…">`, resolve each
 * pack to widgets (same rules as JSON {@link expandDashboardIncludes}), and stamp
 * the tags with {@link VSP_INCLUDE_ID_ATTR} so the webview can mount islands without
 * filesystem access.
 *
 * Direction is HTML → JSON packs only. Does not allow including `.html` / `.js` via `src`.
 */
export function extractAndResolveHtmlIncludes(
    htmlBody: string,
    catalog: ReadonlyMap<string, DashboardDef>,
    searchRoots: readonly string[]
): {
    body: string;
    htmlIncludes: Record<string, DashboardWidget[]>;
    errors: string[];
} {
    const htmlIncludes: Record<string, DashboardWidget[]> = {};
    const errors: string[] = [];
    let slot = 0;

    // Only match real include tags (must declare src= or dashboard=). Avoids
    // false hits on prose/comments that mention "<vsp-include>".
    const tagRe =
        /<vsp-include\b(?=[^>]*\b(?:src|dashboard)\s*=)([^>]*)(?:\s*\/>|>([\s\S]*?)<\/\s*vsp-include\s*>)/gi;

    const body = htmlBody.replace(tagRe, (_full, attrChunk: string) => {
        const attrs = parseHtmlTagAttributes(attrChunk || '');
        const src = attrs.src?.trim() || '';
        const dashboard = attrs.dashboard?.trim() || '';
        const slotId = `inc-${slot++}`;

        if ((src && dashboard) || (!src && !dashboard)) {
            errors.push(
                `<vsp-include> #${slot} must set exactly one of src="…" or dashboard="…"`
            );
            return includeErrorStub(slotId, 'set exactly one of src or dashboard');
        }

        if (src && /\.(html?|js)$/i.test(src)) {
            errors.push(
                `<vsp-include src="${src}"> cannot include HTML/JS files (JSON packs only)`
            );
            return includeErrorStub(slotId, 'HTML/JS includes are not supported');
        }

        const ref = dashboard || src;
        const resolved = expandDashboardIncludes(
            { name: `vsp-include:${slotId}`, include: [ref] },
            catalog,
            searchRoots
        );
        if (resolved.error) {
            errors.push(`<vsp-include> #${slot} (${ref}): ${resolved.error}`);
            return includeErrorStub(slotId, resolved.error);
        }

        const rollup = includeRollupRequest(attrChunk || '', attrs);
        if (rollup) {
            const bare = resolved.widgets.some(
                w => w.type === 'rollup' && (!w.widgets || w.widgets.length === 0)
            );
            if (bare) {
                const message = 'rollup attribute conflicts with a bare rollup in the pack';
                errors.push(`<vsp-include> #${slot} (${ref}): ${message}`);
                return includeErrorStub(slotId, message);
            }
            const card: RollupWidget = {
                type: 'rollup',
                title: rollup.title,
                span: 4,
                minSpan: 3,
                includeScope: { origin: ref, ancestors: [] }
            };
            htmlIncludes[slotId] = [card, ...resolved.widgets];
        } else {
            htmlIncludes[slotId] = resolved.widgets;
        }
        const layout = attrs.layout ? ` layout="${escapeHtmlAttr(attrs.layout)}"` : '';
        const columns = attrs.columns ? ` columns="${escapeHtmlAttr(attrs.columns)}"` : '';
        return `<vsp-include ${VSP_INCLUDE_ID_ATTR}="${slotId}"${layout}${columns}></vsp-include>`;
    });

    return { body, htmlIncludes, errors };
}

/** `rollup` or `rollup="Title"` on `<vsp-include>`. Absent when the attribute is not set. */
function includeRollupRequest(
    attrChunk: string,
    attrs: Record<string, string>
): { title: string } | undefined {
    const assigned = Object.prototype.hasOwnProperty.call(attrs, 'rollup');
    const booleanOn = booleanAttributeNames(attrChunk).includes('rollup');
    if (!assigned && !booleanOn) {
        return undefined;
    }
    const raw = assigned ? String(attrs.rollup ?? '').trim() : '';
    const title = raw && raw.toLowerCase() !== 'true' ? raw : 'Rollup';
    return { title };
}

function booleanAttributeNames(attrChunk: string): string[] {
    const stripped = attrChunk.replace(
        /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/g,
        ' '
    );
    const names: string[] = [];
    const re = /([A-Za-z_:][\w:.-]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(stripped)) !== null) {
        names.push(m[1].toLowerCase());
    }
    return names;
}

function includeErrorStub(slotId: string, message: string): string {
    return (
        `<vsp-include ${VSP_INCLUDE_ID_ATTR}="${slotId}" ` +
        `data-vsp-include-error="${escapeHtmlAttr(message)}"></vsp-include>`
    );
}

function escapeHtmlAttr(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** Parse `name="value"` / `name='value'` attributes from a raw HTML tag attribute chunk. */
export function parseHtmlTagAttributes(attrChunk: string): Record<string, string> {
    const out: Record<string, string> = {};
    const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(attrChunk)) !== null) {
        out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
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
    if (def.fileExplorer !== undefined) {
        out.fileExplorer = def.fileExplorer;
    }
    if (def.toc !== undefined) {
        out.toc = def.toc;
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
    if (def.report !== undefined) {
        out.report = JSON.parse(JSON.stringify(def.report));
    }
    if (def.baseline !== undefined) {
        out.baseline = def.baseline;
    }
    if (def.params !== undefined) {
        out.params = JSON.parse(JSON.stringify(def.params));
    }
    if (def.include !== undefined) {
        out.include = [...def.include];
        // Round-trip authoring widgets only — not the expanded merge.
        const local = def.localWidgets ?? [];
        if (local.length > 0) {
            out.widgets = JSON.parse(JSON.stringify(local));
        }
    } else if (def.widgets !== undefined) {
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
    if (obj.fileExplorer !== undefined && typeof obj.fileExplorer !== 'boolean') {
        return false;
    }
    if (obj.toc !== undefined && typeof obj.toc !== 'boolean') {
        return false;
    }
    if (obj.report !== undefined && !isValidReportMeta(obj.report)) {
        return false;
    }
    if (obj.baseline !== undefined && (typeof obj.baseline !== 'string' || !obj.baseline.length)) {
        return false;
    }
    if (obj.params !== undefined && !isValidParamDefs(obj.params)) {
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
    if (parsed.fileExplorer !== undefined) {
        config.fileExplorer = parsed.fileExplorer;
    }
    if (parsed.toc !== undefined) {
        config.toc = parsed.toc;
    }
    if (parsed.report !== undefined) {
        config.report = parsed.report;
    }
    if (parsed.baseline !== undefined) {
        config.baseline = parsed.baseline;
    }
    if (parsed.params !== undefined) {
        config.params = parsed.params;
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

/** MIME type for the full self-describing manifest embedded in exported dashboard HTML. */
export const EXPORT_MANIFEST_MARKER = 'application/vnd.vsplotter.dashboard+json';

/** MIME type for the interactive widget payload embedded in interactive exports. */
export const EXPORT_PAYLOAD_MARKER = 'application/vnd.vsplotter.export+json';

/** Prefer interactive export when the estimated payload is at or below this size. */
export const INTERACTIVE_EXPORT_SIZE_THRESHOLD_BYTES = 8 * 1024 * 1024;

/**
 * Strip `<script>` tags, high-risk elements, inline event-handler attributes, and
 * dangerous URL schemes from HTML so it is safer to inject in Restricted Mode
 * (expressions/hooks already refuse to run).
 *
 * This is a best-effort regex scrubber, not a full HTML parser: it is hardened to
 * close the known obfuscation vectors (`<img/onerror>`, `</script >`, nested
 * `<scr<script></script>ipt>`, entity-encoded `javascript:`, `<meta refresh>`,
 * `<iframe>`/`<object>`/`<embed>`), but a parser/allowlist sanitizer remains the
 * recommended long-term defense. The webview mirror in `media/dashboard.js`
 * (`sanitizeHtmlForUntrustedLocal`) must stay behavior-compatible with this.
 */
export function sanitizeHtmlForUntrusted(html: string): string {
    if (!html) {
        return html;
    }
    let out = String(html);
    let prev: string;
    // Remove <script> elements (tolerant of whitespace in the close tag) and any
    // stray/self-closing/opening script tags, iterating to a fixpoint so that
    // nested splits like `<scr<script></script>ipt>` cannot re-form a live tag.
    do {
        prev = out;
        out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
        out = out.replace(/<script\b[^>]*\/?>/gi, '');
        out = out.replace(/<\/script\s*>/gi, '');
    } while (out !== prev);
    // Remove other high-risk elements whole (iterate for nesting), then any
    // remaining open/close/void tags for those plus meta/base/link/form.
    do {
        prev = out;
        out = out.replace(
            /<(iframe|object|embed|noscript|template|frame|frameset)\b[\s\S]*?<\/\1\s*>/gi,
            ''
        );
        out = out.replace(
            /<\/?(iframe|object|embed|noscript|template|frame|frameset|meta|base|link|form)\b[^>]*>/gi,
            ''
        );
    } while (out !== prev);
    // Remove inline event-handler attributes. `on…=` is matched when preceded by
    // whitespace, `/`, or a quote so `<img/onerror=…>` and `foo"onerror=…` are caught.
    out = out.replace(/[\s/"']on[a-z0-9_-]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ' ');
    // Neutralize dangerous URL schemes (incl. entity-encoded/whitespace-obfuscated)
    // in attributes that can navigate or submit.
    out = out.replace(
        /\s(href|src|xlink:href|action|formaction|data|poster)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi,
        (match, attr: string, _q: string, dq?: string, sq?: string, uq?: string) => {
            const raw = dq !== undefined ? dq : sq !== undefined ? sq : uq || '';
            const decoded = raw
                .replace(/&#x([0-9a-f]+);?/gi, (_m, h: string) =>
                    String.fromCharCode(parseInt(h, 16))
                )
                .replace(/&#(\d+);?/g, (_m, d: string) => String.fromCharCode(parseInt(d, 10)));
            const scheme = decoded.replace(/[\s\u0000-\u001f]/g, '').toLowerCase();
            return /^(?:javascript|vbscript|data):/.test(scheme) ? ` ${attr}="#"` : match;
        }
    );
    return out;
}

/**
 * Payload embedded in exported dashboard HTML so an export can be re-opened live.
 * `version` guards future format changes; `def` is the full dashboard definition.
 */
export interface ExportedDashboardManifest {
    version: 2;
    def: DashboardDef;
    /** Absolute source files captured at export time. */
    files?: string[];
    /** Parameter values in effect at export time. */
    params?: Record<string, number | string>;
    /** How the HTML body was produced. */
    mode?: 'interactive' | 'static';
    /**
     * Sanitized HTML template body for re-open when `def.html` cannot be resolved
     * (ad-hoc / bundled templates). Present for HTML-authored dashboards.
     */
    htmlBody?: string;
    /**
     * JS hook module source for re-open when `def.hook` cannot be resolved.
     * Present for hook-authored dashboards. Still disabled in Restricted Mode.
     */
    hookBody?: string;
}

const EXPORT_MANIFEST_RE = new RegExp(
    '<script\\b[^>]*\\btype\\s*=\\s*["\']' +
        'application/vnd\\.vsplotter\\.dashboard\\+json' +
        '["\'][^>]*>\\s*([\\s\\S]*?)\\s*</script>',
    'i'
);

/** Escape JSON so it is safe inside a `<script>` tag. */
export function escapeJsonForScriptTag(json: string): string {
    return json.replace(/</g, '\\u003c');
}

/** Render the embeddable `<script>` manifest tag for an exported dashboard. */
export function buildExportedDashboardManifestScript(manifest: ExportedDashboardManifest): string {
    return (
        `<script type="${EXPORT_MANIFEST_MARKER}" id="vsp-dashboard-manifest">\n` +
        `${escapeJsonForScriptTag(JSON.stringify(manifest))}\n` +
        `</script>`
    );
}

/**
 * Parse the full dashboard manifest embedded in exported HTML (if present and valid).
 * Returns undefined when the marker is missing, the JSON is malformed, or `def` is invalid.
 */
export function parseExportedDashboardManifest(html: string): ExportedDashboardManifest | undefined {
    const match = EXPORT_MANIFEST_RE.exec(html);
    if (!match) {
        return undefined;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(match[1]);
    } catch (err) {
        console.warn('Invalid exported dashboard manifest JSON:', err);
        return undefined;
    }
    if (!isPlainObject(parsed) || parsed.version !== 2) {
        return undefined;
    }
    if (!isPlainObject(parsed.def) || !isValidDashboard(parsed.def)) {
        return undefined;
    }
    const rawDef = parsed.def as Record<string, unknown>;
    const def = { ...rawDef } as unknown as DashboardDef;
    if (typeof rawDef.name !== 'string') {
        // `name` is not part of the stored value; synthesize a placeholder so callers can override.
        def.name = def.title || 'Dashboard';
    }
    const manifest: ExportedDashboardManifest = { version: 2, def };
    if (isValidFilesArray(parsed.files)) {
        manifest.files = parsed.files;
    }
    if (isPlainObject(parsed.params)) {
        const params: Record<string, number | string> = {};
        for (const [k, v] of Object.entries(parsed.params)) {
            if (typeof v === 'number' || typeof v === 'string') {
                params[k] = v;
            }
        }
        manifest.params = params;
    }
    if (parsed.mode === 'interactive' || parsed.mode === 'static') {
        manifest.mode = parsed.mode;
    }
    if (typeof parsed.htmlBody === 'string' && parsed.htmlBody.length > 0) {
        manifest.htmlBody = parsed.htmlBody;
    }
    if (typeof parsed.hookBody === 'string' && parsed.hookBody.length > 0) {
        manifest.hookBody = parsed.hookBody;
    }
    return manifest;
}

export type InteractiveExportAssembleOptions = {
    title: string;
    bodyHtml: string;
    css: string;
    /** Already-stringified interactive widget payload (plots/grids). */
    payloadJson: string;
    manifest: ExportedDashboardManifest;
    uPlotJs: string;
    uPlotCss: string;
    runtimeJs: string;
    /** Shared decoration plugin module (plot-decor.js) so exported plots keep overlays. */
    decorJs?: string;
    /** Numeric axis tick formatter (plot-axis-format.js). */
    axisFormatJs?: string;
    /** Zoomable home ranges (plot-scale-range.js). */
    scaleRangeJs?: string;
    /** Contents of media/dashboard-print.css (appended last so print beats dark chrome). */
    printCss?: string;
    /** Optional stamp / sources line for the header meta. */
    metaLine?: string;
    verdictHtml?: string;
    reportMetaHtml?: string;
};

/** Filename under `media/` for the shared light print / PDF stylesheet. */
export const DASHBOARD_PRINT_CSS_FILENAME = 'dashboard-print.css';

/**
 * Build a self-contained interactive export HTML document (offline, single file).
 * Pass `printCss` from `media/dashboard-print.css` so Print → PDF stays legible
 * (dark screen chrome must not win over print).
 */
export function assembleInteractiveExportHtml(opts: InteractiveExportAssembleOptions): string {
    const title = opts.title || 'Dashboard';
    const manifest: ExportedDashboardManifest = {
        ...opts.manifest,
        version: 2,
        mode: opts.manifest.mode || 'interactive'
    };
    const payloadJson = escapeJsonForScriptTag(opts.payloadJson);
    const printCss = opts.printCss || '';
    const chromeCss =
        'html,body.export-doc{width:100%;box-sizing:border-box;}' +
        '.export-doc{margin:0;padding:20px 28px;font-family:system-ui,Segoe UI,sans-serif;' +
        'background:#1e1e1e;color:#ccc;box-sizing:border-box;}' +
        '.export-doc #dashboard-root{width:100%;max-width:none;padding:0;box-sizing:border-box;}' +
        '.export-doc .dash-grid-layout,.export-doc .dash-widget,' +
        '.export-doc .export-grid-root,.export-doc .export-grid{width:100%;box-sizing:border-box;}' +
        '.export-toolbar{display:flex;gap:8px;align-items:center;margin-bottom:12px;}' +
        '.export-toolbar button{padding:6px 12px;font-size:12px;cursor:pointer;' +
        'background:#0e639c;color:#fff;border:1px solid #1177bb;border-radius:3px;}' +
        '.export-header{margin-bottom:16px;}' +
        '.export-header h1{font-size:18px;margin:0 0 6px 0;}' +
        '.export-meta{font-size:12px;color:#999;}' +
        '.export-page{margin-bottom:24px;}' +
        '[data-vsp-plot]{min-height:240px;margin:8px 0;}' +
        '[data-vsp-grid]{margin:8px 0;overflow:auto;width:100%;}' +
        '.vsp-export-table{width:100%;border-collapse:collapse;font-size:12px;}' +
        '.vsp-export-table th,.vsp-export-table td{border:1px solid #444;padding:6px 16px;text-align:left;}' +
        '.vsp-export-table th{cursor:pointer;background:#2a2a2a;user-select:none;}' +
        '.vsp-export-table th:hover{background:#333;}' +
        '.vsp-export-filter{margin:0 0 8px 0;padding:4px 8px;width:min(320px,100%);' +
        'background:#2a2a2a;color:#ccc;border:1px solid #555;border-radius:3px;}' +
        '.widget-actions{display:none!important;}';
    return (
        '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n' +
        '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
        '<title>' +
        escapeHtmlText(title) +
        '</title>\n<style>\n' +
        opts.uPlotCss +
        '\n' +
        opts.css +
        '\n' +
        chromeCss +
        '\n' +
        printCss +
        '\n</style>\n</head>\n<body class="export-doc">\n' +
        '<div class="export-toolbar">' +
        '<button type="button" id="vsp-export-print">Print / Save as PDF</button>' +
        '</div>\n' +
        '<header class="export-header">\n' +
        '<h1>' +
        escapeHtmlText(title) +
        '</h1>\n' +
        (opts.reportMetaHtml || '') +
        (opts.metaLine
            ? '<div class="export-meta">' + opts.metaLine + '</div>\n'
            : '') +
        '<div class="export-meta export-tip">Tip: use Print / Save as PDF, or your browser&apos;s Print dialog.</div>\n' +
        '</header>\n' +
        (opts.verdictHtml || '') +
        '<main id="dashboard-root">\n' +
        opts.bodyHtml +
        '\n</main>\n' +
        `<script type="${EXPORT_PAYLOAD_MARKER}" id="vsp-export-payload">\n` +
        payloadJson +
        '\n</script>\n' +
        buildExportedDashboardManifestScript(manifest) +
        '\n<script>\n' +
        opts.uPlotJs +
        '\n</script>\n' +
        (opts.decorJs ? '<script>\n' + opts.decorJs + '\n</script>\n' : '') +
        (opts.axisFormatJs ? '<script>\n' + opts.axisFormatJs + '\n</script>\n' : '') +
        (opts.scaleRangeJs ? '<script>\n' + opts.scaleRangeJs + '\n</script>\n' : '') +
        '<script>\n' +
        opts.runtimeJs +
        '\n</script>\n</body>\n</html>\n'
    );
}

/** Minimal HTML text escape for titles embedded in export documents. */
function escapeHtmlText(s: string): string {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** Format a byte count for export size warnings (e.g. "2.4 MB"). */
export function formatExportByteSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) {
        return '?';
    }
    if (bytes < 1024) {
        return `${Math.round(bytes)} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * When exported HTML carries a live manifest, return the embedded def/files/params so
 * the export can be re-opened as a live dashboard; otherwise undefined.
 */
export function tryParseLiveDashboardFromExport(
    html: string
): ExportedDashboardManifest | undefined {
    return parseExportedDashboardManifest(html);
}

/** Normalize a path for comparison (resolve relative against baseDir when provided). */
export function normalizeDashboardHtmlPath(p: string, baseDir?: string): string {
    const joined = baseDir && !isAbsolutePath(p) ? joinPath(baseDir, p) : p;
    return normalizePathSeparators(joined);
}

function isAbsolutePath(p: string): boolean {
    // Cover POSIX, Windows drive letters, and UNC (\\server\share\...)
    return (
        p.startsWith('/') ||
        /^[A-Za-z]:[\\/]/.test(p) ||
        /^\\\\[^\\\/]+[\\\/]/.test(p)
    );
}

function joinPath(base: string, rel: string): string {
    const b = base.replace(/[/\\]+$/, '');
    const r = rel.replace(/^[/\\]+/, '');
    return `${b}/${r}`;
}

function normalizePathSeparators(p: string): string {
    // Preserve UNC prefix (\\server\share) so collapsing slashes does not turn it relative
    if (/^\\\\[^\\\/]+[\\\/]/.test(p) || /^\/\/[^\\\/]+[\\\/]/.test(p)) {
        const rest = p.replace(/^[/\\]+/, '').replace(/\\/g, '/');
        return '//' + rest.replace(/\/+/g, '/');
    }
    return p.replace(/\\/g, '/').replace(/\/+/g, '/');
}

/**
 * True when `candidate` is `root` or a descendant. Both paths should already be
 * absolute with `..` collapsed (e.g. via `path.resolve`). Used to gate local
 * `report.logo` reads so exports cannot embed arbitrary filesystem images.
 */
export function isPathUnderRoot(candidate: string, root: string): boolean {
    const c = normalizePathSeparators(candidate).replace(/\/+$/, '');
    const r = normalizePathSeparators(root).replace(/\/+$/, '');
    if (!c || !r) {
        return false;
    }
    if (c === r) {
        return true;
    }
    // Windows drive letters: compare case-insensitively for the root prefix.
    const cCmp = /^[A-Za-z]:/.test(c) ? c.toLowerCase() : c;
    const rCmp = /^[A-Za-z]:/.test(r) ? r.toLowerCase() : r;
    return cCmp.startsWith(rCmp + '/');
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
    const fileExplorer = pick('fileExplorer');
    if (fileExplorer !== undefined) {
        out.fileExplorer = fileExplorer;
    }
    const toc = pick('toc');
    if (toc !== undefined) {
        out.toc = toc;
    }
    const report = pick('report');
    if (report !== undefined) {
        out.report = report;
    }
    const baseline = pick('baseline');
    if (baseline !== undefined) {
        out.baseline = baseline;
    }
    const params = pick('params');
    if (params !== undefined) {
        out.params = params;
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
 * Status-bar text while a dashboard host parses a matched source file.
 * Kept in sync with plot/grid `setStatusBarMessage` wording (dashboard-prefixed).
 */
export function formatDashboardParseStatusMessage(
    fileLabel: string,
    percentage: number,
    rowsParsed: number
): string {
    return `Dashboard: parsing ${fileLabel}: ${percentage.toFixed(1)}% (${rowsParsed} rows)`;
}

/**
 * Byte size at/above which dashboard loads attach `onProgress` (incremental CSV path).
 * Matches {@link parseCSV}'s large-file threshold — below this, a single `readFile` is faster.
 */
export const DASHBOARD_PARSE_PROGRESS_MIN_BYTES = 5 * 1024 * 1024;

/** Whether dashboard host parsing should use the incremental + status-bar progress path. */
export function shouldUseDashboardParseProgress(fileSizeBytes: number): boolean {
    return Number.isFinite(fileSizeBytes) && fileSizeBytes >= DASHBOARD_PARSE_PROGRESS_MIN_BYTES;
}

/**
 * Build an `onProgress` callback that mirrors standalone plot/grid status-bar updates.
 * `setStatusBarMessage` is injected so unit tests need not load the VS Code window API.
 */
export function createDashboardParseProgressReporter(
    fileLabel: string,
    setStatusBarMessage: (message: string, hideAfterMs?: number) => unknown
): (progress: { percentage: number; rowsParsed: number }) => void {
    return (progress) => {
        setStatusBarMessage(
            formatDashboardParseStatusMessage(fileLabel, progress.percentage, progress.rowsParsed),
            1000
        );
    };
}

/**
 * Search roots for relative dashboard `html` / `hook` paths when opening from the Plots tree
 * (workspace root is the usual baseDir; sample defs use paths relative to media/data/dashboards).
 */
export function dashboardAssetSearchRoots(
    workspaceRoot?: string,
    extensionPath?: string
): string[] {
    const roots: string[] = [];
    if (workspaceRoot) {
        roots.push(workspaceRoot);
        roots.push(path.join(workspaceRoot, '.vscode', 'dashboards'));
    }
    if (extensionPath) {
        roots.push(path.join(extensionPath, 'media', 'data', 'dashboards'));
    }
    return roots;
}

/**
 * Resolve a dashboard html/hook path to an existing file.
 * Absolute paths are used as-is when present; relative paths are tried under each search root.
 */
export function resolveDashboardAssetPath(
    relOrAbs: string,
    searchRoots: readonly string[]
): string | undefined {
    const tryFile = (p: string): string | undefined => {
        try {
            if (fs.existsSync(p) && fs.statSync(p).isFile()) {
                return path.normalize(p);
            }
        } catch {
            // ignore missing / inaccessible
        }
        return undefined;
    };

    if (path.isAbsolute(relOrAbs)) {
        return tryFile(relOrAbs);
    }
    for (const root of searchRoots) {
        if (!root) {
            continue;
        }
        const hit = tryFile(path.join(root, relOrAbs));
        if (hit) {
            return hit;
        }
    }
    return undefined;
}

/** True unless the author opted out with `fileExplorer: false`. */
export function shouldShowDashboardInFileExplorer(def: DashboardDef): boolean {
    return def.fileExplorer !== false;
}

function widgetDeclaresSource(w: DashboardWidget | undefined): boolean {
    if (!w) {
        return false;
    }
    const anyW = w as DashboardWidget & {
        source?: string;
        when?: { window?: { source?: string }; measure?: { source?: string } };
        checks?: DashboardWidget[];
        items?: DashboardWidget[];
    };
    if (typeof anyW.source === 'string' && anyW.source.length) {
        return true;
    }
    if (anyW.when?.window?.source || anyW.when?.measure?.source) {
        return true;
    }
    if (Array.isArray(anyW.checks) && anyW.checks.some(widgetDeclaresSource)) {
        return true;
    }
    if (Array.isArray(anyW.items) && anyW.items.some(widgetDeclaresSource)) {
        return true;
    }
    return false;
}

function htmlLooksMultiFile(html: string | undefined): boolean {
    if (!html) {
        return false;
    }
    return /\bsource\s*=/.test(html) || /\bsrc\s*\(/.test(html);
}

/**
 * True when the dashboard can degrade to a single bound file in File Explorer.
 * Composite dashboards, widgets/`when` with `source`, a `baseline`, or HTML that
 * binds extra files are not single-file.
 */
export function isSingleFileDashboard(def: DashboardDef, htmlBody?: string): boolean {
    if (def.mode === 'composite') {
        return false;
    }
    if (def.baseline) {
        return false;
    }
    const widgets = def.widgets || [];
    if (widgets.some(widgetDeclaresSource)) {
        return false;
    }
    if (htmlLooksMultiFile(htmlBody) || htmlLooksMultiFile(def.html)) {
        return false;
    }
    return true;
}

/**
 * Paths from an explorer file map that this dashboard should nest under.
 * Uses `files` (with `{{EXTENSION}}`) → else `match` against known paths.
 * `glob` is not resolved here — callers that support async `findFiles` should
 * handle it and pass results via {@link intersectDashboardGlobWithExplorer}.
 */
export function listDashboardExplorerMatches(
    def: DashboardDef,
    explorerPaths: Iterable<string>,
    extensionPath: string
): string[] {
    const mapByNorm = new Map<string, string>();
    for (const p of explorerPaths) {
        mapByNorm.set(normalizeExplorerPathKey(p), p);
    }
    if (mapByNorm.size === 0) {
        return [];
    }

    if (def.files && def.files.length > 0) {
        const expanded = substituteExtensionPaths(def.files, extensionPath);
        const out: string[] = [];
        const seen = new Set<string>();
        for (const f of expanded) {
            const key = normalizeExplorerPathKey(f);
            const hit = mapByNorm.get(key);
            if (hit && !seen.has(key)) {
                seen.add(key);
                out.push(hit);
            }
        }
        return out.sort();
    }

    if (def.match) {
        let re: RegExp;
        try {
            re = new RegExp(def.match);
        } catch {
            return [];
        }
        const out: string[] = [];
        for (const [key, original] of mapByNorm) {
            if (re.test(key)) {
                out.push(original);
            }
        }
        return out.sort();
    }

    return [];
}

/** Intersect `findFiles` (or similar) glob hits with explorer paths. */
export function intersectDashboardGlobWithExplorer(
    globHits: Iterable<string>,
    explorerPaths: Iterable<string>
): string[] {
    const mapByNorm = new Map<string, string>();
    for (const p of explorerPaths) {
        mapByNorm.set(normalizeExplorerPathKey(p), p);
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const f of globHits) {
        const key = normalizeExplorerPathKey(f);
        const hit = mapByNorm.get(key);
        if (hit && !seen.has(key)) {
            seen.add(key);
            out.push(hit);
        }
    }
    return out.sort();
}

function normalizeExplorerPathKey(p: string): string {
    return normalizePathSeparators(p).replace(/\/+$/, '');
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
    if (/gate.?card|recipe.?card/i.test(slug)) {
        return [`${ext}/media/data/dashboards/runs/run_001.csv`];
    }
    if (/parameterized.?rolling|rolling.?check/i.test(slug)) {
        return [`${ext}/media/data/dashboards/runs/run_001.csv`];
    }
    if (/showcase|feature/i.test(slug)) {
        return [
            `${ext}/media/data/dashboards/runs/run_001.csv`,
            `${ext}/media/data/dashboards/runs/run_002.csv`,
            `${ext}/media/data/dashboards/runs/run_003/data.csv`,
            `${ext}/media/data/dashboards/runs/run_004/data.csv`,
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
        return [
            `${ext}/media/data/dashboards/runs/run_001.csv`,
            `${ext}/media/data/dashboards/runs/run_002.csv`,
            `${ext}/media/data/dashboards/runs/run_003/data.csv`,
            `${ext}/media/data/dashboards/runs/run_004/data.csv`
        ];
    }
    return undefined;
}

function applyBundledTemplateModeDefaults(next: EmbeddedDashboardConfig, slug: string): void {
    if (/gate.?card|recipe.?card/i.test(slug)) {
        next.mode = next.mode || 'per-file';
        next.x = next.x || 'Time';
    } else if (/parameterized.?rolling|rolling.?check/i.test(slug)) {
        next.mode = next.mode || 'per-file';
        next.x = next.x || 'Time';
    } else if (/showcase|feature/i.test(slug)) {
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
        next.fileExplorer = false;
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

/** Basename of a path (last `/` or `\` segment). */
function pathBasename(p: string): string {
    const slash = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
    return slash >= 0 ? p.slice(slash + 1) : p;
}

/** Strip a trailing file extension from a basename (keeps names with no dot unchanged). */
function stripFileExtension(name: string): string {
    const dot = name.lastIndexOf('.');
    // Ignore leading-dot names (e.g. `.gitignore`) and trailing-dot edge cases.
    if (dot <= 0) {
        return name;
    }
    return name.slice(0, dot);
}

/**
 * Precedence tier for matching `source` against one file path.
 * Lower is better: 0 exact → 1 path suffix → 2 basename → 3 loose endsWith →
 * 4 exact stem → 5 stem suffix. `-1` = no match.
 */
export function sourceMatchTier(file: string, source: string): number {
    if (!file || !source) {
        return -1;
    }
    if (file === source) {
        return 0;
    }
    const normSource = source.replace(/\\/g, '/');
    const norm = file.replace(/\\/g, '/');
    if (norm.endsWith('/' + normSource) || file.endsWith('\\' + source)) {
        return 1;
    }
    const srcBase = pathBasename(source);
    if (pathBasename(file) === srcBase) {
        return 2;
    }
    if (file.endsWith(source) || norm.endsWith(normSource)) {
        return 3;
    }
    const srcStem = stripFileExtension(srcBase);
    if (srcStem) {
        const fStem = stripFileExtension(pathBasename(file));
        if (fStem === srcStem) {
            return 4;
        }
        if (fStem.length > srcStem.length && fStem.endsWith(srcStem)) {
            const before = fStem.charAt(fStem.length - srcStem.length - 1);
            if (!/[A-Za-z0-9]/.test(before)) {
                return 5;
            }
        }
    }
    return -1;
}

/** Files that share the best (lowest) matching tier for `source`. Empty if none match. */
export function matchedSourcesAtBestTier(source: string, files: string[]): string[] {
    let best = Infinity;
    const hits: { file: string; tier: number }[] = [];
    for (const f of files) {
        const tier = sourceMatchTier(f, source);
        if (tier < 0) {
            continue;
        }
        hits.push({ file: f, tier });
        if (tier < best) {
            best = tier;
        }
    }
    if (!Number.isFinite(best)) {
        return [];
    }
    return hits.filter(h => h.tier === best).map(h => h.file);
}

/**
 * Resolve a widget/check/`baseline`/`src()` designation against a matched file list.
 * Precedence matches the webview `resolveFile`: exact path → path suffix → exact basename →
 * loose `endsWith` → basename-stem suffix (so `data_002` binds `run_20260729_data_002.csv`).
 *
 * When `preferred` is in `files` and matches `source` at any tier, it wins — so a sections
 * dashboard with `source: "data.csv"` binds the section's own `data.csv`, not the first
 * peer. Otherwise the first file at the best global tier is returned.
 * Returns undefined when unresolved.
 */
export function resolveMatchedSource(
    source: string | undefined,
    files: string[],
    preferred?: string
): string | undefined {
    if (!source || !files.length) {
        return undefined;
    }
    if (preferred && files.some(f => f === preferred) && sourceMatchTier(preferred, source) >= 0) {
        return preferred;
    }
    const hits = matchedSourcesAtBestTier(source, files);
    return hits[0];
}

/**
 * Resolve a `baseline` designation against a matched file list.
 * Alias of {@link resolveMatchedSource} (kept for call-site clarity).
 */
export function resolveBaselineFile(
    baseline: string | undefined,
    files: string[]
): string | undefined {
    return resolveMatchedSource(baseline, files);
}

/** Build a `{ name: default }` map from declared params (skips params without a default). */
export function paramDefaults(
    params: DashboardParamDef[] | undefined
): Record<string, number | string> {
    const out: Record<string, number | string> = {};
    if (!params) {
        return out;
    }
    for (const p of params) {
        if (p.default !== undefined) {
            out[p.name] = p.default;
        } else if (p.type === 'select' && Array.isArray(p.options) && p.options.length) {
            const first = p.options[0];
            out[p.name] = typeof first === 'object' ? first.value : first;
        } else if ((p.type === 'number' || p.type === 'range') && isFiniteBound(p.min)) {
            out[p.name] = p.min as number;
        }
    }
    return out;
}

/**
 * Resolve a numeric bound that may be a literal number or a `{{params.name}}` reference
 * against a params map. Returns undefined when the reference is missing/non-numeric.
 */
export function resolveParamBound(
    value: unknown,
    params: Record<string, number | string>
): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string') {
        const m = /^\s*\{\{\s*params\.([\w-]+)\s*\}\}\s*$/.exec(value);
        if (m) {
            const resolved = params[m[1]];
            const n = typeof resolved === 'number' ? resolved : Number(resolved);
            return Number.isFinite(n) ? n : undefined;
        }
        const n = Number(value);
        return Number.isFinite(n) ? n : undefined;
    }
    return undefined;
}

/**
 * Return a copy of a limit spec with `min`/`max`/`warnMin`/`warnMax` resolved against a
 * params map (supports `{{params.name}}` references authored as strings).
 */
export function interpolateParamsInLimit(
    limit: LimitSpec,
    params: Record<string, number | string>
): LimitSpec {
    const out: LimitSpec = { ...limit };
    for (const key of ['min', 'max', 'warnMin', 'warnMax'] as const) {
        const raw = (limit as Record<string, unknown>)[key];
        const resolved = resolveParamBound(raw, params);
        if (resolved !== undefined) {
            out[key] = resolved;
        } else if (typeof raw === 'string') {
            delete out[key];
        }
    }
    return out;
}

/** Slugify a template label for a default filename (e.g. "Run Report" → "run-report"). */
export function slugifyTemplateName(label: string): string {
    return label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'dashboard';
}
