import * as vscode from 'vscode';
import * as path from 'path';
import { PlotSettings, PlotInfo, GridInfo, createPlotInfo, createCustomPlot, createOverlayPlotInfo,
         PlotTreeItem, plotTreeDataProvider, showFileQuickPick,
         collapsePlotsTreeOnRefresh,
         collapsePlotsTreeView,
         PlotFileData, UserSettings, parseFile, parseCSVHeadersOnly, ParseProgress,
         AutoPlotConfig, createAllSavedPlotsForFile, getWorkspaceFilenames, SubplotLayout, SubplotLayoutChoice, GridSettings,
         detectDelimiter, computeColumnStatistics, buildGridStatisticsPresentation,
         getActiveFile, realignPlotSettingsAfterColumnChange, writePlotSettingsDraft, overlayAutoTitle,
         collectRawColumnKeysForPlot, collectPhysicalCsvColumnKeysForPlot, ROW_NUM_NAME, PLOT_COMPUTED_ID_PREFIX,
         resolvePlotComputedColumnPrefix,
         analyzePlotComputedExprForBridge,
         OVERLAY_ALIGN_INDEX, OVERLAY_ALIGN_INTERPOLATE, resolveOverlayAlignMode,
         plotSettingsSupportSubplotLayout, plotSettingsWithSubplotLayout, SUBPLOT_LAYOUT_QUICK_PICK_OPTIONS,
         subplotLayoutQuickPickItems,
         isValidPlotEnumMap,
         applyColumnTypesToPlotFileData,
         plotFileRowCount,
         plotFileColumn,
         VS_OVERLAYS_CONFIG_KEY,
         VS_FORMATS_CONFIG_KEY,
         getFormatRegistry,
         setFormatConversionHost,
         cleanConvertedOutputs,
         updateSupportedExtensionsContext,
         getEffectiveFileExtensions,
         syncFormatRegistry,
         setPlotsTreeView,
         folderFilterFromOpenDashboardArg,
         type OverlayAlignMode,
         type PlotComputedColumnDef,
         type PlotDecorConfig,
         type PlotEnumMap,
         type XColumnType,
         type DatetimeTimezone } from './vsplotter';
import { rewriteWebviewMediaRelativeUrls } from './webviewHtml';
import {
    type FormatConversionHost,
    type FormatHandler,
    type ConversionSidecarRecord,
    type FormatProgressReporter,
    buildListArgs,
    listParamOptions,
    isJsFormatHandler,
} from './formats';
import { OpenPanelRegistry, type ChartPanelState, type RegisteredChart, type RegisteredGrid, type RegisteredDashboard, type LazyGridState, normalizePanelFilePath } from './panelRegistry';
import { LiveRefreshService } from './liveRefresh';
import {
    DASHBOARD_OVERSIZE_LAST_CHOICE_KEY,
    decideGridLoadMode,
    extractLazyPlotFileData,
    fileSizeMb,
    gridPlotNeedsHostExtract,
    lazyGridShellData,
    openLazyIndex,
    parseDashboardOversizeChoice,
    promptClientSideRefuse,
    prepareDashboardGridWireData,
    promptDashboardFullEvalGate,
    resolveIndexableCsvPath,
    serveLazyGridRows,
    streamLazyGridCsv,
    truncateToPreview,
    type DashboardOversizeChoice,
    type DashboardOversizeOpen,
    type LazyPlotView
} from './lazyGridHost';
import { isCsvLikePath, readCsvRowBlock, type CsvRowIndex } from './csvRowIndex';
import { dashboardDefIsLazySafe, planStreamableExpr, type StreamableExprPlan } from './lazyDashExpr';
import {
    checkTargetFiles,
    collectPrecomputableChecks,
    lazyCheckKey,
    planDashboardCheck,
    type CheckLike,
    type CheckPlan,
    type LazyCheckResult
} from './lazyDashChecks';
import { scanIndexAsync, SCAN_BLOCK_ROWS } from './csvScan';
import {
    decidePlotLoadMode,
    lazyIndexIsStale,
    lazyPlotWorthIndexing,
    openCsvIndex,
    planLazyPlot,
    plotInfoFromEnvelope,
    readPlotWindowAsync,
    readPreviewPlotFileData,
    rowRangeForXWindow,
    streamPlotEnvelopeAsync,
    windowRowRange,
    writePlotWindowCsv,
    type PlotColumns,
    type StreamPlotEnvelope
} from './lazyPlotHost';
import type { LazyPlotState } from './panelRegistry';
import {
    type DashboardDef,
    type PlotWidget,
    type GridWidget,
    type BundledTemplateCatalogEntry,
    VS_DASHBOARDS_CONFIG_KEY,
    VS_TEMPLATES_CONFIG_KEY,
    parseDashboards,
    parseEmbeddedDashboardManifest,
    isExportedDashboardHtml,
    tryParseLiveDashboardFromExport,
    assembleInteractiveExportHtml,
    formatExportByteSize,
    INTERACTIVE_EXPORT_SIZE_THRESHOLD_BYTES,
    DASHBOARD_PRINT_CSS_FILENAME,
    sanitizeHtmlForUntrusted,
    isPathUnderRoot,
    findDashboardDefsForHtmlPath,
    mergeDashboardDef,
    substituteExtensionPaths,
    prepareManifestForWorkspace,
    buildAdHocDashboardDef,
    slugifyTemplateName,
    normalizeDashboardHtmlPath,
    uniqueDashboardName,
    dashboardDefToConfigValue,
    duplicateDashboardDef,
    resolveBaselineFile,
    paramDefaults,
    resolveDashboardAssetPath,
    dashboardAssetSearchRoots,
    extractAndResolveHtmlIncludes,
    buildShowSampleDashboardPicks,
    createDashboardParseProgressReporter,
    shouldUseDashboardParseProgress,
    listDashboardExplorerMatches,
    shouldShowDashboardInFileExplorer,
    evalLimitGate,
    evalTimingGate,
    evalWhenGate,
    interpolateParamsInLimit,
    resolveMatchedSource,
    type WindowMeasureSpec,
} from './dashboard';
import { setExpressionTrustGate } from './exprTrust';
import {
    DashboardParseCache,
    AsyncPool,
    clonePlotFileData,
} from './dashboardParseCache';
import { buildDashboardColumnPlan } from './dashboardParseColumns';
import {
    applyLayoutDraftToConfig,
    buildGenericDashboardDef,
    dashboardConfigEntryJson,
    dashboardDefForSaveAs,
    dashboardEditorFlags,
    dashboardEntryUnchanged,
    genericDashboardPickLabel,
    layoutSaveBlockedReason,
    markSampleJsonDashboardEphemeral,
    pruneHostFilledLayoutFields,
    shouldSaveLayoutAs,
    workspaceHasDashboardEntry,
    inferColumnKinds,
    insertDashboardConfigEntry,
    layoutDraftFromMessage,
    type GenericDashboardKind
} from './dashboardEditor';
import {
    collectOpenSavedPlotPicks,
    gridSettingsFromPlain,
    plotSettingsWithTitle,
    upsertWorkspaceAutoPlotEntry,
    type OpenSavedPlotPick,
    type TreeSavedEntry
} from './workspacePersist';
import { plotFileDataToCliPayload } from './cli/cliTables';
import { isStringCapError } from './cli/serialize';
import {
    applyPlotPointBudget,
    parseDecimationMode,
    sliceAlignedByX,
    alignedSliceRange,
    decimatePlotData,
    rangeCoversAlignedX,
    projectDecorBands,
    sliceDecorBands,
    type DecimationMode
} from './plotDecimate';
import {
    assembleChartCsvFromPlotInfo,
    formatDatetimeIso,
    csvChunks,
    serializeAssembledChartCsv,
    CSV_COPY_CONFIRM_ROWS,
    CSV_COPY_MAX_ROWS
} from './csvChartExport';
import {
    buildDashExprCtx,
    capEvalExprResult,
    evalDashExpr,
    plotFileDataToExprTable
} from './cli/evalDashExpr';
import * as fs from 'fs';
import uPlot from '../media/lib/uPlot';

/**
 * Sample chart uses non-empty `opts` for styling and legend/cursor demo data.
 * Layout: vertical subplots with groups — Sin+Cos in one panel, **EnumTest** (string column) in another
 * so subgroup layout and enum tick labels are demonstrated. Axes/scales are left to `toPlotOptions`.
 */
const SAMPLE_CHART_UOPTS = {
    title: 'Sample Plot',
    width: 1000,
    height: 500,
    series: [
        { label: 'X' },
        { label: 'Sin(x)', stroke: '#0e639c', fill: 'rgba(14,99,156,0.12)', width: 2, show: true },
        { label: 'Cos(x)', stroke: '#c5860a', width: 2, show: true },
        { label: 'EnumTest', stroke: '#6a9955', width: 2, show: true }
    ],
    legend: { show: true, live: true },
    cursor: { show: true, lock: false }
} as uPlot.Options;

/** Light demo: in-spec sin corridor, Cos mean, Sin=Cos verticals, EnumTest FAIL band. */
const SAMPLE_CHART_DECOR: PlotDecorConfig = {
    limits: { column: 'Sin(x)', min: -1.15, max: 1.15, label: 'sin spec' },
    referenceLines: { column: 'Cos(x)', stat: 'mean', label: 'μ Cos' },
    annotations:
        'crossings(col("Sin(x)").map((s, i) => s - col("Cos(x)")[i]), 0)' +
        '.concat(withColor(regions(col("EnumTest"), v => v === "FAIL"), "rgba(241,76,76,0.28)")' +
        '.map(e => Object.assign(e, { series: "EnumTest" })))'
};

const LIVE_REFRESH_SAMPLE_NAME = 'Live Refresh Dashboard';
const LIVE_REFRESH_SAMPLE_FILE = 'vsplotter-live-refresh-demo.csv';

/** Metadata for the chart webview plot-settings editor (column headers, identity for save). */
export type ChartEditorMeta = {
    previousSettingsJson: string;
    filename: string;
    headerFile: string;
    isOverlay: boolean;
    /** When `'grid'`, Settings uses live grid columns/extraction; chart-side computed columns are hidden. */
    dataSource?: 'file' | 'grid';
};

const GRID_RPC_TIMEOUT_MS = 15000;
let nextGridRpcRequestId = 1;
const gridRpcPending = new Map<
    number,
    {
        resolve: (v: unknown) => void;
        reject: (e: Error) => void;
        timeout: ReturnType<typeof setTimeout>;
    }
>();

/** Returns true if `message` was a grid RPC result and consumed. */
function completeGridRpcRequest(message: {
    command?: string;
    requestId?: number;
    error?: string;
    [key: string]: unknown;
}): boolean {
    if (
        message.command !== 'vsplotterGridChartContextResult' &&
        message.command !== 'vsplotterGridExtractPlotDataResult'
    ) {
        return false;
    }
    const id = message.requestId;
    if (typeof id !== 'number') {
        return true;
    }
    const pending = gridRpcPending.get(id);
    if (!pending) {
        return true;
    }
    clearTimeout(pending.timeout);
    gridRpcPending.delete(id);
    if (message.error) {
        pending.reject(new Error(String(message.error)));
    } else {
        pending.resolve(message);
    }
    return true;
}

function postGridRpc(
    gridPanel: vscode.WebviewPanel,
    command: string,
    payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
        const requestId = nextGridRpcRequestId++;
        const timeout = setTimeout(() => {
            if (gridRpcPending.has(requestId)) {
                gridRpcPending.delete(requestId);
                reject(new Error('Grid request timed out'));
            }
        }, GRID_RPC_TIMEOUT_MS);
        gridRpcPending.set(requestId, {
            resolve: v => resolve(v as Record<string, unknown>),
            reject,
            timeout
        });
        gridPanel.webview.postMessage({ command, requestId, ...payload });
    });
}

/** Remove chart-side computed column definitions (grid-linked plots use AG Grid valueGetters only). */
function plotSettingsStripPlotComputed(settings: PlotSettings): PlotSettings {
    const o = settings.toJSON();
    delete o.plotComputedColumns;
    delete o.plotComputedColumnPrefix;
    return PlotSettings.fromJSON(o);
}

function buildChartEditorMeta(
    plotInfo: PlotInfo,
    filePath: string | undefined,
    dataSource: 'file' | 'grid' = 'file'
): ChartEditorMeta {
    const settings = plotInfo.settings;
    const isOverlay = PlotSettings.isOverlay(settings);
    const overlayFiles = settings.overlayFiles;
    const headerFile =
        isOverlay && overlayFiles?.length
            ? overlayFiles.find(f => fs.existsSync(f)) ?? overlayFiles[0]
            : filePath;
    return {
        previousSettingsJson: settings.json,
        filename: filePath && filePath.length > 0 ? filePath : '',
        headerFile: headerFile || '',
        isOverlay,
        dataSource
    };
}

function attachEditorMeta(
    plotInfo: PlotInfo,
    filePath: string | undefined,
    dataSource: 'file' | 'grid' = 'file'
): PlotInfo & { editorMeta: ChartEditorMeta } {
    return { ...plotInfo, editorMeta: buildChartEditorMeta(plotInfo, filePath, dataSource) };
}

function effectivePlotComputedPrefix(cs: { plotComputedColumnPrefix?: string }): string {
    return resolvePlotComputedColumnPrefix(cs.plotComputedColumnPrefix, new UserSettings().plotComputedColumnPrefix);
}

/** Pass to webviews only when the user set a dialect explicitly (`auto` → omit, serializer defaults to comma). */
function csvDelimiterForExport(userSettings: UserSettings): string | undefined {
    const d = userSettings.csvDelimiter;
    if (typeof d === 'string' && d.length > 0 && d !== 'auto') {
        return d;
    }
    return undefined;
}

type CsvExportSession = {
    stream: fs.WriteStream;
    filePath: string;
    expectedSeq: number;
    totalRows?: number;
    dead: boolean;
};

const csvExportByPanel = new WeakMap<vscode.WebviewPanel, CsvExportSession>();

function abortCsvExportSession(panel: vscode.WebviewPanel): void {
    const sess = csvExportByPanel.get(panel);
    if (!sess) {
        return;
    }
    csvExportByPanel.delete(panel);
    sess.dead = true;
    const filePath = sess.filePath;
    const cleanup = () => {
        try {
            fs.unlinkSync(filePath);
        } catch {
            /* ignore missing / already gone */
        }
    };
    if (sess.stream.destroyed) {
        cleanup();
        return;
    }
    sess.stream.once('close', cleanup);
    sess.stream.destroy();
}

function writeCsvChunk(stream: fs.WriteStream, text: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const onError = (err: Error) => {
            stream.off('error', onError);
            reject(err);
        };
        stream.once('error', onError);
        const ok = stream.write(text, 'utf8');
        if (ok) {
            stream.off('error', onError);
            resolve();
        } else {
            stream.once('drain', () => {
                stream.off('error', onError);
                resolve();
            });
        }
    });
}

/**
 * Shared chart/grid host seam for chunked CSV save, copy, and copy-size confirmation.
 * Returns true when the message was handled.
 */
async function handleCsvExportHostMessage(
    panel: vscode.WebviewPanel,
    message: { command?: string; data?: { text?: string; toast?: string }; [k: string]: unknown }
): Promise<boolean> {
    switch (message.command) {
        case 'beginCsvExport': {
            abortCsvExportSession(panel);
            const suggestedRaw =
                typeof message.suggestedName === 'string' && message.suggestedName.trim()
                    ? message.suggestedName.trim()
                    : 'export';
            const suggestedName = /\.csv$/i.test(suggestedRaw) ? suggestedRaw : `${suggestedRaw}.csv`;
            const totalRows = typeof message.totalRows === 'number' ? message.totalRows : undefined;
            try {
                const saveUri = await vscode.window.showSaveDialog({
                    saveLabel: 'Save CSV',
                    defaultUri: vscode.Uri.file(suggestedName),
                    filters: { CSV: ['csv'] }
                });
                if (!saveUri) {
                    panel.webview.postMessage({ command: 'csvExportResult', ok: false, cancelled: true });
                    return true;
                }
                const stream = fs.createWriteStream(saveUri.fsPath, { encoding: 'utf8' });
                const sess: CsvExportSession = {
                    stream,
                    filePath: saveUri.fsPath,
                    expectedSeq: 0,
                    totalRows,
                    dead: false
                };
                csvExportByPanel.set(panel, sess);
                stream.on('error', err => {
                    if (sess.dead) {
                        return;
                    }
                    abortCsvExportSession(panel);
                    const errorMessage = err instanceof Error ? err.message : String(err);
                    vscode.window.showErrorMessage(`Error saving CSV: ${errorMessage}`);
                    panel.webview.postMessage({
                        command: 'csvExportResult',
                        ok: false,
                        error: errorMessage
                    });
                });
                panel.webview.postMessage({ command: 'csvExportReady' });
            } catch (error) {
                abortCsvExportSession(panel);
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Error saving CSV: ${errorMessage}`);
                panel.webview.postMessage({
                    command: 'csvExportResult',
                    ok: false,
                    error: errorMessage
                });
            }
            return true;
        }
        case 'csvChunk': {
            const sess = csvExportByPanel.get(panel);
            if (!sess || sess.dead) {
                panel.webview.postMessage({
                    command: 'csvExportResult',
                    ok: false,
                    error: 'No export in progress'
                });
                return true;
            }
            const seq = typeof message.seq === 'number' ? message.seq : -1;
            const text = typeof message.text === 'string' ? message.text : '';
            if (seq !== sess.expectedSeq) {
                abortCsvExportSession(panel);
                panel.webview.postMessage({
                    command: 'csvExportResult',
                    ok: false,
                    error: 'CSV chunk sequence mismatch'
                });
                return true;
            }
            try {
                await writeCsvChunk(sess.stream, text);
                if (sess.dead) {
                    return true;
                }
                sess.expectedSeq++;
                panel.webview.postMessage({ command: 'csvChunkAck', seq });
            } catch (error) {
                abortCsvExportSession(panel);
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Error saving CSV: ${errorMessage}`);
                panel.webview.postMessage({
                    command: 'csvExportResult',
                    ok: false,
                    error: errorMessage
                });
            }
            return true;
        }
        case 'endCsvExport': {
            const sess = csvExportByPanel.get(panel);
            if (!sess || sess.dead) {
                panel.webview.postMessage({ command: 'csvExportResult', ok: false, cancelled: true });
                return true;
            }
            csvExportByPanel.delete(panel);
            try {
                await new Promise<void>((resolve, reject) => {
                    sess.stream.end((err?: Error | null) => {
                        if (err) {
                            reject(err);
                        } else {
                            resolve();
                        }
                    });
                });
                const n = sess.totalRows;
                const toast =
                    typeof n === 'number'
                        ? `CSV saved to ${path.basename(sess.filePath)} (${n.toLocaleString()} rows)`
                        : `CSV saved to ${path.basename(sess.filePath)}`;
                vscode.window.showInformationMessage(toast);
                panel.webview.postMessage({ command: 'csvExportResult', ok: true, path: sess.filePath });
            } catch (error) {
                try {
                    fs.unlinkSync(sess.filePath);
                } catch {
                    /* ignore */
                }
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Error saving CSV: ${errorMessage}`);
                panel.webview.postMessage({
                    command: 'csvExportResult',
                    ok: false,
                    error: errorMessage
                });
            }
            return true;
        }
        case 'confirmCsvCopy': {
            const n = typeof message.rowCount === 'number' ? message.rowCount : 0;
            const choice = await vscode.window.showWarningMessage(
                `Copy ${n.toLocaleString()} rows to the clipboard? Large copies can freeze the editor.`,
                { modal: true },
                'Copy'
            );
            panel.webview.postMessage({ command: 'csvCopyConfirmResult', ok: choice === 'Copy' });
            return true;
        }
        case 'csvCopyTooLarge': {
            const n = typeof message.rowCount === 'number' ? message.rowCount : 0;
            vscode.window.showWarningMessage(
                `${n.toLocaleString()} rows is too large to copy. Use Save data as CSV instead.`
            );
            return true;
        }
        case 'copyToClipboard': {
            try {
                const data = message.data || {};
                const text = typeof data.text === 'string' ? data.text : '';
                await vscode.env.clipboard.writeText(text);
                const toast =
                    typeof data.toast === 'string' && data.toast
                        ? data.toast
                        : 'Copied to clipboard';
                vscode.window.showInformationMessage(toast);
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Error copying to clipboard: ${errorMessage}`);
            }
            return true;
        }
        default:
            return false;
    }
}

/**
 * IDE chart Copy/Save: assemble from host full PlotInfo (zoom window, no decimation).
 * Never mutates plot arrays or posts data back into the webview draw buffer.
 */
async function handleChartCsvExportFromHost(
    panel: vscode.WebviewPanel,
    state: ChartPanelState,
    message: { action?: string; xmin?: unknown; xmax?: unknown },
    userSettings: UserSettings
): Promise<void> {
    const reply = (payload: {
        ok: boolean;
        cancelled?: boolean;
        error?: string;
        rowCount?: number;
        action?: string;
    }) => {
        panel.webview.postMessage({ command: 'vsplotterChartCsvExportResult', ...payload });
    };
    const action = message.action === 'save' ? 'save' : 'copy';
    const info = state.plotInfo;
    if (!info || !info.data) {
        reply({ ok: false, error: 'No chart to export', action });
        return;
    }
    const xminRaw = Number(message.xmin);
    const xmaxRaw = Number(message.xmax);
    const useWindow = Number.isFinite(xminRaw) && Number.isFinite(xmaxRaw);
    const delimiter = csvDelimiterForExport(userSettings);
    const lazy = state.lazyPlot;
    if (lazy) {
        const lo = useWindow ? Math.min(xminRaw, xmaxRaw) : lazy.xMin;
        const hi = useWindow ? Math.max(xminRaw, xmaxRaw) : lazy.xMax;
        const range = windowRowRange(lazy.index, lazy.columns, lazy.coarseX, lo, hi, lazy.monotonic);
        // The panel can reload (live refresh, Save settings) or close while a dialog is open.
        const stillCurrent = () => state.lazyPlot === lazy && !lazyIndexIsStale(lazy.index);
        const staleMessage = `${path.basename(state.filePath || 'file')} changed or the chart reloaded. Export again.`;
        if (!stillCurrent()) {
            vscode.window.showWarningMessage(staleMessage);
            reply({ ok: false, error: staleMessage, action });
            return;
        }
        // Exact for monotonic X (edges refined); an upper bound when X has to be scanned.
        const span = Math.max(0, range.end - range.start);
        if (action === 'copy' && span > CSV_COPY_MAX_ROWS) {
            vscode.window.showWarningMessage(
                `About ${span.toLocaleString()} rows is too large to copy. Use Save data as CSV instead.`
            );
            reply({ ok: false, cancelled: true, rowCount: span, action });
            return;
        }
        if (action === 'save' && span > CSV_COPY_MAX_ROWS) {
            const seriesOpts = ((info.opts && info.opts.series) || []) as { label?: string }[];
            const headers = [lazy.columns.x, ...lazy.columns.y.filter(y => y !== lazy.columns.x)].map((name, i) => {
                const lab = seriesOpts[i] && seriesOpts[i].label;
                return lab ? String(lab) : name;
            });
            const suggestedName = `${path.basename(state.filePath || 'plot', path.extname(state.filePath || ''))}-export.csv`;
            const saveUri = await vscode.window.showSaveDialog({
                saveLabel: 'Save CSV',
                defaultUri: vscode.Uri.file(suggestedName),
                filters: { CSV: ['csv'] }
            });
            if (!saveUri) {
                reply({ ok: false, cancelled: true, rowCount: span, action });
                return;
            }
            if (!stillCurrent()) {
                vscode.window.showWarningMessage(staleMessage);
                reply({ ok: false, error: staleMessage, action });
                return;
            }
            const tz = info.datetimeTimezone === 'local' ? 'local' : 'utc';
            const stream = fs.createWriteStream(saveUri.fsPath, { encoding: 'utf8' });
            try {
                const n = await vscode.window.withProgress(
                    { location: vscode.ProgressLocation.Window, title: `Saving ${path.basename(saveUri.fsPath)}…` },
                    () => writePlotWindowCsv(lazy.index, lazy.columns, range, chunk => new Promise<void>(resolve => {
                        if (stream.write(chunk)) {
                            resolve();
                        } else {
                            stream.once('drain', () => resolve());
                        }
                    }), {
                        headers,
                        delimiter,
                        bom: true,
                        xRange: { lo, hi },
                        formatX: lazy.columns.xAxis?.kind === 'datetime'
                            ? x => formatDatetimeIso(x, tz)
                            : undefined,
                        isStale: () => !stillCurrent()
                    })
                );
                await new Promise<void>((resolve, reject) => {
                    stream.end((err?: Error | null) => (err ? reject(err) : resolve()));
                });
                vscode.window.showInformationMessage(
                    `CSV saved to ${path.basename(saveUri.fsPath)} (${n.toLocaleString()} rows)`
                );
                reply({ ok: true, rowCount: n, action });
            } catch (error) {
                stream.destroy();
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Error saving CSV: ${errorMessage}`);
                reply({ ok: false, error: errorMessage, action });
            }
            return;
        }
        // Small window: rebuild it with the chart's own conversions, then clip to the exact x range.
        let assembledLazy;
        try {
            const win = await readPlotWindowAsync(lazy.index, lazy.columns, range, 0, 'off');
            if (!stillCurrent()) {
                throw new Error(staleMessage);
            }
            const windowInfo = await plotInfoFromEnvelope(
                state.filePath || info.filenames?.[0] || '',
                info.settings,
                userSettings.enumerateStrings,
                lazy.index,
                lazy.plan,
                { rows: win.rows, stats: lazy.stats },
                { skipTreeAdd: true }
            );
            assembledLazy = assembleChartCsvFromPlotInfo(windowInfo, {
                xmin: lo,
                xmax: hi,
                delimiter,
                filePath: state.filePath,
                plotComputedColumnPrefix: userSettings.plotComputedColumnPrefix
            });
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Error exporting CSV: ${errorMessage}`);
            reply({ ok: false, error: errorMessage, action });
            return;
        }
        if (!assembledLazy) {
            reply({ ok: false, error: 'No chart to export', action });
            return;
        }
        const nLazy = assembledLazy.rows.length;
        if (action === 'copy') {
            if (nLazy > CSV_COPY_CONFIRM_ROWS) {
                const choice = await vscode.window.showWarningMessage(
                    `Copy ${nLazy.toLocaleString()} rows to the clipboard? Large copies can freeze the editor.`,
                    { modal: true },
                    'Copy'
                );
                if (choice !== 'Copy') {
                    reply({ ok: false, cancelled: true, rowCount: nLazy, action });
                    return;
                }
            }
            const text = serializeAssembledChartCsv(assembledLazy, { bom: false });
            await vscode.env.clipboard.writeText(text);
            vscode.window.showInformationMessage(`Copied ${nLazy.toLocaleString()} rows to clipboard`);
            reply({ ok: true, rowCount: nLazy, action });
            return;
        }
        const suggestedRaw = assembledLazy.basename || 'export';
        const suggestedName = /\.csv$/i.test(suggestedRaw) ? suggestedRaw : `${suggestedRaw}.csv`;
        const saveUri = await vscode.window.showSaveDialog({
            saveLabel: 'Save CSV',
            defaultUri: vscode.Uri.file(suggestedName),
            filters: { CSV: ['csv'] }
        });
        if (!saveUri) {
            reply({ ok: false, cancelled: true, rowCount: nLazy, action });
            return;
        }
        const text = serializeAssembledChartCsv(assembledLazy, { bom: true });
        await fs.promises.writeFile(saveUri.fsPath, text, 'utf8');
        vscode.window.showInformationMessage(
            `CSV saved to ${path.basename(saveUri.fsPath)} (${nLazy.toLocaleString()} rows)`
        );
        reply({ ok: true, rowCount: nLazy, action });
        return;
    }
    const assembled = assembleChartCsvFromPlotInfo(info, {
        xmin: useWindow ? xminRaw : undefined,
        xmax: useWindow ? xmaxRaw : undefined,
        delimiter,
        filePath: state.filePath,
        plotComputedColumnPrefix: userSettings.plotComputedColumnPrefix
    });
    if (!assembled) {
        reply({ ok: false, error: 'No chart to export', action });
        return;
    }
    const n = assembled.rows.length;
    try {
        if (action === 'copy') {
            if (n > CSV_COPY_MAX_ROWS) {
                vscode.window.showWarningMessage(
                    `${n.toLocaleString()} rows is too large to copy. Use Save data as CSV instead.`
                );
                reply({ ok: false, cancelled: true, rowCount: n, action });
                return;
            }
            if (n > CSV_COPY_CONFIRM_ROWS) {
                const choice = await vscode.window.showWarningMessage(
                    `Copy ${n.toLocaleString()} rows to the clipboard? Large copies can freeze the editor.`,
                    { modal: true },
                    'Copy'
                );
                if (choice !== 'Copy') {
                    reply({ ok: false, cancelled: true, rowCount: n, action });
                    return;
                }
            }
            const text = serializeAssembledChartCsv(assembled, { bom: false });
            await vscode.env.clipboard.writeText(text);
            vscode.window.showInformationMessage(`Copied ${n.toLocaleString()} rows to clipboard`);
            reply({ ok: true, rowCount: n, action });
            return;
        }

        // Save: stream chunks from host (no webview round-trip of rows).
        const suggestedRaw = assembled.basename || 'export';
        const suggestedName = /\.csv$/i.test(suggestedRaw) ? suggestedRaw : `${suggestedRaw}.csv`;
        const saveUri = await vscode.window.showSaveDialog({
            saveLabel: 'Save CSV',
            defaultUri: vscode.Uri.file(suggestedName),
            filters: { CSV: ['csv'] }
        });
        if (!saveUri) {
            reply({ ok: false, cancelled: true, rowCount: n, action });
            return;
        }
        abortCsvExportSession(panel);
        const stream = fs.createWriteStream(saveUri.fsPath, { encoding: 'utf8' });
        const sess: CsvExportSession = {
            stream,
            filePath: saveUri.fsPath,
            expectedSeq: 0,
            totalRows: n,
            dead: false
        };
        csvExportByPanel.set(panel, sess);
        try {
            for (const text of csvChunks(assembled.headers, assembled.rows, {
                delimiter: assembled.delimiter,
                bom: true
            })) {
                if (sess.dead) {
                    reply({ ok: false, cancelled: true, rowCount: n, action });
                    return;
                }
                await writeCsvChunk(stream, text);
            }
            csvExportByPanel.delete(panel);
            await new Promise<void>((resolve, reject) => {
                stream.end((err?: Error | null) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve();
                    }
                });
            });
            vscode.window.showInformationMessage(
                `CSV saved to ${path.basename(saveUri.fsPath)} (${n.toLocaleString()} rows)`
            );
            reply({ ok: true, rowCount: n, action });
        } catch (error) {
            abortCsvExportSession(panel);
            const errorMessage = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Error saving CSV: ${errorMessage}`);
            reply({ ok: false, error: errorMessage, rowCount: n, action });
        }
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Error exporting CSV: ${errorMessage}`);
        reply({ ok: false, error: errorMessage, rowCount: n, action });
    }
}

type OverlayAlignQuickPickItem = vscode.QuickPickItem & {
    value: typeof OVERLAY_ALIGN_INDEX | typeof OVERLAY_ALIGN_INTERPOLATE;
};

/**
 * Overlay X-alignment choices for quick pick. `resolvedDefault` is listed first; its `description`
 * notes that omitting `overlayAlignMode` in plot JSON follows `vsplotter.defaultOverlayAlignMode`.
 * @param forNewOverlayWizard — when true, the preselected option is described as the workspace default for omitted JSON; when false (Edit Plot Settings), as the plot’s effective alignment.
 */
function overlayAlignModeQuickPickItems(
    resolvedDefault: OverlayAlignMode,
    forNewOverlayWizard?: boolean
): OverlayAlignQuickPickItem[] {
    const interpolateItem: OverlayAlignQuickPickItem = {
        label: 'Interpolate to common numeric X',
        description:
            resolvedDefault === OVERLAY_ALIGN_INTERPOLATE
                ? forNewOverlayWizard
                    ? 'Workspace default — omit overlayAlignMode in plot JSON to use this'
                    : 'Current: interpolate to common numeric X'
                : 'Sorted union of numeric X; linear interpolation per Y series',
        detail:
            'Builds one shared X from all files (sorted unique values). Each Y series is linearly interpolated onto that grid; values are null outside that file’s X range (no extrapolation). If X is not numeric, VSPlotter falls back to row-index mode and warns.',
        value: OVERLAY_ALIGN_INTERPOLATE
    };
    const indexItem: OverlayAlignQuickPickItem = {
        label: 'Row index (first file’s X)',
        description:
            resolvedDefault === OVERLAY_ALIGN_INDEX
                ? forNewOverlayWizard
                    ? 'Workspace default — omit overlayAlignMode in plot JSON to use this'
                    : 'Current: row index (first file’s X)'
                : 'First file’s X only; Y columns align by row index',
        detail:
            'Uses the first overlay file’s X for the whole chart; each file’s Y lines up by row number. Unequal row counts are padded or truncated. If X samples differ across files, the console may suggest trying interpolation.',
        value: OVERLAY_ALIGN_INDEX
    };
    return resolvedDefault === OVERLAY_ALIGN_INTERPOLATE
        ? [interpolateItem, indexItem]
        : [indexItem, interpolateItem];
}

/**
 * Updates all tree locations for a plot identified by the previous {@link PlotSettings.json} snapshot.
 */
/**
 * Merge in-memory auto-plot configs, Saved Plot/Grid Settings tree presets, overlays,
 * dashboards, and templates into a single plain JSON object suitable for writing to
 * `.vscode/vsplotter.json`.
 */
export function assembleMergedAutoPlotConfig(provider: typeof plotTreeDataProvider): Record<string, unknown> {
    const currentConfigs = (provider as any)._autoPlotConfigs as AutoPlotConfig[];
    const dashboards = provider.getDashboards();
    const templates = provider.getTemplates();

    /** Plain JSON value for a plot/grid settings object (avoids circular tooltip fields). */
    const toPlainSettings = (settings: any): unknown => {
        if (settings && typeof settings.toJSON === 'function') {
            return settings.toJSON();
        }
        return settings;
    };

    const pushUnique = (bucket: unknown[], settings: unknown): void => {
        const plain = toPlainSettings(settings);
        const settingsJson = JSON.stringify(plain);
        const alreadyExists = bucket.some(
            existing => JSON.stringify(existing) === settingsJson
        );
        if (!alreadyExists) {
            bucket.push(plain);
        }
    };

    // Merge all configurations into a single object and deduplicate settings
    // (same algorithm as main, plus reserved-key handling for dashboards/templates).
    const mergedConfig: Record<string, unknown> = {};
    for (const config of currentConfigs || []) {
        for (const [pattern, value] of Object.entries(config)) {
            if (
                pattern === VS_DASHBOARDS_CONFIG_KEY ||
                pattern === VS_TEMPLATES_CONFIG_KEY ||
                pattern === VS_FORMATS_CONFIG_KEY
            ) {
                if (
                    value &&
                    typeof value === 'object' &&
                    !Array.isArray(value)
                ) {
                    const existing =
                        mergedConfig[pattern] &&
                        typeof mergedConfig[pattern] === 'object' &&
                        !Array.isArray(mergedConfig[pattern])
                            ? { ...(mergedConfig[pattern] as Record<string, unknown>) }
                            : {};
                    mergedConfig[pattern] = {
                        ...existing,
                        ...(value as Record<string, unknown>)
                    };
                }
                continue;
            }

            if (!Array.isArray(value)) {
                continue;
            }

            if (!Array.isArray(mergedConfig[pattern])) {
                mergedConfig[pattern] = [];
            }
            const bucket = mergedConfig[pattern] as unknown[];
            for (const settings of value) {
                pushUnique(bucket, settings);
            }
        }
    }

    // Include Saved Plot Settings / Saved Grid Settings tree presets under "".
    // Creating a plot mirrors into Saved Plot Settings; those entries must round-trip
    // even when they only exist as global (empty-filename) tree nodes.
    if (!Array.isArray(mergedConfig[''])) {
        mergedConfig[''] = [];
    }
    const emptyBucket = mergedConfig[''] as unknown[];
    for (const child of provider.settingsRoot.children) {
        if (child.contextValue === 'savedOverlaysGroup') {
            if (!Array.isArray(mergedConfig[VS_OVERLAYS_CONFIG_KEY])) {
                mergedConfig[VS_OVERLAYS_CONFIG_KEY] = [];
            }
            const overlayBucket = mergedConfig[VS_OVERLAYS_CONFIG_KEY] as unknown[];
            for (const overlayChild of child.children) {
                if (
                    overlayChild.settings &&
                    'x' in overlayChild.settings &&
                    'y' in overlayChild.settings
                ) {
                    const ps = overlayChild.settings as PlotSettings;
                    if (PlotSettings.isOverlay(ps)) {
                        // Concrete multi-file overlays → __overlays__
                        pushUnique(overlayBucket, ps);
                    } else {
                        // Templates (no paths) → "" so validation still accepts the file
                        pushUnique(emptyBucket, PlotSettings.asOverlayTemplate(ps));
                    }
                }
            }
            continue;
        }
        if (child.settings && 'x' in child.settings && 'y' in child.settings) {
            pushUnique(emptyBucket, child.settings);
        }
    }
    // Harvest Saved Grid Settings into "" only when they are not already under a
    // file-pattern key. File-bound saves (Save to Config) live under their pattern;
    // re-exporting them under "" would stack into every grid open via global merge.
    const patternGridJsons = new Set<string>();
    for (const [pattern, bucket] of Object.entries(mergedConfig)) {
        if (pattern === '' || !Array.isArray(bucket)) {
            continue;
        }
        for (const settings of bucket) {
            if (GridSettings.isValid(settings)) {
                patternGridJsons.add(JSON.stringify(toPlainSettings(settings)));
            }
        }
    }
    for (const child of provider.gridSettingsRoot.children) {
        if (child.settings && GridSettings.isValid(child.settings)) {
            const plainJson = JSON.stringify(toPlainSettings(child.settings));
            if (!patternGridJsons.has(plainJson)) {
                pushUnique(emptyBucket, child.settings);
            }
        }
    }
    if (emptyBucket.length === 0) {
        delete mergedConfig[''];
    }

    // Authoritative workspace dashboards / templates (safe serialize)
    if (dashboards.length > 0) {
        const dashMap: Record<string, unknown> = {
            ...((mergedConfig[VS_DASHBOARDS_CONFIG_KEY] as Record<string, unknown>) || {})
        };
        for (const def of dashboards) {
            dashMap[def.name] = dashboardDefToConfigValue(def);
        }
        mergedConfig[VS_DASHBOARDS_CONFIG_KEY] = dashMap;
    }
    if (templates.length > 0) {
        const tmplMap: Record<string, unknown> = {
            ...((mergedConfig[VS_TEMPLATES_CONFIG_KEY] as Record<string, unknown>) || {})
        };
        for (const def of templates) {
            const { name, ...rest } = def;
            tmplMap[name] = rest;
        }
        mergedConfig[VS_TEMPLATES_CONFIG_KEY] = tmplMap;
    }

    return mergedConfig;
}

export function applySavedPlotSettingsUpdate(
    itemJson: string,
    updated: PlotSettings,
    oldSettings: PlotSettings,
    filename: string | undefined
): void {
    const isOverlay = PlotSettings.isOverlay(oldSettings);

    if (filename && !isOverlay) {
        const savedPlotsFileNode = plotTreeDataProvider.savedPlotsRoot.getFileNode(filename);
        if (savedPlotsFileNode) {
            const savedPlotsPlotItem = savedPlotsFileNode.children.find(child => child.settings?.json === itemJson);
            if (savedPlotsPlotItem) {
                plotTreeDataProvider.savedPlotsRoot.updatePlotItem(savedPlotsPlotItem, updated);
            }
        }

        const fileExplorerFileNode = plotTreeDataProvider.fileExplorerRoot.findFileItem(filename);
        if (fileExplorerFileNode) {
            const fileExplorerPlotItem = fileExplorerFileNode.children.find(child => child.settings?.json === itemJson);
            if (fileExplorerPlotItem) {
                plotTreeDataProvider.fileExplorerRoot.updatePlotItem(fileExplorerPlotItem, updated);
            }
        }

        const settingsPlotItem = plotTreeDataProvider.settingsRoot.findPlotItemBySettingsJson(itemJson);
        if (settingsPlotItem) {
            plotTreeDataProvider.settingsRoot.updatePlotItem(settingsPlotItem, updated);
        }

        plotTreeDataProvider.refresh();
    } else if (isOverlay) {
        const overlayItem = plotTreeDataProvider.savedPlotsRoot.findOverlayPlotItemBySettingsJson(itemJson);
        if (overlayItem) {
            plotTreeDataProvider.savedPlotsRoot.updateOverlayPlotItem(overlayItem, updated);
        } else {
            // Chart was opened from a template (or never listed under Saved Plots → Overlays): register concrete overlay.
            plotTreeDataProvider.addOverlayPlot(updated);
        }
        plotTreeDataProvider.replaceOverlayInAutoConfig(oldSettings, updated);
        const templateUpdated = PlotSettings.asOverlayTemplate(updated);
        const settingsPlotItem = plotTreeDataProvider.settingsRoot.findOverlayTemplateItem(oldSettings);
        if (settingsPlotItem) {
            plotTreeDataProvider.settingsRoot.updatePlotItem(settingsPlotItem, templateUpdated);
        }
        plotTreeDataProvider.refresh();
    } else {
        const settingsPlotItem = plotTreeDataProvider.settingsRoot.findPlotItemBySettingsJson(itemJson);
        if (settingsPlotItem) {
            plotTreeDataProvider.settingsRoot.updatePlotItem(settingsPlotItem, updated);
            plotTreeDataProvider.refresh();
        }
    }
}

export async function activate(context: vscode.ExtensionContext) {
    // Restricted Mode: refuse host-side plot computed-column / annotation expression
    // evaluation (arbitrary JS) in untrusted workspaces. Mirrors the dashboard gating.
    setExpressionTrustGate(() => vscode.workspace.isTrusted);

    let activeGridPanel: vscode.WebviewPanel | undefined;
    const panelRegistry = new OpenPanelRegistry();
    const chartReloadPending = new WeakSet<vscode.WebviewPanel>();
    let lastActiveChartEntry: RegisteredChart | undefined;
    let lastActiveDashboardEntry: RegisteredDashboard | undefined;

    // Surface invalid `__dashboards__` entries as diagnostics on .vscode/vsplotter.json.
    const dashboardDiagnostics = vscode.languages.createDiagnosticCollection('vsplotter-dashboards');
    context.subscriptions.push(dashboardDiagnostics);

    function refreshDashboardDiagnostics(): void {
        dashboardDiagnostics.clear();
        const errors = plotTreeDataProvider.getDashboardErrors();
        if (!errors.length) {
            return;
        }
        const byPath = new Map<string, vscode.Diagnostic[]>();
        for (const err of errors) {
            const configPath = err.path || getWorkspaceVsplotterConfigPath();
            if (!configPath) {
                continue;
            }
            let range = new vscode.Range(0, 0, 0, 1);
            try {
                const text = fs.readFileSync(configPath, 'utf-8');
                const idx = text.indexOf(`"${err.name}"`);
                if (idx >= 0) {
                    const before = text.slice(0, idx);
                    const line = before.split(/\r?\n/).length - 1;
                    const col = idx - before.lastIndexOf('\n') - 1;
                    range = new vscode.Range(line, Math.max(0, col), line, Math.max(0, col) + err.name.length + 2);
                }
            } catch {
                // fall back to the file head range
            }
            const diag = new vscode.Diagnostic(
                range,
                `Dashboard "${err.name}" is invalid and was skipped: ${err.reason}`,
                vscode.DiagnosticSeverity.Warning
            );
            diag.source = 'VSPlotter';
            const list = byPath.get(configPath) || [];
            list.push(diag);
            byPath.set(configPath, list);
        }
        for (const [p, diags] of byPath) {
            dashboardDiagnostics.set(vscode.Uri.file(p), diags);
        }
    }

    context.subscriptions.push(
        plotTreeDataProvider.onDidChangeTreeData(() => refreshDashboardDiagnostics())
    );

    // ---- Custom format converters (host-injected state / UX) ----
    const formatsOutputChannel = vscode.window.createOutputChannel('VSPlotter Formats');
    context.subscriptions.push(formatsOutputChannel);

    const SIDECAR_MEMENTO_KEY = 'vsplotter.formatSidecars';
    const CONSENT_MEMENTO_KEY = 'vsplotter.formatConsent';
    const PINNED_PARAMS_MEMENTO_KEY = 'vsplotter.formatPinnedParams';

    const readDashboardOversizeLastChoice = (): DashboardOversizeChoice | undefined =>
        parseDashboardOversizeChoice(context.globalState.get(DASHBOARD_OVERSIZE_LAST_CHOICE_KEY));
    const writeDashboardOversizeLastChoice = (choice: DashboardOversizeChoice | undefined) => {
        void context.globalState.update(DASHBOARD_OVERSIZE_LAST_CHOICE_KEY, choice);
    };
    const persistDashboardOversizeOpen = async (mode: DashboardOversizeOpen) => {
        await vscode.workspace.getConfiguration('vsplotter').update(
            'dashboard.oversizeOpen',
            mode,
            vscode.ConfigurationTarget.Global
        );
    };

    const loadSidecarMap = (): Record<string, ConversionSidecarRecord> => {
        const raw = context.workspaceState.get<Record<string, ConversionSidecarRecord>>(SIDECAR_MEMENTO_KEY);
        return raw && typeof raw === 'object' ? { ...raw } : {};
    };
    const saveSidecarMap = (map: Record<string, ConversionSidecarRecord>) => {
        void context.workspaceState.update(SIDECAR_MEMENTO_KEY, map);
    };
    const loadConsentSet = (): Set<string> => {
        const raw = context.workspaceState.get<string[]>(CONSENT_MEMENTO_KEY);
        return new Set(Array.isArray(raw) ? raw : []);
    };
    const saveConsentSet = (set: Set<string>) => {
        void context.workspaceState.update(CONSENT_MEMENTO_KEY, [...set]);
    };
    const loadPinnedParams = (): Record<string, Record<string, string>> => {
        const raw = context.workspaceState.get<Record<string, Record<string, string>>>(PINNED_PARAMS_MEMENTO_KEY);
        return raw && typeof raw === 'object' ? { ...raw } : {};
    };
    const savePinnedParams = (map: Record<string, Record<string, string>>) => {
        void context.workspaceState.update(PINNED_PARAMS_MEMENTO_KEY, map);
    };

    const formatHost: FormatConversionHost = {
        isTrusted: () => vscode.workspace.isTrusted,
        getExtensionPath: () => context.extensionPath,
        getWorkspaceFolders: () =>
            (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath),
        getExtensionStoragePath: () => context.globalStorageUri?.fsPath,
        deleteOutputAfterLoadDefault: () => new UserSettings().formatsDeleteOutputAfterLoad,
        log: (message: string) => {
            formatsOutputChannel.appendLine(`[${new Date().toISOString()}] ${message}`);
        },
        notifyError: (message: string) => {
            void vscode.window.showErrorMessage(message, 'Show Log').then(choice => {
                if (choice === 'Show Log') {
                    formatsOutputChannel.show(true);
                }
            });
        },
        getSidecar: (outputPath: string) => loadSidecarMap()[path.resolve(outputPath)],
        setSidecar: (outputPath: string, record: ConversionSidecarRecord) => {
            const map = loadSidecarMap();
            map[path.resolve(outputPath)] = record;
            saveSidecarMap(map);
        },
        deleteSidecar: (outputPath: string) => {
            const map = loadSidecarMap();
            delete map[path.resolve(outputPath)];
            saveSidecarMap(map);
        },
        getAllSidecars: () => Object.entries(loadSidecarMap()),
        clearAllSidecars: () => {
            void context.workspaceState.update(SIDECAR_MEMENTO_KEY, {});
        },
        ensureConsent: async (handler: FormatHandler, commandLine: string) => {
            if (!handler.fromWorkspace) {
                return true;
            }
            const consent = loadConsentSet();
            if (consent.has(commandLine)) {
                return true;
            }
            const kind = isJsFormatHandler(handler)
                ? 'in-process JS converter'
                : 'converter';
            const choice = await vscode.window.showWarningMessage(
                `Run ${kind} for ${handler.extensions.join(', ')} files?\n${commandLine}`,
                { modal: true },
                'Allow',
                'Always Allow',
                'Deny'
            );
            if (choice === 'Always Allow') {
                consent.add(commandLine);
                saveConsentSet(consent);
                return true;
            }
            return choice === 'Allow';
        },
        withProgress: async (title: string, task: (report: FormatProgressReporter) => Promise<void>) => {
            await vscode.window.withProgress(
                {
                    location: vscode.ProgressLocation.Notification,
                    title,
                    cancellable: false
                },
                async (progress) => {
                    await task((update) => {
                        progress.report({
                            message: update.message,
                            increment: update.increment
                        });
                    });
                }
            );
        },
        resolveParams: async (handler: FormatHandler, sourceFile: string, allowPrompt: boolean) => {
            if (!handler.params || Object.keys(handler.params).length === 0) {
                return {};
            }
            const pinnedAll = loadPinnedParams();
            const pinKey = path.resolve(sourceFile);
            const pinned = { ...(pinnedAll[pinKey] || {}) };
            const result: Record<string, string> = { ...pinned };
            const workspaceFolders = (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);
            const workspaceFolder = (() => {
                const resolved = path.resolve(sourceFile);
                for (const folder of workspaceFolders) {
                    if (resolved === folder || resolved.startsWith(folder + path.sep)) {
                        return folder;
                    }
                }
                return workspaceFolders[0] || path.dirname(resolved);
            })();

            for (const [paramName, def] of Object.entries(handler.params)) {
                if (result[paramName]) {
                    continue;
                }
                if (isJsFormatHandler(handler)) {
                    throw new Error(
                        `Format handler "${handler.name}" requires parameter "${paramName}", but ` +
                        `interactive listArg enumeration is only supported for subprocess converters. ` +
                        `Pin the value first or use a command-based handler.`
                    );
                }
                if (!allowPrompt) {
                    throw new Error(
                        `Format handler "${handler.name}" requires parameter "${paramName}" ` +
                        `for ${path.basename(sourceFile)}. Open the file interactively once to pin a choice, ` +
                        `or document the expected --${paramName} value.`
                    );
                }
                const listArgs = buildListArgs(
                    handler,
                    sourceFile,
                    workspaceFolder,
                    context.extensionPath,
                    def.listArg
                );
                const options = await listParamOptions(
                    handler.command || '',
                    listArgs,
                    handler.timeoutMs,
                    msg => formatsOutputChannel.appendLine(msg)
                );
                if (options.length === 0) {
                    throw new Error(
                        `No options returned for parameter "${paramName}" (${def.listArg}) on ${path.basename(sourceFile)}`
                    );
                }
                const picked = await vscode.window.showQuickPick(
                    options.map(o => ({ label: o })),
                    { placeHolder: def.prompt, ignoreFocusOut: true }
                );
                if (!picked) {
                    throw new Error(`Parameter "${paramName}" selection cancelled`);
                }
                result[paramName] = picked.label;
            }
            pinnedAll[pinKey] = result;
            savePinnedParams(pinnedAll);
            return result;
        }
    };
    setFormatConversionHost(formatHost);
    getFormatRegistry()?.seedRecordedOutputs(Object.keys(loadSidecarMap()));
    // Register built-in / settings formats now so Explorer menus include .parquet etc.
    // without waiting for the Plots tree initialize() pass.
    {
        const earlySettings = new UserSettings();
        syncFormatRegistry([], earlySettings.formatHandlers, {
            extensionPath: context.extensionPath,
            builtinParquetEnabled: earlySettings.builtinFormatsParquet
        });
    }
    // Populate Explorer/editor menu when-clauses before the user opens the Plots view.
    await updateSupportedExtensionsContext();
    context.subscriptions.push({
        dispose: () => setFormatConversionHost(undefined)
    });

    async function fileWithinLiveRefreshLimit(filePath: string): Promise<boolean> {
        const maxMb = new UserSettings().liveRefreshMaxFileSizeMb;
        if (maxMb <= 0) {
            return true;
        }
        try {
            const stat = await fs.promises.stat(filePath);
            return stat.size <= maxMb * 1024 * 1024;
        } catch {
            return false;
        }
    }

    function plotBudgetFor(userSettings: UserSettings): { maxPoints: number; mode: DecimationMode } {
        return {
            maxPoints: userSettings.plotMaxRenderPoints,
            mode: parseDecimationMode(userSettings.decimationMode)
        };
    }

    function postChartPlotMessage(
        panel: vscode.WebviewPanel,
        state: ChartPanelState,
        plotInfo: PlotInfo,
        userSettings: UserSettings,
        command: 'createPlot' | 'updatePlot' = 'updatePlot'
    ): void {
        state.plotInfo = plotInfo;
        panel.title = plotInfo.settings.title;
        const csvDelimiter = csvDelimiterForExport(userSettings);
        const budget = plotBudgetFor(userSettings);
        const capped = applyPlotPointBudget(plotInfo, budget.maxPoints, budget.mode);
        const lazy = state.lazyPlot;
        const drawn = capped.drawnPoints ?? (Array.isArray(capped.data) ? (capped.data[0] as unknown[] | undefined)?.length : undefined);
        panel.webview.postMessage({
            command,
            data: {
                ...attachEditorMeta(capped, state.filePath, state.dataSource),
                plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode,
                datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled,
                enumLegendShowIndex: userSettings.enumLegendShowIndex,
                liveRefreshEnabled: userSettings.liveRefreshEnabled,
                liveRefreshPanelEnabled: state.liveRefreshEnabled,
                downsampled: lazy ? true : capped.downsampled,
                totalPoints: lazy ? lazy.totalPoints : capped.totalPoints,
                drawnPoints: drawn,
                hostViewportDecimate: !!lazy || capped.downsampled,
                ...(lazy ? { lazyPlot: { totalPoints: lazy.totalPoints } } : {}),
                ...(csvDelimiter ? { csvDelimiter } : {})
            }
        });
    }

    function closeLazyPlot(state: ChartPanelState): void {
        if (!state.lazyPlot) {
            return;
        }
        try {
            state.lazyPlot.index.close();
        } catch {
            /* ignore */
        }
        state.lazyPlot = undefined;
    }

    async function loadPlotForChart(
        filePath: string,
        settings: PlotSettings,
        userSettings: UserSettings,
        existingData: PlotFileData | undefined,
        parseOptions: { onProgress?: (progress: ParseProgress) => void; allowPrompt?: boolean } | undefined,
        skipTreeAdd: boolean
    ): Promise<{ info: PlotInfo; lazy?: LazyPlotState }> {
        const budget = plotBudgetFor(userSettings);
        const eager = async (reason?: string) => {
            if (reason) {
                vscode.window.setStatusBarMessage(`Plot ${path.basename(filePath)}: full load (${reason})`, 4000);
            }
            const info = await createPlotInfo(
                filePath,
                settings,
                userSettings.enumerateStrings,
                existingData,
                parseOptions,
                skipTreeAdd
            );
            return { info };
        };
        if (existingData || decidePlotLoadMode(filePath, userSettings.lazyGridThresholdMb, budget.maxPoints) !== 'lazy') {
            return eager();
        }
        const delim = userSettings.csvDelimiter && userSettings.csvDelimiter !== 'auto'
            ? userSettings.csvDelimiter
            : undefined;
        let index: CsvRowIndex | undefined;
        try {
            index = openCsvIndex(filePath, delim);
            if (!lazyPlotWorthIndexing(index, budget.maxPoints)) {
                index.close();
                index = undefined;
                return eager();
            }
            const plan = planLazyPlot(index, settings, {
                datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled,
                decimationMode: budget.mode
            });
            if (!plan.ok) {
                index.close();
                index = undefined;
                return eager(plan.reason);
            }
            const openIndex = index;
            // The scan yields between blocks so the extension host stays responsive.
            const streamed = await vscode.window.withProgress(
                {
                    location: vscode.ProgressLocation.Notification,
                    title: `Plot ${path.basename(filePath)}: reading ${openIndex.rowCount.toLocaleString()} rows`,
                    cancellable: false
                },
                progress => {
                    let reported = 0;
                    return streamPlotEnvelopeAsync(openIndex, plan.columns, budget.maxPoints, budget.mode, {
                        onProgress: fraction => {
                            const pct = Math.floor(fraction * 100);
                            if (pct > reported) {
                                progress.report({ increment: pct - reported, message: `${pct}%` });
                                reported = pct;
                            }
                        }
                    });
                }
            );
            const info = await plotInfoFromEnvelope(
                filePath,
                settings,
                userSettings.enumerateStrings,
                openIndex,
                plan,
                streamed,
                { skipTreeAdd }
            );
            const lazy: LazyPlotState = {
                index: openIndex,
                columns: plan.columns,
                coarseX: streamed.coarseX,
                monotonic: streamed.monotonic,
                totalPoints: openIndex.rowCount,
                xMin: streamed.xMin,
                xMax: streamed.xMax,
                maxPoints: budget.maxPoints,
                mode: budget.mode,
                plan,
                stats: streamed.stats
            };
            index = undefined;
            return { info, lazy };
        } catch (err) {
            if (index) {
                try {
                    index.close();
                } catch {
                    /* ignore */
                }
            }
            return eager(err instanceof Error ? err.message : String(err));
        }
    }

    function adoptLazyPlot(state: ChartPanelState, lazy: LazyPlotState | undefined): void {
        if (state.lazyPlot && state.lazyPlot !== lazy) {
            closeLazyPlot(state);
        }
        state.lazyPlot = lazy;
    }

    function notifyChartLiveRefreshStatus(
        panel: vscode.WebviewPanel,
        payload: { ok: boolean; error?: string }
    ): void {
        panel.webview.postMessage({
            command: 'liveRefreshStatus',
            updatedAt: Date.now(),
            ok: payload.ok,
            error: payload.error
        });
    }

    function notifyGridLiveRefreshStatus(
        panel: vscode.WebviewPanel,
        payload: { ok: boolean; error?: string }
    ): void {
        panel.webview.postMessage({
            command: 'liveRefreshStatus',
            updatedAt: Date.now(),
            ok: payload.ok,
            error: payload.error
        });
    }

    function withGridLiveRefreshPayload<T extends Record<string, unknown>>(
        gridInfo: T,
        userSettings: UserSettings,
        entry?: RegisteredGrid
    ): T & { liveRefreshEnabled: boolean; liveRefreshPanelEnabled?: boolean; csvDelimiter?: string } {
        const csvDelimiter = csvDelimiterForExport(userSettings);
        return {
            ...gridInfo,
            liveRefreshEnabled: userSettings.liveRefreshEnabled,
            liveRefreshPanelEnabled: entry?.liveRefreshEnabled,
            ...(csvDelimiter ? { csvDelimiter } : {})
        };
    }

    function yieldToUi(): Promise<void> {
        return new Promise(resolve => setImmediate(resolve));
    }

    function formatLazyPlotReadStatus(done: number, total: number): string {
        if (total <= 0) {
            return 'Reading plot columns from grid…';
        }
        if (done <= 0) {
            return `Reading ${total.toLocaleString()} rows from grid…`;
        }
        const pct = Math.min(100, (100 * done) / total);
        return `Reading plot columns: ${pct.toFixed(0)}% (${done.toLocaleString()} / ${total.toLocaleString()} rows)`;
    }

    /**
     * Snapshot x+y for a grid-linked plot. Lazy grids read from the host
     * offset index (webview cache is only a scroll window). Client-side grids
     * still extract via AG Grid so computed columns / filters stay correct.
     */
    async function extractPlotDataForGridPanel(
        gridPanel: vscode.WebviewPanel,
        x: string,
        y: string[],
        lazyView?: LazyPlotView,
        hooks?: { onProgress?: (done: number, total: number) => void; lazy?: LazyGridState }
    ): Promise<PlotFileData> {
        const gridEntry = panelRegistry.findGridByPanel(gridPanel);
        const lazy = hooks?.lazy ?? gridEntry?.lazy;
        if (lazy) {
            let view = lazyView;
            if (view === undefined) {
                const ex = (await postGridRpc(gridPanel, 'vsplotterGridExtractPlotData', {
                    x,
                    y
                })) as {
                    lazyExtract?: boolean;
                    sortModel?: LazyPlotView['sortModel'];
                    quickFilterText?: string;
                    filteredData?: PlotFileData;
                    error?: string;
                };
                if (ex.error) {
                    throw new Error(String(ex.error));
                }
                if (ex.lazyExtract) {
                    view = {
                        sortModel: ex.sortModel,
                        quickFilterText: ex.quickFilterText
                    };
                } else if (
                    ex.filteredData &&
                    Array.isArray(ex.filteredData.rowData) &&
                    plotFileRowCount(ex.filteredData) > 0
                ) {
                    return ex.filteredData;
                } else if (ex.filteredData && Array.isArray(ex.filteredData.rowData)) {
                    // Infinite / lazy grids only have a scroll cache; empty rowData
                    // is not a real 0-row extract — fall through to the host index.
                    view = {
                        sortModel: ex.sortModel,
                        quickFilterText: ex.quickFilterText
                    };
                } else {
                    throw new Error('Grid did not return plot data');
                }
            }
            const resolvedOpts = plotTreeDataProvider.resolveEffectiveGridSettings(
                gridEntry?.filePath ?? '',
                new UserSettings(),
                gridEntry?.gridSettings
            );
            const onProgress = hooks?.onProgress ?? ((done: number, total: number) => {
                vscode.window.setStatusBarMessage(formatLazyPlotReadStatus(done, total), 8000);
            });
            if (!hooks?.onProgress) {
                vscode.window.setStatusBarMessage('Reading plot columns from grid…', 8000);
                await yieldToUi();
            }
            const extracted = await extractLazyPlotFileData(lazy, {
                x,
                y,
                sortModel: view.sortModel,
                quickFilterText: view.quickFilterText,
                userOptions: resolvedOpts.userOptions,
                onProgress
            });
            if (extracted.omitted.length) {
                vscode.window.showWarningMessage(
                    `Lazy grid: skipped ${extracted.omitted.join(', ')} ` +
                    `(computed columns are not available when plotting from a lazy-loaded grid).`
                );
            }
            return extracted.data;
        }

        const ex = (await postGridRpc(gridPanel, 'vsplotterGridExtractPlotData', {
            x,
            y
        })) as { filteredData?: PlotFileData; error?: string };
        if (ex.error) {
            throw new Error(String(ex.error));
        }
        if (!ex.filteredData || !Array.isArray(ex.filteredData.rowData)) {
            throw new Error('Grid did not return plot data');
        }
        if (plotFileRowCount(ex.filteredData) <= 0) {
            throw new Error(
                'No rows to plot from this grid (sort/filter may have excluded every row).'
            );
        }
        return ex.filteredData;
    }

    async function reloadChartPanel(
        entry: RegisteredChart,
        options?: { command?: 'createPlot' | 'updatePlot' }
    ): Promise<void> {
        const { panel, state, userSettings } = entry;
        if (!state.plotInfo?.settings) {
            throw new Error('Plot not loaded');
        }
        const settings = state.plotInfo.settings;
        const progressOptions = {
            onProgress: (progress: ParseProgress) => {
                vscode.window.setStatusBarMessage(
                    `Refreshing ${path.basename(state.filePath ?? 'plot')}: ${progress.percentage.toFixed(1)}%`,
                    1000
                );
            }
        };

        if (PlotSettings.isOverlay(settings) && settings.overlayFiles) {
            for (const fp of settings.overlayFiles) {
                if (!(await fileWithinLiveRefreshLimit(fp))) {
                    throw new Error(`File exceeds live refresh size limit: ${path.basename(fp)}`);
                }
            }
            const newInfo = await createOverlayPlotInfo(settings, progressOptions);
            state.filePath = settings.overlayFiles[0];
            postChartPlotMessage(panel, state, newInfo, userSettings, options?.command ?? 'updatePlot');
            return;
        }

        if (state.dataSource === 'grid') {
            if (!state.linkedGridPanel) {
                throw new Error('Source grid was closed');
            }
            const extracted = await extractPlotDataForGridPanel(
                state.linkedGridPanel,
                settings.x,
                settings.y
            );
            if (!state.filePath) {
                throw new Error('No file path for grid-linked plot');
            }
            const newInfo = await createPlotInfo(
                state.filePath,
                settings,
                userSettings.enumerateStrings,
                extracted,
                progressOptions,
                true
            );
            postChartPlotMessage(panel, state, newInfo, userSettings, options?.command ?? 'updatePlot');
            return;
        }

        if (!state.filePath) {
            throw new Error('No file path available to reload the plot');
        }
        if (!(await fileWithinLiveRefreshLimit(state.filePath))) {
            throw new Error(`File exceeds live refresh size limit (${userSettings.liveRefreshMaxFileSizeMb} MB)`);
        }
        const loaded = await loadPlotForChart(
            state.filePath,
            settings,
            userSettings,
            undefined,
            progressOptions,
            true
        );
        adoptLazyPlot(state, loaded.lazy);
        postChartPlotMessage(panel, state, loaded.info, userSettings, options?.command ?? 'updatePlot');
    }

    async function reloadGridPanel(entry: RegisteredGrid): Promise<void> {
        const userSettings = new UserSettings();
        const filePath = entry.filePath;
        if (!(await fileWithinLiveRefreshLimit(filePath))) {
            throw new Error(`File exceeds live refresh size limit (${userSettings.liveRefreshMaxFileSizeMb} MB)`);
        }
        const resolved = plotTreeDataProvider.resolveEffectiveGridSettings(
            filePath,
            userSettings,
            entry.gridSettings
        );
        const gridOptions = resolved.gridOptions;
        const gridUserOptions = resolved.userOptions;
        const headers = await parseCSVHeadersOnly(filePath);
        const effectiveSettings = new GridSettings(undefined, gridUserOptions);
        const columnsToInclude = effectiveSettings.getColumnsToInclude(headers);

        // Lazy grids: rebuild the offset index instead of a full parse.
        if (entry.lazy || (isCsvLikePath(filePath) && (userSettings.lazyGridThresholdMb <= 0 || fileSizeMb(filePath) >= userSettings.lazyGridThresholdMb))) {
            if (entry.lazy) {
                try { entry.lazy.index.close(); } catch { /* ignore */ }
                entry.lazy = undefined;
            }
            const resolvedPath = await resolveIndexableCsvPath(filePath, false);
            if (resolvedPath?.format === 'csv') {
                entry.lazy = openLazyIndex(
                    resolvedPath.path,
                    userSettings,
                    columnsToInclude,
                    userSettings.csvDelimiter
                );
                entry.rowCount = entry.lazy.index.rowCount;
                const shell = lazyGridShellData(entry.lazy.index, columnsToInclude);
                applyColumnTypesToPlotFileData(shell, gridUserOptions.columnTypes, true);
                const gridInfo = withGridLiveRefreshPayload({
                    data: shell,
                    gridOptions,
                    userOptions: gridUserOptions,
                    filename: filePath,
                    rowCount: entry.rowCount,
                    userSettings,
                    lazy: true,
                    lazyBlockSize: entry.lazy.blockSize
                }, userSettings, entry);
                entry.panel.webview.postMessage({ command: 'createGridInfinite', data: gridInfo });
                notifyGridLiveRefreshStatus(entry.panel, { ok: true });
                return;
            }
        }

        const fileData = await parseFile(filePath, {
            convertNumericColumns: true,
            columnsToInclude,
            onProgress: (progress: ParseProgress) => {
                vscode.window.setStatusBarMessage(
                    `Refreshing grid ${path.basename(filePath)}: ${progress.percentage.toFixed(1)}%`,
                    1000
                );
            }
        });
        applyColumnTypesToPlotFileData(fileData, gridUserOptions.columnTypes, true);
        entry.rowCount = fileData.rowData.length;
        // Any prior lazy index was already closed above when we entered the lazy branch
        // but failed to re-index; otherwise we never had one.
        entry.lazy = undefined;
        const statistics = userSettings.computeColumnStatistics
            ? buildGridStatisticsPresentation(fileData, computeColumnStatistics(fileData), gridOptions)
            : undefined;
        const gridInfo = withGridLiveRefreshPayload({
            data: fileData,
            gridOptions,
            userOptions: gridUserOptions,
            filename: filePath,
            rowCount: fileData.rowData.length,
            userSettings,
            statistics
        }, userSettings, entry);
        if (fileData.rowData.length > 50000) {
            await sendGridDataChunked(entry.panel, gridInfo);
        } else {
            entry.panel.webview.postMessage({ command: 'gridDataReplace', data: gridInfo });
        }
        notifyGridLiveRefreshStatus(entry.panel, { ok: true });
        const linked = panelRegistry.getChartsLinkedToGrid(entry.panel);
        for (const chartEntry of linked) {
            if (
                !panelRegistry.isGridLinkedChartLiveRefreshEnabled(
                    chartEntry,
                    userSettings.liveRefreshEnabled
                )
            ) {
                continue;
            }
            try {
                await reloadChartPanel(chartEntry);
                notifyChartLiveRefreshStatus(chartEntry.panel, { ok: true });
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                notifyChartLiveRefreshStatus(chartEntry.panel, { ok: false, error: msg });
            }
        }
    }

    async function scheduleChartReload(entry: RegisteredChart): Promise<void> {
        const { panel } = entry;
        if (chartReloadPending.has(panel)) {
            return;
        }
        chartReloadPending.add(panel);
        try {
            await reloadChartPanel(entry);
            notifyChartLiveRefreshStatus(panel, { ok: true });
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            notifyChartLiveRefreshStatus(panel, { ok: false, error: msg });
        } finally {
            chartReloadPending.delete(panel);
        }
    }

    async function handleLiveRefreshPaths(paths: string[]): Promise<void> {
        const userSettings = new UserSettings();
        const seenCharts = new Set<vscode.WebviewPanel>();
        const seenGrids = new Set<vscode.WebviewPanel>();
        const seenDashboards = new Set<vscode.WebviewPanel>();
        for (const rawPath of paths) {
            const key = normalizePanelFilePath(rawPath);
            if (userSettings.liveRefreshRefreshGrids) {
                for (const gridEntry of panelRegistry.getGridsForFile(key)) {
                    if (
                        seenGrids.has(gridEntry.panel) ||
                        !panelRegistry.isGridLiveRefreshEnabled(
                            gridEntry,
                            userSettings.liveRefreshEnabled,
                            userSettings.liveRefreshRefreshGrids
                        )
                    ) {
                        continue;
                    }
                    seenGrids.add(gridEntry.panel);
                    try {
                        await reloadGridPanel(gridEntry);
                    } catch (err) {
                        console.warn('Live grid refresh failed:', err);
                    }
                }
            }
            for (const chartEntry of panelRegistry.getChartsForFile(key)) {
                if (
                    seenCharts.has(chartEntry.panel) ||
                    !panelRegistry.isChartLiveRefreshEnabled(chartEntry, userSettings.liveRefreshEnabled)
                ) {
                    continue;
                }
                seenCharts.add(chartEntry.panel);
                void scheduleChartReload(chartEntry);
            }
            for (const dashEntry of panelRegistry.getDashboardsForFile(key)) {
                if (
                    seenDashboards.has(dashEntry.panel) ||
                    !panelRegistry.isDashboardLiveRefreshEnabled(dashEntry, userSettings.liveRefreshEnabled)
                ) {
                    continue;
                }
                if (!(await fileWithinLiveRefreshLimit(rawPath))) {
                    continue;
                }
                seenDashboards.add(dashEntry.panel);
                try {
                    dashboardParseCaches.get(dashEntry.panel)?.invalidate(rawPath);
                    await dashEntry.reload?.();
                } catch (err) {
                    console.warn('Live dashboard refresh failed:', err);
                }
            }
        }
    }

    const liveRefreshService = new LiveRefreshService(panelRegistry, handleLiveRefreshPaths);
    context.subscriptions.push(liveRefreshService);
    liveRefreshService.syncWatchers();

    // ============================================
    //                 DASHBOARDS
    // ============================================

    /** Per-panel parsed-file cache (avoids re-parse across table/plot/grid RPCs). */
    const dashboardParseCaches = new WeakMap<vscode.WebviewPanel, DashboardParseCache>();
    /** Column projection plan keyed by the panel's parse cache. */
    const dashboardColumnPlans = new WeakMap<DashboardParseCache, Map<string, string[] | undefined>>();
    /**
     * Per-panel large-file load mode: preview row cap and whether to serialize heavy RPCs.
     * Set by the open size gate before the first parse.
     */
    type DashboardLoadMode = {
        /** When set, parse/eval/plots use at most this many rows. */
        previewRows?: number;
        /** Serialize plot/grid/overlayPlot RPCs (and ask the webview to mount heavy widgets one at a time). */
        serializeHeavy: boolean;
        /** Status note when previewing. */
        previewNote?: string;
        /** Oversized CSV sources stay on an offset index instead of a full parse. */
        lazy?: boolean;
    };
    const dashboardLoadModes = new WeakMap<vscode.WebviewPanel, DashboardLoadMode>();
    /** Same mode keyed by parse cache so load/warm helpers need not pass the panel. */
    const dashboardCacheLoadModes = new WeakMap<DashboardParseCache, DashboardLoadMode>();
    const dashboardHeavyPools = new WeakMap<vscode.WebviewPanel, AsyncPool>();
    const dashboardLazyIndexes = new WeakMap<DashboardParseCache, Map<string, CsvRowIndex>>();

    function closeDashboardLazyIndexes(cache: DashboardParseCache): void {
        const map = dashboardLazyIndexes.get(cache);
        if (!map) {
            return;
        }
        for (const index of map.values()) {
            try {
                index.close();
            } catch {
                /* ignore */
            }
        }
        map.clear();
    }

    function lazyIndexFor(cache: DashboardParseCache, filePath: string): CsvRowIndex | undefined {
        if (!getCacheLoadMode(cache).lazy || !filePath || !isCsvLikePath(filePath)) {
            return undefined;
        }
        const userSettings = new UserSettings();
        if (decidePlotLoadMode(filePath, userSettings.lazyGridThresholdMb, 1) !== 'lazy') {
            return undefined;
        }
        let map = dashboardLazyIndexes.get(cache);
        if (!map) {
            map = new Map();
            dashboardLazyIndexes.set(cache, map);
        }
        const abs = path.resolve(filePath);
        const hit = map.get(abs);
        if (hit) {
            return hit;
        }
        const delim = userSettings.csvDelimiter && userSettings.csvDelimiter !== 'auto'
            ? userSettings.csvDelimiter
            : undefined;
        const index = openCsvIndex(abs, delim);
        map.set(abs, index);
        return index;
    }

    /** Dashboard definition per parse cache: lets one pass per file answer every streamable widget. */
    const dashboardLazyDefs = new WeakMap<DashboardParseCache, { widgets: CheckLike[]; x?: string; files: string[] }>();

    function setDashboardPlans(cache: DashboardParseCache, def: DashboardDef, files: string[]): void {
        dashboardColumnPlans.set(cache, buildDashboardColumnPlan(def, files));
        dashboardLazyDefs.set(cache, {
            widgets: (def.widgets || []) as unknown as CheckLike[],
            x: def.x,
            files: files.slice()
        });
    }

    const lazyEnvelopeCache = new WeakMap<CsvRowIndex, Map<string, Promise<StreamPlotEnvelope>>>();

    /** One envelope per index + column set, shared by every plot widget on that file. */
    function cachedPlotEnvelope(
        index: CsvRowIndex,
        columns: PlotColumns,
        maxPoints: number,
        mode: DecimationMode
    ): Promise<StreamPlotEnvelope> {
        const key = JSON.stringify([maxPoints, mode, columns.x, columns.y, columns.xAxis]);
        let bucket = lazyEnvelopeCache.get(index);
        if (!bucket) {
            bucket = new Map();
            lazyEnvelopeCache.set(index, bucket);
        }
        const hit = bucket.get(key);
        if (hit) {
            return hit;
        }
        const pending = Promise.resolve(vscode.window.withProgress(
            { location: vscode.ProgressLocation.Window, title: `Dashboard: reading ${path.basename(index.file)}…` },
            () => streamPlotEnvelopeAsync(index, columns, maxPoints, mode)
        ));
        bucket.set(key, pending);
        pending.catch(() => bucket!.delete(key));
        return pending;
    }

    type LazyDashBatch = { checks: Map<string, LazyCheckResult>; exprs: Map<string, unknown> };
    const lazyDashBatches = new WeakMap<CsvRowIndex, Promise<LazyDashBatch>>();

    function collectWidgetExprs(widgets: unknown, out: Set<string>): void {
        if (!Array.isArray(widgets)) {
            return;
        }
        for (const w of widgets) {
            if (!w || typeof w !== 'object') {
                continue;
            }
            const rec = w as { value?: unknown; items?: unknown; checks?: unknown; stats?: unknown };
            if (typeof rec.value === 'string' && rec.value) {
                out.add(rec.value);
            }
            collectWidgetExprs(rec.items, out);
            collectWidgetExprs(rec.checks, out);
            collectWidgetExprs(rec.stats, out);
        }
    }

    /**
     * Every streamable check and stat on `file`, from one asynchronous pass.
     * Widgets ask one at a time; they all wait on the same read.
     */
    function lazyDashBatchFor(cache: DashboardParseCache, file: string, index: CsvRowIndex): Promise<LazyDashBatch> {
        const hit = lazyDashBatches.get(index);
        if (hit) {
            return hit;
        }
        const def = dashboardLazyDefs.get(cache);
        const target = normalizePanelFilePath(file);
        const checkPlans = new Map<string, CheckPlan>();
        const exprPlans = new Map<string, StreamableExprPlan>();
        if (def) {
            for (const widget of collectPrecomputableChecks(def.widgets)) {
                if (!checkTargetFiles(widget, def.files).some(f => normalizePanelFilePath(f) === target)) {
                    continue;
                }
                const key = lazyCheckKey(widget);
                if (!checkPlans.has(key)) {
                    const plan = planDashboardCheck(widget, def.x, {});
                    if (plan) {
                        checkPlans.set(key, plan);
                    }
                }
            }
            const exprs = new Set<string>();
            collectWidgetExprs(def.widgets, exprs);
            for (const expr of exprs) {
                const plan = planStreamableExpr(expr);
                if (plan) {
                    exprPlans.set(expr, plan);
                }
            }
        }
        const pending = (async (): Promise<LazyDashBatch> => {
            const scanners = [
                ...Array.from(checkPlans.values(), p => p.scanner),
                ...Array.from(exprPlans.values(), p => p.scanner)
            ];
            if (scanners.length) {
                await vscode.window.withProgress(
                    {
                        location: vscode.ProgressLocation.Window,
                        title: `Dashboard: checking ${path.basename(file)} (${scanners.length} in one pass)…`
                    },
                    () => scanIndexAsync(index, scanners)
                );
            }
            return {
                checks: new Map(Array.from(checkPlans, ([k, p]) => [k, p.finish()] as [string, LazyCheckResult])),
                exprs: new Map(Array.from(exprPlans, ([k, p]) => [k, p.result()] as [string, unknown]))
            };
        })();
        lazyDashBatches.set(index, pending);
        pending.catch(() => lazyDashBatches.delete(index));
        return pending;
    }

    /** A check or expression the batch did not cover (e.g. param-bound limits): its own async pass. */
    async function streamCheckAsync(
        index: CsvRowIndex,
        widget: CheckLike,
        xName: string | undefined,
        params: Record<string, number | string>
    ): Promise<LazyCheckResult | undefined> {
        const plan = planDashboardCheck(widget, xName, params);
        if (!plan) {
            return undefined;
        }
        await scanIndexAsync(index, [plan.scanner]);
        return plan.finish();
    }

    async function streamExprAsync(index: CsvRowIndex, expr: string): Promise<{ value: unknown } | undefined> {
        const plan = planStreamableExpr(expr);
        if (!plan) {
            return undefined;
        }
        await scanIndexAsync(index, [plan.scanner]);
        return { value: plan.result() };
    }

    const lazyPreviewCache = new WeakMap<CsvRowIndex, Map<string, ReturnType<typeof readPreviewPlotFileData>>>();

    /** The first `maxTableRows` rows, read once per index and column set (shared by every preview widget). */
    function cachedPreview(index: CsvRowIndex, maxRows: number, columns: string[] | undefined) {
        const key = JSON.stringify([maxRows, columns || null]);
        let bucket = lazyPreviewCache.get(index);
        if (!bucket) {
            bucket = new Map();
            lazyPreviewCache.set(index, bucket);
        }
        let hit = bucket.get(key);
        if (!hit) {
            hit = readPreviewPlotFileData(index, maxRows, columns);
            bucket.set(key, hit);
        }
        return hit;
    }

    function getDashboardParseCache(panel: vscode.WebviewPanel): DashboardParseCache {
        let cache = dashboardParseCaches.get(panel);
        if (!cache) {
            cache = new DashboardParseCache();
            dashboardParseCaches.set(panel, cache);
        }
        return cache;
    }

    function getDashboardLoadMode(panel: vscode.WebviewPanel): DashboardLoadMode {
        return dashboardLoadModes.get(panel) || { serializeHeavy: false };
    }

    function getCacheLoadMode(cache: DashboardParseCache): DashboardLoadMode {
        return dashboardCacheLoadModes.get(cache) || { serializeHeavy: false };
    }

    function setDashboardLoadMode(panel: vscode.WebviewPanel, cache: DashboardParseCache, mode: DashboardLoadMode): void {
        dashboardLoadModes.set(panel, mode);
        dashboardCacheLoadModes.set(cache, mode);
    }

    function getDashboardHeavyPool(panel: vscode.WebviewPanel): AsyncPool {
        let pool = dashboardHeavyPools.get(panel);
        if (!pool) {
            pool = new AsyncPool(1);
            dashboardHeavyPools.set(panel, pool);
        }
        return pool;
    }

    function columnsForDashboardFile(
        cache: DashboardParseCache,
        filePath: string
    ): string[] | undefined {
        const plan = dashboardColumnPlans.get(cache);
        if (!plan) {
            return undefined;
        }
        if (plan.has(filePath)) {
            return plan.get(filePath);
        }
        const abs = path.resolve(filePath);
        for (const [k, v] of plan) {
            if (path.resolve(k) === abs) {
                return v;
            }
        }
        return undefined;
    }

    /**
     * Parse options for dashboard host loads.
     * Progress callbacks force `parseCSVIncremental`, which is much slower than a single
     * `readFile` for typical CSVs — only attach `onProgress` above the large-file threshold
     * (same 5 MB cutoff as `parseCSV`). Smaller files get a brief "loading…" status instead.
     * `quiet` skips all status-bar updates and never attaches `onProgress` (used while warming
     * many files in the background so warm cannot fight RPC status or force the slow path).
     */
    function dashboardParseOptions(
        filePath: string,
        extras?: {
            convertNumericColumns?: boolean;
            progressLabel?: string;
            quiet?: boolean;
            columnsToInclude?: string[];
            storeColumnar?: boolean;
            maxRows?: number;
        }
    ): {
        allowPrompt: false;
        convertNumericColumns?: boolean;
        onProgress?: (progress: ParseProgress) => void;
        columnsToInclude?: string[];
        storeColumnar?: boolean;
        maxRows?: number;
    } {
        const fileLabel = extras?.progressLabel ?? path.basename(filePath);
        const opts: {
            allowPrompt: false;
            convertNumericColumns?: boolean;
            onProgress?: (progress: ParseProgress) => void;
            columnsToInclude?: string[];
            storeColumnar?: boolean;
            maxRows?: number;
        } = {
            allowPrompt: false,
            convertNumericColumns: extras?.convertNumericColumns,
            columnsToInclude: extras?.columnsToInclude,
            storeColumnar: extras?.storeColumnar,
            maxRows: extras?.maxRows
        };
        let size = 0;
        try {
            size = fs.statSync(filePath).size;
        } catch {
            size = 0;
        }
        // quiet: no status bar and no onProgress (keeps the fast readFile path when possible).
        // maxRows forces the incremental path inside parseCSV even without onProgress.
        if (!extras?.quiet) {
            if (shouldUseDashboardParseProgress(size)) {
                opts.onProgress = createDashboardParseProgressReporter(
                    fileLabel,
                    vscode.window.setStatusBarMessage.bind(vscode.window)
                );
            } else {
                vscode.window.setStatusBarMessage(`Dashboard: loading ${fileLabel}…`, 2000);
            }
        }
        return opts;
    }

    /** Background-parse all matched files so composite/aggregate RPC bursts hit the cache. */
    function warmDashboardParseCache(panel: vscode.WebviewPanel, files: string[]): void {
        if (files.length < 2) {
            return;
        }
        const cache = getDashboardParseCache(panel);
        const loadMode = getCacheLoadMode(cache);
        const total = files.length;
        const warmGeneration = cache.generation;
        let completed = 0;
        // Single start/end status — avoid per-file spam fighting RPC "loading…" messages.
        vscode.window.setStatusBarMessage(
            loadMode.previewNote || `Dashboard: warming ${total} files…`,
            8000
        );
        for (const file of files) {
            let size = 0;
            try {
                size = fs.statSync(file).size;
            } catch {
                size = 0;
            }
            // Large files: attach onProgress during warm so in-flight RPC joiners still get
            // "Dashboard: parsing …". Small files stay quiet (aggregate warming message only).
            const quiet = !shouldUseDashboardParseProgress(size);
            const columnsToInclude = columnsForDashboardFile(cache, file);
            void cache
                .getOrParse(file, (fp) =>
                    parseFile(fp, dashboardParseOptions(fp, {
                        convertNumericColumns: true,
                        quiet,
                        columnsToInclude,
                        maxRows: loadMode.previewRows
                    }))
                )
                .then(() => {
                    completed++;
                    if (cache.generation !== warmGeneration) {
                        return;
                    }
                    if (completed >= total) {
                        vscode.window.setStatusBarMessage(
                            loadMode.previewNote || `Dashboard: warmed ${total} files`,
                            1500
                        );
                    }
                })
                .catch((err) => {
                    completed++;
                    console.warn('Dashboard warm parse failed:', file, err);
                });
        }
    }

    async function loadDashboardFileData(
        file: string,
        cache: DashboardParseCache,
        extras?: {
            convertNumericColumns?: boolean;
            quiet?: boolean;
            columnsToInclude?: string[];
        }
    ): Promise<PlotFileData> {
        const columnsToInclude =
            extras?.columnsToInclude ?? columnsForDashboardFile(cache, file);
        if (columnsToInclude && columnsToInclude.length > 0) {
            console.log(
                `✓ Dashboard parse optimization for ${path.basename(file)}: ` +
                    `parsing ${columnsToInclude.length} columns`
            );
        }
        const loadMode = getCacheLoadMode(cache);
        return cache.getOrParse(file, (fp) =>
            parseFile(fp, dashboardParseOptions(fp, {
                convertNumericColumns: extras?.convertNumericColumns ?? true,
                quiet: extras?.quiet,
                columnsToInclude,
                storeColumnar: true,
                maxRows: loadMode.previewRows
            }))
        );
    }

    async function readDashboardTable(file: string, cache: DashboardParseCache) {
        // Dashboards must not prompt for format params (e.g. HDF5 dataset); pin interactively first.
        // Columnar-only (same as CLI embed) — dual rows+cols blew past postMessage JSON limits on large tables.
        const maxRows = new UserSettings().dashboardMaxTableRows;
        // maxTableRows 0 means "every row": the columnar full parse holds that better than row objects.
        const index = maxRows > 0 ? lazyIndexFor(cache, file) : undefined;
        if (index) {
            const preview = cachedPreview(index, maxRows, columnsForDashboardFile(cache, file));
            const payload = plotFileDataToCliPayload(preview.data, 0);
            payload.totalRows = preview.totalRows;
            payload.truncated = preview.truncated;
            payload.rowCount = plotFileRowCount(preview.data);
            return payload;
        }
        const fileData = await loadDashboardFileData(file, cache, { convertNumericColumns: true });
        return plotFileDataToCliPayload(fileData, maxRows);
    }

    function dashboardPlotSettings(widget: PlotWidget, overlayFiles?: string[]): PlotSettings {
        return PlotSettings.fromJSON({
            x: widget.x && widget.x.length ? widget.x : ROW_NUM_NAME,
            y: Array.isArray(widget.y) ? widget.y : [],
            opts: widget.opts as uPlot.Options | undefined,
            subplots: widget.subplots as SubplotLayout | undefined,
            subplotGroups: widget.subplotGroups,
            overlayFiles: overlayFiles && overlayFiles.length >= 2 ? overlayFiles : undefined,
            plotComputedColumns: widget.plotComputedColumns as Record<string, PlotComputedColumnDef> | undefined,
            plotComputedColumnPrefix: widget.plotComputedColumnPrefix,
            overlayAlignMode: widget.overlayAlignMode as OverlayAlignMode | undefined,
            xColumnType: widget.xColumnType as XColumnType | undefined,
            datetimeTimezone: widget.datetimeTimezone as DatetimeTimezone | undefined,
            enumMap: widget.enumMap as PlotEnumMap | undefined
        });
    }

    function serializePlotInfo(info: PlotInfo) {
        const userSettings = new UserSettings();
        const maxPoints = userSettings.dashboardMaxPlotPoints;
        const mode = parseDecimationMode(userSettings.decimationMode);
        const ds = applyPlotPointBudget(info, maxPoints, mode);
        return {
            data: ds.data,
            opts: info.opts,
            subplots: ds.subplots,
            subplotLayout: info.subplotLayout,
            enumAxisConfigs: info.enumAxisConfigs,
            xIsDatetime: info.xIsDatetime,
            datetimeTimezone: info.datetimeTimezone,
            downsampled: ds.downsampled,
            totalPoints: ds.totalPoints,
            drawnPoints: ds.drawnPoints,
            rangeWarnings: info.rangeWarnings
        };
    }

    /** Lazy plan for a dashboard plot on an indexed file, or undefined to parse it in full. */
    function dashboardLazyPlotPlan(index: CsvRowIndex | undefined, settings: PlotSettings, userSettings: UserSettings) {
        if (!index || !lazyPlotWorthIndexing(index, userSettings.dashboardMaxPlotPoints)) {
            return undefined;
        }
        const plan = planLazyPlot(index, settings, {
            datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled,
            decimationMode: parseDecimationMode(userSettings.decimationMode)
        });
        return plan.ok ? plan : undefined;
    }

    async function buildDashboardPlot(file: string, widget: PlotWidget, cache: DashboardParseCache) {
        const settings = dashboardPlotSettings(widget);
        const userSettings = new UserSettings();
        const index = lazyIndexFor(cache, file);
        const plan = dashboardLazyPlotPlan(index, settings, userSettings);
        if (index && plan) {
            const maxPoints = userSettings.dashboardMaxPlotPoints;
            const mode = parseDecimationMode(userSettings.decimationMode);
            const streamed = await cachedPlotEnvelope(index, plan.columns, maxPoints, mode);
            const info = await plotInfoFromEnvelope(
                file,
                settings,
                userSettings.enumerateStrings,
                index,
                plan,
                streamed,
                { skipTreeAdd: true }
            );
            const serialized = serializePlotInfo(info);
            return {
                ...serialized,
                downsampled: true,
                totalPoints: index.rowCount,
                hostViewportDecimate: true,
                lazyFile: path.resolve(file)
            };
        }
        const fileData = await loadDashboardFileData(file, cache, { convertNumericColumns: true });
        // Clone: processFileData may write columnTypes (e.g. datetime) onto the object.
        const plotData = clonePlotFileData(fileData);
        const info = await createPlotInfo(
            file,
            settings,
            userSettings.enumerateStrings,
            plotData,
            undefined,
            true
        );
        return serializePlotInfo(info);
    }

    async function buildDashboardOverlayPlot(
        files: string[],
        widget: PlotWidget,
        cache: DashboardParseCache
    ) {
        if (files.length < 2) {
            return buildDashboardPlot(files[0], widget, cache);
        }
        const settings = dashboardPlotSettings(widget, files);
        // Ensure every overlay peer is parsed (reuses warm/table cache when fresh).
        await Promise.all(
            files.map((f) => loadDashboardFileData(f, cache, { convertNumericColumns: true, quiet: true }))
        );
        let largest = files[0];
        let largestSize = 0;
        for (const f of files) {
            try {
                const sz = fs.statSync(f).size;
                if (sz > largestSize) {
                    largestSize = sz;
                    largest = f;
                }
            } catch {
                // ignore missing
            }
        }
        // snapshot() already clones each table so overlay processFileData cannot corrupt the cache.
        const info = await createOverlayPlotInfo(
            settings,
            (filePath) =>
                dashboardParseOptions(filePath, {
                    progressLabel:
                        filePath === largest
                            ? `overlay (${files.length} files)`
                            : path.basename(filePath),
                    quiet: true,
                    maxRows: getCacheLoadMode(cache).previewRows
                }),
            cache.snapshot()
        );
        return serializePlotInfo(info);
    }

    async function buildDashboardGrid(file: string, widget: GridWidget, cache: DashboardParseCache) {
        const userSettings = new UserSettings();
        const gridSettings = new GridSettings(
            widget.gridOptions as never,
            widget.userOptions as never,
            widget.title
        );
        // Embedded dashboard grids: workspace settings → widget gridOptions/userOptions only.
        // Skip auto-config presets so demo pagination (and similar) cannot override settings.
        const resolved = plotTreeDataProvider.resolveEffectiveGridSettings(
            file,
            userSettings,
            gridSettings,
            { includeAutoConfig: false }
        );
        const index = lazyIndexFor(cache, file);
        const maxRows = userSettings.dashboardMaxTableRows;
        // maxTableRows 0 means "every row": scroll them from the index instead of embedding them all.
        if (index && (maxRows <= 0 || index.rowCount > maxRows)) {
            // Same columns gridRows returns, so no header is left without data.
            const planned = columnsForDashboardFile(cache, file);
            const headers = planned && planned.length
                ? index.headers.filter(h => h === ROW_NUM_NAME || planned.includes(h))
                : index.headers.slice();
            return {
                data: {
                    headers,
                    rowData: [],
                    columnTypes: index.columnTypes ? { ...index.columnTypes } : undefined
                },
                gridOptions: resolved.gridOptions,
                userOptions: resolved.userOptions,
                filename: file,
                rowCount: 0,
                totalRows: index.rowCount,
                truncated: false,
                lazyGrid: {
                    enabled: true,
                    blockSize: Math.max(10, userSettings.lazyGridBlockSize || 100),
                    totalRows: index.rowCount,
                    file
                }
            };
        }
        const fileData = index
            ? readPreviewPlotFileData(index, 0, columnsForDashboardFile(cache, file)).data
            : await loadDashboardFileData(file, cache, { convertNumericColumns: true });
        // Copy before column-type mutation so the panel parse cache stays pristine for plots/tables.
        const cloned = clonePlotFileData(fileData);
        const wire = prepareDashboardGridWireData(cloned, maxRows);
        applyColumnTypesToPlotFileData(wire.data, resolved.userOptions.columnTypes, true);
        if (wire.truncated) {
            vscode.window.setStatusBarMessage(
                `Dashboard grid ${path.basename(file)}: showing first ${maxRows.toLocaleString()} of ` +
                    `${wire.totalRows.toLocaleString()} rows (vsplotter.dashboard.maxTableRows)`,
                8000
            );
        }
        return {
            data: wire.data,
            gridOptions: resolved.gridOptions,
            userOptions: resolved.userOptions,
            filename: file,
            rowCount: wire.rowCount,
            totalRows: wire.totalRows,
            truncated: wire.truncated
        };
    }

    function dashboardSeries(data: PlotFileData, column: string): Array<number | null | undefined | string> {
        return plotFileColumn(data, column) as Array<number | null | undefined | string>;
    }

    function dashboardXSeries(
        data: PlotFileData,
        xCol?: string
    ): Array<number | null | undefined> {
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

    async function parseDashboardFileFully(file: string, columns?: string[]): Promise<PlotFileData> {
        const columnsToInclude = columns && columns.length ? columns : undefined;
        return parseFile(file, dashboardParseOptions(file, {
            convertNumericColumns: true,
            quiet: true,
            storeColumnar: true,
            columnsToInclude
        }));
    }

    async function evalDashboardCheckFull(
        file: string,
        widget: CheckLike,
        allowedFiles: string[],
        xName: string | undefined,
        params: Record<string, number | string>
    ): Promise<{ fullFile: true; state: string; detail: string | null }> {
        const resolveSource = (source: string | undefined): string => {
            if (!source) {
                return file;
            }
            return resolveMatchedSource(source, allowedFiles, file) || file;
        };
        if (widget.when && typeof widget.when === 'object') {
            const spec = widget.when as WindowMeasureSpec;
            const winFile = resolveSource(spec.window && spec.window.source);
            const measFile = resolveSource(spec.measure && spec.measure.source);
            const winX = (spec.window && spec.window.x) || xName;
            const measX = (spec.measure && spec.measure.x) || xName;
            const winCols = [spec.window.column, winX].filter((c): c is string => !!c);
            const measCols = [spec.measure.column, measX].filter((c): c is string => !!c);
            const winData = await parseDashboardFileFully(winFile, winCols);
            const measData = await parseDashboardFileFully(measFile, measCols);
            const gate = evalWhenGate(
                spec,
                dashboardXSeries(winData, winX),
                dashboardSeries(winData, spec.window.column),
                dashboardXSeries(measData, measX),
                dashboardSeries(measData, spec.measure.column)
            );
            return { fullFile: true, state: gate.status, detail: gate.detail };
        }
        if (widget.timing && widget.timing.column) {
            const cols = [widget.timing.column, xName].filter((c): c is string => !!c);
            const data = await parseDashboardFileFully(file, cols);
            const gate = evalTimingGate(
                widget.timing,
                dashboardXSeries(data, xName),
                dashboardSeries(data, widget.timing.column)
            );
            return { fullFile: true, state: gate.status, detail: gate.detail };
        }
        if (widget.limits && widget.limits.column) {
            const limits = interpolateParamsInLimit(widget.limits, params);
            const column = limits.column || widget.limits.column;
            const data = await parseDashboardFileFully(file, [column]);
            const gate = evalLimitGate({ ...limits, column }, dashboardSeries(data, column));
            return { fullFile: true, state: gate.status, detail: gate.detail };
        }
        if (typeof widget.value === 'string' && widget.value.length) {
            // `value` is an arbitrary-JS expression evaluated in the full-Node host.
            // when/timing/limits above are declarative and still run untrusted; a
            // free-form expression must not, so a large file cannot bypass Restricted Mode.
            if (!vscode.workspace.isTrusted) {
                throw new Error('Workspace is untrusted — expression checks are restricted');
            }
            const data = await parseDashboardFileFully(file);
            const tablesByAbs = new Map<string, ReturnType<typeof plotFileDataToExprTable>>();
            const primary = plotFileDataToExprTable(path.resolve(file), data);
            tablesByAbs.set(path.resolve(file), primary);
            for (const peer of allowedFiles) {
                if (normalizePanelFilePath(peer) === normalizePanelFilePath(file)) {
                    continue;
                }
                try {
                    const peerData = await parseDashboardFileFully(peer);
                    tablesByAbs.set(path.resolve(peer), plotFileDataToExprTable(path.resolve(peer), peerData));
                } catch {
                    /* skip unloadable peers */
                }
            }
            const ctx = buildDashExprCtx({
                primary,
                tablesByAbs,
                dashboardX: xName,
                params
            });
            const v = capEvalExprResult(evalDashExpr(widget.value, ctx));
            let state: string;
            if (v === 'pass' || v === 'warn' || v === 'fail') {
                state = v;
            } else if (v) {
                state = 'pass';
            } else {
                state = widget.severity === 'warn' ? 'warn' : 'fail';
            }
            const detail = v === null || v === undefined ? null : String(v);
            return { fullFile: true, state, detail };
        }
        throw new Error('Check has no when, timing, limits, or value to evaluate');
    }

    async function handleDashboardRequest(
        panel: vscode.WebviewPanel,
        message: { requestId?: string; kind?: string; file?: string; files?: string[]; widget?: unknown },
        allowedFiles: string[]
    ): Promise<void> {
        const requestId = message.requestId;
        const cache = getDashboardParseCache(panel);
        const loadMode = getDashboardLoadMode(panel);
        try {
            const assertAllowed = (file: string | undefined) => {
                if (!file || typeof file !== 'string') {
                    throw new Error('Dashboard request missing file path');
                }
                const target = normalizePanelFilePath(file);
                if (!allowedFiles.some(f => normalizePanelFilePath(f) === target)) {
                    throw new Error('File is not part of this dashboard: ' + path.basename(file));
                }
            };
            const runHeavy = async <T>(task: () => Promise<T>): Promise<T> => {
                if (loadMode.serializeHeavy) {
                    return getDashboardHeavyPool(panel).run(task);
                }
                return task();
            };
            let result: unknown;
            switch (message.kind) {
                case 'table':
                    assertAllowed(message.file);
                    result = await readDashboardTable(message.file as string, cache);
                    break;
                case 'plot':
                    assertAllowed(message.file);
                    result = await runHeavy(() =>
                        buildDashboardPlot(
                            message.file as string,
                            message.widget as PlotWidget,
                            cache
                        )
                    );
                    break;
                case 'overlayPlot': {
                    const list = Array.isArray(message.files) ? message.files : [];
                    for (const f of list) {
                        assertAllowed(f);
                    }
                    result = await runHeavy(() =>
                        buildDashboardOverlayPlot(
                            list as string[],
                            message.widget as PlotWidget,
                            cache
                        )
                    );
                    break;
                }
                case 'grid':
                    assertAllowed(message.file);
                    result = await runHeavy(() =>
                        buildDashboardGrid(
                            message.file as string,
                            message.widget as GridWidget,
                            cache
                        )
                    );
                    break;
                case 'gridRows': {
                    assertAllowed(message.file);
                    const index = lazyIndexFor(cache, message.file as string);
                    if (!index) {
                        throw new Error('Lazy grid rows are not available for this file');
                    }
                    const startRow = Math.max(0, Number((message as { startRow?: number }).startRow) || 0);
                    const endRow = Math.max(startRow, Number((message as { endRow?: number }).endRow) || startRow);
                    // AG Grid asks for one cache block; cap a malformed request instead of reading the file.
                    const rows = readCsvRowBlock(index, startRow, Math.min(endRow - startRow, 10_000), {
                        convertNumericColumns: true,
                        columnsToInclude: columnsForDashboardFile(cache, message.file as string)
                    });
                    result = { rows, lastRow: index.rowCount };
                    break;
                }
                case 'plotViewport': {
                    assertAllowed(message.file);
                    const index = lazyIndexFor(cache, message.file as string);
                    if (!index) {
                        throw new Error('Plot viewport is not available for this file');
                    }
                    const widget = message.widget as PlotWidget;
                    const settings = dashboardPlotSettings(widget);
                    const userSettings = new UserSettings();
                    const plan = dashboardLazyPlotPlan(index, settings, userSettings);
                    if (!plan) {
                        throw new Error('Plot viewport is not available for this plot');
                    }
                    const xmin = Number((message as { xmin?: number }).xmin);
                    const xmax = Number((message as { xmax?: number }).xmax);
                    const maxPoints = userSettings.dashboardMaxPlotPoints;
                    const mode = parseDecimationMode(userSettings.decimationMode);
                    const envelope = await cachedPlotEnvelope(index, plan.columns, maxPoints, mode);
                    const range = windowRowRange(index, plan.columns, envelope.coarseX, xmin, xmax, envelope.monotonic);
                    const whole = range.start === 0 && range.end >= index.rowCount;
                    const rows = whole
                        ? envelope.rows
                        : (await readPlotWindowAsync(index, plan.columns, range, maxPoints, mode)).rows;
                    const info = await plotInfoFromEnvelope(
                        message.file as string,
                        settings,
                        userSettings.enumerateStrings,
                        index,
                        plan,
                        { rows, stats: envelope.stats },
                        { skipTreeAdd: true }
                    );
                    const serialized = serializePlotInfo(info);
                    result = {
                        ...serialized,
                        downsampled: true,
                        totalPoints: index.rowCount,
                        hostViewportDecimate: true,
                        fullRange: whole
                    };
                    break;
                }
                case 'evalExpr': {
                    assertAllowed(message.file);
                    // Expressions are arbitrary JS; the host evaluator is full-Node (not a
                    // sandbox). Refuse in Restricted Mode so a large/truncated table cannot
                    // route an untrusted expression here (the webview already refuses locally).
                    if (!vscode.workspace.isTrusted) {
                        throw new Error('Workspace is untrusted — expressions are restricted');
                    }
                    const exprEarly = (message as { expr?: string }).expr;
                    // maxTableRows 0 asks for every row: use the columnar full parse, not a row-object preview.
                    const lazyIndex = typeof exprEarly === 'string' && new UserSettings().dashboardMaxTableRows > 0
                        ? lazyIndexFor(cache, message.file as string)
                        : undefined;
                    if (lazyIndex && typeof exprEarly === 'string') {
                        const batch = await lazyDashBatchFor(cache, message.file as string, lazyIndex);
                        if (batch.exprs.has(exprEarly)) {
                            result = batch.exprs.get(exprEarly);
                            break;
                        }
                        const single = await streamExprAsync(lazyIndex, exprEarly);
                        if (single) {
                            result = single.value;
                            break;
                        }
                        const maxRows = new UserSettings().dashboardMaxTableRows;
                        const preview = cachedPreview(
                            lazyIndex,
                            maxRows,
                            columnsForDashboardFile(cache, message.file as string)
                        );
                        const tablesByAbs = new Map<string, ReturnType<typeof plotFileDataToExprTable>>();
                        const primary = plotFileDataToExprTable(path.resolve(message.file as string), preview.data);
                        tablesByAbs.set(path.resolve(message.file as string), primary);
                        for (const f of allowedFiles) {
                            if (normalizePanelFilePath(f) === normalizePanelFilePath(message.file as string)) {
                                continue;
                            }
                            try {
                                const peerIndex = lazyIndexFor(cache, f);
                                if (peerIndex) {
                                    const peerPreview = cachedPreview(
                                        peerIndex,
                                        maxRows,
                                        columnsForDashboardFile(cache, f)
                                    );
                                    tablesByAbs.set(
                                        path.resolve(f),
                                        plotFileDataToExprTable(path.resolve(f), peerPreview.data)
                                    );
                                } else {
                                    const d = await loadDashboardFileData(f, cache, {
                                        convertNumericColumns: true,
                                        quiet: true
                                    });
                                    tablesByAbs.set(
                                        path.resolve(f),
                                        cache.getOrCreateExprTable(f, d, plotFileDataToExprTable)
                                    );
                                }
                            } catch {
                                /* skip unloadable peers */
                            }
                        }
                        const ctx = buildDashExprCtx({
                            primary,
                            tablesByAbs,
                            dashboardX: (message as { dashboardX?: string }).dashboardX,
                            params: (message as { params?: Record<string, number | string> }).params
                        });
                        const value = capEvalExprResult(evalDashExpr(exprEarly, ctx));
                        result = preview.truncated
                            ? {
                                __vsplotterPreview: true,
                                value,
                                previewRows: plotFileRowCount(preview.data),
                                totalRows: preview.totalRows
                            }
                            : value;
                        break;
                    }
                    if (loadMode.previewNote) {
                        vscode.window.setStatusBarMessage(loadMode.previewNote, 4000);
                    }
                    const fileData = await loadDashboardFileData(
                        message.file as string,
                        cache,
                        { convertNumericColumns: true }
                    );
                    const tablesByAbs = new Map<string, ReturnType<typeof plotFileDataToExprTable>>();
                    for (const f of allowedFiles) {
                        try {
                            const d = await loadDashboardFileData(f, cache, {
                                convertNumericColumns: true,
                                quiet: true
                            });
                            tablesByAbs.set(
                                path.resolve(f),
                                cache.getOrCreateExprTable(f, d, plotFileDataToExprTable)
                            );
                        } catch {
                            /* skip unloadable peers */
                        }
                    }
                    const expr = (message as { expr?: string }).expr;
                    if (!expr || typeof expr !== 'string') {
                        throw new Error('evalExpr missing expr');
                    }
                    const primary =
                        tablesByAbs.get(path.resolve(message.file as string)) ||
                        cache.getOrCreateExprTable(
                            message.file as string,
                            fileData,
                            plotFileDataToExprTable
                        );
                    const ctx = buildDashExprCtx({
                        primary,
                        tablesByAbs,
                        dashboardX: (message as { dashboardX?: string }).dashboardX,
                        params: (message as { params?: Record<string, number | string> }).params
                    });
                    result = capEvalExprResult(evalDashExpr(expr, ctx));
                    break;
                }
                case 'evalCheck': {
                    assertAllowed(message.file);
                    const widget = (message as { widget?: CheckLike }).widget;
                    if (!widget || typeof widget !== 'object') {
                        throw new Error('evalCheck missing widget');
                    }
                    const params = (message as { params?: Record<string, number | string> }).params || {};
                    const xName = (message as { dashboardX?: string }).dashboardX;
                    const wantFull = (message as { full?: boolean }).full === true;
                    const index = lazyIndexFor(cache, message.file as string);
                    if (!wantFull && index) {
                        const batch = await lazyDashBatchFor(cache, message.file as string, index);
                        const streamed = batch.checks.get(lazyCheckKey(widget))
                            ?? await streamCheckAsync(index, widget, xName, params);
                        if (streamed) {
                            result = streamed;
                            break;
                        }
                        const maxRows = new UserSettings().dashboardMaxTableRows;
                        result = {
                            preview: true,
                            previewRows: Math.min(maxRows > 0 ? maxRows : index.rowCount, index.rowCount),
                            totalRows: index.rowCount
                        };
                        break;
                    }
                    if (!wantFull) {
                        result = { preview: true };
                        break;
                    }
                    vscode.window.setStatusBarMessage(
                        `Dashboard: evaluating “${widget.label || 'check'}” on the full file…`,
                        8000
                    );
                    result = await evalDashboardCheckFull(
                        message.file as string,
                        widget,
                        allowedFiles,
                        xName,
                        params
                    );
                    break;
                }
                default:
                    throw new Error('Unknown dashboard request: ' + message.kind);
            }
            await panel.webview.postMessage({ command: 'dashResponse', requestId, ok: true, result });
        } catch (err) {
            const msg = isStringCapError(err)
                ? `Dashboard ${message.kind || 'data'} is too large to send to the webview ` +
                  `(exceeds the 512 MB JavaScript string limit). ` +
                  `Lower vsplotter.dashboard.maxTableRows or drop unused columns.`
                : (err instanceof Error ? err.message : String(err));
            try {
                await panel.webview.postMessage({ command: 'dashResponse', requestId, ok: false, error: msg });
            } catch {
                console.error('Dashboard response failed:', msg);
            }
        }
    }

    function dashboardAssetRoots(baseDir: string): string[] {
        return dashboardAssetSearchRoots(baseDir, context.extensionPath);
    }

    function readDashboardTemplateRaw(relOrAbs: string, baseDir: string): string | undefined {
        const resolved = resolveDashboardAssetPath(relOrAbs, dashboardAssetRoots(baseDir));
        if (!resolved) {
            console.warn('Dashboard template not found:', relOrAbs, '(searched under', dashboardAssetRoots(baseDir).join(', '), ')');
            return undefined;
        }
        try {
            return fs.readFileSync(resolved, 'utf-8');
        } catch (err) {
            console.warn('Dashboard template not readable:', resolved, err);
            return undefined;
        }
    }

    /** Read an HTML dashboard template and strip the embedded manifest for webview injection. */
    function readDashboardHtmlTemplate(
        relOrAbs: string,
        baseDir: string
    ): { raw: string; body: string; config: ReturnType<typeof parseEmbeddedDashboardManifest>['config'] } | undefined {
        const raw = readDashboardTemplateRaw(relOrAbs, baseDir);
        if (raw === undefined) {
            return undefined;
        }
        const { config, body } = parseEmbeddedDashboardManifest(raw);
        return { raw, body, config };
    }

    /** Resolve report.logo to a displayable src (http(s)/data URL, or small local file as data URL). */
    function resolveReportLogoSrc(logo: string | undefined, baseDir: string): string | undefined {
        if (!logo || typeof logo !== 'string') {
            return undefined;
        }
        if (/^(https?:|data:)/i.test(logo)) {
            return logo;
        }
        try {
            // Collapse `..` and resolve symlinks, then require the real file to sit under
            // the real workspace / baseDir / extension-media roots (a symlink inside an
            // allowed root must not escape to an arbitrary target).
            const resolved = path.resolve(path.isAbsolute(logo) ? logo : path.join(baseDir, logo));
            let candidate: string;
            try {
                candidate = fs.realpathSync(resolved);
            } catch {
                return undefined; // missing file or broken link
            }
            const roots: string[] = [];
            for (const root of [
                path.resolve(baseDir),
                ...(vscode.workspace.workspaceFolders || []).map(f => path.resolve(f.uri.fsPath)),
                path.resolve(context.extensionPath, 'media')
            ]) {
                try {
                    roots.push(fs.realpathSync(root));
                } catch {
                    // Nonexistent root cannot contain the file; skip it.
                }
            }
            if (!roots.some(root => isPathUnderRoot(candidate, root))) {
                return undefined;
            }
            const buf = fs.readFileSync(candidate);
            if (buf.length === 0 || buf.length > 256 * 1024) {
                return undefined;
            }
            const ext = path.extname(candidate).toLowerCase();
            const mime =
                ext === '.png'
                    ? 'image/png'
                    : ext === '.jpg' || ext === '.jpeg'
                      ? 'image/jpeg'
                      : ext === '.svg'
                        ? 'image/svg+xml'
                        : ext === '.gif'
                          ? 'image/gif'
                          : ext === '.webp'
                            ? 'image/webp'
                            : undefined;
            if (!mime) {
                return undefined;
            }
            return `data:${mime};base64,${buf.toString('base64')}`;
        } catch {
            return undefined;
        }
    }

    function buildDashboardPayload(
        def: DashboardDef,
        files: string[],
        baseDir: string,
        options?: {
            htmlBody?: string;
            hookBody?: string;
            paramValues?: Record<string, number | string>;
            /** Extra catalog entries for `<vsp-include dashboard="…">` (e.g. sample defs). */
            includeCatalog?: readonly DashboardDef[];
            htmlIncludes?: Record<string, unknown[]>;
            serializeHeavyWidgets?: boolean;
            previewRows?: number;
            previewNote?: string;
        }
    ) {
        const userSettings = new UserSettings();
        const trusted = vscode.workspace.isTrusted;
        let htmlBody = options?.htmlBody;
        if (htmlBody === undefined && def.html) {
            const loaded = readDashboardHtmlTemplate(def.html, baseDir);
            htmlBody = loaded?.body;
        }
        let htmlIncludes = options?.htmlIncludes;
        if (htmlBody !== undefined && htmlIncludes === undefined && /<vsp-include\b/i.test(htmlBody)) {
            const resolved = resolveHtmlBodyIncludes(htmlBody, baseDir, options?.includeCatalog);
            if (resolved.error) {
                throw new Error(resolved.error);
            }
            htmlBody = resolved.htmlBody;
            htmlIncludes = resolved.htmlIncludes;
        }
        if (htmlBody !== undefined && !trusted) {
            htmlBody = sanitizeHtmlForUntrusted(htmlBody);
        }
        // Prefer embedded hook source (re-open live) when the original path is missing.
        let hookSource = options?.hookBody;
        if (hookSource === undefined && def.hook) {
            hookSource = readDashboardTemplateRaw(def.hook, baseDir);
        }
        // Start from declared defaults, then overlay any caller-supplied values (re-open live).
        const paramValues = { ...paramDefaults(def.params), ...(options?.paramValues || {}) };
        const baselineFile = resolveBaselineFile(def.baseline, files);
        let report = def.report;
        if (report?.logo) {
            const logoSrc = resolveReportLogoSrc(report.logo, baseDir);
            if (logoSrc && logoSrc !== report.logo) {
                report = { ...report, logo: logoSrc };
            } else if (!logoSrc && !/^(https?:|data:)/i.test(report.logo)) {
                const { logo: _drop, ...rest } = report;
                report = Object.keys(rest).length ? (rest as typeof report) : undefined;
            }
        }
        return {
            name: def.name,
            title: def.title || def.name,
            mode: def.mode || 'per-file',
            match: typeof def.match === 'string' ? def.match : '',
            matchIgnoredBecause: def.ephemeral
                ? ''
                : (def.files && def.files.length ? 'files' : (def.glob ? 'glob' : '')),
            layout: def.layout || 'grid',
            columns: def.columns,
            x: def.x,
            files,
            widgets: def.widgets,
            html: htmlBody,
            htmlPath: def.html,
            htmlIncludes: htmlIncludes || undefined,
            hook: hookSource,
            hookPath: def.hook,
            report,
            baseline: def.baseline,
            baselineFile,
            params: def.params,
            paramValues,
            workspaceTrusted: trusted,
            maxPlotPoints: userSettings.dashboardMaxPlotPoints,
            liveRefreshEnabled: userSettings.liveRefreshEnabled,
            enumLegendShowIndex: userSettings.enumLegendShowIndex,
            interactiveExportSizeThresholdBytes: INTERACTIVE_EXPORT_SIZE_THRESHOLD_BYTES,
            toc: def.toc,
            serializeHeavyWidgets: !!options?.serializeHeavyWidgets,
            previewRows: options?.previewRows,
            previewNote: options?.previewNote,
            editor: dashboardEditorFlags(def)
        };
    }

    /**
     * Resolve `<vsp-include>` tags in an HTML dashboard body using the workspace
     * dashboard catalog (plus any extra sample defs).
     */
    function resolveHtmlBodyIncludes(
        htmlBody: string,
        baseDir: string,
        extraCatalog?: readonly DashboardDef[]
    ): {
        htmlBody: string;
        htmlIncludes: Record<string, unknown[]>;
        error?: string;
    } {
        const catalog = new Map<string, DashboardDef>();
        for (const d of plotTreeDataProvider.getDashboards()) {
            catalog.set(d.name, d);
        }
        if (extraCatalog) {
            for (const d of extraCatalog) {
                catalog.set(d.name, d);
            }
        }
        const result = extractAndResolveHtmlIncludes(
            htmlBody,
            catalog,
            dashboardAssetRoots(baseDir)
        );
        if (result.errors.length > 0) {
            return {
                htmlBody,
                htmlIncludes: {},
                error: 'Dashboard HTML include failed:\n' + result.errors.join('\n')
            };
        }
        return { htmlBody: result.body, htmlIncludes: result.htmlIncludes };
    }

    async function handleDashboardOpenInGrid(
        message: { file?: unknown; files?: unknown },
        allowedFiles: string[]
    ): Promise<void> {
        const allowed = new Set(allowedFiles.map(f => normalizePanelFilePath(f)));
        const openOne = (fp: string) => {
            if (!allowed.has(normalizePanelFilePath(fp))) {
                vscode.window.showWarningMessage(
                    'Open in Grid: file is not part of this dashboard: ' + path.basename(fp)
                );
                return Promise.resolve();
            }
            return vscode.commands.executeCommand('vsplotter.createAGGrid', vscode.Uri.file(fp));
        };

        if (typeof message.file === 'string') {
            await openOne(message.file);
            return;
        }
        if (!Array.isArray(message.files) || message.files.length === 0) {
            return;
        }
        const files = message.files.filter((f): f is string => typeof f === 'string');
        const allowedOnly = files.filter(f => allowed.has(normalizePanelFilePath(f)));
        if (allowedOnly.length === 0) {
            vscode.window.showWarningMessage('Open in Grid: no allowed dashboard files in the request.');
            return;
        }
        if (allowedOnly.length === 1) {
            await openOne(allowedOnly[0]);
            return;
        }
        const items = allowedOnly.map(f => ({ label: path.basename(f), description: f, file: f }));
        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: 'Select one or more files to open in a grid table',
            canPickMany: true,
            matchOnDescription: true
        });
        if (!picked || picked.length === 0) {
            return;
        }
        for (const p of picked) {
            await openOne(p.file);
        }
    }

    async function openDashboardPanel(
        def: DashboardDef,
        files: string[],
        baseDir: string,
        options?: {
            htmlBody?: string;
            hookBody?: string;
            paramValues?: Record<string, number | string>;
            includeCatalog?: readonly DashboardDef[];
            htmlIncludes?: Record<string, unknown[]>;
        }
    ): Promise<RegisteredDashboard | undefined> {
        let liveDef = def;
        let panelOptions = { ...options };
        let htmlBody = options?.htmlBody;
        if (htmlBody === undefined && liveDef.html) {
            htmlBody = readDashboardHtmlTemplate(liveDef.html, baseDir)?.body;
        }
        if (htmlBody && /<vsp-include\b/i.test(htmlBody)) {
            const resolved = resolveHtmlBodyIncludes(htmlBody, baseDir, options?.includeCatalog);
            if (resolved.error) {
                vscode.window.showErrorMessage(resolved.error);
                return undefined;
            }
            panelOptions = {
                ...options,
                htmlBody: resolved.htmlBody,
                htmlIncludes: resolved.htmlIncludes
            };
        }

        const userSettings = new UserSettings();
        const baselineFile = resolveBaselineFile(liveDef.baseline, files);
        let panelFiles = files.slice();
        let allowedRpcFiles = baselineFile ? [...panelFiles, baselineFile] : panelFiles.slice();

        // Size gate before any parse — same refuse/opt-in idea as oversized grids.
        const gate = await promptDashboardFullEvalGate(userSettings, {
            files: allowedRpcFiles,
            thresholdMb: userSettings.dashboardMaxFullEvalFileMb,
            lazySafe: dashboardDefIsLazySafe(liveDef),
            lazyThresholdMb: userSettings.lazyGridThresholdMb
        }, {
            lastChoice: readDashboardOversizeLastChoice(),
            persistLastChoice: choice => context.globalState.update(
                DASHBOARD_OVERSIZE_LAST_CHOICE_KEY,
                choice
            ),
            persistOversizeOpen: persistDashboardOversizeOpen
        });
        if (gate === undefined) {
            return undefined;
        }
        const loadMode: DashboardLoadMode =
            gate === 'lazy'
                ? {
                    lazy: true,
                    serializeHeavy: true,
                    previewNote: 'Dashboard: reading large CSV sources from an offset index'
                }
                : typeof gate === 'object'
                ? {
                    previewRows: gate.previewRows,
                    serializeHeavy: true,
                    previewNote:
                        `Dashboard: using first ${gate.previewRows.toLocaleString()} rows ` +
                        `(file ≥ ${userSettings.dashboardMaxFullEvalFileMb} MB)`
                }
                : {
                    // Full load still serializes heavy RPCs when any file is over the threshold.
                    serializeHeavy: allowedRpcFiles.some(
                        f =>
                            userSettings.dashboardMaxFullEvalFileMb > 0 &&
                            fileSizeMb(f) >= userSettings.dashboardMaxFullEvalFileMb
                    )
                };

        const panel = vscode.window.createWebviewPanel(
            'vsplotterDashboard',
            liveDef.title || liveDef.name,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                retainContextWhenHidden: userSettings.retainPlotContextWhenHidden
            }
        );
        panel.iconPath = {
            light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-dashboard-light.svg')),
            dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-dashboard-dark.svg'))
        };
        const mediaUri = panel.webview
            .asWebviewUri(vscode.Uri.file(path.join(context.extensionPath, 'media')))
            .toString();

        const postPayload = (sessionParams?: Record<string, number | string>) => {
            panel.webview.postMessage({
                command: 'createDashboard',
                data: buildDashboardPayload(liveDef, panelFiles, baseDir, {
                    ...panelOptions,
                    paramValues: sessionParams || panelOptions?.paramValues,
                    serializeHeavyWidgets: loadMode.serializeHeavy,
                    previewRows: loadMode.previewRows,
                    previewNote: loadMode.previewNote
                }),
                // Always merge prior in-session values over defaults (first load prev is {}).
                preserveParams: true
            });
        };

        // Column projection plan for plot-heavy JSON dashboards (full parse when needed).
        const parseCache = getDashboardParseCache(panel);
        setDashboardLoadMode(panel, parseCache, loadMode);
        setDashboardPlans(parseCache, liveDef, allowedRpcFiles);

        if (loadMode.previewNote) {
            vscode.window.setStatusBarMessage(loadMode.previewNote, 8000);
        }

        panel.onDidDispose(() => closeDashboardLazyIndexes(parseCache));

        // Multi-file dashboards: start parsing under a concurrency pool before RPC storms.
        if (!loadMode.lazy) {
            warmDashboardParseCache(panel, allowedRpcFiles);
        }

        const entry: RegisteredDashboard = {
            panel,
            files: panelFiles.slice(),
            def: { name: liveDef.name, title: liveDef.title, mode: liveDef.mode },
            reload: postPayload
        };
        if (!liveDef.ephemeral) {
            const configPath = getWorkspaceVsplotterConfigPath();
            if (configPath) {
                try {
                    const openedConfig = await readWorkspaceVsplotterConfig(configPath);
                    entry.openedConfigEntryJson = dashboardConfigEntryJson(openedConfig, liveDef.name);
                } catch {
                    entry.openedConfigEntryJson = undefined;
                }
            }
        }
        panelRegistry.registerDashboard(entry);
        lastActiveDashboardEntry = entry;
        liveRefreshService.onConfigurationOrPanelsChanged();
        panel.onDidDispose(() => {
            if (lastActiveDashboardEntry === entry) {
                lastActiveDashboardEntry = undefined;
            }
            if (entry.layoutDirty) {
                vscode.window.showInformationMessage('Dashboard layout changes were discarded');
            }
            liveRefreshService.onConfigurationOrPanelsChanged();
        });
        panel.onDidChangeViewState(() => {
            if (panel.active) {
                lastActiveDashboardEntry = entry;
            }
        });

        let estimateResolver: ((n: number) => void) | undefined;

        /** After a saved match change, reopen workspace files when match is the selector. */
        async function reloadFilesForSavedMatch(matchBefore: string | undefined, snapshot: string): Promise<void> {
            let saved: { match?: unknown; files?: unknown; glob?: unknown };
            try {
                saved = JSON.parse(snapshot) as { match?: unknown; files?: unknown; glob?: unknown };
            } catch {
                return;
            }
            const match = typeof saved.match === 'string' ? saved.match : '';
            if (match === (matchBefore || '')) {
                return;
            }
            const explicitFiles = Array.isArray(saved.files) && saved.files.length > 0;
            if (explicitFiles || typeof saved.glob === 'string') {
                return;
            }
            if (!match) {
                vscode.window.showWarningMessage(
                    'Match was cleared. This dashboard is still showing the files it opened with.'
                );
                return;
            }
            const nextFiles = await resolveDashboardFiles({
                ...liveDef,
                match,
                files: undefined,
                glob: undefined
            });
            if (!nextFiles.length) {
                vscode.window.showWarningMessage(
                    'Saved match did not find any workspace files. This dashboard is still showing the files it opened with.'
                );
                return;
            }
            const norm = (list: string[]) => list.map(f => normalizePanelFilePath(f)).sort().join('\n');
            if (norm(panelFiles) === norm(nextFiles)) {
                return;
            }
            panelFiles = nextFiles;
            const baseline = resolveBaselineFile(liveDef.baseline, panelFiles);
            allowedRpcFiles = baseline ? [...panelFiles, baseline] : panelFiles.slice();
            entry.files = panelFiles.slice();
            getDashboardParseCache(panel).clear();
            closeDashboardLazyIndexes(parseCache);
            setDashboardPlans(parseCache, liveDef, allowedRpcFiles);
            if (!loadMode.lazy) {
                warmDashboardParseCache(panel, allowedRpcFiles);
            }
            postPayload();
            vscode.window.setStatusBarMessage(
                `Dashboard match updated · ${nextFiles.length} file${nextFiles.length === 1 ? '' : 's'}`,
                4000
            );
        }

        /**
         * Re-read the workspace dashboard definition (widgets, HTML, hook) so Refresh
         * picks up Edit Dashboard Settings and hand-edited JSON. Ephemeral samples
         * stay as opened. An unsaved Edit-layout draft still wins in the webview.
         */
        async function refreshLiveDefFromWorkspace(): Promise<void> {
            if (liveDef.ephemeral) {
                return;
            }
            const name = liveDef.name;
            try {
                await plotTreeDataProvider.reloadAutoPlotConfigs(vscode);
            } catch (err) {
                console.warn('Dashboard refresh: could not reload workspace config', err);
            }
            const fresh = plotTreeDataProvider.getDashboards().find(d => d.name === name);
            if (!fresh) {
                return;
            }
            const resolved = resolveHtmlDashboardDef(fresh, baseDir);
            liveDef = JSON.parse(JSON.stringify(resolved.def)) as DashboardDef;
            const nextOpts: typeof panelOptions = { ...panelOptions };
            delete nextOpts.hookBody;
            delete nextOpts.htmlBody;
            delete nextOpts.htmlIncludes;
            let body = resolved.htmlBody;
            if (body === undefined && liveDef.html) {
                body = readDashboardHtmlTemplate(liveDef.html, baseDir)?.body;
            }
            if (body !== undefined) {
                if (/<vsp-include\b/i.test(body)) {
                    const inc = resolveHtmlBodyIncludes(body, baseDir, nextOpts.includeCatalog);
                    if (!inc.error) {
                        nextOpts.htmlBody = inc.htmlBody;
                        nextOpts.htmlIncludes = inc.htmlIncludes;
                    }
                } else {
                    nextOpts.htmlBody = body;
                }
            }
            panelOptions = nextOpts;
            if (entry.def) {
                entry.def.name = liveDef.name;
                entry.def.title = liveDef.title;
                entry.def.mode = liveDef.mode;
            }
            panel.title = liveDef.title || liveDef.name;
            setDashboardPlans(parseCache, liveDef, allowedRpcFiles);
            const configPath = getWorkspaceVsplotterConfigPath();
            if (configPath) {
                try {
                    const openedConfig = await readWorkspaceVsplotterConfig(configPath);
                    entry.openedConfigEntryJson = dashboardConfigEntryJson(openedConfig, liveDef.name);
                } catch {
                    entry.openedConfigEntryJson = undefined;
                }
            }
        }

        panel.webview.onDidReceiveMessage(async message => {
            if (message.command === 'initComplete') {
                postPayload();
                return;
            }
            if (message.command === 'dashRequest') {
                await handleDashboardRequest(panel, message, allowedRpcFiles);
                return;
            }
            if (message.command === 'openInGrid') {
                await handleDashboardOpenInGrid(message, allowedRpcFiles);
                return;
            }
            if (message.command === 'exportEstimate') {
                if (estimateResolver) {
                    const n =
                        typeof message.estimatedInteractiveBytes === 'number'
                            ? message.estimatedInteractiveBytes
                            : 0;
                    const resolve = estimateResolver;
                    estimateResolver = undefined;
                    resolve(n);
                }
                return;
            }
            if (message.command === 'requestExportScope' || message.command === 'requestExportOptions') {
                await promptAndExportDashboard(entry, {
                    estimatedInteractiveBytes:
                        typeof message.estimatedInteractiveBytes === 'number'
                            ? message.estimatedInteractiveBytes
                            : undefined
                });
                return;
            }
            if (message.command === 'exportDashboardHtml') {
                const outputPath =
                    typeof message.outputPath === 'string'
                        ? message.outputPath
                        : entry.pendingExportOutputPath;
                entry.pendingExportOutputPath = undefined;
                await saveExportedDashboardHtml(message, outputPath);
                return;
            }
            if (message.command === 'exportDashboardInteractive') {
                const outputPath =
                    typeof message.outputPath === 'string'
                        ? message.outputPath
                        : entry.pendingExportOutputPath;
                entry.pendingExportOutputPath = undefined;
                await saveInteractiveExportedDashboard(message, outputPath);
                return;
            }
            if (message.command === 'renderComplete') {
                if (entry.pendingExportScope !== undefined) {
                    const scope = entry.pendingExportScope;
                    const format = entry.pendingExportFormat;
                    const outputPath = entry.pendingExportOutputPath;
                    entry.pendingExportScope = undefined;
                    entry.pendingExportFormat = undefined;
                    entry.panel.webview.postMessage({
                        command: 'exportDashboard',
                        scope,
                        format,
                        outputPath
                    });
                }
                return;
            }
            if (message.command === 'saveDashboardParams') {
                await saveDashboardParamValues(liveDef, message.params);
                return;
            }
            if (message.command === 'dashboardEditDirty') {
                entry.layoutDirty = message.dirty === true;
                return;
            }
            if (message.command === 'confirmDiscardLayout') {
                const choice = await vscode.window.showWarningMessage(
                    'This dashboard has unsaved layout changes.',
                    { modal: true },
                    'Save',
                    'Discard'
                );
                panel.webview.postMessage({
                    command: 'confirmDiscardLayoutResult',
                    choice: choice === 'Save' ? 'save' : choice === 'Discard' ? 'discard' : 'cancel'
                });
                return;
            }
            if (message.command === 'inspectorProbeResult') {
                const wait = entry.inspectorProbeWait;
                entry.inspectorProbeWait = undefined;
                wait?.(message);
                return;
            }
            if (message.command === 'saveDashboardLayout') {
                const matchBefore = liveDef.match;
                const snapshot = await saveDashboardLayoutDraft(liveDef, message, files, (next) => {
                    liveDef = next;
                    if (entry.def) {
                        entry.def.name = next.name;
                        entry.def.title = next.title;
                        entry.def.mode = next.mode;
                    }
                    panel.title = next.title || next.name;
                    setDashboardPlans(parseCache, liveDef, allowedRpcFiles);
                    panel.webview.postMessage({
                        command: 'dashboardLayoutSaved',
                        ok: true,
                        name: next.name,
                        title: next.title || next.name,
                        match: next.match || '',
                        mode: next.mode || 'per-file',
                        saveSeq: message.saveSeq,
                        widgets: next.widgets,
                        ephemeral: false
                    });
                }, entry.openedConfigEntryJson);
                if (snapshot !== undefined) {
                    entry.openedConfigEntryJson = snapshot;
                    await reloadFilesForSavedMatch(matchBefore, snapshot);
                }
                return;
            }
            if (message.command === 'saveDashboardLayoutAs') {
                const matchBefore = liveDef.match;
                const snapshot = await saveDashboardLayoutAs(liveDef, message, files, (next) => {
                    liveDef = next;
                    if (entry.def) {
                        entry.def.name = next.name;
                        entry.def.title = next.title;
                        entry.def.mode = next.mode;
                    }
                    panel.title = next.title || next.name;
                    setDashboardPlans(parseCache, liveDef, allowedRpcFiles);
                    panel.webview.postMessage({
                        command: 'dashboardLayoutSaved',
                        ok: true,
                        name: next.name,
                        title: next.title || next.name,
                        match: next.match || '',
                        mode: next.mode || 'per-file',
                        saveSeq: message.saveSeq,
                        widgets: next.widgets,
                        ephemeral: false
                    });
                });
                if (snapshot !== undefined) {
                    entry.openedConfigEntryJson = snapshot;
                    await reloadFilesForSavedMatch(matchBefore, snapshot);
                }
                return;
            }
            if (message.command === 'setDashboardLiveRefresh') {
                entry.liveRefreshEnabled = message.enabled === true;
                liveRefreshService.onConfigurationOrPanelsChanged();
                return;
            }
            if (message.command === 'reloadDashboard') {
                // Preserve in-session param values across Refresh (webview also merges).
                await refreshLiveDefFromWorkspace();
                getDashboardParseCache(panel).clear();
                closeDashboardLazyIndexes(parseCache);
                if (!loadMode.lazy) {
                    warmDashboardParseCache(panel, allowedRpcFiles);
                }
                const session =
                    message.params && typeof message.params === 'object' && !Array.isArray(message.params)
                        ? (message.params as Record<string, number | string>)
                        : undefined;
                postPayload(session);
                return;
            }
        });

        entry.requestExportEstimate = () =>
            new Promise<number>(resolve => {
                if (estimateResolver) {
                    estimateResolver(0);
                }
                const timer = setTimeout(() => {
                    if (estimateResolver) {
                        estimateResolver = undefined;
                        resolve(0);
                    }
                }, 2500);
                estimateResolver = (n: number) => {
                    clearTimeout(timer);
                    resolve(n);
                };
                panel.webview.postMessage({ command: 'provideExportEstimate' });
            });

        const htmlFilePath = path.join(context.extensionPath, 'media', 'dashboard.html');
        panel.webview.html = getWebviewContentFromFile(mediaUri, htmlFilePath, {
            CSP_SOURCE: panel.webview.cspSource
        });
        return entry;
    }

    /**
     * Persist edited parameter values back into `__dashboards__[name].params[].default`
     * so they survive a reload. When the JSON entry has no `params` array (HTML-manifest
     * params only), copy declarations from the live def onto the entry first.
     */
    async function saveDashboardParamValues(
        def: DashboardDef,
        values: unknown
    ): Promise<void> {
        if (!values || typeof values !== 'object' || Array.isArray(values)) {
            vscode.window.showWarningMessage('Save params: no parameter values to save.');
            return;
        }
        const configPath = getWorkspaceVsplotterConfigPath();
        if (!configPath) {
            vscode.window.showWarningMessage(
                'Save params requires an open workspace with `.vscode/vsplotter.json`.'
            );
            return;
        }
        const valueMap = values as Record<string, unknown>;
        const config = await readWorkspaceVsplotterConfig(configPath);
        const dashboardsRaw = config[VS_DASHBOARDS_CONFIG_KEY];
        if (!dashboardsRaw || typeof dashboardsRaw !== 'object' || Array.isArray(dashboardsRaw)) {
            vscode.window.showWarningMessage(
                `Save params: dashboard "${def.name}" is not registered under __dashboards__.`
            );
            return;
        }
        const dashboards = dashboardsRaw as Record<string, unknown>;
        let entry = dashboards[def.name];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            vscode.window.showWarningMessage(
                `Save params: no __dashboards__ entry named "${def.name}".`
            );
            return;
        }
        const entryObj = entry as Record<string, unknown>;
        let params = entryObj.params;
        if (!Array.isArray(params)) {
            if (Array.isArray(def.params) && def.params.length > 0) {
                // HTML-manifest (or merged) params: copy onto the JSON entry on first save.
                entryObj.params = JSON.parse(JSON.stringify(def.params));
                params = entryObj.params;
            } else {
                vscode.window.showWarningMessage(
                    `Save params: dashboard "${def.name}" has no params to update.`
                );
                return;
            }
        }
        let changed = false;
        for (const p of params as unknown[]) {
            if (p && typeof p === 'object' && typeof (p as { name?: unknown }).name === 'string') {
                const name = (p as { name: string }).name;
                if (Object.prototype.hasOwnProperty.call(valueMap, name)) {
                    const v = valueMap[name];
                    if (typeof v === 'number' || typeof v === 'string') {
                        (p as Record<string, unknown>).default = v;
                        changed = true;
                    }
                }
            }
        }
        if (changed) {
            await writeWorkspaceVsplotterConfigAndReload(configPath, config);
            vscode.window.setStatusBarMessage(`Saved params for dashboard "${def.name}"`, 4000);
        } else {
            vscode.window.showInformationMessage('Save params: no matching parameter values changed.');
        }
    }

    async function saveDashboardLayoutDraft(
        def: DashboardDef,
        message: {
            name?: string;
            widgets?: unknown;
            columns?: unknown;
            layout?: unknown;
            x?: unknown;
            title?: unknown;
            match?: unknown;
            mode?: unknown;
            saveSeq?: unknown;
        },
        files: string[],
        onSaved: (next: DashboardDef) => void,
        openedConfigEntryJson?: string
    ): Promise<string | undefined> {
        const blocked = layoutSaveBlockedReason(def);
        if (blocked) {
            vscode.window.showWarningMessage(`Save layout: ${blocked}`);
            return undefined;
        }
        const configPath = getWorkspaceVsplotterConfigPath();
        const config = configPath ? await readWorkspaceVsplotterConfig(configPath) : {};
        if (shouldSaveLayoutAs(def, config)) {
            return saveDashboardLayoutAs(def, message, files, onSaved);
        }
        const parsed = layoutDraftFromMessage(message);
        if (!parsed.draft) {
            vscode.window.showWarningMessage(`Save layout: ${parsed.error || 'widgets are invalid.'}`);
            return undefined;
        }
        if (!configPath) {
            vscode.window.showWarningMessage(
                'Save layout requires an open workspace with `.vscode/vsplotter.json`.'
            );
            return undefined;
        }
        const name = def.name;
        if (!dashboardEntryUnchanged(openedConfigEntryJson, config, name)) {
            vscode.window.showWarningMessage(
                'Save layout: .vscode/vsplotter.json changed since this dashboard was opened. Reload it before saving.'
            );
            return undefined;
        }
        const draft = pruneHostFilledLayoutFields(def, parsed.draft);
        const result = applyLayoutDraftToConfig(config, name, draft);
        if (!result.ok) {
            vscode.window.showWarningMessage(`Save layout: ${result.reason}`);
            return undefined;
        }
        await writeWorkspaceVsplotterConfigAndReload(configPath, result.config);
        const savedWidgets = (
            (result.config[VS_DASHBOARDS_CONFIG_KEY] as Record<string, { widgets?: DashboardDef['widgets'] }>)[name]
        ).widgets || draft.widgets;
        const savedTitle = draft.title !== undefined ? (draft.title.trim() || undefined) : def.title;
        const savedMatch = draft.match === null || draft.match === ''
            ? undefined
            : (draft.match !== undefined ? draft.match : def.match);
        onSaved({
            ...def,
            name,
            widgets: savedWidgets,
            columns: draft.columns ?? def.columns,
            layout: draft.layout ?? def.layout,
            x: draft.x ?? def.x,
            title: savedTitle,
            match: savedMatch,
            mode: draft.mode ?? def.mode,
            ephemeral: false
        });
        vscode.window.setStatusBarMessage(`Saved layout for dashboard "${name}"`, 4000);
        return dashboardConfigEntryJson(result.config, name);
    }

    async function saveDashboardLayoutAs(
        def: DashboardDef,
        message: {
            suggestedName?: string;
            name?: string;
            widgets?: unknown;
            columns?: unknown;
            layout?: unknown;
            x?: unknown;
            title?: unknown;
            titleEdited?: unknown;
            match?: unknown;
            mode?: unknown;
            def?: unknown;
            saveSeq?: unknown;
        },
        files: string[],
        onSaved: (next: DashboardDef) => void
    ): Promise<string | undefined> {
        const blocked = layoutSaveBlockedReason(def);
        if (blocked) {
            vscode.window.showWarningMessage(`Save as: ${blocked}`);
            return undefined;
        }
        const configPath = getWorkspaceVsplotterConfigPath();
        if (!configPath) {
            vscode.window.showWarningMessage(
                'Save as requires an open workspace with `.vscode/vsplotter.json`.'
            );
            return undefined;
        }
        const parsed = layoutDraftFromMessage(
            Array.isArray(message.widgets) ? message : { ...message, widgets: def.widgets }
        );
        if (!parsed.draft) {
            vscode.window.showWarningMessage(`Save as: ${parsed.error || 'widgets are invalid.'}`);
            return undefined;
        }
        const draft = parsed.draft;
        const filePath = files[0] || '';
        const suggested =
            (typeof message.suggestedName === 'string' && message.suggestedName.trim()) ||
            def.name ||
            (filePath ? `Quick stats · ${path.basename(filePath)}` : 'Dashboard');
        const existing = await readWorkspaceVsplotterConfig(configPath);
        const nameInput = await vscode.window.showInputBox({
            prompt: 'Workspace dashboard name',
            value: suggested,
            ignoreFocusOut: true,
            validateInput: (value) => {
                const trimmed = value.trim();
                if (!trimmed) {
                    return 'Dashboard name is required';
                }
                if (workspaceHasDashboardEntry(existing, trimmed)) {
                    return `A dashboard named "${trimmed}" already exists`;
                }
                return undefined;
            }
        });
        if (nameInput === undefined) {
            return undefined;
        }
        const name = nameInput.trim();
        if (!name) {
            vscode.window.showWarningMessage('Save as: dashboard name is required.');
            return undefined;
        }
        const config = await readWorkspaceVsplotterConfig(configPath);
        if (workspaceHasDashboardEntry(config, name)) {
            vscode.window.showWarningMessage(
                `Save as: a dashboard named "${name}" already exists.`
            );
            return undefined;
        }
        const titleEdited = message.titleEdited === true;
        const chosenTitle = titleEdited
            ? ((typeof message.title === 'string' && message.title.trim()) || name)
            : name;
        const draftedMatch = typeof draft.match === 'string' ? draft.match.trim() : undefined;
        const persistable = dashboardDefForSaveAs(
            {
                ...def,
                name,
                title: chosenTitle,
                widgets: draft.widgets,
                columns: draft.columns ?? def.columns,
                layout: draft.layout ?? def.layout,
                x: draft.x ?? def.x,
                mode: draft.mode ?? def.mode,
                match: draftedMatch === undefined ? def.match : (draftedMatch || undefined)
            },
            filePath || (def.files && def.files[0]) || name
        );
        persistable.name = name;
        persistable.title = chosenTitle;
        const inserted = insertDashboardConfigEntry(config, name, persistable);
        if (!inserted.ok) {
            vscode.window.showWarningMessage(`Save as: ${inserted.reason}`);
            return undefined;
        }
        await writeWorkspaceVsplotterConfigAndReload(configPath, inserted.config);
        onSaved({ ...persistable, name, title: chosenTitle, ephemeral: false });
        vscode.window.setStatusBarMessage(`Saved dashboard "${name}"`, 4000);
        return dashboardConfigEntryJson(inserted.config, name);
    }

    async function promptAndExportDashboard(
        entry: RegisteredDashboard,
        options?: {
            estimatedInteractiveBytes?: number;
            format?: 'interactive' | 'static';
        }
    ): Promise<void> {
        let estimated =
            typeof options?.estimatedInteractiveBytes === 'number'
                ? options.estimatedInteractiveBytes
                : undefined;
        // Command palette / host paths without a toolbar estimate: ask the webview.
        if (estimated === undefined && !options?.format) {
            if (entry.requestExportEstimate) {
                estimated = await entry.requestExportEstimate();
            }
        }
        if (estimated === undefined) {
            estimated = 0;
        }
        const overThreshold = estimated > INTERACTIVE_EXPORT_SIZE_THRESHOLD_BYTES;
        const sizeLabel = formatExportByteSize(estimated);

        let format: 'interactive' | 'static' | undefined = options?.format;
        if (!format) {
            const interactiveDesc = overThreshold
                ? `~${sizeLabel} — large; static is recommended`
                : estimated > 0
                  ? `~${sizeLabel} — zoomable charts + filterable tables`
                  : 'Zoomable charts + filterable tables';
            const staticDesc = overThreshold
                ? `Charts as images (recommended for ~${sizeLabel} interactive)`
                : 'Charts as images — best for print/PDF fidelity';
            const picks = [
                {
                    label: 'Interactive HTML',
                    description: interactiveDesc,
                    format: 'interactive' as const
                },
                {
                    label: 'Static (print/PDF)',
                    description: staticDesc,
                    format: 'static' as const
                }
            ];
            // Size-aware default: interactive when reasonable, else static.
            const ordered = overThreshold ? [picks[1], picks[0]] : picks;
            const formatPick = await vscode.window.showQuickPick(ordered, {
                placeHolder: overThreshold
                    ? `Export format (interactive ~${sizeLabel} exceeds threshold)`
                    : 'Export format'
            });
            if (!formatPick) {
                return;
            }
            format = formatPick.format;
            if (format === 'interactive' && overThreshold) {
                const confirm = await vscode.window.showWarningMessage(
                    `Interactive export is large (~${sizeLabel}). Continue anyway?`,
                    { modal: true },
                    'Continue'
                );
                if (confirm !== 'Continue') {
                    return;
                }
            }
        }

        const mode = entry.def?.mode || 'per-file';
        const needsScope =
            (mode === 'per-file' || mode === 'both') && entry.files.length > 1;
        let scope: 'current' | 'all' = 'current';
        if (needsScope) {
            const pick = await vscode.window.showQuickPick(
                [
                    {
                        label: 'Current file',
                        description: 'Export the currently visible file section',
                        scope: 'current' as const
                    },
                    {
                        label: 'All files',
                        description: 'Export every matched file (one section each)',
                        scope: 'all' as const
                    }
                ],
                { placeHolder: 'What should the export include?' }
            );
            if (!pick) {
                return;
            }
            scope = pick.scope;
        }
        entry.panel.webview.postMessage({ command: 'exportDashboard', scope, format });
    }

    async function saveInteractiveExportedDashboard(
        message: {
            bodyHtml?: string;
            css?: string;
            payloadJson?: string;
            suggestedName?: string;
            title?: string;
            metaLine?: string;
            reportMetaHtml?: string;
            verdictHtml?: string;
            manifest?: {
                version?: number;
                mode?: 'interactive' | 'static';
                def?: unknown;
                files?: string[];
                params?: Record<string, number | string>;
                htmlBody?: string;
                hookBody?: string;
            };
            outputPath?: string;
        },
        outputPath?: string
    ): Promise<void> {
        try {
            if (!message.bodyHtml || typeof message.bodyHtml !== 'string') {
                vscode.window.showErrorMessage('Interactive dashboard export produced no HTML body.');
                return;
            }
            if (!message.payloadJson || typeof message.payloadJson !== 'string') {
                vscode.window.showErrorMessage('Interactive dashboard export produced no data payload.');
                return;
            }
            const mediaRoot = path.join(context.extensionPath, 'media');
            const [uPlotJs, uPlotCss, runtimeJs, decorJs, axisFormatJs, scaleRangeJs, printCss] = await Promise.all([
                fs.promises.readFile(path.join(mediaRoot, 'lib', 'uPlot.iife.min.js'), 'utf8'),
                fs.promises.readFile(path.join(mediaRoot, 'lib', 'uPlot.min.css'), 'utf8'),
                fs.promises.readFile(path.join(mediaRoot, 'export-runtime.js'), 'utf8'),
                fs.promises.readFile(path.join(mediaRoot, 'plot-decor.js'), 'utf8'),
                fs.promises.readFile(path.join(mediaRoot, 'plot-axis-format.js'), 'utf8'),
                fs.promises.readFile(path.join(mediaRoot, 'plot-scale-range.js'), 'utf8'),
                fs.promises.readFile(path.join(mediaRoot, DASHBOARD_PRINT_CSS_FILENAME), 'utf8')
            ]);
            const manifestDef = message.manifest?.def as any;
            const trusted = vscode.workspace.isTrusted;
            const bodyHtml = trusted ? message.bodyHtml : sanitizeHtmlForUntrusted(message.bodyHtml);
            const reportMetaHtml =
                typeof message.reportMetaHtml === 'string'
                    ? trusted
                        ? message.reportMetaHtml
                        : sanitizeHtmlForUntrusted(message.reportMetaHtml)
                    : undefined;
            const verdictHtml =
                typeof message.verdictHtml === 'string'
                    ? trusted
                        ? message.verdictHtml
                        : sanitizeHtmlForUntrusted(message.verdictHtml)
                    : undefined;
            const htmlBody =
                typeof message.manifest?.htmlBody === 'string'
                    ? sanitizeHtmlForUntrusted(message.manifest.htmlBody)
                    : undefined;
            const hookBody =
                typeof message.manifest?.hookBody === 'string' && message.manifest.hookBody.length > 0
                    ? message.manifest.hookBody
                    : undefined;
            const html = assembleInteractiveExportHtml({
                title: message.title || manifestDef?.title || manifestDef?.name || 'Dashboard',
                bodyHtml,
                css: typeof message.css === 'string' ? message.css : '',
                payloadJson: message.payloadJson,
                manifest: {
                    version: 2,
                    mode: 'interactive',
                    def: manifestDef || { name: 'Dashboard', mode: 'per-file', widgets: [] },
                    files: message.manifest?.files,
                    params: message.manifest?.params,
                    htmlBody,
                    hookBody
                },
                uPlotJs,
                uPlotCss,
                runtimeJs,
                decorJs,
                axisFormatJs,
                scaleRangeJs,
                printCss,
                metaLine: message.metaLine,
                reportMetaHtml,
                verdictHtml
            });
            await saveExportedDashboardHtml(
                { html, suggestedName: message.suggestedName || 'dashboard.html' },
                outputPath || message.outputPath
            );
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            vscode.window.showErrorMessage('Failed to assemble interactive export: ' + msg);
        }
    }

    async function saveExportedDashboardHtml(
        message: {
            html?: string;
            suggestedName?: string;
        },
        outputPath?: string
    ): Promise<void> {
        try {
            const html = message.html;
            if (!html || typeof html !== 'string') {
                vscode.window.showErrorMessage('Dashboard export produced no HTML.');
                return;
            }
            let saveUri: vscode.Uri | undefined;
            if (outputPath) {
                // Programmatic export: skip the dialog and write to the requested path.
                const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                const resolved = path.isAbsolute(outputPath)
                    ? outputPath
                    : path.join(workspaceRoot || process.cwd(), outputPath);
                try {
                    fs.mkdirSync(path.dirname(resolved), { recursive: true });
                } catch {
                    // directory may already exist
                }
                saveUri = vscode.Uri.file(resolved);
                // Atomic rename so pollers (GUI regression) never read a truncated file.
                const tmpPath = `${resolved}.${process.pid}.tmp`;
                fs.writeFileSync(tmpPath, html, 'utf8');
                try {
                    fs.renameSync(tmpPath, resolved);
                } catch {
                    try {
                        fs.unlinkSync(resolved);
                    } catch {
                        // destination may not exist
                    }
                    fs.renameSync(tmpPath, resolved);
                }
                vscode.window.showInformationMessage(
                    `Dashboard exported to ${path.basename(saveUri.fsPath)}.`
                );
                return;
            }
            const suggested = (message.suggestedName || 'dashboard').replace(/[^\w.\-]+/g, '_');
            const defaultName = suggested.toLowerCase().endsWith('.html') ? suggested : `${suggested}.html`;
            saveUri = await vscode.window.showSaveDialog({
                defaultUri: vscode.Uri.file(defaultName),
                filters: { HTML: ['html'] }
            });
            if (!saveUri) {
                return;
            }
            await vscode.workspace.fs.writeFile(saveUri, Buffer.from(html, 'utf8'));
            const choice = await vscode.window.showInformationMessage(
                `Dashboard exported to ${path.basename(saveUri.fsPath)}. Open in a browser and use Print → Save as PDF for a PDF.`,
                'Open in Browser'
            );
            if (choice === 'Open in Browser') {
                await vscode.env.openExternal(saveUri);
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Error exporting dashboard: ${errorMessage}`);
        }
    }

    async function selectDashboardFiles(def: DashboardDef, folderFilter?: string): Promise<string[]> {
        let files: string[] = [];
        if (def.glob) {
            const uris = await vscode.workspace.findFiles(def.glob);
            files = uris.map(u => u.fsPath);
        } else if (def.match) {
            const all = await getWorkspaceFilenames();
            try {
                const re = new RegExp(def.match);
                files = all.filter(f => re.test(f.replace(/\\/g, '/')));
            } catch (err) {
                console.warn(`Invalid dashboard match regex "${def.match}":`, err);
                vscode.window.showWarningMessage(
                    `Dashboard match pattern is not a valid regular expression: ${def.match}`
                );
                files = [];
            }
        }
        if (folderFilter) {
            files = files.filter(f => pathIsUnderOrEqual(f, folderFilter));
        }
        return files.sort();
    }

    /** True when `filePath` is `folder` or a descendant (separator-bounded; avoids `/ws/data` matching `/ws/data2`). */
    function pathIsUnderOrEqual(filePath: string, folder: string): boolean {
        const f = normalizePanelFilePath(filePath);
        const dir = normalizePanelFilePath(folder);
        if (f === dir) {
            return true;
        }
        const prefix = dir.endsWith(path.sep) ? dir : dir + path.sep;
        return f.startsWith(prefix);
    }

    /** Bundled Format Demo sources under media/data/format-demo (parquet + vspexample). */
    function resolveFormatDemoBundledFiles(): string[] {
        const demoDir = path.join(context.extensionPath, 'media', 'data', 'format-demo');
        return ['run.parquet', 'run.vspexample']
            .map(name => path.join(demoDir, name))
            .filter(f => {
                try {
                    return fs.existsSync(f) && fs.statSync(f).isFile();
                } catch {
                    return false;
                }
            });
    }

    /**
     * Resolve source files for a dashboard: explicit `files` (with `{{EXTENSION}}`) →
     * match/glob → Format Demo bundled fallback → empty (caller shows picker).
     */
    async function resolveDashboardFiles(
        def: DashboardDef,
        folderFilter?: string
    ): Promise<string[]> {
        const seen = new Set<string>();
        const out: string[] = [];
        const pushUnique = (files: string[]) => {
            for (const f of files) {
                const key = path.normalize(path.resolve(f));
                if (seen.has(key)) {
                    continue;
                }
                seen.add(key);
                out.push(f);
            }
        };

        if (def.files && def.files.length > 0) {
            const expanded = substituteExtensionPaths(def.files, context.extensionPath);
            pushUnique(expanded.filter(f => {
                try {
                    return fs.existsSync(f) && fs.statSync(f).isFile();
                } catch {
                    return false;
                }
            }));
        }

        const isFormatDemo =
            typeof def.match === 'string' && /format-demo/i.test(def.match);
        // Match/glob when no explicit files resolved, or always for Format Demo so
        // workspace copies of run.parquet / run.vspexample are included too.
        if (out.length === 0 || isFormatDemo) {
            pushUnique(await selectDashboardFiles(def, folderFilter));
        }

        if (out.length === 0 && isFormatDemo) {
            pushUnique(resolveFormatDemoBundledFiles());
        }

        if (folderFilter && out.length > 0) {
            return out.filter(f => pathIsUnderOrEqual(f, folderFilter)).sort();
        }
        return out.sort();
    }

    /** Merge a JSON dashboard def with an HTML template's embedded manifest (when present). */
    function resolveHtmlDashboardDef(
        def: DashboardDef,
        baseDir: string
    ): { def: DashboardDef; htmlBody?: string } {
        if (!def.html) {
            return { def };
        }
        const absHtml = resolveDashboardAssetPath(def.html, dashboardAssetRoots(baseDir));
        if (!absHtml) {
            return { def };
        }
        const loaded = readDashboardHtmlTemplate(absHtml, baseDir);
        if (!loaded) {
            return { def };
        }
        return {
            // Keep an absolute html path so later reads (export/live reopen) do not depend on baseDir.
            def: mergeDashboardDef({ ...def, html: absHtml }, loaded.config),
            htmlBody: loaded.body
        };
    }

    /** Recursively list dashboard data files under a directory (effective extensions). */
    function listDashboardDataFilesUnder(dir: string): string[] {
        const out: string[] = [];
        const exts = new Set(getEffectiveFileExtensions().map(e => e.toLowerCase()));
        const registry = getFormatRegistry();
        const walk = (d: string) => {
            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(d, { withFileTypes: true });
            } catch {
                return;
            }
            for (const ent of entries) {
                if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'out' || ent.name === '.vsplotter') {
                    continue;
                }
                const p = path.join(d, ent.name);
                if (ent.isDirectory()) {
                    walk(p);
                } else {
                    const ext = path.extname(ent.name).toLowerCase();
                    if (exts.has(ext) && !registry?.isRecordedOutput(p)) {
                        out.push(p);
                    }
                }
            }
        };
        walk(dir);
        return out.sort();
    }

    /**
     * Pick a folder (native dialog), then multi-select data files under it via QuickPick.
     * Used when the workspace has no data files, or via Browse… — avoids the native
     * multi-file open dialog, which often cannot multi-select in remote/simple UI.
     */
    async function promptDashboardFilesFromFolder(): Promise<string[] | undefined> {
        const folders = await vscode.window.showOpenDialog({
            canSelectMany: false,
            canSelectFiles: false,
            canSelectFolders: true,
            openLabel: 'Scan folder'
        });
        if (!folders || folders.length === 0) {
            return undefined;
        }
        const found = listDashboardDataFilesUnder(folders[0].fsPath);
        if (found.length === 0) {
            vscode.window.showWarningMessage('No CSV/TSV/JSON files found in that folder.');
            return undefined;
        }
        if (found.length === 1) {
            return found;
        }
        const items = found.map(filename => ({
            label: path.basename(filename),
            description: filename,
            filename
        }));
        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: 'Select one or more files for this dashboard',
            canPickMany: true,
            matchOnDescription: true
        });
        if (!picked || picked.length === 0) {
            return undefined;
        }
        return picked.map(p => p.filename);
    }

    /**
     * Fallback when match/glob/files resolve to nothing: multi-select workspace QuickPick
     * (same pattern as plot/grid/overlay pickers). Includes Browse… to scan a folder
     * outside the workspace (folder pick → checkbox multi-select).
     */
    async function promptDashboardFiles(): Promise<string[] | undefined> {
        type FilePick = vscode.QuickPickItem & { filename?: string; browse?: boolean };
        const filenames = await getWorkspaceFilenames(vscode);
        if (filenames.length === 0) {
            return promptDashboardFilesFromFolder();
        }

        const items: FilePick[] = [
            {
                label: '$(folder-opened) Browse folder…',
                description: 'Scan a folder outside the workspace, then multi-select files',
                browse: true,
                alwaysShow: true
            },
            ...filenames.map(filename => ({
                label: path.basename(filename),
                description: filename,
                filename
            }))
        ];
        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: 'Select one or more files for this dashboard',
            canPickMany: true,
            matchOnDescription: true
        });
        if (!picked || picked.length === 0) {
            return undefined;
        }

        const fromWorkspace = picked
            .filter((p): p is FilePick & { filename: string } => typeof p.filename === 'string')
            .map(p => p.filename);
        if (!picked.some(p => p.browse)) {
            return fromWorkspace;
        }

        const browsed = await promptDashboardFilesFromFolder();
        if (!browsed && fromWorkspace.length === 0) {
            return undefined;
        }
        return [...new Set([...fromWorkspace, ...(browsed || [])])];
    }

    function listDashboardSampleFiles(dir: string): string[] {
        const out: string[] = [];
        const walk = (d: string) => {
            for (const name of fs.readdirSync(d)) {
                const p = path.join(d, name);
                const st = fs.statSync(p);
                if (st.isDirectory()) {
                    walk(p);
                } else if (/\.(csv|tsv)$/i.test(name)) {
                    out.push(p);
                }
            }
        };
        walk(dir);
        return out.sort();
    }

    function resolveDashboardSampleFiles(def: DashboardDef, dataDir: string): string[] {
        const all = listDashboardSampleFiles(dataDir);
        if (def.match) {
            try {
                const re = new RegExp(def.match);
                return all.filter(f => re.test(f.replace(/\\/g, '/')));
            } catch (err) {
                console.warn(`Invalid dashboard match regex "${def.match}":`, err);
                return [];
            }
        }
        const sample = path.join(dataDir, 'sampledata.csv');
        return fs.existsSync(sample) ? [sample] : all.slice(0, 1);
    }

    async function pickDashboard(defs: DashboardDef[], placeHolder: string): Promise<DashboardDef | undefined> {
        const items = defs.map(d => ({
            label: d.name,
            description: `${d.mode || 'per-file'}${d.html ? ' · html' : ''}${d.hook ? ' · hook' : ''}`,
            def: d
        }));
        const pick = await vscode.window.showQuickPick(items, { placeHolder });
        return pick?.def;
    }

    function isFilesystemFile(filePath: string): boolean {
        try {
            return fs.statSync(filePath).isFile();
        } catch {
            return false;
        }
    }

    function isFilesystemDir(filePath: string): boolean {
        try {
            return fs.statSync(filePath).isDirectory();
        } catch {
            return false;
        }
    }

    async function dashboardsMatchingFile(defs: DashboardDef[], filePath: string): Promise<DashboardDef[]> {
        const out: DashboardDef[] = [];
        const abs = path.resolve(filePath);
        for (const d of defs) {
            if (!shouldShowDashboardInFileExplorer(d)) {
                continue;
            }
            const hits = listDashboardExplorerMatches(d, [abs], context.extensionPath);
            if (hits.length > 0) {
                out.push(d);
                continue;
            }
            if (d.glob) {
                try {
                    const uris = await vscode.workspace.findFiles(d.glob);
                    if (uris.some(u => path.resolve(u.fsPath) === abs)) {
                        out.push(d);
                    }
                } catch {
                    // invalid glob
                }
            }
        }
        return out;
    }

    async function sniffGenericColumnKinds(filePath: string): Promise<{
        headers: string[];
        numericColumns: string[];
        categoricalColumns: string[];
    }> {
        const headers = await parseCSVHeadersOnly(filePath);
        try {
            const peeked = await parseFile(filePath, {
                maxRows: 40,
                convertNumericColumns: true,
                allowPrompt: false
            });
            return {
                headers: peeked.headers || headers,
                ...inferColumnKinds({
                    headers: peeked.headers || headers,
                    rows: peeked.rowData || [],
                    columnTypes: peeked.columnTypes
                })
            };
        } catch {
            return {
                headers,
                ...inferColumnKinds({ headers, rows: [] })
            };
        }
    }

    async function openDashboardForDataFile(filePath: string, defs: DashboardDef[]): Promise<void> {
        const abs = path.resolve(filePath);
        const matching = await dashboardsMatchingFile(defs, abs);
        const sniffed = await sniffGenericColumnKinds(abs);
        type FileDashPick = vscode.QuickPickItem & {
            def?: DashboardDef;
            genericKind?: GenericDashboardKind;
        };
        const items: FileDashPick[] = [];
        for (const d of matching) {
            items.push({
                label: d.title || d.name,
                description: `${d.mode || 'per-file'}${d.html ? ' · html' : ''}${d.hook ? ' · hook' : ''}`,
                def: d
            });
        }
        if (matching.length && sniffed.headers.length) {
            items.push({ label: 'Starters for this file', kind: vscode.QuickPickItemKind.Separator });
        }
        items.push({
            label: genericDashboardPickLabel('stats'),
            description: 'Peak / min / mean KPIs + grid',
            genericKind: 'stats'
        });
        items.push({
            label: genericDashboardPickLabel('numeric'),
            description: 'KPIs, plot, grid',
            genericKind: 'numeric'
        });
        if (sniffed.categoricalColumns.length > 0) {
            items.push({
                label: genericDashboardPickLabel('categories'),
                description: `Transitions of ${sniffed.categoricalColumns[0]}`,
                genericKind: 'categories'
            });
        }
        const pick = await vscode.window.showQuickPick(items, {
            placeHolder: `Open dashboard for ${path.basename(abs)}`
        });
        if (!pick) {
            return;
        }
        const baseDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || context.extensionPath;
        if (pick.def) {
            let def = pick.def;
            const resolved = resolveHtmlDashboardDef(def, baseDir);
            def = resolved.def;
            if (def.hook) {
                const absHook = resolveDashboardAssetPath(def.hook, dashboardAssetRoots(baseDir));
                if (absHook) {
                    def = { ...def, hook: absHook };
                }
            }
            await openDashboardPanel(def, [abs], baseDir, { htmlBody: resolved.htmlBody });
            return;
        }
        if (pick.genericKind) {
            const generic = buildGenericDashboardDef({
                kind: pick.genericKind,
                filePath: abs,
                headers: sniffed.headers,
                numericColumns: sniffed.numericColumns,
                categoricalColumns: sniffed.categoricalColumns
            });
            await openDashboardPanel(generic, [abs], baseDir);
        }
    }

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'vsplotter.openDashboard',
            async (arg?: vscode.Uri | PlotTreeItem | string, sourceFileArg?: string) => {
            const defs = plotTreeDataProvider.getDashboards();

            let def: DashboardDef | undefined;
            let boundFile: string | undefined;
            let folderFilter: string | undefined;

            if (typeof arg === 'string') {
                // Tree item.command passes serializable [name, sourceFile?].
                def = defs.find(d => d.name === arg);
                if (typeof sourceFileArg === 'string' && sourceFileArg.length > 0) {
                    boundFile = path.resolve(sourceFileArg);
                }
            } else if (arg && (arg as PlotTreeItem).dashboardDef) {
                const treeItem = arg as PlotTreeItem;
                def = defs.find(d => d.name === treeItem.dashboardDef!.name) || treeItem.dashboardDef;
                if (treeItem.dashboardSourceFile) {
                    boundFile = path.resolve(treeItem.dashboardSourceFile);
                }
            } else {
                const maybePath = getFilePath(arg as vscode.Uri | PlotTreeItem | undefined);
                if (maybePath && isFilesystemFile(maybePath)) {
                    await openDashboardForDataFile(maybePath, defs);
                    return;
                }
                folderFilter = folderFilterFromOpenDashboardArg(arg);
                if (folderFilter && !isFilesystemDir(folderFilter)) {
                    folderFilter = undefined;
                }
            }

            if (defs.length === 0) {
                vscode.window.showInformationMessage(
                    'No dashboards defined. Add a "__dashboards__" section to .vscode/vsplotter.json (or run "Show Sample Dashboard").'
                );
                return;
            }

            if (!def) {
                def = await pickDashboard(defs, 'Select a dashboard');
            }
            if (!def) {
                return;
            }

            const baseDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || context.extensionPath;
            const resolved = resolveHtmlDashboardDef(def, baseDir);
            def = resolved.def;

            // Resolve relative hook paths the same way as html (sample defs live under media/data/dashboards).
            if (def.hook) {
                const absHook = resolveDashboardAssetPath(def.hook, dashboardAssetRoots(baseDir));
                if (absHook) {
                    def = { ...def, hook: absHook };
                }
            }

            let files: string[];
            if (boundFile) {
                // Nested under File Explorer — bind to the parent file only.
                files = [boundFile];
            } else {
                files = await resolveDashboardFiles(def, folderFilter);
                if (files.length === 0) {
                    const picked = await promptDashboardFiles();
                    if (!picked) {
                        vscode.window.showWarningMessage('No files matched this dashboard.');
                        return;
                    }
                    files = picked;
                }
            }
            await openDashboardPanel(def, files, baseDir, { htmlBody: resolved.htmlBody });
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'vsplotter.dashboardEditorAction',
            async (action?: string, extra?: unknown) => {
                const entry =
                    lastActiveDashboardEntry ??
                    panelRegistry.getDashboards().find(d => d.panel.active) ??
                    panelRegistry.getDashboards()[0];
                if (!entry) {
                    vscode.window.showWarningMessage('No open dashboard to edit.');
                    return;
                }
                entry.panel.reveal(undefined, true);
                if (action === 'probeInspector' || action === 'probeKpiItems') {
                    return await new Promise(resolve => {
                        const timer = setTimeout(() => {
                            entry.inspectorProbeWait = undefined;
                            resolve(undefined);
                        }, 8000);
                        entry.inspectorProbeWait = (result: unknown) => {
                            clearTimeout(timer);
                            resolve(result);
                        };
                        entry.panel.webview.postMessage({
                            command: 'dashboardEditorAction',
                            action,
                            extra
                        });
                    });
                }
                entry.panel.webview.postMessage({
                    command: 'dashboardEditorAction',
                    action: action || 'toggle',
                    extra
                });
                return undefined;
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'vsplotter.exportDashboardTo',
            async (args?: {
                name?: string;
                output?: string;
                scope?: 'current' | 'all';
                format?: 'interactive' | 'static';
            }) => {
                const name = args?.name;
                const output = args?.output;
                if (!name || !output) {
                    vscode.window.showErrorMessage(
                        'vsplotter.exportDashboardTo requires an argument { name, output, scope?, format? }.'
                    );
                    return;
                }
                const scope: 'current' | 'all' = args?.scope === 'all' ? 'all' : 'current';
                const format =
                    args?.format === 'interactive' || args?.format === 'static'
                        ? args.format
                        : undefined;

                // Reuse an already-open panel for this dashboard when possible.
                const existing = panelRegistry.getDashboards().find(d => d.def?.name === name);
                if (existing) {
                    existing.pendingExportOutputPath = output;
                    existing.pendingExportFormat = format;
                    existing.panel.reveal(undefined, true);
                    existing.panel.webview.postMessage({
                        command: 'exportDashboard',
                        scope,
                        format,
                        // Also stamp on the message so the webview can attach outputPath
                        // even if pendingExportOutputPath is cleared by a racing handler.
                        outputPath: output
                    });
                    return;
                }

                const defs = plotTreeDataProvider.getDashboards();
                let def = defs.find(d => d.name === name);
                if (!def) {
                    vscode.window.showErrorMessage(`No dashboard named "${name}" is defined.`);
                    return;
                }
                const baseDir =
                    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || context.extensionPath;
                const resolved = resolveHtmlDashboardDef(def, baseDir);
                def = resolved.def;
                const files = await resolveDashboardFiles(def);
                if (files.length === 0) {
                    vscode.window.showWarningMessage(`No files matched dashboard "${name}".`);
                    return;
                }
                const entry = await openDashboardPanel(def, files, baseDir, { htmlBody: resolved.htmlBody });
                if (!entry) {
                    return;
                }
                // Deferred: the webview posts renderComplete once the dashboard has drawn.
                entry.pendingExportOutputPath = output;
                entry.pendingExportScope = scope;
                entry.pendingExportFormat = format;
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.openHtmlAsDashboard', async (uri?: vscode.Uri) => {
            const target =
                uri ||
                vscode.window.activeTextEditor?.document.uri;
            if (!target || target.scheme !== 'file') {
                vscode.window.showInformationMessage(
                    'Select an HTML dashboard template file to open as a dashboard.'
                );
                return;
            }
            if (!/\.html?$/i.test(target.fsPath)) {
                vscode.window.showInformationMessage('Open as Dashboard works with .html template files.');
                return;
            }

            let raw: string;
            try {
                raw = fs.readFileSync(target.fsPath, 'utf-8');
            } catch (err) {
                vscode.window.showErrorMessage(
                    'Could not read HTML file: ' + (err instanceof Error ? err.message : String(err))
                );
                return;
            }
            if (isExportedDashboardHtml(raw)) {
                const manifest = tryParseLiveDashboardFromExport(raw);
                if (manifest) {
                    const isInteractive = manifest.mode === 'interactive';
                    const pick = await vscode.window.showQuickPick(
                        [
                            {
                                label: 'Re-open live',
                                description: 'Rebuild a live dashboard from the embedded definition',
                                action: 'live' as const
                            },
                            {
                                label: 'Open in browser',
                                description: isInteractive
                                    ? 'Open the interactive export (zoom/pan, Print)'
                                    : 'View the static snapshot (Print → Save as PDF)',
                                action: 'browser' as const
                            }
                        ],
                        { placeHolder: 'This export includes a live dashboard definition.' }
                    );
                    if (!pick) {
                        return;
                    }
                    if (pick.action === 'browser') {
                        await vscode.env.openExternal(target);
                        return;
                    }
                    const workspaceFolder = vscode.workspace.getWorkspaceFolder(target);
                    const liveBaseDir = workspaceFolder?.uri.fsPath || path.dirname(target.fsPath);
                    const liveDef = { ...manifest.def, name: manifest.def.name || 'Dashboard' };
                    let liveFiles = manifest.files && manifest.files.length
                        ? manifest.files
                        : await resolveDashboardFiles(liveDef);
                    if (liveFiles.length === 0) {
                        const picked = await promptDashboardFiles();
                        if (!picked) {
                            vscode.window.showWarningMessage('No files matched this dashboard.');
                            return;
                        }
                        liveFiles = picked;
                    }
                    // Prefer the original workspace template/hook files (they may have been
                    // updated since export); fall back to the manifest's embedded bodies only
                    // when the paths are missing or unreadable.
                    let htmlBody: string | undefined;
                    if (liveDef.html) {
                        htmlBody = readDashboardHtmlTemplate(liveDef.html, liveBaseDir)?.body;
                    }
                    if (htmlBody === undefined) {
                        htmlBody = manifest.htmlBody;
                    }
                    if (htmlBody !== undefined && !vscode.workspace.isTrusted) {
                        htmlBody = sanitizeHtmlForUntrusted(htmlBody);
                    }
                    let hookBody: string | undefined;
                    if (liveDef.hook) {
                        hookBody = readDashboardTemplateRaw(liveDef.hook, liveBaseDir);
                    }
                    if (hookBody === undefined) {
                        // Embedded source; the webview still refuses to run hooks when untrusted.
                        hookBody = manifest.hookBody;
                    }
                    await openDashboardPanel(liveDef, liveFiles, liveBaseDir, {
                        paramValues: manifest.params,
                        htmlBody,
                        hookBody
                    });
                    return;
                }
                vscode.window.showInformationMessage(
                    'This looks like an exported dashboard snapshot. Open it in a browser (Print → Save as PDF), not as a live dashboard.'
                );
                return;
            }

            const { config: embedded, body } = parseEmbeddedDashboardManifest(raw);
            const workspaceFolder = vscode.workspace.getWorkspaceFolder(target);
            const baseDir = workspaceFolder?.uri.fsPath || path.dirname(target.fsPath);

            const registered = findDashboardDefsForHtmlPath(
                plotTreeDataProvider.getDashboards(),
                target.fsPath,
                baseDir
            );
            let def: DashboardDef;
            if (registered.length === 1) {
                def = mergeDashboardDef(registered[0], embedded);
            } else if (registered.length > 1) {
                const picked = await pickDashboard(registered, 'Select a registered dashboard for this HTML file');
                if (!picked) {
                    return;
                }
                def = mergeDashboardDef(picked, embedded);
            } else {
                def = buildAdHocDashboardDef(target.fsPath, embedded);
            }

            let files = await resolveDashboardFiles(def);
            if (files.length === 0) {
                const picked = await promptDashboardFiles();
                if (!picked) {
                    vscode.window.showWarningMessage('No files matched this dashboard.');
                    return;
                }
                files = picked;
            }
            await openDashboardPanel(def, files, baseDir, { htmlBody: body });
        })
    );

    function loadBundledTemplateCatalog(): BundledTemplateCatalogEntry[] {
        const indexPath = path.join(
            context.extensionPath,
            'media',
            'data',
            'dashboards',
            'templates',
            'index.json'
        );
        try {
            const raw = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
            const list = Array.isArray(raw.templates) ? raw.templates : [];
            return list.filter(
                (t: unknown): t is BundledTemplateCatalogEntry =>
                    !!t &&
                    typeof t === 'object' &&
                    typeof (t as BundledTemplateCatalogEntry).id === 'string' &&
                    typeof (t as BundledTemplateCatalogEntry).file === 'string' &&
                    typeof (t as BundledTemplateCatalogEntry).label === 'string'
            );
        } catch (err) {
            console.warn('Could not load bundled dashboard templates:', err);
            return [];
        }
    }

    /** Path to `.vscode/vsplotter.json` for the first workspace folder, if any. */
    function getWorkspaceVsplotterConfigPath(): string | undefined {
        const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        return folder ? path.join(folder, '.vscode', 'vsplotter.json') : undefined;
    }

    /** Read workspace vsplotter.json as a plain object (empty object if missing). */
    async function readWorkspaceVsplotterConfig(
        configPath: string
    ): Promise<Record<string, unknown>> {
        try {
            const data = await vscode.workspace.fs.readFile(vscode.Uri.file(configPath));
            const parsed = JSON.parse(Buffer.from(data).toString('utf8'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
        } catch (err: unknown) {
            const code = (err as { code?: string })?.code;
            if (code !== 'FileNotFound' && code !== 'ENOENT') {
                throw err;
            }
        }
        return {};
    }

    async function writeWorkspaceVsplotterConfig(
        configPath: string,
        config: Record<string, unknown>
    ): Promise<void> {
        const dir = path.dirname(configPath);
        try {
            fs.mkdirSync(dir, { recursive: true });
        } catch {
            // directory may already exist
        }
        const json = JSON.stringify(config, null, 2) + '\n';
        await vscode.workspace.fs.writeFile(vscode.Uri.file(configPath), Buffer.from(json, 'utf8'));
    }

    /** Write `.vscode/vsplotter.json` and reload the tree once (suppresses the config file watcher). */
    async function writeWorkspaceVsplotterConfigAndReload(
        configPath: string,
        config: Record<string, unknown>
    ): Promise<void> {
        await plotTreeDataProvider.withConfigWatcherSuppressed(async () => {
            await writeWorkspaceVsplotterConfig(configPath, config);
            await plotTreeDataProvider.reloadAutoPlotConfigs();
        });
    }

    type PersistAutoPlotResult =
        | { ok: true }
        | { ok: false; error?: string; cancelled?: boolean };

    function collectTreeSavedForBasename(filePath: string): TreeSavedEntry[] {
        const base = path.basename(filePath);
        const out: TreeSavedEntry[] = [];
        const seen = new Set<string>();
        const add = (
            kind: 'plot' | 'grid',
            settings: PlotSettings | GridSettings,
            title: string,
            itemPath: string
        ): void => {
            if (seen.has(settings.json)) {
                return;
            }
            seen.add(settings.json);
            out.push({
                kind,
                title,
                filePath: itemPath,
                settings: settings.toJSON() as Record<string, unknown>
            });
        };
        for (const fileNode of plotTreeDataProvider.savedPlotsRoot.children) {
            if (!fileNode.filename || path.basename(fileNode.filename) !== base) {
                continue;
            }
            for (const child of fileNode.children) {
                if (child.settings && 'x' in child.settings && 'y' in child.settings) {
                    const ps = child.settings as PlotSettings;
                    if (!PlotSettings.isOverlay(ps)) {
                        add('plot', ps, ps.title, fileNode.filename);
                    }
                }
            }
        }
        for (const [fp, fileItem] of plotTreeDataProvider.fileExplorerRoot.getFileItemMap()) {
            if (path.basename(fp) !== base) {
                continue;
            }
            for (const child of fileItem.children) {
                if (child.settings && GridSettings.isValid(child.settings)) {
                    const gs = child.settings as GridSettings;
                    add('grid', gs, gs.title || 'Grid', fp);
                } else if (child.settings && 'x' in child.settings && 'y' in child.settings) {
                    const ps = child.settings as PlotSettings;
                    if (!PlotSettings.isOverlay(ps)) {
                        add('plot', ps, ps.title, fp);
                    }
                }
            }
        }
        return out;
    }

    async function persistAutoPlotEntryToWorkspace(options: {
        filePath: string;
        kind: 'plot' | 'grid';
        next: Record<string, unknown>;
        previous?: Record<string, unknown>;
        displayName: string;
    }): Promise<PersistAutoPlotResult> {
        const workspaceConfigPath = getWorkspaceVsplotterConfigPath();
        const nextConfigFrom = (raw: Record<string, unknown>): Record<string, unknown> =>
            upsertWorkspaceAutoPlotEntry(raw, options.filePath, options.next, {
                kind: options.kind,
                previous: options.previous
            });

        const dropSessionNodes = (): void => {
            if (options.kind === 'plot') {
                const drop = (plain?: Record<string, unknown>) => {
                    if (!plain || !PlotSettings.isValid(plain)) {
                        return;
                    }
                    plotTreeDataProvider.removePlotNodesForFile(
                        options.filePath,
                        PlotSettings.fromJSON(plain as Parameters<typeof PlotSettings.fromJSON>[0])
                    );
                };
                drop(options.previous);
                drop(options.next);
            } else {
                const drop = (plain?: Record<string, unknown>) => {
                    if (!plain || !GridSettings.isValid(plain)) {
                        return;
                    }
                    plotTreeDataProvider.removeGridNodesForFile(
                        options.filePath,
                        gridSettingsFromPlain(plain)
                    );
                };
                drop(options.previous);
                drop(options.next);
            }
        };

        if (workspaceConfigPath) {
            const config = await readWorkspaceVsplotterConfig(workspaceConfigPath);
            const nextConfig = nextConfigFrom(config);
            await plotTreeDataProvider.withConfigWatcherSuppressed(async () => {
                await writeWorkspaceVsplotterConfig(workspaceConfigPath, nextConfig);
                dropSessionNodes();
                await plotTreeDataProvider.reloadAutoPlotConfigs();
            });
            vscode.window.setStatusBarMessage(
                `${options.kind === 'grid' ? 'Grid view' : 'Plot'} "${options.displayName}" saved to workspace`,
                3000
            );
            return { ok: true };
        }

        const uri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file('vsplotter.json'),
            filters: {
                'JSON Files': ['json'],
                'All Files': ['*']
            },
            saveLabel: 'Save plot/grid to vsplotter.json'
        });
        if (!uri) {
            return { ok: false, cancelled: true };
        }
        let existing: Record<string, unknown> = {};
        try {
            const text = fs.readFileSync(uri.fsPath, 'utf8');
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                existing = parsed as Record<string, unknown>;
            }
        } catch {
            // new file
        }
        const nextConfig = nextConfigFrom(existing);
        const json = JSON.stringify(nextConfig, null, 2) + '\n';
        try {
            fs.mkdirSync(path.dirname(uri.fsPath), { recursive: true });
        } catch {
            // directory may already exist
        }
        await vscode.workspace.fs.writeFile(uri, Buffer.from(json, 'utf8'));
        vscode.window.showInformationMessage(
            `Saved to ${uri.fsPath} (no workspace folder for auto-reload)`
        );
        return { ok: true };
    }

    async function persistPlotSettingsToWorkspace(options: {
        filePath: string;
        settings: PlotSettings;
        dataSource?: 'file' | 'grid';
    }): Promise<PersistAutoPlotResult & { settings?: PlotSettings }> {
        if (!options.filePath) {
            return { ok: false, error: 'No file associated with this plot' };
        }
        if (PlotSettings.isOverlay(options.settings) || PlotSettings.isOverlayTemplate(options.settings)) {
            vscode.window.showWarningMessage(
                'Overlay plots are saved under "__overlays__", not as a per-file workspace entry.'
            );
            return { ok: false, error: 'Overlay plots cannot be saved as a per-file workspace entry' };
        }
        const base =
            options.dataSource === 'grid'
                ? plotSettingsStripPlotComputed(options.settings)
                : options.settings;
        const defaultTitle = (base.title || path.basename(options.filePath)).trim();
        const titleInput = await vscode.window.showInputBox({
            prompt: 'Name for this plot in .vscode/vsplotter.json',
            value: defaultTitle,
            placeHolder: 'e.g. Temp vs Time',
            validateInput: (v) => (v.trim().length === 0 ? 'Name cannot be empty' : undefined)
        });
        if (titleInput === undefined) {
            return { ok: false, cancelled: true };
        }
        const nextPlain = plotSettingsWithTitle(
            base.toJSON() as Record<string, unknown>,
            titleInput.trim()
        );
        const next = PlotSettings.fromJSON(nextPlain as Parameters<typeof PlotSettings.fromJSON>[0]);
        const result = await persistAutoPlotEntryToWorkspace({
            filePath: options.filePath,
            kind: 'plot',
            next: next.toJSON() as Record<string, unknown>,
            previous: options.settings.toJSON() as Record<string, unknown>,
            displayName: titleInput.trim()
        });
        if (!result.ok) {
            return result;
        }
        return { ok: true, settings: next };
    }

    /**
     * Register an HTML dashboard under `__dashboards__` in `.vscode/vsplotter.json`.
     * Returns the registered name, or undefined if there is no workspace.
     */
    async function registerDashboardHtmlInConfig(
        htmlPath: string,
        preferredName: string,
        title?: string,
        extras?: { fileExplorer?: boolean }
    ): Promise<string | undefined> {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const configPath = getWorkspaceVsplotterConfigPath();
        if (!workspaceRoot || !configPath) {
            return undefined;
        }

        const config = await readWorkspaceVsplotterConfig(configPath);
        const dashboardsRaw = config[VS_DASHBOARDS_CONFIG_KEY];
        const dashboards: Record<string, unknown> =
            dashboardsRaw && typeof dashboardsRaw === 'object' && !Array.isArray(dashboardsRaw)
                ? { ...(dashboardsRaw as Record<string, unknown>) }
                : {};

        const existingNames = new Set(Object.keys(dashboards));
        const name = uniqueDashboardName(preferredName, existingNames);
        const relativeHtml = path.relative(workspaceRoot, htmlPath).split(path.sep).join('/');
        const entry: Record<string, unknown> = { html: relativeHtml };
        if (title) {
            entry.title = title;
        }
        if (extras?.fileExplorer === false) {
            entry.fileExplorer = false;
        }
        dashboards[name] = entry;
        config[VS_DASHBOARDS_CONFIG_KEY] = dashboards;
        await writeWorkspaceVsplotterConfigAndReload(configPath, config);
        return name;
    }

    /**
     * Remove a dashboard entry from `__dashboards__`. Optionally delete its HTML file.
     */
    async function removeDashboardFromConfig(
        def: DashboardDef,
        deleteHtmlFile: boolean
    ): Promise<{ removed: boolean; deletedFile?: string; error?: string }> {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const configPath = getWorkspaceVsplotterConfigPath();
        if (!workspaceRoot || !configPath) {
            return { removed: false, error: 'No workspace folder open.' };
        }

        const config = await readWorkspaceVsplotterConfig(configPath);
        const dashboardsRaw = config[VS_DASHBOARDS_CONFIG_KEY];
        if (!dashboardsRaw || typeof dashboardsRaw !== 'object' || Array.isArray(dashboardsRaw)) {
            return { removed: false, error: 'No __dashboards__ section in .vscode/vsplotter.json.' };
        }
        const dashboards = { ...(dashboardsRaw as Record<string, unknown>) };
        if (!(def.name in dashboards)) {
            return { removed: false, error: `Dashboard "${def.name}" not found in config.` };
        }

        let deletedFile: string | undefined;
        // Update config first so a failed write does not leave a dangling __dashboards__ entry
        // after the HTML file was already removed.
        delete dashboards[def.name];
        if (Object.keys(dashboards).length === 0) {
            delete config[VS_DASHBOARDS_CONFIG_KEY];
        } else {
            config[VS_DASHBOARDS_CONFIG_KEY] = dashboards;
        }
        try {
            await writeWorkspaceVsplotterConfigAndReload(configPath, config);
        } catch (err) {
            return {
                removed: false,
                error: err instanceof Error ? err.message : String(err)
            };
        }

        if (deleteHtmlFile && def.html) {
            const absHtml = normalizeDashboardHtmlPath(def.html, workspaceRoot);
            try {
                await vscode.workspace.fs.delete(vscode.Uri.file(absHtml));
                deletedFile = absHtml;
            } catch (err: unknown) {
                const code = (err as { code?: string })?.code;
                if (code !== 'FileNotFound' && code !== 'ENOENT') {
                    return {
                        removed: true,
                        error:
                            'Dashboard removed from config, but could not delete HTML file: ' +
                            (err instanceof Error ? err.message : String(err))
                    };
                }
            }
        }

        return { removed: true, deletedFile };
    }

    /**
     * Clone a dashboard entry under a new unique `__dashboards__` key (same html/hook paths).
     * Returns the new map key, or undefined on failure.
     */
    async function duplicateDashboardInConfig(
        def: DashboardDef
    ): Promise<{ name?: string; error?: string }> {
        const configPath = getWorkspaceVsplotterConfigPath();
        if (!configPath) {
            return { error: 'No workspace folder open.' };
        }

        const config = await readWorkspaceVsplotterConfig(configPath);
        const dashboardsRaw = config[VS_DASHBOARDS_CONFIG_KEY];
        if (!dashboardsRaw || typeof dashboardsRaw !== 'object' || Array.isArray(dashboardsRaw)) {
            return { error: 'No __dashboards__ section in .vscode/vsplotter.json.' };
        }
        const dashboards = { ...(dashboardsRaw as Record<string, unknown>) };
        if (!(def.name in dashboards)) {
            return { error: `Dashboard "${def.name}" not found in config.` };
        }

        const existingNames = new Set(Object.keys(dashboards));
        const existingTitles = new Set<string>();
        for (const d of plotTreeDataProvider.getDashboards()) {
            if (d.title) {
                existingTitles.add(d.title);
            }
        }
        const { name, value } = duplicateDashboardDef(def, existingNames, existingTitles);
        dashboards[name] = value;
        config[VS_DASHBOARDS_CONFIG_KEY] = dashboards;
        await writeWorkspaceVsplotterConfigAndReload(configPath, config);
        return { name };
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.newDashboardFromTemplate', async () => {
            const bundled = loadBundledTemplateCatalog();
            const workspaceTemplates = plotTreeDataProvider.getTemplates();
            type PickItem = vscode.QuickPickItem & {
                sourceKind: 'bundled' | 'workspace';
                sourcePath: string;
                slug: string;
                rewriteManifest: boolean;
            };
            const items: PickItem[] = [];
            for (const t of bundled) {
                items.push({
                    label: t.label,
                    description: `Bundled · ${t.category}`,
                    detail: t.description,
                    sourceKind: 'bundled',
                    sourcePath: path.join(
                        context.extensionPath,
                        'media',
                        'data',
                        'dashboards',
                        'templates',
                        t.file
                    ),
                    slug: t.id || slugifyTemplateName(t.label),
                    rewriteManifest: true
                });
            }
            for (const t of workspaceTemplates) {
                const label = t.title || t.name;
                const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                const sourcePath = path.isAbsolute(t.html)
                    ? t.html
                    : path.join(folder || '', t.html);
                items.push({
                    label,
                    description: 'Workspace',
                    detail: t.description || t.html,
                    sourceKind: 'workspace',
                    sourcePath,
                    slug: slugifyTemplateName(label),
                    rewriteManifest: false
                });
            }
            if (items.length === 0) {
                vscode.window.showInformationMessage(
                    'No dashboard templates available. Bundled templates should ship with the extension.'
                );
                return;
            }
            const pick = await vscode.window.showQuickPick(items, {
                placeHolder: 'Select a dashboard template to copy into your workspace'
            });
            if (!pick) {
                return;
            }
            if (!fs.existsSync(pick.sourcePath)) {
                vscode.window.showErrorMessage(`Template file not found: ${pick.sourcePath}`);
                return;
            }

            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!workspaceRoot) {
                vscode.window.showErrorMessage(
                    'Open a workspace folder before creating a dashboard from a template.'
                );
                return;
            }
            const defaultDir = path.join(workspaceRoot, '.vscode', 'dashboards');
            try {
                fs.mkdirSync(defaultDir, { recursive: true });
            } catch {
                // save dialog still works if mkdir fails
            }
            const saveUri = await vscode.window.showSaveDialog({
                defaultUri: vscode.Uri.file(path.join(defaultDir, `${pick.slug}.html`)),
                filters: { HTML: ['html'] },
                saveLabel: 'Create Dashboard'
            });
            if (!saveUri) {
                return;
            }

            let content = fs.readFileSync(pick.sourcePath, 'utf-8');
            if (pick.rewriteManifest) {
                content = prepareManifestForWorkspace(content, pick.slug);
            }
            await vscode.workspace.fs.writeFile(saveUri, Buffer.from(content, 'utf8'));

            const { config: embedded } = parseEmbeddedDashboardManifest(content);
            const preferredName = embedded?.title || pick.label;
            let registeredName: string | undefined;
            try {
                registeredName = await registerDashboardHtmlInConfig(
                    saveUri.fsPath,
                    preferredName,
                    embedded?.title || pick.label,
                    { fileExplorer: embedded?.fileExplorer }
                );
            } catch (err) {
                vscode.window.showErrorMessage(
                    'Dashboard HTML created, but failed to register under __dashboards__: ' +
                        (err instanceof Error ? err.message : String(err))
                );
            }

            const doc = await vscode.workspace.openTextDocument(saveUri);
            await vscode.window.showTextDocument(doc);

            if (registeredName) {
                const choice = await vscode.window.showInformationMessage(
                    `Dashboard "${registeredName}" created and added to the Plots tree. Edit the embedded manifest match/glob as needed.`,
                    'Open Dashboard'
                );
                if (choice === 'Open Dashboard') {
                    const treeItem = plotTreeDataProvider.dashboardsRoot.children.find(
                        c => c.dashboardDef?.name === registeredName
                    );
                    await vscode.commands.executeCommand(
                        'vsplotter.openDashboard',
                        treeItem || undefined
                    );
                }
            } else {
                const choice = await vscode.window.showInformationMessage(
                    `Dashboard template created at ${path.basename(saveUri.fsPath)}. Open a workspace folder to register it under __dashboards__, or open it ad-hoc.`,
                    'Open as Dashboard'
                );
                if (choice === 'Open as Dashboard') {
                    await vscode.commands.executeCommand('vsplotter.openHtmlAsDashboard', saveUri);
                }
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.deleteDashboard', async (item?: PlotTreeItem) => {
            const def = item?.dashboardDef;
            if (!def) {
                vscode.window.showInformationMessage(
                    'Select a dashboard in the Plots tree to delete.'
                );
                return;
            }

            const label = def.title || def.name;
            const hasHtml = !!def.html;
            const buttons = hasHtml
                ? (['Delete File', 'Remove from Tree'] as const)
                : (['Remove from Tree'] as const);
            const detail = hasHtml
                ? 'Delete File removes the HTML template and the __dashboards__ entry. Remove from Tree keeps the file and only unregisters it.'
                : 'This removes the dashboard entry from __dashboards__ in .vscode/vsplotter.json.';

            const choice = await vscode.window.showWarningMessage(
                `Delete dashboard "${label}"?`,
                { modal: true, detail },
                ...buttons
            );
            if (!choice) {
                return;
            }

            const deleteFile = choice === 'Delete File';
            try {
                const result = await removeDashboardFromConfig(def, deleteFile);
                if (!result.removed) {
                    vscode.window.showErrorMessage(result.error || 'Could not remove dashboard.');
                    return;
                }
                const msg = deleteFile
                    ? `Deleted dashboard "${label}"${result.deletedFile ? ` and ${path.basename(result.deletedFile)}` : ''}.`
                    : `Removed dashboard "${label}" from the tree.`;
                vscode.window.setStatusBarMessage(msg, 4000);
            } catch (err) {
                vscode.window.showErrorMessage(
                    'Failed to delete dashboard: ' +
                        (err instanceof Error ? err.message : String(err))
                );
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.duplicateDashboard', async (item?: PlotTreeItem) => {
            const def = item?.dashboardDef;
            if (!def) {
                vscode.window.showInformationMessage(
                    'Select a dashboard in the Plots tree to duplicate.'
                );
                return;
            }

            try {
                const result = await duplicateDashboardInConfig(def);
                if (!result.name) {
                    vscode.window.showErrorMessage(result.error || 'Could not duplicate dashboard.');
                    return;
                }
                vscode.window.setStatusBarMessage(`Dashboard duplicated: ${result.name}`, 4000);
            } catch (err) {
                vscode.window.showErrorMessage(
                    'Failed to duplicate dashboard: ' +
                        (err instanceof Error ? err.message : String(err))
                );
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.editDashboardSettings', async (item?: PlotTreeItem) => {
            let def = item?.dashboardDef;
            if (!def) {
                const defs = plotTreeDataProvider.getDashboards();
                if (defs.length === 0) {
                    vscode.window.showInformationMessage(
                        'No dashboards defined. Add a "__dashboards__" section to .vscode/vsplotter.json (or run "New Dashboard from Template").'
                    );
                    return;
                }
                def = await pickDashboard(defs, 'Select a dashboard to edit');
            }
            if (!def) {
                return;
            }

            try {
                // HTML dashboards are authored in their template file; JSON dashboards in
                // the __dashboards__ entry of .vscode/vsplotter.json.
                if (def.html) {
                    const baseDir =
                        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || context.extensionPath;
                    const htmlPath = normalizeDashboardHtmlPath(def.html, baseDir);
                    if (!fs.existsSync(htmlPath)) {
                        vscode.window.showErrorMessage(
                            `Dashboard HTML template not found: ${htmlPath}`
                        );
                        return;
                    }
                    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(htmlPath));
                    await vscode.window.showTextDocument(doc);
                    return;
                }

                const configPath = getWorkspaceVsplotterConfigPath();
                if (!configPath || !fs.existsSync(configPath)) {
                    vscode.window.showErrorMessage(
                        'No .vscode/vsplotter.json found for this dashboard.'
                    );
                    return;
                }
                const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(configPath));
                const editor = await vscode.window.showTextDocument(doc);
                // Reveal the dashboard's entry inside the __dashboards__ section.
                const text = doc.getText();
                const sectionIdx = text.indexOf(`"${VS_DASHBOARDS_CONFIG_KEY}"`);
                const needle = `"${def.name}"`;
                const idx = text.indexOf(needle, sectionIdx >= 0 ? sectionIdx : 0);
                if (idx >= 0) {
                    const start = doc.positionAt(idx);
                    const end = doc.positionAt(idx + needle.length);
                    editor.selection = new vscode.Selection(start, end);
                    editor.revealRange(
                        new vscode.Range(start, end),
                        vscode.TextEditorRevealType.InCenter
                    );
                }
            } catch (err) {
                vscode.window.showErrorMessage(
                    'Failed to open dashboard settings: ' +
                        (err instanceof Error ? err.message : String(err))
                );
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.exportDashboard', async () => {
            const entry =
                lastActiveDashboardEntry ??
                panelRegistry.getDashboards().find(d => d.panel.active) ??
                panelRegistry.getDashboards()[0];
            if (!entry) {
                vscode.window.showInformationMessage(
                    'No open dashboard to export. Open a dashboard first (VSPlotter: Open Dashboard).'
                );
                return;
            }
            await promptAndExportDashboard(entry);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showSampleDashboard', async () => {
            const baseDir = path.join(context.extensionPath, 'media', 'data', 'dashboards');
            const dataDir = path.join(context.extensionPath, 'media', 'data');
            const cfgPath = path.join(baseDir, 'vsplotter.dashboards.example.json');
            let defs: DashboardDef[] = [];
            try {
                const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
                defs = parseDashboards(raw.__dashboards__ || raw, {
                    searchRoots: dashboardAssetSearchRoots(undefined, context.extensionPath)
                });
            } catch (err) {
                vscode.window.showErrorMessage(
                    'Could not load sample dashboards: ' + (err instanceof Error ? err.message : String(err))
                );
                return;
            }
            // Group by authoring layer (JSON → hooks → HTML). Example-json HTML samples
            // sit with remaining bundled templates; Live Refresh / Feature Showcase last.
            const picks = buildShowSampleDashboardPicks(defs, loadBundledTemplateCatalog(), {
                liveRefreshName: LIVE_REFRESH_SAMPLE_NAME
            });
            if (picks.length === 0) {
                vscode.window.showErrorMessage('No sample dashboards found.');
                return;
            }
            const items: (vscode.QuickPickItem & { def?: DashboardDef })[] = picks.map(p => {
                if (p.separator) {
                    return { label: p.label, kind: vscode.QuickPickItemKind.Separator };
                }
                return {
                    label: p.label,
                    description: p.description,
                    detail: p.detail,
                    def: p.def
                };
            });
            const pick = await vscode.window.showQuickPick(items, {
                placeHolder: 'Select a sample dashboard'
            });
            const def = pick?.def;
            if (!def) {
                return;
            }
            const resolved = resolveHtmlDashboardDef(def, baseDir);
            resolved.def = markSampleJsonDashboardEphemeral(resolved.def);
            let files: string[];
            if (def.name === LIVE_REFRESH_SAMPLE_NAME) {
                const folders = vscode.workspace.workspaceFolders;
                if (!folders || folders.length === 0) {
                    vscode.window.showErrorMessage(
                        'Open a workspace folder before creating the live-refresh sample.'
                    );
                    return;
                }
                const folder = folders.length === 1
                    ? folders[0]
                    : await vscode.window.showWorkspaceFolderPick({
                        placeHolder: 'Choose where to create the live-refresh sample CSV'
                    });
                if (!folder) {
                    return;
                }
                const target = vscode.Uri.joinPath(folder.uri, LIVE_REFRESH_SAMPLE_FILE);
                try {
                    await vscode.workspace.fs.stat(target);
                } catch {
                    const seed = vscode.Uri.file(path.join(baseDir, 'live-refresh-seed.csv'));
                    try {
                        await vscode.workspace.fs.copy(seed, target, { overwrite: false });
                    } catch (err) {
                        vscode.window.showErrorMessage(
                            'Could not create the live-refresh sample CSV: ' +
                            (err instanceof Error ? err.message : String(err))
                        );
                        return;
                    }
                }
                files = [target.fsPath];
                try {
                    const document = await vscode.workspace.openTextDocument(target);
                    await vscode.window.showTextDocument(document, { preview: false });
                } catch (err) {
                    console.warn('Could not open live-refresh sample CSV in the editor:', err);
                }
            } else {
                files = await resolveDashboardFiles(resolved.def);
                if (files.length === 0) {
                    files = resolveDashboardSampleFiles(resolved.def, dataDir);
                }
            }
            if (files.length === 0) {
                vscode.window.showWarningMessage('No sample files matched this dashboard.');
                return;
            }
            await openDashboardPanel(resolved.def, files, baseDir, {
                htmlBody: resolved.htmlBody,
                includeCatalog: defs
            });
            if (def.name === LIVE_REFRESH_SAMPLE_NAME) {
                vscode.window.showInformationMessage(
                    `Edit and save ${LIVE_REFRESH_SAMPLE_FILE}; the open dashboard should update automatically.`
                );
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showSampleChart', async () => {
            const panel = vscode.window.createWebviewPanel(
                'uPlotChart',
                'Sample Plot',
                vscode.ViewColumn.One,
                {
                    enableScripts: true,
                    localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                    retainContextWhenHidden: new UserSettings().retainPlotContextWhenHidden
                }
            );

            panel.iconPath = {
                light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-light.svg')),
                dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-dark.svg'))
            };
            const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
                path.join(context.extensionPath, 'media'))).toString();

            const sampleUserSettings = new UserSettings();
            const sampleFile = path.join(context.extensionPath, 'media', 'data', 'sampledata.csv');
            const sampleState: {
                plotInfo?: PlotInfo;
                filePath: string | undefined;
                dataSource: 'file' | 'grid';
            } = { filePath: sampleFile, dataSource: 'file' };
            registerChartWebviewPanel(panel, sampleState, sampleUserSettings, {
                loadOnInit: async () => {
                    const settings = PlotSettings.fromJSON({
                        x: 'X',
                        y: ['Sin(x)', 'Cos(x)', 'EnumTest'],
                        opts: { ...SAMPLE_CHART_UOPTS },
                        subplots: 'vertical',
                        subplotGroups: [['Sin(x)', 'Cos(x)'], ['Sin(x)', 'EnumTest']],
                        decor: SAMPLE_CHART_DECOR
                    });
                    return createPlotInfo(sampleFile, settings, sampleUserSettings.enumerateStrings);
                }
            });

            const htmlFilePath = path.join(context.extensionPath, 'media', 'chart.html');
            panel.webview.html = getWebviewContentFromFile(mediaUri, htmlFilePath);
        })
    );

    // Get a file path from an optional argument
    function getFilePath(arg: vscode.Uri | string | PlotTreeItem | undefined) {
        let filePath = '';
        if (arg) {
            if (typeof arg === 'string') {
                filePath = arg;
            } else if (typeof (arg as vscode.Uri).fsPath === 'string') {
                filePath = (arg as vscode.Uri).fsPath;
            } else if (typeof (arg as PlotTreeItem).filename === 'string') {
                filePath = (arg as PlotTreeItem).filename ?? '';
            }
        }
        return filePath;   
    }

    function generateFilePattern(filename: string): string {
        const ext = path.extname(filename).toLowerCase();
        
        // Create a pattern that matches files with the same extension
        // and similar naming patterns
        const basename = path.basename(filename, ext);
        
        // Escape special regex characters in the basename
        const escapedBasename = basename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        
        // Create a pattern that matches files with similar names and the same extension
        return `.*${escapedBasename}.*\\${ext}$`;
    }

    function registerChartWebviewPanel(
        panel: vscode.WebviewPanel,
        state: ChartPanelState,
        userSettings: UserSettings,
        options?: { loadOnInit?: () => Promise<PlotInfo> }
    ): void {
        panelRegistry.registerChart({ panel, state, userSettings });
        liveRefreshService.onConfigurationOrPanelsChanged();
        panel.onDidDispose(() => abortCsvExportSession(panel));
        panel.onDidChangeViewState(e => {
            if (e.webviewPanel.active) {
                lastActiveChartEntry = panelRegistry.findChartByPanel(panel);
            }
        });
        panel.webview.onDidReceiveMessage(async message => {
            if (await handleCsvExportHostMessage(panel, message)) {
                return;
            }
            switch (message.command) {
                case 'initComplete':
                    try {
                        let info = state.plotInfo;
                        if (options?.loadOnInit) {
                            info = await options.loadOnInit();
                            state.plotInfo = info;
                        }
                        if (!info) {
                            vscode.window.showErrorMessage('Plot failed to load.');
                            return;
                        }
                        postChartPlotMessage(panel, state, info, userSettings, 'createPlot');
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        vscode.window.showErrorMessage(`Error loading plot: ${errorMessage}`);
                    }
                    break;
                case 'vsplotterPlotViewport': {
                    const info = state.plotInfo;
                    const xmin = Number(message.xmin);
                    const xmax = Number(message.xmax);
                    if (!info || !Number.isFinite(xmin) || !Number.isFinite(xmax)) {
                        break;
                    }
                    const lazy = state.lazyPlot;
                    if (lazy && state.filePath) {
                        const lo = Math.min(xmin, xmax);
                        const hi = Math.max(xmin, xmax);
                        const covers = lo <= lazy.xMin && hi >= lazy.xMax;
                        const coarseRange = rowRangeForXWindow(
                            lazy.coarseX,
                            lazy.totalPoints,
                            xmin,
                            xmax,
                            lazy.monotonic
                        );
                        const wholeFile = coarseRange.start === 0 && coarseRange.end >= lazy.totalPoints;
                        if (covers || wholeFile) {
                            panel.webview.postMessage({
                                command: 'vsplotterPlotViewportResult',
                                data: info.data,
                                subplots: info.subplots,
                                bands: info.decor?.bands,
                                drawnPoints: info.data[0]?.length ?? 0,
                                totalPoints: lazy.totalPoints,
                                downsampled: true,
                                fullRange: true
                            });
                            break;
                        }
                        if (lazyIndexIsStale(lazy.index)) {
                            vscode.window.setStatusBarMessage(
                                `${path.basename(state.filePath)} changed on disk. Refresh the chart to zoom into the new data.`,
                                6000
                            );
                            break;
                        }
                        const seq = (lazy.viewportSeq = (lazy.viewportSeq || 0) + 1);
                        const range = lazy.monotonic
                            ? windowRowRange(lazy.index, lazy.columns, lazy.coarseX, xmin, xmax, true)
                            : coarseRange;
                        const needsScan = range.end - range.start > 4 * SCAN_BLOCK_ROWS;
                        const readWindow = () => readPlotWindowAsync(
                            lazy.index,
                            lazy.columns,
                            range,
                            lazy.maxPoints,
                            lazy.mode
                        );
                        try {
                            const win = needsScan
                                ? await vscode.window.withProgress(
                                    { location: vscode.ProgressLocation.Window, title: 'Reading plot window…' },
                                    readWindow
                                )
                                : await readWindow();
                            // A newer zoom, a reload, or a closed panel supersedes this answer.
                            if (seq !== lazy.viewportSeq || state.lazyPlot !== lazy) {
                                break;
                            }
                            const zoomInfo = await plotInfoFromEnvelope(
                                state.filePath,
                                info.settings,
                                new UserSettings().enumerateStrings,
                                lazy.index,
                                lazy.plan,
                                { rows: win.rows, stats: lazy.stats },
                                { skipTreeAdd: true }
                            );
                            if (seq !== lazy.viewportSeq || state.lazyPlot !== lazy) {
                                break;
                            }
                            panel.webview.postMessage({
                                command: 'vsplotterPlotViewportResult',
                                data: zoomInfo.data,
                                subplots: zoomInfo.subplots,
                                bands: zoomInfo.decor?.bands,
                                drawnPoints: zoomInfo.data[0]?.length ?? 0,
                                totalPoints: lazy.totalPoints,
                                downsampled: true,
                                fullRange: false
                            });
                        } catch (err) {
                            const reason = err instanceof Error ? err.message : String(err);
                            vscode.window.setStatusBarMessage(`Zoom read failed: ${reason}`, 6000);
                        }
                        break;
                    }
                    const budget = plotBudgetFor(new UserSettings());
                    const aligned = info.data as unknown as (number | null)[][];
                    const fullRange = rangeCoversAlignedX(aligned, xmin, xmax);
                    const range = alignedSliceRange(aligned, xmin, xmax);
                    const sliced = sliceAlignedByX(aligned, xmin, xmax);
                    const ds = decimatePlotData(sliced, budget.maxPoints, budget.mode);
                    const totalPoints = aligned[0]?.length ?? ds.totalPoints;
                    const subplots = info.subplots?.map(sp => {
                        const spAligned = sp.data as unknown as (number | null)[][];
                        const spSlice = sliceAlignedByX(spAligned, xmin, xmax);
                        return {
                            ...sp,
                            data: decimatePlotData(spSlice, budget.maxPoints, budget.mode).data
                        };
                    });
                    const slicedDecor = sliceDecorBands(info.decor, range.start, range.end);
                    const projectedDecor = projectDecorBands(slicedDecor, ds.indices);
                    panel.webview.postMessage({
                        command: 'vsplotterPlotViewportResult',
                        data: ds.data,
                        subplots,
                        bands: projectedDecor?.bands,
                        drawnPoints: ds.drawnPoints,
                        totalPoints,
                        downsampled: ds.drawnPoints < totalPoints,
                        fullRange
                    });
                    break;
                }
                case 'vsplotterChartCsvExport': {
                    await handleChartCsvExportFromHost(panel, state, message, userSettings);
                    break;
                }
                case 'requestColumnHeaders': {
                    if (state.dataSource === 'grid') {
                        if (!state.linkedGridPanel) {
                            panel.webview.postMessage({
                                command: 'columnHeaders',
                                headers: [],
                                columnLabels: {},
                                gridLinkLost: true,
                                error: 'Source grid was closed. Reopen the grid and plot again.',
                                plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                                defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode,
                                datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled
                            });
                            break;
                        }
                        try {
                            const res = (await postGridRpc(
                                state.linkedGridPanel,
                                'vsplotterGridChartContext',
                                {}
                            )) as {
                                columns?: { field: string; label: string }[];
                                error?: string;
                            };
                            if (res.error) {
                                throw new Error(String(res.error));
                            }
                            const cols = res.columns ?? [];
                            const headers = cols.map(c => c.field);
                            const columnLabels: Record<string, string> = {};
                            for (const c of cols) {
                                if (c.field) {
                                    columnLabels[c.field] = c.label || c.field;
                                }
                            }
                            panel.webview.postMessage({
                                command: 'columnHeaders',
                                headers,
                                columnLabels,
                                plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                                defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode,
                                datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled
                            });
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            panel.webview.postMessage({
                                command: 'columnHeaders',
                                headers: [],
                                columnLabels: {},
                                error: errorMessage,
                                plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                                defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode,
                                datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled
                            });
                        }
                        break;
                    }
                    const headerPath =
                        (typeof message.headerFile === 'string' && message.headerFile.length > 0
                            ? message.headerFile
                            : undefined) ?? state.filePath;
                    try {
                        const headers = headerPath ? await parseCSVHeadersOnly(headerPath) : [];
                        panel.webview.postMessage({
                            command: 'columnHeaders',
                            headers,
                            columnLabels: {},
                            plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                            defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode,
                            datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled
                        });
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        panel.webview.postMessage({
                            command: 'columnHeaders',
                            headers: [],
                            columnLabels: {},
                            error: errorMessage,
                            plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                            defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode,
                            datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled
                        });
                    }
                    break;
                }
                case 'analyzePlotComputedExpr': {
                    const expr = typeof message.expr === 'string' ? message.expr : '';
                    const host = message.host === 'grid' ? 'grid' : 'chart';
                    const requestId = message.requestId;
                    const r = analyzePlotComputedExprForBridge(expr, host);
                    panel.webview.postMessage({
                        command: 'plotExprAnalyzed',
                        requestId,
                        ok: r.ok,
                        error: r.error,
                        references: r.references
                    });
                    break;
                }
                case 'pickOverlayFiles': {
                    const existingPaths = Array.isArray(message.existingPaths)
                        ? message.existingPaths.filter((p: unknown) => typeof p === 'string')
                        : [];
                    const xCol = typeof message.x === 'string' ? message.x : '';
                    const yCols = Array.isArray(message.y)
                        ? message.y.filter((c: unknown) => typeof c === 'string')
                        : [];
                    try {
                        const uris = await vscode.window.showOpenDialog({
                            canSelectMany: true,
                            openLabel: 'Add overlay files',
                            filters: {
                                'CSV / data': ['csv', 'tsv', 'txt'],
                                'All': ['*']
                            }
                        });
                        if (!uris || uris.length === 0) {
                            panel.webview.postMessage({ command: 'overlayFilesPickResult', cancelled: true });
                            break;
                        }
                        const picked = uris.map(u => u.fsPath);
                        const merged = [...new Set([...existingPaths, ...picked])];
                        if (merged.length < 2) {
                            panel.webview.postMessage({
                                command: 'overlayFilesPickResult',
                                error: 'An overlay needs at least 2 files.'
                            });
                            break;
                        }
                        let pickErr: string | undefined;
                        for (const p of merged) {
                            const headers = await parseCSVHeadersOnly(p);
                            const missingX = xCol && !headers.includes(xCol);
                            const missingY = yCols.some((c: string) => !headers.includes(c));
                            if (missingX || missingY) {
                                pickErr = `File ${path.basename(
                                    p
                                )} is missing the X column or one of the Y columns in this plot.`;
                                break;
                            }
                        }
                        if (pickErr) {
                            panel.webview.postMessage({ command: 'overlayFilesPickResult', error: pickErr });
                        } else {
                            panel.webview.postMessage({ command: 'overlayFilesPickResult', paths: merged });
                        }
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        panel.webview.postMessage({ command: 'overlayFilesPickResult', error: msg });
                    }
                    break;
                }
                case 'savePlotSettings': {
                    try {
                        const draft = message.draft;
                        const prevJson = message.previousSettingsJson;
                        if (!draft || typeof prevJson !== 'string') {
                            panel.webview.postMessage({
                                command: 'plotSettingsSaveResult',
                                ok: false,
                                error: 'Invalid save message'
                            });
                            return;
                        }
                        if (!state.plotInfo) {
                            panel.webview.postMessage({
                                command: 'plotSettingsSaveResult',
                                ok: false,
                                error: 'Plot not loaded yet'
                            });
                            return;
                        }
                        const oldSettings = PlotSettings.fromJSON(JSON.parse(prevJson) as Parameters<typeof PlotSettings.fromJSON>[0]);
                        const updated = PlotSettings.fromJSON(draft as Parameters<typeof PlotSettings.fromJSON>[0]);
                        if (!PlotSettings.isValid(updated)) {
                            panel.webview.postMessage({
                                command: 'plotSettingsSaveResult',
                                ok: false,
                                error: 'Invalid plot settings'
                            });
                            return;
                        }
                        const toApply = realignPlotSettingsAfterColumnChange(oldSettings, updated);
                        if (!PlotSettings.isValid(toApply)) {
                            panel.webview.postMessage({
                                command: 'plotSettingsSaveResult',
                                ok: false,
                                error: 'Invalid plot settings after column realignment'
                            });
                            return;
                        }
                        const toPersist =
                            state.dataSource === 'grid' ? plotSettingsStripPlotComputed(toApply) : toApply;
                        const meta = buildChartEditorMeta(state.plotInfo, state.filePath, state.dataSource);
                        const headerPath = meta.headerFile || meta.filename;
                        if (
                            headerPath &&
                            !PlotSettings.isOverlay(toPersist) &&
                            state.dataSource !== 'grid'
                        ) {
                            try {
                                const headers = await parseCSVHeadersOnly(headerPath);
                                const headerData: PlotFileData = { headers, rowData: [] };
                                if (!toPersist.appliesTo(headerData)) {
                                    panel.webview.postMessage({
                                        command: 'plotSettingsSaveResult',
                                        ok: false,
                                        error: `Selected columns are not all present in the data file (need X=${toPersist.x}, Y=${toPersist.y.join(', ')})`
                                    });
                                    return;
                                }
                            } catch (err) {
                                const msg = err instanceof Error ? err.message : String(err);
                                panel.webview.postMessage({
                                    command: 'plotSettingsSaveResult',
                                    ok: false,
                                    error: `Could not read column headers: ${msg}`
                                });
                                return;
                            }
                        }
                        if (state.dataSource === 'grid' && !state.linkedGridPanel) {
                            panel.webview.postMessage({
                                command: 'plotSettingsSaveResult',
                                ok: false,
                                error: 'Source grid was closed. Reopen the grid and plot again to refresh this chart.'
                            });
                            return;
                        }
                        let gridExtracted: PlotFileData | undefined;
                        if (state.dataSource === 'grid' && state.linkedGridPanel) {
                            try {
                                gridExtracted = await extractPlotDataForGridPanel(
                                    state.linkedGridPanel,
                                    toPersist.x,
                                    toPersist.y
                                );
                            } catch (err) {
                                const msg = err instanceof Error ? err.message : String(err);
                                panel.webview.postMessage({
                                    command: 'plotSettingsSaveResult',
                                    ok: false,
                                    error: msg
                                });
                                return;
                            }
                        }
                        applySavedPlotSettingsUpdate(
                            prevJson,
                            toPersist,
                            oldSettings,
                            state.filePath && state.filePath.length > 0 ? state.filePath : undefined
                        );
                        vscode.window.setStatusBarMessage('Plot settings updated successfully', 3000);

                        let newInfo: PlotInfo;
                        if (PlotSettings.isOverlay(toPersist) && toPersist.overlayFiles) {
                            closeLazyPlot(state);
                            newInfo = await createOverlayPlotInfo(toPersist, {
                                onProgress: (p: ParseProgress) => {
                                    vscode.window.setStatusBarMessage(
                                        `Parsing overlay: ${p.percentage.toFixed(1)}%`,
                                        1000
                                    );
                                }
                            });
                            state.filePath = toPersist.overlayFiles[0];
                        } else if (state.filePath && state.filePath.length > 0) {
                            const loaded = await loadPlotForChart(
                                state.filePath,
                                toPersist,
                                userSettings,
                                gridExtracted,
                                {
                                    onProgress: (p: ParseProgress) => {
                                        vscode.window.setStatusBarMessage(
                                            `Parsing ${path.basename(state.filePath!)}: ${p.percentage.toFixed(1)}%`,
                                            1000
                                        );
                                    }
                                },
                                true
                            );
                            newInfo = loaded.info;
                            adoptLazyPlot(state, loaded.lazy);
                        } else {
                            panel.webview.postMessage({
                                command: 'plotSettingsSaveResult',
                                ok: false,
                                error: 'No file path available to reload the plot'
                            });
                            return;
                        }
                        state.plotInfo = newInfo;
                        postChartPlotMessage(panel, state, newInfo, userSettings, 'updatePlot');
                        panel.webview.postMessage({ command: 'plotSettingsSaveResult', ok: true });
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        panel.webview.postMessage({
                            command: 'plotSettingsSaveResult',
                            ok: false,
                            error: errorMessage
                        });
                    }
                    break;
                }
                case 'refreshPlot': {
                    const entry = panelRegistry.findChartByPanel(panel);
                    if (!entry) {
                        break;
                    }
                    try {
                        await reloadChartPanel(entry);
                        notifyChartLiveRefreshStatus(panel, { ok: true });
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        notifyChartLiveRefreshStatus(panel, { ok: false, error: msg });
                        vscode.window.showErrorMessage(`Refresh plot failed: ${msg}`);
                    }
                    break;
                }
                case 'setLiveRefresh': {
                    if (typeof message.enabled === 'boolean') {
                        state.liveRefreshEnabled = message.enabled;
                        liveRefreshService.onConfigurationOrPanelsChanged();
                        panel.webview.postMessage({
                            command: 'liveRefreshConfig',
                            workspaceEnabled: userSettings.liveRefreshEnabled,
                            panelEnabled: state.liveRefreshEnabled
                        });
                    }
                    break;
                }
                case 'savePlotToWorkspace': {
                    try {
                        if (!state.filePath) {
                            panel.webview.postMessage({
                                command: 'savePlotToWorkspaceResult',
                                ok: false,
                                error: 'No file associated with this plot'
                            });
                            vscode.window.showWarningMessage(
                                'Cannot save this plot to the workspace: no data file is associated with the chart.'
                            );
                            break;
                        }
                        if (!state.plotInfo?.settings) {
                            panel.webview.postMessage({
                                command: 'savePlotToWorkspaceResult',
                                ok: false,
                                error: 'Plot not loaded yet'
                            });
                            break;
                        }
                        const result = await persistPlotSettingsToWorkspace({
                            filePath: state.filePath,
                            settings: state.plotInfo.settings,
                            dataSource: state.dataSource
                        });
                        if (result.ok && result.settings && state.plotInfo) {
                            state.plotInfo = { ...state.plotInfo, settings: result.settings };
                            panel.title = result.settings.title;
                        }
                        panel.webview.postMessage({
                            command: 'savePlotToWorkspaceResult',
                            ok: result.ok,
                            settings: result.ok && result.settings ? result.settings.toJSON() : undefined,
                            cancelled: !result.ok && 'cancelled' in result ? result.cancelled : undefined,
                            error: result.ok ? undefined : result.error
                        });
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        panel.webview.postMessage({
                            command: 'savePlotToWorkspaceResult',
                            ok: false,
                            error: errorMessage
                        });
                        vscode.window.showErrorMessage(`Error saving plot to workspace: ${errorMessage}`);
                    }
                    break;
                }
                case 'saveChartAsPng':
                    try {
                        const saveUri = await vscode.window.showSaveDialog({
                            defaultUri: vscode.Uri.file('chart.png'),
                            filters: { 'PNG Image': ['png'] }
                        });
                        if (saveUri) {
                            const base64Data = message.data.dataUrl.replace(/^data:image\/png;base64,/, '');
                            await vscode.workspace.fs.writeFile(saveUri, Buffer.from(base64Data, 'base64'));
                            vscode.window.showInformationMessage(`Chart saved to ${path.basename(saveUri.fsPath)}`);
                        }
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        vscode.window.showErrorMessage(`Error saving chart: ${errorMessage}`);
                    }
                    break;
                case 'copyChartToClipboard':
                    // Webview owns PNG clipboard writes (ClipboardItem / execCommand).
                    // vscode.env.clipboard is text-only — do not toast a fake success.
                    break;
            }
        });
    }
    
    // Create a chart with different possible arguments
    async function createChart(
        arg: vscode.Uri | string | PlotTreeItem | undefined = undefined,
        settings: PlotSettings | undefined = undefined,
        existingData: PlotFileData | undefined = undefined,
        options?: { linkedGridPanel?: vscode.WebviewPanel }
    ) {
            try {
                let filePath = getFilePath(arg);
                if (filePath.length < 1 && !existingData) {
                    // Fallback: try active editor when invoked via keybinding
                    const activeUri = getActiveFile(vscode);
                    if (activeUri) {
                        filePath = activeUri.fsPath;
                    } else {
                        return;
                    }
                }

                let plotInfo: PlotInfo | null = null;
                const userSettings = new UserSettings();
                
                // Define progress options for file parsing
                const progressOptions = {
                    onProgress: (progress: ParseProgress) => {
                        vscode.window.setStatusBarMessage(
                            `Parsing ${path.basename(filePath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                            1000
                        );
                    }
                };
                
                let lazyPlot: LazyPlotState | undefined;
                if (settings && settings.x && settings.y) {
                    const loaded = await loadPlotForChart(
                        filePath,
                        settings,
                        userSettings,
                        existingData,
                        progressOptions,
                        false
                    );
                    plotInfo = loaded.info;
                    lazyPlot = loaded.lazy;
                } else {
                    plotInfo = await createCustomPlot(filePath, userSettings.enumerateStrings, vscode, existingData, progressOptions);
                }
                if (plotInfo) {
                    // Create panel with title and tooltip
                    const panelTitle = `${plotInfo.settings.title}`;
                    const panel = vscode.window.createWebviewPanel(
                            'uPlotChart',
                            panelTitle,
                            vscode.ViewColumn.One,
                            {
                                enableScripts: true,
                                localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                                retainContextWhenHidden: userSettings.retainPlotContextWhenHidden
                            }
                        );
                    
                    panel.iconPath = {
                        light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-light.svg')),
                        dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-dark.svg'))
                    };
                    
                        const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
                            path.join(context.extensionPath, 'media'))).toString();

                        const chartState: ChartPanelState = {
                            plotInfo: plotInfo!,
                            filePath: filePath.length > 0 ? filePath : undefined,
                            linkedGridPanel: options?.linkedGridPanel,
                            dataSource: options?.linkedGridPanel ? 'grid' : 'file',
                            lazyPlot
                        };
                        registerChartWebviewPanel(panel, chartState, userSettings);
                        if (options?.linkedGridPanel) {
                            const gp = options.linkedGridPanel;
                            const sub = gp.onDidDispose(() => {
                                if (chartState.linkedGridPanel === gp) {
                                    chartState.linkedGridPanel = undefined;
                                }
                            });
                            panel.onDidDispose(() => sub.dispose());
                        }

                        const htmlFilePath = path.join(context.extensionPath, 'media', 'chart.html');
                        panel.webview.html = getWebviewContentFromFile(mediaUri, htmlFilePath);
                }
            } catch (error) {
                // Error is already shown to user in createChart
                console.error('Error in createChart:', error);
            }
        };

    async function createNewChart(settings: PlotSettings | undefined) {
        if (settings && PlotSettings.isValid(settings) && PlotSettings.isOverlayTemplate(settings)) {
            const filenames = await getWorkspaceFilenames(vscode);
            if (filenames.length === 0) {
                vscode.window.showWarningMessage('No supported files found in workspace.');
                return;
            }
            const fileItems = filenames.map(filename => ({
                label: path.basename(filename),
                description: filename,
                filename: filename
            }));
            const selectedFiles = await vscode.window.showQuickPick(fileItems, {
                placeHolder: 'Select 2 or more files for multi-file overlay',
                canPickMany: true,
                matchOnDescription: true
            });
            if (!selectedFiles || selectedFiles.length < 2) {
                if (selectedFiles !== undefined) {
                    vscode.window.showWarningMessage('Overlay plots need at least 2 files.');
                }
                return;
            }
            const overlayPaths = selectedFiles.map(f => f.filename);
            for (const fp of overlayPaths) {
                try {
                    const headers = await parseCSVHeadersOnly(fp);
                    const physicalNeeded = collectPhysicalCsvColumnKeysForPlot(settings, headers).filter(
                        c => c !== ROW_NUM_NAME
                    );
                    const missing = physicalNeeded.filter(col => !headers.includes(col));
                    if (missing.length > 0) {
                        vscode.window.showErrorMessage(
                            `File "${path.basename(fp)}" is missing column(s): ${missing.join(', ')}`
                        );
                        return;
                    }
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    vscode.window.showErrorMessage(`Could not read "${path.basename(fp)}": ${msg}`);
                    return;
                }
            }
            const merged = new PlotSettings(
                settings.x,
                settings.y,
                settings.opts,
                settings.subplots,
                settings.subplotGroups,
                overlayPaths,
                settings.plotComputedColumns,
                settings.plotComputedColumnPrefix,
                settings.overlayAlignMode,
                false
            );
            await openOverlayFromSettings(merged);
            return;
        }

        if (settings && PlotSettings.isValid(settings) && PlotSettings.isOverlay(settings) && settings.overlayFiles) {
            for (const f of settings.overlayFiles) {
                try {
                    await vscode.workspace.fs.stat(vscode.Uri.file(f));
                } catch {
                    vscode.window.showErrorMessage(`Overlay plot: file not found: ${f}`);
                    return;
                }
            }
            for (const f of settings.overlayFiles) {
                const headers = await parseCSVHeadersOnly(f);
                const hasCols = headers.includes(settings.x) && settings.y.every(col => headers.includes(col));
                if (!hasCols) {
                    vscode.window.showErrorMessage(
                        `Overlay settings require columns in ${path.basename(f)}: ${settings.x}, ${settings.y.join(', ')}`
                    );
                    return;
                }
            }
            await openOverlayFromSettings(settings);
            return;
        }

        // Get all available files
        const filenames = await getWorkspaceFilenames(vscode);
        
        if (filenames.length === 0) {
            vscode.window.showWarningMessage('No supported files found in workspace.');
            return;
        }

        // Create file items for multi-select
        const fileItems = filenames.map(filename => ({
            label: path.basename(filename),
            description: filename,
            filename: filename
        }));

        // Show multi-select dialog
        const selectedItems = await vscode.window.showQuickPick(fileItems, {
            placeHolder: 'Select one or more files to create plots from',
            canPickMany: true,
            matchOnDescription: true
        });

        if (!selectedItems || selectedItems.length === 0) {
            return;
        }

        // Process each selected file
        let successCount = 0;
        let errorCount = 0;
        const errors: string[] = [];

        for (const item of selectedItems) {
            try {
                const uri = vscode.Uri.file(item.filename);
                
                // First, parse only the headers to validate settings
                const headers = await parseCSVHeadersOnly(uri.fsPath);
                const headerData: PlotFileData = { headers, rowData: [] };
                
                if (settings && PlotSettings.isValid(settings)) {
                    // Check if settings apply to the headers before parsing the full file
                    if (settings.appliesTo(headerData)) {
                        // Settings are valid, now parse the full file with progress reporting
                        const fileData: PlotFileData = await parseFile(uri.fsPath, {
                            onProgress: (progress: ParseProgress) => {
                                vscode.window.setStatusBarMessage(
                                    `Parsing ${path.basename(uri.fsPath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                                    1000
                                );
                            }
                        });
                        createChart(uri, settings, fileData);
                        successCount++;
                    } else {
                        const basename = path.basename(uri.fsPath);
                        const errorMsg = `Settings do not apply to ${basename}. Required columns: ${settings.x}, ${settings.y.join(', ')}`;
                        errors.push(errorMsg);
                        errorCount++;
                    }
                } else {
                    // No settings provided, parse full file and prompt for settings
                    const fileData: PlotFileData = await parseFile(uri.fsPath, {
                        onProgress: (progress: ParseProgress) => {
                            vscode.window.setStatusBarMessage(
                                `Parsing ${path.basename(uri.fsPath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                                1000
                            );
                        }
                    });
                    createChart(uri, undefined, fileData);
                    successCount++;
                }
            } catch (error) {
                const errorMsg = `Error parsing ${path.basename(item.filename)}: ${error}`;
                errors.push(errorMsg);
                errorCount++;
            }
        }

        // Show summary message
        if (successCount > 0 && errorCount === 0) {
            vscode.window.setStatusBarMessage(`Successfully created plots for ${successCount} file(s).`, 3000);
        } else if (successCount > 0 && errorCount > 0) {
            vscode.window.showWarningMessage(`Created plots for ${successCount} file(s), but ${errorCount} file(s) had errors.`);
        } else {
            vscode.window.showErrorMessage(`Failed to create plots for all ${selectedItems.length} selected file(s).`);
        }

        // Show detailed errors if any
        if (errors.length > 0) {
            const errorDetails = errors.join('\n');
            vscode.window.showErrorMessage(`Errors encountered:\n${errorDetails}`);
        }
    }

    async function createNewGrid(settings: GridSettings | undefined) {
        // Get all available files
        const filenames = await getWorkspaceFilenames(vscode);
        
        if (filenames.length === 0) {
            vscode.window.showWarningMessage('No supported files found in workspace.');
            return;
        }

        // Create file items for multi-select
        const fileItems = filenames.map(filename => ({
            label: path.basename(filename),
            description: filename,
            filename: filename
        }));

        // Show multi-select dialog
        const selectedItems = await vscode.window.showQuickPick(fileItems, {
            placeHolder: 'Select one or more files to create grids from',
            canPickMany: true,
            matchOnDescription: true
        });

        if (!selectedItems || selectedItems.length === 0) {
            return;
        }

        // Load user settings to merge with custom settings
        const userSettings = new UserSettings();
        
        // Process each selected file
        let successCount = 0;
        let errorCount = 0;
        const errors: string[] = [];

        for (const item of selectedItems) {
            try {
                const uri = vscode.Uri.file(item.filename);
                const resolved = plotTreeDataProvider.resolveEffectiveGridSettings(
                    uri.fsPath,
                    userSettings,
                    settings
                );
                const gridUserOptions = resolved.userOptions;
                
                // Parse headers first to determine visible columns
                const headers = await parseCSVHeadersOnly(uri.fsPath);
                let columnsToInclude: string[] | undefined = undefined;
                
                // Create temporary GridSettings with merged options for column filtering
                const effectiveSettings = new GridSettings(undefined, gridUserOptions);
                columnsToInclude = effectiveSettings.getColumnsToInclude(headers);
                
                // Log optimization when enabled
                if (columnsToInclude) {
                    console.log(`✓ Grid optimization for ${path.basename(uri.fsPath)}: parsing ${columnsToInclude.length} of ${headers.length} columns`);
                } else if (gridUserOptions.visibleColumns && gridUserOptions.visibleColumns.length > 0) {
                    console.warn(`✗ Grid optimization disabled for ${path.basename(uri.fsPath)} - visibleColumns specified but none matched headers`);
                }
                
                // Parse the full file with progress reporting
                let fileData: PlotFileData = await parseFile(uri.fsPath, {
                    onProgress: (progress: ParseProgress) => {
                        vscode.window.setStatusBarMessage(
                            `Parsing ${path.basename(uri.fsPath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                            1000
                        );
                    },
                    convertNumericColumns: true,
                    columnsToInclude: columnsToInclude
                });

                applyColumnTypesToPlotFileData(fileData, gridUserOptions.columnTypes, true);

                const effectiveGridSettings = settings
                    ? new GridSettings(resolved.gridOptions, gridUserOptions, settings.title)
                    : undefined;
                
                createAGGrid(uri, effectiveGridSettings, fileData);
                successCount++;
            } catch (error) {
                const errorMsg = `Error parsing ${path.basename(item.filename)}: ${error}`;
                errors.push(errorMsg);
                errorCount++;
            }
        }

        // Show summary message
        if (successCount > 0 && errorCount === 0) {
            vscode.window.setStatusBarMessage(`Successfully created grids for ${successCount} file(s).`, 3000);
        } else if (successCount > 0 && errorCount > 0) {
            vscode.window.showWarningMessage(`Created grids for ${successCount} file(s), but ${errorCount} file(s) had errors.`);
        } else {
            vscode.window.showErrorMessage(`Failed to create grids for all ${selectedItems.length} selected file(s).`);
        }

        // Show detailed errors if any
        if (errors.length > 0) {
            const errorDetails = errors.join('\n');
            vscode.window.showErrorMessage(`Errors encountered:\n${errorDetails}`);
        }
    }

    const GRID_CHUNK_SIZE = 10000;

    async function sendGridDataChunked(
        panel: vscode.WebviewPanel,
        gridInfo: { data: PlotFileData; gridOptions: any; userOptions: any; filename: string; rowCount: number; userSettings: any; statistics?: any }
    ) {
        const { data, ...metadata } = gridInfo;
        const totalRows = data.rowData.length;

        // Send init message with headers, column types, options — but no row data
        panel.webview.postMessage({
            command: 'createGridInit',
            data: {
                ...metadata,
                data: { headers: data.headers, rowData: [], columnTypes: data.columnTypes },
                totalRows
            }
        });

        // Send row chunks with small yields so the webview can render progressively
        for (let offset = 0; offset < totalRows; offset += GRID_CHUNK_SIZE) {
            const chunk = data.rowData.slice(offset, offset + GRID_CHUNK_SIZE);
            panel.webview.postMessage({
                command: 'createGridChunk',
                data: { rows: chunk, offset }
            });
            // Yield to event loop so webview can process and render the chunk
            await new Promise(resolve => setTimeout(resolve, 0));
        }

        // Signal completion
        panel.webview.postMessage({ command: 'createGridComplete' });
    }

    async function createAGGrid(arg: vscode.Uri | string | PlotTreeItem | undefined = undefined, 
                                gridSettings: GridSettings | undefined = undefined,
                                existingData: PlotFileData | undefined = undefined) {
        let filePath = getFilePath(arg);
        
        // Fallback: try active editor when invoked via keybinding
        if (filePath.length < 1 && !existingData) {
            const activeUri = getActiveFile(vscode);
            if (activeUri) {
                filePath = activeUri.fsPath;
            }
        }
        
        // Load user settings first to merge with custom settings
        const userSettings = new UserSettings();
        const resolved = plotTreeDataProvider.resolveEffectiveGridSettings(
            filePath.length > 1 ? filePath : '',
            userSettings,
            gridSettings
        );
        const gridOptions = resolved.gridOptions;
        const gridUserOptions = resolved.userOptions;

        // Add grid settings to tree if provided
        if (gridSettings) {
            plotTreeDataProvider.addGridItem(filePath, gridSettings);
        }
        
        // Determine which columns to parse based on MERGED settings
        let columnsToInclude: string[] | undefined = undefined;
        if (!existingData && filePath.length > 1) {
            // Parse headers first to determine visible columns
            const headers = await parseCSVHeadersOnly(filePath);
            
            // Create temporary GridSettings with merged options for column filtering
            const effectiveSettings = new GridSettings(undefined, gridUserOptions);
            columnsToInclude = effectiveSettings.getColumnsToInclude(headers);
            
            // Log optimization when enabled
            if (columnsToInclude) {
                console.log(`✓ Grid optimization: parsing ${columnsToInclude.length} of ${headers.length} columns: ${columnsToInclude.join(', ')}`);
            } else {
                console.log(`✗ Grid optimization disabled - parsing all ${headers.length} columns`);
                if (gridUserOptions.visibleColumns && gridUserOptions.visibleColumns.length > 0) {
                    console.warn(`Warning: visibleColumns specified but none matched file headers. Check column names for typos or case sensitivity.`);
                    console.warn(`  Requested: ${gridUserOptions.visibleColumns.join(', ')}`);
                }
            }
        }

        // Threshold-switched lazy path: CSV at/above lazyGridThresholdMb uses an
        // offset index + infinite row model instead of materializing every row.
        let lazyState: import('./panelRegistry').LazyGridState | undefined;
        let fileData: PlotFileData | undefined = existingData;
        let truncatedPreview = false;
        let previewTotalRows: number | undefined;

        if (!existingData && filePath.length > 1) {
            const resolvedPath = await resolveIndexableCsvPath(filePath, true);
            if (resolvedPath?.format === 'csv') {
                const decision = decideGridLoadMode(userSettings, {
                    sourcePath: filePath,
                    indexedPath: resolvedPath.path,
                    format: 'csv'
                });
                if (decision.mode === 'lazy') {
                    vscode.window.setStatusBarMessage(
                        `Indexing ${path.basename(filePath)} for lazy grid…`,
                        5000
                    );
                    lazyState = openLazyIndex(
                        decision.indexedPath,
                        userSettings,
                        columnsToInclude,
                        userSettings.csvDelimiter
                    );
                    if (resolvedPath.deleteAfter) {
                        // Index holds the converted file open; delete on panel dispose.
                        const toDelete = resolvedPath.deleteAfter;
                        const prevClose = lazyState.index.close.bind(lazyState.index);
                        lazyState.index.close = () => {
                            prevClose();
                            try { fs.unlinkSync(toDelete); } catch { /* ignore */ }
                        };
                    }
                    fileData = lazyGridShellData(lazyState.index, columnsToInclude);
                    applyColumnTypesToPlotFileData(fileData, gridUserOptions.columnTypes, true);
                }
            }
        }

        if (!fileData && !lazyState && filePath.length > 1) {
            fileData = await parseFile(filePath, {
                onProgress: (progress: ParseProgress) => {
                    vscode.window.setStatusBarMessage(
                        `Parsing ${path.basename(filePath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                        1000
                    );
                },
                convertNumericColumns: true,
                columnsToInclude
            });
        }

        if (fileData && !lazyState) {
            applyColumnTypesToPlotFileData(fileData, gridUserOptions.columnTypes, true);
            const decision = decideGridLoadMode(userSettings, {
                sourcePath: filePath,
                indexedPath: filePath,
                format: path.extname(filePath).toLowerCase() === '.json' ? 'json' : (isCsvLikePath(filePath) ? 'csv' : 'other'),
                rowCount: fileData.rowData.length
            });
            if (decision.mode === 'refuse') {
                const canLazy = isCsvLikePath(filePath);
                const choice = await promptClientSideRefuse(userSettings, {
                    filePath,
                    rowCount: fileData.rowData.length,
                    reason: decision.reason,
                    canLazy
                });
                if (!choice) {
                    return;
                }
                if (choice === 'lazy' && canLazy) {
                    const resolvedPath = await resolveIndexableCsvPath(filePath, true);
                    if (resolvedPath?.format === 'csv') {
                        lazyState = openLazyIndex(
                            resolvedPath.path,
                            userSettings,
                            columnsToInclude,
                            userSettings.csvDelimiter
                        );
                        fileData = lazyGridShellData(lazyState.index, columnsToInclude);
                        applyColumnTypesToPlotFileData(fileData, gridUserOptions.columnTypes, true);
                    }
                } else if (typeof choice === 'object') {
                    previewTotalRows = fileData.rowData.length;
                    fileData = truncateToPreview(fileData, choice.previewRows);
                    truncatedPreview = true;
                }
            } else if (decision.mode === 'lazy' && !lazyState) {
                // Size crossed the threshold but we already fully parsed (e.g. JSON
                // converter). Keep the client-side data we have.
            }
        }

        if (fileData) { 
            // Create a webview panel with the file data
            
            // Tab title: explicit saved grid preset only — auto-config merges options silently (keeps filename)
            const panelTitle = gridSettings?.title || ((filePath.length > 1) ? path.basename(filePath) : "New Grid Table");
            
            const panel = vscode.window.createWebviewPanel(
                'AGGrid',
                panelTitle,
                vscode.ViewColumn.One,
                {
                    enableScripts: true,
                    localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                    retainContextWhenHidden: userSettings.retainGridContextWhenHidden
                }
            );
            
            panel.iconPath = {
                light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-table-light.svg')),
                dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-table-dark.svg'))
            };

            activeGridPanel = panel;
            /** JSON snapshot of the grid settings this panel was opened from (for in-place config replace). */
            let sourceGridSettingsJson: string | undefined = gridSettings?.json;
            panel.onDidDispose(() => { if (activeGridPanel === panel) { activeGridPanel = undefined; } });
            panel.onDidDispose(() => { liveRefreshService.onConfigurationOrPanelsChanged(); });
            panel.onDidDispose(() => abortCsvExportSession(panel));
            panel.onDidChangeViewState(e => { if (e.webviewPanel.active) { activeGridPanel = panel; } });

            if (filePath.length > 1) {
                panelRegistry.registerGrid({
                    panel,
                    filePath,
                    gridSettings,
                    rowCount: lazyState ? lazyState.index.rowCount : fileData.rowData.length,
                    lazy: lazyState
                });
                liveRefreshService.onConfigurationOrPanelsChanged();
            }
            
            const statistics = (!lazyState && userSettings.computeColumnStatistics)
                ? buildGridStatisticsPresentation(fileData, computeColumnStatistics(fileData), gridOptions)
                : undefined;
            const rowCount = lazyState ? lazyState.index.rowCount : fileData.rowData.length;
            const gridInfo = withGridLiveRefreshPayload({
                data : fileData,
                gridOptions : gridOptions,
                userOptions : gridUserOptions,
                filename : filePath,
                rowCount,
                userSettings : userSettings,
                statistics : statistics,
                lazy: !!lazyState,
                lazyBlockSize: lazyState?.blockSize,
                truncatedPreview: truncatedPreview || undefined,
                totalRows: truncatedPreview ? previewTotalRows : rowCount
            }, userSettings, panelRegistry.findGridByPanel(panel));

            panel.webview.onDidReceiveMessage(async message => {
                if (completeGridRpcRequest(message)) {
                    return;
                }
                if (await handleCsvExportHostMessage(panel, message)) {
                    return;
                }
                switch (message.command) {
                    case 'refreshGrid': {
                        const gridEntry = panelRegistry.findGridByPanel(panel);
                        if (!gridEntry) {
                            break;
                        }
                        try {
                            await reloadGridPanel(gridEntry);
                        } catch (err) {
                            const msg = err instanceof Error ? err.message : String(err);
                            notifyGridLiveRefreshStatus(panel, { ok: false, error: msg });
                            vscode.window.showErrorMessage(`Refresh grid failed: ${msg}`);
                        }
                        break;
                    }
                    case 'setLiveRefresh': {
                        const gridEntry = panelRegistry.findGridByPanel(panel);
                        if (gridEntry && typeof message.enabled === 'boolean') {
                            gridEntry.liveRefreshEnabled = message.enabled;
                            liveRefreshService.onConfigurationOrPanelsChanged();
                            panel.webview.postMessage({
                                command: 'liveRefreshConfig',
                                workspaceEnabled: userSettings.liveRefreshEnabled,
                                panelEnabled: gridEntry.liveRefreshEnabled
                            });
                        }
                        break;
                    }
                    case 'initComplete':
                        try {
                            if (lazyState) {
                                panel.webview.postMessage({
                                    command: 'createGridInfinite',
                                    data: gridInfo
                                });
                            } else if (fileData.rowData.length > 50000) {
                                await sendGridDataChunked(panel, gridInfo);
                            } else {
                                panel.webview.postMessage({ command: 'createGrid', data: gridInfo });
                            }
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error loading Grid: ${errorMessage}`);
                        }
                        break;
                    case 'vsplotterLazyGridExportCsv': {
                        const gridEntry = panelRegistry.findGridByPanel(panel);
                        if (!gridEntry?.lazy) {
                            vscode.window.showErrorMessage('CSV export unavailable (grid is not lazy).');
                            break;
                        }
                        const save = message.save === true;
                        const headers = Array.isArray(message.headers) ? message.headers as string[] : [];
                        const delimiter = typeof message.delimiter === 'string' && message.delimiter
                            ? message.delimiter
                            : ',';
                        const view: LazyPlotView = {
                            sortModel: Array.isArray(message.sortModel) ? message.sortModel : undefined,
                            quickFilterText: typeof message.quickFilterText === 'string'
                                ? message.quickFilterText
                                : undefined
                        };
                        const resolvedOpts = plotTreeDataProvider.resolveEffectiveGridSettings(
                            gridEntry.filePath,
                            new UserSettings(),
                            gridEntry.gridSettings
                        );
                        if (!save) {
                            const probe = serveLazyGridRows(
                                gridEntry.lazy,
                                { startRow: 0, endRow: 0, sortModel: view.sortModel, quickFilterText: view.quickFilterText },
                                resolvedOpts.userOptions
                            );
                            if (probe.totalRows > 200000) {
                                vscode.window.showWarningMessage(
                                    `${probe.totalRows.toLocaleString()} rows is too large to copy. Use Save.`
                                );
                                break;
                            }
                            const parts: string[] = [];
                            streamLazyGridCsv(gridEntry.lazy, s => parts.push(s), {
                                headers,
                                delimiter,
                                bom: false,
                                sortModel: view.sortModel,
                                quickFilterText: view.quickFilterText,
                                userOptions: resolvedOpts.userOptions
                            });
                            await vscode.env.clipboard.writeText(parts.join(''));
                            vscode.window.setStatusBarMessage(
                                `Copied ${probe.totalRows.toLocaleString()} rows to clipboard`,
                                4000
                            );
                            break;
                        }
                        const suggested = path.basename(gridEntry.filePath, path.extname(gridEntry.filePath)) + '-export.csv';
                        const saveUri = await vscode.window.showSaveDialog({
                            saveLabel: 'Save CSV',
                            defaultUri: vscode.Uri.file(suggested),
                            filters: { CSV: ['csv'] }
                        });
                        if (!saveUri) {
                            break;
                        }
                        const stream = fs.createWriteStream(saveUri.fsPath, { encoding: 'utf8' });
                        const n = streamLazyGridCsv(gridEntry.lazy, s => stream.write(s), {
                            headers,
                            delimiter,
                            bom: true,
                            sortModel: view.sortModel,
                            quickFilterText: view.quickFilterText,
                            userOptions: resolvedOpts.userOptions
                        });
                        await new Promise<void>((resolve, reject) => {
                            stream.end(() => resolve());
                            stream.on('error', reject);
                        });
                        vscode.window.setStatusBarMessage(`Saved ${n.toLocaleString()} rows`, 4000);
                        break;
                    }
                    case 'vsplotterGridGetRows': {
                        const gridEntry = panelRegistry.findGridByPanel(panel);
                        const requestId = message.requestId;
                        try {
                            if (!gridEntry?.lazy) {
                                throw new Error('Grid is not in lazy mode');
                            }
                            const resolvedOpts = plotTreeDataProvider.resolveEffectiveGridSettings(
                                gridEntry.filePath,
                                new UserSettings(),
                                gridEntry.gridSettings
                            );
                            const typed = serveLazyGridRows(
                                gridEntry.lazy,
                                {
                                    startRow: Number(message.startRow) || 0,
                                    endRow: Number(message.endRow) || 0,
                                    sortModel: Array.isArray(message.sortModel) ? message.sortModel : undefined,
                                    quickFilterText: typeof message.quickFilterText === 'string'
                                        ? message.quickFilterText
                                        : undefined
                                },
                                resolvedOpts.userOptions
                            );
                            panel.webview.postMessage({
                                command: 'vsplotterGridGetRowsResult',
                                requestId,
                                rows: typed.rows,
                                lastRow: typed.lastRow,
                                totalRows: typed.totalRows
                            });
                        } catch (err) {
                            panel.webview.postMessage({
                                command: 'vsplotterGridGetRowsResult',
                                requestId,
                                error: err instanceof Error ? err.message : String(err)
                            });
                        }
                        break;
                    }
                    case 'plotFromGrid':
                        try {
                            // Build opts with custom labels if provided
                            let plotOpts: any = undefined;
                            if (message.data.xLabel || message.data.yLabels) {
                                plotOpts = {
                                    series: [
                                        { label: message.data.xLabel || message.data.x }
                                    ].concat((message.data.yLabels || message.data.y).map((label: string, index: number) => {
                                        const colorIndex = index % userSettings.seriesColors.length;
                                        return {
                                            label: label,
                                            stroke: userSettings.seriesColors[colorIndex][0],
                                            fill: userSettings.seriesColors[colorIndex][1]
                                        };
                                    }))
                                };
                            }
                            
                            const settings = PlotSettings.fromJSON({
                                x: message.data.x,
                                y: message.data.y,
                                opts: plotOpts,
                                subplots: message.data.subplots,
                                subplotGroups: message.data.subplotGroups
                            });
                            const gridEntry = panelRegistry.findGridByPanel(panel);
                            const lazy = gridEntry?.lazy || lazyState;
                            const filtered = message.data.filteredData as PlotFileData | undefined;
                            const filteredSent = !!(filtered && Array.isArray(filtered.rowData));
                            const filteredCount = filteredSent ? plotFileRowCount(filtered!) : -1;
                            // Lazy / infinite grids must read from the offset index. The
                            // webview only has a scroll cache (often 0 rows), which used to
                            // surface as "Plotting 0 rows from grid" after the extract RPC.
                            const useLazyExtract = gridPlotNeedsHostExtract({
                                hasLazyIndex: !!lazy,
                                messageSaysLazy: !!message.data.lazy,
                                hostRowCount: plotFileRowCount(fileData)
                            });
                            const finishGridPlot = async (dataToPlot: PlotFileData, n: number) => {
                                await createChart(filePath, settings, dataToPlot, {
                                    linkedGridPanel: panel
                                });
                                try {
                                    panel.webview.postMessage({
                                        command: 'plotFromGridDone',
                                        rowCount: n
                                    });
                                } catch {
                                    /* panel disposed */
                                }
                                vscode.window.setStatusBarMessage(
                                    `Opened plot from ${n.toLocaleString()} grid rows`,
                                    4000
                                );
                            };
                            if (useLazyExtract) {
                                await vscode.window.withProgress(
                                    { location: vscode.ProgressLocation.Window, title: 'VSPlotter' },
                                    async (progress) => {
                                        const report = (msg: string) => {
                                            progress.report({ message: msg });
                                            vscode.window.setStatusBarMessage(msg, 8000);
                                            try {
                                                panel.webview.postMessage({
                                                    command: 'plotFromGridProgress',
                                                    message: msg
                                                });
                                            } catch {
                                                /* panel disposed */
                                            }
                                        };
                                        const indexed = lazy?.index.rowCount ?? 0;
                                        report(
                                            indexed > 0
                                                ? `Reading ${indexed.toLocaleString()} rows from grid…`
                                                : 'Reading plot columns from grid…'
                                        );
                                        await yieldToUi();
                                        const dataToPlot = await extractPlotDataForGridPanel(
                                            panel,
                                            message.data.x,
                                            message.data.y,
                                            {
                                                sortModel: Array.isArray(message.data.sortModel)
                                                    ? message.data.sortModel
                                                    : undefined,
                                                quickFilterText: typeof message.data.quickFilterText === 'string'
                                                    ? message.data.quickFilterText
                                                    : undefined
                                            },
                                            {
                                                lazy,
                                                onProgress: (done, total) =>
                                                    report(formatLazyPlotReadStatus(done, total))
                                            }
                                        );
                                        const n = plotFileRowCount(dataToPlot);
                                        if (n <= 0) {
                                            throw new Error(
                                                'No rows to plot from this grid (sort/filter may have excluded every row).'
                                            );
                                        }
                                        report(`Building plot from ${n.toLocaleString()} rows…`);
                                        await yieldToUi();
                                        await finishGridPlot(dataToPlot, n);
                                    }
                                );
                            } else if (filteredCount === 0) {
                                vscode.window.showWarningMessage(
                                    'No rows to plot from this grid (sort/filter may have excluded every row).'
                                );
                                try {
                                    panel.webview.postMessage({
                                        command: 'plotFromGridDone',
                                        error: 'No rows to plot'
                                    });
                                } catch {
                                    /* panel disposed */
                                }
                                break;
                            } else {
                                const dataToPlot = filteredCount > 0 ? filtered! : fileData;
                                const n = plotFileRowCount(dataToPlot);
                                if (n <= 0) {
                                    vscode.window.showWarningMessage(
                                        'No rows to plot from this grid. If this is a large lazy-loaded file, reload the grid and try again.'
                                    );
                                    try {
                                        panel.webview.postMessage({
                                            command: 'plotFromGridDone',
                                            error: 'No rows to plot'
                                        });
                                    } catch {
                                        /* panel disposed */
                                    }
                                    break;
                                }
                                vscode.window.setStatusBarMessage(
                                    `Opening plot from ${n.toLocaleString()} grid rows…`,
                                    3000
                                );
                                await finishGridPlot(dataToPlot, n);
                            }
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            try {
                                panel.webview.postMessage({
                                    command: 'plotFromGridDone',
                                    error: errorMessage
                                });
                            } catch {
                                /* panel disposed */
                            }
                            vscode.window.showErrorMessage(`Error create Plot from Grid: ${errorMessage}`);
                        }
                        break;
                    case 'loadGridSettings':
                        try {
                            const options: vscode.OpenDialogOptions = {
                                canSelectMany: false,
                                openLabel: 'Load Grid Settings',
                                filters: {
                                    'JSON': ['json']
                                }
                            };
                            
                            vscode.window.showOpenDialog(options).then(async fileUri => {
                                if (fileUri && fileUri[0]) {
                                    const fs = require('fs');
                                    const settingsContent = fs.readFileSync(fileUri[0].fsPath, 'utf8');
                                    const loadedSettings = JSON.parse(settingsContent);
                                    
                                    // Merge loaded settings with current data
                                    const gridOptions = loadedSettings.gridOptions || userSettings.gridOptions;
                                    const gridUserOptions = loadedSettings.userOptions || userSettings.gridUserOptions;
                                    const settingsTitle = loadedSettings.title || path.basename(fileUri[0].fsPath, '.json');
                                    
                                    // Create GridSettings object and add to tree
                                    const loadedGridSettings = new GridSettings(gridOptions, gridUserOptions, settingsTitle);
                                    plotTreeDataProvider.addGridItem(filePath, loadedGridSettings);
                                    sourceGridSettingsJson = loadedGridSettings.json;
                                    
                                    const gridInfo = withGridLiveRefreshPayload({
                                        data: fileData,
                                        gridOptions: gridOptions,
                                        userOptions: gridUserOptions,
                                        filename: filePath,
                                        rowCount: fileData.rowData.length,
                                        userSettings: userSettings,
                                        statistics: userSettings.computeColumnStatistics
                                            ? buildGridStatisticsPresentation(
                                                fileData,
                                                computeColumnStatistics(fileData),
                                                gridOptions
                                            )
                                            : undefined
                                    }, userSettings, panelRegistry.findGridByPanel(panel));
                                    
                                    if (fileData.rowData.length > 50000) {
                                        await sendGridDataChunked(panel, gridInfo);
                                    } else {
                                        panel.webview.postMessage({ command: 'createGrid', data: gridInfo });
                                    }
                                    vscode.window.showInformationMessage('Grid settings loaded and saved to tree');
                                }
                            });
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error loading grid settings: ${errorMessage}`);
                        }
                        break;
                    case 'saveGridSettings':
                        try {
                            const options: vscode.SaveDialogOptions = {
                                saveLabel: 'Save Grid Settings',
                                filters: {
                                    'JSON': ['json']
                                },
                                defaultUri: vscode.Uri.file('grid-settings.json')
                            };
                            
                            vscode.window.showSaveDialog(options).then(fileUri => {
                                if (fileUri) {
                                    const fs = require('fs');
                                    const json = JSON.stringify(message.data.settings, null, 2);
                                    fs.writeFileSync(fileUri.fsPath, json, 'utf8');
                                    vscode.window.showInformationMessage(`Grid settings saved to ${fileUri.fsPath}`);
                                }
                            });
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error saving grid settings: ${errorMessage}`);
                        }
                        break;
                    case 'saveGridSettingsToConfig': {
                        try {
                            if (!filePath || filePath.length < 1) {
                                panel.webview.postMessage({
                                    command: 'gridSettingsSaveResult',
                                    ok: false,
                                    error: 'No file associated with this grid'
                                });
                                vscode.window.showWarningMessage(
                                    'Cannot save grid view to auto-plot config: no file is associated with this grid.'
                                );
                                break;
                            }

                            const raw = message.data?.settings;
                            if (!raw || !GridSettings.isValid(raw)) {
                                panel.webview.postMessage({
                                    command: 'gridSettingsSaveResult',
                                    ok: false,
                                    error: 'Invalid grid settings'
                                });
                                vscode.window.showErrorMessage('Invalid grid settings; nothing was saved.');
                                break;
                            }

                            const defaultTitle =
                                (typeof raw.title === 'string' &&
                                    raw.title.trim() &&
                                    raw.title.trim() !== 'Grid Settings')
                                    ? raw.title.trim()
                                    : `${path.basename(filePath, path.extname(filePath))} grid`;
                            const titleInput = await vscode.window.showInputBox({
                                prompt: 'Name for this grid view in the auto-plot config',
                                value: defaultTitle,
                                placeHolder: 'e.g. Live refresh demo columns',
                                validateInput: (v) =>
                                    v.trim().length === 0 ? 'Name cannot be empty' : undefined
                            });
                            if (titleInput === undefined) {
                                panel.webview.postMessage({
                                    command: 'gridSettingsSaveResult',
                                    ok: false,
                                    error: 'Save cancelled'
                                });
                                break;
                            }

                            const userOptions = {
                                ...(raw.userOptions || {}),
                                // Always persist view state so later merges overwrite earlier
                                // earlier auto-config merges (omitted visibleColumns would leave stale ones).
                                visibleColumns: Array.isArray(raw.userOptions?.visibleColumns)
                                    ? raw.userOptions.visibleColumns
                                    : undefined,
                                columnFilters:
                                    raw.userOptions?.columnFilters &&
                                    typeof raw.userOptions.columnFilters === 'object'
                                        ? raw.userOptions.columnFilters
                                        : {}
                            };
                            const next = new GridSettings(
                                raw.gridOptions,
                                userOptions,
                                titleInput.trim()
                            );
                            let previous: GridSettings | undefined;
                            if (sourceGridSettingsJson) {
                                try {
                                    const prevRaw = JSON.parse(sourceGridSettingsJson);
                                    if (GridSettings.isValid(prevRaw)) {
                                        previous = gridSettingsFromPlain(prevRaw);
                                    }
                                } catch {
                                    // ignore malformed snapshot
                                }
                            }

                            const persistResult = await persistAutoPlotEntryToWorkspace({
                                filePath,
                                kind: 'grid',
                                next: next.toJSON() as Record<string, unknown>,
                                previous: previous
                                    ? (previous.toJSON() as Record<string, unknown>)
                                    : undefined,
                                displayName: titleInput.trim()
                            });
                            if (persistResult.ok) {
                                sourceGridSettingsJson = next.json;
                                panel.webview.postMessage({
                                    command: 'gridSettingsSaveResult',
                                    ok: true
                                });
                            } else {
                                panel.webview.postMessage({
                                    command: 'gridSettingsSaveResult',
                                    ok: false,
                                    error: persistResult.cancelled
                                        ? 'Save cancelled'
                                        : persistResult.error || 'Save failed'
                                });
                            }
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(
                                `Error saving grid view to auto-plot config: ${errorMessage}`
                            );
                            panel.webview.postMessage({
                                command: 'gridSettingsSaveResult',
                                ok: false,
                                error: errorMessage
                            });
                        }
                        break;
                    }
                    case 'analyzePlotComputedExpr': {
                        const expr = typeof message.expr === 'string' ? message.expr : '';
                        const host = message.host === 'grid' ? 'grid' : 'chart';
                        const requestId = message.requestId;
                        const r = analyzePlotComputedExprForBridge(expr, host);
                        panel.webview.postMessage({
                            command: 'plotExprAnalyzed',
                            requestId,
                            ok: r.ok,
                            error: r.error,
                            references: r.references
                        });
                        break;
                    }
                }
            });

            const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
                path.join(context.extensionPath, 'media'))).toString();

            // Read the HTML content from grid.html
            const htmlFilePath = path.join(context.extensionPath, 'media', 'grid.html');
            fs.readFile(htmlFilePath, 'utf8', (err, htmlContent) => {
                if (err) {
                    vscode.window.showErrorMessage(`Error loading HTML file: ${err.message}`);
                    return;
                }
                panel.webview.html = rewriteWebviewMediaRelativeUrls(htmlContent, mediaUri);
            });
        }
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createChart',  createChart));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createNewChart',  createNewChart));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createNewGrid',  createNewGrid));

    // Register the plotTreeDataProvider before initialize so collapseAll can run.
    const treeView = vscode.window.createTreeView('vsplotterPlots', {
        treeDataProvider: plotTreeDataProvider,
        showCollapseAll: true,
        manageCheckboxStateManually: false
    });
    setPlotsTreeView(treeView);

    // Initialize the file explorer in the background (non-blocking). Always
    // collapse after the first scan so the tree does not open fully expanded.
    plotTreeDataProvider.initialize().then(() => collapsePlotsTreeView()).catch(error => {
        console.error('Error initializing file explorer:', error);
    });

    // Add the treeView to subscriptions so it gets disposed automatically
    context.subscriptions.push(treeView);
    context.subscriptions.push({ dispose: () => setPlotsTreeView(undefined) });
    
    // Add plotTreeDataProvider to subscriptions for proper disposal
    context.subscriptions.push(plotTreeDataProvider);

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('vsplotter.openInSubPlots')) {
                plotTreeDataProvider.refresh();
            }
            if (e.affectsConfiguration('vsplotter.dashboard.oversizeOpen')) {
                const raw = vscode.workspace.getConfiguration('vsplotter').get('dashboard.oversizeOpen');
                if (raw === 'prompt') {
                    writeDashboardOversizeLastChoice(undefined);
                }
            }
            if (e.affectsConfiguration('vsplotter.liveRefresh')) {
                liveRefreshService.syncWatchers();
            }
            if (
                e.affectsConfiguration('vsplotter.formatHandlers') ||
                e.affectsConfiguration('vsplotter.formats') ||
                e.affectsConfiguration('vsplotter.builtinFormats') ||
                e.affectsConfiguration('vsplotter.fileExtensions')
            ) {
                const settings = new UserSettings();
                syncFormatRegistry(
                    plotTreeDataProvider.getAutoPlotConfigs() as Array<Record<string, unknown>>,
                    settings.formatHandlers,
                    {
                        extensionPath: context.extensionPath,
                        builtinParquetEnabled: settings.builtinFormatsParquet
                    }
                );
                void updateSupportedExtensionsContext();
                liveRefreshService.rebuildWatchers();
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.cleanConvertedOutputs', async () => {
            const n = cleanConvertedOutputs();
            vscode.window.showInformationMessage(
                n > 0
                    ? `Deleted ${n} converted output file(s).`
                    : 'No converted output files to clean.'
            );
        })
    );

    // Rebuild live-refresh watchers when format handlers change via vsplotter.json reload
    const formatReg = getFormatRegistry();
    if (formatReg) {
        context.subscriptions.push(
            formatReg.onDidChange(() => {
                void updateSupportedExtensionsContext();
                liveRefreshService.rebuildWatchers();
            })
        );
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.openChartPlotSettings', async (tab?: string) => {
            const entry =
                lastActiveChartEntry ??
                panelRegistry.getCharts().find(c => c.panel.active) ??
                panelRegistry.getCharts()[0];
            if (!entry) {
                vscode.window.showWarningMessage('No open plot to edit.');
                return;
            }
            entry.panel.reveal(entry.panel.viewColumn, false);
            entry.panel.webview.postMessage({
                command: 'openPlotSettings',
                tab: typeof tab === 'string' && tab.length ? tab : undefined
            });
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.refreshPlot', async () => {
            const entry =
                lastActiveChartEntry ??
                panelRegistry.getCharts().find(c => c.panel.active) ??
                panelRegistry.getCharts()[0];
            if (!entry) {
                vscode.window.showWarningMessage('No open plot to refresh.');
                return;
            }
            try {
                await reloadChartPanel(entry);
                notifyChartLiveRefreshStatus(entry.panel, { ok: true });
                vscode.window.setStatusBarMessage('Plot refreshed', 2000);
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                notifyChartLiveRefreshStatus(entry.panel, { ok: false, error: msg });
                vscode.window.showErrorMessage(`Refresh plot failed: ${msg}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.deleteItem', (item: PlotTreeItem) => {
            plotTreeDataProvider.deleteItem(item);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.refreshExplorer', async () => {
            await plotTreeDataProvider.initialize();
            await collapsePlotsTreeOnRefresh();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createAGGrid',  createAGGrid));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showSampleGrid', async () => {
            createAGGrid(path.join(context.extensionPath, 'media', 'data', 'sampledata.csv'));
        }
    ));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.plotFromGrid', () => {
            if (activeGridPanel) {
                activeGridPanel.webview.postMessage({ command: 'triggerPlotSelectedColumns' });
            } else {
                vscode.window.showWarningMessage('No active grid table. Open a grid first.');
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.saveConfigToFile', async () => {
            try {
                // Get current auto-plot configurations (same source as main)
                const currentConfigs = (plotTreeDataProvider as any)._autoPlotConfigs as AutoPlotConfig[];
                const dashboards = plotTreeDataProvider.getDashboards();
                const templates = plotTreeDataProvider.getTemplates();
                const hasSettingsRootPlots = plotTreeDataProvider.settingsRoot.children.some(
                    c => c.settings && 'x' in c.settings
                );
                const hasGridSettings = plotTreeDataProvider.gridSettingsRoot.children.length > 0;

                if (
                    (!currentConfigs || currentConfigs.length === 0) &&
                    dashboards.length === 0 &&
                    templates.length === 0 &&
                    !hasSettingsRootPlots &&
                    !hasGridSettings
                ) {
                    vscode.window.showWarningMessage('No auto-plot configurations found to save.');
                    return;
                }

                const mergedConfig = assembleMergedAutoPlotConfig(plotTreeDataProvider);

                const workspaceConfigPath = getWorkspaceVsplotterConfigPath();
                const defaultUri = workspaceConfigPath
                    ? vscode.Uri.file(workspaceConfigPath)
                    : vscode.Uri.file('vsplotter.json');

                // Show save dialog (defaults to workspace .vscode/vsplotter.json)
                const uri = await vscode.window.showSaveDialog({
                    defaultUri,
                    filters: {
                        'JSON Files': ['json'],
                        'All Files': ['*']
                    },
                    saveLabel: 'Save Auto-Plot Configuration'
                });

                if (uri) {
                    const configJson = JSON.stringify(mergedConfig, null, 2) + '\n';
                    try {
                        fs.mkdirSync(path.dirname(uri.fsPath), { recursive: true });
                    } catch {
                        // directory may already exist
                    }
                    const writingWorkspaceConfig =
                        !!workspaceConfigPath &&
                        path.normalize(uri.fsPath) === path.normalize(workspaceConfigPath);

                    if (writingWorkspaceConfig) {
                        // Suppress the file watcher and reload once so applying auto-plots
                        // does not race tree registration (explorer::… already registered).
                        await plotTreeDataProvider.withConfigWatcherSuppressed(async () => {
                            await vscode.workspace.fs.writeFile(
                                uri,
                                new TextEncoder().encode(configJson)
                            );
                            await plotTreeDataProvider.reloadAutoPlotConfigs();
                        });
                    } else {
                        await vscode.workspace.fs.writeFile(
                            uri,
                            new TextEncoder().encode(configJson)
                        );
                    }
                    vscode.window.showInformationMessage(
                        `Auto-plot configuration saved to ${uri.fsPath}`
                    );
                }
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to save configuration: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.loadConfigFromFile', async () => {
            try {
                // Show open dialog
                const uri = await vscode.window.showOpenDialog({
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    filters: {
                        'JSON Files': ['json'],
                        'All Files': ['*']
                    }
                });

                if (uri && uri.length > 0) {
                    const fileUri = uri[0];
                    const fileData = await vscode.workspace.fs.readFile(fileUri);
                    const configText = Buffer.from(fileData).toString('utf8');
                    const config: AutoPlotConfig = JSON.parse(configText);

                    // Validate the configuration
                    const provider = plotTreeDataProvider as any;
                    if (!provider.validateAutoPlotConfig || !provider.validateAutoPlotConfig(config)) {
                        vscode.window.setStatusBarMessage('Invalid configuration file format. Please check the JSON structure.', 3000);
                        return;
                    }

                    const workspaceConfigPath = getWorkspaceVsplotterConfigPath();
                    if (workspaceConfigPath) {
                        // Merge the loaded config into .vscode/vsplotter.json and reload through
                        // the normal pipeline so reserved sections (__formats__, __dashboards__,
                        // __templates__) are registered too — applying only plot/overlay configs
                        // in memory would silently drop them.
                        provider._autoPlotConfigs = [...provider._autoPlotConfigs, config];
                        const mergedConfig = assembleMergedAutoPlotConfig(plotTreeDataProvider);
                        const configJson = JSON.stringify(mergedConfig, null, 2) + '\n';
                        try {
                            fs.mkdirSync(path.dirname(workspaceConfigPath), { recursive: true });
                        } catch {
                            // directory may already exist
                        }
                        await plotTreeDataProvider.withConfigWatcherSuppressed(async () => {
                            await vscode.workspace.fs.writeFile(
                                vscode.Uri.file(workspaceConfigPath),
                                new TextEncoder().encode(configJson)
                            );
                            await plotTreeDataProvider.reloadAutoPlotConfigs();
                        });
                        vscode.window.setStatusBarMessage(
                            `Auto-plot configuration from ${path.basename(fileUri.fsPath)} merged into ${workspaceConfigPath}`,
                            5000
                        );
                    } else {
                        // No workspace folder to persist into: apply in memory, including formats.
                        provider._autoPlotConfigs = [config];
                        plotTreeDataProvider.withTreeRefreshSuspended(() => {
                            provider.applyAutoPlotConfigsToAllFiles(require('vscode'));
                            provider.applyOverlayAutoConfigs();
                        });
                        const fmtSettings = new UserSettings();
                        syncFormatRegistry(
                            provider._autoPlotConfigs,
                            fmtSettings.formatHandlers,
                            {
                                extensionPath: context.extensionPath,
                                builtinParquetEnabled: fmtSettings.builtinFormatsParquet
                            }
                        );
                        void updateSupportedExtensionsContext(vscode);
                        plotTreeDataProvider.refresh();
                        vscode.window.setStatusBarMessage(`Auto-plot configuration loaded from ${path.basename(fileUri.fsPath)}`, 3000);
                    }
                }
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to load configuration: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.openSettings', async () => {
            try {
                // Open VS Code settings and filter to VSPlotter settings
                await vscode.commands.executeCommand('workbench.action.openSettings', 'vsplotter');
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to open settings: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.cancelRefresh', async () => {
            try {
                plotTreeDataProvider.fileExplorerRoot.cancelScan();
                vscode.window.setStatusBarMessage('File explorer refresh cancelled', 3000);
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to cancel refresh: ${error}`);
            }
        })
    );

    // Helper function to create a plot panel
    async function createPlotPanel(plotInfo: PlotInfo, filePath: string, userSettings: UserSettings) {
        const panelTitle = `${plotInfo.settings.title}`;
        const panel = vscode.window.createWebviewPanel(
            'uPlotChart',
            panelTitle,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                retainContextWhenHidden: userSettings.retainPlotContextWhenHidden
            }
        );
        
        panel.iconPath = {
            light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-light.svg')),
            dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-dark.svg'))
        };

        const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
            path.join(context.extensionPath, 'media'))).toString();

        const chartState: ChartPanelState = {
            plotInfo,
            filePath: filePath.length > 0 ? filePath : undefined,
            dataSource: 'file'
        };
        registerChartWebviewPanel(panel, chartState, userSettings);

        const htmlFilePath = path.join(context.extensionPath, 'media', 'chart.html');
        panel.webview.html = getWebviewContentFromFile(mediaUri, htmlFilePath);
    }

    async function openOverlayFromSettings(settings: PlotSettings) {
        if (!PlotSettings.isOverlay(settings) || !settings.overlayFiles) {
            vscode.window.showErrorMessage('Invalid overlay plot settings.');
            return;
        }
        for (const f of settings.overlayFiles) {
            try {
                await vscode.workspace.fs.stat(vscode.Uri.file(f));
            } catch {
                vscode.window.showErrorMessage(`Overlay plot: file not found: ${f}`);
                return;
            }
        }
        const userSettings = new UserSettings();
        try {
            const plotInfo = await createOverlayPlotInfo(settings, {
                onProgress: (progress: ParseProgress) => {
                    vscode.window.setStatusBarMessage(
                        `Parsing overlay: ${progress.percentage.toFixed(1)}%`,
                        1000
                    );
                }
            });
            await createPlotPanel(plotInfo, settings.overlayFiles[0], userSettings);
            plotTreeDataProvider.addOverlayPlot(plotInfo.settings);
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Overlay plot: ${errorMessage}`);
        }
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.openOverlayPlot', async (settings: PlotSettings) => {
            await openOverlayFromSettings(settings);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.openAllSavedPlots', async (arg: vscode.Uri | string | PlotTreeItem | undefined = undefined) => {
            try {
                let filePath = getFilePath(arg);
                
                // If no file path provided, show file picker
                if (filePath.length < 1) {
                    const uri = await showFileQuickPick();
                    if (uri) {
                        filePath = uri.fsPath;
                    } else {
                        return;
                    }
                }

                // Check if there are saved plots for this file
                if (!plotTreeDataProvider.savedPlotsRoot.hasSavedPlotsForFile(filePath)) {
                    vscode.window.showWarningMessage(`No saved plots found for file: ${path.basename(filePath)}`);
                    return;
                }

                const userSettings = new UserSettings();
                const savedPlots = plotTreeDataProvider.savedPlotsRoot.getSavedPlotsForFile(filePath);
                
                // Start parsing file in the background (don't await yet)
                const plotInfosPromise = createAllSavedPlotsForFile(filePath, userSettings.enumerateStrings, vscode);

                // If there are more plots than the max, show quick pick while parsing happens in background
                let selectedIndices: number[] | undefined;
                if (savedPlots.length > userSettings.defaultOpenAllPlotsMax) {
                    const plotItems = savedPlots.map((plot, index) => {
                        const isPlotSettings = plot.settings && 'x' in plot.settings && 'y' in plot.settings;
                        const plotSettings = isPlotSettings ? plot.settings as PlotSettings : null;
                        return {
                            label: plot.settings?.title || `Plot ${index + 1}`,
                            description: plotSettings ? `X: ${plotSettings.x}, Y: ${plotSettings.y.join(', ')}` : '',
                            index: index
                        };
                    });

                    const selected = await vscode.window.showQuickPick(plotItems, {
                        canPickMany: true,
                        placeHolder: `Select one or more plots to open (${savedPlots.length} total)`
                    });

                    if (!selected || selected.length === 0) {
                        return; // User cancelled or selected nothing
                    }

                    selectedIndices = selected.map(item => item.index);
                }

                // Now wait for the parsing to complete
                const plotInfos = await plotInfosPromise;
                
                if (plotInfos.length === 0) {
                    vscode.window.showWarningMessage(`No valid plots could be created for file: ${path.basename(filePath)}`);
                    return;
                }

                // Filter to only selected plots (or all if no selection was needed)
                const plotsToOpen = selectedIndices 
                    ? selectedIndices.map(i => plotInfos[i]).filter(p => p !== undefined)
                    : plotInfos;

                // Create a webview panel for each plot
                for (const plotInfo of plotsToOpen) {
                    await createPlotPanel(plotInfo, filePath, userSettings);
                }

                vscode.window.setStatusBarMessage(`Opened ${plotsToOpen.length} saved plot(s) for ${path.basename(filePath)}`, 3000);
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Error opening saved plots: ${errorMessage}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'vsplotter.savePlotToWorkspace',
            async (arg?: PlotTreeItem | vscode.Uri | string) => {
                try {
                    if (arg && (arg as PlotTreeItem).settings && 'x' in ((arg as PlotTreeItem).settings as object)) {
                        const item = arg as PlotTreeItem;
                        const settings = item.settings as PlotSettings;
                        const filePath = item.filename || '';
                        if (!filePath) {
                            vscode.window.showWarningMessage(
                                'Save this plot from an open chart (or a plot nested under a file) so it can be anchored to a basename.'
                            );
                            return;
                        }
                        await persistPlotSettingsToWorkspace({ filePath, settings });
                        return;
                    }
                    const entry = lastActiveChartEntry;
                    if (entry?.state.plotInfo?.settings && entry.state.filePath) {
                        const result = await persistPlotSettingsToWorkspace({
                            filePath: entry.state.filePath,
                            settings: entry.state.plotInfo.settings,
                            dataSource: entry.state.dataSource
                        });
                        if (result.ok && result.settings && entry.state.plotInfo) {
                            entry.state.plotInfo = { ...entry.state.plotInfo, settings: result.settings };
                            entry.panel.title = result.settings.title;
                            entry.panel.webview.postMessage({
                                command: 'savePlotToWorkspaceResult',
                                ok: true,
                                settings: result.settings.toJSON()
                            });
                        }
                        return;
                    }
                    vscode.window.showWarningMessage(
                        'Open a plot first, then use Save to workspace from the chart toolbar or a plot in the Plots tree.'
                    );
                } catch (error) {
                    const errorMessage = error instanceof Error ? error.message : String(error);
                    vscode.window.showErrorMessage(`Error saving plot to workspace: ${errorMessage}`);
                }
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'vsplotter.openSavedPlot',
            async (arg?: vscode.Uri | PlotTreeItem | string) => {
                try {
                    let filePath = getFilePath(arg);
                    if (filePath.length < 1) {
                        const activeUri = getActiveFile(vscode);
                        if (activeUri) {
                            filePath = activeUri.fsPath;
                        }
                    }
                    if (filePath.length < 1 || !isFilesystemFile(filePath)) {
                        const uri = await showFileQuickPick();
                        if (!uri) {
                            return;
                        }
                        filePath = uri.fsPath;
                    }
                    const abs = path.resolve(filePath);
                    let headers: string[] = [];
                    try {
                        headers = await parseCSVHeadersOnly(abs);
                    } catch {
                        headers = [];
                    }
                    const configPath = getWorkspaceVsplotterConfigPath();
                    const config = configPath ? await readWorkspaceVsplotterConfig(configPath) : {};
                    const picks = collectOpenSavedPlotPicks({
                        filePath: abs,
                        headers,
                        treeItems: collectTreeSavedForBasename(abs),
                        config,
                        plotAppliesTo: (plain, hdrs) => {
                            try {
                                const ps = PlotSettings.fromJSON(
                                    plain as Parameters<typeof PlotSettings.fromJSON>[0]
                                );
                                return ps.appliesTo({ headers: hdrs, rowData: [] });
                            } catch {
                                return false;
                            }
                        },
                        canonicalKey: (plain, kind) => {
                            if (kind === 'grid') {
                                return gridSettingsFromPlain(plain).json;
                            }
                            return PlotSettings.fromJSON(
                                plain as Parameters<typeof PlotSettings.fromJSON>[0]
                            ).json;
                        }
                    });
                    type FilePlotPick = vscode.QuickPickItem & { pick?: OpenSavedPlotPick };
                    const items: FilePlotPick[] = picks.map(p => {
                        if (p.kind === 'separator') {
                            return { label: p.label, kind: vscode.QuickPickItemKind.Separator };
                        }
                        return {
                            label: p.label,
                            description: p.description,
                            detail: p.detail,
                            pick: p
                        };
                    });
                    const selected = await vscode.window.showQuickPick(items, {
                        placeHolder: `Open saved plot for ${path.basename(abs)}`
                    });
                    if (!selected?.pick) {
                        return;
                    }
                    const pick = selected.pick;
                    if (pick.kind === 'createPlot') {
                        await createChart(vscode.Uri.file(abs));
                        return;
                    }
                    if (pick.kind === 'createGrid') {
                        await createAGGrid(vscode.Uri.file(abs));
                        return;
                    }
                    if (pick.kind === 'grid' && pick.settings) {
                        await createAGGrid(vscode.Uri.file(abs), gridSettingsFromPlain(pick.settings));
                        return;
                    }
                    if (pick.kind === 'plot' && pick.settings) {
                        const ps = PlotSettings.fromJSON(
                            pick.settings as Parameters<typeof PlotSettings.fromJSON>[0]
                        );
                        await createChart(vscode.Uri.file(abs), ps);
                    }
                } catch (error) {
                    const errorMessage = error instanceof Error ? error.message : String(error);
                    vscode.window.showErrorMessage(`Error opening saved plot: ${errorMessage}`);
                }
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.openFileInEditor', async (item?: PlotTreeItem) => {
            // Context-menu action on File Explorer tree nodes.
            if (!item || !item.filename) {
                vscode.window.showWarningMessage('No file selected to open in the editor.');
                return;
            }
            try {
                // `vscode.open` picks the right editor (text, hex/binary warning, custom).
                await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(item.filename));
            } catch (err) {
                vscode.window.showErrorMessage(
                    'Failed to open file in editor: ' +
                        (err instanceof Error ? err.message : String(err))
                );
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.copyFilePath', async (item: PlotTreeItem) => {
            // This command should only be called from tree view context menu with a file node
            if (!item || !item.filename) {
                vscode.window.showWarningMessage('No file selected to copy path from.');
                return;
            }

            const targetFilePath = item.filename;
            
            try {
                await vscode.env.clipboard.writeText(targetFilePath);
                vscode.window.setStatusBarMessage(`File path copied to clipboard: ${path.basename(targetFilePath)}`, 3000);
            } catch (error) {
                vscode.window.setStatusBarMessage(`Failed to copy file path to clipboard: ${error}`, 3000);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.copyJSONSettings', async (item: PlotTreeItem) => {
            if (!item) {
                vscode.window.showWarningMessage('No item selected to copy settings from.');
                return;
            }

            let jsonSettings: string;
            let itemType: string;

            if (item.dashboardDef) {
                const def = item.dashboardDef;
                if (def.html) {
                    vscode.window.showWarningMessage(
                        'Copy JSON Settings is for JSON/hook dashboards. HTML dashboards use Duplicate Dashboard (or edit the HTML file).'
                    );
                    return;
                }
                jsonSettings = JSON.stringify(
                    {
                        [VS_DASHBOARDS_CONFIG_KEY]: {
                            [def.name]: dashboardDefToConfigValue(def)
                        }
                    },
                    null,
                    2
                );
                itemType = 'dashboard settings';
            } else if (item.settings) {
                // This is a plot node - copy just this plot's settings
                jsonSettings = JSON.stringify(item.settings.toJSON(), null, 2);
                itemType = 'plot settings';
            } else if (item.filename) {
                // This is a file node - copy all saved plots and grids for this file
                const savedPlots = plotTreeDataProvider.savedPlotsRoot.getSavedPlotsForFile(item.filename);
                const gridSettings = plotTreeDataProvider.getGridSettings(item.filename);
                
                if (savedPlots.length === 0 && !gridSettings) {
                    vscode.window.showWarningMessage(`No saved plots or grid settings found for file: ${path.basename(item.filename)}`);
                    return;
                }

                // Create the vsplotter.json format with combined settings
                const filePattern = generateFilePattern(item.filename);
                const settingsArray: any[] = [];
                
                // Add all plot settings
                savedPlots
                    .filter(plot => plot.settings)
                    .forEach(plot => settingsArray.push(plot.settings!.toJSON()));
                
                // Add grid settings if it exists
                if (gridSettings) {
                    settingsArray.push(gridSettings.toJSON());
                }
                
                const config = {
                    [filePattern]: settingsArray
                };
                
                jsonSettings = JSON.stringify(config, null, 2);
                itemType = 'file settings';
            } else {
                vscode.window.showWarningMessage('Selected item has no settings to copy.');
                return;
            }
            
            try {
                await vscode.env.clipboard.writeText(jsonSettings);
                vscode.window.setStatusBarMessage(`JSON ${itemType} copied to clipboard`, 3000);
            } catch (error) {
                vscode.window.setStatusBarMessage(`Failed to copy JSON settings: ${error}`, 3000);
            }
        })
    );

    /** When editing global/saved plot settings (no tree file path), pick a workspace file to read CSV headers for column quick picks. */
    async function pickWorkspaceFileForColumnHeaders(placeHolder: string): Promise<string | undefined> {
        const filenames = await getWorkspaceFilenames(vscode);
        if (filenames.length === 0) {
            vscode.window.showWarningMessage(
                'No supported files found in workspace. Add a data file to choose column names.'
            );
            return undefined;
        }
        const fileItems = filenames.map(filename => ({
            label: path.basename(filename),
            description: filename,
            filename
        }));
        const picked = await vscode.window.showQuickPick(fileItems, {
            placeHolder,
            matchOnDescription: true
        });
        return picked?.filename;
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.setSubplotLayout', async (
            item: PlotTreeItem,
            layout?: SubplotLayoutChoice
        ) => {
            if (!item?.settings || !('x' in item.settings && 'y' in item.settings)) {
                vscode.window.showWarningMessage('No plot settings to update.');
                return;
            }

            const settings = item.settings as PlotSettings;
            if (!plotSettingsSupportSubplotLayout(settings)) {
                vscode.window.showWarningMessage('Subplot layout requires at least 2 Y-axis columns.');
                return;
            }

            let chosen: SubplotLayoutChoice | undefined = layout;
            if (chosen === undefined) {
                const selected = await vscode.window.showQuickPick(
                    [...SUBPLOT_LAYOUT_QUICK_PICK_OPTIONS],
                    {
                        placeHolder: '$(split-vertical) Select subplot layout',
                        matchOnDescription: true
                    }
                );
                if (!selected) {
                    return;
                }
                chosen = selected.value === undefined ? 'default' : selected.value;
            }

            const updated = plotSettingsWithSubplotLayout(settings, chosen);
            if (updated.subplots === settings.subplots) {
                return;
            }

            applySavedPlotSettingsUpdate(item.settings.json, updated, settings, item.filename);
            vscode.window.setStatusBarMessage(
                `Subplot layout: ${updated.subplots ?? 'default'}`,
                3000
            );

            if (new UserSettings().autoOpenAfterEdit) {
                if (item.filename) {
                    createChart(vscode.Uri.file(item.filename), updated);
                } else if (PlotSettings.isOverlay(updated)) {
                    await openOverlayFromSettings(updated);
                } else if (PlotSettings.isOverlayTemplate(updated)) {
                    await createNewChart(updated);
                }
            }
        })
    );

    const subplotLayoutMenuCommands: Array<[string, SubplotLayoutChoice]> = [
        ['vsplotter.setSubplotLayout.horizontal', 'horizontal'],
        ['vsplotter.setSubplotLayout.vertical', 'vertical'],
        ['vsplotter.setSubplotLayout.grid', 'grid'],
        ['vsplotter.setSubplotLayout.none', 'none'],
        ['vsplotter.setSubplotLayout.default', 'default']
    ];
    for (const [commandId, layoutChoice] of subplotLayoutMenuCommands) {
        context.subscriptions.push(
            vscode.commands.registerCommand(commandId, (item: PlotTreeItem) =>
                vscode.commands.executeCommand('vsplotter.setSubplotLayout', item, layoutChoice)
            )
        );
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.editPlotSettings', async (item: PlotTreeItem) => {
            if (!item || !item.settings) {
                vscode.window.showWarningMessage('No plot settings to edit.');
                return;
            }

            // Check if this is a PlotSettings (not GridSettings)
            if (!('x' in item.settings && 'y' in item.settings)) {
                vscode.window.showWarningMessage('This command only works with plot settings, not grid settings.');
                return;
            }

            const settings = item.settings as PlotSettings;
            const editUserSettings = new UserSettings();
            const isFullOverlay = PlotSettings.isOverlay(settings);
            const isOverlayTemplate = PlotSettings.isOverlayTemplate(settings);
            const isOverlayUi = isFullOverlay || isOverlayTemplate;
            const overlayHeaderFile =
                isFullOverlay && settings.overlayFiles
                    ? settings.overlayFiles.find(f => fs.existsSync(f)) ?? settings.overlayFiles[0]
                    : undefined;
            let currentSettings = { ...settings.toJSON() };
            let hasChanges = false;

            const syncCurrentFromPlotSettings = (s: PlotSettings) => {
                writePlotSettingsDraft(currentSettings, s);
            };

            try {
                // Main editing loop - continue until user saves or cancels
                while (true) {
                    // Create the main menu with current values
                    const currentWidth = currentSettings.opts?.width ?? '<Automatic resize>';
                    const currentHeight = currentSettings.opts?.height ?? '<Automatic resize>';
                    
                    const editOptions: Array<{label: string, value: string, description: string, detail: string}> = [
                        { 
                            label: '$(settings-editor-label-icon) X-Axis Column', 
                            value: 'x', 
                            description: `Current: ${currentSettings.x}`,
                            detail: 'Change the column used for the X-axis'
                        },
                        {
                            label: '$(calendar) X column type',
                            value: 'xColumnType',
                            description: `Current: ${currentSettings.xColumnType || 'auto'}`,
                            detail: 'Auto, datetime (time axis), text (category), or number'
                        },
                        {
                            label: '$(globe) Time axis display',
                            value: 'datetimeTimezone',
                            description: `Current: ${currentSettings.datetimeTimezone || 'utc'}`,
                            detail: 'UTC or local timezone for time-axis tick labels'
                        },
                        { 
                            label: '$(symbol-array) Y-Axis Column(s)', 
                            value: 'y', 
                            description: `Current: ${currentSettings.y.join(', ')}`,
                            detail: 'Change the columns used for the Y-axis'
                        },
                        ...(isOverlayUi
                            ? [
                                ...(isFullOverlay
                                    ? [
                                          {
                                              label: '$(layers) Overlay files',
                                              value: 'overlayFiles',
                                              description: `Current: ${currentSettings.overlayFiles?.length ?? 0} file(s)`,
                                              detail: (currentSettings.overlayFiles ?? [])
                                                  .map(f => path.basename(f))
                                                  .join(', ') ||
                                                  'Choose 2+ workspace files (same X/Y columns in each)'
                                          }
                                      ]
                                    : []),
                                {
                                    label: '$(git-merge) Overlay alignment',
                                    value: 'overlayAlign',
                                    description:
                                        resolveOverlayAlignMode(currentSettings, editUserSettings.defaultOverlayAlignMode) ===
                                        OVERLAY_ALIGN_INDEX
                                            ? 'Current: Row index (first file’s X)'
                                            : 'Current: Interpolate to common numeric X',
                                    detail:
                                        'Per-plot JSON overlayAlignMode overrides. If omitted, uses vsplotter.defaultOverlayAlignMode.'
                                }
                            ]
                            : []),
                        { 
                            label: '$(tag) Plot Title', 
                            value: 'title', 
                            description: `Current: ${currentSettings.opts?.title || '<Auto-generated>'}`,
                            detail: 'Change the plot title'
                        },
                        { 
                            label: '$(arrow-both) Plot Width', 
                            value: 'width', 
                            description: `Current: ${currentWidth}`,
                            detail: 'Set plot width (number or empty for automatic resize)'
                        },
                        { 
                            label: '$(arrow-up) Plot Height', 
                            value: 'height', 
                            description: `Current: ${currentHeight}`,
                            detail: 'Set plot height (number or empty for automatic resize)'
                        },
                        ...(!isFullOverlay || (isFullOverlay && currentSettings.y.length > 1)
                            ? [
                                { 
                                    label: '$(split-vertical) Subplots Layout', 
                                    value: 'subplots', 
                                    description: `Current: ${currentSettings.subplots || '<Use default>'}`,
                                    detail: 'Set subplot layout: horizontal, vertical, grid, or none'
                                },
                                { 
                                    label: '$(list-tree) Subplot Groups', 
                                    value: 'subplotGroups', 
                                    description: currentSettings.subplotGroups ? `${currentSettings.subplotGroups.length} group(s)` : '<Not set>',
                                    detail: 'Group Y columns into subplot panels (each group shares one subplot)'
                                }
                            ]
                            : []),
                        { 
                            label: '$(symbol-object) Plot Options', 
                            value: 'opts', 
                            description: 'Advanced plot configuration',
                            detail: 'Edit advanced uPlot options (JSON)'
                        },
                        {
                            label: '$(list-ordered) Enum map',
                            value: 'enumMap',
                            description: currentSettings.enumMap
                                ? `${Object.keys(currentSettings.enumMap).length} column(s)`
                                : '<Not set>',
                            detail: 'Integer → string axis maps per column (JSON); optional default fallback'
                        },
                        ...(!isFullOverlay
                            ? [
                                  {
                                      label: '$(symbol-parameter) Synthetic id prefix',
                                      value: 'plotComputedPrefix',
                                      description: `Current: ${effectivePlotComputedPrefix(currentSettings)}`,
                                      detail: 'Prefix for synthetic series ids (default __vp: from settings); must be non-empty'
                                  }
                              ]
                            : []),
                        { 
                            label: hasChanges ? '$(check) Save Changes' : '$(save) Save Changes', 
                            value: 'save', 
                            description: hasChanges ? 'Save all changes made' : 'No changes to save',
                            detail: hasChanges ? 'Apply all changes and exit' : 'Exit without changes'
                        },
                        { 
                            label: '$(close) Cancel', 
                            value: 'cancel', 
                            description: 'Discard all changes and exit',
                            detail: 'Exit without saving any changes'
                        }
                    ];

                    const selectedOption: {value: string} | undefined = await vscode.window.showQuickPick(editOptions, {
                        placeHolder: '$(edit) What would you like to edit? (Changes are shown in real-time)',
                        matchOnDescription: true
                    });

                    if (!selectedOption) {
                        return; // User cancelled
                    }

                    // Handle the selected option
                    if (selectedOption.value === 'save') {
                        const updatedSettings = PlotSettings.fromJSON(currentSettings);
                        applySavedPlotSettingsUpdate(
                            item.settings!.json,
                            updatedSettings,
                            settings,
                            item.filename
                        );

                        vscode.window.setStatusBarMessage('Plot settings updated successfully', 3000);

                        // Auto-open plot with updated settings if enabled
                        const autoOpen = new UserSettings().autoOpenAfterEdit;
                        if (autoOpen) {
                            if (item.filename) {
                                createChart(vscode.Uri.file(item.filename), updatedSettings);
                            } else if (PlotSettings.isOverlay(updatedSettings)) {
                                await openOverlayFromSettings(updatedSettings);
                            } else if (PlotSettings.isOverlayTemplate(updatedSettings)) {
                                await createNewChart(updatedSettings);
                            }
                        }

                        return; // Exit the loop
                    }

                    if (selectedOption.value === 'cancel') {
                        // Cancel without saving
                        return; // Exit the loop
                    }

                    // Edit the selected property
                    let newValue: any = null;
                    
                    switch (selectedOption.value) {
                        case 'x': {
                            let headerPath = item.filename ?? overlayHeaderFile;
                            if (!headerPath) {
                                headerPath = await pickWorkspaceFileForColumnHeaders(
                                    'Pick a sample file to list columns for the X-axis (settings stay reusable across files)'
                                );
                            }
                            if (!headerPath) {
                                continue;
                            }
                            try {
                                const headers = await parseCSVHeadersOnly(headerPath);
                                const computedIds = Object.keys(currentSettings.plotComputedColumns ?? {});
                                const xPool = [...new Set([...headers, ...computedIds])];
                                const xColumn = await vscode.window.showQuickPick(xPool, {
                                    placeHolder: '$(settings-editor-label-icon) Select new X-axis column',
                                    matchOnDescription: true
                                });
                                if (xColumn) {
                                    newValue = xColumn;
                                }
                            } catch (error) {
                                vscode.window.showErrorMessage(`Error reading file headers: ${error}`);
                                continue;
                            }
                            break;
                        }

                        case 'xColumnType': {
                            const items: Array<vscode.QuickPickItem & { value: XColumnType }> = [
                                {
                                    label: 'Auto',
                                    description: editUserSettings.datetimeColumnsEnabled
                                        ? 'Detect datetime when enabled globally'
                                        : 'Global datetime detection is off',
                                    value: 'auto'
                                },
                                {
                                    label: 'Datetime (time axis)',
                                    description: editUserSettings.datetimeColumnsEnabled
                                        ? 'Force time axis'
                                        : 'Force time axis (overrides global off)',
                                    value: 'datetime'
                                },
                                { label: 'Text (category / enum)', value: 'text' },
                                { label: 'Number', value: 'number' }
                            ];
                            const pick = await vscode.window.showQuickPick(items, {
                                placeHolder: 'How should the X column be interpreted?'
                            });
                            if (!pick) {
                                continue;
                            }
                            if (pick.value === 'auto') {
                                delete currentSettings.xColumnType;
                            } else {
                                currentSettings.xColumnType = pick.value;
                            }
                            hasChanges = true;
                            continue;
                        }

                        case 'datetimeTimezone': {
                            const pick = await vscode.window.showQuickPick(
                                [
                                    { label: 'UTC', value: 'utc' },
                                    { label: 'Local timezone', value: 'local' }
                                ],
                                { placeHolder: 'Time-axis tick label timezone' }
                            );
                            if (!pick) {
                                continue;
                            }
                            if (pick.value === 'utc') {
                                delete currentSettings.datetimeTimezone;
                            } else {
                                currentSettings.datetimeTimezone = 'local';
                            }
                            hasChanges = true;
                            continue;
                        }

                        case 'y': {
                            let headerPathY = item.filename ?? overlayHeaderFile;
                            if (!headerPathY) {
                                headerPathY = await pickWorkspaceFileForColumnHeaders(
                                    'Pick a sample file to list columns for the Y-axis (settings stay reusable across files)'
                                );
                            }
                            if (!headerPathY) {
                                continue;
                            }
                            try {
                                const headers = await parseCSVHeadersOnly(headerPathY);
                                const computedIds = Object.keys(currentSettings.plotComputedColumns ?? {});
                                const yPool = [...new Set([...headers, ...computedIds])];
                                const yPickItems = yPool.map(h => ({
                                    label: h,
                                    picked: currentSettings.y.includes(h)
                                }));
                                const yColumns = await vscode.window.showQuickPick(yPickItems, {
                                    placeHolder: '$(symbol-array) Select Y-axis column(s)',
                                    canPickMany: true,
                                    matchOnDescription: true
                                });
                                if (yColumns && yColumns.length > 0) {
                                    newValue = yColumns.map(c => c.label);
                                }
                            } catch (error) {
                                vscode.window.showErrorMessage(`Error reading file headers: ${error}`);
                                continue;
                            }
                            break;
                        }

                        case 'plotComputedPrefix': {
                            const v = await vscode.window.showInputBox({
                                prompt: 'Synthetic series id prefix (non-empty; default from VS Code setting)',
                                value: effectivePlotComputedPrefix(currentSettings),
                                validateInput: s => (s.trim().length > 0 ? null : 'Prefix cannot be blank')
                            });
                            if (v === undefined) {
                                continue;
                            }
                            const t = v.trim();
                            if (t === new UserSettings().plotComputedColumnPrefix) {
                                delete currentSettings.plotComputedColumnPrefix;
                            } else {
                                currentSettings.plotComputedColumnPrefix = t;
                            }
                            hasChanges = true;
                            continue;
                        }

                        case 'overlayFiles': {
                            const filenames = await getWorkspaceFilenames(vscode);
                            if (filenames.length === 0) {
                                vscode.window.showWarningMessage('No supported files found in workspace.');
                                continue;
                            }
                            const currentPaths = new Set(currentSettings.overlayFiles ?? []);
                            const fileItems = filenames.map(filename => ({
                                label: path.basename(filename),
                                description: filename,
                                filename,
                                picked: currentPaths.has(filename)
                            }));
                            const selectedFiles = await vscode.window.showQuickPick(fileItems, {
                                placeHolder: 'Select 2 or more files to overlay (each must include the current X and Y columns)',
                                canPickMany: true,
                                matchOnDescription: true
                            });
                            if (!selectedFiles) {
                                continue;
                            }
                            if (selectedFiles.length < 2) {
                                vscode.window.showWarningMessage('Overlay plots need at least 2 files.');
                                continue;
                            }
                            const paths = selectedFiles.map(f => f.filename);
                            const probe = PlotSettings.fromJSON(
                                currentSettings as Parameters<typeof PlotSettings.fromJSON>[0]
                            );
                            let columnsOk = true;
                            for (const fp of paths) {
                                try {
                                    const headers = await parseCSVHeadersOnly(fp);
                                    const physicalNeeded = collectPhysicalCsvColumnKeysForPlot(probe, headers).filter(
                                        c => c !== ROW_NUM_NAME
                                    );
                                    const missing = physicalNeeded.filter(col => !headers.includes(col));
                                    if (missing.length > 0) {
                                        columnsOk = false;
                                        vscode.window.showErrorMessage(
                                            `File "${path.basename(fp)}" is missing column(s): ${missing.join(', ')}`
                                        );
                                        break;
                                    }
                                } catch (err) {
                                    columnsOk = false;
                                    const msg = err instanceof Error ? err.message : String(err);
                                    vscode.window.showErrorMessage(`Could not read "${path.basename(fp)}": ${msg}`);
                                    break;
                                }
                            }
                            if (!columnsOk) {
                                continue;
                            }
                            newValue = paths;
                            break;
                        }

                        case 'overlayAlign': {
                            const alignPick = await vscode.window.showQuickPick(
                                overlayAlignModeQuickPickItems(
                                    resolveOverlayAlignMode(currentSettings, editUserSettings.defaultOverlayAlignMode)
                                ),
                                {
                                    placeHolder:
                                        'How should overlay series share the X axis? (Omitted overlayAlignMode uses vsplotter.defaultOverlayAlignMode)',
                                    matchOnDescription: true
                                }
                            );
                            if (!alignPick) {
                                continue;
                            }
                            if (alignPick.value === OVERLAY_ALIGN_INDEX) {
                                currentSettings.overlayAlignMode = OVERLAY_ALIGN_INDEX;
                            } else {
                                delete currentSettings.overlayAlignMode;
                            }
                            hasChanges = true;
                            continue;
                        }

                        case 'title':
                            const newTitle = await vscode.window.showInputBox({
                                prompt: '$(settings-edit) Enter new plot title',
                                value: currentSettings.opts?.title || '',
                            });
                            if (newTitle) {
                                newValue = newTitle;
                            } else if (newTitle === '') {
                                newValue = undefined; // Use auto-generated title
                            }

                            break;

                        case 'width':
                            const newWidth = await vscode.window.showInputBox({
                                prompt: '$(arrow-both) Enter plot width (leave empty for automatic resize)',
                                value: currentSettings.opts?.width?.toString() || '',
                                placeHolder: 'An integer value, e.g., 800, 1250, ..., or leave empty for automatic resize',
                                validateInput: (value) => {
                                    if (value === '') {
                                        return null; // Empty is valid (automatic resize)
                                    }
                                    const num = parseInt(value);
                                    if (isNaN(num) || num <= 0) {
                                        return 'Width must be a positive number or empty';
                                    }
                                    return null;
                                }
                            });
                            if (newWidth !== undefined) {
                                newValue = newWidth === '' ? null : parseInt(newWidth);
                            }
                            break;

                        case 'height':
                            const newHeight = await vscode.window.showInputBox({
                                prompt: '$(arrow-up) Enter plot height (leave empty for automatic resize)',
                                value: currentSettings.opts?.height?.toString() || '',
                                placeHolder: 'An integer value, e.g., 400, 650, ..., or leave empty for automatic resize',
                                validateInput: (value) => {
                                    if (value === '') {
                                        return null; // Empty is valid (automatic resize)
                                    }
                                    const num = parseInt(value);
                                    if (isNaN(num) || num <= 0) {
                                        return 'Height must be a positive number or empty';
                                    }
                                    return null;
                                }
                            });
                            if (newHeight !== undefined) {
                                newValue = newHeight === '' ? null : parseInt(newHeight);
                            }
                            break;

                        case 'subplots':
                            const selectedSubplots = await vscode.window.showQuickPick(
                                [...SUBPLOT_LAYOUT_QUICK_PICK_OPTIONS],
                                {
                                    placeHolder: '$(split-vertical) Select subplot layout',
                                    matchOnDescription: true
                                }
                            );
                            if (selectedSubplots) {
                                newValue = selectedSubplots.value;
                            }
                            break;

                        case 'subplotGroups':
                            if (currentSettings.y.length < 2) {
                                vscode.window.showWarningMessage('Need at least 2 Y columns to create subplot groups.');
                                continue;
                            }

                            // Ask how many groups
                            const maxGroups = currentSettings.y.length;
                            const groupCountOptions = Array.from({ length: maxGroups - 1 }, (_, i) => String(i + 2));
                            groupCountOptions.push('Clear groups');
                            const groupCountPick = await vscode.window.showQuickPick(groupCountOptions, {
                                placeHolder: 'How many subplot groups?'
                            });
                            if (!groupCountPick) { continue; }
                            if (groupCountPick === 'Clear groups') {
                                newValue = undefined;
                                break;
                            }

                            const numGroups = parseInt(groupCountPick);
                            const newGroups: string[][] = [];
                            const remaining = [...currentSettings.y];

                            for (let g = 0; g < numGroups; g++) {
                                if (remaining.length === 0) { break; }
                                const isLast = g === numGroups - 1;
                                const existingGroup = currentSettings.subplotGroups?.[g] || [];

                                const pickItems = remaining.map(col => ({
                                    label: col,
                                    picked: existingGroup.includes(col) || (isLast && true)
                                }));

                                const picked = await vscode.window.showQuickPick(pickItems, {
                                    placeHolder: `Select columns for group ${g + 1} of ${numGroups}${isLast ? ' (remaining columns auto-included)' : ''}`,
                                    canPickMany: true
                                });

                                if (!picked || picked.length === 0) {
                                    if (isLast && remaining.length > 0) {
                                        newGroups.push([...remaining]);
                                    }
                                    continue;
                                }

                                const groupCols = picked.map(p => p.label);
                                newGroups.push(groupCols);
                                groupCols.forEach(col => {
                                    const idx = remaining.indexOf(col);
                                    if (idx !== -1) { remaining.splice(idx, 1); }
                                });
                            }

                            if (remaining.length > 0) {
                                newGroups.push(remaining);
                            }

                            if (newGroups.length > 0) {
                                newValue = newGroups;
                            }
                            break;

                        case 'opts':
                            // For advanced options, show a JSON editor
                            const currentOpts = JSON.stringify(currentSettings.opts || {}, null, 2);
                        const newOptsJson = await vscode.window.showInputBox({
                            prompt: '$(symbol-object) Edit plot options (JSON format)',
                            value: currentOpts,
                            validateInput: (value) => {
                                try {
                                    JSON.parse(value);
                                    return null;
                                } catch {
                                    return 'Invalid JSON format';
                                }
                            }
                        });
                            if (newOptsJson) {
                                try {
                                    newValue = JSON.parse(newOptsJson);
                                } catch (error) {
                                    vscode.window.showErrorMessage(`Invalid JSON: ${error}`);
                                    continue; // Continue the loop
                                }
                            }
                            break;

                        case 'enumMap': {
                            const currentEnum = JSON.stringify(currentSettings.enumMap || {}, null, 2);
                            const newEnumJson = await vscode.window.showInputBox({
                                prompt: '$(list-ordered) Edit enumMap JSON (column → { values, default? }; empty object clears)',
                                value: currentEnum,
                                validateInput: (value) => {
                                    try {
                                        const parsed = JSON.parse(value);
                                        if (
                                            parsed &&
                                            typeof parsed === 'object' &&
                                            !Array.isArray(parsed) &&
                                            Object.keys(parsed).length === 0
                                        ) {
                                            return null;
                                        }
                                        if (!isValidPlotEnumMap(parsed)) {
                                            return 'Invalid enumMap (need column → { values: { "0": "LABEL", ... }, default?: string })';
                                        }
                                        return null;
                                    } catch {
                                        return 'Invalid JSON format';
                                    }
                                }
                            });
                            if (newEnumJson !== undefined) {
                                try {
                                    const parsed = JSON.parse(newEnumJson);
                                    newValue =
                                        parsed &&
                                        typeof parsed === 'object' &&
                                        !Array.isArray(parsed) &&
                                        Object.keys(parsed).length === 0
                                            ? undefined
                                            : parsed;
                                } catch (error) {
                                    vscode.window.showErrorMessage(`Invalid JSON: ${error}`);
                                    continue;
                                }
                            }
                            break;
                        }
                    }

                    // Update the current settings if a new value was provided
                    if (newValue !== null || newValue === undefined || selectedOption.value === 'title' || selectedOption.value === 'width' || selectedOption.value === 'height' || selectedOption.value === 'subplots' || selectedOption.value === 'subplotGroups' || selectedOption.value === 'enumMap') {
                        switch (selectedOption.value) {
                            case 'x': {
                                const prev = PlotSettings.fromJSON(
                                    currentSettings as Parameters<typeof PlotSettings.fromJSON>[0]
                                );
                                currentSettings.x = newValue;
                                const aligned = realignPlotSettingsAfterColumnChange(
                                    prev,
                                    PlotSettings.fromJSON(currentSettings as Parameters<typeof PlotSettings.fromJSON>[0])
                                );
                                syncCurrentFromPlotSettings(aligned);
                                hasChanges = true;
                                break;
                            }
                            case 'y': {
                                const prev = PlotSettings.fromJSON(
                                    currentSettings as Parameters<typeof PlotSettings.fromJSON>[0]
                                );
                                currentSettings.y = newValue;
                                const aligned = realignPlotSettingsAfterColumnChange(
                                    prev,
                                    PlotSettings.fromJSON(currentSettings as Parameters<typeof PlotSettings.fromJSON>[0])
                                );
                                syncCurrentFromPlotSettings(aligned);
                                hasChanges = true;
                                break;
                            }
                            case 'overlayFiles':
                                currentSettings.overlayFiles = newValue;
                                hasChanges = true;
                                break;
                            case 'title':
                                currentSettings.opts = { ...currentSettings.opts, title: newValue } as uPlot.Options;
                                hasChanges = true;
                                break;
                            case 'width':
                                currentSettings.opts = { ...currentSettings.opts, width: newValue } as uPlot.Options;
                                hasChanges = true;
                                break;
                            case 'height':
                                currentSettings.opts = { ...currentSettings.opts, height: newValue } as uPlot.Options;
                                hasChanges = true;
                                break;
                            case 'subplots':
                                currentSettings.subplots = newValue;
                                hasChanges = true;
                                break;
                            case 'subplotGroups':
                                currentSettings.subplotGroups = newValue;
                                hasChanges = true;
                                break;
                            case 'opts':
                                currentSettings.opts = newValue;
                                hasChanges = true;
                                break;
                            case 'enumMap':
                                if (newValue === undefined) {
                                    delete currentSettings.enumMap;
                                } else {
                                    currentSettings.enumMap = newValue;
                                }
                                hasChanges = true;
                                break;
                        }
                    }
                }

            } catch (error) {
                vscode.window.showErrorMessage(`Error editing plot settings: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.duplicatePlotSettings', async (item: PlotTreeItem) => {
            if (!item || !item.settings) {
                vscode.window.showWarningMessage('No plot settings to duplicate.');
                return;
            }

            // Check if this is a PlotSettings (not GridSettings)
            if (!('x' in item.settings && 'y' in item.settings)) {
                vscode.window.showWarningMessage('This command only works with plot settings, not grid settings.');
                return;
            }

            try {
                const settings = item.settings as PlotSettings;
                const originalTitle = settings.opts?.title || settings.title;
                
                // Helper function to generate a unique title
                const generateUniqueTitle = (baseTitle: string, existingTitles: string[]): string => {
                    let counter = 1;
                    let newTitle = `${baseTitle} (${counter})`;
                    
                    // Check if the title already exists
                    while (existingTitles.includes(newTitle)) {
                        counter++;
                        newTitle = `${baseTitle} (${counter})`;
                    }
                    
                    return newTitle;
                };

                // Get existing titles from the parent's children
                const existingTitles: string[] = [];
                
                if (item.filename) {
                    // For plots with a filename, check titles in savedPlotsRoot
                    const savedPlotsFileNode = plotTreeDataProvider.savedPlotsRoot.getFileNode(item.filename);
                    if (savedPlotsFileNode) {
                        existingTitles.push(...savedPlotsFileNode.children
                            .filter(child => child.settings && 'x' in child.settings)
                            .map(child => {
                                const plotSettings = child.settings as PlotSettings;
                                return plotSettings.opts?.title || plotSettings.title;
                            }));
                    }
                } else if (PlotSettings.isOverlay(settings)) {
                    existingTitles.push(...plotTreeDataProvider.savedPlotsRoot.getOverlayPlotTitles());
                } else {
                    // For global settings, check titles in settingsRoot (not overlay templates)
                    existingTitles.push(...plotTreeDataProvider.settingsRoot.getNonOverlaySavedPlotSettingTitles());
                }

                // Generate unique title
                const newTitle = generateUniqueTitle(originalTitle, existingTitles);

                // Create new settings with the duplicated values but new title
                const newOpts = settings.opts ? { ...settings.opts, title: newTitle } : { title: newTitle } as uPlot.Options;
                const duplicatedSettings = PlotSettings.fromJSON({
                    ...settings.toJSON(),
                    opts: newOpts
                });

                // Add the duplicated plot to the tree
                if (item.filename) {
                    plotTreeDataProvider.addItem(item.filename, duplicatedSettings);
                } else if (PlotSettings.isOverlay(settings)) {
                    plotTreeDataProvider.addOverlayPlot(duplicatedSettings);
                } else {
                    // For global settings (no filename)
                    plotTreeDataProvider.addItem('', duplicatedSettings);
                }

                vscode.window.setStatusBarMessage(`Plot Settings duplicated: ${newTitle}`, 3000);

            } catch (error) {
                vscode.window.showErrorMessage(`Error duplicating plot settings: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.overlayPlot', async () => {
            try {
                const userSettings = new UserSettings();
                const filenames = await getWorkspaceFilenames(vscode);
                if (filenames.length === 0) {
                    vscode.window.showWarningMessage('No supported files found in workspace.');
                    return;
                }

                const fileItems = filenames.map(filename => ({
                    label: path.basename(filename),
                    description: filename,
                    filename: filename
                }));

                const selectedFiles = await vscode.window.showQuickPick(fileItems, {
                    placeHolder: 'Select 2 or more files to overlay',
                    canPickMany: true,
                    matchOnDescription: true
                });

                if (!selectedFiles || selectedFiles.length < 2) {
                    vscode.window.showWarningMessage('Please select at least 2 files for overlay.');
                    return;
                }

                // Parse headers from first file to let user pick columns
                const firstHeaders = await parseCSVHeadersOnly(selectedFiles[0].filename);
                
                const xColumn = await vscode.window.showQuickPick(firstHeaders, {
                    placeHolder: 'Select X-axis column (must exist in all files)'
                });
                if (!xColumn) { return; }

                const yColumns = await vscode.window.showQuickPick(
                    firstHeaders.filter(h => h !== xColumn),
                    { placeHolder: 'Select Y-axis column(s) to overlay', canPickMany: true }
                );
                if (!yColumns || yColumns.length === 0) { return; }

                let subplots: SubplotLayout | undefined;
                if (yColumns.length > 1) {
                    const workspaceSubplotDefault = userSettings.openInSubPlots;
                    const layoutPick = await vscode.window.showQuickPick(
                        subplotLayoutQuickPickItems(workspaceSubplotDefault),
                        {
                            placeHolder: `Subplot layout (omit subplots in JSON → ${workspaceSubplotDefault} via vsplotter.openInSubPlots)`,
                            matchOnDescription: true
                        }
                    );
                    if (!layoutPick) {
                        return;
                    }
                    // Match workspace default → omit from JSON (same pattern as overlayAlignMode).
                    subplots =
                        layoutPick.value === workspaceSubplotDefault
                            ? undefined
                            : layoutPick.value;
                }

                const extensionDefaultAlign = resolveOverlayAlignMode({}, userSettings.defaultOverlayAlignMode);
                const alignPick = await vscode.window.showQuickPick(
                    overlayAlignModeQuickPickItems(extensionDefaultAlign, true),
                    {
                        placeHolder: `Overlay X alignment (omit overlayAlignMode in JSON → ${extensionDefaultAlign === OVERLAY_ALIGN_INTERPOLATE ? 'interpolate' : 'row index'} via vsplotter.defaultOverlayAlignMode)`,
                        matchOnDescription: true
                    }
                );
                if (!alignPick) {
                    return;
                }

                const plotTitle = overlayAutoTitle(xColumn, yColumns, userSettings.plotComputedColumnPrefix);
                const overlayPaths = selectedFiles.map(f => f.filename);
                let overlayAlignMode: OverlayAlignMode | undefined;
                if (alignPick.value === OVERLAY_ALIGN_INDEX) {
                    overlayAlignMode =
                        userSettings.defaultOverlayAlignMode === OVERLAY_ALIGN_INDEX
                            ? undefined
                            : OVERLAY_ALIGN_INDEX;
                } else {
                    overlayAlignMode =
                        userSettings.defaultOverlayAlignMode === OVERLAY_ALIGN_INTERPOLATE
                            ? undefined
                            : OVERLAY_ALIGN_INTERPOLATE;
                }
                const overlaySettings = new PlotSettings(
                    xColumn,
                    yColumns,
                    { title: plotTitle } as uPlot.Options,
                    subplots,
                    undefined,
                    overlayPaths,
                    undefined,
                    userSettings.plotComputedColumnPrefix,
                    overlayAlignMode
                );

                const plotInfo = await createOverlayPlotInfo(overlaySettings, {
                    onProgress: (progress: ParseProgress) => {
                        vscode.window.setStatusBarMessage(
                            `Parsing overlay: ${progress.percentage.toFixed(1)}%`,
                            1000
                        );
                    }
                });

                await createPlotPanel(plotInfo, overlayPaths[0], userSettings);
                plotTreeDataProvider.addOverlayPlot(plotInfo.settings);

                vscode.window.setStatusBarMessage(`Overlay plot created from ${selectedFiles.length} files`, 3000);
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Error creating overlay plot: ${errorMessage}`);
            }
        })
    );
}

export function getWebviewContentFromFile(
    mediaUri: string,
    htmlFilePath: string,
    extraVars: Record<string, string | number> = {}
) {
    const filePath = path.resolve(htmlFilePath);
    let html = fs.readFileSync(filePath, { encoding: 'utf-8' });

    // Replace the media URI placeholder, then any extra value-only {{key}} tokens.
    html = html.replace(/{{MEDIA_URI}}/g, mediaUri);
    for (const [key, value] of Object.entries(extraVars)) {
        html = html.replace(new RegExp('{{\\s*' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*}}', 'g'), String(value));
    }

    return html;
}