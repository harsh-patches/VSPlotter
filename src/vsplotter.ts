import * as fs from 'fs';
import * as vscode from 'vscode';
import * as path from 'path';
import uPlot from '../media/lib/uPlot';
import { assertExpressionsAllowed } from './exprTrust';
import {
    type DatetimeTimezone,
    type ResolvedXColumnMode,
    type XColumnType,
    parseDatetimeSeries,
    resolveXColumnMode,
    sortAlignedDataByX,
} from './datetime';
import {
    type DashboardDef,
    type DashboardParseError,
    type DashboardTemplateDef,
    VS_DASHBOARDS_CONFIG_KEY,
    VS_TEMPLATES_CONFIG_KEY,
    parseDashboardsWithErrors,
    parseTemplates,
    parseEmbeddedDashboardManifest,
    mergeDashboardDef,
    normalizeDashboardHtmlPath,
    shouldShowDashboardInFileExplorer,
    isSingleFileDashboard,
    listDashboardExplorerMatches,
    intersectDashboardGlobWithExplorer,
    resolveDashboardAssetPath,
    dashboardAssetSearchRoots,
} from './dashboard';
import {
    FormatRegistry,
    VS_FORMATS_CONFIG_KEY,
    parseFormatHandlers,
    getBuiltinFormatHandlers,
    setFormatRegistry,
    getFormatRegistry,
    getFormatConversionHost,
    ensureConvertedFile,
    type FormatHandler,
} from './formats';
import {
    computePlotDecor,
    isValidPlotDecorConfig,
    prunePlotDecorForColumns,
    type PlotDecorBundle,
    type PlotDecorConfig
} from './plotDecor';
import {
    applyScaleRangeFrom,
    collectScaleRangeColumnNames,
    type ScaleRangeColumn,
    type ScaleRangeContext
} from './plotScaleRange';

export type { PlotDecorBundle, PlotDecorConfig } from './plotDecor';
export {
    computePlotDecor,
    isValidPlotAnnotations,
    isValidPlotDecorConfig,
    isValidPlotLimitSpec,
    isValidPlotReferenceLine,
    isValidPlotSigmaBounds,
    prunePlotDecorForColumns
} from './plotDecor';

export {
    type DatetimeTimezone,
    type ResolvedXColumnMode,
    type XColumnType,
    inferDatetimeColumn,
    isDatetimeHeaderHint,
    parseDatetimeSeries,
    parseDatetimeValue,
    resolveXColumnMode,
    sortAlignedDataByX,
} from './datetime';

export {
    FormatRegistry,
    VS_FORMATS_CONFIG_KEY,
    parseFormatHandlers,
    getBuiltinFormatHandlers,
    setFormatRegistry,
    getFormatRegistry,
    setFormatConversionHost,
    getFormatConversionHost,
    ensureConvertedFile,
    cleanConvertedOutputs,
    type FormatHandler,
    type FormatConversionHost,
    type FormatParseContext,
} from './formats';

/** Singleton format registry; rebuilt when configs/settings change. */
const formatRegistrySingleton = new FormatRegistry();
setFormatRegistry(formatRegistrySingleton);

export type SyncFormatRegistryOptions = {
    /** Extension install path for resolving built-in module handlers. */
    extensionPath?: string;
    /** When false, skip the built-in Parquet handler. Default true. */
    builtinParquetEnabled?: boolean;
};

/**
 * Rebuild the format registry from workspace `__formats__` configs, user settings,
 * and extension built-ins (lowest priority).
 * Preserves recorded conversion-output paths across rebuilds.
 * Operates on the active registry from {@link getFormatRegistry} (or the module singleton).
 */
export function syncFormatRegistry(
    workspaceConfigs: Array<Record<string, unknown>>,
    settingsHandlersRaw: unknown,
    options: SyncFormatRegistryOptions = {}
): FormatHandler[] {
    const registry = getFormatRegistry() ?? formatRegistrySingleton;
    if (getFormatRegistry() !== registry) {
        setFormatRegistry(registry);
    }
    const warnings: string[] = [];
    const workspaceHandlers: FormatHandler[] = [];
    for (const config of workspaceConfigs) {
        const raw = config[VS_FORMATS_CONFIG_KEY];
        if (raw) {
            workspaceHandlers.push(...parseFormatHandlers(raw, true, warnings));
        }
    }
    const settingsHandlers = parseFormatHandlers(settingsHandlersRaw, false, warnings);
    const extensionPath = options.extensionPath
        || (typeof require === 'function'
            ? (() => {
                try {
                    // Prefer the live extension host path when available.
                    const vscode = require('vscode');
                    return vscode.extensions?.getExtension?.('RafaelArvelo.vsplotter')?.extensionPath as string | undefined;
                } catch {
                    return undefined;
                }
            })()
            : undefined)
        || path.join(__dirname, '..');
    const builtinHandlers = getBuiltinFormatHandlers(extensionPath, {
        parquetEnabled: options.builtinParquetEnabled !== false
    });
    for (const w of warnings) {
        console.warn(w);
    }
    const recorded = registry.getRecordedOutputs();
    const mergeWarnings = registry.replace(workspaceHandlers, settingsHandlers, builtinHandlers);
    registry.seedRecordedOutputs(recorded);
    for (const w of mergeWarnings) {
        console.warn(w);
    }
    return registry.getHandlers();
}

/**
 * Effective discoverable/parseable extensions = settings `fileExtensions` ∪ format-handler extensions.
 * Accepts a `UserSettings` instance, a raw extensions array, or nothing (reads settings).
 */
export function getEffectiveFileExtensions(
    userSettingsOrExtensions?: { fileExtensions: string[] } | string[]
): string[] {
    let base: string[];
    if (Array.isArray(userSettingsOrExtensions)) {
        base = userSettingsOrExtensions;
    } else if (userSettingsOrExtensions && Array.isArray(userSettingsOrExtensions.fileExtensions)) {
        base = userSettingsOrExtensions.fileExtensions;
    } else {
        base = new UserSettings().fileExtensions;
    }
    if (!base || base.length === 0) {
        base = SUPPORTED_FILE_TYPES;
    }
    const handled = getFormatRegistry()?.allHandledExtensions() ?? [];
    const set = new Set<string>([
        ...base.map(e => e.toLowerCase()),
        ...handled.map(e => e.toLowerCase())
    ]);
    return [...set].sort();
}

/** Update the `vsplotter.supportedExtensions` context key used by Explorer/editor menus. */
export async function updateSupportedExtensionsContext(vscodeApi: any = require('vscode')): Promise<void> {
    const exts = getEffectiveFileExtensions();
    await vscodeApi.commands.executeCommand('setContext', 'vsplotter.supportedExtensions', exts);
}

// Helper function to check if X axis is the built-in row number column
export const ROW_NUM_NAME = "<Row>";

// Intermediate data format (strings parsed to floats)
export type PlotPoint = (number | null | undefined);
export type PlotSeries = PlotPoint[] | uPlot.TypedArray;
export type PlotSeriesData = {
    [key: string] : PlotSeries;
};

/**
 * Represents the structure of data from a parsed file.
 * An object containing headers and rows parsed from the CSV content.
 */
export type RowItems = {
    [key: string] : string | number | null
};

export type PlotFileData = {
    headers : string[],
    rowData : RowItems[],
    columnTypes?: { [key: string]: 'number' | 'text' | 'datetime' };
    /**
     * Columnar storage. When present, {@link rowData} may be empty — plots and
     * dashboard expressions should read {@link plotFileColumn} instead of
     * materializing row objects.
     */
    cols?: Record<string, (string | number | null)[]>;
};

/** Row count from columnar storage when `rowData` was never materialized. */
export function plotFileRowCount(data: PlotFileData): number {
    if (data.rowData && data.rowData.length > 0) {
        return data.rowData.length;
    }
    if (data.cols) {
        for (const h of data.headers) {
            const col = data.cols[h];
            if (col) {
                return col.length;
            }
        }
        const first = Object.values(data.cols)[0];
        return first ? first.length : 0;
    }
    return 0;
}

/** One physical column, preferring `cols` so callers can skip row objects. */
export function plotFileColumn(
    data: PlotFileData,
    key: string
): Array<string | number | null | undefined> {
    if (data.cols && Object.prototype.hasOwnProperty.call(data.cols, key)) {
        return data.cols[key];
    }
    if (data.rowData && data.rowData.length) {
        return data.rowData.map(row => row[key]);
    }
    return [];
}

/** Build columnar arrays from row objects (and drop the row copies when `releaseRows`). */
export function ensurePlotFileCols(data: PlotFileData, releaseRows = false): PlotFileData {
    if (data.cols && plotFileRowCount(data) > 0) {
        return data;
    }
    const n = data.rowData.length;
    const cols: Record<string, (string | number | null)[]> = {};
    for (const h of data.headers) {
        const col: (string | number | null)[] = new Array(n);
        for (let i = 0; i < n; i++) {
            const v = data.rowData[i][h];
            col[i] = v === undefined ? null : v;
        }
        cols[h] = col;
    }
    data.cols = cols;
    if (releaseRows) {
        data.rowData = [];
    }
    return data;
}

/**
 * Keep the first `n` rows of columnar and/or row-object storage.
 * Used by dashboard preview mode so parse / eval / plots share one row budget.
 */
export function truncatePlotFileToRows(data: PlotFileData, n: number): PlotFileData {
    if (n <= 0) {
        return data;
    }
    const total = plotFileRowCount(data);
    if (total <= n) {
        return data;
    }
    const cols = data.cols
        ? Object.fromEntries(
            Object.keys(data.cols).map(h => {
                const col = data.cols![h];
                return [h, col ? col.slice(0, n) : []];
            })
        )
        : undefined;
    return {
        headers: data.headers.slice(),
        rowData: data.rowData.length ? data.rowData.slice(0, n) : [],
        columnTypes: data.columnTypes ? { ...data.columnTypes } : undefined,
        cols
    };
}

/** Slice columnar arrays to `n` rows. Shares a column when it is already ≤ `n`. */
function slicePlotFileCols(
    cols: NonNullable<PlotFileData['cols']>,
    n: number
): NonNullable<PlotFileData['cols']> {
    const out: NonNullable<PlotFileData['cols']> = {};
    for (const h of Object.keys(cols)) {
        const col = cols[h];
        out[h] = col && col.length > n ? col.slice(0, n) : col;
    }
    return out;
}

function plotFileColsLongerThan(cols: PlotFileData['cols'], n: number): boolean {
    if (!cols) {
        return false;
    }
    for (const h of Object.keys(cols)) {
        const col = cols[h];
        if (col && col.length > n) {
            return true;
        }
    }
    return false;
}

/** Materialize the first `maxRows` row objects (0 = all) from `cols` or existing `rowData`. */
export function materializePlotFileRows(data: PlotFileData, maxRows = 0): PlotFileData {
    const total = plotFileRowCount(data);
    const n = maxRows > 0 ? Math.min(maxRows, total) : total;
    if (data.rowData.length >= n && (maxRows <= 0 || data.rowData.length === n)) {
        // rowData can already be capped while `cols` still holds the full file
        // (dashboard grid after a columnar parse). Never keep the long arrays.
        if (!plotFileColsLongerThan(data.cols, n)) {
            return data;
        }
        return {
            headers: data.headers.slice(),
            rowData: data.rowData,
            columnTypes: data.columnTypes ? { ...data.columnTypes } : undefined,
            cols: data.cols ? slicePlotFileCols(data.cols, n) : undefined
        };
    }
    if (data.rowData.length > n && maxRows > 0) {
        return {
            headers: data.headers.slice(),
            rowData: data.rowData.slice(0, n),
            columnTypes: data.columnTypes ? { ...data.columnTypes } : undefined,
            cols: data.cols ? slicePlotFileCols(data.cols, n) : undefined
        };
    }
    ensurePlotFileCols(data);
    const rows: RowItems[] = new Array(n);
    for (let i = 0; i < n; i++) {
        const row: RowItems = {};
        for (const h of data.headers) {
            const col = data.cols?.[h];
            row[h] = col ? (col[i] ?? null) : null;
        }
        rows[i] = row;
    }
    return {
        headers: data.headers.slice(),
        rowData: rows,
        columnTypes: data.columnTypes ? { ...data.columnTypes } : undefined,
        cols: data.cols ? slicePlotFileCols(data.cols, n) : undefined
    };
}

// 
/**
 * Enumeration labels for a single column
 */
export type EnumLabels = string[];

/**
 * Defines labels for enumerated axes in a file
 */
export type EnumMap = { 
    [key: string] : EnumLabels
};

/**
 * Per-column integer → label map in saved plot / dashboard JSON (`PlotSettings.enumMap`).
 * Distinct from runtime {@link EnumMap} (dense `string[]` auto-derived from string columns).
 */
export type PlotEnumColumnMap = {
    /** Integral code → display string. JSON keys are strings (`"0"`, `"1"`). */
    values: Record<string, string>;
    /** Fallback when a plotted value is not in `values`. If omitted, show the raw number. */
    default?: string;
};

/** column name → integer/string map (X or Y). */
export type PlotEnumMap = Record<string, PlotEnumColumnMap>;

/**
 * Defines the structure for enumerated plot data.
 * @property data - Parsed and potentially enumerated data for each column.
 * @property labels - Optional enumeration maps for non-numeric columns.
 */
export type EnumeratedData = {
    data : PlotSeriesData,
    labels : EnumMap
};

/**
 * Configuration for scales of the plot.
 */
export type ScalesConfig = {
    [key: string]: uPlot.Scale; // Each scale is identified by a key, e.g., "x", "y1", "y2"
};

/**
 * Subplot layout options
 */
export type SubplotLayout = 'horizontal' | 'vertical' | 'grid' | 'none';

/** Per-plot subplot layout choice including “inherit workspace default”. */
export type SubplotLayoutChoice = SubplotLayout | 'default';

/** Whether saved settings can use a multi-panel subplot layout (needs 2+ Y columns). */
export function plotSettingsSupportSubplotLayout(settings: PlotSettings): boolean {
    return settings.y.length > 1;
}

/** Resolved layout: explicit `settings.subplots` or workspace `vsplotter.openInSubPlots`. */
export function effectiveSubplotLayout(
    settings: Pick<PlotSettings, 'subplots'>,
    userSettings: UserSettings = new UserSettings()
): SubplotLayout {
    return settings.subplots !== undefined ? settings.subplots : userSettings.openInSubPlots;
}

/** Codicon for a resolved subplot layout (tree view / menus). */
export function subplotLayoutThemeIcon(layout: SubplotLayout): vscode.ThemeIcon {
    switch (layout) {
        case 'horizontal':
            return new vscode.ThemeIcon('split-horizontal');
        case 'vertical':
            return new vscode.ThemeIcon('split-vertical');
        case 'grid':
            return new vscode.ThemeIcon('layout');
        default:
            return new vscode.ThemeIcon('graph');
    }
}

/** Secondary tree label: explicit layout or `default (…)` when inheriting workspace setting. */
export function subplotLayoutTreeDescription(
    settings: PlotSettings,
    userSettings: UserSettings = new UserSettings()
): string {
    const effective = effectiveSubplotLayout(settings, userSettings);
    if (settings.subplots !== undefined) {
        return effective;
    }
    return `default (${effective})`;
}

/** Shared quick-pick entries for subplot layout (edit settings + tree command). */
export const SUBPLOT_LAYOUT_QUICK_PICK_OPTIONS: ReadonlyArray<{
    label: string;
    value: SubplotLayout | undefined;
    description: string;
}> = [
    { label: '$(split-horizontal) Horizontal', value: 'horizontal', description: 'Arrange subplots side-by-side' },
    { label: '$(split-vertical) Vertical', value: 'vertical', description: 'Stack subplots vertically' },
    { label: '$(layout) Grid', value: 'grid', description: 'Arrange subplots in a grid' },
    { label: '$(close) None', value: 'none', description: 'Use single plot with all Y-axes' },
    { label: '$(settings-gear) Use Default', value: undefined, description: 'Use global vsplotter.openInSubPlots setting' }
];

type SubplotLayoutQuickPickItem = {
    label: string;
    value: SubplotLayout;
    description?: string;
};

/**
 * Overlay / create-plot wizard quick pick for subplot layout.
 * Puts `workspaceDefault` first; its description notes that omitting `subplots` in plot JSON
 * follows `vsplotter.openInSubPlots`.
 */
export function subplotLayoutQuickPickItems(
    workspaceDefault: SubplotLayout
): SubplotLayoutQuickPickItem[] {
    const base: SubplotLayoutQuickPickItem[] = [
        {
            label: '$(split-horizontal) Horizontal',
            value: 'horizontal',
            description: 'Arrange subplots side-by-side'
        },
        {
            label: '$(split-vertical) Vertical',
            value: 'vertical',
            description: 'Stack subplots vertically'
        },
        {
            label: '$(layout) Grid',
            value: 'grid',
            description: 'Arrange subplots in a grid'
        },
        {
            label: '$(close) None',
            value: 'none',
            description: 'Overlay all Y-axes on the same plot'
        }
    ];
    const preferred = base.find(i => i.value === workspaceDefault) ?? base.find(i => i.value === 'none')!;
    const rest = base.filter(i => i.value !== preferred.value);
    return [
        {
            ...preferred,
            description: `Workspace default (vsplotter.openInSubPlots) — omit subplots in plot JSON to use this`
        },
        ...rest
    ];
}

/** Returns new {@link PlotSettings} with `subplots` set or cleared (`default` → inherit workspace). */
export function plotSettingsWithSubplotLayout(
    settings: PlotSettings,
    layout: SubplotLayoutChoice
): PlotSettings {
    const json = settings.toJSON();
    if (layout === 'default') {
        delete json.subplots;
    } else {
        json.subplots = layout;
    }
    return PlotSettings.fromJSON(json);
}

/** Refreshes tree description/icon from current plot JSON and workspace default. */
export function applyPlotTreeSubplotPresentation(
    item: vscode.TreeItem,
    plotSettings: PlotSettings
): void {
    if (!plotSettingsSupportSubplotLayout(plotSettings)) {
        item.description = undefined;
        if (!PlotSettings.isOverlay(plotSettings) && !PlotSettings.isOverlayTemplate(plotSettings)) {
            item.iconPath = new vscode.ThemeIcon('graph');
        }
        return;
    }
    const userSettings = new UserSettings();
    item.description = subplotLayoutTreeDescription(plotSettings, userSettings);
    if (!PlotSettings.isOverlay(plotSettings) && !PlotSettings.isOverlayTemplate(plotSettings)) {
        item.iconPath = subplotLayoutThemeIcon(effectiveSubplotLayout(plotSettings, userSettings));
    }
}

/** Reserved top-level key in `.vscode/vsplotter.json` for multi-file overlay plot entries. */
export const VS_OVERLAYS_CONFIG_KEY = '__overlays__';

/** Multi-file overlay: align Y series by row index using the first file’s X (legacy). */
export const OVERLAY_ALIGN_INDEX = 'index' as const;
/** Multi-file overlay: merge on sorted union of numeric X with linear interpolation per series (default). */
export const OVERLAY_ALIGN_INTERPOLATE = 'interpolate' as const;

export type OverlayAlignMode = typeof OVERLAY_ALIGN_INDEX | typeof OVERLAY_ALIGN_INTERPOLATE;

/**
 * Resolved overlay alignment. Explicit `index` / `interpolate` in plot JSON wins; when omitted or unknown,
 * uses `whenOmitted` (workspace `vsplotter.defaultOverlayAlignMode`, default interpolate).
 */
export function resolveOverlayAlignMode(
    settings: { overlayAlignMode?: string },
    whenOmitted: OverlayAlignMode = OVERLAY_ALIGN_INTERPOLATE
): OverlayAlignMode {
    if (settings.overlayAlignMode === OVERLAY_ALIGN_INDEX) {
        return OVERLAY_ALIGN_INDEX;
    }
    if (settings.overlayAlignMode === OVERLAY_ALIGN_INTERPOLATE) {
        return OVERLAY_ALIGN_INTERPOLATE;
    }
    return whenOmitted;
}

/** Built-in post-process for a materialized X or Y series (after computeds). */
export type PlotSeriesTransform =
    | 'none'
    | 'delta'
    | 'diff'
    | 'log'
    | 'log10'
    | 'log1p'
    | 'sqrt'
    | 'abs'
    | 'exp'
    | 'sin'
    | 'cos'
    | 'tan'
    | 'min'
    | 'max'
    | 'mean'
    | 'std';

/** All valid `transform` string values (excluding omission / undefined, which means none). */
export const PLOT_SERIES_TRANSFORM_IDS: readonly PlotSeriesTransform[] = [
    'none',
    'delta',
    'diff',
    'log',
    'log10',
    'log1p',
    'sqrt',
    'abs',
    'exp',
    'sin',
    'cos',
    'tan',
    'min',
    'max',
    'mean',
    'std'
];

const PLOT_SERIES_TRANSFORM_SET = new Set<string>(PLOT_SERIES_TRANSFORM_IDS);

/**
 * Plot synthetic column: either a row `expr` (like grid formulas) or a `source` column/id copy
 * with optional built-in `transform` (e.g. delta). Provide `expr` **or** non-empty `source`, not neither.
 */
export type PlotComputedColumnDef = {
    expr?: string;
    /** Raw CSV headers and/or other computed column ids required before evaluating this column. */
    dependsOn?: string[];
    /** When set without `expr`, copies values from this raw or computed column id. */
    source?: string;
    /** Applied to the materialized series (after expr eval or source copy). */
    transform?: PlotSeriesTransform;
};

/** Default synthetic id prefix when none is set in plot JSON or VS Code settings. */
export const PLOT_COMPUTED_ID_PREFIX = '__vp:';

const PLOT_COMPUTED_SUFFIX_RE = /^[A-Za-z0-9_-]+$/;

/** Resolve prefix: explicit plot field wins, then workspace fallback, then {@link PLOT_COMPUTED_ID_PREFIX}. */
export function resolvePlotComputedColumnPrefix(
    explicit: string | undefined | null,
    workspaceFallback?: string | undefined | null
): string {
    const t = typeof explicit === 'string' ? explicit.trim() : '';
    if (t.length > 0) {
        return t;
    }
    const w = typeof workspaceFallback === 'string' ? workspaceFallback.trim() : '';
    if (w.length > 0) {
        return w;
    }
    return PLOT_COMPUTED_ID_PREFIX;
}

function getDefaultPlotComputedPrefixFromWorkspace(): string {
    try {
        const vscodeMod = require('vscode') as typeof vscode;
        const v = vscodeMod.workspace.getConfiguration('vsplotter').get<string>('plotComputedColumnPrefix');
        return resolvePlotComputedColumnPrefix(v, null);
    } catch {
        return PLOT_COMPUTED_ID_PREFIX;
    }
}

export function isPlotComputedColumnId(id: string, prefix: string = PLOT_COMPUTED_ID_PREFIX): boolean {
    const p = prefix ?? PLOT_COMPUTED_ID_PREFIX;
    if (!p || id.length <= p.length || !id.startsWith(p)) {
        return false;
    }
    const rest = id.slice(p.length);
    return rest.length > 0 && PLOT_COMPUTED_SUFFIX_RE.test(rest);
}

/**
 * Human-facing label for a plot column id: strips the plot synthetic prefix when the id is a computed column id.
 * Does not affect keys used for data lookup.
 */
export function plotComputedColumnDisplayLabel(id: string, prefix: string = PLOT_COMPUTED_ID_PREFIX): string {
    const p = prefix ?? PLOT_COMPUTED_ID_PREFIX;
    return isPlotComputedColumnId(id, p) ? id.slice(p.length) : id;
}

/** True for `delta` and alias `diff` (same series shape and X-axis row trim). */
export function isPlotSeriesDiffLike(t: string | undefined | null): boolean {
    return t === 'delta' || t === 'diff';
}

/** @returns `'delta'` if diff-like, else `'none'` (legacy helper for callers that only branch on delta). */
export function normalizePlotSeriesTransform(t: PlotSeriesTransform | string | undefined | null): 'none' | 'delta' {
    return isPlotSeriesDiffLike(t) ? 'delta' : 'none';
}

export function isAllowedPlotSeriesTransform(t: string | undefined | null): t is PlotSeriesTransform {
    return typeof t === 'string' && PLOT_SERIES_TRANSFORM_SET.has(t);
}

/**
 * Raw CSV column keys required to parse and evaluate the plot (excludes synthetic ids for the given prefix).
 */
export function collectRawColumnKeysForPlot(settings: {
    x: string;
    y: string[];
    plotComputedColumns?: Readonly<Record<string, PlotComputedColumnDef>>;
    plotComputedColumnPrefix?: string;
}): string[] {
    const prefix = resolvePlotComputedColumnPrefix(settings.plotComputedColumnPrefix, null);
    const comp = settings.plotComputedColumns ?? {};
    const compIds = new Set(Object.keys(comp));
    const raw = new Set<string>();
    const consider = (col: string | undefined) => {
        if (!col || col === '') {
            return;
        }
        if (compIds.has(col)) {
            return;
        }
        if (isPlotComputedColumnId(col, prefix)) {
            return;
        }
        raw.add(col);
    };
    consider(settings.x);
    for (const yc of settings.y) {
        consider(yc);
    }
    for (const def of Object.values(comp)) {
        for (const d of def.dependsOn ?? []) {
            consider(d);
        }
        const s = def.source?.trim();
        if (s) {
            consider(s);
        }
    }
    return Array.from(raw);
}

/**
 * Suffixes for grid **Add derived column…** names (`nameBase_${preset}`), longest first so `_log10` wins over `_log`.
 * Matches `GRID_FORMULA_PRESET_ORDER` in `media/plot-standalone.js` / `computed-column-presets.js`.
 */
export const GRID_DERIVED_FORMULA_SUFFIXES_LONGEST_FIRST: readonly string[] = [
    'log10',
    'log1p',
    'delta',
    'diff',
    'sqrt',
    'mean',
    'std',
    'min',
    'max',
    'sin',
    'cos',
    'tan',
    'log',
    'abs',
    'exp'
];

/**
 * If `col` matches `source_${preset}` for a built-in grid transform preset, returns source and preset; else null.
 * Used so saved plots that reference grid-only columns (e.g. `Price_abs`, `<Row>_delta`) still validate and parse.
 */
export function parseGridDerivedColumnName(col: string): { source: string; preset: PlotSeriesTransform } | null {
    for (const suffix of GRID_DERIVED_FORMULA_SUFFIXES_LONGEST_FIRST) {
        const tail = '_' + suffix;
        if (col.length <= tail.length || !col.endsWith(tail)) {
            continue;
        }
        if (!PLOT_SERIES_TRANSFORM_SET.has(suffix)) {
            continue;
        }
        const source = col.slice(0, -tail.length);
        if (!source) {
            continue;
        }
        return { source, preset: suffix as PlotSeriesTransform };
    }
    return null;
}

/**
 * CSV column names required to load data for this plot: literal headers, or **source** columns for
 * `nameBase_preset` grid-derived names when the synthetic column is not in the file.
 */
export function collectPhysicalCsvColumnKeysForPlot(
    settings: {
        x: string;
        y: string[];
        plotComputedColumns?: Readonly<Record<string, PlotComputedColumnDef>>;
        plotComputedColumnPrefix?: string;
        opts?: { scales?: unknown };
    },
    csvHeaders: string[]
): string[] {
    const logical = collectRawColumnKeysForPlot(settings);
    const physical = new Set<string>();
    for (const col of logical) {
        if (col === ROW_NUM_NAME) {
            continue;
        }
        if (csvHeaders.includes(col)) {
            physical.add(col);
            continue;
        }
        const d = parseGridDerivedColumnName(col);
        if (d) {
            if (d.source !== ROW_NUM_NAME) {
                physical.add(d.source);
            }
            continue;
        }
        physical.add(col);
    }
    for (const col of collectScaleRangeColumnNames(settings.opts?.scales)) {
        if (!col || col === ROW_NUM_NAME) {
            continue;
        }
        if (csvHeaders.includes(col)) {
            physical.add(col);
            continue;
        }
        const derived = parseGridDerivedColumnName(col);
        if (derived) {
            if (derived.source !== ROW_NUM_NAME) {
                physical.add(derived.source);
            }
            continue;
        }
        physical.add(col);
    }
    return Array.from(physical);
}

/**
 * Keys to materialize in {@link processFileData}: logical plot keys plus **source** columns when a grid-derived
 * name is absent from {@link PlotFileData.headers} so hydration can run.
 */
export function collectKeysForProcessFileData(
    settings: Parameters<typeof collectRawColumnKeysForPlot>[0],
    dataHeaders: string[]
): string[] {
    const base = collectRawColumnKeysForPlot(settings);
    const out = new Set(base);
    for (const col of base) {
        if (dataHeaders.includes(col)) {
            continue;
        }
        const d = parseGridDerivedColumnName(col);
        if (d && d.source !== ROW_NUM_NAME) {
            out.add(d.source);
        }
    }
    return Array.from(out);
}

/**
 * Topological order of computed column ids (dependencies run first). Throws if a cycle exists.
 */
export function topologicalSortPlotComputedKeys(
    plotComputedColumns: Readonly<Record<string, PlotComputedColumnDef>>
): string[] {
    const ids = Object.keys(plotComputedColumns);
    const idSet = new Set(ids);
    const indegree = new Map<string, number>();
    const outgoing = new Map<string, string[]>();
    for (const id of ids) {
        indegree.set(id, 0);
        outgoing.set(id, []);
    }
    for (const id of ids) {
        const def = plotComputedColumns[id];
        const deps = def.dependsOn ?? [];
        for (const d of deps) {
            if (idSet.has(d)) {
                outgoing.get(d)!.push(id);
                indegree.set(id, (indegree.get(id) ?? 0) + 1);
            }
        }
        const src = def.source?.trim();
        if (src && idSet.has(src)) {
            outgoing.get(src)!.push(id);
            indegree.set(id, (indegree.get(id) ?? 0) + 1);
        }
    }
    const queue = ids.filter(id => (indegree.get(id) ?? 0) === 0);
    const order: string[] = [];
    while (queue.length > 0) {
        const u = queue.shift()!;
        order.push(u);
        for (const v of outgoing.get(u) ?? []) {
            const next = (indegree.get(v) ?? 0) - 1;
            indegree.set(v, next);
            if (next === 0) {
                queue.push(v);
            }
        }
    }
    if (order.length !== ids.length) {
        throw new Error(
            'Plot computed columns contain a cyclic dependency. Fix dependsOn / source between computed ids.'
        );
    }
    return order;
}

function numericDiffPlotPoint(a: number | null | undefined, b: number | null | undefined): number | null {
    if (a === null || a === undefined || b === null || b === undefined) {
        return null;
    }
    if (typeof a !== 'number' || typeof b !== 'number' || isNaN(a) || isNaN(b)) {
        return null;
    }
    return b - a;
}

/**
 * Applies built-in post-transform to a materialized series. Preserves length.
 * `diff` behaves like {@link applyPlotSeriesDelta}. `min` / `max` / `mean` / `std` broadcast a scalar over finite values (all null if none).
 */
export function applyPlotComputedSeriesTransform(
    arr: PlotSeries,
    transform: PlotSeriesTransform | string | undefined | null
): (number | null)[] {
    const t = transform === undefined || transform === null || transform === '' ? 'none' : transform;
    if (t === 'none') {
        return arr.slice() as (number | null)[];
    }
    if (t === 'delta' || t === 'diff') {
        return applyPlotSeriesDelta(arr);
    }
    if (t === 'log') {
        return mapPlotSeriesFinite(arr, v => (v > 0 ? Math.log(v) : NaN));
    }
    if (t === 'log10') {
        return mapPlotSeriesFinite(arr, v => (v > 0 ? Math.log10(v) : NaN));
    }
    if (t === 'log1p') {
        return mapPlotSeriesFinite(arr, v => (v > -1 ? Math.log1p(v) : NaN));
    }
    if (t === 'sqrt') {
        return mapPlotSeriesFinite(arr, v => (v >= 0 ? Math.sqrt(v) : NaN));
    }
    if (t === 'abs') {
        return mapPlotSeriesFinite(arr, v => Math.abs(v));
    }
    if (t === 'exp') {
        return mapPlotSeriesFinite(arr, v => Math.exp(v));
    }
    if (t === 'sin') {
        return mapPlotSeriesFinite(arr, v => Math.sin(v));
    }
    if (t === 'cos') {
        return mapPlotSeriesFinite(arr, v => Math.cos(v));
    }
    if (t === 'tan') {
        return mapPlotSeriesFinite(arr, v => Math.tan(v));
    }
    if (t === 'min') {
        return applyPlotSeriesGlobalConstant(arr, 'min');
    }
    if (t === 'max') {
        return applyPlotSeriesGlobalConstant(arr, 'max');
    }
    if (t === 'mean') {
        return applyPlotSeriesGlobalMean(arr);
    }
    if (t === 'std') {
        return applyPlotSeriesGlobalStd(arr);
    }
    return arr.slice() as (number | null)[];
}

function mapPlotSeriesFinite(arr: PlotSeries, fn: (x: number) => number): (number | null)[] {
    const n = arr.length;
    const out: (number | null)[] = new Array(n);
    for (let i = 0; i < n; i++) {
        const v = arr[i];
        if (v === null || v === undefined || typeof v !== 'number' || isNaN(v) || !isFinite(v)) {
            out[i] = null;
            continue;
        }
        const y = fn(v);
        out[i] = typeof y === 'number' && !isNaN(y) && isFinite(y) ? y : null;
    }
    return out;
}

/** Every cell gets the same global min or max over finite values; no finite values → all null. */
function applyPlotSeriesGlobalConstant(arr: PlotSeries, which: 'min' | 'max'): (number | null)[] {
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v !== null && v !== undefined && typeof v === 'number' && !isNaN(v) && isFinite(v)) {
            if (v < minV) {
                minV = v;
            }
            if (v > maxV) {
                maxV = v;
            }
        }
    }
    const n = arr.length;
    const out: (number | null)[] = new Array(n);
    if (!isFinite(minV)) {
        out.fill(null);
        return out;
    }
    const c = which === 'min' ? minV : maxV;
    for (let i = 0; i < n; i++) {
        out[i] = c;
    }
    return out;
}

/** Arithmetic mean over finite values at every index; no finite values → all null. */
function applyPlotSeriesGlobalMean(arr: PlotSeries): (number | null)[] {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v !== null && v !== undefined && typeof v === 'number' && !isNaN(v) && isFinite(v)) {
            sum += v;
            count += 1;
        }
    }
    const n = arr.length;
    const out: (number | null)[] = new Array(n);
    if (count === 0) {
        out.fill(null);
        return out;
    }
    const mu = sum / count;
    for (let i = 0; i < n; i++) {
        out[i] = mu;
    }
    return out;
}

/**
 * Population standard deviation over finite values at every index (same as `numpy.std` with default ddof=0).
 * No finite values → all null; a single finite value → 0 at every index.
 */
function applyPlotSeriesGlobalStd(arr: PlotSeries): (number | null)[] {
    const values: number[] = [];
    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v !== null && v !== undefined && typeof v === 'number' && !isNaN(v) && isFinite(v)) {
            values.push(v);
        }
    }
    const nOut = arr.length;
    const out: (number | null)[] = new Array(nOut);
    const k = values.length;
    if (k === 0) {
        out.fill(null);
        return out;
    }
    let sum = 0;
    for (const v of values) {
        sum += v;
    }
    const mu = sum / k;
    let sumsq = 0;
    for (const v of values) {
        const d = v - mu;
        sumsq += d * d;
    }
    const sigma = Math.sqrt(sumsq / k);
    for (let i = 0; i < nOut; i++) {
        out[i] = sigma;
    }
    return out;
}

/**
 * Delta in array form: first point is 0 (synthetic anchor so uPlot Y auto-scale/ticks behave when X is not delta),
 * then consecutive differences (not NumPy diff length). When this is applied to X, {@link trimLeadingRowWhenXAxisIsDelta}
 * drops row 0 so pairing stays correct.
 */
export function applyPlotSeriesDelta(arr: PlotSeries): (number | null)[] {
    const n = arr.length;
    const out: (number | null)[] = new Array(n);
    if (n === 0) {
        return out;
    }
    out[0] = 0;
    for (let i = 1; i < n; i++) {
        out[i] = numericDiffPlotPoint(arr[i - 1] as number | null, arr[i] as number | null);
    }
    return out;
}

/**
 * Fills grid-only **`nameBase_preset`** columns (see {@link parseGridDerivedColumnName}) when the CSV / snapshot
 * has no such header but the **source** column was materialized in {@link processFileData}.
 */
export function hydrateGridDerivedColumnsIfMissing(
    enumData: EnumeratedData,
    fileData: PlotFileData,
    settings: Parameters<typeof collectRawColumnKeysForPlot>[0]
): void {
    const keys = collectRawColumnKeysForPlot(settings);
    for (const key of keys) {
        if (fileData.headers.includes(key)) {
            continue;
        }
        const d = parseGridDerivedColumnName(key);
        if (!d) {
            continue;
        }
        const srcSeries = enumData.data[d.source] as PlotSeries | undefined;
        if (!srcSeries || srcSeries.length === 0) {
            continue;
        }
        enumData.data[key] = applyPlotComputedSeriesTransform(srcSeries, d.preset);
    }
}

/**
 * When X uses built-in delta/diff, drop the first chart row from every series: the first delta has no prior sample
 * (stored as 0 for numeric stability), and points must align so the first plotted X is the first real step delta.
 * uPlot also requires numeric X; after trim, length is n−1.
 */
function trimLeadingRowWhenXAxisIsDelta(aligned: uPlot.AlignedData, xUsesDelta: boolean): uPlot.AlignedData {
    if (!xUsesDelta) {
        return aligned;
    }
    if (!Array.isArray(aligned) || aligned.length === 0) {
        return aligned;
    }
    return aligned.map(s => (Array.isArray(s) ? s.slice(1) : s)) as uPlot.AlignedData;
}

/** True when the X series uses built-in delta/diff (first chart row is trimmed for uPlot). */
export function chartXUsesDeltaTrim(settings: {
    x: string;
    plotComputedColumns?: Readonly<Record<string, PlotComputedColumnDef>>;
}): boolean {
    const def = settings.plotComputedColumns?.[settings.x];
    return isPlotSeriesDiffLike(def?.transform);
}

const _plotComputedFnCache = new Map<string, (params: unknown) => unknown>();

function getCompiledPlotComputed(expr: string): (params: unknown) => unknown {
    let fn = _plotComputedFnCache.get(expr);
    if (!fn) {
        fn = new Function('params', 'return (' + expr + ')') as (params: unknown) => unknown;
        _plotComputedFnCache.set(expr, fn);
    }
    return fn;
}

function coercePlotComputedScalar(v: unknown): number | null {
    if (v === null || v === undefined) {
        return null;
    }
    if (typeof v === 'number') {
        return isNaN(v) ? null : v;
    }
    const n = Number(v);
    return isNaN(n) ? null : n;
}

/**
 * Fills {@link EnumeratedData.data} with one array per plot computed column (mutates enumData).
 * Evaluates columns in topological order: each column is fully materialized and post-`transform`ed
 * before later columns run, so `params.getValue` / `expr` dependencies see final series values.
 */
export function evaluateAndMergePlotComputedColumns(
    enumData: EnumeratedData,
    fileData: PlotFileData,
    settings: PlotSettings
): void {
    const comp = settings.plotComputedColumns;
    if (!comp || Object.keys(comp).length === 0) {
        return;
    }
    const order = topologicalSortPlotComputedKeys(comp);
    const rawKeys = collectRawColumnKeysForPlot(settings);
    const rowCount = plotFileRowCount(fileData);
    const buffers: Record<string, (number | null)[]> = {};
    for (const id of order) {
        buffers[id] = new Array(rowCount).fill(null);
    }
    const fns = new Map<string, (params: unknown) => unknown>();
    for (const id of order) {
        const def = comp[id];
        const ex = def.expr?.trim();
        if (ex) {
            // Restricted Mode: an `expr` is arbitrary JS run in the host. `source`/
            // `transform` columns are declarative and still work untrusted.
            assertExpressionsAllowed('plot computed column expressions');
            try {
                fns.set(id, getCompiledPlotComputed(ex));
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                throw new Error(`Invalid plot computed column "${id}": ${msg}`);
            }
        } else if (!def.source?.trim()) {
            throw new Error(`Plot computed column "${id}" requires expr or source`);
        }
    }
    for (let colIdx = 0; colIdx < order.length; colIdx++) {
        const id = order[colIdx];
        const def = comp[id];
        const ex = def.expr?.trim();
        for (let i = 0; i < rowCount; i++) {
            const rowObj: Record<string, number | null | undefined> = {};
            for (const k of rawKeys) {
                const col = enumData.data[k];
                rowObj[k] = col ? (col[i] as number | null) : null;
            }
            for (let j = 0; j < colIdx; j++) {
                const fid = order[j];
                const col = enumData.data[fid];
                rowObj[fid] = col ? (col[i] as number | null) : null;
            }
            const prevRaw: Record<string, number | null | undefined> = {};
            if (i > 0) {
                for (const k of rawKeys) {
                    const col = enumData.data[k];
                    prevRaw[k] = col ? (col[i - 1] as number | null) : null;
                }
            }
            const getValue = (name: string): number | null | undefined => {
                if (Object.prototype.hasOwnProperty.call(rowObj, name)) {
                    return rowObj[name] as number | null | undefined;
                }
                const col = enumData.data[name];
                return col ? (col[i] as number | null) : undefined;
            };
            let slot: number | null;
            if (ex) {
                const fn = fns.get(id)!;
                let v: unknown;
                try {
                    v = fn({
                        data: rowObj,
                        rowIndex: i,
                        getValue,
                        prev: prevRaw
                    });
                } catch (e) {
                    console.warn(`Plot computed "${id}" row ${i}:`, e);
                    v = null;
                }
                slot = coercePlotComputedScalar(v);
            } else {
                const src = def.source!.trim();
                const gv = getValue(src);
                slot = coercePlotComputedScalar(gv);
            }
            buffers[id][i] = slot;
        }
        buffers[id] = applyPlotComputedSeriesTransform(buffers[id], def.transform);
        enumData.data[id] = buffers[id];
    }
}

/**
 * Represents the settings for creating a plot.
 */
export class PlotSettings {

    public readonly title: string;
    public readonly tooltip: vscode.MarkdownString;
    public readonly json: string;

    constructor(
        public readonly x: string,
        public readonly y: Array<string>,
        public readonly opts?: uPlot.Options,
        public readonly subplots?: SubplotLayout,
        public readonly subplotGroups?: string[][],
        /** When set with 2+ absolute file paths, these settings describe a multi-file overlay (not a single-file plot). */
        public readonly overlayFiles?: string[],
        public readonly plotComputedColumns?: Readonly<Record<string, PlotComputedColumnDef>>,
        /**
         * Prefix for synthetic series ids in x/y and plotComputedColumns keys.
         * Default {@link PLOT_COMPUTED_ID_PREFIX}; override per plot or via `vsplotter.plotComputedColumnPrefix`.
         */
        public readonly plotComputedColumnPrefix: string = PLOT_COMPUTED_ID_PREFIX,
        /** Multi-file overlay only: {@link OVERLAY_ALIGN_INDEX} vs {@link OVERLAY_ALIGN_INTERPOLATE} (default when omitted). */
        public readonly overlayAlignMode?: OverlayAlignMode,
        /**
         * When true, these settings describe a reusable multi-file overlay (Saved Plot Settings) without absolute paths.
         * Concrete overlays use {@link overlayFiles} with 2+ paths instead.
         */
        public readonly overlayTemplate = false,
        /** How to interpret the X column: auto follows {@link UserSettings.datetimeColumnsEnabled}. */
        public readonly xColumnType: XColumnType = 'auto',
        /** Optional strptime-style hint when datetime auto-detect is ambiguous. */
        public readonly datetimeFormat?: string,
        /** Display timezone for time-axis labels (values stored as UTC epoch seconds). */
        public readonly datetimeTimezone: DatetimeTimezone = 'utc',
        /**
         * Optional integer → string maps for X/Y columns (sparse codes kept as numeric data).
         * See {@link PlotEnumMap}.
         */
        public readonly enumMap?: PlotEnumMap,
        /** Optional chart decorations (limits, sigma bands, reference lines, annotations). */
        public readonly decor?: PlotDecorConfig
    ) {
        this.x = x;
        this.y = Array.isArray(y) ? y : [y];
        this.opts = opts;
        this.subplots = subplots;
        this.subplotGroups = subplotGroups;
        this.plotComputedColumnPrefix = resolvePlotComputedColumnPrefix(plotComputedColumnPrefix, null);
        const pfx = this.plotComputedColumnPrefix;

        // Extract labels from opts.series if provided (for custom display names).
        // Index each Y column with series[i+1]; do not use slice(1).map alone — after adding a Y column,
        // opts.series is often shorter than y.length and the array is still truthy, which broke titles.
        const xLabel =
            (opts?.series?.[0] as any)?.label || plotComputedColumnDisplayLabel(this.x, pfx);
        const yLabels = this.y.map((col, i) => {
            const ser = opts?.series?.[i + 1] as { label?: string } | undefined;
            if (ser && typeof ser === 'object' && !Array.isArray(ser)) {
                const lab = ser.label;
                // Exclude undefined/null: String(undefined) is "undefined" (non-empty) and would poison auto-titles.
                if (lab !== undefined && lab !== null && String(lab).length > 0) {
                    return String(lab);
                }
            }
            return plotComputedColumnDisplayLabel(col, pfx);
        });
        
        if (this.x === ROW_NUM_NAME) {
            this.title = opts?.title || `${yLabels.join(', ')}`;
        } else {
            this.title = opts?.title || `${yLabels.join(', ')} vs ${xLabel}`;
        }
        let workspaceOverlayDefault: OverlayAlignMode = OVERLAY_ALIGN_INTERPOLATE;
        const overlayWorkflow = PlotSettings.isOverlay(this) || this.overlayTemplate;
        if (overlayWorkflow) {
            try {
                const vsc = require('vscode');
                const raw = vsc.workspace.getConfiguration('vsplotter').get('defaultOverlayAlignMode');
                if (raw === OVERLAY_ALIGN_INDEX) {
                    workspaceOverlayDefault = OVERLAY_ALIGN_INDEX;
                }
            } catch {
                /* non-VS Code test host */
            }
        }
        const resolvedOverlayAlign = overlayWorkflow
            ? resolveOverlayAlignMode({ overlayAlignMode: this.overlayAlignMode }, workspaceOverlayDefault)
            : OVERLAY_ALIGN_INTERPOLATE;
        const alignHint =
            overlayWorkflow && resolvedOverlayAlign === OVERLAY_ALIGN_INDEX
                ? `**Overlay align:** row index (first file’s X)  
`
                : overlayWorkflow
                  ? `**Overlay align:** interpolate to common numeric X  
`
                  : '';
        const overlayHint = PlotSettings.isOverlay(this)
            ? `**Files:** ${this.overlayFiles!.length} overlaid  
${alignHint}`
            : this.overlayTemplate
              ? `**Multi-file overlay template** (choose files when opening)  
${alignHint}`
              : '';
        this.tooltip = new vscode.MarkdownString(`${overlayHint}**X-Axis:** ${xLabel}  
                                                  **Y-Axis:** ${yLabels.join(', ')}`);
        this.json = JSON.stringify(this.toJSON());
    }

    /**
     * True if these settings describe a saved multi-file overlay (2+ paths in {@link overlayFiles}).
     */
    static isOverlay(settings: { overlayFiles?: string[] } | undefined): boolean {
        return Array.isArray(settings?.overlayFiles) && settings!.overlayFiles!.length >= 2;
    }

    /** True for Saved Plot Settings entries: overlay layout without concrete {@link overlayFiles}. */
    static isOverlayTemplate(settings: { overlayTemplate?: boolean } | undefined): boolean {
        return settings?.overlayTemplate === true;
    }

    /** Multi-file overlay in any form (concrete paths or reusable template). */
    static isOverlayWorkflow(
        settings: { overlayFiles?: string[]; overlayTemplate?: boolean } | undefined
    ): boolean {
        return PlotSettings.isOverlay(settings) || PlotSettings.isOverlayTemplate(settings);
    }

    /**
     * Strip absolute paths and mark as {@link overlayTemplate} for the Saved Plot Settings tree / shared JSON.
     */
    static asOverlayTemplate(settings: PlotSettings): PlotSettings {
        if (settings.overlayTemplate && !PlotSettings.isOverlay(settings)) {
            return settings;
        }
        const j = settings.toJSON();
        delete j.overlayFiles;
        j.overlayTemplate = true;
        return PlotSettings.fromJSON(j);
    }

    /**
     * Checks if the current PlotSettings are applicable to the given data.
     * @param data - The PlotFileData to check against
     * @returns true if the x-axis and all y-axis columns are present in the data, false otherwise
     */
    public appliesTo(data: PlotFileData): boolean {
        if (PlotSettings.isOverlay(this)) {
            return false;
        }
        const headers = data.headers;
        const rawNeeded = collectRawColumnKeysForPlot(this);
        for (const col of rawNeeded) {
            if (col === ROW_NUM_NAME) {
                continue;
            }
            if (headers.includes(col)) {
                continue;
            }
            const derived = parseGridDerivedColumnName(col);
            if (derived) {
                if (derived.source === ROW_NUM_NAME) {
                    continue;
                }
                if (headers.includes(derived.source)) {
                    continue;
                }
            }
            return false;
        }
        const pc = this.plotComputedColumns;
        const pfx = this.plotComputedColumnPrefix;
        if (pc) {
            const pkeys = new Set(Object.keys(pc));
            if (isPlotComputedColumnId(this.x, pfx) && !pkeys.has(this.x)) {
                return false;
            }
            for (const yc of this.y) {
                if (isPlotComputedColumnId(yc, pfx) && !pkeys.has(yc)) {
                    return false;
                }
            }
        }
        return true;
    }
    
    /**
     * Validates if the given settings object is a valid PlotSettings instance.
     * @param settings - The settings object to validate
     * @returns true if settings is defined, has a string 'x' property, and an array 'y' property; false otherwise
     */
    static isValid(settings: PlotSettings | undefined | any): boolean {
        if (!settings || typeof settings.x !== 'string' || !Array.isArray(settings.y)) {
            return false;
        }
        if (settings.overlayTemplate === true) {
            if (PlotSettings.isOverlay(settings)) {
                return false;
            }
            if (
                settings.overlayFiles !== undefined &&
                Array.isArray(settings.overlayFiles) &&
                settings.overlayFiles.length > 0
            ) {
                return false;
            }
        }
        if (settings.overlayFiles !== undefined) {
            if (!Array.isArray(settings.overlayFiles) || settings.overlayFiles.length < 2) {
                return false;
            }
            if (!settings.overlayFiles.every((f: unknown) => typeof f === 'string')) {
                return false;
            }
        }
        if (
            settings.overlayAlignMode !== undefined &&
            settings.overlayAlignMode !== OVERLAY_ALIGN_INDEX &&
            settings.overlayAlignMode !== OVERLAY_ALIGN_INTERPOLATE
        ) {
            return false;
        }
        const rawPfx = settings.plotComputedColumnPrefix;
        if (rawPfx !== undefined) {
            if (typeof rawPfx !== 'string' || rawPfx.trim().length === 0) {
                return false;
            }
        }
        const pfx = resolvePlotComputedColumnPrefix(rawPfx, getDefaultPlotComputedPrefixFromWorkspace());
        if (typeof pfx !== 'string' || pfx.trim().length === 0) {
            return false;
        }
        const pc = settings.plotComputedColumns;
        if (pc !== undefined) {
            if (typeof pc !== 'object' || pc === null || Array.isArray(pc)) {
                return false;
            }
            for (const [k, v] of Object.entries(pc)) {
                if (!isPlotComputedColumnId(k, pfx)) {
                    return false;
                }
                if (!v || typeof v !== 'object' || Array.isArray(v)) {
                    return false;
                }
                const def = v as PlotComputedColumnDef;
                const hasExpr = typeof def.expr === 'string' && def.expr.trim().length > 0;
                const hasSource = typeof def.source === 'string' && def.source.trim().length > 0;
                if (!hasExpr && !hasSource) {
                    return false;
                }
                if (hasExpr && hasSource) {
                    return false;
                }
                if (
                    def.dependsOn !== undefined &&
                    (!Array.isArray(def.dependsOn) || !def.dependsOn.every(d => typeof d === 'string'))
                ) {
                    return false;
                }
                const tr = def.transform;
                if (tr !== undefined && !isAllowedPlotSeriesTransform(tr)) {
                    return false;
                }
            }
            const pkeys = new Set(Object.keys(pc));
            if (isPlotComputedColumnId(settings.x, pfx) && !pkeys.has(settings.x)) {
                return false;
            }
            for (const yc of settings.y) {
                if (isPlotComputedColumnId(yc, pfx) && !pkeys.has(yc)) {
                    return false;
                }
            }
        }
        if (settings.enumMap !== undefined && !isValidPlotEnumMap(settings.enumMap)) {
            return false;
        }
        if (settings.decor !== undefined && !isValidPlotDecorConfig(settings.decor)) {
            return false;
        }
        return true;
    }

    /**
     * Custom JSON serialization method that only serializes constructor parameters.
     * This ensures that when the object is deserialized, it can be properly reconstructed.
     * @returns A plain object containing only the constructor parameters
     */
    toJSON(): {
        x: string;
        y: string[];
        opts?: uPlot.Options;
        subplots?: SubplotLayout;
        subplotGroups?: string[][];
        overlayFiles?: string[];
        plotComputedColumns?: Record<string, PlotComputedColumnDef>;
        plotComputedColumnPrefix?: string;
        overlayAlignMode?: OverlayAlignMode;
        overlayTemplate?: boolean;
        xColumnType?: XColumnType;
        datetimeFormat?: string;
        datetimeTimezone?: DatetimeTimezone;
        enumMap?: PlotEnumMap;
        decor?: PlotDecorConfig;
    } {
        const result: {
            x: string;
            y: string[];
            opts?: uPlot.Options;
            subplots?: SubplotLayout;
            subplotGroups?: string[][];
            overlayFiles?: string[];
            plotComputedColumns?: Record<string, PlotComputedColumnDef>;
            plotComputedColumnPrefix?: string;
            overlayAlignMode?: OverlayAlignMode;
            overlayTemplate?: boolean;
            xColumnType?: XColumnType;
            datetimeFormat?: string;
            datetimeTimezone?: DatetimeTimezone;
            enumMap?: PlotEnumMap;
            decor?: PlotDecorConfig;
        } = {
            x: this.x,
            y: this.y
        };
        if (this.opts) {
            result.opts = this.opts;
        }
        if (this.subplots !== undefined) {
            result.subplots = this.subplots;
        }
        if (this.subplotGroups && this.subplotGroups.length > 0) {
            result.subplotGroups = this.subplotGroups;
        }
        if (this.overlayFiles && this.overlayFiles.length > 0) {
            result.overlayFiles = this.overlayFiles;
        }
        if (this.plotComputedColumns && Object.keys(this.plotComputedColumns).length > 0) {
            result.plotComputedColumns = { ...this.plotComputedColumns };
        }
        if (this.plotComputedColumnPrefix !== PLOT_COMPUTED_ID_PREFIX) {
            result.plotComputedColumnPrefix = this.plotComputedColumnPrefix;
        }
        if (
            (PlotSettings.isOverlay(this) || this.overlayTemplate) &&
            this.overlayAlignMode !== undefined
        ) {
            result.overlayAlignMode = this.overlayAlignMode;
        }
        if (this.overlayTemplate) {
            result.overlayTemplate = true;
        }
        if (this.xColumnType !== 'auto') {
            result.xColumnType = this.xColumnType;
        }
        if (this.datetimeFormat) {
            result.datetimeFormat = this.datetimeFormat;
        }
        if (this.datetimeTimezone !== 'utc') {
            result.datetimeTimezone = this.datetimeTimezone;
        }
        if (this.enumMap && Object.keys(this.enumMap).length > 0) {
            result.enumMap = JSON.parse(JSON.stringify(this.enumMap)) as PlotEnumMap;
        }
        if (this.decor && Object.keys(this.decor).length > 0) {
            result.decor = JSON.parse(JSON.stringify(this.decor)) as PlotDecorConfig;
        }
        return result;
    }

    /**
     * Rebuild from {@link PlotSettings.toJSON} output or the same plain-object shape in `.vscode/vsplotter.json`.
     * Prefer this over calling `new PlotSettings(...)` with a subset of fields so `subplots` / `subplotGroups` are not dropped.
     */
    static fromJSON(obj: {
        x: string;
        y: string[];
        opts?: uPlot.Options;
        subplots?: SubplotLayout;
        subplotGroups?: string[][];
        overlayFiles?: string[];
        plotComputedColumns?: Record<string, PlotComputedColumnDef>;
        plotComputedColumnPrefix?: string;
        overlayAlignMode?: OverlayAlignMode;
        overlayTemplate?: boolean;
        xColumnType?: XColumnType;
        datetimeFormat?: string;
        datetimeTimezone?: DatetimeTimezone;
        enumMap?: PlotEnumMap;
        decor?: PlotDecorConfig;
    }): PlotSettings {
        const wf = getDefaultPlotComputedPrefixFromWorkspace();
        const prefix = resolvePlotComputedColumnPrefix(obj.plotComputedColumnPrefix, wf);
        const align =
            obj.overlayAlignMode === OVERLAY_ALIGN_INDEX || obj.overlayAlignMode === OVERLAY_ALIGN_INTERPOLATE
                ? obj.overlayAlignMode
                : undefined;
        const xColType: XColumnType =
            obj.xColumnType === 'datetime' ||
            obj.xColumnType === 'text' ||
            obj.xColumnType === 'number'
                ? obj.xColumnType
                : 'auto';
        const tz: DatetimeTimezone = obj.datetimeTimezone === 'local' ? 'local' : 'utc';
        const enumMap = isValidPlotEnumMap(obj.enumMap) ? obj.enumMap : undefined;
        const decor = obj.decor !== undefined ? (obj.decor as PlotDecorConfig) : undefined;
        return new PlotSettings(
            obj.x,
            obj.y,
            obj.opts,
            obj.subplots,
            obj.subplotGroups,
            obj.overlayFiles,
            obj.plotComputedColumns,
            prefix,
            align,
            obj.overlayTemplate === true,
            xColType,
            obj.datetimeFormat,
            tz,
            enumMap,
            decor
        );
    }
};

/** True when saved settings never carried uPlot `opts` (or only an empty object). Most plots omit it. */
export function isEffectivelyEmptyPlotOpts(opts: uPlot.Options | undefined | null): boolean {
    if (opts === undefined || opts === null) {
        return true;
    }
    if (typeof opts !== 'object' || Array.isArray(opts)) {
        return true;
    }
    return Object.keys(opts as object).length === 0;
}

/**
 * Default chart title for multi-file overlay plots (see {@link createOverlayPlotInfo}).
 * When `xColumn` is {@link ROW_NUM_NAME}, omits the `vs …` suffix like {@link PlotSettings} auto-titles.
 */
export function overlayAutoTitle(
    xColumn: string,
    yColumns: string[],
    plotComputedPrefix: string = PLOT_COMPUTED_ID_PREFIX
): string {
    const p = plotComputedPrefix ?? PLOT_COMPUTED_ID_PREFIX;
    const yPart = yColumns.map(c => plotComputedColumnDisplayLabel(c, p)).join(', ');
    if (xColumn === ROW_NUM_NAME || xColumn === undefined || xColumn === null || xColumn === '') {
        return `Overlay: ${yPart}`;
    }
    return `Overlay: ${yPart} vs ${plotComputedColumnDisplayLabel(xColumn, p)}`;
}

/**
 * When overlay X/Y columns change, refresh `opts.title` only if it was left blank or still matches
 * the auto title for the **previous** columns (user customization is preserved).
 */
function refreshOverlayTitleIfDefaultForColumnChange(
    previous: PlotSettings,
    next: PlotSettings,
    opts: uPlot.Options
): void {
    if (!PlotSettings.isOverlay(next) && !next.overlayTemplate) {
        return;
    }
    const pfx = next.plotComputedColumnPrefix;
    const prevAuto = overlayAutoTitle(previous.x, previous.y, pfx);
    const t = opts.title;
    if (t === undefined || t === null) {
        opts.title = overlayAutoTitle(next.x, next.y, pfx);
        return;
    }
    if (typeof t === 'string') {
        if (t.trim() === '') {
            opts.title = overlayAutoTitle(next.x, next.y, pfx);
            return;
        }
        if (t === prevAuto) {
            opts.title = overlayAutoTitle(next.x, next.y, pfx);
        }
    }
}

function stripSeriesAxesScalesFromOpts(opts: uPlot.Options): uPlot.Options | undefined {
    const o = { ...opts } as Record<string, unknown>;
    delete o.series;
    delete o.axes;
    delete o.scales;
    const keys = Object.keys(o);
    if (keys.length === 0) {
        return undefined;
    }
    return o as unknown as uPlot.Options;
}

/** Columns a decoration `column` field may resolve against after a settings save. */
function plotDecorResolvableColumns(settings: PlotSettings): Set<string> {
    const cols = new Set<string>([settings.x, ...settings.y]);
    if (settings.plotComputedColumns) {
        for (const k of Object.keys(settings.plotComputedColumns)) {
            cols.add(k);
        }
    }
    return cols;
}

/**
 * When X/Y columns change, drop {@link uPlot.Options.axes} and {@link uPlot.Options.scales} so
 * {@link toPlotOptions} rebuilds them (stale axis count, scale keys, and labels otherwise break the chart).
 * Rebuild {@link uPlot.Options.series} by matching Y column names so stroke/fill/width follow renamed
 * columns; omit `label` and `scale` so legend and scales stay in sync with the new layout.
 *
 * If the **previous** settings had no `opts`, skip series remapping — there was nothing to preserve;
 * only strip any stray `series` / `axes` / `scales` from the incoming draft.
 */
export function realignPlotSettingsAfterColumnChange(previous: PlotSettings, next: PlotSettings): PlotSettings {
    const sameY =
        previous.y.length === next.y.length && previous.y.every((v, i) => v === next.y[i]);
    if (previous.x === next.x && sameY) {
        return next;
    }

    let subplotGroups = next.subplotGroups;
    if (subplotGroups && subplotGroups.length > 0) {
        const yset = new Set(next.y);
        const pruned = subplotGroups.map(g => g.filter(c => yset.has(c))).filter(g => g.length > 0);
        const covered = new Set(pruned.flat());
        const allCovered = next.y.every(c => covered.has(c));
        subplotGroups = allCovered && pruned.length > 0 ? pruned : undefined;
    }

    if (isEffectivelyEmptyPlotOpts(previous.opts)) {
        let optsOut =
            next.opts && !isEffectivelyEmptyPlotOpts(next.opts)
                ? stripSeriesAxesScalesFromOpts({ ...next.opts } as uPlot.Options)
                : undefined;
        if (optsOut && (PlotSettings.isOverlay(next) || next.overlayTemplate)) {
            refreshOverlayTitleIfDefaultForColumnChange(previous, next, optsOut);
            if (isEffectivelyEmptyPlotOpts(optsOut)) {
                optsOut = undefined;
            }
        }
        return new PlotSettings(
            next.x,
            next.y,
            optsOut,
            next.subplots,
            subplotGroups,
            next.overlayFiles,
            next.plotComputedColumns,
            next.plotComputedColumnPrefix,
            next.overlayAlignMode,
            next.overlayTemplate,
            next.xColumnType,
            next.datetimeFormat,
            next.datetimeTimezone,
            next.enumMap,
            prunePlotDecorForColumns(next.decor, plotDecorResolvableColumns(next))
        );
    }

    const opts = next.opts ? ({ ...next.opts } as uPlot.Options) : undefined;
    if (opts) {
        delete opts.axes;
        delete opts.scales;

        const prevStyleByCol = new Map<string, uPlot.Series>();
        const prevSeriesArr = previous.opts?.series;
        if (prevSeriesArr && previous.y.length > 0) {
            previous.y.forEach((col, i) => {
                const ent = prevSeriesArr[i + 1];
                if (ent && typeof ent === 'object' && !Array.isArray(ent)) {
                    prevStyleByCol.set(col, ent as uPlot.Series);
                }
            });
        }
        const newSeries: uPlot.Series[] = [];
        const next0 = next.opts?.series?.[0];
        const prev0 = previous.opts?.series?.[0];
        const s0src =
            next0 && typeof next0 === 'object' && !Array.isArray(next0)
                ? next0
                : prev0 && typeof prev0 === 'object' && !Array.isArray(prev0)
                  ? prev0
                  : null;
        const xSeriesEntry = s0src ? ({ ...s0src } as uPlot.Series) : ({} as uPlot.Series);
        // Stale X display label (e.g. grid header) must not override the new X column in toPlotOptions / tab title.
        if (previous.x !== next.x) {
            delete (xSeriesEntry as { label?: string }).label;
        }
        newSeries.push(xSeriesEntry);
        for (const col of next.y) {
            const oldEntry = prevStyleByCol.get(col);
            if (oldEntry && typeof oldEntry === 'object' && !Array.isArray(oldEntry)) {
                const copy = { ...(oldEntry as object) } as Record<string, unknown>;
                delete copy.label;
                delete copy.scale;
                newSeries.push(copy as uPlot.Series);
            } else {
                newSeries.push({} as uPlot.Series);
            }
        }
        opts.series = newSeries;
    }

    if (opts && (PlotSettings.isOverlay(next) || next.overlayTemplate)) {
        refreshOverlayTitleIfDefaultForColumnChange(previous, next, opts);
    }

    return new PlotSettings(
        next.x,
        next.y,
        opts,
        next.subplots,
        subplotGroups,
        next.overlayFiles,
        next.plotComputedColumns,
        next.plotComputedColumnPrefix,
        next.overlayAlignMode,
        next.overlayTemplate,
        next.xColumnType,
        next.datetimeFormat,
        next.datetimeTimezone,
        next.enumMap,
        prunePlotDecorForColumns(next.decor, plotDecorResolvableColumns(next))
    );
}

/** Editable `PlotSettings.toJSON()` draft used by Edit Plot Settings. */
export type PlotSettingsDraft = ReturnType<PlotSettings['toJSON']>;

/**
 * Copy `settings.toJSON()` onto an in-place draft, including `decor` / `enumMap`.
 * Used after {@link realignPlotSettingsAfterColumnChange} so an X/Y edit keeps
 * surviving decorations and drops stale `column` targets.
 */
export function writePlotSettingsDraft(draft: PlotSettingsDraft, settings: PlotSettings): void {
    const j = settings.toJSON();
    draft.x = j.x;
    draft.y = j.y;
    draft.opts = j.opts;
    draft.subplots = j.subplots;
    draft.subplotGroups = j.subplotGroups;
    draft.overlayFiles = j.overlayFiles;
    draft.overlayAlignMode = j.overlayAlignMode;
    draft.plotComputedColumns = j.plotComputedColumns;
    draft.plotComputedColumnPrefix = j.plotComputedColumnPrefix;
    if (j.overlayTemplate) {
        draft.overlayTemplate = true;
    } else {
        delete draft.overlayTemplate;
    }
    if (j.xColumnType && j.xColumnType !== 'auto') {
        draft.xColumnType = j.xColumnType;
    } else {
        delete draft.xColumnType;
    }
    draft.datetimeFormat = j.datetimeFormat;
    if (!j.datetimeFormat) {
        delete draft.datetimeFormat;
    }
    if (j.datetimeTimezone && j.datetimeTimezone !== 'utc') {
        draft.datetimeTimezone = j.datetimeTimezone;
    } else {
        delete draft.datetimeTimezone;
    }
    if (j.enumMap) {
        draft.enumMap = j.enumMap;
    } else {
        delete draft.enumMap;
    }
    if (j.decor) {
        draft.decor = j.decor;
    } else {
        delete draft.decor;
    }
}

/**
 * Contains configuration for a single subplot.
 */
export type SubplotConfig = {
    data: uPlot.AlignedData;
    opts: uPlot.Options;
    yAxisName: string;
    /** Y column names drawn in this panel (subplot decoration routing). */
    yColumns?: string[];
    /** Set when this subplot has exactly one enumerated Y column (legacy / convenience). */
    enumAxisConfig?: EnumAxisConfig;
    /** All enumerated Y columns in this subplot (e.g. grouped panel with multiple enum series). */
    enumAxisConfigs?: EnumAxisConfig[];
};

/**
 * Contains metadata for configuring enumerated axes
 */
export type EnumAxisConfig = {
    axisName: string;
    labels: string[];
    size: number;
    range: [number, number];
    /** Legacy sparse integral map; new enumMap path dense-remaps and uses labels[index] only. */
    valueLabels?: Record<string, string>;
    defaultLabel?: string;
};

/** True when `v` is a valid {@link PlotEnumColumnMap}. */
export function isValidPlotEnumColumnMap(v: unknown): v is PlotEnumColumnMap {
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
        return false;
    }
    const obj = v as Record<string, unknown>;
    if (!obj.values || typeof obj.values !== 'object' || Array.isArray(obj.values)) {
        return false;
    }
    const entries = Object.entries(obj.values as Record<string, unknown>);
    if (entries.length === 0) {
        return false;
    }
    for (const [k, label] of entries) {
        if (typeof k !== 'string' || typeof label !== 'string') {
            return false;
        }
    }
    if (obj.default !== undefined && typeof obj.default !== 'string') {
        return false;
    }
    return true;
}

/** True when `v` is a valid non-empty {@link PlotEnumMap}. */
export function isValidPlotEnumMap(v: unknown): v is PlotEnumMap {
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
        return false;
    }
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length === 0) {
        return false;
    }
    for (const [col, map] of entries) {
        if (typeof col !== 'string' || !col.length || !isValidPlotEnumColumnMap(map)) {
            return false;
        }
    }
    return true;
}

/**
 * Tick / legend label for an enum axis value.
 * Dense enums (string auto-enum and enumMap after remap) use {@link EnumAxisConfig.labels}[index].
 * Legacy sparse configs may still carry {@link EnumAxisConfig.valueLabels}.
 */
export function enumTickLabelFromConfig(
    config: Pick<EnumAxisConfig, 'labels' | 'valueLabels' | 'defaultLabel'>,
    v: unknown
): string {
    if (v === null || v === undefined) {
        return '';
    }
    const num = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(num)) {
        return '';
    }
    if (config.valueLabels) {
        const key = String(Math.trunc(num));
        if (Object.prototype.hasOwnProperty.call(config.valueLabels, key)) {
            return config.valueLabels[key];
        }
        return config.defaultLabel !== null && config.defaultLabel !== undefined ? config.defaultLabel : key;
    }
    const i = Math.round(num);
    const label = config.labels[i];
    return label !== null && label !== undefined && label !== '' ? label : '';
}

/** Finite min/max for a series; degenerate → `[min, min+1]` or `[0,1]` when empty. */
export function numericRangeForEnumSeries(series: Array<number | null | undefined>): [number, number] {
    let min = Infinity;
    let max = -Infinity;
    for (const v of series) {
        if (typeof v === 'number' && Number.isFinite(v)) {
            if (v < min) {
                min = v;
            }
            if (v > max) {
                max = v;
            }
        }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return [0, 1];
    }
    if (min === max) {
        return [min, min + 1];
    }
    return [min, max];
}

/**
 * Sorted finite integral codes from an {@link PlotEnumColumnMap} / valueLabels map
 * (declaration order for dense remap).
 */
export function enumMapKnownCodes(
    values: Record<string, string> | undefined | null
): number[] {
    if (!values || typeof values !== 'object') {
        return [];
    }
    const codes: number[] = [];
    for (const k of Object.keys(values)) {
        const n = Number(k);
        if (Number.isFinite(n)) {
            codes.push(Math.trunc(n));
        }
    }
    codes.sort((a, b) => a - b);
    return codes;
}

/**
 * Dense scale range for an enumMap column after remap: `0…n-1` for known codes
 * (+ optional `default` as the last index).
 */
export function rangeForPlotEnumMapColumn(
    colMap: PlotEnumColumnMap,
    _series?: Array<number | null | undefined>
): [number, number] {
    const known = enumMapKnownCodes(colMap.values);
    let n = known.length;
    if (colMap.default !== undefined) {
        n += 1;
    }
    return [0, Math.max(1, n - 1)];
}

/**
 * For columns in {@link PlotSettings.enumMap}, coerce codes and **dense-remap** to
 * `0…n-1` like string enumerations so axis ticks are unique and evenly spaced.
 * Known codes keep declaration order by numeric key; optional `default` is the last label
 * for unmapped values. JSON still declares sparse codes → labels.
 */
export function applyPlotEnumMapToEnumeratedData(
    enumData: EnumeratedData,
    fileData: PlotFileData,
    settings: PlotSettings
): void {
    const map = settings.enumMap;
    if (!map) {
        return;
    }
    const plotKeys = new Set([settings.x, ...settings.y]);
    for (const [col, colMap] of Object.entries(map)) {
        if (!plotKeys.has(col) || !isValidPlotEnumColumnMap(colMap)) {
            continue;
        }
        const known = enumMapKnownCodes(colMap.values);
        const codeToIdx = new Map<number, number>();
        const labels: string[] = [];
        for (let i = 0; i < known.length; i++) {
            const code = known[i];
            codeToIdx.set(code, i);
            labels.push(colMap.values[String(code)]);
        }
        let defaultIdx: number | undefined;
        if (colMap.default !== undefined) {
            defaultIdx = labels.length;
            labels.push(colMap.default);
        }

        const n = fileData.rowData.length;
        const series: Array<number | null> = new Array(n);
        let anyFromRows = false;
        for (let i = 0; i < n; i++) {
            const raw = fileData.rowData[i]?.[col];
            if (raw === null || raw === undefined || raw === '') {
                series[i] = null;
                continue;
            }
            anyFromRows = true;
            const num = typeof raw === 'number' ? raw : Number(raw);
            if (!Number.isFinite(num)) {
                series[i] = null;
                continue;
            }
            const code = Math.trunc(num);
            if (codeToIdx.has(code)) {
                series[i] = codeToIdx.get(code)!;
            } else if (defaultIdx !== undefined) {
                series[i] = defaultIdx;
            } else {
                series[i] = null;
            }
        }
        if (!anyFromRows && enumData.data[col]) {
            const prev = enumData.data[col];
            for (let i = 0; i < prev.length; i++) {
                const raw = prev[i];
                if (raw === null || raw === undefined) {
                    series[i] = null;
                } else {
                    const num = typeof raw === 'number' ? raw : Number(raw);
                    if (!Number.isFinite(num)) {
                        series[i] = null;
                    } else {
                        const code = Math.trunc(num);
                        if (codeToIdx.has(code)) {
                            series[i] = codeToIdx.get(code)!;
                        } else if (defaultIdx !== undefined) {
                            series[i] = defaultIdx;
                        } else {
                            series[i] = null;
                        }
                    }
                }
            }
        }
        enumData.data[col] = series;
        enumData.labels[col] = labels;
    }
}

/**
 * Build a dense {@link EnumAxisConfig} for an enumMap column (after dense remap).
 * No `valueLabels` — ticks use `labels[i]` like string enums.
 */
export function buildValueEnumAxisConfig(
    axisName: string,
    colMap: PlotEnumColumnMap,
    _series?: Array<number | null | undefined>
): EnumAxisConfig {
    const known = enumMapKnownCodes(colMap.values);
    const labels = known.map(c => colMap.values[String(c)]);
    if (colMap.default !== undefined) {
        labels.push(colMap.default);
    }
    const size = Math.max(40, ...labels.map(v => String(v).length * 10), 40);
    return {
        axisName,
        labels,
        size,
        range: [0, Math.max(1, labels.length - 1)]
    };
}

/**
 * Merge dense auto-enum configs with {@link PlotSettings.enumMap} configs (enumMap wins).
 * enumMap columns use the same dense label/range model as string enumerations.
 */
export function mergeEnumAxisConfigsWithPlotEnumMap(
    settings: PlotSettings,
    enumLabels: EnumMap,
    _seriesByColumn?: (col: string) => Array<number | null | undefined>
): { enumLabels: EnumMap; enumAxisConfigs: EnumAxisConfig[] } {
    const plotKeys = new Set([settings.x, ...settings.y]);
    const configs: EnumAxisConfig[] = [];
    const labelsOut: EnumMap = { ...enumLabels };

    if (settings.enumMap) {
        for (const [col, colMap] of Object.entries(settings.enumMap)) {
            if (!plotKeys.has(col) || !isValidPlotEnumColumnMap(colMap)) {
                continue;
            }
            // Prefer labels already written by applyPlotEnumMapToEnumeratedData.
            if (!labelsOut[col]?.length) {
                const known = enumMapKnownCodes(colMap.values);
                const labels = known.map(c => colMap.values[String(c)]);
                if (colMap.default !== undefined) {
                    labels.push(colMap.default);
                }
                labelsOut[col] = labels;
            }
            configs.push({
                axisName: col,
                labels: labelsOut[col],
                size: Math.max(40, ...labelsOut[col].map(v => String(v).length * 10)),
                range: [0, Math.max(1, labelsOut[col].length - 1)]
            });
        }
    }

    for (const [axisName, labels] of Object.entries(labelsOut)) {
        if (settings.enumMap && settings.enumMap[axisName]) {
            continue; // already added
        }
        if (!plotKeys.has(axisName) || !labels?.length) {
            continue;
        }
        configs.push({
            axisName,
            labels,
            size: Math.max(...labels.map(v => v.length * 10)),
            range: [0, Math.max(1, labels.length - 1)]
        });
    }

    return {
        enumLabels: labelsOut,
        enumAxisConfigs: configs
    };
}

/** After toPlotOptions, apply enum axis ranges onto `opts.scales` (dense enums). */
export function applyEnumAxisConfigRangesToScales(
    options: uPlot.Options,
    enumAxisConfigs: EnumAxisConfig[],
    xColumn?: string
): void {
    if (!options.scales) {
        options.scales = {} as any;
    }
    const scales = options.scales as ScalesConfig;
    for (const cfg of enumAxisConfigs) {
        const scaleKey = xColumn && cfg.axisName === xColumn ? 'x' : cfg.axisName;
        const prev = scales[scaleKey];
        const base =
            prev && typeof prev === 'object' && !Array.isArray(prev) ? { ...(prev as object) } : {};
        scales[scaleKey] = { ...base, range: cfg.range } as uPlot.Scale;
    }
}

/**
 * Contains all information required to pass to uPlot for rendering.
 */
export type PlotInfo = {
    data: uPlot.AlignedData;
    opts: uPlot.Options;
    settings: PlotSettings;
    enumLabels?: EnumMap;
    enumAxisConfigs?: EnumAxisConfig[];
    subplots?: SubplotConfig[];
    subplotLayout?: SubplotLayout;
    filenames?: string[];
    rowCount?: number;
    /** True when X is plotted on uPlot's time scale (Unix seconds). */
    xIsDatetime?: boolean;
    datetimeTimezone?: DatetimeTimezone;
    /** Computed decorations for `plot-decor.js` (absent when nothing to draw). */
    decor?: PlotDecorBundle;
    /** Host `rangeFrom` messages (also appended to `decor.warnings` for chart Settings). */
    rangeWarnings?: string[];
};

/** Prefix scopes so TreeItem.id values are unique across all sidebar sections. */
export const TreeIdScope = {
    Explorer: 'explorer',
    SavedPlots: 'saved-plots',
    Settings: 'settings',
    GridSettings: 'grid-settings',
    Dashboards: 'dashboards',
    Formats: 'formats',
} as const;

export type TreeIdScopeValue = typeof TreeIdScope[keyof typeof TreeIdScope];

/** Builds a VS Code–unique TreeItem.id for a plot tree node. */
export function buildPlotTreeItemId(
    idScope: TreeIdScopeValue | undefined,
    label: string,
    filename?: string,
    settings?: PlotSettings | GridSettings
): string | undefined {
    const prefix = idScope ? `${idScope}::` : '';
    if (filename && settings) {
        return `${prefix}${filename}::${settings.json}`;
    }
    if (filename) {
        return `${prefix}${filename}`;
    }
    if (settings) {
        return `${prefix}${settings.json}`;
    }
    if (idScope) {
        return `${prefix}${label}`;
    }
    return undefined;
}

/**
 * Represents an item in the plot tree view.
 * Can represent either a file or an individual plot within a file.
 */
export class PlotTreeItem extends vscode.TreeItem {
    public children: PlotTreeItem[];
    /** Dashboard definition when this node represents a dashboard under DashboardsRootItem. */
    public dashboardDef?: DashboardDef;
    /**
     * When a dashboard is nested under File Explorer, the bound CSV/data path.
     * Kept separate from {@link filename} so the item is not constructed as a file node
     * (which would start as a file node and steal click handling from `openDashboard`).
     */
    public dashboardSourceFile?: string;
    /** True when this node was created from `.vscode/vsplotter.json` auto-plot config. */
    public fromAutoConfig?: boolean;

    /**
     * Creates a new PlotTreeItem.
     * @param filename - The full path of the file associated with this item.
     * @param settings - Optional PlotSettings (omit for the root node of each file).
     */
    constructor(
        public readonly label: string,
        public readonly filename?: string,
        public readonly settings?: PlotSettings | GridSettings,
        idScope?: TreeIdScopeValue
    ) {
        super(label, (settings) ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed);
        const uri = (filename) ? vscode.Uri.file(filename) : undefined;
        if (settings && GridSettings.isValid(settings)) {
            this.iconPath = new vscode.ThemeIcon('table');
            this.contextValue = 'gridSettings';
            this.tooltip = settings.tooltip;
            this.command = {
                command: 'vsplotter.createAGGrid',
                title: 'Open Saved Grid',
                arguments: [uri, this.settings]
            };
        } else if (settings && 'x' in settings && 'y' in settings) {
            // This is a PlotSettings
            const plotSettings = settings as PlotSettings;
            if (PlotSettings.isOverlay(plotSettings)) {
                this.iconPath = new vscode.ThemeIcon('layers');
                this.contextValue = 'overlayPlot';
                applyPlotTreeSubplotPresentation(this, plotSettings);
                this.tooltip = plotSettings.tooltip;
                this.command = {
                    command: 'vsplotter.openOverlayPlot',
                    title: 'Open overlay plot',
                    arguments: [plotSettings]
                };
            } else if (PlotSettings.isOverlayTemplate(plotSettings)) {
                this.iconPath = new vscode.ThemeIcon('layers');
                this.contextValue = 'overlayPlot';
                applyPlotTreeSubplotPresentation(this, plotSettings);
                this.tooltip = plotSettings.tooltip;
                this.command = {
                    command: 'vsplotter.createNewChart',
                    title: 'Create overlay from saved settings',
                    arguments: [plotSettings]
                };
            } else {
                this.iconPath = new vscode.ThemeIcon('graph');
                this.contextValue = 'plot';
                applyPlotTreeSubplotPresentation(this, plotSettings);
                if (uri) {
                    this.tooltip = new vscode.MarkdownString(
                        `**Filename**: ${path.basename(uri.fsPath)}  
                         **X-Axis:** ${plotSettings.x}  
                         **Y-Axis:** ${plotSettings.y.join(', ')}`);
                    this.command = {
                        command: 'vsplotter.createChart',
                        title: 'Open Saved Plot',
                        arguments: [uri, this.settings]
                    };
                } else {
                    this.tooltip = plotSettings.tooltip;
                    this.command = {
                        command: 'vsplotter.createNewChart',
                        title: 'Create new plot from saved settings',
                        arguments: [this.settings]
                    };
                }
            }
        } else if (uri) {
            this.tooltip = filename;
            this.iconPath = new vscode.ThemeIcon('file-text');
            this.contextValue = 'file';
        } 
        this.filename = filename;
        this.settings = settings;
        this.children = [];

        // Stable id for VS Code to preserve expansion state across refreshes
        this.id = buildPlotTreeItemId(idScope, label, filename, settings);
    }

    /**
     * Adds a child item to this tree item.
     * @param child - The PlotTreeItem to add as a child.
     */
    addChild(child: PlotTreeItem) {
        this.children.push(child);
    }
};
/**
 * Special tree item for root of the Saved Plot settings
 */
export class SettingsRootItem extends PlotTreeItem {
    private _overlaysGroup: PlotTreeItem | undefined;

    constructor() {
        super("Saved Plot Settings");
        this.tooltip = "Common plot settings that can be shared between files";
        this.iconPath = new vscode.ThemeIcon('settings');
        this.contextValue = 'settingsRootItem';
    }

    /**
     * Clears all saved setting nodes and the Overlays group (used when deleting the settings root).
     */
    clearStructure(): void {
        this.children = [];
        this._overlaysGroup = undefined;
    }

    private ensureOverlaysGroup(): PlotTreeItem {
        if (!this._overlaysGroup) {
            const group = new PlotTreeItem('Overlays', undefined, undefined, TreeIdScope.Settings);
            group.tooltip = 'Multi-file overlay templates (pick files when opening)';
            group.iconPath = new vscode.ThemeIcon('layers');
            group.contextValue = 'savedOverlaysGroup';
            this._overlaysGroup = group;
            this.children.unshift(group);
        }
        return this._overlaysGroup;
    }

    /**
     * Adds an overlay template item under Saved Plot Settings → Overlays.
     */
    addOverlayTemplateItem(plotItem: PlotTreeItem): void {
        this.ensureOverlaysGroup().addChild(plotItem);
    }

    /**
     * Removes the overlay template that matches the given overlay / template plot settings.
     */
    removeOverlayTemplate(settings: PlotSettings): void {
        const templateJson = PlotSettings.asOverlayTemplate(settings).json;
        if (!this._overlaysGroup) {
            return;
        }
        const idx = this._overlaysGroup.children.findIndex(child => {
            const ps = child.settings as PlotSettings | undefined;
            return ps && PlotSettings.asOverlayTemplate(ps).json === templateJson;
        });
        if (idx === -1) {
            return;
        }
        this._overlaysGroup.children.splice(idx, 1);
        if (this._overlaysGroup.children.length === 0) {
            this.children = this.children.filter(c => c !== this._overlaysGroup);
            this._overlaysGroup = undefined;
        }
    }

    /**
     * Finds an existing overlay template tree item equivalent to {@link settings} (by template JSON).
     */
    findOverlayTemplateItem(settings: PlotSettings): PlotTreeItem | undefined {
        const templateJson = PlotSettings.asOverlayTemplate(settings).json;
        if (!this._overlaysGroup) {
            return undefined;
        }
        return this._overlaysGroup.children.find(child => {
            const ps = child.settings as PlotSettings | undefined;
            return ps && PlotSettings.asOverlayTemplate(ps).json === templateJson;
        });
    }

    /**
     * Finds a saved plot settings item by {@link PlotSettings.json} (direct children or under Overlays).
     */
    findPlotItemBySettingsJson(settingsJson: string): PlotTreeItem | undefined {
        for (const child of this.children) {
            if (child === this._overlaysGroup) {
                const inGroup = child.children.find(c => c.settings?.json === settingsJson);
                if (inGroup) {
                    return inGroup;
                }
            } else if (child.settings?.json === settingsJson) {
                return child;
            }
        }
        return undefined;
    }

    /**
     * Titles of non-overlay saved plot settings only (excludes overlay templates) for duplicate-name checks.
     */
    getNonOverlaySavedPlotSettingTitles(): string[] {
        const titles: string[] = [];
        for (const child of this.children) {
            if (child === this._overlaysGroup) {
                continue;
            }
            if (child.settings && 'x' in child.settings) {
                const plotSettings = child.settings as PlotSettings;
                titles.push(plotSettings.opts?.title || plotSettings.title);
            }
        }
        return titles;
    }

    /**
     * Updates a specific plot item by replacing it with new settings
     */
    updatePlotItem(oldPlotItem: PlotTreeItem, newSettings: PlotSettings): void {
        const plotIndex = this.children.findIndex(child => child === oldPlotItem);
        if (plotIndex !== -1) {
            const newPlotItem = new PlotTreeItem(newSettings.title, undefined, newSettings, TreeIdScope.Settings);
            newPlotItem.contextValue = oldPlotItem.contextValue;
            this.children[plotIndex] = newPlotItem;
            return;
        }
        if (this._overlaysGroup) {
            const overlayIdx = this._overlaysGroup.children.findIndex(child => child === oldPlotItem);
            if (overlayIdx !== -1) {
                const newPlotItem = new PlotTreeItem(newSettings.title, undefined, newSettings, TreeIdScope.Settings);
                newPlotItem.contextValue = oldPlotItem.contextValue;
                this._overlaysGroup.children[overlayIdx] = newPlotItem;
            }
        }
    }
}

/**
 * Special tree item for root of the Saved Grid Settings
 */
export class GridSettingsRootItem extends PlotTreeItem {
    constructor() {
        super("Saved Grid Settings");
        this.tooltip = "Common grid settings that can be shared between files";
        this.iconPath = new vscode.ThemeIcon('table');
        this.contextValue = 'gridSettingsRootItem';
    }
}

/**
 * Special tree item for root of Dashboards loaded from `__dashboards__`.
 */
export class DashboardsRootItem extends PlotTreeItem {
    constructor() {
        super("Dashboards");
        this.tooltip = "Dashboards defined under __dashboards__ in .vscode/vsplotter.json. Use + to create one from a template.";
        this.iconPath = new vscode.ThemeIcon('dashboard');
        this.contextValue = 'dashboardsRootItem';
    }

    /** Clears all dashboard leaf nodes (used when reloading config). */
    clearStructure(): void {
        this.children = [];
    }
}

/**
 * Special tree item for root of registered custom-format converters.
 *
 * Surfaces which `__formats__` / `vsplotter.formatHandlers` converters are
 * actually registered, so users can confirm a config took effect instead of
 * guessing from whether a converted file appeared in the explorer.
 */
export class FormatsRootItem extends PlotTreeItem {
    constructor() {
        super("Formats");
        this.tooltip = "Custom file-format converters: built-ins (e.g. Parquet), __formats__ in .vscode/vsplotter.json, and vsplotter.formatHandlers.";
        this.iconPath = new vscode.ThemeIcon('file-binary');
        this.contextValue = 'formatsRootItem';
    }

    /** Rebuilds the leaf nodes from the currently registered handlers. */
    rebuild(handlers: FormatHandler[]): void {
        this.children = [];
        const sorted = [...handlers].sort((a, b) => a.name.localeCompare(b.name));
        for (const handler of sorted) {
            this.children.push(createFormatHandlerTreeItem(handler));
        }
        if (this.children.length === 0) {
            const empty = new PlotTreeItem('No custom formats registered', undefined, undefined, TreeIdScope.Formats);
            empty.iconPath = new vscode.ThemeIcon('info');
            empty.contextValue = 'formatsEmpty';
            empty.collapsibleState = vscode.TreeItemCollapsibleState.None;
            empty.id = `${TreeIdScope.Formats}::__empty__`;
            empty.tooltip = new vscode.MarkdownString(
                'Built-in Parquet is enabled by default (`vsplotter.builtinFormats.parquet`). ' +
                'Declare more converters under `__formats__` in `.vscode/vsplotter.json` ' +
                'or via the `vsplotter.formatHandlers` setting. See `docs/custom-formats.md`.'
            );
            this.children.push(empty);
        }
    }
}

/**
 * Builds a tree leaf describing a single registered format handler.
 */
export function createFormatHandlerTreeItem(handler: FormatHandler): PlotTreeItem {
    const item = new PlotTreeItem(handler.name, undefined, undefined, TreeIdScope.Formats);
    item.description = handler.extensions.join(', ');
    item.contextValue = 'formatHandler';
    item.iconPath = new vscode.ThemeIcon('file-code');
    item.collapsibleState = vscode.TreeItemCollapsibleState.None;
    item.id = `${TreeIdScope.Formats}::${handler.name}::${handler.extensions.join(',')}`;

    const source = handler.fromBuiltin
        ? 'built-in'
        : handler.fromWorkspace
            ? 'workspace (__formats__)'
            : 'settings (formatHandlers)';
    const isJs = typeof handler.module === 'string' && handler.module.trim().length > 0;
    const commandLine = isJs
        ? `node(in-process) ${handler.module}`
        : [handler.command, ...(handler.args || [])].join(' ');
    const lines = [
        `**${handler.name}**`,
        '',
        `- **Extensions:** ${handler.extensions.join(', ')}`,
        `- **Source:** ${source}`,
        isJs ? `- **Module:** \`${handler.module}\`` : `- **Command:** \`${commandLine}\``,
        `- **Output:** \`${handler.output}\``,
        `- **Output format:** ${handler.outputFormat}`,
        `- **Timeout:** ${handler.timeoutMs} ms`,
    ];
    if (handler.deleteOutputAfterLoad) {
        lines.push('- **Delete output after load:** yes');
    }
    if (handler.params && Object.keys(handler.params).length > 0) {
        lines.push(`- **Params:** ${Object.keys(handler.params).join(', ')}`);
    }
    if (handler.fromBuiltin) {
        lines.push('', '_Built-in converter shipped with VSPlotter. Override via `__formats__` or `formatHandlers`._');
    } else if (handler.fromWorkspace) {
        lines.push(
            '',
            isJs
                ? '_Workspace JS converters run in-process and require a trusted workspace and first-run consent._'
                : '_Workspace converters require a trusted workspace and first-run consent._'
        );
    }
    item.tooltip = new vscode.MarkdownString(lines.join('\n'));
    return item;
}

/**
 * True when a Plots tree node is a File Explorer folder (or workspace-folder root)
 * with a resolvable directory path in {@link PlotTreeItem.filename}.
 */
export function isExplorerFolderTreeItem(
    item: { contextValue?: string; filename?: string }
): boolean {
    return (
        (item.contextValue === 'folder' || item.contextValue === 'workspace-folder') &&
        typeof item.filename === 'string' &&
        item.filename.length > 0
    );
}

/**
 * Folder path for {@link vsplotter.openDashboard} when invoked from the VS Code Explorer
 * (Uri) or a Plots tree folder node. Returns undefined for dashboard leaves / name strings.
 */
export function folderFilterFromOpenDashboardArg(arg: unknown): string | undefined {
    if ((arg === null || arg === undefined) || typeof arg === 'string') {
        return undefined;
    }
    if (isExplorerFolderTreeItem(arg as PlotTreeItem)) {
        return path.resolve((arg as PlotTreeItem).filename!);
    }
    const maybeUri = arg as { fsPath?: unknown; scheme?: unknown };
    if (typeof maybeUri.fsPath === 'string' && typeof maybeUri.scheme === 'string') {
        return maybeUri.fsPath;
    }
    return undefined;
}

/**
 * Builds a clickable tree leaf for a dashboard definition.
 */
export function createDashboardTreeItem(
    def: DashboardDef,
    options?: { filePath?: string }
): PlotTreeItem {
    const label = def.title || def.name;
    const filePath = options?.filePath;
    // Do not pass filePath as PlotTreeItem.filename — that ctor path marks the item as a
    // file node (file icon) and can prevent the dashboard command from firing.
    const item = new PlotTreeItem(
        label,
        undefined,
        undefined,
        filePath ? TreeIdScope.Explorer : TreeIdScope.Dashboards
    );
    item.dashboardDef = def;
    if (filePath) {
        item.dashboardSourceFile = filePath;
    }
    item.contextValue = def.html ? 'dashboard' : 'dashboardJson';
    item.iconPath = new vscode.ThemeIcon('dashboard');
    item.collapsibleState = vscode.TreeItemCollapsibleState.None;
    item.id = filePath
        ? `${TreeIdScope.Explorer}::${filePath}::dashboard::${def.name}`
        : `${TreeIdScope.Dashboards}::${def.name}`;

    const parts: string[] = [`mode: ${def.mode || 'per-file'}`];
    if (def.html) {
        parts.push('html');
    }
    if (def.hook) {
        parts.push('hook');
    }
    if (filePath) {
        parts.push(`file: ${path.basename(filePath)}`);
    } else if (def.match) {
        parts.push(`match: ${def.match}`);
    } else if (def.glob) {
        parts.push(`glob: ${def.glob}`);
    }
    item.tooltip = `${def.name}\n${parts.join(' · ')}`;
    // Serializable args (not the TreeItem itself): name + optional bound CSV for File Explorer nests.
    item.command = {
        command: 'vsplotter.openDashboard',
        title: 'Open Dashboard',
        arguments: filePath ? [def.name, filePath] : [def.name]
    };
    return item;
}

/**
 * Special tree item for root of the Saved Plots (hierarchical structure)
 */
export class SavedPlotsRootItem extends PlotTreeItem {
    private _fileNodes: Map<string, PlotTreeItem> = new Map();
    private _overlaysGroup: PlotTreeItem | undefined;

    constructor() {
        super("Saved Plots");
        this.tooltip = "All saved plots organized by file";
        this.iconPath = new vscode.ThemeIcon('graph');
        this.contextValue = 'savedPlotsRootItem';
    }

    /**
     * Clears saved file nodes and overlay group (used when deleting the Saved Plots root).
     */
    clearSavedPlotsStructure(): void {
        this.children = [];
        this._fileNodes.clear();
        this._overlaysGroup = undefined;
    }

    private ensureOverlaysGroup(): PlotTreeItem {
        if (!this._overlaysGroup) {
            const group = new PlotTreeItem('Overlays', undefined, undefined, TreeIdScope.SavedPlots);
            group.tooltip = 'Multi-file overlay plots';
            group.iconPath = new vscode.ThemeIcon('layers');
            group.contextValue = 'savedPlotsOverlaysGroup';
            this._overlaysGroup = group;
            this.children.unshift(group);
        }
        return this._overlaysGroup;
    }

    /**
     * Adds a multi-file overlay entry under Saved Plots → Overlays (deduped by settings JSON).
     */
    addOverlayPlot(settings: PlotSettings): void {
        if (!PlotSettings.isOverlay(settings)) {
            return;
        }
        const group = this.ensureOverlaysGroup();
        const exists = group.children.some(child => child.settings?.json === settings.json);
        if (exists) {
            return;
        }
        const plotItem = new PlotTreeItem(settings.title, undefined, settings, TreeIdScope.SavedPlots);
        plotItem.contextValue = 'overlayPlot';
        group.addChild(plotItem);
    }

    removeOverlayPlot(settings: PlotSettings): void {
        if (!this._overlaysGroup) {
            return;
        }
        const idx = this._overlaysGroup.children.findIndex(child => child.settings?.json === settings.json);
        if (idx === -1) {
            return;
        }
        this._overlaysGroup.children.splice(idx, 1);
        if (this._overlaysGroup.children.length === 0) {
            this.children = this.children.filter(c => c !== this._overlaysGroup);
            this._overlaysGroup = undefined;
        }
    }

    updateOverlayPlotItem(oldPlotItem: PlotTreeItem, newSettings: PlotSettings): void {
        if (!this._overlaysGroup) {
            return;
        }
        const plotIndex = this._overlaysGroup.children.findIndex(child => child === oldPlotItem);
        if (plotIndex === -1) {
            return;
        }
        const newPlotItem = new PlotTreeItem(newSettings.title, undefined, newSettings, TreeIdScope.SavedPlots);
        newPlotItem.contextValue = 'overlayPlot';
        this._overlaysGroup.children[plotIndex] = newPlotItem;
    }

    /** Find an overlay plot tree item by its {@link PlotSettings.json} snapshot (e.g. from webview editor). */
    findOverlayPlotItemBySettingsJson(settingsJson: string): PlotTreeItem | undefined {
        if (!this._overlaysGroup) {
            return undefined;
        }
        return this._overlaysGroup.children.find(child => child.settings?.json === settingsJson);
    }

    getOverlayPlotTitles(): string[] {
        if (!this._overlaysGroup) {
            return [];
        }
        return this._overlaysGroup.children
            .filter(child => child.settings && 'x' in child.settings)
            .map(child => {
                const plotSettings = child.settings as PlotSettings;
                return plotSettings.opts?.title || plotSettings.title;
            });
    }

    /**
     * Adds a saved plot to the hierarchical structure.
     * @returns true if the tree changed.
     */
    addSavedPlot(filename: string, settings: PlotSettings, fromAutoConfig?: boolean): boolean {
        if (PlotSettings.isOverlay(settings)) {
            return false;
        }
        let changed = false;
        // Get or create file node
        let fileNode = this._fileNodes.get(filename);
        if (!fileNode) {
            const basename = path.basename(filename);
            fileNode = new PlotTreeItem(basename, filename, undefined, TreeIdScope.SavedPlots);
            fileNode.tooltip = `Saved plots for ${filename}`;
            fileNode.iconPath = new vscode.ThemeIcon('file');
            fileNode.contextValue = 'savedPlotFile';
            this.addChild(fileNode);
            this._fileNodes.set(filename, fileNode);
            changed = true;
        }

        // Check if plot already exists in this file
        const existingPlot = fileNode.children.find(child => 
            child.settings?.json === settings.json
        );
        
        if (!existingPlot) {
            const plotItem = new PlotTreeItem(settings.title, filename, settings, TreeIdScope.SavedPlots);
            plotItem.contextValue = 'plot'; // Make it deletable
            if (fromAutoConfig) {
                plotItem.fromAutoConfig = true;
            }
            fileNode.addChild(plotItem);
            changed = true;
        }
        return changed;
    }

    /**
     * Removes a saved plot from the hierarchical structure
     */
    removeSavedPlot(settings: PlotSettings): void {
        // Find the file node that contains this plot
        for (const [filename, fileNode] of this._fileNodes) {
            const plotIndex = fileNode.children.findIndex(child => 
                child.settings?.json === settings.json
            );
            
            if (plotIndex !== -1) {
                fileNode.children.splice(plotIndex, 1);
                
                // If this was the last plot for this file, remove the file node
                if (fileNode.children.length === 0) {
                    this.children = this.children.filter(child => child !== fileNode);
                    this._fileNodes.delete(filename);
                }
                break;
            }
        }
    }

    /**
     * Gets all saved plots for a specific file
     */
    getSavedPlotsForFile(filename: string): PlotTreeItem[] {
        const fileNode = this._fileNodes.get(filename);
        return fileNode ? fileNode.children : [];
    }

    /**
     * Drop file folders whose plots were all pruned (e.g. auto-config reload).
     */
    pruneEmptyFileFolders(): void {
        for (const [filename, fileNode] of [...this._fileNodes]) {
            if (fileNode.children.length > 0) {
                continue;
            }
            this.children = this.children.filter(child => child !== fileNode);
            this._fileNodes.delete(filename);
        }
    }

    /**
     * Checks if a file has any saved plots
     */
    hasSavedPlotsForFile(filename: string): boolean {
        const fileNode = this._fileNodes.get(filename);
        return fileNode ? fileNode.children.length > 0 : false;
    }

    /**
     * Gets a file node by filename
     */
    getFileNode(filename: string): PlotTreeItem | undefined {
        return this._fileNodes.get(filename);
    }

    /**
     * Updates a specific plot item by replacing it with new settings
     */
    updatePlotItem(oldPlotItem: PlotTreeItem, newSettings: PlotSettings): void {
        if (!oldPlotItem.filename) {
            return;
        }
        
        const fileNode = this.getFileNode(oldPlotItem.filename);
        if (fileNode) {
            const plotIndex = fileNode.children.findIndex(child => child === oldPlotItem);
            if (plotIndex !== -1) {
                const newPlotItem = new PlotTreeItem(newSettings.title, oldPlotItem.filename, newSettings, TreeIdScope.SavedPlots);
                newPlotItem.contextValue = oldPlotItem.contextValue;
                fileNode.children[plotIndex] = newPlotItem;
            }
        }
    }
}

function setExplorerRefreshInProgress(vscode: typeof import('vscode'), inProgress: boolean): void {
    void vscode.commands?.executeCommand?.('setContext', 'vsplotter.explorerRefreshInProgress', inProgress);
}

/**
 * Special tree item for root of the File Explorer
 */
export class FileExplorerRootItem extends PlotTreeItem {
    public readonly workspaceFolders: Map<string, PlotTreeItem> = new Map();
    private _fileItemMap: Map<string, PlotTreeItem> = new Map();
    private _statusBarItem: vscode.StatusBarItem | undefined;
    private _onTreeUpdate: (() => void) | undefined;
    private _cancellationToken: vscode.CancellationTokenSource | undefined;
    private _fileWatchers: vscode.FileSystemWatcher[] = [];
    private _refreshTimeout: NodeJS.Timeout | undefined;
    /** Bumps on each scan so stale async work from a cancelled scan cannot clobber a newer one. */
    private _scanGeneration = 0;
    /** Serializes overlapping initializeExplorer calls (activate + refresh). */
    private _initializeChain: Promise<void> = Promise.resolve();

    constructor(onTreeUpdate?: () => void) {
        super("File Explorer");
        this.tooltip = "Workspace files with saved plots";
        this.iconPath = new vscode.ThemeIcon('explorer-view-icon');
        this.contextValue = 'root';
        this._onTreeUpdate = onTreeUpdate;
    }

    /**
     * Checks if a path matches the include/exclude patterns
     */
    private matchesPathPatterns(filePath: string, userSettings: UserSettings): boolean {
        // If include pattern is specified, file must match it
        if (userSettings.fileExplorerIncludePattern && userSettings.fileExplorerIncludePattern.trim() !== '') {
            try {
                const includeRegex = new RegExp(userSettings.fileExplorerIncludePattern);
                if (!includeRegex.test(filePath)) {
                    return false;
                }
            } catch (error) {
                console.warn(`Invalid include pattern: ${userSettings.fileExplorerIncludePattern}`, error);
                return false; // Return false for invalid patterns
            }
        }

        // If exclude pattern is specified, file must not match it
        if (userSettings.fileExplorerExcludePattern && userSettings.fileExplorerExcludePattern.trim() !== '') {
            try {
                const excludeRegex = new RegExp(userSettings.fileExplorerExcludePattern);
                if (excludeRegex.test(filePath)) {
                    return false;
                }
            } catch (error) {
                console.warn(`Invalid exclude pattern: ${userSettings.fileExplorerExcludePattern}`, error);
                return false; // Return false for invalid patterns
            }
        }

        return true;
    }

    /**
     * Checks if a directory contains supported files (optimized with parallel processing and timeout)
     */
    private async hasSupportedFiles(
        dirUri: vscode.Uri, 
        supportedExtensions: string[], 
        vscode: any,
        cancellationToken?: vscode.CancellationToken,
        currentDepth: number = 0,
        maxDepth: number = 10,
        startTime: number = Date.now(),
        maxScanTime: number = 5000, // 5 seconds max per directory check
        userSettings?: UserSettings
    ): Promise<boolean> {
        // Check timeout to prevent infinite scanning
        if (Date.now() - startTime > maxScanTime) {
            console.warn(`Directory scan timeout for ${dirUri.fsPath} after ${maxScanTime}ms`);
            return false;
        }

        // Reasonable depth limit to prevent excessive recursion
        if (currentDepth > maxDepth) {
            return false;
        }

        try {
            const entries = await vscode.workspace.fs.readDirectory(dirUri);
            
            // First pass: check files directly in this directory
            for (const [name, type] of entries) {
                if (cancellationToken?.isCancellationRequested) {
                    return false;
                }
                
                if (type === vscode.FileType.File) {
                    const fullPath = path.join(dirUri.fsPath, name);
                    const ext = path.extname(name).toLowerCase();
                    if (supportedExtensions.includes(ext)) {
                        // Check path patterns if userSettings is provided
                        if (!userSettings || this.matchesPathPatterns(fullPath, userSettings)) {
                            return true;
                        }
                    }
                }
            }

            // Second pass: check subdirectories in parallel (limited concurrency)
            const subdirs = entries.filter(([_name, type]: [string, vscode.FileType]) => type === vscode.FileType.Directory);
            
            if (subdirs.length === 0) {
                return false;
            }

            // Process subdirectories in batches to avoid overwhelming the system
            const batchSize = Math.min(3, subdirs.length); // Smaller batches for deeper recursion
            for (let i = 0; i < subdirs.length; i += batchSize) {
                if (cancellationToken?.isCancellationRequested) {
                    return false;
                }

                // Check timeout before each batch
                if (Date.now() - startTime > maxScanTime) {
                    return false;
                }

                const batch = subdirs.slice(i, i + batchSize);
                const promises = batch.map(async ([name, _type]: [string, vscode.FileType]) => {
                    const subDirUri = vscode.Uri.joinPath(dirUri, name);
                    return this.hasSupportedFiles(
                        subDirUri, 
                        supportedExtensions, 
                        vscode, 
                        cancellationToken, 
                        currentDepth + 1, 
                        maxDepth, 
                        startTime, 
                        maxScanTime,
                        userSettings
                    );
                });

                const results = await Promise.all(promises);
                if (results.some(hasFiles => hasFiles)) {
                    return true;
                }
            }
            
            return false;
        } catch (error) {
            console.warn(`Error checking directory ${dirUri.fsPath}:`, error);
            return false;
        }
    }

    /**
     * Initializes the file explorer with breadth-first search of workspace folders
     * Only populates directories that contain supported files
     */
    async initializeExplorer(vscode: any = require('vscode')): Promise<void> {
        // Cancel any in-flight scan, then run this request after prior callers finish cleanup.
        this.cancelScan();
        const run = this._initializeChain.then(() => this._initializeExplorerImpl(vscode));
        this._initializeChain = run.then(() => undefined, () => undefined);
        await run;
    }

    private async _initializeExplorerImpl(vscode: any): Promise<void> {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
            return;
        }

        const scanGen = ++this._scanGeneration;
        const isStale = () => scanGen !== this._scanGeneration;

        // Cancel any existing scan
        if (this._cancellationToken) {
            this._cancellationToken.cancel();
            this._cancellationToken.dispose();
        }

        // Clear existing state to prevent stale entries
        this.children = [];
        this.workspaceFolders.clear();
        this._fileItemMap.clear();

        // Create new cancellation token
        this._cancellationToken = new vscode.CancellationTokenSource();
        setExplorerRefreshInProgress(vscode, true);

        // Dispose prior status item before creating a new one (avoids cross-scan clobber).
        if (this._statusBarItem) {
            this._statusBarItem.dispose();
            this._statusBarItem = undefined;
        }
        this._statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        if (this._statusBarItem) {
            this._statusBarItem.show();
            this._statusBarItem.text = "$(sync~spin) Initializing workspace scan... (click to cancel)";
            this._statusBarItem.command = 'vsplotter.cancelRefresh';
            this._statusBarItem.tooltip = 'Click to cancel file explorer refresh';
        }

        const userSettings = new UserSettings(vscode);
        const supportedExtensions = getEffectiveFileExtensions(userSettings);
        let totalFound = 0;

        try {
            // Use breadth-first search to populate folders with parallel processing
            const queue: { folder: vscode.WorkspaceFolder, parentItem: PlotTreeItem }[] = [];
            let totalProcessed = 0;
            
            // Add workspace root folders to queue
            for (const folder of workspaceFolders) {
                if (isStale() || (this._cancellationToken && this._cancellationToken.token.isCancellationRequested)) {
                    return;
                }

                const folderItem = new PlotTreeItem(folder.name, folder.uri.fsPath, undefined, TreeIdScope.Explorer);
                folderItem.iconPath = new vscode.ThemeIcon('folder');
                folderItem.contextValue = 'workspace-folder';
                this.addChild(folderItem);
                this.workspaceFolders.set(folder.uri.fsPath, folderItem);
                queue.push({ folder, parentItem: folderItem });
            }
            
            // Fire initial tree update to show workspace root folders
            if (this._onTreeUpdate) {
                this._onTreeUpdate();
            }

            // Process folders in breadth-first order with parallel processing
            while (queue.length > 0) {
                if (isStale() || (this._cancellationToken && this._cancellationToken.token.isCancellationRequested)) {
                    return;
                }

                // Process multiple folders in parallel (batch processing)
                const batchSize = Math.min(3, queue.length);
                const batch = queue.splice(0, batchSize);
                
                // Update status bar with batch progress
                if (this._statusBarItem) {
                    const folderNames = batch.map(({ folder }) => path.basename(folder.uri.fsPath)).join(', ');
                    this._statusBarItem.text = `$(sync~spin) Scanning ${folderNames}... (${totalFound} files found) (click to cancel)`;
                }

                // Process batch in parallel
                const batchPromises = batch.map(async ({ folder, parentItem }) => {
                    try {
                        const entries = await vscode.workspace.fs.readDirectory(folder.uri);
                        if (isStale()) {
                            return { subfolders: [], filesFound: 0 };
                        }
                        const subfolders: { folder: vscode.WorkspaceFolder, parentItem: PlotTreeItem }[] = [];
                        let filesFound = 0;
                        
                        for (const [name, type] of entries) {
                            if (isStale() || (this._cancellationToken && this._cancellationToken.token.isCancellationRequested)) {
                                return { subfolders: [], filesFound: 0 };
                            }

                            const fullPath = path.join(folder.uri.fsPath, name);
                            
                            if (type === vscode.FileType.Directory) {
                                // Check if directory contains supported files before adding it
                                const dirUri = vscode.Uri.file(fullPath);
                                const hasSupportedFiles = await this.hasSupportedFiles(
                                    dirUri, 
                                    supportedExtensions, 
                                    vscode, 
                                    this._cancellationToken ? this._cancellationToken.token : undefined,
                                    0, // currentDepth
                                    10, // maxDepth
                                    Date.now(), // startTime
                                    3000, // maxScanTime (3 seconds per directory check)
                                    userSettings
                                );
                                
                                if (hasSupportedFiles) {
                                    const folderItem = new PlotTreeItem(name, fullPath, undefined, TreeIdScope.Explorer);
                                    folderItem.iconPath = new vscode.ThemeIcon('folder');
                                    folderItem.contextValue = 'folder';
                                    parentItem.addChild(folderItem);
                                    subfolders.push({ 
                                        folder: { ...folder, uri: dirUri }, 
                                        parentItem: folderItem 
                                    });
                                }
                            } else if (type === vscode.FileType.File) {
                                // Check if file has supported extension
                                const ext = path.extname(name).toLowerCase();
                                if (supportedExtensions.includes(ext)) {
                                    // Skip derived conversion outputs (do not double-list)
                                    if (getFormatRegistry()?.isRecordedOutput(fullPath)) {
                                        continue;
                                    }
                                    // Check path patterns
                                    if (this.matchesPathPatterns(fullPath, userSettings)) {
                                        const fileItem = new PlotTreeItem(name, fullPath, undefined, TreeIdScope.Explorer);
                                        fileItem.iconPath = new vscode.ThemeIcon('file-text');
                                        fileItem.contextValue = 'file';
                                        parentItem.addChild(fileItem);
                                        this._fileItemMap.set(fullPath, fileItem);
                                        filesFound++;
                                    }
                                }
                            }
                        }
                        
                        return { subfolders, filesFound };
                    } catch (error) {
                        console.warn(`Error reading directory ${folder.uri.fsPath}:`, error);
                        return { subfolders: [], filesFound: 0 };
                    }
                });

                // Wait for batch to complete
                const batchResults = await Promise.all(batchPromises);
                if (isStale()) {
                    return;
                }
                
                // Process results
                for (const { subfolders, filesFound } of batchResults) {
                    queue.push(...subfolders);
                    totalFound += filesFound;
                }
                
                totalProcessed += batchSize;
                
                // Update status bar with overall progress
                if (this._statusBarItem) {
                    this._statusBarItem.text = `$(sync~spin) Processed ${totalProcessed} folders, found ${totalFound} files (${queue.length} remaining) (click to cancel)`;
                }
                
                // Fire tree update event to show progressive updates
                if (this._onTreeUpdate) {
                    this._onTreeUpdate();
                }
                
                // Small delay to keep UI responsive
                await new Promise(resolve => setTimeout(resolve, 10));
            }

        } finally {
            if (!isStale()) {
                setExplorerRefreshInProgress(vscode, false);

                // Show completion status briefly before hiding
                if (this._statusBarItem) {
                    this._statusBarItem.text = `$(check) Scan complete - ${totalFound} files found`;
                    const item = this._statusBarItem;
                    setTimeout(() => {
                        if (this._statusBarItem === item) {
                            item.dispose();
                            this._statusBarItem = undefined;
                        }
                    }, 2000);
                }

                // Set up file watchers for automatic refresh
                this.setupFileWatchers(vscode, supportedExtensions);
            }
        }
    }

    /**
     * Returns the file item map for iteration by external callers
     */
    getFileItemMap(): Map<string, PlotTreeItem> {
        return this._fileItemMap;
    }

    /**
     * Finds a file item in the tree by its full path
     */
    findFileItem(filePath: string): PlotTreeItem | undefined {
        return this._fileItemMap.get(filePath);
    }

    /**
     * Adds a saved plot under its associated file.
     * @returns true if the tree changed.
     */
    addSavedPlot(filePath: string, settings: PlotSettings, fromAutoConfig?: boolean): boolean {
        if (PlotSettings.isOverlay(settings)) {
            return false;
        }
        let changed = false;
        let fileItem = this.findFileItem(filePath);
        
        // Create file item if it doesn't exist
        if (!fileItem) {
            const basename = path.basename(filePath);
            fileItem = new PlotTreeItem(basename, filePath, undefined, TreeIdScope.Explorer);
            fileItem.tooltip = `Saved plots for ${filePath}`;
            fileItem.iconPath = new vscode.ThemeIcon('file');
            fileItem.contextValue = 'file';
            this.addChild(fileItem);
            this._fileItemMap.set(filePath, fileItem);
            changed = true;
        }
        
        // Check if plot already exists
        const existingPlot = fileItem.children.find(child => 
            child.settings?.json === settings.json
        );
        
        if (!existingPlot) {
            const plotItem = new PlotTreeItem(settings.title, filePath, settings, TreeIdScope.Explorer);
            if (fromAutoConfig) {
                plotItem.fromAutoConfig = true;
            }
            fileItem.addChild(plotItem);
            changed = true;
        }
        return changed;
    }

    /**
     * Updates a specific plot item by replacing it with new settings
     */
    updatePlotItem(oldPlotItem: PlotTreeItem, newSettings: PlotSettings): void {
        if (!oldPlotItem.filename) {
            return;
        }
        
        const fileItem = this.findFileItem(oldPlotItem.filename);
        if (fileItem) {
            const plotIndex = fileItem.children.findIndex(child => child === oldPlotItem);
            if (plotIndex !== -1) {
                const newPlotItem = new PlotTreeItem(newSettings.title, oldPlotItem.filename, newSettings, TreeIdScope.Explorer);
                newPlotItem.contextValue = oldPlotItem.contextValue;
                fileItem.children[plotIndex] = newPlotItem;
            }
        }
    }

    /**
     * Adds a saved grid settings under its associated file.
     * @returns true if the tree changed.
     */
    addSavedGrid(filePath: string, settings: GridSettings, fromAutoConfig?: boolean): boolean {
        let changed = false;
        let fileItem = this.findFileItem(filePath);
        
        // Create file item if it doesn't exist
        if (!fileItem) {
            const basename = path.basename(filePath);
            fileItem = new PlotTreeItem(basename, filePath, undefined, TreeIdScope.Explorer);
            fileItem.tooltip = `Saved grid settings for ${filePath}`;
            fileItem.iconPath = new vscode.ThemeIcon('file');
            fileItem.contextValue = 'file';
            this.addChild(fileItem);
            this._fileItemMap.set(filePath, fileItem);
            changed = true;
        }
        
        // Check if grid settings already exists
        const existingGrid = fileItem.children.find(child => 
            child.settings?.json === settings.json
        );
        
        if (!existingGrid) {
            const gridItem = new PlotTreeItem(settings.title || 'Grid Settings', filePath, settings, TreeIdScope.Explorer);
            if (fromAutoConfig) {
                gridItem.fromAutoConfig = true;
            }
            fileItem.addChild(gridItem);
            changed = true;
        }
        return changed;
    }

    /**
     * Removes orphan file nodes created by {@link addSavedPlot}/{@link addSavedGrid} when the
     * path was missing from the workspace scan. Scanned files (nested under folders) are kept.
     */
    private removeOrphanFileNodeIfEmpty(filePath: string, fileItem: PlotTreeItem): void {
        if (fileItem.children.length > 0) {
            return;
        }
        // Orphans are direct File Explorer children with contextValue "file".
        // Nested scan results must stay in the tree and _fileItemMap so a later
        // addSavedPlot does not create a duplicate explorer:: path id at the root.
        const isOrphanRootFile =
            fileItem.contextValue === 'file' && this.children.includes(fileItem);
        if (isOrphanRootFile) {
            this.children = this.children.filter(child => child !== fileItem);
            this._fileItemMap.delete(filePath);
        }
    }

    /**
     * Removes a saved plot from its associated file
     */
    removeSavedPlot(filePath: string, settings: PlotSettings): void {
        const fileItem = this.findFileItem(filePath);
        if (fileItem) {
            fileItem.children = fileItem.children.filter(child => 
                child.settings?.json !== settings.json
            );
            this.removeOrphanFileNodeIfEmpty(filePath, fileItem);
        }
    }

    /**
     * Removes a saved grid settings from its associated file
     */
    removeSavedGrid(filePath: string, settings: GridSettings): void {
        const fileItem = this.findFileItem(filePath);
        if (fileItem) {
            fileItem.children = fileItem.children.filter(child => 
                child.settings?.json !== settings.json
            );
            this.removeOrphanFileNodeIfEmpty(filePath, fileItem);
        }
    }

    /**
     * Cancels the current scan operation
     */
    cancelScan(): void {
        if (this._cancellationToken) {
            this._cancellationToken.cancel();
        }
    }

    /**
     * Incrementally adds a file to the tree, creating ancestor folders as needed.
     * @returns true if the file was added, false if it already exists or doesn't match filters
     */
    incrementalAddFile(filePath: string, vscode: any): boolean {
        const userSettings = new UserSettings(vscode);
        const supportedExtensions = getEffectiveFileExtensions(userSettings);
        const ext = path.extname(filePath).toLowerCase();
        
        if (!supportedExtensions.includes(ext)) { return false; }
        if (getFormatRegistry()?.isRecordedOutput(filePath)) { return false; }
        if (!this.matchesPathPatterns(filePath, userSettings)) { return false; }
        if (this._fileItemMap.has(filePath)) { return false; }

        // Find which workspace folder this file belongs to
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) { return false; }

        let matchedRoot: PlotTreeItem | undefined;
        let relativePath = '';
        for (const folder of workspaceFolders) {
            if (filePath.startsWith(folder.uri.fsPath)) {
                matchedRoot = this.workspaceFolders.get(folder.uri.fsPath);
                relativePath = filePath.slice(folder.uri.fsPath.length + 1);
                break;
            }
        }
        if (!matchedRoot) { return false; }

        // Ensure ancestor folder chain exists
        const parts = relativePath.split(path.sep);
        const fileName = parts.pop()!;
        let currentParent = matchedRoot;

        for (const folderName of parts) {
            let folderItem = currentParent.children.find(
                c => c.contextValue === 'folder' && c.label === folderName
            );
            if (!folderItem) {
                const folderPath = path.join(
                    currentParent.filename || '',
                    folderName
                );
                folderItem = new PlotTreeItem(folderName, folderPath, undefined, TreeIdScope.Explorer);
                folderItem.iconPath = new vscode.ThemeIcon('folder');
                folderItem.contextValue = 'folder';
                currentParent.addChild(folderItem);
            }
            currentParent = folderItem;
        }

        // Add file node
        const fileItem = new PlotTreeItem(fileName, filePath, undefined, TreeIdScope.Explorer);
        fileItem.iconPath = new vscode.ThemeIcon('file-text');
        fileItem.contextValue = 'file';
        currentParent.addChild(fileItem);
        this._fileItemMap.set(filePath, fileItem);
        return true;
    }

    /**
     * Incrementally removes a file from the tree and prunes empty ancestor folders.
     * @returns true if the file was removed
     */
    incrementalRemoveFile(filePath: string): boolean {
        const fileItem = this._fileItemMap.get(filePath);
        if (!fileItem) { return false; }

        this._fileItemMap.delete(filePath);

        // Remove from parent and prune empty ancestors
        const removeFromParent = (node: PlotTreeItem, target: PlotTreeItem): boolean => {
            const idx = node.children.indexOf(target);
            if (idx !== -1) {
                node.children.splice(idx, 1);
                return true;
            }
            for (const child of node.children) {
                if (removeFromParent(child, target)) {
                    // Prune empty folder nodes (but not workspace roots)
                    if (child.children.length === 0 && child.contextValue === 'folder') {
                        const childIdx = node.children.indexOf(child);
                        if (childIdx !== -1) { node.children.splice(childIdx, 1); }
                    }
                    return true;
                }
            }
            return false;
        };

        removeFromParent(this, fileItem);
        return true;
    }

    /**
     * Sets up file system watchers for supported file extensions with debouncing
     */
    private setupFileWatchers(vscode: any, supportedExtensions: string[]): void {
        // Clear existing watchers
        this.disposeFileWatchers();

        if (!new UserSettings(vscode).autoRefreshFileExplorer) {
            return;
        }

        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
            return;
        }

        for (const folder of workspaceFolders) {
            // Create watcher for each workspace folder
            let watcher: vscode.FileSystemWatcher;
            try {
                // Try to use RelativePattern if available
                if (vscode.RelativePattern) {
                    watcher = vscode.workspace.createFileSystemWatcher(
                        new vscode.RelativePattern(folder, `**/*{${supportedExtensions.join(',')}}`)
                    );
                } else {
                    // Fallback to simple glob pattern
                    watcher = vscode.workspace.createFileSystemWatcher(
                        `**/*{${supportedExtensions.join(',')}}`
                    );
                }
            } catch (error) {
                // If RelativePattern fails, use simple glob pattern
                console.warn('Failed to create RelativePattern watcher, using simple glob:', error);
                watcher = vscode.workspace.createFileSystemWatcher(
                    `**/*{${supportedExtensions.join(',')}}`
                );
            }

            // Incremental file event handlers
            const debouncedEvents: { type: 'create' | 'delete' | 'change'; uri: vscode.Uri }[] = [];
            
            const processEvents = () => {
                if (this._refreshTimeout) {
                    clearTimeout(this._refreshTimeout);
                }
                this._refreshTimeout = setTimeout(() => {
                    try {
                        let treeChanged = false;
                        for (const event of debouncedEvents) {
                            if (event.type === 'create') {
                                if (this.incrementalAddFile(event.uri.fsPath, vscode)) {
                                    treeChanged = true;
                                }
                            } else if (event.type === 'delete') {
                                if (this.incrementalRemoveFile(event.uri.fsPath)) {
                                    treeChanged = true;
                                }
                            }
                            // 'change' events don't affect tree structure
                        }
                        debouncedEvents.length = 0;
                        if (treeChanged && this._onTreeUpdate) {
                            this._onTreeUpdate();
                        }
                    } catch (error) {
                        console.warn('Error during incremental file explorer update:', error);
                    }
                }, 500);
            };

            watcher.onDidCreate((uri: vscode.Uri) => {
                debouncedEvents.push({ type: 'create', uri });
                processEvents();
            });
            watcher.onDidDelete((uri: vscode.Uri) => {
                debouncedEvents.push({ type: 'delete', uri });
                processEvents();
            });
            watcher.onDidChange((_uri: vscode.Uri) => {
                // Content changes don't affect tree structure - no action needed
            });

            this._fileWatchers.push(watcher);
        }
    }

    /**
     * Disposes of file system watchers
     */
    private disposeFileWatchers(): void {
        // Clear refresh timeout
        if (this._refreshTimeout) {
            clearTimeout(this._refreshTimeout);
            this._refreshTimeout = undefined;
        }

        // Dispose of all watchers
        for (const watcher of this._fileWatchers) {
            watcher.dispose();
        }
        this._fileWatchers = [];
    }

    /**
     * Disposes of resources
     */
    dispose(): void {
        this.cancelScan();
        this.disposeFileWatchers();
        if (this._statusBarItem) {
            this._statusBarItem.dispose();
        }
        if (this._cancellationToken) {
            this._cancellationToken.dispose();
        }
        setExplorerRefreshInProgress(vscode, false);
    }
}

/**
 * Union type for settings that can be stored in auto-config
 */
export type AutoConfigSettings = PlotSettings | GridSettings;

/**
 * Configuration for automatic plot and grid settings based on file patterns
 * Supports both PlotSettings and GridSettings for backward compatibility
 */
export interface AutoPlotConfig {
    [filePattern: string]: AutoConfigSettings[];
}

/**
 * Provides data for the plot tree view.
 * Manages the hierarchy of files and their associated plots.
 */
export class PlotTreeDataProvider implements vscode.TreeDataProvider<PlotTreeItem>, vscode.Disposable {
    private _onDidChangeTreeData: vscode.EventEmitter<PlotTreeItem | undefined | null | void> = new vscode.EventEmitter<PlotTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<PlotTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

    public readonly settingsRoot: SettingsRootItem;
    public readonly gridSettingsRoot: GridSettingsRootItem;
    public readonly savedPlotsRoot: SavedPlotsRootItem;
    public readonly fileExplorerRoot: FileExplorerRootItem;
    public readonly dashboardsRoot: DashboardsRootItem;
    public readonly formatsRoot: FormatsRootItem;
    private _formatsRegistrySub?: { dispose: () => void };
    private _autoPlotConfigs: AutoPlotConfig[] = [];
    private _dashboards: DashboardDef[] = [];
    private _dashboardErrors: DashboardParseError[] = [];
    private _templates: DashboardTemplateDef[] = [];
    private _gridSettingsMap: Map<string, GridSettings> = new Map(); // Maps filename to grid settings
    private _configWatchers: vscode.FileSystemWatcher[] = [];
    /** When > 0, `.vscode/vsplotter.json` watcher reloads are ignored (local writes + explicit reload). */
    private _suppressConfigWatcherDepth = 0;
    /** Serializes config reloads so concurrent watcher + explicit reloads do not race TreeItem ids. */
    private _configReloadChain: Promise<void> = Promise.resolve();
    /** When > 0, {@link fireTreeDataChanged} is a no-op (bulk reload applies many nodes then fires once). */
    private _suspendTreeRefreshDepth = 0;

    constructor() {
        this.settingsRoot = new SettingsRootItem();
        this.gridSettingsRoot = new GridSettingsRootItem();
        this.savedPlotsRoot = new SavedPlotsRootItem();
        this.fileExplorerRoot = new FileExplorerRootItem(() => {
            this.fireTreeDataChanged();
        });
        this.dashboardsRoot = new DashboardsRootItem();
        this.formatsRoot = new FormatsRootItem();
        this.buildFormatsRoot();
        const formatRegistry = getFormatRegistry();
        if (formatRegistry) {
            this._formatsRegistrySub = formatRegistry.onDidChange(() => {
                this.buildFormatsRoot();
                this.fireTreeDataChanged();
            });
        }
    }

    /**
     * Rebuilds the Formats tree root from the active format registry.
     */
    private buildFormatsRoot(): void {
        const handlers = getFormatRegistry()?.getHandlers() ?? [];
        this.formatsRoot.rebuild(handlers);
    }

    /**
     * Fires {@link onDidChangeTreeData} unless refreshes are suspended for a bulk update.
     */
    private fireTreeDataChanged(): void {
        if (this._suspendTreeRefreshDepth > 0) {
            return;
        }
        this._onDidChangeTreeData.fire();
    }

    /**
     * Runs `fn` without intermediate tree refreshes; callers that need a refresh should fire after.
     */
    withTreeRefreshSuspended<T>(fn: () => T): T {
        this._suspendTreeRefreshDepth++;
        try {
            return fn();
        } finally {
            this._suspendTreeRefreshDepth = Math.max(0, this._suspendTreeRefreshDepth - 1);
        }
    }

    /**
     * Loads auto-plot configurations from .vscode/vsplotter.json files in the workspace
     */
    private async loadAutoPlotConfigs(vscode: any): Promise<void> {
        this._autoPlotConfigs = [];
        this._dashboards = [];
        this._dashboardErrors = [];
        this._templates = [];
        
        try {
            const workspaceFolders = vscode.workspace.workspaceFolders;
            if (!workspaceFolders) {
                this.buildDashboardsRoot();
                return;
            }

            for (const folder of workspaceFolders) {
                const configPath = vscode.Uri.joinPath(folder.uri, '.vscode', 'vsplotter.json');
                
                try {
                    const configData = await vscode.workspace.fs.readFile(configPath);
                    const configText = Buffer.from(configData).toString('utf8');
                    const config: AutoPlotConfig = JSON.parse(configText);
                    
                    // Validate the configuration
                    if (this.validateAutoPlotConfig(config)) {
                        this._autoPlotConfigs.push(config);
                        const dashboardsRaw = (config as any)[VS_DASHBOARDS_CONFIG_KEY];
                        if (dashboardsRaw) {
                            let extensionPath: string | undefined;
                            try {
                                extensionPath = vscode.extensions?.getExtension?.(
                                    'RafaelArvelo.vsplotter'
                                )?.extensionPath;
                            } catch {
                                extensionPath = undefined;
                            }
                            const { dashboards, errors } = parseDashboardsWithErrors(
                                dashboardsRaw,
                                configPath.fsPath,
                                {
                                    searchRoots: dashboardAssetSearchRoots(
                                        folder.uri.fsPath,
                                        extensionPath
                                    )
                                }
                            );
                            this._dashboards.push(...dashboards);
                            this._dashboardErrors.push(...errors);
                        }
                        const templatesRaw = (config as any)[VS_TEMPLATES_CONFIG_KEY];
                        if (templatesRaw) {
                            this._templates.push(...parseTemplates(templatesRaw));
                        }
                        console.log(`Loaded auto-plot config from ${configPath.fsPath}`);
                    } else {
                        console.warn(`Invalid auto-plot config in ${configPath.fsPath}`);
                    }
                } catch (error: any) {
                    // File doesn't exist or is invalid - this is normal, not an error
                    if (error.code !== 'FileNotFound') {
                        console.warn(`Error reading auto-plot config from ${configPath.fsPath}:`, error);
                    }
                }
            }
        } catch (error) {
            console.warn('Error loading auto-plot configs:', error);
        }

        // Merge `__formats__` from workspace configs with settings formatHandlers
        try {
            const userSettings = new UserSettings(vscode);
            let extensionPath: string | undefined;
            try {
                extensionPath = vscode.extensions?.getExtension?.('RafaelArvelo.vsplotter')?.extensionPath;
            } catch {
                extensionPath = undefined;
            }
            syncFormatRegistry(
                this._autoPlotConfigs as Array<Record<string, unknown>>,
                userSettings.formatHandlers,
                {
                    extensionPath,
                    builtinParquetEnabled: userSettings.builtinFormatsParquet
                }
            );
            void updateSupportedExtensionsContext(vscode);
        } catch (error) {
            console.warn('Error syncing format registry:', error);
        }

        this.buildDashboardsRoot();
    }

    /**
     * Rebuilds the Dashboards tree root from `_dashboards`.
     */
    private buildDashboardsRoot(): void {
        this.dashboardsRoot.clearStructure();
        for (const def of this._dashboards) {
            this.dashboardsRoot.addChild(createDashboardTreeItem(def));
        }
    }

    /**
     * Merge embedded HTML manifest (match/files/fileExplorer/…) into a registered def for tree nesting.
     * JSON fields win over embedded via {@link mergeDashboardDef}.
     */
    private effectiveDashboardDefForTree(
        def: DashboardDef,
        baseDir: string
    ): { effective: DashboardDef; htmlBody?: string } {
        if (!def.html) {
            return { effective: def };
        }
        try {
            const htmlPath =
                resolveDashboardAssetPath(def.html, dashboardAssetSearchRoots(baseDir)) ||
                normalizeDashboardHtmlPath(def.html, baseDir);
            if (!fs.existsSync(htmlPath)) {
                return { effective: def };
            }
            const raw = fs.readFileSync(htmlPath, 'utf8');
            const { config } = parseEmbeddedDashboardManifest(raw);
            return { effective: mergeDashboardDef(def, config), htmlBody: raw };
        } catch (err) {
            console.warn(`Failed to read embedded dashboard config for "${def.name}":`, err);
            return { effective: def };
        }
    }

    /**
     * Nest single-file dashboards under matching File Explorer files
     * (`fileExplorer: false` opts out; `fileExplorer: true` forces nesting).
     */
    async attachFileExplorerDashboards(
        vscode: any = require('vscode'),
        extensionPath?: string,
        baseDir?: string
    ): Promise<void> {
        let extPath = extensionPath;
        if (!extPath) {
            try {
                extPath = vscode.extensions?.getExtension?.('RafaelArvelo.vsplotter')?.extensionPath;
            } catch {
                extPath = undefined;
            }
        }
        if (!extPath) {
            extPath = '';
        }
        const workspaceRoot =
            baseDir ||
            vscode.workspace?.workspaceFolders?.[0]?.uri?.fsPath ||
            extPath ||
            '';

        // Clear prior nested dashboard leaves (config reload without full rescan).
        for (const [, fileItem] of this.fileExplorerRoot.getFileItemMap()) {
            const kept = fileItem.children.filter(c => !c.dashboardDef);
            if (kept.length !== fileItem.children.length) {
                fileItem.children = kept;
            }
        }

        const explorerPaths = [...this.fileExplorerRoot.getFileItemMap().keys()];
        if (explorerPaths.length === 0 || this._dashboards.length === 0) {
            return;
        }

        for (const def of this._dashboards) {
            const { effective, htmlBody } = this.effectiveDashboardDefForTree(def, workspaceRoot);
            if (!shouldShowDashboardInFileExplorer(effective)) {
                continue;
            }
            // Nested leaves bind to one parent file. Skip multi-file dashboards unless
            // the author set fileExplorer: true as an explicit override.
            if (effective.fileExplorer !== true && !isSingleFileDashboard(effective, htmlBody)) {
                continue;
            }

            let matches: string[] = [];
            if (effective.files && effective.files.length > 0) {
                matches = listDashboardExplorerMatches(effective, explorerPaths, extPath);
            } else if (effective.glob) {
                try {
                    const uris = await vscode.workspace.findFiles(effective.glob);
                    matches = intersectDashboardGlobWithExplorer(
                        uris.map((u: { fsPath: string }) => u.fsPath),
                        explorerPaths
                    );
                } catch (err) {
                    console.warn(`Dashboard glob "${effective.glob}" failed:`, err);
                    matches = [];
                }
            } else if (effective.match) {
                matches = listDashboardExplorerMatches(effective, explorerPaths, extPath);
            }

            for (const filePath of matches) {
                const fileItem = this.fileExplorerRoot.findFileItem(filePath);
                if (!fileItem) {
                    continue;
                }
                const exists = fileItem.children.some(c => c.dashboardDef?.name === def.name);
                if (exists) {
                    continue;
                }
                fileItem.addChild(createDashboardTreeItem(def, { filePath }));
                if (fileItem.collapsibleState === vscode.TreeItemCollapsibleState.None) {
                    fileItem.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
                }
            }
        }
    }

    /**
     * Validates an auto-plot configuration object
     * Supports both PlotSettings and GridSettings for backward compatibility
     */
    private validateAutoPlotConfig(config: any): config is AutoPlotConfig {
        if (!config || typeof config !== 'object') {
            return false;
        }

        // Check if it's an array (invalid)
        if (Array.isArray(config)) {
            return false;
        }

        for (const [pattern, settingsArray] of Object.entries(config)) {
            if (typeof pattern !== 'string') {
                return false;
            }

            // Dashboards / templates / formats are name->definition maps (not arrays); validated separately.
            if (
                pattern === VS_DASHBOARDS_CONFIG_KEY ||
                pattern === VS_TEMPLATES_CONFIG_KEY ||
                pattern === VS_FORMATS_CONFIG_KEY
            ) {
                if (Array.isArray(settingsArray) || typeof settingsArray !== 'object' || settingsArray === null) {
                    return false;
                }
                continue;
            }
            
            if (!Array.isArray(settingsArray)) {
                return false;
            }

            if (pattern === VS_OVERLAYS_CONFIG_KEY) {
                for (const settings of settingsArray) {
                    if (!PlotSettings.isValid(settings) || !PlotSettings.isOverlay(settings)) {
                        return false;
                    }
                    if (GridSettings.isValid(settings)) {
                        return false;
                    }
                }
                continue;
            }

            for (const settings of settingsArray) {
                // Check if it's a valid PlotSettings (backward compatible)
                const isPlotSettings = PlotSettings.isValid(settings);
                // Check if it's a valid GridSettings (new feature)
                const isGridSettings =  GridSettings.isValid(settings);
                
                if (!isPlotSettings && !isGridSettings) {
                    return false;
                }
            }
        }

        return true;
    }

    /** Dashboard definitions loaded from `.vscode/vsplotter.json` (`__dashboards__` key). */
    getDashboards(): DashboardDef[] {
        return [...this._dashboards];
    }

    /** Structured errors for `__dashboards__` entries skipped during the last config load. */
    getDashboardErrors(): DashboardParseError[] {
        return [...this._dashboardErrors];
    }

    /** Loaded auto-plot / reserved-key configs (for format-registry sync). */
    getAutoPlotConfigs(): AutoPlotConfig[] {
        return [...this._autoPlotConfigs];
    }

    /** Template sources loaded from `.vscode/vsplotter.json` (`__templates__` key). */
    getTemplates(): DashboardTemplateDef[] {
        return [...this._templates];
    }

    /**
     * Suppresses config-file watcher reloads while `fn` runs (and briefly after), so a local
     * write + explicit {@link reloadAutoPlotConfigs} does not race a second rebuild.
     */
    async withConfigWatcherSuppressed<T>(fn: () => Promise<T>): Promise<T> {
        this._suppressConfigWatcherDepth++;
        try {
            return await fn();
        } finally {
            // Watcher events from our write can arrive after the write Promise resolves.
            setTimeout(() => {
                this._suppressConfigWatcherDepth = Math.max(0, this._suppressConfigWatcherDepth - 1);
            }, 300);
        }
    }

    private pruneAutoConfigTreeNodes(): void {
        const drop = (items: PlotTreeItem[]): PlotTreeItem[] =>
            items.filter(item => !item.fromAutoConfig);
        this.settingsRoot.children = drop(this.settingsRoot.children);
        for (const fileNode of this.savedPlotsRoot.children) {
            fileNode.children = drop(fileNode.children);
        }
        for (const [, fileItem] of this.fileExplorerRoot.getFileItemMap()) {
            fileItem.children = drop(fileItem.children);
        }
        if (this.gridSettingsRoot) {
            this.gridSettingsRoot.children = drop(this.gridSettingsRoot.children);
        }
        this.savedPlotsRoot.pruneEmptyFileFolders();
    }

    /** Reloads `.vscode/vsplotter.json` (auto-plots, dashboards, templates) and refreshes the tree. */
    async reloadAutoPlotConfigs(vscode: any = require('vscode')): Promise<void> {
        const run = async () => {
            await this.loadAutoPlotConfigs(vscode);
            this.withTreeRefreshSuspended(() => {
                this.pruneAutoConfigTreeNodes();
                this.syncFileMetadata(vscode);
                this.applyOverlayAutoConfigs();
            });
            await this.attachFileExplorerDashboards(vscode);
            this.fireTreeDataChanged();
        };
        // Serialize so an explicit reload and a config-watcher reload cannot rebuild
        // TreeItem ids concurrently ("Element with id … is already registered").
        const next = this._configReloadChain.then(run, run);
        this._configReloadChain = next.then(() => undefined, () => undefined);
        await next;
    }

    /**
     * Applies auto-plot configurations to a file if it matches any patterns
     * Supports both PlotSettings and GridSettings
     */
    private applyAutoPlotConfigs(filePath: string, vscode: any): void {
        for (const config of this._autoPlotConfigs) {
            for (const [pattern, settingsArray] of Object.entries(config)) {
                try {
                    if (
                        pattern === VS_OVERLAYS_CONFIG_KEY ||
                        pattern === VS_DASHBOARDS_CONFIG_KEY ||
                        pattern === VS_TEMPLATES_CONFIG_KEY ||
                        pattern === VS_FORMATS_CONFIG_KEY
                    ) {
                        continue;
                    }
                    // Special case: empty pattern adds settings to settingsRoot only
                    if (pattern === '') {
                        for (const object of settingsArray) {
                            const objAny = object as any;
                            if (GridSettings.isValid(objAny)) {
                                const gridSettings = new GridSettings(objAny.gridOptions, objAny.userOptions, objAny.title);
                                this.addGridItem('', gridSettings, true);
                            } else {
                                const ps = PlotSettings.fromJSON(objAny);
                                if (PlotSettings.isOverlay(ps)) {
                                    this.addOverlayToTree(ps);
                                } else {
                                    this.addItem('', ps, { updateAutoConfig: false, fromAutoConfig: true });
                                }
                            }
                        }
                    } else {
                        const regex = new RegExp(pattern);
                        if (regex.test(filePath)) {
                            for (const object of settingsArray) {
                                const objAny = object as any;
                                if (GridSettings.isValid(objAny)) {
                                    const gridSettings = new GridSettings(objAny.gridOptions, objAny.userOptions, objAny.title);
                                    this.addGridItem(filePath, gridSettings, true);
                                } else if (PlotSettings.isValid(objAny) && PlotSettings.isOverlay(objAny)) {
                                    // Overlays are not tied to one path: use "" or __overlays__ instead of file-regex keys.
                                    continue;
                                } else {
                                    this.addItem(filePath, PlotSettings.fromJSON(objAny), { updateAutoConfig: false, fromAutoConfig: true });
                                }
                            }
                        }
                    }
                } catch (error) {
                    console.warn(`Invalid regex pattern "${pattern}":`, error);
                }
            }
        }
    }

    /**
     * Initializes the file explorer with workspace scanning
     */
    async initialize(vscode: any = require('vscode')): Promise<void> {
        // Load auto-plot configurations first
        await this.loadAutoPlotConfigs(vscode);
        
        // Initialize file explorer (this will also set up file watchers if enabled)
        await this.fileExplorerRoot.initializeExplorer(vscode);
        
        // Sync metadata without a refresh storm; one fire at the end.
        this.withTreeRefreshSuspended(() => {
            this.syncFileMetadata(vscode);
            this.applyOverlayAutoConfigs();
        });
        await this.attachFileExplorerDashboards(vscode);

        // Set up config file watchers
        this.setupConfigWatchers(vscode);

        this.fireTreeDataChanged();
    }

    /**
     * Re-syncs metadata (saved plots, grid settings, auto-configs) onto file nodes
     * in the file explorer. Called after any tree rebuild to restore associations
     * without losing data from savedPlotsRoot or _gridSettingsMap.
     */
    syncFileMetadata(vscode: any = require('vscode')): void {
        for (const [filePath, fileItem] of this.fileExplorerRoot.getFileItemMap()) {
            // Re-attach saved plots from the canonical savedPlotsRoot store
            const savedPlots = this.savedPlotsRoot.getSavedPlotsForFile(filePath);
            for (const plotItem of savedPlots) {
                if (plotItem.settings && 'x' in plotItem.settings && 'y' in plotItem.settings) {
                    const plotSettings = plotItem.settings as PlotSettings;
                    // Check if already exists on the file node (addSavedPlot deduplicates)
                    const exists = fileItem.children.find(c => c.settings?.json === plotSettings.json);
                    if (!exists) {
                        const newPlotItem = new PlotTreeItem(plotSettings.title, filePath, plotSettings, TreeIdScope.Explorer);
                        fileItem.addChild(newPlotItem);
                    }
                }
            }

            // Re-attach grid settings
            const gridSettings = this._gridSettingsMap.get(filePath);
            if (gridSettings) {
                const exists = fileItem.children.find(c => c.settings?.json === gridSettings.json);
                if (!exists) {
                    const gridItem = new PlotTreeItem(gridSettings.title || 'Grid Settings', filePath, gridSettings, TreeIdScope.Explorer);
                    fileItem.addChild(gridItem);
                }
            }
        }

        // Apply auto-plot configs to all files
        this.applyAutoPlotConfigsToAllFiles(vscode);
    }

    /**
     * Watches .vscode/vsplotter.json files for changes and reloads configs per-workspace
     */
    private setupConfigWatchers(vscode: any): void {
        // Dispose existing config watchers
        for (const w of this._configWatchers) { w.dispose(); }
        this._configWatchers = [];

        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) { return; }

        for (const folder of workspaceFolders) {
            try {
                const pattern = new vscode.RelativePattern(folder, '.vscode/vsplotter.json');
                const watcher = vscode.workspace.createFileSystemWatcher(pattern);

                const reloadConfig = async () => {
                    if (this._suppressConfigWatcherDepth > 0) {
                        return;
                    }
                    await this.reloadAutoPlotConfigs(vscode);
                };

                watcher.onDidChange(reloadConfig);
                watcher.onDidCreate(reloadConfig);
                watcher.onDidDelete(reloadConfig);
                this._configWatchers.push(watcher);
            } catch (error) {
                console.warn('Failed to create config watcher for', folder.uri.fsPath, error);
            }
        }
    }

    /**
     * Applies auto-plot configurations to all files in the file explorer
     */
    private applyAutoPlotConfigsToAllFiles(vscode: any): void {
        const applyToTreeItem = (item: PlotTreeItem) => {
            if (item.filename && item.contextValue === 'file') {
                this.applyAutoPlotConfigs(item.filename, vscode);
            }
            for (const child of item.children) {
                applyToTreeItem(child);
            }
        };

        applyToTreeItem(this.fileExplorerRoot);
    }

    /**
     * Registers overlay entries from loaded `__overlays__` config into the tree (does not duplicate `_autoPlotConfigs`).
     */
    applyOverlayAutoConfigs(): void {
        for (const config of this._autoPlotConfigs) {
            const arr = config[VS_OVERLAYS_CONFIG_KEY];
            if (!Array.isArray(arr)) {
                continue;
            }
            for (const object of arr) {
                const objAny = object as any;
                if (PlotSettings.isValid(objAny) && PlotSettings.isOverlay(objAny)) {
                    const ps = object instanceof PlotSettings ? object as PlotSettings : PlotSettings.fromJSON(objAny);
                    this.addOverlayToTree(ps);
                }
            }
        }
    }

    /**
     * Gets the tree item for a given element.
     * @param element - The PlotTreeItem to get.
     * @returns The tree item or a promise that resolves to the tree item.
     */
    getTreeItem(element: PlotTreeItem): vscode.TreeItem | Thenable<vscode.TreeItem> {
        if (element.settings && 'x' in element.settings && 'y' in element.settings) {
            applyPlotTreeSubplotPresentation(element, element.settings as PlotSettings);
        }
        return element;
    }

    /**
     * Gets the children of a given element.
     * @param element - The parent PlotTreeItem. If undefined, returns root elements.
     * @returns An array of child PlotTreeItems or null.
     */
    getChildren(element?: PlotTreeItem): vscode.ProviderResult<PlotTreeItem[]> {
        if (element) {
            return element.children;
        }
        return [
            this.fileExplorerRoot,
            this.savedPlotsRoot,
            this.settingsRoot,
            this.gridSettingsRoot,
            this.dashboardsRoot,
            this.formatsRoot
        ];
    }

    /**
     * Required for {@link vscode.TreeView.reveal}. Walks known roots to find the parent.
     */
    getParent(element: PlotTreeItem): vscode.ProviderResult<PlotTreeItem> {
        const roots = [
            this.fileExplorerRoot,
            this.savedPlotsRoot,
            this.settingsRoot,
            this.gridSettingsRoot,
            this.dashboardsRoot,
            this.formatsRoot
        ];
        if (roots.includes(element)) {
            return undefined;
        }
        const findParent = (node: PlotTreeItem): PlotTreeItem | undefined => {
            for (const child of node.children) {
                if (child === element) {
                    return node;
                }
                const nested = findParent(child);
                if (nested) {
                    return nested;
                }
            }
            return undefined;
        };
        for (const root of roots) {
            const parent = findParent(root);
            if (parent) {
                return parent;
            }
        }
        return undefined;
    }

    /**
     * Adds a new plot item to the tree.
     * If a file node doesn't exist for the given filename, it creates one.
     * @param filename - The full path of the file associated with the plot. Empty string for global settings.
     * @param settings - The PlotSettings for the new plot.
     * @param options.updateAutoConfig - When false, skip mirroring into `_autoPlotConfigs` (config reload apply).
     */
    addItem(filename: string, settings : PlotSettings, options?: { updateAutoConfig?: boolean; fromAutoConfig?: boolean }) {
        const updateAutoConfig = options?.updateAutoConfig !== false;
        const fromAutoConfig = options?.fromAutoConfig === true;

        if (settings && PlotSettings.isOverlay(settings)) {
            this.addOverlayPlot(settings);
            return;
        }

        if (settings && PlotSettings.isOverlayTemplate(settings)) {
            let templateNode = this.settingsRoot.findOverlayTemplateItem(settings);
            if (!templateNode) {
                templateNode = new PlotTreeItem(settings.title, undefined, settings, TreeIdScope.Settings);
                this.settingsRoot.addOverlayTemplateItem(templateNode);
                this.fireTreeDataChanged();
            }
            return;
        }

        let settingsNode = this.settingsRoot.children.find(item => settings && item.settings?.json === settings.json);
        let changed = false;

        // Add a node for the settings
        if (settings && !settingsNode) {
            settingsNode = new PlotTreeItem(settings.title, undefined, settings, TreeIdScope.Settings);
            if (fromAutoConfig) {
                settingsNode.fromAutoConfig = true;
            }
            this.settingsRoot.addChild(settingsNode);
            changed = true;
        }

        // Add saved plot under its associated file in the file explorer (only if filename is not empty)
        if (settings && PlotSettings.isValid(settings) && filename !== '') {
            if (this.fileExplorerRoot.addSavedPlot(filename, settings, fromAutoConfig)) {
                changed = true;
            }
            if (this.savedPlotsRoot.addSavedPlot(filename, settings, fromAutoConfig)) {
                changed = true;
            }
            
            // Add to auto-plot configs for easy saving to JSON files
            if (updateAutoConfig) {
                this.addToAutoPlotConfigs(filename, settings);
            }
        }

        if (changed) {
            this.fireTreeDataChanged();
        }
    }

    /**
     * Adds overlay plot to Saved Settings, Saved Plots → Overlays, and in-memory `__overlays__` auto-config (for export).
     */
    addOverlayPlot(settings: PlotSettings): void {
        if (!PlotSettings.isOverlay(settings)) {
            return;
        }
        const template = PlotSettings.asOverlayTemplate(settings);
        let settingsNode = this.settingsRoot.findOverlayTemplateItem(settings);
        let changed = false;
        if (!settingsNode) {
            settingsNode = new PlotTreeItem(template.title, undefined, template, TreeIdScope.Settings);
            this.settingsRoot.addOverlayTemplateItem(settingsNode);
            changed = true;
        }
        this.savedPlotsRoot.addOverlayPlot(settings);
        this.addToOverlaysAutoPlotConfigs(settings);
        changed = true;
        if (changed) {
            this.fireTreeDataChanged();
        }
    }

    /**
     * Adds overlay to tree + Saved Settings only (used when applying loaded `__overlays__` without duplicating `_autoPlotConfigs`).
     */
    private addOverlayToTree(settings: PlotSettings): void {
        if (!PlotSettings.isOverlay(settings)) {
            return;
        }
        const template = PlotSettings.asOverlayTemplate(settings);
        let settingsNode = this.settingsRoot.findOverlayTemplateItem(settings);
        let changed = false;
        if (!settingsNode) {
            settingsNode = new PlotTreeItem(template.title, undefined, template, TreeIdScope.Settings);
            this.settingsRoot.addOverlayTemplateItem(settingsNode);
            changed = true;
        }
        this.savedPlotsRoot.addOverlayPlot(settings);
        if (changed) {
            this.fireTreeDataChanged();
        }
    }

    replaceOverlayInAutoConfig(oldSettings: PlotSettings, newSettings: PlotSettings): void {
        if (!PlotSettings.isOverlay(oldSettings) || !PlotSettings.isOverlay(newSettings)) {
            return;
        }
        this.removeFromOverlaysAutoPlotConfigs(oldSettings);
        this.addToOverlaysAutoPlotConfigs(newSettings);
    }

    /**
     * Adds a new grid settings item to the tree.
     * @param filename - The full path of the file associated with the grid settings. Empty string for global settings.
     * @param settings - The GridSettings for the grid.
     */
    addGridItem(filename: string, settings: GridSettings, fromAutoConfig?: boolean) {
        let settingsNode = this.gridSettingsRoot.children.find(item => settings && item.settings?.json === settings.json);
        let changed = false;

        // Add a node for the grid settings
        if (settings && !settingsNode) {
            const gridNode = new PlotTreeItem(settings.title || 'Grid Settings', undefined, settings, TreeIdScope.GridSettings);
            gridNode.contextValue = 'gridSettings';
            if (fromAutoConfig) {
                gridNode.fromAutoConfig = true;
            }
            gridNode.tooltip = settings.tooltip;
            gridNode.command = {
                command: 'vsplotter.createNewGrid',
                title: 'Create new grid from saved settings',
                arguments: [settings]
            };
            this.gridSettingsRoot.addChild(gridNode);
            changed = true;
        }

        // Add saved grid settings under its associated file in the file explorer (only if filename is not empty)
        if (settings && GridSettings.isValid(settings) && filename !== '') {
            if (this.fileExplorerRoot.addSavedGrid(filename, settings, fromAutoConfig)) {
                changed = true;
            }
            const prev = this._gridSettingsMap.get(filename);
            if (!prev || prev.json !== settings.json) {
                this._gridSettingsMap.set(filename, settings);
                changed = true;
            }
        }

        if (changed) {
            this.fireTreeDataChanged();
        }
    }

    /**
     * Gets the grid settings for a specific file
     */
    getGridSettings(filename: string): GridSettings | undefined {
        return this._gridSettingsMap.get(filename);
    }

    /**
     * Collects file-pattern grid presets from auto-config that match `filePath`.
     * Global (`""`) entries are intentionally excluded — they are Saved Grid Settings
     * tree presets only (click to apply), matching how plot presets under `""` work.
     */
    collectAutoConfigGridSettings(filePath: string): GridSettings[] {
        return this.collectAutoConfigGridSettingsSplit(filePath).patterned;
    }

    /**
     * Separates global (`""`) tree presets from file-pattern matches.
     * Prefer {@link collectAutoConfigGridSettings} for auto-apply merges.
     */
    collectAutoConfigGridSettingsSplit(filePath: string): {
        globals: GridSettings[];
        patterned: GridSettings[];
    } {
        const globals: GridSettings[] = [];
        const patterned: GridSettings[] = [];
        const appendGridSettings = (target: GridSettings[], settingsArray: AutoConfigSettings[]) => {
            for (const object of settingsArray) {
                const objAny = object as any;
                if (GridSettings.isValid(objAny)) {
                    target.push(new GridSettings(objAny.gridOptions, objAny.userOptions, objAny.title));
                }
            }
        };

        for (const config of this._autoPlotConfigs) {
            for (const [pattern, settingsArray] of Object.entries(config)) {
                if (
                    pattern === VS_OVERLAYS_CONFIG_KEY ||
                    pattern === VS_DASHBOARDS_CONFIG_KEY ||
                    pattern === VS_TEMPLATES_CONFIG_KEY ||
                    pattern === VS_FORMATS_CONFIG_KEY
                ) {
                    continue;
                }
                if (pattern === '') {
                    appendGridSettings(globals, settingsArray);
                }
            }
        }

        if (filePath) {
            for (const config of this._autoPlotConfigs) {
                for (const [pattern, settingsArray] of Object.entries(config)) {
                    if (
                        pattern === '' ||
                        pattern === VS_OVERLAYS_CONFIG_KEY ||
                        pattern === VS_DASHBOARDS_CONFIG_KEY ||
                        pattern === VS_TEMPLATES_CONFIG_KEY ||
                        pattern === VS_FORMATS_CONFIG_KEY
                    ) {
                        continue;
                    }
                    try {
                        const regex = new RegExp(pattern);
                        if (regex.test(filePath)) {
                            appendGridSettings(patterned, settingsArray);
                        }
                    } catch (error) {
                        console.warn(`Invalid regex pattern "${pattern}":`, error);
                    }
                }
            }
        }

        return { globals, patterned };
    }

    /**
     * Resolves effective grid options for a file: workspace defaults → (optional) file-pattern
     * auto-config → explicit preset.
     *
     * File-pattern presets merge only when `vsplotter.gridAutoApplyFilePatternPresets` is true
     * (default false), or when `options.includeAutoConfig` is forced true. Click a Saved Grid
     * Settings / file tree preset to apply one explicitly regardless of that setting.
     *
     * Global (`""`) grid entries are **never** auto-merged (tree-only, like plot presets
     * under `""`).
     *
     * Pass `{ includeAutoConfig: false }` for embedded dashboard grids so demo / file-pattern
     * presets (e.g. pagination) do not override `vsplotter.gridOptions.*` or widget `gridOptions`.
     */
    resolveEffectiveGridSettings(
        filePath: string,
        userSettings: UserSettings,
        explicit?: GridSettings,
        options?: { includeAutoConfig?: boolean }
    ): ResolvedGridSettings {
        let gridOptions: GridOptions = { ...userSettings.gridOptions };
        let userOptions: GridUserOptions = { ...userSettings.gridUserOptions };
        let title: string | undefined;

        const includeAutoConfig = options?.includeAutoConfig ?? userSettings.gridAutoApplyFilePatternPresets;
        if (includeAutoConfig) {
            for (const gridSettings of this.collectAutoConfigGridSettings(filePath)) {
                if (gridSettings.gridOptions) {
                    gridOptions = { ...gridOptions, ...gridSettings.gridOptions };
                }
                userOptions = mergeGridUserOptions(userOptions, gridSettings.userOptions);
            }
        }

        if (explicit) {
            if (explicit.gridOptions) {
                gridOptions = { ...gridOptions, ...explicit.gridOptions };
            }
            userOptions = mergeGridUserOptions(userOptions, explicit.userOptions);
            if (explicit.title) {
                title = explicit.title;
            }
        }

        return { gridOptions, userOptions, title };
    }

    /**
     * Adds a plot configuration to the auto-plot configs for easy saving to JSON files.
     * @param filename - The full path of the file associated with the plot.
     * @param settings - The PlotSettings for the plot.
     */
    private addToAutoPlotConfigs(filename: string, settings: PlotSettings): void {
        if (!filename || !settings) {
            return;
        }

        // Generate a file pattern based on the file extension
        const filePattern = this.generateFilePattern(filename);
        
        // Find existing config for this pattern or create a new one
        let existingConfig = this._autoPlotConfigs.find(config => config.hasOwnProperty(filePattern));
        
        if (existingConfig) {
            // Add to existing config if not already present
            const existingSettings = existingConfig[filePattern];
            const settingsJson = settings.json;
            const alreadyExists = existingSettings.some(s => s.json === settingsJson);
            
            if (!alreadyExists) {
                existingSettings.push(settings);
            }
        } else {
            // Create new config entry
            const newConfig: AutoPlotConfig = {
                [filePattern]: [settings]
            };
            this._autoPlotConfigs.push(newConfig);
        }
    }

    private gridSettingsJsonKey(s: any): string {
        if (s && typeof s.json === 'string') {
            return s.json;
        }
        if (GridSettings.isValid(s)) {
            return new GridSettings(s.gridOptions, s.userOptions, s.title).json;
        }
        return JSON.stringify(s);
    }

    /**
     * Upserts a grid configuration into the auto-plot configs under the file's generated pattern.
     * When `previous` is provided, that entry is replaced in place; otherwise a duplicate of
     * `next` (by JSON) is avoided. Plot entries in the same pattern bucket are left untouched.
     * Also syncs the tree / `_gridSettingsMap` via {@link addGridItem}.
     */
    upsertGridInAutoPlotConfigs(filename: string, next: GridSettings, previous?: GridSettings): void {
        if (!filename || !next || !GridSettings.isValid(next)) {
            return;
        }

        const filePattern = this.generateFilePattern(filename);
        let existingConfig = this._autoPlotConfigs.find(config =>
            Object.prototype.hasOwnProperty.call(config, filePattern)
        );

        if (!existingConfig) {
            existingConfig = { [filePattern]: [] };
            this._autoPlotConfigs.push(existingConfig);
        }

        const bucket = existingConfig[filePattern];
        const nextJson = next.json;
        const previousJson = previous ? previous.json : undefined;

        const filtered = bucket.filter(s => {
            if (!GridSettings.isValid(s)) {
                return true; // keep plot / non-grid entries
            }
            const key = this.gridSettingsJsonKey(s);
            if (previousJson !== undefined && key === previousJson) {
                return false;
            }
            if (previousJson === undefined && key === nextJson) {
                return false;
            }
            // When replacing, also drop an identical next that already exists (avoid dupes)
            if (previousJson !== undefined && key === nextJson) {
                return false;
            }
            return true;
        });

        filtered.push(next);
        existingConfig[filePattern] = filtered;

        if (previous && GridSettings.isValid(previous)) {
            this.fileExplorerRoot.removeSavedGrid(filename, previous);
            this.gridSettingsRoot.children = this.gridSettingsRoot.children.filter(
                child => child.settings?.json !== previous.json
            );
        }

        this.addGridItem(filename, next);
    }

    /**
     * Drop a plot from File Explorer / Saved Plots / Saved Plot Settings for one file
     * (session node cleanup before a workspace-config reload).
     */
    removePlotNodesForFile(filename: string, settings: PlotSettings): void {
        if (!filename || !settings) {
            return;
        }
        this.fileExplorerRoot.removeSavedPlot(filename, settings);
        const fileNode = this.savedPlotsRoot.getFileNode(filename);
        if (fileNode) {
            fileNode.children = fileNode.children.filter(child => child.settings?.json !== settings.json);
            this.savedPlotsRoot.pruneEmptyFileFolders();
        }
        this.settingsRoot.children = this.settingsRoot.children.filter(
            child => child.settings?.json !== settings.json
        );
        this.fireTreeDataChanged();
    }

    /**
     * Drop a grid preset from File Explorer / Saved Grid Settings / the per-file map.
     */
    removeGridNodesForFile(filename: string, settings: GridSettings): void {
        if (!filename || !settings) {
            return;
        }
        this.fileExplorerRoot.removeSavedGrid(filename, settings);
        this.gridSettingsRoot.children = this.gridSettingsRoot.children.filter(
            child => child.settings?.json !== settings.json
        );
        const stored = this._gridSettingsMap.get(filename);
        if (stored && stored.json === settings.json) {
            this._gridSettingsMap.delete(filename);
        }
        this.fireTreeDataChanged();
    }

    /**
     * Removes a plot configuration from the auto-plot configs.
     * @param filename - The full path of the file associated with the plot.
     * @param settings - The PlotSettings for the plot.
     */
    private removeFromAutoPlotConfigs(filename: string, settings: PlotSettings): void {
        if (!filename || !settings) {
            return;
        }

        // Generate the file pattern for this file
        const filePattern = this.generateFilePattern(filename);
        
        // Find the config for this pattern
        const configIndex = this._autoPlotConfigs.findIndex(config => config.hasOwnProperty(filePattern));
        
        if (configIndex !== -1) {
            const config = this._autoPlotConfigs[configIndex];
            const settingsArray = config[filePattern];
            
            // Remove the specific settings
            const updatedSettings = settingsArray.filter(s => s.json !== settings.json);
            
            if (updatedSettings.length === 0) {
                // If no settings left for this pattern, remove the entire config
                this._autoPlotConfigs.splice(configIndex, 1);
            } else {
                // Update the config with the remaining settings
                config[filePattern] = updatedSettings;
            }
        }
    }

    private overlaySettingsJsonKey(s: any): string {
        if (s && typeof s.json === 'string') {
            return s.json;
        }
        if (PlotSettings.isValid(s)) {
            return JSON.stringify(PlotSettings.fromJSON(s).toJSON());
        }
        return JSON.stringify(s);
    }

    private addToOverlaysAutoPlotConfigs(settings: PlotSettings): void {
        if (!settings || !PlotSettings.isOverlay(settings)) {
            return;
        }
        let bucket = this._autoPlotConfigs.find(c => Object.prototype.hasOwnProperty.call(c, VS_OVERLAYS_CONFIG_KEY));
        if (!bucket) {
            bucket = { [VS_OVERLAYS_CONFIG_KEY]: [settings] };
            this._autoPlotConfigs.push(bucket);
            return;
        }
        const existingSettings = bucket[VS_OVERLAYS_CONFIG_KEY] as PlotSettings[];
        const settingsJson = settings.json;
        const alreadyExists = existingSettings.some(s => this.overlaySettingsJsonKey(s) === settingsJson);
        if (!alreadyExists) {
            existingSettings.push(settings);
        }
    }

    private removeFromOverlaysAutoPlotConfigs(settings: PlotSettings): void {
        if (!settings) {
            return;
        }
        const targetJson = settings.json;
        for (let i = this._autoPlotConfigs.length - 1; i >= 0; i--) {
            const config = this._autoPlotConfigs[i];
            const arr = config[VS_OVERLAYS_CONFIG_KEY] as any[] | undefined;
            if (!arr) {
                continue;
            }
            const updated = arr.filter(s => this.overlaySettingsJsonKey(s) !== targetJson);
            if (updated.length === 0) {
                delete config[VS_OVERLAYS_CONFIG_KEY];
            } else {
                config[VS_OVERLAYS_CONFIG_KEY] = updated;
            }
            if (Object.keys(config).length === 0) {
                this._autoPlotConfigs.splice(i, 1);
            }
        }
    }

    /**
     * Generates a file pattern based on the file extension.
     * @param filename - The full path of the file.
     * @returns A regex pattern string for matching similar files.
     */
    private generateFilePattern(filename: string): string {
        const ext = path.extname(filename).toLowerCase();
        
        // Create a pattern that matches files with the same extension
        // and similar naming patterns
        const basename = path.basename(filename, ext);
        
        // Escape special regex characters in the basename
        const escapedBasename = basename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        
        // Create a pattern that matches files with similar names and the same extension
        return `.*${escapedBasename}.*\\${ext}$`;
    }

    deleteItem(item: PlotTreeItem) {

        if (item === this.settingsRoot) {
            this.settingsRoot.clearStructure();
        } else if (item === this.fileExplorerRoot || item === this.gridSettingsRoot) {
            item.children = [];
        }
        if (item === this.savedPlotsRoot) {
            this.savedPlotsRoot.clearSavedPlotsStructure();
        }

        if (item.settings && 'x' in item.settings && 'y' in item.settings) {
            // This is a PlotSettings
            const plotSettings = item.settings as PlotSettings;
            if (item.filename) {
                // This is a plot item - remove it from its associated file
                this.fileExplorerRoot.removeSavedPlot(item.filename, plotSettings);
                // Also remove from the flat saved plots structure
                this.savedPlotsRoot.removeSavedPlot(plotSettings);
                
                // Also remove from auto-plot configs
                this.removeFromAutoPlotConfigs(item.filename, plotSettings);
            } else if (PlotSettings.isOverlay(plotSettings)) {
                this.savedPlotsRoot.removeOverlayPlot(plotSettings);
                this.removeFromOverlaysAutoPlotConfigs(plotSettings);
                this.settingsRoot.removeOverlayTemplate(plotSettings);
            } else {
                // This is a plot settings item
                this.settingsRoot.children = this.settingsRoot.children.filter(plot => plot.settings?.json !== item.settings?.json);
            }
        }

        // Handle grid settings deletion
        if (item.settings && GridSettings.isValid(item.settings)) {
            const gridSettings = item.settings as GridSettings;
            
            // Remove from file explorer if it has a filename
            if (item.filename) {
                this.fileExplorerRoot.removeSavedGrid(item.filename, gridSettings);
            }
            
            // Remove from grid settings root
            this.gridSettingsRoot.children = this.gridSettingsRoot.children.filter(
                child => child.settings?.json !== gridSettings.json
            );
            
            // Remove from grid settings map
            for (const [filename, storedSettings] of this._gridSettingsMap.entries()) {
                if (storedSettings.json === gridSettings.json) {
                    this._gridSettingsMap.delete(filename);
                }
            }
        }

        this.fireTreeDataChanged();
    }


    /**
     * Collapse every non-leaf in the Plots tree (File Explorer folders, Saved Plots,
     * Settings, Dashboards, Formats). Used after Refresh so VS Code's id-based
     * expansion restore cannot reopen nested folders.
     */
    collapseAllCollapsibleNodes(): void {
        const walk = (item: PlotTreeItem): void => {
            if (item.collapsibleState !== vscode.TreeItemCollapsibleState.None) {
                item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
            }
            for (const child of item.children) {
                walk(child);
            }
        };
        for (const root of this.getChildren() as PlotTreeItem[]) {
            walk(root);
        }
    }

    /**
     * Triggers a tree data update
     */
    refresh(): void {
        this.fireTreeDataChanged();
    }

    /**
     * Disposes of resources
     */
    dispose(): void {
        this.fileExplorerRoot.dispose();
        this._formatsRegistrySub?.dispose();
        this._formatsRegistrySub = undefined;
        for (const w of this._configWatchers) { w.dispose(); }
        this._configWatchers = [];
    }
};

// Line color name, Fill rgba
export type SeriesColor = readonly [lineName: string, fillRgba: string];

// Default colors for series
/**
 * Generates default colors for plot series.
 * Each color is represented by a tuple of line color name and fill RGBA value.
 */
export const DEFAULT_COLORS : SeriesColor[] = [
    ['Blue', 'rgba(0, 0, 255, 0.025)'],
    ['Red', 'rgba(255, 0, 0, 0.025)'],
    ['Green', 'rgba(0, 128, 0, 0.025)'],
    ['Orange', 'rgba(255, 165, 0, 0.025)'],
    ['Maroon', 'rgba(128, 0, 0, 0.025)'],
    ['Cyan', 'rgba(0, 255, 255, 0.025)'],
    ['White', 'rgba(255, 255, 255, 0.025)'],
    ['Yellow', 'rgba(255, 255, 0, 0.025)'],
    ['Violet', 'rgba(238, 130, 238, 0.025)'],
    ['Purple', 'rgba(128, 0, 128, 0.025)'],
    ['Aqua', 'rgba(0, 255, 255, 0.025)'],
    ['Lime', 'rgba(0, 255, 0, 0.025)'],
    ['Olive', 'rgba(128, 128, 0, 0.025)'],
    ['Fuchsia', 'rgba(255, 0, 255, 0.025)'],
    ['Navy', 'rgba(0, 0, 128, 0.025)'],
    ['Silver', 'rgba(192, 192, 192, 0.025)'],
    ['Teal', 'rgba(0, 128, 128, 0.025)'],
    ['Magenta', 'rgba(255, 0, 255, 0.025)'],
    ['Indigo', 'rgba(75, 0, 130, 0.025)'],
    ['Turquoise', 'rgba(64, 224, 208, 0.025)']
];

/**
 * Validates the format of the color entries in a SeriesColor array.
 * Each entry should be a tuple of [lineName: string, fillRgba: string].
 * @param colors - The array of colors to validate.
 * @returns true if all entries are valid; false otherwise.
 */
function validateSeriesColors(colors: SeriesColor[]): boolean {
    return colors.every(color => 
        Array.isArray(color) && 
        color.length === 2 && 
        typeof color[0] === 'string' && 
        typeof color[1] === 'string' && 
        /^rgba\(\d{1,3}, \d{1,3}, \d{1,3}, (0(\.\d+)?|1(\.0+)?)\)$/.test(color[1])
    );
}

// Array of supported file extensions
export const SUPPORTED_FILE_TYPES = ['.csv', '.json'];

/**
 * Disambiguates file paths by progressively adding parent directory segments
 * until all labels are unique. For example, given:
 *   ['/a/run1/data/file.csv', '/a/run2/data/file.csv']
 * returns: ['run1/data/file', 'run2/data/file']
 *
 * @param filePaths - Array of full file paths
 * @returns Array of minimal unique display labels (no extension)
 */
export function disambiguateFilePaths(filePaths: string[]): string[] {
    const segments = filePaths.map(fp => {
        const parts = fp.replace(/\\/g, '/').split('/');
        const last = parts[parts.length - 1];
        const ext = path.extname(last);
        parts[parts.length - 1] = ext ? last.slice(0, -ext.length) : last;
        return parts;
    });

    const labels = segments.map(s => s[s.length - 1]);
    let depth = 1;
    const maxDepth = Math.max(...segments.map(s => s.length));

    while (depth < maxDepth) {
        // Find all indices that have duplicate labels (snapshot before modifying)
        const duplicateIndices = new Set<number>();
        for (let i = 0; i < labels.length; i++) {
            for (let j = i + 1; j < labels.length; j++) {
                if (labels[i] === labels[j]) {
                    duplicateIndices.add(i);
                    duplicateIndices.add(j);
                }
            }
        }
        if (duplicateIndices.size === 0) { break; }

        depth++;
        for (const i of duplicateIndices) {
            const s = segments[i];
            const start = Math.max(0, s.length - depth);
            labels[i] = s.slice(start).join('/');
        }
    }

    return labels;
}

/**
 * Auto-detects the delimiter used in CSV content by analyzing the first few lines.
 * Tests comma, tab, semicolon, and pipe characters.
 * @param content - A sample of the CSV content (first ~1KB is sufficient)
 * @returns The detected delimiter character
 */
export function detectDelimiter(content: string): string {
    const candidates = [',', '\t', ';', '|'];
    const lines = content.split('\n').slice(0, 5).filter(l => l.trim().length > 0);
    if (lines.length === 0) { return ','; }
    
    let bestDelimiter = ',';
    let bestScore = 0;
    
    for (const delimiter of candidates) {
        const counts = lines.map(line => {
            let count = 0;
            let insideQuotes = false;
            for (const char of line) {
                if (char === '"') { insideQuotes = !insideQuotes; }
                else if (char === delimiter && !insideQuotes) { count++; }
            }
            return count;
        });
        
        // Good delimiter: consistent non-zero count across all lines
        const nonZeroCounts = counts.filter(c => c > 0);
        if (nonZeroCounts.length === lines.length) {
            const isConsistent = new Set(counts).size === 1;
            const score = (isConsistent ? 1000 : 0) + counts[0];
            if (score > bestScore) {
                bestScore = score;
                bestDelimiter = delimiter;
            }
        }
    }
    
    return bestDelimiter;
}

// Create an instance of PlotTreeDataProvider
export const plotTreeDataProvider = new PlotTreeDataProvider();

/** TreeView created in activate(); used by tests to reveal/expand roots for screenshots. */
let plotsTreeView: vscode.TreeView<PlotTreeItem> | undefined;

export function setPlotsTreeView(view: vscode.TreeView<PlotTreeItem> | undefined): void {
    plotsTreeView = view;
}

export function getPlotsTreeView(): vscode.TreeView<PlotTreeItem> | undefined {
    return plotsTreeView;
}

// Define the type for DefaultColumnDef
export interface DefaultColumnDef {
    width: number;        // Width of grid columns
    sortable: boolean;    // Enable sorting for grid columns
    resizable: boolean;   // Enable resizing of grid columns
    filter: boolean;      // Enable filtering for grid columns
    editable: boolean;    // Enable editing for grid columns
}

// Define the type for GridOptions
export interface GridOptions {
    defaultColDef: DefaultColumnDef; // Default column definitions
    domLayout: 'normal' | 'autoHeight' | 'print'; // Layout mode
    enableCellTextSelection: boolean; // Enable text selection in cells
    rowBuffer: number;                // Number of rows rendered outside of viewport
    pagination: boolean;              // Enable pagination for the grid
    paginationPageSize: number;      // Number of rows per page in the grid
    suppressAnimationFrame: boolean; // Disable animation frame batching
    suppressColumnMoveAnimation: boolean; // Disable column move animation
    suppressCellFocus: boolean;      // Prevent focus outline on cells
    suppressColumnVirtualisation: boolean; // Disable virtual columns
    suppressRowTransform: boolean;   // Avoid transform-based row movement
    suppressRowVirtualisation: boolean; // Disable virtual rows
}

export const DEFAULT_GRID_OPTIONS : GridOptions = {
    defaultColDef : {
        width: 125,
        sortable: false,
        resizable: true,
        filter: true,
        editable: false,
    },
    domLayout: 'normal',
    enableCellTextSelection: false,
    rowBuffer: 20,
    pagination: false,
    paginationPageSize: 100000,
    suppressAnimationFrame: true,
    suppressColumnMoveAnimation: true,
    suppressCellFocus: true,
    suppressColumnVirtualisation: false,
    suppressRowTransform: true,
    suppressRowVirtualisation: false
};

/**
 * Contains all information required to pass to AG Grid for rendering.
 */

// Default styles for AG Grid cell classes
export const DEFAULT_GRID_STYLES = {
    // Semantic class names
    'cell-pass': { 'backgroundColor': 'green', 'fontWeight': 'bold', 'color': 'white' },
    'cell-fail': { 'backgroundColor': 'darkred', 'fontWeight': 'bold', 'color': 'white' },
    'cell-ok': { 'backgroundColor': 'lightgreen', 'fontWeight': 'bold', 'color': 'black' },
    'cell-warning': { 'backgroundColor': 'yellow', 'fontWeight': 'bold', 'color': 'black', 'fontStyle': 'italic' },
    'cell-error': { 'backgroundColor': 'coral', 'fontWeight': 'bold', 'color': 'black' },
    'cell-info': { 'backgroundColor': 'blue', 'fontWeight': 'bold', 'color': 'white' },
    'cell-special': { 'backgroundColor': 'purple', 'fontWeight': 'bold', 'color': 'white' },
    
    // Color-based aliases and additional colors
    'cell-green': { 'backgroundColor': '#0e7d20', 'fontWeight': 'bold', 'color': 'white' },
    'cell-lightgreen': { 'backgroundColor': '#4ec9b0', 'color': '#1e1e1e', 'fontWeight': 'bold' },
    'cell-red': { 'backgroundColor': '#f14c4c', 'fontWeight': 'bold', 'color': 'white' },
    'cell-darkred': { 'backgroundColor': '#8B0000', 'fontWeight': 'bold', 'color': 'white' },
    'cell-blue': { 'backgroundColor': '#0e639c', 'fontWeight': 'bold', 'color': 'white' },
    'cell-lightblue': { 'backgroundColor': '#4FC1FF', 'color': '#1e1e1e', 'fontWeight': 'bold' },
    'cell-yellow': { 'backgroundColor': '#dcdcaa', 'fontWeight': 'bold', 'color': '#1e1e1e' },
    'cell-orange': { 'backgroundColor': '#ce9178', 'fontWeight': 'bold', 'color': '#1e1e1e' },
    'cell-purple': { 'backgroundColor': '#c586c0', 'fontWeight': 'bold', 'color': 'white' },
    'cell-pink': { 'backgroundColor': '#d16d9e', 'fontWeight': 'bold', 'color': 'white' },
    'cell-cyan': { 'backgroundColor': '#11a8cd', 'fontWeight': 'bold', 'color': 'white' },
    'cell-gray': { 'backgroundColor': '#6e6e6e', 'fontWeight': 'bold', 'color': 'white' },
    'cell-lightgray': { 'backgroundColor': '#9d9d9d', 'color': '#1e1e1e', 'fontWeight': 'bold' }
};

// AG Grid Filter Type Definitions
export type TextFilterType = 'equals' | 'notEqual' | 'contains' | 'notContains' | 'startsWith' | 'endsWith' | 'blank' | 'notBlank';
export type NumberFilterType = 'equals' | 'notEqual' | 'lessThan' | 'lessThanOrEqual' | 'greaterThan' | 'greaterThanOrEqual' | 'inRange' | 'blank' | 'notBlank';
export type DateFilterType = 'equals' | 'notEqual' | 'lessThan' | 'greaterThan' | 'inRange' | 'blank' | 'notBlank';

export interface TextFilterModel {
    filterType: 'text';
    type: TextFilterType;
    filter?: string;
}

export interface NumberFilterModel {
    filterType: 'number';
    type: NumberFilterType;
    filter?: number;
    filterTo?: number; // Used with 'inRange' type
}

export interface DateFilterModel {
    filterType: 'date';
    type: DateFilterType;
    dateFrom?: string; // ISO date string
    dateTo?: string;   // Used with 'inRange' type
}

export interface SetFilterModel {
    filterType: 'set';
    values: string[];
}

// Combined filter conditions (AND/OR)
export interface CombinedFilterModel {
    filterType: 'text' | 'number' | 'date';
    operator: 'AND' | 'OR';
    condition1: TextFilterModel | NumberFilterModel | DateFilterModel;
    condition2: TextFilterModel | NumberFilterModel | DateFilterModel;
}

export type AGGridFilterModel = TextFilterModel | NumberFilterModel | DateFilterModel | SetFilterModel | CombinedFilterModel;

/** Per-column type overrides: exact header names or regex patterns (when the key is not an exact header). */
export type ColumnTypeOverrides = { [patternOrName: string]: 'number' | 'text' };

// Define the type for GridUserOptions
export interface GridUserOptions {
    enableColumnQuickFilter: boolean; // Enable column quick filter
    enableAutofitOnLoad: boolean;     // Enable autofit on load
    rowFilterText?: string;           // Default filter text for rows
    columnFilterText?: string;        // Default filter text for columns (supports regex patterns)
    columnFilterRegex?: boolean;      // Enable regex mode for column filter (default true)
    columnFilterCaseSensitive?: boolean; // Enable case-sensitive column filter (default false)
    columnFilterWholeWord?: boolean;  // Enable whole word matching for column filter (default false)
    visibleColumns?: string[];        // List of columns visible by default (if not specified, all columns are visible)
    includeHiddenColumns?: boolean;   // When false (default), only parse columns in visibleColumns. When true, parse all columns.
    columnFilters?: {                 // AG Grid filter model to apply per-column filters
        [columnName: string]: AGGridFilterModel;
    };
    /** Override inferred column types (exact names or regex keys). Merged global → file-pattern → explicit grid preset. */
    columnTypes?: ColumnTypeOverrides;
    styles?: {                        // Optional custom CSS styles for cell classes
        [className: string]: {
            [cssProperty: string]: string;
        };
    };
}

export interface ResolvedGridSettings {
    gridOptions: GridOptions;
    userOptions: GridUserOptions;
    title?: string;
}

/**
 * Merges grid user options. Later layers override scalars; `columnTypes` keys accumulate (later wins per key).
 */
export function mergeGridUserOptions(
    base: GridUserOptions,
    ...overlays: (Partial<GridUserOptions> | undefined)[]
): GridUserOptions {
    let result: GridUserOptions = { ...base };
    let columnTypes: ColumnTypeOverrides | undefined = base.columnTypes
        ? { ...base.columnTypes }
        : undefined;

    for (const overlay of overlays) {
        if (!overlay) {
            continue;
        }
        const { columnTypes: overlayColumnTypes, ...rest } = overlay;
        result = { ...result, ...rest };
        if (overlayColumnTypes && Object.keys(overlayColumnTypes).length > 0) {
            columnTypes = { ...(columnTypes ?? {}), ...overlayColumnTypes };
        }
    }

    if (columnTypes && Object.keys(columnTypes).length > 0) {
        result.columnTypes = columnTypes;
    } else {
        delete result.columnTypes;
    }
    return result;
}

/**
 * True when a columnTypes key is intended as a RegExp pattern (not a literal column name).
 * Plain names with dots (e.g. `C1.234`, `Adj Close`) stay literal-only so `.` is not treated as "any character".
 */
export function isColumnTypeRegexKey(key: string): boolean {
    return /[\\^$*+?[\]{}|]/.test(key) || key.includes('.*') || key.startsWith('^') || key.endsWith('$');
}

/**
 * Applies column type overrides on top of inferred types.
 * Keys that match a header exactly win; remaining keys that {@link isColumnTypeRegexKey} are compiled as RegExp (first match per column wins).
 */
export function applyColumnTypeOverrides(
    headers: string[],
    inferred: { [key: string]: 'number' | 'text' | 'datetime' },
    overrides: ColumnTypeOverrides
): { [key: string]: 'number' | 'text' | 'datetime' } {
    const result = { ...inferred };
    if (!overrides || Object.keys(overrides).length === 0) {
        return result;
    }

    const headerSet = new Set(headers);
    const regexRules: { pattern: RegExp; type: 'number' | 'text' }[] = [];

    for (const [key, type] of Object.entries(overrides)) {
        if (headerSet.has(key)) {
            result[key] = type;
        } else if (isColumnTypeRegexKey(key)) {
            try {
                regexRules.push({ pattern: new RegExp(key), type });
            } catch {
                // Ignore invalid regex patterns
            }
        }
    }

    for (const header of headers) {
        if (header === ROW_NUM_NAME) {
            continue;
        }
        for (const { pattern, type } of regexRules) {
            if (pattern.test(header)) {
                result[header] = type;
                break;
            }
        }
    }

    return result;
}

/**
 * Applies merged column type overrides to parsed grid data and optionally coerces cell values.
 */
export function applyColumnTypesToPlotFileData(
    data: PlotFileData,
    overrides: ColumnTypeOverrides | undefined,
    convertNumeric: boolean = true
): PlotFileData {
    if (!overrides || Object.keys(overrides).length === 0) {
        return data;
    }

    const previous = data.columnTypes ?? {};
    const merged = applyColumnTypeOverrides(data.headers, previous, overrides);
    data.columnTypes = merged;

    if (!convertNumeric) {
        return data;
    }

    for (const header of data.headers) {
        if (header === ROW_NUM_NAME) {
            continue;
        }
        const newType = merged[header];
        const oldType = previous[header];
        if (newType === oldType) {
            continue;
        }

        for (const row of data.rowData) {
            const value = row[header];
            if (newType === 'number') {
                if (value === '' || value === null || value === undefined) {
                    continue;
                }
                const num = typeof value === 'number' ? value : Number(value);
                row[header] = isNaN(num) ? value : num;
            } else if (newType === 'text') {
                if (value !== null && value !== undefined) {
                    row[header] = String(value);
                }
            }
        }
    }

    return data;
}

export type GridInfo = {
    data: PlotFileData;
    gridOptions: GridOptions;
    userOptions: GridUserOptions;
    filename?: string;
    rowCount?: number;
};

// Type to define the settings available by the user
/** IDE dashboard size-gate: ask, reuse last Preview/Load full, or skip. */
export type DashboardOversizeOpen = 'prompt' | 'last' | 'preview' | 'full';
/** Stored last action from the dashboard oversize dialog. */
export type DashboardOversizeChoice = 'preview' | 'full';

export class UserSettings {
    public readonly tickFont: string;
    public readonly gridStroke: string;
    public readonly plotWidth: number | null;
    public readonly plotHeight: number | null;
    public readonly seriesWidth: number;
    public readonly seriesColors: SeriesColor[];
    public readonly fileExtensions: string[];
    public readonly enumerateStrings: boolean;
    /** When true, enum series live legend shows LABEL (index); when false, label only. */
    public readonly enumLegendShowIndex: boolean;
    public readonly autoRefreshFileExplorer: boolean;
    /**
     * When true (default), Refresh Explorer collapses all `vsplotterPlots` tree nodes.
     * Config-watcher reloads do not collapse.
     */
    public readonly collapseExplorerOnRefresh: boolean;
    public readonly fileExplorerIncludePattern: string;
    public readonly fileExplorerExcludePattern: string;
    public readonly gridOptions: GridOptions;
    public readonly gridUserOptions: GridUserOptions;
    /**
     * When true, file-pattern grid presets in `.vscode/vsplotter.json` merge into grids opened
     * from a matching file. When false (default), those presets apply only when clicked.
     */
    public readonly gridAutoApplyFilePatternPresets: boolean;
    public readonly retainPlotContextWhenHidden: boolean;
    public readonly retainGridContextWhenHidden: boolean;
    public readonly defaultOpenAllPlotsMax: number;
    public readonly openInSubPlots: SubplotLayout;
    public readonly autoOpenAfterEdit: boolean;
    public readonly csvDelimiter: string;
    public readonly computeColumnStatistics: boolean;
    /** Default synthetic plot column id prefix when a plot JSON omits `plotComputedColumnPrefix`. Must be non-empty. */
    public readonly plotComputedColumnPrefix: string;
    /**
     * When overlay plot JSON omits `overlayAlignMode`, use this alignment ({@link OVERLAY_ALIGN_INTERPOLATE} or {@link OVERLAY_ALIGN_INDEX}).
     */
    public readonly defaultOverlayAlignMode: OverlayAlignMode;
    /** When false, datetime columns are not auto-detected; per-plot xColumnType: datetime still applies. */
    public readonly datetimeColumnsEnabled: boolean;
    /** Master switch for automatic plot/grid refresh when watched files change on disk. */
    public readonly liveRefreshEnabled: boolean;
    public readonly liveRefreshThrottleMs: number;
    public readonly liveRefreshRefreshGrids: boolean;
    /** Skip live refresh when file size exceeds this (MB); 0 = no limit. */
    public readonly liveRefreshMaxFileSizeMb: number;
    /** Max rows a dashboard reads per source table (0 = no limit). */
    public readonly dashboardMaxTableRows: number;
    /**
     * IDE dashboard open: files at/above this size (MB) prompt Cancel / Preview / Load full.
     * Default matches {@link lazyGridThresholdMb}. 0 disables the gate.
     */
    public readonly dashboardMaxFullEvalFileMb: number;
    /**
     * How the IDE size-gate dialog behaves: ask, reuse last choice, or skip
     * with a locked preview / full load. `maxFullEvalFileMb` 0 still disables
     * the gate entirely.
     */
    public readonly dashboardOversizeOpen: DashboardOversizeOpen;
    /** Max points per series rendered in dashboard plots (0 = no limit). */
    public readonly dashboardMaxPlotPoints: number;
    /** Point budget for standalone chart panels (0 = no decimation). */
    public readonly plotMaxRenderPoints: number;
    /** Decimation algorithm for charts and dashboards. */
    public readonly decimationMode: 'minmax' | 'stride' | 'off';
    /**
     * CSV/TSV grids at or above this file size (MB) use an offset index + infinite
     * row model. 0 = always lazy for CSV-like grids.
     */
    public readonly lazyGridThresholdMb: number;
    /** Rows per block in lazy (infinite) grids. */
    public readonly lazyGridBlockSize: number;
    /**
     * Refuse a full in-memory grid open above this row count (0 = no limit).
     * Lazy CSV grids ignore this.
     */
    public readonly maxClientSideRows: number;
    /** Preview size offered when a full in-memory open is refused. */
    public readonly clientSidePreviewRows: number;
    /** Raw `vsplotter.formatHandlers` object from settings (same shape as `__formats__`). */
    public readonly formatHandlers: Record<string, unknown>;
    /** Global default for deleting converted outputs after parse. */
    public readonly formatsDeleteOutputAfterLoad: boolean;
    /** When true, register the built-in Parquet (hyparquet) format handler. */
    public readonly builtinFormatsParquet: boolean;

    /**
     * Constructs a UserSettings instance, retrieving configuration values from the VS Code workspace settings.
     * 
     * @param vscode - Global VSCode import, optional parameter for unit test support. Defaults to requiring 'vscode'.
     */
    constructor(vscode : any = require('vscode')) {
        this.tickFont = this.getConfigurationValue(vscode, 'tickFont', '12px Arial');
        this.gridStroke = this.getConfigurationValue(vscode, 'gridStroke', '#333');
        this.plotWidth = this.getConfigurationValue(vscode, 'plotWidth', null);
        this.plotHeight = this.getConfigurationValue(vscode, 'plotHeight', null);
        this.seriesWidth = this.getConfigurationValue(vscode, 'seriesWidth', 2);
        this.seriesColors = this.getConfigurationValue(vscode, 'seriesColors', DEFAULT_COLORS);
        this.fileExtensions = this.getConfigurationValue(vscode, 'fileExtensions', SUPPORTED_FILE_TYPES);
        this.enumerateStrings = this.getConfigurationValue(vscode, 'enumerateStrings', true);
        this.enumLegendShowIndex = this.getConfigurationValue(vscode, 'enumLegendShowIndex', true);
        this.autoRefreshFileExplorer = this.getConfigurationValue(vscode, 'autoRefreshFileExplorer', false);
        this.collapseExplorerOnRefresh = this.getConfigurationValue(vscode, 'collapseExplorerOnRefresh', true);
        this.fileExplorerIncludePattern = this.getConfigurationValue(vscode, 'fileExplorerIncludePattern', '');
        this.fileExplorerExcludePattern = this.getConfigurationValue(vscode, 'fileExplorerExcludePattern', '');

        const d = DEFAULT_GRID_OPTIONS;
        this.gridOptions = {
            defaultColDef: {
                width: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.width', d.defaultColDef.width),
                sortable: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.sortable', d.defaultColDef.sortable),
                resizable: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.resizable', d.defaultColDef.resizable),
                filter: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.filter', d.defaultColDef.filter),
                editable: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.editable', d.defaultColDef.editable),
            },
            domLayout: this.getConfigurationValue(vscode, 'gridOptions.domLayout', d.domLayout),
            enableCellTextSelection: this.getConfigurationValue(vscode, 'gridOptions.enableCellTextSelection', d.enableCellTextSelection),
            rowBuffer: this.getConfigurationValue(vscode, 'gridOptions.rowBuffer', d.rowBuffer),
            pagination: this.getConfigurationValue(vscode, 'gridOptions.pagination', d.pagination),
            paginationPageSize: this.getConfigurationValue(vscode, 'gridOptions.paginationPageSize', d.paginationPageSize),
            suppressAnimationFrame: this.getConfigurationValue(vscode, 'gridOptions.suppressAnimationFrame', d.suppressAnimationFrame),
            suppressColumnMoveAnimation: this.getConfigurationValue(vscode, 'gridOptions.suppressColumnMoveAnimation', d.suppressColumnMoveAnimation),
            suppressCellFocus: this.getConfigurationValue(vscode, 'gridOptions.suppressCellFocus', d.suppressCellFocus),
            suppressColumnVirtualisation: this.getConfigurationValue(vscode, 'gridOptions.suppressColumnVirtualisation', d.suppressColumnVirtualisation),
            suppressRowTransform: this.getConfigurationValue(vscode, 'gridOptions.suppressRowTransform', d.suppressRowTransform),
            suppressRowVirtualisation: this.getConfigurationValue(vscode, 'gridOptions.suppressRowVirtualisation', d.suppressRowVirtualisation),
        };
        this.gridUserOptions = {
            enableColumnQuickFilter: this.getConfigurationValue(vscode, 'gridUserOptions.enableColumnQuickFilter', false),
            enableAutofitOnLoad: this.getConfigurationValue(vscode, 'gridUserOptions.enableAutofitOnLoad', true),
            rowFilterText: this.getConfigurationValue(vscode, 'gridUserOptions.rowFilterText', ''),
            columnFilterText: this.getConfigurationValue(vscode, 'gridUserOptions.columnFilterText', ''),
            columnFilterRegex: this.getConfigurationValue(vscode, 'gridUserOptions.columnFilterRegex', true),
            columnFilterCaseSensitive: this.getConfigurationValue(vscode, 'gridUserOptions.columnFilterCaseSensitive', false),
            columnFilterWholeWord: this.getConfigurationValue(vscode, 'gridUserOptions.columnFilterWholeWord', false),
            visibleColumns: this.getConfigurationValue(vscode, 'gridUserOptions.visibleColumns', undefined),
            includeHiddenColumns: this.getConfigurationValue(vscode, 'gridUserOptions.includeHiddenColumns', false),
            columnFilters: this.getConfigurationValue(vscode, 'gridUserOptions.columnFilters', undefined),
            columnTypes: this.getConfigurationValue(vscode, 'gridUserOptions.columnTypes', undefined),
            styles: this.getConfigurationValue(vscode, 'gridUserOptions.styles', DEFAULT_GRID_STYLES)
        };
        this.gridAutoApplyFilePatternPresets = this.getConfigurationValue(
            vscode,
            'gridAutoApplyFilePatternPresets',
            false
        );
        this.retainPlotContextWhenHidden = this.getConfigurationValue(vscode, 'retainPlotContextWhenHidden', true);
        this.retainGridContextWhenHidden = this.getConfigurationValue(vscode, 'retainGridContextWhenHidden', true);
        this.defaultOpenAllPlotsMax = this.getConfigurationValue(vscode, 'defaultOpenAllPlotsMax', 4);
        this.openInSubPlots = this.getConfigurationValue(vscode, 'openInSubPlots', 'none');
        this.autoOpenAfterEdit = this.getConfigurationValue(vscode, 'autoOpenAfterEdit', true);
        this.csvDelimiter = this.getConfigurationValue(vscode, 'csvDelimiter', 'auto');
        this.computeColumnStatistics = this.getConfigurationValue(vscode, 'computeColumnStatistics', true);
        const pfxRaw = this.getConfigurationValue(vscode, 'plotComputedColumnPrefix', PLOT_COMPUTED_ID_PREFIX);
        this.plotComputedColumnPrefix = resolvePlotComputedColumnPrefix(
            typeof pfxRaw === 'string' ? pfxRaw : PLOT_COMPUTED_ID_PREFIX,
            null
        );
        const oaRaw = this.getConfigurationValue(vscode, 'defaultOverlayAlignMode', OVERLAY_ALIGN_INTERPOLATE);
        this.defaultOverlayAlignMode =
            oaRaw === OVERLAY_ALIGN_INDEX ? OVERLAY_ALIGN_INDEX : OVERLAY_ALIGN_INTERPOLATE;
        this.datetimeColumnsEnabled = this.getConfigurationValue(vscode, 'datetimeColumns.enabled', true);
        this.liveRefreshEnabled = this.getConfigurationValue(vscode, 'liveRefresh.enabled', true);
        this.liveRefreshThrottleMs = this.getConfigurationValue(vscode, 'liveRefresh.throttleMs', 100);
        this.liveRefreshRefreshGrids = this.getConfigurationValue(vscode, 'liveRefresh.refreshGrids', true);
        this.liveRefreshMaxFileSizeMb = this.getConfigurationValue(vscode, 'liveRefresh.maxFileSizeMb', 50);
        this.dashboardMaxTableRows = this.getConfigurationValue(vscode, 'dashboard.maxTableRows', 100000);
        this.dashboardMaxPlotPoints = this.getConfigurationValue(vscode, 'dashboard.maxPlotPoints', 50000);
        this.plotMaxRenderPoints = this.getConfigurationValue(vscode, 'plot.maxRenderPoints', 100000);
        const decimRaw = this.getConfigurationValue(vscode, 'decimationMode', 'minmax');
        this.decimationMode =
            decimRaw === 'stride' || decimRaw === 'off' || decimRaw === 'minmax'
                ? decimRaw
                : 'minmax';
        this.lazyGridThresholdMb = this.getConfigurationValue(vscode, 'largeFiles.lazyGridThresholdMb', 25);
        this.lazyGridBlockSize = this.getConfigurationValue(vscode, 'largeFiles.gridBlockSize', 100);
        this.maxClientSideRows = this.getConfigurationValue(vscode, 'largeFiles.maxClientSideRows', 2000000);
        this.clientSidePreviewRows = this.getConfigurationValue(vscode, 'largeFiles.clientSidePreviewRows', 100000);
        const fullEvalMb = this.getConfigurationValue(vscode, 'dashboard.maxFullEvalFileMb', undefined);
        this.dashboardMaxFullEvalFileMb =
            typeof fullEvalMb === 'number' && Number.isFinite(fullEvalMb)
                ? fullEvalMb
                : this.lazyGridThresholdMb;
        const oversizeOpenRaw = this.getConfigurationValue(vscode, 'dashboard.oversizeOpen', 'prompt');
        this.dashboardOversizeOpen =
            oversizeOpenRaw === 'last' || oversizeOpenRaw === 'preview' || oversizeOpenRaw === 'full'
                ? oversizeOpenRaw
                : 'prompt';
        const formatHandlersRaw = this.getConfigurationValue(vscode, 'formatHandlers', {});
        this.formatHandlers =
            formatHandlersRaw && typeof formatHandlersRaw === 'object' && !Array.isArray(formatHandlersRaw)
                ? formatHandlersRaw as Record<string, unknown>
                : {};
        this.formatsDeleteOutputAfterLoad = this.getConfigurationValue(vscode, 'formats.deleteOutputAfterLoad', false);
        this.builtinFormatsParquet = this.getConfigurationValue(vscode, 'builtinFormats.parquet', true);
    }

    /**
     * Retrieves a configuration value from the VS Code workspace settings.
     * 
     * This method checks for the specified key in the 'vsplotter' configuration.
     * If the value is not defined, is an empty string, or is an empty array,
     * it returns the provided default value. For the 'seriesColors' key, it also
     * checks that each color entry is a tuple of length 2.
     * 
     * @param vscode - Global VSCode import, optional parameter for unit test support
     * @param key - The configuration key to retrieve.
     * @param defaultValue - The value to return if the key is not found or is invalid.
     * @returns The configuration value if valid; otherwise, the default value.
     */
    // NOTE: this coerces a few "empty" values back to the default — an empty string,
    // an empty array, a `gridOptions` object missing `pagination`, or an invalid
    // `seriesColors` — so a user cannot intentionally set those settings empty from
    // config. Numeric 0 and false are preserved. Keep this in mind when adding keys.
    getConfigurationValue(vscode : any, key : string, defaultValue : any) {
        const value = vscode.workspace.getConfiguration('vsplotter').get(key, defaultValue);
        if (value === undefined || value === null ||
            (typeof value === 'string' && value.length <= 0) ||
            (Array.isArray(value) && value.length <= 0) ||
            (key === 'gridOptions' && value.pagination === undefined) ||
            (key === 'seriesColors' && !validateSeriesColors(value)))
        {
            return defaultValue;
        }

        return value;
    }
};

/**
 * Collapse every Plots-tree node and ask the TreeView to collapseAll.
 * VS Code restores expansion by {@link TreeItem.id}, so `collapseAll` must run
 * after the tree paints or nested File Explorer folders reopen.
 */
export async function collapsePlotsTreeView(
    vscode: any = require('vscode'),
    options?: { provider?: PlotTreeDataProvider; settleMs?: number }
): Promise<void> {
    const provider = options?.provider ?? plotTreeDataProvider;
    provider.collapseAllCollapsibleNodes();
    provider.refresh();
    const collapse = () =>
        vscode.commands.executeCommand('workbench.actions.treeView.vsplotterPlots.collapseAll').then(
            () => undefined,
            () => undefined
        );
    await collapse();
    const settleMs = options?.settleMs ?? 50;
    if (settleMs > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, settleMs));
        provider.collapseAllCollapsibleNodes();
        await collapse();
    }
}

/**
 * Collapse the Plots tree after an explicit Refresh Explorer.
 * Gated by {@link UserSettings.collapseExplorerOnRefresh} (default true).
 */
export async function collapsePlotsTreeOnRefresh(
    vscode: any = require('vscode'),
    options?: { provider?: PlotTreeDataProvider; settleMs?: number }
): Promise<void> {
    if (new UserSettings(vscode).collapseExplorerOnRefresh === false) {
        return;
    }
    await collapsePlotsTreeView(vscode, options);
}

/**
 * Merges saved axis entries from plot settings onto computed defaults. When the web UI or JSON
 * omits `stroke` / tick colors (empty string or missing), uPlot would otherwise fall back to black.
 */
function mergeAxisOntoDefault(built: uPlot.Axis, user?: uPlot.Axis | null): uPlot.Axis {
    if (!user || typeof user !== 'object') {
        return built;
    }
    const merged: uPlot.Axis = { ...built, ...user };
    if (merged.stroke === undefined || merged.stroke === '') {
        merged.stroke = built.stroke;
    }
    const builtTicks = built.ticks && typeof built.ticks === 'object' ? (built.ticks as Record<string, unknown>) : undefined;
    if (user.ticks !== undefined && user.ticks !== null && typeof user.ticks === 'object') {
        const ut = user.ticks as Record<string, unknown>;
        merged.ticks = { ...(builtTicks || {}), ...ut } as uPlot.Axis['ticks'];
        const mt = merged.ticks as Record<string, unknown>;
        if (mt.stroke === undefined || mt.stroke === '') {
            mt.stroke = builtTicks?.stroke;
        }
    } else if (merged.ticks === undefined && built.ticks !== undefined) {
        merged.ticks = built.ticks as uPlot.Axis['ticks'];
    }
    const builtGrid = built.grid && typeof built.grid === 'object' ? (built.grid as Record<string, unknown>) : undefined;
    if (user.grid !== undefined && user.grid !== null && typeof user.grid === 'object') {
        const ug = user.grid as Record<string, unknown>;
        merged.grid = { ...(builtGrid || {}), ...ug } as uPlot.Axis['grid'];
        const mg = merged.grid as Record<string, unknown>;
        if ((mg.stroke === undefined || mg.stroke === '') && builtGrid?.stroke !== undefined) {
            mg.stroke = builtGrid.stroke;
        }
    } else if (merged.grid === undefined && built.grid !== undefined) {
        merged.grid = built.grid as uPlot.Axis['grid'];
    }
    return merged;
}

function mergeAxesWithDefaults(built: uPlot.Axis[], user?: uPlot.Axis[] | null): uPlot.Axis[] {
    if (!user || !Array.isArray(user) || user.length === 0) {
        return built;
    }
    const merged = built.map((b, i) => mergeAxisOntoDefault(b, user[i] ?? null));
    // Saved extra Y axes (separate scale keys / dual precision) sit past the
    // computed X + combined-numeric pair — keep them instead of dropping by index.
    if (user.length > built.length) {
        const yTemplate = built.length > 1 ? built[1] : built[0];
        for (let i = built.length; i < user.length; i++) {
            const extra = user[i];
            if (!extra || typeof extra !== 'object') {
                continue;
            }
            merged.push(yTemplate ? mergeAxisOntoDefault(yTemplate, extra) : extra);
        }
    }
    return merged;
}

/**
 * Merges saved `opts.scales` onto computed defaults. The plot settings webview seeds
 * `scales` with e.g. `{ x: {}, y: {} }`; replacing the whole object (old behavior) dropped
 * `numeric` and per-enum scales so Y axes no longer matched series scales and ruler labels
 * from `opts.axes` appeared to have no effect.
 */
function mergeScalesWithDefaults(built: ScalesConfig, user?: ScalesConfig | null): ScalesConfig {
    if (!user || typeof user !== 'object') {
        return built;
    }
    const merged: ScalesConfig = { ...built };
    for (const [key, uScale] of Object.entries(user)) {
        const bScale = built[key];
        if (
            uScale !== undefined &&
            uScale !== null &&
            typeof uScale === 'object' &&
            !Array.isArray(uScale)
        ) {
            const baseObj =
                bScale !== undefined &&
                bScale !== null &&
                typeof bScale === 'object' &&
                !Array.isArray(bScale)
                    ? (bScale as object)
                    : {};
            merged[key] = { ...baseObj, ...uScale } as uPlot.Scale;
        } else {
            merged[key] = uScale as uPlot.Scale;
        }
    }
    return merged;
}

/**
 * One uPlot for all Y series uses scale **numeric** for non-enum series. Saved **opts.series**
 * may still set `scale: 'y'` (from subplot/overlay workflows or legacy JSON), so data binds to
 * **y** while the left axis uses **numeric** — the Y ruler and auto-range break. Align series
 * scales and merge **opts.scales.y** into **numeric** like chart Settings → Scales.
 */
export function sanitizeCombinedSingleChartScalesAndSeries(
    options: uPlot.Options,
    settings: PlotSettings,
    enumLabels?: EnumMap
): void {
    if (!options.series || options.series.length < 2) {
        return;
    }
    const enumeratedAxes = new Set(enumLabels ? Object.keys(enumLabels) : []);
    for (let i = 0; i < settings.y.length; i++) {
        const col = settings.y[i];
        const si = i + 1;
        const ser = options.series[si];
        if (!ser || typeof ser !== 'object' || Array.isArray(ser)) {
            continue;
        }
        const isEnumerated = enumeratedAxes.has(col);
        const s = ser as uPlot.Series & { scale?: string };
        if (isEnumerated) {
            s.scale = col;
            continue;
        }
        const raw = s.scale;
        // Keep an explicit non-default scale when a matching axis exists (dual-Y
        // precision). Remap leftover `y` / missing scales onto combined `numeric`.
        const keepCustomScale =
            typeof raw === 'string' &&
            raw.length > 0 &&
            raw !== 'y' &&
            raw !== 'numeric' &&
            Array.isArray(options.axes) &&
            options.axes.some(a => a && typeof a.scale === 'string' && a.scale === raw);
        if (!keepCustomScale) {
            s.scale = 'numeric';
        }
    }
    const sc = options.scales as ScalesConfig | undefined;
    if (!sc || typeof sc !== 'object' || Array.isArray(sc)) {
        return;
    }
    const yScale = sc.y;
    const numScale = sc.numeric;
    if (yScale !== undefined && yScale !== null && typeof yScale === 'object' && !Array.isArray(yScale)) {
        const base =
            numScale !== undefined && numScale !== null && typeof numScale === 'object' && !Array.isArray(numScale)
                ? { ...(numScale as object) }
                : {};
        sc.numeric = { ...base, ...(yScale as object) } as uPlot.Scale;
        delete sc.y;
    }
}

/** Picks only listed scale keys from saved opts (e.g. subplot panels must not inherit `numeric`). */
function scaleRangeContext(
    xColumn: string | undefined,
    fileData: PlotFileData,
    enumData: EnumeratedData
): ScaleRangeContext {
    const axisSeries: Record<string, ScaleRangeColumn> = {};
    for (const [key, values] of Object.entries(enumData.data)) {
        axisSeries[key] = values as ScaleRangeColumn;
    }
    const rawColumns: Record<string, ScaleRangeColumn> = {};
    for (const header of fileData.headers) {
        rawColumns[header] = plotFileColumn(fileData, header);
    }
    return { xColumn, axisSeries, rawColumns };
}

/** Resolve `rangeFrom` on each chart's scales. Does not mutate saved plot settings. */
function applyHomeScaleRanges(
    charts: Array<{ scales?: uPlot.Options['scales'] } | undefined>,
    xColumn: string | undefined,
    fileData: PlotFileData,
    enumData: EnumeratedData
): string[] {
    const ctx = scaleRangeContext(xColumn, fileData, enumData);
    const warnings: string[] = [];
    for (const chart of charts) {
        if (!chart) {
            continue;
        }
        warnings.push(...applyScaleRangeFrom(chart, ctx));
    }
    return warnings;
}

function mergeRangeWarnings(
    decor: PlotDecorBundle | undefined,
    warnings: string[]
): PlotDecorBundle | undefined {
    if (!warnings.length) {
        return decor;
    }
    return {
        ...(decor || {}),
        warnings: [...(decor?.warnings || []), ...warnings]
    };
}

function scalesSubset(user: ScalesConfig | undefined, keys: readonly string[]): ScalesConfig | undefined {
    if (!user || typeof user !== 'object') {
        return undefined;
    }
    const out: ScalesConfig = {} as ScalesConfig;
    for (const k of keys) {
        if (Object.prototype.hasOwnProperty.call(user, k) && user[k] !== undefined) {
            out[k] = user[k];
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

function applySideFromPick(ax: uPlot.Axis, pick: uPlot.Axis): uPlot.Axis {
    if (pick.side === undefined || pick.side === null) {
        return ax;
    }
    const raw = pick.side as number | string;
    const sn = typeof raw === 'string' ? parseInt(raw, 10) : Number(raw);
    if (!Number.isFinite(sn)) {
        return ax;
    }
    return { ...ax, side: sn } as uPlot.Axis;
}

/**
 * Integer significant figures (1–12) from saved `opts.axes[].precision`, or null.
 * Mirror of `normalizePrecision` in `media/plot-axis-format.js`.
 */
export function normalizeAxisPrecision(v: unknown): number | null {
    if (v === null || v === undefined || v === '') {
        return null;
    }
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) {
        return null;
    }
    const i = Math.trunc(n);
    if (i < 1 || i > 12) {
        return null;
    }
    return i;
}

/**
 * For **grouped** subplots only: applies saved `opts.axes` onto recomputed axes (match by `scale`, else by index).
 * - **X (index 0):** `side` always; non-empty `label` when set (Axes tab / JSON). Skips a known stale pattern:
 *   saved label {@link ROW_NUM_NAME} while the real X column is not row mode, so old full-chart ruler text
 *   does not override the X series label / column title from `toPlotOptions`.
 * **Y axes (index ≥ 1):** `side`, non-empty `label`, and valid `precision` (sig figs) are applied.
 */
export function mergeSavedGroupedSubplotAxesOntoComputed(
    computed: uPlot.Axis[],
    saved?: uPlot.Axis[] | null,
    xColumn?: string
): uPlot.Axis[] {
    if (!saved || !Array.isArray(saved) || saved.length === 0) {
        return computed;
    }
    return computed.map((ax, i) => {
        if (i === 0) {
            const pick0 = saved[0];
            if (!pick0) {
                return ax;
            }
            let out = applySideFromPick({ ...ax }, pick0);
            if (typeof pick0.label === 'string' && pick0.label.trim().length > 0) {
                const trimmed = pick0.label.trim();
                const ignoreStaleRowRuler =
                    xColumn !== undefined &&
                    trimmed === ROW_NUM_NAME &&
                    xColumn !== ROW_NUM_NAME;
                if (!ignoreStaleRowRuler) {
                    out = { ...out, label: trimmed } as uPlot.Axis;
                }
            }
            return out;
        }
        const byScale =
            typeof ax.scale === 'string' && ax.scale.length > 0
                ? saved.find(s => s.scale === ax.scale)
                : undefined;
        const pick = byScale ?? saved[i];
        if (!pick) {
            return ax;
        }
        let out = applySideFromPick({ ...ax }, pick);
        // Parent full-chart numeric axis label lists every Y column; do not apply it to each panel.
        const skipCombinedNumericLabel =
            typeof pick.scale === 'string' && pick.scale === 'numeric';
        if (
            typeof pick.label === 'string' &&
            pick.label.trim().length > 0 &&
            !skipCombinedNumericLabel
        ) {
            out = { ...out, label: pick.label.trim() } as uPlot.Axis;
        }
        const prec = normalizeAxisPrecision((pick as { precision?: unknown }).precision);
        if (prec !== null && prec !== undefined) {
            (out as { precision?: number }).precision = prec;
        }
        return out;
    });
}

/**
 * Axis from the full-chart {@link uPlot.Options} that corresponds to {@link PlotSettings.y}[yIndex],
 * matched via {@link uPlot.Series.scale} on series[yIndex + 1].
 */
function fullChartAxisForYColumn(
    options: uPlot.Options,
    settings: PlotSettings,
    yIndex: number,
    enumLabels?: EnumMap
): uPlot.Axis | null {
    const axes = options.axes;
    if (!axes?.length) {
        return null;
    }
    const ser = options.series?.[yIndex + 1];
    let scaleKey: string | undefined;
    if (ser && typeof ser === 'object' && !Array.isArray(ser)) {
        const sc = (ser as { scale?: string }).scale;
        if (sc !== undefined && sc !== null && String(sc).length > 0) {
            scaleKey = String(sc);
        }
    }
    if (scaleKey === undefined) {
        const col = settings.y[yIndex];
        scaleKey = col && enumLabels?.[col] ? col : 'numeric';
    }
    const found = axes.find(a => a.scale === scaleKey);
    if (found) {
        return found;
    }
    return axes[yIndex + 1] ?? null;
}

/**
 * Generates default plot options for uPlot.
 * @param settings - The plot settings containing x/y axis labels and options
 * @param enumLabels - Optional map of enumerated labels for y-axes
 * @returns PlotOptions object for uPlot
 */
export function toPlotOptions(
    settings: PlotSettings,
    enumLabels?: EnumMap,
    plotAxisOptions?: { xIsDatetime?: boolean }
): uPlot.Options {

    const userSettings : UserSettings = new UserSettings();
    const pfx = settings.plotComputedColumnPrefix;
    const xIsDatetime = plotAxisOptions?.xIsDatetime === true;
    const userXTime = settings.opts?.scales?.x?.time;
    const xTimeScale = userXTime === true || (xIsDatetime && userXTime !== false);

    // Identify which y-axes are enumerated and which are numeric
    const enumeratedAxes = new Set(enumLabels ? Object.keys(enumLabels) : []);
    const numericAxes = settings.y.filter(name => !enumeratedAxes.has(name));
    const enumeratedAxisList = settings.y.filter(name => enumeratedAxes.has(name));

    // Get display labels from settings.opts.series if provided, otherwise use field names
    const xLabel =
        (settings.opts?.series?.[0] as any)?.label || plotComputedColumnDisplayLabel(settings.x, pfx);
    // Match PlotSettings.title: index series[i+1] per Y column (opts.series may be shorter than 1 + y.length)
    const seriesLabels = settings.y.map((col, i) => {
        const ser = settings.opts?.series?.[i + 1] as { label?: string } | undefined;
        if (ser && typeof ser === 'object' && !Array.isArray(ser) && ser.label !== undefined && ser.label !== null && String(ser.label).length > 0) {
            return String(ser.label);
        }
        return plotComputedColumnDisplayLabel(col, pfx);
    });

    // Create a map from field name to display label
    const labelMap = new Map<string, string>();
    settings.y.forEach((fieldName, index) => {
        labelMap.set(fieldName, seriesLabels[index] || fieldName);
    });

    // Build axes array
    let axes : uPlot.Axis[] = [
        { 
            label: xLabel,
            stroke: '#fff',
            ticks: { stroke: '#fff' },
            side: uPlot.Axis.Side.Bottom
        }
    ];

    // Add a single axis for all numeric (non-enumerated) y-axes with comma-separated labels
    if (numericAxes.length > 0) {
        const numericLabels = numericAxes.map(name => labelMap.get(name) || name);
        axes.push({
            label: numericLabels.join(', '),
            stroke: '#fff',
            ticks: { stroke: '#fff', font: userSettings.tickFont } as any,
            grid: { stroke: userSettings.gridStroke },
            side: uPlot.Axis.Side.Left,
            scale: 'numeric'
        } as uPlot.Axis);
    }

    // Add individual axes for each enumerated y-axis
    enumeratedAxisList.forEach((name, index) => {
        // If there are numeric axes, start enumerated axes from the right (to avoid overlap)
        // Otherwise, start from the left
        const side = numericAxes.length > 0
            ? (index % 2 === 0 ? uPlot.Axis.Side.Right : uPlot.Axis.Side.Left)
            : (index % 2 === 0 ? uPlot.Axis.Side.Left : uPlot.Axis.Side.Right);
        
        axes.push({
            label: labelMap.get(name) || name,
            stroke: '#fff',
            ticks: { stroke: '#fff', font: userSettings.tickFont } as any,
            grid: { stroke: userSettings.gridStroke },
            side: side,
            scale: name
        } as uPlot.Axis);
    });

    // Build scales
    let scales: ScalesConfig = {
        x: { time: xTimeScale },
        numeric: { auto: true } as uPlot.Scale  // Shared scale for numeric data
    };

    // Add scales for enumerated axes with their ranges
    // Note: values functions will be added in configureEnums (functions can't be serialized to webview)
    enumeratedAxisList.forEach(name => {
        if (enumLabels && enumLabels[name]) {
            // For single values, use range [0, 1] instead of [0, 0] to ensure axis renders
            scales[name] = {
                range: [0, Math.max(1, enumLabels[name].length - 1)]
            } as any;
        } else {
            scales[name] = {} as any;
        }
    });

    // Build series array
    let series: uPlot.Series[] = [
        { label: xLabel } // X axis - use display label
    ];

    settings.y.forEach((name, index) => {
        const colorIndex = index % userSettings.seriesColors.length;
        const isEnumerated = enumeratedAxes.has(name);
        const displayLabel = labelMap.get(name) || name;
        
        series.push({
            label: displayLabel,
            stroke: userSettings.seriesColors[colorIndex][0],
            fill: userSettings.seriesColors[colorIndex][1],
            width: userSettings.seriesWidth,
            scale: isEnumerated ? name : 'numeric'
        });
    });

    const opts : uPlot.Options | undefined = settings.opts;

    const width = opts?.width !== undefined ? opts.width : userSettings.plotWidth;
    const height = opts?.height !== undefined ? opts.height : userSettings.plotHeight;

    // Merge series if opts.series exists (to preserve labels while keeping scales)
    let finalSeries = series;
    if (opts?.series) {
        finalSeries = series.map((s, index) => {
            const optSeries = opts.series?.[index];
            if (optSeries && typeof optSeries === 'object' && !Array.isArray(optSeries)) {
                const cleaned = Object.fromEntries(
                    Object.entries(optSeries as object).filter(([, v]) => v !== undefined)
                );
                return { ...s, ...cleaned };
            }
            return s;
        });
    }
    
    return {
        title: undefined, // No title needed (shown in tab and Y-axis label)
        id: opts?.id || 'chart',
        width: width as number,
        height: height as number,
        scales: mergeScalesWithDefaults(scales, opts?.scales as ScalesConfig | undefined),
        series: finalSeries,
        axes: mergeAxesWithDefaults(axes as uPlot.Axis[], opts?.axes),
        legend: { show: true }
    };
}

/**
 * Parses a JSON file and returns its contents as a PlotFileData object.
 * Also infers column types from the data.
 * @param filename - The path to the JSON file
 * @returns A Promise that resolves to a PlotFileData object
 */
export function parseJSON(filename: string): Promise<PlotFileData> {
    return new Promise((resolve, reject) => {
        fs.readFile(filename, 'utf8', (err, data) => {
            if (err) {
                reject(err);
                return;
            }

            try {
                const jsonData = JSON.parse(data);
                let result: PlotFileData = {
                    headers: [],
                    rowData: [],
                    columnTypes: {}
                };

                // Assume the JSON structure is an array of objects
                if (Array.isArray(jsonData) && jsonData.length > 0) {
                    result.headers = Object.keys(jsonData[0]);
                    result.rowData = jsonData;
                    
                    // Infer column types from first row only
                    const columnTypes: { [key: string]: 'number' | 'text' } = {};
                    const firstRow = jsonData[0];
                    
                    result.headers.forEach(header => {
                        const value = firstRow[header];
                        
                        // Empty values default to text
                        if (value === null || value === undefined || value === '') {
                            columnTypes[header] = 'text';
                            return;
                        }
                        
                        // Check if value is numeric
                        const num = Number(value);
                        columnTypes[header] = isNaN(num) ? 'text' : 'number';
                    });
                    
                    result.columnTypes = columnTypes;
                } else {
                    throw new Error('Invalid JSON structure. Expected an array of objects.');
                }

                resolve(result);
            } catch (parseError) {
                reject(parseError);
            }
        });
    });
}

/**
 * Progress callback interface for incremental CSV parsing.
 */
export interface ParseProgress {
    /** Current progress percentage (0-100) */
    percentage: number;
    /** Number of rows parsed so far */
    rowsParsed: number;
    /** Estimated total rows (may be undefined if not yet determined) */
    estimatedTotalRows?: number;
    /** Current parsing phase */
    phase: 'reading' | 'parsing' | 'complete';
}

/**
 * Progress callback function type for CSV parsing.
 */
export type ParseProgressCallback = (progress: ParseProgress) => void;

/**
 * Options for CSV parsing.
 */
export interface ParseOptions {
    /** Progress callback for incremental parsing */
    onProgress?: ParseProgressCallback;
    /** Chunk size for reading large files (default: 64KB) */
    chunkSize?: number;
    /** Whether to store all data in memory (default: true) */
    storeInMemory?: boolean;
    /** Whether to convert numeric columns to numbers during parsing (default: false). 
     * Set to true for grid views that display all columns.
     * Set to false for plots that only use a few selected columns. */
    convertNumericColumns?: boolean;
    /** Optional array of column names to include during parsing. 
     * If provided, only these columns will be parsed and stored, reducing memory usage.
     * If not provided, all columns are parsed. */
    columnsToInclude?: string[];
    /**
     * Store columns in {@link PlotFileData.cols} and leave `rowData` empty.
     * Used by plots and dashboards to avoid the 3–4× row-object amplification.
     */
    storeColumnar?: boolean;
    /**
     * Stop after this many data rows (0 / unset = no limit). Incremental CSV parses
     * destroy the stream early; other paths truncate after a full read.
     */
    maxRows?: number;
    /** Delimiter character for CSV parsing (default: ','). Use 'auto' to auto-detect. */
    delimiter?: string;
    /**
     * When a format handler needs interactive params (e.g. HDF5 dataset), allow a quick pick.
     * Set false for dashboard/background loads (errors with guidance instead). Default true.
     */
    allowPrompt?: boolean;
}

/**
 * Parses a CSV file and returns its contents as a PlotFileData object.
 * @param filename - The path to the CSV file
 * @param options - Optional parsing options including progress callback
 * @returns A Promise that resolves to a PlotFileData object
 */
export function parseCSV(filename: string, options?: ParseOptions): Promise<PlotFileData> {
    return new Promise((resolve, reject) => {
        let delimiter = options?.delimiter || 'auto';
        const LARGE_FILE_THRESHOLD = 5 * 1024 * 1024;

        // If no progress callback is provided, use the simple synchronous approach
        if (!options?.onProgress) {
            // Check file size first — use streaming for large files to reduce peak memory
            fs.stat(filename, (statErr, stats) => {
                if (statErr) {
                    reject(statErr);
                    return;
                }

                const maxRows =
                    typeof options?.maxRows === 'number' && options.maxRows > 0 ? options.maxRows : 0;
                // Preview / row-capped loads always stream so we can stop early.
                if (stats.size > LARGE_FILE_THRESHOLD || maxRows > 0) {
                    const streamOptions: ParseOptions = {
                        ...options,
                        onProgress: () => {}
                    };
                    parseCSVIncremental(filename, streamOptions)
                        .then(resolve)
                        .catch(reject);
                    return;
                }

                fs.readFile(filename, 'utf8', (err, data) => {
                    if (err) {
                        reject(err);
                        return;
                    }

                    if (delimiter === 'auto') {
                        delimiter = detectDelimiter(data);
                    }
                    let result: PlotFileData = parseCSVContent(data, options?.convertNumericColumns ?? false, delimiter);
                    
                    // Filter headers, rowData, and columnTypes if columnsToInclude is specified
                    if (options?.columnsToInclude && options.columnsToInclude.length > 0) {
                        const columnsToInclude = options.columnsToInclude;
                        const columnFilterSet = new Set([ROW_NUM_NAME, ...columnsToInclude]);
                        
                        // Filter headers
                        result.headers = result.headers.filter(h => columnFilterSet.has(h));
                        
                        // Filter column types
                        result.columnTypes = Object.fromEntries(
                            Object.entries(result.columnTypes || {}).filter(([key]) => columnFilterSet.has(key))
                        );
                        
                        // Filter row data to only include specified columns
                        result.rowData = result.rowData.map(row => 
                            Object.fromEntries(
                                Object.entries(row).filter(([key]) => columnFilterSet.has(key))
                            )
                        );
                    }

                    if (options?.storeColumnar) {
                        ensurePlotFileCols(result, true);
                    }

                    const maxRows = options?.maxRows;
                    if (typeof maxRows === 'number' && maxRows > 0) {
                        result = truncatePlotFileToRows(result, maxRows);
                    }
                    
                    resolve(result);
                });
            });
            return;
        }

        // Use incremental parsing with progress reporting (or maxRows early-stop).
        parseCSVIncremental(filename, options)
            .then(resolve)
            .catch(reject);
    });
}


/**
 * Parses only the header line of a CSV file (or a format-handler conversion output).
 * Does not delete converted outputs even when deleteOutputAfterLoad is set.
 * @param filename - The path to the source file
 * @returns A Promise that resolves to an array of header strings
 */
export async function parseCSVHeadersOnly(filename: string, delimiter?: string): Promise<string[]> {
    let parsePath = filename;
    const converted = await ensureConvertedFile(filename, { allowPrompt: true });
    if (converted) {
        parsePath = converted.outputPath;
        if (converted.outputFormat === 'json') {
            const data = await parseJSON(parsePath);
            return data.headers;
        }
    }
    return parseCSVHeadersOnlyFromPath(parsePath, delimiter);
}

function parseCSVHeadersOnlyFromPath(filename: string, delimiter?: string): Promise<string[]> {
    return new Promise((resolve, reject) => {
        const stream = fs.createReadStream(filename, {
            encoding: 'utf8',
            highWaterMark: 1024 // Small chunk size for header reading
        });

        let buffer = '';
        let headers: string[] = [];
        let foundHeaders = false;
        let resolvedDelimiter = delimiter;

        stream.on('data', (chunk: string) => {
            if (foundHeaders) {
                return;
            }

            buffer += chunk;

            // Look for the first newline to get the header row
            const newlineIndex = buffer.indexOf('\n');
            if (newlineIndex !== -1) {
                const headerLine = buffer.substring(0, newlineIndex);
                if (resolvedDelimiter === undefined || resolvedDelimiter === 'auto') {
                    resolvedDelimiter = detectDelimiter(headerLine);
                }
                headers = parseCSVHeaders(headerLine, resolvedDelimiter);
                foundHeaders = true;
                stream.destroy(); // Stop reading the file
                resolve(headers);
            }
        });

        stream.on('end', () => {
            if (!foundHeaders) {
                // If no newline found, treat the entire content as header
                if (resolvedDelimiter === undefined || resolvedDelimiter === 'auto') {
                    resolvedDelimiter = detectDelimiter(buffer);
                }
                headers = parseCSVHeaders(buffer, resolvedDelimiter);
                resolve(headers);
            }
        });

        stream.on('error', (err) => {
            reject(err);
        });
    });
}

/**
 * Parses only the header line of a CSV string.
 */
export function parseCSVHeaders(content: string, delimiter: string = ','): string[] {
	let currentValue = '';
	let insideQuotes = false;
	const headers: string[] = [];

	for (let i = 0; i < content.length; i++) {
		const char = content[i];
		if (char === '"') {
			if (insideQuotes && content[i + 1] === '"') {
				currentValue += '"';
				i++;
			} else {
				insideQuotes = !insideQuotes;
			}
		} else if (char === delimiter && !insideQuotes) {
			headers.push(currentValue);
			currentValue = '';
		} else if ((char === '\n' || char === '\r') && !insideQuotes) {
			headers.push(currentValue);
			return [ROW_NUM_NAME, ...headers];
		} else {
			currentValue += char;
		}
	}
	headers.push(currentValue);
	return [ROW_NUM_NAME, ...headers];
}

/**
 * Parses rows of a CSV file, handling line breaks inside quoted cells.
 * Also infers column types during parsing for efficiency.
 * @param content - The CSV content to parse
 * @param headers - The header row
 * @param convertNumericColumns - Whether to convert numeric columns to numbers during parsing
 */
export function parseCSVRows(content: string, headers: string[], convertNumericColumns: boolean = false, delimiter: string = ','): { rows: Record<string, string | number>[], columnTypes: { [key: string]: 'number' | 'text' } } {
	let rows: Record<string, string | number>[] = [];
	const columnTypes: { [key: string]: 'number' | 'text' } = {};

	let currentRow: string[] = [];
	let currentValue = '';
	let insideQuotes = false;
	let lineIndex = 0;
	let i = 0;

	// Skip header line. Stop at LF, CR, or CRLF so classic-Mac (CR-only) files are
	// split into rows too (the row scanner below already treats \r as a terminator).
	while (i < content.length && content[i] !== '\n' && content[i] !== '\r') {
		i++;
	}
	if (content[i] === '\r' && content[i + 1] === '\n') {
		i += 2;
	} else {
		i++;
	}

	for (; i < content.length; i++) {
		const char = content[i];

		if (char === '"') {
			if (insideQuotes && content[i + 1] === '"') {
				currentValue += '"';
				i++;
			} else {
				insideQuotes = !insideQuotes;
			}
		} else if (char === delimiter && !insideQuotes) {
			currentRow.push(currentValue);
			currentValue = '';
		} else if ((char === '\n' || char === '\r') && !insideQuotes) {
			currentRow.push(currentValue);
			currentValue = '';

			if (currentRow.length > 0 && currentRow.some(v => v !== '')) {
				// Infer column types from first data row only
				if (rows.length === 0) {
					headers.forEach((header, index) => {
						const value = index === 0 ? String(1) : currentRow[index - 1];
						
						// Empty values default to text
						if (value === null || value === undefined || value === '') {
							columnTypes[header] = 'text';
							return;
						}
						
						// Check if value is numeric
						const num = Number(value);
						columnTypes[header] = isNaN(num) ? 'text' : 'number';
					});
				}
				
				const rowObject: Record<string, string | number> = {};
				const rowIndex = rows.length;
				for (let hi = 0; hi < headers.length; hi++) {
					const key = headers[hi];
					const value: string = hi === 0 ? String(rowIndex + 1) : currentRow[hi - 1] ?? '';
					if (convertNumericColumns && columnTypes[key] === 'number' && value !== '') {
						const num = Number(value);
						rowObject[key] = isNaN(num) ? value : num;
					} else {
						rowObject[key] = value;
					}
				}
				rows.push(rowObject);
			}

			currentRow = [];
			lineIndex++;
		} else {
			currentValue += char;
		}
	}

	// Handle last row (if no newline at end)
	if (currentValue !== '' || currentRow.length > 0) {
		currentRow.push(currentValue);
		
		// Infer column types from first data row only
		if (rows.length === 0) {
			headers.forEach((header, index) => {
				const value = index === 0 ? String(1) : currentRow[index - 1];
				
				// Empty values default to text
				if (value === null || value === undefined || value === '') {
					columnTypes[header] = 'text';
					return;
				}
				
				// Check if value is numeric
				const num = Number(value);
				columnTypes[header] = isNaN(num) ? 'text' : 'number';
			});
		}
		
		const rowObject: Record<string, string | number> = {};
		const rowIndex = rows.length;
		for (let hi = 0; hi < headers.length; hi++) {
			const key = headers[hi];
			const value: string = hi === 0 ? String(rowIndex + 1) : currentRow[hi - 1] ?? '';
			if (convertNumericColumns && columnTypes[key] === 'number' && value !== '') {
				const num = Number(value);
				rowObject[key] = isNaN(num) ? value : num;
			} else {
				rowObject[key] = value;
			}
		}
		rows.push(rowObject);
	}

	return { rows, columnTypes };
}

/**
 * Parses the entire CSV content (headers + rows).
 * Infers column types during parsing for maximum efficiency.
 * @param content - The CSV content to parse
 * @param convertNumericColumns - Whether to convert numeric columns to numbers during parsing
 */
export function parseCSVContent(content: string, convertNumericColumns: boolean = false, delimiter: string = ','): PlotFileData {
	const headers = parseCSVHeaders(content, delimiter);
	const { rows, columnTypes } = parseCSVRows(content, headers, convertNumericColumns, delimiter);
	return { headers, rowData: rows, columnTypes };
}

/**
 * Incremental CSV parser that reads files in chunks and reports progress.
 * Also infers column types during parsing for maximum efficiency.
 * @param filename - The path to the CSV file
 * @param options - Parsing options including progress callback
 * @returns A Promise that resolves to a PlotFileData object
 */
export function parseCSVIncremental(filename: string, options: ParseOptions): Promise<PlotFileData> {
    return new Promise((resolve, reject) => {
        const chunkSize = options.chunkSize || 64 * 1024; // 64KB default
        const storeColumnar = options.storeColumnar === true;
        const storeInMemory = !storeColumnar && options.storeInMemory !== false; // Default to true
        const convertNumericColumns = options.convertNumericColumns ?? false;
        const columnsToInclude = options.columnsToInclude;
        const onProgress = options.onProgress || (() => undefined);
        const maxRows =
            typeof options.maxRows === 'number' && options.maxRows > 0 ? options.maxRows : 0;
        const delimiter = options.delimiter && options.delimiter !== 'auto' ? options.delimiter : ',';

        let headers: string[] = [];
        let rowData: Record<string, string | number>[] = [];
        const cols: Record<string, (string | number | null)[]> = {};
        const columnTypes: { [key: string]: 'number' | 'text' } = {};
        let buffer = '';
        let position = 0;
        let fileSize = 0;
        let rowsParsed = 0;
        let estimatedTotalRows = 0;
        let isFirstChunk = true;
        let lastReportedPercentage = 0;
        let globalRowCount = 0;
        let typesInferred = false;
        let stoppedEarly = false;

        // Get file size for progress calculation
        fs.stat(filename, (err, stats) => {
            if (err) {
                reject(err);
                return;
            }
            fileSize = stats.size;

            const stream = fs.createReadStream(filename, { 
                encoding: 'utf8',
                highWaterMark: chunkSize 
            });

            const finish = () => {
                const filteredHeaders = columnsToInclude
                    ? headers.filter(h => h === ROW_NUM_NAME || columnsToInclude.includes(h))
                    : headers;
                const filteredColumnTypes = columnsToInclude
                    ? Object.fromEntries(
                        Object.entries(columnTypes).filter(([key]) =>
                            key === ROW_NUM_NAME || columnsToInclude.includes(key)
                        )
                    )
                    : columnTypes;
                let result: PlotFileData = {
                    headers: filteredHeaders,
                    rowData,
                    columnTypes: filteredColumnTypes,
                    ...(storeColumnar ? { cols } : {})
                };
                if (maxRows > 0 && plotFileRowCount(result) > maxRows) {
                    result = truncatePlotFileToRows(result, maxRows);
                }
                onProgress({
                    percentage: 100,
                    rowsParsed: plotFileRowCount(result),
                    estimatedTotalRows: stoppedEarly ? estimatedTotalRows : plotFileRowCount(result),
                    phase: 'complete'
                });
                resolve(result);
            };

            stream.on('data', (chunk: string) => {
                if (stoppedEarly) {
                    return;
                }
                buffer += chunk;
                position += chunk.length;

                // Report reading progress
                const readPercentage = Math.min(90, (position / fileSize) * 100);
                if (readPercentage > lastReportedPercentage) {
                    lastReportedPercentage = readPercentage;
                    onProgress({
                        percentage: readPercentage,
                        rowsParsed,
                        estimatedTotalRows,
                        phase: 'reading'
                    });
                }

                // Process complete rows from buffer
                const { completeRows, remainingBuffer, inferredTypes, appended } = processBufferIncremental(
                    buffer, 
                    headers, 
                    isFirstChunk,
                    storeInMemory,
                    globalRowCount,
                    columnTypes,
                    convertNumericColumns,
                    typesInferred,
                    columnsToInclude,
                    delimiter,
                    storeColumnar ? cols : undefined
                );

                if (isFirstChunk && completeRows.headers) {
                    headers = completeRows.headers;
                    isFirstChunk = false;
                    
                    // Estimate total rows based on file size and average row length
                    const avgRowLength = position / Math.max(1, appended || completeRows.rows.length);
                    estimatedTotalRows = Math.floor(fileSize / avgRowLength);
                }
                
                if (inferredTypes) {
                    typesInferred = true;
                }

                if (storeInMemory) {
                    rowData.push(...completeRows.rows);
                }
                
                rowsParsed += appended || completeRows.rows.length;
                globalRowCount += appended || completeRows.rows.length;
                buffer = remainingBuffer;

                // Report parsing progress
                const parsePercentage = Math.min(95, (position / fileSize) * 100);
                if (parsePercentage > lastReportedPercentage) {
                    lastReportedPercentage = parsePercentage;
                    onProgress({
                        percentage: parsePercentage,
                        rowsParsed,
                        estimatedTotalRows,
                        phase: 'parsing'
                    });
                }

                if (maxRows > 0 && rowsParsed >= maxRows) {
                    stoppedEarly = true;
                    stream.destroy();
                    finish();
                }
            });

            stream.on('end', () => {
                if (stoppedEarly) {
                    return;
                }
                // Process any remaining data in buffer
                if (buffer.trim()) {
                    const { completeRows, appended: tailAppended } = processBufferIncremental(
                        buffer, 
                        headers, 
                        false,
                        storeInMemory,
                        globalRowCount,
                        columnTypes,
                        convertNumericColumns,
                        typesInferred,
                        columnsToInclude,
                        delimiter,
                        storeColumnar ? cols : undefined
                    );
                    
                    if (storeInMemory) {
                        rowData.push(...completeRows.rows);
                    }
                    
                    rowsParsed += tailAppended || completeRows.rows.length;
                }

                finish();
            });

            stream.on('error', (err) => {
                if (stoppedEarly) {
                    return;
                }
                reject(err);
            });
        });
    });
}

/**
 * Processes a buffer of CSV data incrementally, extracting complete rows.
 * @param buffer - The current buffer content
 * @param headers - Already parsed headers (empty for first chunk)
 * @param isFirstChunk - Whether this is the first chunk being processed
 * @param storeInMemory - Whether to store parsed rows in memory
 * @param globalRowCount - Current global row count for continuous row numbering
 * @param columnTypes - Column type inference map (updated during processing)
 * @param convertNumericColumns - Whether to convert numeric columns during parsing
 * @param typesInferred - Whether types have already been inferred from first row
 * @param columnsToInclude - Optional array of column names to filter during parsing
 * @returns Object containing complete rows, remaining buffer, and whether types were inferred
 */
function processBufferIncremental(
    buffer: string, 
    headers: string[], 
    isFirstChunk: boolean,
    storeInMemory: boolean,
    globalRowCount: number = 0,
    columnTypes: { [key: string]: 'number' | 'text' } = {},
    convertNumericColumns: boolean = false,
    typesInferred: boolean = false,
    columnsToInclude?: string[],
    delimiter: string = ',',
    cols?: Record<string, (string | number | null)[]>
): { completeRows: { headers?: string[], rows: Record<string, string | number>[] }, remainingBuffer: string, inferredTypes: boolean, appended: number } {
    const rows: Record<string, string | number>[] = [];
    let appended = 0;
    let remainingBuffer = buffer;
    let currentRow: string[] = [];
    let currentValue = '';
    let insideQuotes = false;
    let i = 0;

    // Create column filter set if columnsToInclude is provided
    let columnFilterSet: Set<string> | undefined;
    if (columnsToInclude && columnsToInclude.length > 0) {
        columnFilterSet = new Set([ROW_NUM_NAME, ...columnsToInclude]);
    }

    // If this is the first chunk, try to parse headers
    if (isFirstChunk && headers.length === 0) {
        for (; i < buffer.length; i++) {
            const char = buffer[i];
            if (char === '"') {
                if (insideQuotes && buffer[i + 1] === '"') {
                    currentValue += '"';
                    i++;
                } else {
                    insideQuotes = !insideQuotes;
                }
            } else if (char === delimiter && !insideQuotes) {
                currentRow.push(currentValue);
                currentValue = '';
            } else if ((char === '\n' || char === '\r') && !insideQuotes) {
                currentRow.push(currentValue);
                headers = [ROW_NUM_NAME, ...currentRow];
                i++;
                break;
            } else {
                currentValue += char;
            }
        }
        remainingBuffer = buffer.substring(i);
    }

    // Parse remaining rows
    currentRow = [];
    currentValue = '';
    insideQuotes = false;
    let lastCompleteRowEnd = 0;

    // Precompute filtered header list + index map once per chunk (not per row).
    const filteredHeaders = headers.filter(key => !columnFilterSet || columnFilterSet.has(key));
    const headerIndex = new Map<string, number>();
    for (let hi = 0; hi < headers.length; hi++) {
        headerIndex.set(headers[hi], hi);
    }

    for (i = 0; i < remainingBuffer.length; i++) {
        const char = remainingBuffer[i];
        
        if (char === '"') {
            if (insideQuotes && remainingBuffer[i + 1] === '"') {
                currentValue += '"';
                i++;
            } else {
                insideQuotes = !insideQuotes;
            }
        } else if (char === delimiter && !insideQuotes) {
            currentRow.push(currentValue);
            currentValue = '';
        } else if ((char === '\n' || char === '\r') && !insideQuotes) {
            currentRow.push(currentValue);
            currentValue = '';

            if (currentRow.length > 0 && currentRow.some(v => v !== '')) {
                if (storeInMemory || cols) {
                    // Infer column types from first data row only
                    if (!typesInferred) {
                        headers.forEach((header, index) => {
                            // Skip columns not in filter set
                            if (columnFilterSet && !columnFilterSet.has(header)) {
                                return;
                            }
                            
                            const value = index === 0 ? String(globalRowCount + 1) : currentRow[index - 1];
                            
                            // Empty values default to text
                            if (value === null || value === undefined || value === '') {
                                columnTypes[header] = 'text';
                                return;
                            }
                            
                            // Check if value is numeric
                            const num = Number(value);
                            columnTypes[header] = isNaN(num) ? 'text' : 'number';
                        });
                        typesInferred = true;
                    }

                    if (cols) {
                        const ordinal = globalRowCount + appended + 1;
                        for (let fi = 0; fi < filteredHeaders.length; fi++) {
                            const key = filteredHeaders[fi];
                            if (!cols[key]) {
                                cols[key] = [];
                            }
                            const index = headerIndex.get(key) ?? -1;
                            const value: string =
                                index === 0
                                    ? String(ordinal)
                                    : currentRow[index - 1] ?? '';
                            if (convertNumericColumns && columnTypes[key] === 'number' && value !== '') {
                                const num = Number(value);
                                cols[key].push(isNaN(num) ? value : num);
                            } else {
                                cols[key].push(value);
                            }
                        }
                        appended++;
                    } else {
                        // Build row object with optimized conversion logic (no per-row indexOf).
                        const rowObject: Record<string, string | number> = {};
                        for (let fi = 0; fi < filteredHeaders.length; fi++) {
                            const key = filteredHeaders[fi];
                            const index = headerIndex.get(key) ?? -1;
                            const value: string =
                                index === 0
                                    ? String(globalRowCount + rows.length + 1)
                                    : currentRow[index - 1] ?? '';
                            if (convertNumericColumns && columnTypes[key] === 'number' && value !== '') {
                                const num = Number(value);
                                rowObject[key] = isNaN(num) ? value : num;
                            } else {
                                rowObject[key] = value;
                            }
                        }
                        rows.push(rowObject);
                    }
                }
                lastCompleteRowEnd = i + 1;
            }

            currentRow = [];
        } else {
            currentValue += char;
        }
    }

    // Update remaining buffer to exclude processed complete rows
    remainingBuffer = remainingBuffer.substring(lastCompleteRowEnd);

    return {
        completeRows: { headers: isFirstChunk ? headers : undefined, rows },
        remainingBuffer,
        inferredTypes: typesInferred,
        appended: cols ? appended : rows.length
    };
}

/**
 * Parses a file based on its extension (JSON or CSV), or via a registered format
 * handler that converts to CSV/JSON first. Defaults to CSV if the extension is
 * not recognized and no handler is registered.
 * @param filename - The path to the file
 * @param options - Optional parsing options for CSV files
 * @returns A Promise that resolves to a PlotFileData object
 */
export async function parseFile(filename: string, options?: ParseOptions): Promise<PlotFileData> {
    let parsePath = filename;
    let outputFormat: 'csv' | 'json' | undefined;
    let deleteAfter: string | undefined;

    const converted = await ensureConvertedFile(filename, { allowPrompt: options?.allowPrompt });
    if (converted) {
        parsePath = converted.outputPath;
        outputFormat = converted.outputFormat;
        if (converted.deleteAfterLoad) {
            deleteAfter = converted.outputPath;
        }
    }

    try {
        const ext = path.extname(parsePath).toLowerCase();
        const asJson = outputFormat === 'json' || (!converted && ext === '.json');
        if (asJson) {
            let jsonData = await parseJSON(parsePath);
            if (options?.storeColumnar) {
                ensurePlotFileCols(jsonData, true);
            }
            const maxRows = options?.maxRows;
            if (typeof maxRows === 'number' && maxRows > 0) {
                jsonData = truncatePlotFileToRows(jsonData, maxRows);
            }
            return jsonData;
        }
        const resolvedOptions = options ? { ...options } : {};
        if (!resolvedOptions.delimiter) {
            const userSettings = new UserSettings();
            resolvedOptions.delimiter = userSettings.csvDelimiter;
        }
        return await parseCSV(parsePath, resolvedOptions);
    } finally {
        if (deleteAfter) {
            try {
                fs.unlinkSync(deleteAfter);
            } catch {
                /* ignore */
            }
            getFormatRegistry()?.unrecordOutputPath(deleteAfter);
            getFormatConversionHost()?.deleteSidecar(deleteAfter);
        }
    }
}

/**
 * Statistics for a single column
 */
export interface ColumnStatistics {
    count: number;
    nullCount: number;
    min?: number;
    max?: number;
    mean?: number;
    median?: number;
    stdDev?: number;
    type: 'number' | 'text';
}

/**
 * Computes summary statistics for all columns in a PlotFileData object.
 * @param data - The parsed file data
 * @returns A map of column name to ColumnStatistics
 */
export function computeColumnStatistics(data: PlotFileData): { [column: string]: ColumnStatistics } {
    const stats: { [column: string]: ColumnStatistics } = {};
    
    for (const header of data.headers) {
        if (header === ROW_NUM_NAME) { continue; }
        
        const values = data.rowData.map(row => row[header]);
        const nullCount = values.filter(v => v === null || v === undefined || v === '').length;
        const columnType = data.columnTypes?.[header] || 'text';
        
        if (columnType === 'number') {
            const numericValues = values
                .filter(v => v !== null && v !== undefined && v !== '')
                .map(v => typeof v === 'number' ? v : Number(v))
                .filter(v => !isNaN(v));
            
            if (numericValues.length > 0) {
                const sorted = [...numericValues].sort((a, b) => a - b);
                const sum = numericValues.reduce((a, b) => a + b, 0);
                const mean = sum / numericValues.length;
                const variance = numericValues.reduce((acc, v) => acc + (v - mean) ** 2, 0) / numericValues.length;
                
                const mid = Math.floor(sorted.length / 2);
                const median = sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
                
                stats[header] = {
                    count: values.length,
                    nullCount,
                    min: sorted[0],
                    max: sorted[sorted.length - 1],
                    mean,
                    median,
                    stdDev: Math.sqrt(variance),
                    type: 'number'
                };
            } else {
                stats[header] = { count: values.length, nullCount, type: 'number' };
            }
        } else {
            stats[header] = { count: values.length, nullCount, type: 'text' };
        }
    }
    
    return stats;
}

/** One row for the grid summary statistics panel (labels match AG Grid header names). */
export type GridStatisticsRow = {
    /** Display name: `columnDefs[].headerName` when set, otherwise the field / data column name */
    label: string;
    /** Data column key in row objects */
    field: string;
    stats: ColumnStatistics;
};

/**
 * Orders statistics like {@link PlotFileData.headers} and sets {@link GridStatisticsRow.label}
 * from AG Grid `columnDefs` so the stats table matches on-screen column titles.
 */
export function buildGridStatisticsPresentation(
    data: PlotFileData,
    raw: { [column: string]: ColumnStatistics },
    /** Merged grid options from settings; may include AG Grid `columnDefs` (not on our narrow {@link GridOptions} type). */
    gridOptions?: unknown
): GridStatisticsRow[] {
    const defs = (gridOptions as { columnDefs?: Array<{ field?: string; headerName?: string }> } | null | undefined)?.columnDefs;
    const labelForField = (field: string): string => {
        const def = defs?.find(c => c.field === field);
        const name = def?.headerName;
        return typeof name === 'string' && name.length > 0 ? name : field;
    };
    const rows: GridStatisticsRow[] = [];
    for (const header of data.headers) {
        if (header === ROW_NUM_NAME) {
            continue;
        }
        const stat = raw[header];
        if (!stat) {
            continue;
        }
        rows.push({ field: header, label: labelForField(header), stats: stat });
    }
    return rows;
}

/**
 * Interface for AG Grid settings that can be saved and applied to files
 */
export class GridSettings {
    public readonly tooltip: vscode.MarkdownString;
    public readonly json: string;

    constructor(
        public readonly gridOptions?: GridOptions,
        public readonly userOptions?: GridUserOptions,
        public readonly title?: string
    ) {
        this.gridOptions = gridOptions;
        this.userOptions = userOptions;
        this.title = title || 'Grid Settings';
        this.json = JSON.stringify(this.toJSON());
        this.tooltip = new vscode.MarkdownString(`**Grid Settings:**:\n${this.json}`);
    }

    /**
     * Validates if the given settings object is a valid GridSettings instance.
     * Checks for gridOptions or userOptions presence.
     */
    static isValid(settings: GridSettings | any): boolean {
        return Boolean(settings && (settings.gridOptions || settings.userOptions));
    }

    /**
     * Custom JSON serialization method
     */
    toJSON(): { gridOptions?: GridOptions; userOptions?: GridUserOptions; title?: string } {
        const result: any = {};
        if (this.gridOptions) {
            result.gridOptions = this.gridOptions;
        }
        if (this.userOptions) {
            result.userOptions = this.userOptions;
        }
        if (this.title) {
            result.title = this.title;
        }
        return result;
    }

    /**
     * Determines which columns should be parsed based on grid settings.
     * Returns undefined if all columns should be parsed, or an array of column names to include.
     * 
     * @param allHeaders - Optional array of all available column headers (for validation)
     * @returns Array of column names to parse, or undefined to parse all columns
     */
    getColumnsToInclude(allHeaders?: string[]): string[] | undefined {
        // If includeHiddenColumns is true, parse all columns
        if (this.userOptions?.includeHiddenColumns === true) {
            return undefined;
        }

        // If visibleColumns is specified and includeHiddenColumns is false/undefined, use it
        if (this.userOptions?.visibleColumns && this.userOptions.visibleColumns.length > 0) {
            const visibleColumns = this.userOptions.visibleColumns;
            
            // If we have headers, validate that visible columns exist
            if (allHeaders) {
                const validColumns = visibleColumns.filter(col => allHeaders.includes(col));
                return validColumns.length > 0 ? validColumns : undefined;
            }
            
            return visibleColumns;
        }

        // No visible columns specified - parse all columns
        return undefined;
    }
}

/**
 * Interface for AG Grid settings JSON file structure (standalone files)
 */
export interface GridSettingsFile {
    gridOptions?: GridOptions;
    userOptions?: GridUserOptions;
}

/**
 * Parses a JSON file containing AG Grid settings.
 * @param filename - The path to the JSON settings file
 * @returns A Promise that resolves to a GridSettingsFile object
 * @throws Will throw an error if the file cannot be read or parsed
 * 
 * @example
 * const settings = await parseGridSettingsFile('table-config.json');
 * if (settings.gridOptions) {
 *   // Apply grid options
 * }
 */
export function parseGridSettingsFile(filename: string): Promise<GridSettingsFile> {
    return new Promise((resolve, reject) => {
        fs.readFile(filename, 'utf8', (err, data) => {
            if (err) {
                reject(err);
                return;
            }

            try {
                const settings = JSON.parse(data) as GridSettingsFile;
                
                // Validate that it's an object
                if (typeof settings !== 'object' || settings === null) {
                    throw new Error('Invalid grid settings file. Expected an object.');
                }
                
                resolve(settings);
            } catch (parseError) {
                reject(parseError);
            }
        });
    });
}

/**
 * Processes PlotFileData into EnumeratedData, handling both numeric and non-numeric values.
 * Optimized to avoid redundant type conversion when data is already numeric.
 * @param fileData - The input PlotFileData object
 * @param settings - The plot settings, including x-axis, y-axes, and optional plot options.
 * @param generateEnumLabels - Flag to control whether enum labels are generated (default: true)
 * @returns An EnumeratedData object with parsed and potentially enumerated data
 */
export function processFileData(fileData: PlotFileData, settings: PlotSettings,
    generateEnumLabels: boolean = true, datetimeColumnsEnabled: boolean = true): EnumeratedData {
    const result: EnumeratedData = { data: {}, labels: {} };
    const keys = collectKeysForProcessFileData(settings, fileData.headers);

    keys.forEach((key, _) => {
        const values = plotFileColumn(fileData, key);
        if (values && values.length > 0) {
            // Column absent from every row (e.g. grid-only derived name when reopening from CSV)
            if (values.every(v => v === undefined)) {
                result.data[key] = new Array(values.length).fill(null);
                return;
            }

            const isXColumn = key === settings.x && settings.x !== ROW_NUM_NAME;
            const xMode: ResolvedXColumnMode | null = isXColumn
                ? resolveXColumnMode(settings, datetimeColumnsEnabled, values)
                : null;

            if (isXColumn && xMode === 'datetime') {
                result.data[key] = parseDatetimeSeries(values, settings.datetimeFormat);
                if (fileData.columnTypes) {
                    fileData.columnTypes[key] = 'datetime';
                }
                return;
            }

            const firstValue = values[0];

            if (isXColumn && xMode === 'number') {
                result.data[key] = values.map(v => {
                    const num = typeof v === 'number' ? v : Number(v);
                    return (isNaN(num) || v === '' || v === null || v === undefined) ? null : num;
                });
                return;
            }

            if (isXColumn && xMode === 'text') {
                if (generateEnumLabels) {
                    const enumLabels = [...new Set(values)].sort();
                    result.data[key] = values
                        .filter(v => v !== null)
                        .map(v => enumLabels.indexOf(v as string));
                    result.labels[key] = enumLabels
                        .filter(label => typeof label === 'string')
                        .map(label => label as string);
                } else {
                    result.data[key] = new Array(values.length).fill(0);
                    console.warn(`Skipping string data in column ${key}, enumerations not enabled`);
                }
                return;
            }
            
            // Check if data is already numeric (optimized for pre-converted data)
            if (typeof firstValue === 'number') {
                // Data already converted during parsing - use directly
                result.data[key] = values.map(v => {
                    if (typeof v === 'number') {
                        return isNaN(v) ? null : v;
                    }
                    // Fallback for mixed types (shouldn't happen with column filtering)
                    const num = Number(v);
                    return (isNaN(num) || v === "" || v === null) ? null : num;
                });
            } else if (typeof firstValue === 'string' && !isNaN(Number(firstValue))) {
                // String that represents a number (backward compatibility)
                result.data[key] = values.map(v => {
                    const num = Number(v);
                    return (isNaN(num) || v === "" || v === null) ? null : num;
                });
            } else {
                // Non-numeric data - handle enumeration
                if (generateEnumLabels) {
                    const enumLabels = [...new Set(values)].sort();
                    result.data[key] = values
                        .filter(v => v !== null) // Filter out null values
                        .map(v => enumLabels.indexOf(v as string)); // Cast to string
                    result.labels[key] = enumLabels.filter(label => typeof label === 'string').map(label => label as string); // Ensure only strings
                } else {
                    result.data[key] = new Array(values.length).fill(0);
                    console.warn(`Skipping string data in column ${key}, enumerations not enabled`);
                }
            }
        }
    });

    return result;
}

/**
 * Rebuilds opts.series for a subplot group so indices match `group` order.
 * Parent opts.series is ordered as [X, ...settingsY]; merging by index in toPlotOptions
 * would mis-assign labels when group order differs from settings.y.
 */
function rebuildSeriesForSubplotGroup(
    fullSeries: uPlot.Series[],
    fullY: string[],
    group: string[],
    plotComputedPrefix: string
): uPlot.Series[] {
    const xSeries = fullSeries[0] ?? { label: '' };
    const rebuilt: uPlot.Series[] = [xSeries];
    for (const col of group) {
        const yi = fullY.indexOf(col);
        rebuilt.push(
            fullSeries[yi + 1] ?? { label: plotComputedColumnDisplayLabel(col, plotComputedPrefix) }
        );
    }
    return rebuilt;
}

/**
 * Generates subplot configurations from plot data.
 * 
 * @param plotData - The plot data in uPlot format
 * @param settings - The plot settings
 * @param options - The base uPlot options
 * @param enumLabels - Optional enum labels map
 * @returns Array of SubplotConfig objects, one for each Y-axis
 */
export function generateSubplotConfigs(
    plotData: uPlot.AlignedData,
    settings: PlotSettings,
    options: uPlot.Options,
    enumLabels?: EnumMap,
    enumAxisConfigs?: EnumAxisConfig[]
): SubplotConfig[] {
    const userSettings = new UserSettings();
    const pfx = settings.plotComputedColumnPrefix;
    const xLabel =
        (options.series?.[0] as any)?.label || plotComputedColumnDisplayLabel(settings.x, pfx);
    // Parent options carry the datetime X detection (scales.x.time from toPlotOptions);
    // grouped panels rebuild their options and must inherit it or ticks fall back to
    // raw epoch-second numbers.
    const xIsDatetime = ((options.scales as ScalesConfig | undefined)?.x as uPlot.Scale | undefined)?.time === true;
    const enumCfgByName = new Map<string, EnumAxisConfig>();
    if (enumAxisConfigs) {
        for (const c of enumAxisConfigs) {
            enumCfgByName.set(c.axisName, c);
        }
    }

    const enumCfgForColumn = (yAxis: string): EnumAxisConfig | undefined => {
        const fromList = enumCfgByName.get(yAxis);
        if (fromList) {
            return fromList;
        }
        if (!enumLabels?.[yAxis]) {
            return undefined;
        }
        return {
            axisName: yAxis,
            labels: enumLabels[yAxis],
            size: Math.max(...enumLabels[yAxis].map(v => v.length * 10)),
            range: [0, Math.max(1, enumLabels[yAxis].length - 1)] as [number, number]
        };
    };

    // Determine groups: use subplotGroups if defined, otherwise one series per subplot
    const hasGroups = settings.subplotGroups && settings.subplotGroups.length > 0;

    if (!hasGroups) {
        // Original behavior: one subplot per Y column
        const subplotConfigs: SubplotConfig[] = [];
        settings.y.forEach((yAxis, index) => {
            const colorIndex = index % userSettings.seriesColors.length;
            const yLabel =
                (options.series?.[index + 1] as any)?.label ||
                plotComputedColumnDisplayLabel(yAxis, pfx);
            
            const defaultYAxis: uPlot.Axis = {
                label: yLabel,
                stroke: '#fff',
                ticks: { stroke: '#fff', font: userSettings.tickFont } as any,
                grid: { stroke: userSettings.gridStroke },
                side: uPlot.Axis.Side.Left,
                scale: 'y'
            } as uPlot.Axis;
            const fullYAxis = fullChartAxisForYColumn(options, settings, index, enumLabels);
            const mergedYAxis = mergeAxisOntoDefault(defaultYAxis, fullYAxis);
            // Parent opts.axes for numeric Y is one combined ruler for the full chart; keep this panel's label.
            mergedYAxis.label = yLabel;
            mergedYAxis.scale = 'y';

            const baseSubScales: ScalesConfig = {
                x: (options.scales?.x || { time: false }) as uPlot.Scale,
                y: {} as uPlot.Scale
            };
            const subOpts: uPlot.Options = {
                ...options,
                id: `subplot-${index}`,
                title: undefined,
                scales: mergeScalesWithDefaults(
                    baseSubScales,
                    scalesSubset(settings.opts?.scales as ScalesConfig | undefined, ['x', 'y'])
                ) as any,
                axes: [
                    options.axes?.[0] || { 
                        label: xLabel, stroke: '#fff',
                        ticks: { stroke: '#fff' }, side: uPlot.Axis.Side.Bottom
                    },
                    mergedYAxis
                ],
                series: [
                    options.series?.[0] || { label: xLabel },
                    {
                        label: yLabel,
                        stroke: userSettings.seriesColors[colorIndex][0],
                        fill: userSettings.seriesColors[colorIndex][1],
                        width: userSettings.seriesWidth, scale: 'y'
                    }
                ]
            };

            const subplotData: uPlot.AlignedData = [plotData[0], plotData[index + 1]];
            const enumCfg = enumCfgForColumn(yAxis);

            subplotConfigs.push({
                data: subplotData,
                opts: subOpts,
                yAxisName: yAxis,
                yColumns: [yAxis],
                enumAxisConfig: enumCfg,
                enumAxisConfigs: enumCfg ? [enumCfg] : undefined
            });
        });
        return subplotConfigs;
    }

    // Grouped subplots: each group rendered like subplots="none" for those columns
    const groups: string[][] = [...settings.subplotGroups!];

    // Add catch-all group for ungrouped Y columns
    const grouped = new Set(groups.flat());
    const ungrouped = settings.y.filter(col => !grouped.has(col));
    if (ungrouped.length > 0) {
        groups.push(ungrouped);
    }

    const subplotConfigs: SubplotConfig[] = [];
    let globalColorOffset = 0;

    groups.forEach((group, groupIndex) => {
        // Build a temporary PlotSettings for this group to reuse toPlotOptions
        const groupEnumLabels: EnumMap | undefined = enumLabels
            ? Object.fromEntries(Object.entries(enumLabels).filter(([k]) => group.includes(k)))
            : undefined;
        const groupEnumOrUndefined = groupEnumLabels && Object.keys(groupEnumLabels).length > 0
            ? groupEnumLabels : undefined;

        // Drop parent axes/scales so toPlotOptions rebuilds them for this group. Otherwise
        // opts.axes from the full chart (e.g. stale bottom label "<Row>") overrides the
        // computed x-axis label and legend for every subplot panel.
        let groupOptsInput: uPlot.Options | undefined;
        if (settings.opts) {
            const { axes: _omitAxes, scales: _omitScales, series, ...rest } = settings.opts;
            const merged = { ...rest } as uPlot.Options;
            if (series && series.length > 0) {
                merged.series = rebuildSeriesForSubplotGroup(series, settings.y, group, pfx);
            }
            groupOptsInput = merged;
        }

        const groupSettings = new PlotSettings(
            settings.x,
            group,
            groupOptsInput,
            undefined,
            undefined,
            undefined,
            settings.plotComputedColumns,
            settings.plotComputedColumnPrefix,
            undefined,
            false,
            settings.xColumnType,
            settings.datetimeFormat,
            settings.datetimeTimezone,
            settings.enumMap
                ? Object.fromEntries(
                      Object.entries(settings.enumMap).filter(([k]) => group.includes(k) || k === settings.x)
                  )
                : undefined
        );
        const groupOpts = toPlotOptions(groupSettings, groupEnumOrUndefined, { xIsDatetime });

        // Override series colors with global continuous indexing
        groupOpts.series = groupOpts.series.map((s, seriesIdx) => {
            if (seriesIdx === 0) { return s; } // X series
            const globalIdx = (globalColorOffset + seriesIdx - 1) % userSettings.seriesColors.length;
            return {
                ...s,
                stroke: userSettings.seriesColors[globalIdx][0],
                fill: userSettings.seriesColors[globalIdx][1]
            };
        });

        groupOpts.id = `subplot-${groupIndex}`;
        groupOpts.title = undefined;

        if (settings.opts?.scales && typeof settings.opts.scales === 'object') {
            groupOpts.scales = mergeScalesWithDefaults(
                groupOpts.scales as ScalesConfig,
                settings.opts.scales as ScalesConfig
            );
        }

        if (settings.opts?.axes && settings.opts.axes.length > 0) {
            groupOpts.axes = mergeSavedGroupedSubplotAxesOntoComputed(
                groupOpts.axes as uPlot.Axis[],
                settings.opts.axes,
                settings.x
            );
        }

        // Build aligned data for this group: X + each Y column in the group
        const groupData: uPlot.AlignedData = [
            plotData[0],
            ...group.map(col => {
                const yIndex = settings.y.indexOf(col);
                return plotData[yIndex + 1];
            })
        ];

        // Build enum axis configs for this group (dense enum / enumMap)
        const groupEnumAxisConfigs: EnumAxisConfig[] = [];
        for (const col of group) {
            const cfg = enumCfgForColumn(col);
            if (cfg) {
                groupEnumAxisConfigs.push(cfg);
            }
        }
        applyEnumAxisConfigRangesToScales(groupOpts, groupEnumAxisConfigs, settings.x);

        subplotConfigs.push({
            data: groupData,
            opts: groupOpts,
            yAxisName: group.join(', '),
            yColumns: [...group],
            enumAxisConfig: groupEnumAxisConfigs.length === 1 ? groupEnumAxisConfigs[0] : undefined,
            enumAxisConfigs: groupEnumAxisConfigs.length > 0 ? groupEnumAxisConfigs : undefined
        });

        globalColorOffset += group.length;
    });

    return subplotConfigs;
}

function plotCoordIsFiniteNumber(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Pairs rows with finite numeric X; sorts by X; merges duplicate X with averaged finite Y (else null).
 */
function consolidateOverlaySeriesPoints(
    xArr: (number | null)[],
    yArr: (number | null)[]
): { xs: number[]; ys: (number | null)[] } {
    const n = Math.min(xArr.length, yArr.length);
    type Pair = { x: number; y: number | null };
    const pairs: Pair[] = [];
    for (let i = 0; i < n; i++) {
        const xv = xArr[i];
        if (plotCoordIsFiniteNumber(xv)) {
            const yv = yArr[i];
            pairs.push({
                x: xv,
                y:
                    yv !== null && yv !== undefined && plotCoordIsFiniteNumber(yv as number)
                        ? (yv as number)
                        : null
            });
        }
    }
    pairs.sort((a, b) => a.x - b.x);
    const xs: number[] = [];
    const ys: (number | null)[] = [];
    let i = 0;
    while (i < pairs.length) {
        const x = pairs[i].x;
        let sum = 0;
        let cnt = 0;
        while (i < pairs.length && pairs[i].x === x) {
            const yy = pairs[i].y;
            if (yy !== null) {
                sum += yy;
                cnt++;
            }
            i++;
        }
        xs.push(x);
        ys.push(cnt > 0 ? sum / cnt : null);
    }
    return { xs, ys };
}

/** Sorted unique merge of multiple ascending unique numeric arrays. */
function sortedUnionUniqueSortedArrays(arrays: number[][]): number[] {
    if (arrays.length === 0) {
        return [];
    }
    const merged: number[] = [];
    const idx: number[] = arrays.map(() => 0);
    for (;;) {
        let minVal = Infinity;
        let minArr = -1;
        for (let a = 0; a < arrays.length; a++) {
            const arr = arrays[a];
            const j = idx[a];
            if (j < arr.length && arr[j] < minVal) {
                minVal = arr[j];
                minArr = a;
            }
        }
        if (minArr < 0) {
            break;
        }
        if (merged.length === 0 || merged[merged.length - 1] !== minVal) {
            merged.push(minVal);
        }
        idx[minArr]++;
    }
    return merged;
}

function linearInterpYAtSorted(
    xs: number[],
    ys: (number | null)[],
    xq: number
): number | null {
    if (xs.length === 0) {
        return null;
    }
    if (xq < xs[0] || xq > xs[xs.length - 1]) {
        return null;
    }
    let lo = 0;
    let hi = xs.length - 1;
    if (xq === xs[lo]) {
        return ys[lo];
    }
    if (xq === xs[hi]) {
        return ys[hi];
    }
    while (hi - lo > 1) {
        const mid = (lo + hi) >>> 1;
        if (xs[mid] <= xq) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    const x0 = xs[lo];
    const x1 = xs[hi];
    const y0 = ys[lo];
    const y1 = ys[hi];
    if (y0 === null || y1 === null) {
        return null;
    }
    if (xq === x1) {
        return y1;
    }
    const t = (xq - x0) / (x1 - x0);
    return y0 + t * (y1 - y0);
}

function warnOverlayIndexLengthMismatch(overlayFiles: string[], lengths: number[]): void {
    console.warn(
        `[VSPlotter] Overlay row lengths differ across files (${overlayFiles.map((f, i) => `${path.basename(f)}:${lengths[i]}`).join(', ')}). ` +
            'Series were padded/truncated to the first file’s row count; Y values may not match their native X.'
    );
}

function warnOverlayIndexXDivergence(overlayFiles: string[], xColumn: string): void {
    console.warn(
        `[VSPlotter] Overlay X column "${xColumn}" differs across files at sampled rows; ` +
            `chart uses the first file’s X only (${overlayFiles.map(f => path.basename(f)).join(', ')}). ` +
            'Use overlay align mode **Interpolate** for numeric X, or row-synchronized CSVs.'
    );
}

/** One merged Y trace after multi-file align (file-major × Y-column order). */
export type OverlayMergedYSeries = {
    data: (number | null)[];
    label: string;
    yColumn: string;
};

function validateAndFixOverlayIndexLengths(
    mergedX: (number | null)[],
    mergedYSeries: OverlayMergedYSeries[],
    overlayFiles: string[]
): void {
    const target = mergedX.length;
    const lengths = [target, ...mergedYSeries.map(s => s.data.length)];
    const bad = lengths.some(l => l !== target);
    if (bad) {
        warnOverlayIndexLengthMismatch(overlayFiles, lengths);
        for (const s of mergedYSeries) {
            if (s.data.length === target) {
                continue;
            }
            if (s.data.length < target) {
                const pad = target - s.data.length;
                s.data = s.data.concat(new Array(pad).fill(null));
            } else {
                s.data = s.data.slice(0, target);
            }
        }
    }
}

function maybeWarnOverlayIndexXDivergence(
    allSeriesData: { name: string; x: (number | null)[]; y: Map<string, (number | null)[]> }[],
    xColumn: string,
    overlayFiles: string[]
): void {
    if (allSeriesData.length < 2) {
        return;
    }
    const base = allSeriesData[0].x;
    const n = base.length;
    if (n === 0) {
        return;
    }
    const sampleIdx = [0, Math.floor(n / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i);
    for (let f = 1; f < allSeriesData.length; f++) {
        const xo = allSeriesData[f].x;
        if (xo.length !== n) {
            continue;
        }
        for (const i of sampleIdx) {
            const a = base[i];
            const b = xo[i];
            if (plotCoordIsFiniteNumber(a) && plotCoordIsFiniteNumber(b) && a !== b) {
                warnOverlayIndexXDivergence(overlayFiles, xColumn);
                return;
            }
        }
    }
}

function buildOverlayIndexAligned(
    settings: PlotSettings,
    allSeriesData: { name: string; x: (number | null)[]; y: Map<string, (number | null)[]> }[],
    yColumns: string[],
    pfx: string,
    overlayFiles: string[]
): { plotData: uPlot.AlignedData; mergedYSeries: OverlayMergedYSeries[] } {
    const mergedX = allSeriesData[0].x;
    const mergedYSeries: OverlayMergedYSeries[] = [];

    for (const fileEntry of allSeriesData) {
        for (const yCol of yColumns) {
            const yData = fileEntry.y.get(yCol);
            if (yData) {
                const yDisp = plotComputedColumnDisplayLabel(yCol, pfx);
                const label =
                    allSeriesData.length > 1 ? `${fileEntry.name}: ${yDisp}` : yDisp;
                mergedYSeries.push({ data: [...yData], label, yColumn: yCol });
            }
        }
    }

    maybeWarnOverlayIndexXDivergence(allSeriesData, settings.x, overlayFiles);
    validateAndFixOverlayIndexLengths(mergedX, mergedYSeries, overlayFiles);

    let plotData: uPlot.AlignedData = [
        mergedX as number[],
        ...mergedYSeries.map(s => s.data as number[])
    ];
    plotData = trimLeadingRowWhenXAxisIsDelta(plotData, chartXUsesDeltaTrim(settings));
    for (let i = 0; i < mergedYSeries.length; i++) {
        mergedYSeries[i].data = plotData[i + 1] as (number | null)[];
    }
    return { plotData, mergedYSeries };
}

function buildOverlayInterpolatedAligned(
    allSeriesData: { name: string; x: (number | null)[]; y: Map<string, (number | null)[]> }[],
    yColumns: string[],
    pfx: string
): { plotData: uPlot.AlignedData; mergedYSeries: OverlayMergedYSeries[] } | null {
    const consolidated: { label: string; xs: number[]; ys: (number | null)[]; yColumn: string }[] =
        [];
    const xArraysForUnion: number[][] = [];

    for (const fileEntry of allSeriesData) {
        for (const yCol of yColumns) {
            const yRaw = fileEntry.y.get(yCol);
            if (!yRaw) {
                continue;
            }
            const { xs, ys } = consolidateOverlaySeriesPoints(fileEntry.x, yRaw);
            if (xs.length === 0) {
                continue;
            }
            const yDisp = plotComputedColumnDisplayLabel(yCol, pfx);
            const label = allSeriesData.length > 1 ? `${fileEntry.name}: ${yDisp}` : yDisp;
            consolidated.push({ label, xs, ys, yColumn: yCol });
            xArraysForUnion.push(xs);
        }
    }

    if (consolidated.length === 0) {
        return null;
    }

    const gridX = sortedUnionUniqueSortedArrays(xArraysForUnion);
    if (gridX.length === 0) {
        return null;
    }

    const mergedYSeries: OverlayMergedYSeries[] = consolidated.map(c => {
        const row: (number | null)[] = new Array(gridX.length);
        for (let i = 0; i < gridX.length; i++) {
            row[i] = linearInterpYAtSorted(c.xs, c.ys, gridX[i]);
        }
        return { data: row, label: c.label, yColumn: c.yColumn };
    });

    const plotData: uPlot.AlignedData = [gridX as number[], ...mergedYSeries.map(s => s.data as number[])];
    return { plotData, mergedYSeries };
}

/**
 * Column indices in {@link plotData} for one overlay subplot panel (`plotData[0]` is X).
 * Order: for each Y in `settings.y` that appears in `group`, every file’s trace for that Y (file-major in merged data).
 */
function overlayPanelPlotDataIndices(group: string[], settingsY: string[], mergedYSeries: OverlayMergedYSeries[]): number[] {
    const indices: number[] = [];
    const groupSet = new Set(group);
    for (const yCol of settingsY) {
        if (!groupSet.has(yCol)) {
            continue;
        }
        for (let k = 0; k < mergedYSeries.length; k++) {
            if (mergedYSeries[k].yColumn === yCol) {
                indices.push(k + 1);
            }
        }
    }
    return indices;
}

/**
 * Subplot panels for a multi-file overlay: each panel stacks traces by `subplotGroups` / one metric per panel when ungrouped.
 * Does not assume `plotData[i+1]` ↔ `settings.y[i]` (merged order is file × Y).
 */
export function generateOverlaySubplotConfigs(
    plotData: uPlot.AlignedData,
    settings: PlotSettings,
    baseOptions: uPlot.Options,
    mergedYSeries: OverlayMergedYSeries[]
): SubplotConfig[] {
    const userSettings = new UserSettings();
    const pfx = settings.plotComputedColumnPrefix;
    const xLabel =
        (baseOptions.series?.[0] as { label?: string } | undefined)?.label ||
                                    plotComputedColumnDisplayLabel(settings.x, pfx);

    const hasGroups = settings.subplotGroups && settings.subplotGroups.length > 0;
    const panelGroups: string[][] = hasGroups
        ? [...settings.subplotGroups!]
        : settings.y.map(y => [y]);

    if (hasGroups) {
        const grouped = new Set(panelGroups.flat());
        const ungrouped = settings.y.filter(col => !grouped.has(col));
        if (ungrouped.length > 0) {
            panelGroups.push(ungrouped);
        }
    }

    const subplotConfigs: SubplotConfig[] = [];
    let globalColorOffset = 0;

    panelGroups.forEach((group, groupIndex) => {
        const colIdx = overlayPanelPlotDataIndices(group, settings.y, mergedYSeries);
        if (colIdx.length === 0) {
            return;
        }
        const repY = group[0];
        const repIdx = settings.y.indexOf(repY);
        const axisColIdx = repIdx >= 0 ? repIdx : 0;

        const yAxisLabel = group
            .map(c => plotComputedColumnDisplayLabel(c, pfx))
            .join(', ');

        const defaultYAxis: uPlot.Axis = {
            label: yAxisLabel,
            stroke: '#fff',
            ticks: { stroke: '#fff', font: userSettings.tickFont } as any,
            grid: { stroke: userSettings.gridStroke },
            side: uPlot.Axis.Side.Left,
            scale: 'y'
        } as uPlot.Axis;
        const fullYAxis = fullChartAxisForYColumn(baseOptions, settings, axisColIdx, undefined);
        const mergedYAxis = mergeAxisOntoDefault(defaultYAxis, fullYAxis);
        // Parent opts.axes[1] is one combined Y ruler for the full chart; do not use it as this panel's label.
        mergedYAxis.label = yAxisLabel;
        mergedYAxis.scale = 'y';

        const panelData: uPlot.AlignedData = [plotData[0], ...colIdx.map(ci => plotData[ci])];

        const panelSeries: uPlot.Series[] = [
            baseOptions.series?.[0] ? ({ ...baseOptions.series[0] } as uPlot.Series) : { label: xLabel }
        ];
        for (let j = 0; j < colIdx.length; j++) {
            const meta = mergedYSeries[colIdx[j] - 1];
            const g = (globalColorOffset + j) % userSettings.seriesColors.length;
            panelSeries.push({
                label: meta.label,
                stroke: userSettings.seriesColors[g][0],
                fill: userSettings.seriesColors[g][1],
                width: userSettings.seriesWidth,
                scale: 'y'
            });
        }
        globalColorOffset += colIdx.length;

        const baseSubScales: ScalesConfig = {
            x: (baseOptions.scales?.x || { time: false }) as uPlot.Scale,
            y: {} as uPlot.Scale
        };
        const subOpts: uPlot.Options = {
            ...baseOptions,
            id: `subplot-${groupIndex}`,
            title: undefined,
            scales: mergeScalesWithDefaults(
                baseSubScales,
                scalesSubset(settings.opts?.scales as ScalesConfig | undefined, ['x', 'y'])
            ) as uPlot.Options['scales'],
            axes: [
                baseOptions.axes?.[0] || {
                    label: xLabel,
                    stroke: '#fff',
                    ticks: { stroke: '#fff' },
                    side: uPlot.Axis.Side.Bottom
                },
                mergedYAxis
            ],
            series: panelSeries
        };

        subplotConfigs.push({
            data: panelData,
            opts: subOpts,
            yAxisName: group.join(', '),
            yColumns: [...group]
        });
    });

    return subplotConfigs;
}

/**
 * Builds merged {@link PlotInfo} for a multi-file overlay from saved {@link PlotSettings} (with `overlayFiles`).
 * Does not register the plot in the tree or auto-config.
 */
export async function createOverlayPlotInfo(
    settings: PlotSettings,
    parseOptions?: ParseOptions | ((filePath: string) => ParseOptions | undefined),
    /** Optional pre-parsed tables keyed by absolute/normalized path (dashboard host cache). */
    preloaded?: ReadonlyMap<string, PlotFileData>
): Promise<PlotInfo> {
    if (!PlotSettings.isOverlay(settings) || !settings.overlayFiles) {
        throw new Error('createOverlayPlotInfo requires PlotSettings with overlayFiles (length >= 2)');
    }
    const userSettings = new UserSettings();
    const overlayFiles = settings.overlayFiles;
    const xColumn = settings.x;
    const yColumns = settings.y;
    const pfx = settings.plotComputedColumnPrefix;
    const displayNames = disambiguateFilePaths(overlayFiles);
    const allSeriesData: { name: string; x: (number | null)[]; y: Map<string, (number | null)[]> }[] = [];
    let rangeSourceFile: PlotFileData | undefined;
    let rangeSourceEnum: EnumeratedData | undefined;

    for (let fileIdx = 0; fileIdx < overlayFiles.length; fileIdx++) {
        const filePath = overlayFiles[fileIdx];
        const resolvedKey = path.normalize(path.resolve(filePath));
        const perFileOpts =
            typeof parseOptions === 'function' ? parseOptions(filePath) : parseOptions;
        const fileData =
            preloaded?.get(resolvedKey) ??
            preloaded?.get(filePath) ??
            (await parseFile(filePath, { ...perFileOpts, storeColumnar: perFileOpts?.storeColumnar !== false }));
        const basename = displayNames[fileIdx];
        const perFileSettings = new PlotSettings(
            xColumn,
            yColumns,
            undefined,
            undefined,
            undefined,
            undefined,
            settings.plotComputedColumns,
            settings.plotComputedColumnPrefix,
            undefined,
            false,
            settings.xColumnType,
            settings.datetimeFormat,
            settings.datetimeTimezone,
            settings.enumMap
        );
        const enumData = processFileData(
            fileData,
            perFileSettings,
            userSettings.enumerateStrings,
            userSettings.datetimeColumnsEnabled
        );
        evaluateAndMergePlotComputedColumns(enumData, fileData, perFileSettings);
        applyPlotEnumMapToEnumeratedData(enumData, fileData, perFileSettings);
        const xData = (enumData.data[xColumn] ?? []) as (number | null)[];
        const yMap = new Map<string, (number | null)[]>();
        for (let yi = 0; yi < yColumns.length; yi++) {
            const yCol = yColumns[yi];
            yMap.set(yCol, (enumData.data[yCol] ?? []) as (number | null)[]);
        }
        allSeriesData.push({ name: basename, x: xData, y: yMap });
        if (fileIdx === 0) {
            rangeSourceFile = fileData;
            rangeSourceEnum = enumData;
        }
    }

    let xIsDatetime = false;
    if (xColumn !== ROW_NUM_NAME && allSeriesData.length > 0) {
        const probeX = allSeriesData[0].x;
        xIsDatetime =
            resolveXColumnMode(settings, userSettings.datetimeColumnsEnabled, probeX) === 'datetime';
    }

    const alignMode = resolveOverlayAlignMode(settings, userSettings.defaultOverlayAlignMode);
    let plotData: uPlot.AlignedData;
    let mergedYSeries: OverlayMergedYSeries[];

    if (alignMode === OVERLAY_ALIGN_INTERPOLATE) {
        const interp = buildOverlayInterpolatedAligned(allSeriesData, yColumns, pfx);
        if (interp) {
            plotData = interp.plotData;
            mergedYSeries = interp.mergedYSeries;
        } else {
            void vscode.window.showWarningMessage(
                'VSPlotter: Overlay could not use numeric X interpolation (no finite X/Y pairs). Falling back to row-index alignment.'
            );
            const idx = buildOverlayIndexAligned(settings, allSeriesData, yColumns, pfx, overlayFiles);
            plotData = idx.plotData;
            mergedYSeries = idx.mergedYSeries;
        }
    } else {
        const idx = buildOverlayIndexAligned(settings, allSeriesData, yColumns, pfx, overlayFiles);
        plotData = idx.plotData;
        mergedYSeries = idx.mergedYSeries;
    }

    if (xIsDatetime) {
        plotData = sortAlignedDataByX(plotData);
    }

    validateData(overlayFiles[0] ?? 'overlay', plotData);

    const series: uPlot.Series[] = [{ label: plotComputedColumnDisplayLabel(xColumn, pfx) }];
    mergedYSeries.forEach((s, index) => {
        const colorIndex = index % userSettings.seriesColors.length;
        series.push({
            label: s.label,
            stroke: userSettings.seriesColors[colorIndex][0],
            fill: userSettings.seriesColors[colorIndex][1],
            width: userSettings.seriesWidth,
            scale: 'y'
        });
    });

    const width = settings.opts?.width ?? userSettings.plotWidth;
    const height = settings.opts?.height ?? userSettings.plotHeight;
    const plotTitle = settings.opts?.title ?? overlayAutoTitle(xColumn, yColumns, pfx);

    const baseAxes: uPlot.Axis[] = [
        { label: plotComputedColumnDisplayLabel(xColumn, pfx), stroke: '#fff', ticks: { stroke: '#fff' }, side: 2 },
        {
            label: yColumns.map(c => plotComputedColumnDisplayLabel(c, pfx)).join(', '),
            stroke: '#fff',
            ticks: { stroke: '#fff', font: userSettings.tickFont } as any,
            grid: { stroke: userSettings.gridStroke },
            side: 3
        }
    ] as uPlot.Axis[];

    const userXTime = settings.opts?.scales?.x?.time;
    const xTimeScale = userXTime === true || (xIsDatetime && userXTime !== false);

    const baseScales: ScalesConfig = {
        x: { time: xTimeScale },
        y: { auto: true } as uPlot.Scale
    };
    const opts: uPlot.Options = {
        id: 'chart',
        width: width as number,
        height: height as number,
        scales: mergeScalesWithDefaults(baseScales, settings.opts?.scales as ScalesConfig | undefined),
        series: series,
        axes: mergeAxesWithDefaults(baseAxes, settings.opts?.axes),
        legend: { show: true },
        title: plotTitle
    };

    const subplotLayout =
        settings.subplots !== undefined ? settings.subplots : userSettings.openInSubPlots;
    const subplotConfigs =
        subplotLayout !== 'none' && settings.y.length > 1
            ? generateOverlaySubplotConfigs(plotData, settings, opts, mergedYSeries)
            : undefined;

    const resultSettings = new PlotSettings(
        xColumn,
        yColumns,
        { ...opts, title: plotTitle } as uPlot.Options,
        settings.subplots,
        settings.subplotGroups,
        overlayFiles,
        settings.plotComputedColumns,
        settings.plotComputedColumnPrefix,
        settings.overlayAlignMode,
        false,
        settings.xColumnType,
        settings.datetimeFormat,
        settings.datetimeTimezone,
        settings.enumMap,
        settings.decor
    );

    const firstFile = allSeriesData[0];
    const decorSeries: { name: string; values: (number | null)[] }[] = [
        { name: xColumn, values: firstFile?.x ?? [] }
    ];
    for (const yCol of yColumns) {
        decorSeries.push({ name: yCol, values: firstFile?.y.get(yCol) ?? [] });
    }
    let decor = computePlotDecor(settings.decor, decorSeries, firstFile?.x ?? [], {
        isOverlay: true,
        xName: xColumn
    });
    const rangeWarnings = rangeSourceFile && rangeSourceEnum
        ? applyHomeScaleRanges(
            [opts, ...(subplotConfigs || []).map(sp => sp.opts)],
            xColumn,
            rangeSourceFile,
            rangeSourceEnum
        )
        : [];
    decor = mergeRangeWarnings(decor, rangeWarnings);

    return {
        data: plotData,
        opts,
        settings: resultSettings,
        filenames: [...overlayFiles],
        rowCount: plotData[0]?.length ?? 0,
        subplots: subplotConfigs,
        subplotLayout: subplotConfigs && subplotLayout !== 'none' ? subplotLayout : undefined,
        xIsDatetime: xIsDatetime || undefined,
        datetimeTimezone: xIsDatetime ? settings.datetimeTimezone : undefined,
        decor,
        rangeWarnings: rangeWarnings.length ? rangeWarnings : undefined
    };
}

/**
 * Creates a PlotInfo object based on the provided filename and settings.
 * 
 * @param filename - The path to the file to be plotted.
 * @param settings - The plot settings, including x-axis, y-axes, and optional plot options.
 * @param generateEnumLabels - Flag to control whether enum labels are generated for non-numeric data. Default is true.
 * @returns A Promise that resolves to a PlotInfo object, containing the processed plot data and options.
 * 
 * @throws Will throw an error if the file cannot be read or parsed.
 * 
 * @example
 * const plotInfo = await createPlotInfo('data.csv', {
 *   x: 'Time',
 *   y: ['Temperature', 'Pressure']
 * });
 */
export async function createPlotInfo(
    filename: string, 
    settings: PlotSettings, 
    generateEnumLabels: boolean = true,
    existingData?: PlotFileData,
    parseOptions?: ParseOptions,
    /** When true, skip {@link plotTreeDataProvider.addItem} (e.g. in-place webview refresh after save). */
    skipTreeAdd?: boolean
): Promise<PlotInfo> {
    if (PlotSettings.isOverlay(settings) || PlotSettings.isOverlayTemplate(settings)) {
        throw new Error(
            'createPlotInfo does not support overlay PlotSettings; use createOverlayPlotInfo (or pick files for an overlay template)'
        );
    }
    const csvHeadersProbe =
        existingData?.headers ??
        (path.extname(filename).toLowerCase() === '.json'
            ? (await parseJSON(filename)).headers
            : await parseCSVHeadersOnly(filename));
    const physicalColumns = collectPhysicalCsvColumnKeysForPlot(settings, csvHeadersProbe).filter(
        c => c !== ROW_NUM_NAME
    );

    // Parse file with optimizations: only needed columns, convert numbers during parse.
    // storeColumnar skips RowItems[] (the 3–4× host-memory amplification) on the plot path.
    const fileData: PlotFileData = existingData ? existingData : await parseFile(filename, {
        ...parseOptions,
        convertNumericColumns: true,  // Enable conversion during parsing
        columnsToInclude: physicalColumns,
        storeColumnar: existingData ? undefined : (parseOptions?.storeColumnar !== false)
    });

    const userSettings = new UserSettings();
    let xIsDatetime = false;
    if (settings.x !== ROW_NUM_NAME) {
        const xValues = plotFileColumn(fileData, settings.x);
        xIsDatetime =
            resolveXColumnMode(settings, userSettings.datetimeColumnsEnabled, xValues) === 'datetime';
    }

    const enumData: EnumeratedData = processFileData(
        fileData,
        settings,
        generateEnumLabels,
        userSettings.datetimeColumnsEnabled
    );
    hydrateGridDerivedColumnsIfMissing(enumData, fileData, settings);
    evaluateAndMergePlotComputedColumns(enumData, fileData, settings);
    applyPlotEnumMapToEnumeratedData(enumData, fileData, settings);

    const plotKeys = [settings.x, ...settings.y];
    const autoEnumLabels: EnumMap = Object.fromEntries(
        Object.entries(enumData.labels).filter(([key]) => plotKeys.includes(key)));

    const seriesByColumn = (col: string): Array<number | null | undefined> =>
        (enumData.data[col] ?? []) as Array<number | null | undefined>;
    const merged = mergeEnumAxisConfigsWithPlotEnumMap(settings, autoEnumLabels, seriesByColumn);
    const enumLabelsOrUndefined =
        Object.keys(merged.enumLabels).length > 0 ? merged.enumLabels : undefined;
    const enumAxisConfigs = merged.enumAxisConfigs;

    // Generate plot options with enum information
    const options: uPlot.Options = toPlotOptions(settings, enumLabelsOrUndefined, { xIsDatetime });
    applyEnumAxisConfigRangesToScales(options, enumAxisConfigs, settings.x);

    const xArr = (enumData.data[settings.x] ?? []) as PlotSeries;
    let plotData: uPlot.AlignedData = [
        xArr as number[],
        ...settings.y.map(col => (enumData.data[col] ?? []) as number[])
    ];
    plotData = trimLeadingRowWhenXAxisIsDelta(plotData, chartXUsesDeltaTrim(settings));
    if (xIsDatetime) {
        plotData = sortAlignedDataByX(plotData);
    }

    // Generate subplot configurations if enabled
    // Check settings.subplots first, then fall back to userSettings.openInSubPlots
    const subplotLayout = settings.subplots !== undefined 
        ? settings.subplots 
        : userSettings.openInSubPlots;
    const subplotConfigs = (subplotLayout !== 'none' && settings.y.length > 1)
        ? generateSubplotConfigs(plotData, settings, options, enumLabelsOrUndefined, enumAxisConfigs)
        : undefined;

    if (!subplotConfigs || subplotConfigs.length === 0) {
        sanitizeCombinedSingleChartScalesAndSeries(options, settings, enumLabelsOrUndefined);
    }

    const plotInfo: PlotInfo = { 
        data: plotData,
        opts: options,
        settings: settings,
        enumLabels: enumLabelsOrUndefined,
        filenames: [filename],
        rowCount: plotData[0]?.length || 0,
        enumAxisConfigs: enumAxisConfigs.length > 0 ? enumAxisConfigs : undefined,
        subplots: subplotConfigs,
        subplotLayout: subplotLayout !== 'none' ? subplotLayout : undefined,
        xIsDatetime: xIsDatetime || undefined,
        datetimeTimezone: xIsDatetime ? settings.datetimeTimezone : undefined
    };

    const xValues = (plotData[0] ?? []) as (number | null)[];
    const decorSeries: { name: string; values: (number | null)[] }[] = [
        { name: settings.x, values: xValues }
    ];
    for (let i = 0; i < settings.y.length; i++) {
        decorSeries.push({
            name: settings.y[i],
            values: (plotData[i + 1] ?? []) as (number | null)[]
        });
    }
    plotInfo.decor = computePlotDecor(settings.decor, decorSeries, xValues, {
        xName: settings.x,
        enumLabels: enumLabelsOrUndefined
    });
    const rangeWarnings = applyHomeScaleRanges(
        [options, ...(subplotConfigs || []).map(sp => sp.opts)],
        settings.x,
        fileData,
        enumData
    );
    plotInfo.decor = mergeRangeWarnings(plotInfo.decor, rangeWarnings);
    if (rangeWarnings.length) {
        plotInfo.rangeWarnings = rangeWarnings;
    }

    if (!skipTreeAdd) {
        plotTreeDataProvider.addItem(filename, settings);
    }

    // Log an error if the data is invalid, but still return the info structure
    validateData(filename, plotData);

    return plotInfo;
}

/**
 * Validates the structure and content of the plot data.
 * 
 * This function checks if the provided data is a non-empty array and ensures that
 * the first element contains an array of X values. It also verifies that the X values
 * are not null and that each Y series has the same length as the X values.
 * 
 * @param filename - The name of the file from which the data was read, used for logging purposes.
 * @param data - The plot data to validate, expected to be in uPlot.AlignedData format.
 * 
 * @returns true if the data is valid; false otherwise.
 */
export function validateData(filename : string, data : any) {
    if (!Array.isArray(data) || data.length === 0) {
        console.error(`Invalid plot data in ${filename}: Data must be a non-empty array.`);
        return false;
    }
  
    const xValues = data[0];
    if (!Array.isArray(xValues)) {
        console.error(`Invalid plot data in ${filename}: First element of data must be an array of X values.`);
        return false;
    }

    for (let xi = 0; xi < xValues.length; xi++) {
        if (xValues[xi] === null || xValues[xi] === undefined) {
            console.error(`Invalid plot data in ${filename}: X values must not be null or undefined (uPlot requires numeric X)`);
            return false;
        }
    }
  
    for (let i = 1; i < data.length; i++) {
      if (!Array.isArray(data[i])) {
          console.error(`Invalid plot data in ${filename}: Y series ${i} is not an array.`);
          return false;
      }
      if (data[i].length !== xValues.length) {
          console.error(`Invalid plot data in ${filename}: Y series ${i} length (${data[i].length}) does not match X length (${xValues.length}).`);
          return false;
      }
    }

    return true;
}

/**
 * Creates a custom PlotInfo object based on user input for x and y columns using VS Code QuickPick.
 * 
 * This function prompts the user to select the x-axis column and one or more y-axis columns
 * from the available columns in the file using VS Code's QuickPick interface.
 * 
 * @param filename - The path to the file to be plotted.
 * @param generateEnumLabels - Flag to control whether enum labels are generated for non-numeric data. Default is true.
 * @param vscode - Global VSCode import, optional parameter for unit test support
 * @returns A Promise that resolves to a PlotInfo object, containing the processed plot data and options based on user input.
 * 
 * @throws Will throw an error if the file cannot be read or parsed, or if it contains fewer than two columns.
 * 
 * @example
 * const plotInfo = await createCustomPlot('data.csv');
 */
export async function createCustomPlot(
    filename: string,
    generateEnumLabels: boolean = true,
    vscode: any = require('vscode'),
    existingData?: PlotFileData,
    parseOptions?: ParseOptions
): Promise<PlotInfo> {
    let fileData: PlotFileData;
    let backgroundParsePromise: Promise<PlotFileData> | undefined;

    if (existingData) {
        // Use existing data if provided
        fileData = existingData;
    } else {
        // Parse headers first to show column selection immediately
        const headers = await parseCSVHeadersOnly(filename);
        fileData = { headers, rowData: [] };
        
        // Start parsing the rest of the file in the background
        backgroundParsePromise = parseFile(filename, { ...parseOptions, storeColumnar: true });
    }

    const columns = fileData.headers;
    
    if (columns.length < 2) {
        throw new Error("File must have at least two columns");
    }

    // Select x-axis column
    const xColumn = await vscode.window.showQuickPick(columns, {
        placeHolder: 'Select the column for the x-axis'
    });

    if (!xColumn) {
        throw new Error("X-axis column must be selected.");
    }

    // Select y-axis columns
    const yColumns = await vscode.window.showQuickPick(columns, {
        placeHolder: 'Select columns for the y-axis',
        canPickMany: true
    });

    if (!yColumns || yColumns.length === 0) {
        throw new Error("At least one y-axis column must be selected.");
    } 

    // Wait for background parsing to complete if it was started
    if (backgroundParsePromise) {
        fileData = await backgroundParsePromise;
    }

    const settings: PlotSettings = new PlotSettings(xColumn, yColumns);

    return createPlotInfo(filename, settings, generateEnumLabels, fileData, parseOptions);
}

/**
 * Gets all filenames from the workspace matching supported file types
 *
 * @param vscode - Global VSCode import, optional parameter for unit test support
 *
 * @returns A Promise that resolves to an array of unique filenames
 */
export async function getWorkspaceFilenames(vscode: any = require('vscode')): Promise<string[]> {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders) {
        return [];
    }

    const fileExtensions = getEffectiveFileExtensions();
    const globPattern = `**/*{${fileExtensions.join(',')}}`;
    const files = await vscode.workspace.findFiles(globPattern);
    const registry = getFormatRegistry();
    return files
        .map((file: vscode.Uri) => file.fsPath)
        .filter((p: string) => !registry?.isRecordedOutput(p));
}

/**
 * Shows a quick pick with all unique files from the workspace
 *
 * @param vscode - Global VSCode import, optional parameter for unit test support
 * 
 * @returns A Promise that resolves to the selected file path or undefined if no selection was made
 */
export async function showFileQuickPick(vscode: any = require('vscode')): Promise<vscode.Uri | undefined> {
    const filenames = await getWorkspaceFilenames(vscode);
    
    if (filenames.length === 0) {
        vscode.window.showWarningMessage('No files have been loaded.');
        return undefined;
    }

    const fileItems = filenames.map(filename => ({
        label: path.basename(filename),
        description: filename,
    }));

    const selectedItem = await vscode.window.showQuickPick(fileItems, {
        placeHolder: 'Select a file',
        matchOnDescription: true
    });

    return selectedItem ? vscode.Uri.file(selectedItem.description) : undefined;
}

/**
 * Gets the URI of the currently active file in VS Code.
 * 
 * This function checks if there's an active text editor and verifies if the file
 * is supported.
 * 
 * @param vscode - Global VSCode import, optional parameter for unit test support
 * 
 * @returns a vscode.Uri of the active CSV file if successful, or undefined if no suitable file is open.
 * 
 * @example
 * const activeFileUri = getActiveFile();
 * if (activeFileUri) {
 *   // Use activeFileUri to process the CSV file
 * }
 */
export function getActiveFile(vscode: any = require('vscode')): vscode.Uri | undefined {
    const fileExtensions = getEffectiveFileExtensions();
    const activeEditor = vscode.window.activeTextEditor;
    if (!activeEditor) {
        vscode.window.showInformationMessage(`No active file. Please open a supported file (${fileExtensions.join(', ')})`);
        return undefined;
    }

    const fileUri = activeEditor.document.uri;
    const fileExtension = path.extname(fileUri.fsPath).toLowerCase();

    if (!fileExtensions.includes(fileExtension)) {
        vscode.window.showErrorMessage(`The active file is not supported. Please open one of the following file types: ${fileExtensions.join(', ')}`);
        return undefined;
    }

    return fileUri;
}

/**
 * Creates multiple PlotInfo objects for all saved plots of a given file.
 * The file is parsed once and the data is reused for all plot settings.
 * 
 * @param filename - The path to the file to be plotted
 * @param generateEnumLabels - Flag to control whether enum labels are generated for non-numeric data. Default is true.
 * @param vscode - Global VSCode import, optional parameter for unit test support
 * @returns A Promise that resolves to an array of PlotInfo objects for all saved plots of the file
 * 
 * @throws Will throw an error if the file cannot be read or parsed, or if no saved plots exist for the file.
 * 
 * @example
 * const plotInfos = await createAllSavedPlotsForFile('data.csv');
 * // Creates multiple plots using the same parsed file data
 */
export async function createAllSavedPlotsForFile(
    filename: string,
    generateEnumLabels: boolean = true,
    vscode: any = require('vscode')
): Promise<PlotInfo[]> {
    // Get all saved plots for this file
    const savedPlots = plotTreeDataProvider.savedPlotsRoot.getSavedPlotsForFile(filename);
    
    if (savedPlots.length === 0) {
        throw new Error(`No saved plots found for file: ${path.basename(filename)}`);
    }

    // Parse the file once
    const fileData: PlotFileData = await parseFile(filename, {
        storeColumnar: true,
        onProgress: (progress: ParseProgress) => {
            vscode.window.setStatusBarMessage(
                `Parsing ${path.basename(filename)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                1000
            );
        }
    });

    // Create PlotInfo objects for each saved plot using the same parsed data
    const plotInfos: PlotInfo[] = [];
    
    for (const plotItem of savedPlots) {
        if (plotItem.settings && 'x' in plotItem.settings && 'y' in plotItem.settings) {
            // This is a PlotSettings
            const plotSettings = plotItem.settings as PlotSettings;
            try {
                const plotInfo = await createPlotInfo(
                    filename, 
                    plotSettings, 
                    generateEnumLabels, 
                    fileData // Reuse the parsed data
                );
                plotInfos.push(plotInfo);
            } catch (error) {
                console.warn(`Failed to create plot for settings ${plotSettings.title}: ${error}`);
                // Continue with other plots even if one fails
            }
        }
    }

    if (plotInfos.length === 0) {
        throw new Error(`Failed to create any plots for file: ${path.basename(filename)}`);
    }

    return plotInfos;
}

export {
    analyzePlotComputedExprForBridge,
    buildDependsOnFromExpr,
    compileGridValueGetterExpr,
    compilePlotComputedExpr,
    extractPlotComputedExprReferences
} from './plotComputedExpr';