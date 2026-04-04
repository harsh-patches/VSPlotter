import * as vscode from 'vscode';
import * as path from 'path';
import { PlotSettings, PlotInfo, GridInfo, createPlotInfo, createCustomPlot, createOverlayPlotInfo,
         PlotTreeItem, plotTreeDataProvider, showFileQuickPick,
         PlotFileData, UserSettings, parseFile, parseCSVHeadersOnly, ParseProgress,
         AutoPlotConfig, createAllSavedPlotsForFile, getWorkspaceFilenames, SubplotLayout, GridSettings,
         detectDelimiter, computeColumnStatistics, buildGridStatisticsPresentation,
         getActiveFile, realignPlotSettingsAfterColumnChange, overlayAutoTitle,
         collectRawColumnKeysForPlot, ROW_NUM_NAME, isPlotComputedColumnId, PLOT_COMPUTED_ID_PREFIX,
         resolvePlotComputedColumnPrefix,
         PLOT_SERIES_TRANSFORM_IDS,
         analyzePlotComputedExprForBridge,
         buildDependsOnFromExpr,
         compilePlotComputedExpr,
         OVERLAY_ALIGN_INDEX, OVERLAY_ALIGN_INTERPOLATE, resolveOverlayAlignMode,
         type OverlayAlignMode,
         type PlotComputedColumnDef,
         type PlotSeriesTransform } from './vsplotter';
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

/** Comma-separated dependsOn prefilled from static refs plus any existing manual deps. */
function mergeDependsOnPrefillExpr(expr: string, columnId: string, existing: string[] | undefined): string {
    const auto = buildDependsOnFromExpr(expr, columnId);
    const seen = new Set(auto);
    const out = [...auto];
    for (const d of existing ?? []) {
        if (d && !seen.has(d)) {
            seen.add(d);
            out.push(d);
        }
    }
    return out.join(', ');
}

/**
 * Updates all tree locations for a plot identified by the previous {@link PlotSettings.json} snapshot.
 */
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

        const settingsPlotItem = plotTreeDataProvider.settingsRoot.children.find(child => child.settings?.json === itemJson);
        if (settingsPlotItem) {
            plotTreeDataProvider.settingsRoot.updatePlotItem(settingsPlotItem, updated);
        }

        plotTreeDataProvider.refresh();
    } else if (isOverlay) {
        const overlayItem = plotTreeDataProvider.savedPlotsRoot.findOverlayPlotItemBySettingsJson(itemJson);
        if (overlayItem) {
            plotTreeDataProvider.savedPlotsRoot.updateOverlayPlotItem(overlayItem, updated);
        }
        plotTreeDataProvider.replaceOverlayInAutoConfig(oldSettings, updated);
        const settingsPlotItem = plotTreeDataProvider.settingsRoot.children.find(child => child.settings?.json === itemJson);
        if (settingsPlotItem) {
            plotTreeDataProvider.settingsRoot.updatePlotItem(settingsPlotItem, updated);
        }
        plotTreeDataProvider.refresh();
    } else {
        const settingsPlotItem = plotTreeDataProvider.settingsRoot.children.find(child => child.settings?.json === itemJson);
        if (settingsPlotItem) {
            plotTreeDataProvider.settingsRoot.updatePlotItem(settingsPlotItem, updated);
            plotTreeDataProvider.refresh();
        }
    }
}

export async function activate(context: vscode.ExtensionContext) {
    let activeGridPanel: vscode.WebviewPanel | undefined;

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
                    const settings = new PlotSettings(
                        'X',
                        ['Sin(x)', 'Cos(x)', 'EnumTest'],
                        { ...SAMPLE_CHART_UOPTS },
                        'vertical',
                        [['Sin(x)', 'Cos(x)'], ['Sin(x)', 'EnumTest']]
                    );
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

    type ChartPanelState = {
        plotInfo?: PlotInfo;
        filePath: string | undefined;
        linkedGridPanel?: vscode.WebviewPanel;
        dataSource: 'file' | 'grid';
    };

    function registerChartWebviewPanel(
        panel: vscode.WebviewPanel,
        state: ChartPanelState,
        userSettings: UserSettings,
        options?: { loadOnInit?: () => Promise<PlotInfo> }
    ): void {
        panel.webview.onDidReceiveMessage(async message => {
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
                        panel.webview.postMessage({
                            command: 'createPlot',
                            data: {
                                ...attachEditorMeta(info, state.filePath, state.dataSource),
                                plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                                defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode
                            }
                        });
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        vscode.window.showErrorMessage(`Error loading plot: ${errorMessage}`);
                    }
                    break;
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
                                defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode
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
                                defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode
                            });
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            panel.webview.postMessage({
                                command: 'columnHeaders',
                                headers: [],
                                columnLabels: {},
                                error: errorMessage,
                                plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                                defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode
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
                            defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode
                        });
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        panel.webview.postMessage({
                            command: 'columnHeaders',
                            headers: [],
                            columnLabels: {},
                            error: errorMessage,
                            plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                            defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode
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
                                const ex = (await postGridRpc(state.linkedGridPanel, 'vsplotterGridExtractPlotData', {
                                    x: toPersist.x,
                                    y: toPersist.y
                                })) as { filteredData?: PlotFileData; error?: string };
                                if (ex.error) {
                                    throw new Error(String(ex.error));
                                }
                                if (!ex.filteredData || !Array.isArray(ex.filteredData.rowData)) {
                                    throw new Error('Grid did not return plot data');
                                }
                                gridExtracted = ex.filteredData;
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
                            newInfo = await createPlotInfo(
                                state.filePath,
                                toPersist,
                                userSettings.enumerateStrings,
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
                        } else {
                            panel.webview.postMessage({
                                command: 'plotSettingsSaveResult',
                                ok: false,
                                error: 'No file path available to reload the plot'
                            });
                            return;
                        }
                        state.plotInfo = newInfo;
                        panel.title = newInfo.settings.title;
                        panel.webview.postMessage({
                            command: 'createPlot',
                            data: {
                                ...attachEditorMeta(newInfo, state.filePath, state.dataSource),
                                plotComputedColumnPrefixDefault: userSettings.plotComputedColumnPrefix,
                                defaultOverlayAlignMode: userSettings.defaultOverlayAlignMode
                            }
                        });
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
                    try {
                        vscode.window.showInformationMessage('Chart copied to clipboard');
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        vscode.window.showErrorMessage(`Error copying chart: ${errorMessage}`);
                    }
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
                
                if (settings && settings.x && settings.y) {
                    plotInfo = await createPlotInfo(filePath, settings, userSettings.enumerateStrings, existingData, progressOptions);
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
                            dataSource: options?.linkedGridPanel ? 'grid' : 'file'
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
        
        // Merge custom settings with global defaults BEFORE parsing
        const gridUserOptions = settings?.userOptions || userSettings.gridUserOptions;

        // Process each selected file
        let successCount = 0;
        let errorCount = 0;
        const errors: string[] = [];

        for (const item of selectedItems) {
            try {
                const uri = vscode.Uri.file(item.filename);
                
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
                const fileData: PlotFileData = await parseFile(uri.fsPath, {
                    onProgress: (progress: ParseProgress) => {
                        vscode.window.setStatusBarMessage(
                            `Parsing ${path.basename(uri.fsPath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                            1000
                        );
                    },
                    convertNumericColumns: true,
                    columnsToInclude: columnsToInclude
                });
                
                createAGGrid(uri, settings, fileData);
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
        
        // Merge custom settings with global defaults BEFORE parsing
        const gridOptions = gridSettings?.gridOptions || userSettings.gridOptions;
        const gridUserOptions = gridSettings?.userOptions || userSettings.gridUserOptions;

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
        
        const fileData = existingData ? existingData : (filePath.length > 1) ? await parseFile(filePath, {
            onProgress: (progress: ParseProgress) => {
                vscode.window.setStatusBarMessage(
                    `Parsing ${path.basename(filePath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                    1000
                );
            },
            convertNumericColumns: true,  // Grids display all columns, so convert during parsing
            columnsToInclude: columnsToInclude  // Only parse visible columns if specified
        }) : undefined;

        if (fileData) { 
            // Create a webview panel with the file data
            
            // Use custom title if provided in grid settings
            const customTitle = gridSettings?.title;
            const panelTitle = customTitle || ((filePath.length > 1) ? path.basename(filePath) : "New Grid Table");
            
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
            panel.onDidDispose(() => { if (activeGridPanel === panel) { activeGridPanel = undefined; } });
            panel.onDidChangeViewState(e => { if (e.webviewPanel.active) { activeGridPanel = panel; } });
            
            const statistics = userSettings.computeColumnStatistics
                ? buildGridStatisticsPresentation(fileData, computeColumnStatistics(fileData), gridOptions)
                : undefined;
            const gridInfo = {
                data : fileData,
                gridOptions : gridOptions,
                userOptions : gridUserOptions,
                filename : filePath,
                rowCount : fileData.rowData.length,
                userSettings : userSettings,
                statistics : statistics
            };

            panel.webview.onDidReceiveMessage(async message => {
                if (completeGridRpcRequest(message)) {
                    return;
                }
                switch (message.command) {
                    case 'initComplete':
                        try {
                            if (fileData.rowData.length > 50000) {
                                await sendGridDataChunked(panel, gridInfo);
                            } else {
                                panel.webview.postMessage({ command: 'createGrid', data: gridInfo });
                            }
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error loading Grid: ${errorMessage}`);
                        }
                        break;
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
                            // Use filtered data if provided, otherwise use the full fileData
                            const dataToPlot = message.data.filteredData || fileData;
                            
                            if (message.data.filteredData) {
                                vscode.window.setStatusBarMessage(
                                    `Plotting ${message.data.filteredData.rowData.length} filtered rows`, 
                                    3000
                                );
                            }
                            
                            createChart(filePath, settings, dataToPlot, { linkedGridPanel: panel });
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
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
                                    const gridSettings = new GridSettings(gridOptions, gridUserOptions, settingsTitle);
                                    plotTreeDataProvider.addGridItem(filePath, gridSettings);
                                    
                                    const gridInfo = {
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
                                    };
                                    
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
                    case 'copyToClipboard':
                        try {
                            vscode.env.clipboard.writeText(message.data.text);
                            vscode.window.showInformationMessage('Settings copied to clipboard');
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error copying to clipboard: ${errorMessage}`);
                        }
                        break;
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
                // Replace the media URI in the HTML content
                let updatedHtmlContent = htmlContent.replace(/.\/lib\//g, mediaUri + '/lib/');
                updatedHtmlContent = updatedHtmlContent.replace(/.\/darktheme.css/g, mediaUri + '/darktheme.css');
                updatedHtmlContent = updatedHtmlContent.replace(/.\/plot-standalone.js/g, mediaUri + '/plot-standalone.js');
                panel.webview.html = updatedHtmlContent;
            });
        }
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createChart',  createChart));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createNewChart',  createNewChart));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createNewGrid',  createNewGrid));

    // Initialize the file explorer in the background (non-blocking)
    plotTreeDataProvider.initialize().catch(error => {
        console.error('Error initializing file explorer:', error);
    });

    // Register the plotTreeDataProvider
    const treeView = vscode.window.createTreeView('vsplotterPlots', {
        treeDataProvider: plotTreeDataProvider,
        showCollapseAll: true,
        manageCheckboxStateManually: false
    });

    // Add the treeView to subscriptions so it gets disposed automatically
    context.subscriptions.push(treeView);
    
    // Add plotTreeDataProvider to subscriptions for proper disposal
    context.subscriptions.push(plotTreeDataProvider);

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.deleteItem', (item: PlotTreeItem) => {
            plotTreeDataProvider.deleteItem(item);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.refreshExplorer', async () => {
            await plotTreeDataProvider.initialize();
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
                // Get current auto-plot configurations
                const currentConfigs = (plotTreeDataProvider as any)._autoPlotConfigs;
                
                if (!currentConfigs || currentConfigs.length === 0) {
                    vscode.window.showWarningMessage('No auto-plot configurations found to save.');
                    return;
                }

                // Merge all configurations into a single object and deduplicate settings
                const mergedConfig: AutoPlotConfig = {};
                for (const config of currentConfigs) {
                    for (const [pattern, settingsArray] of Object.entries(config)) {
                        if (!mergedConfig[pattern]) {
                            mergedConfig[pattern] = [];
                        }
                        
                        // Add settings that don't already exist (deduplicate by JSON string)
                        for (const settings of settingsArray as any[]) {
                            const settingsJson = JSON.stringify(settings);
                            const alreadyExists = mergedConfig[pattern].some(existing => 
                                JSON.stringify(existing) === settingsJson
                            );
                            
                            if (!alreadyExists) {
                                mergedConfig[pattern].push(settings);
                            }
                        }
                    }
                }

                // Show save dialog
                const uri = await vscode.window.showSaveDialog({
                    defaultUri: vscode.Uri.file('vsplotter.json'),
                    filters: {
                        'JSON Files': ['json'],
                        'All Files': ['*']
                    }
                });

                if (uri) {
                    const configJson = JSON.stringify(mergedConfig, null, 2);
                    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(configJson));
                    vscode.window.showInformationMessage(`Auto-plot configuration saved to ${path.basename(uri.fsPath)}`);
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
                    if (provider.validateAutoPlotConfig && provider.validateAutoPlotConfig(config)) {
                        // Load the configuration
                        provider._autoPlotConfigs = [config];
                        
                        // Re-apply configurations to all files
                        provider.applyAutoPlotConfigsToAllFiles(require('vscode'));
                        provider.applyOverlayAutoConfigs();
                        
                        // Refresh the tree view
                        provider._onDidChangeTreeData.fire();
                        
                        vscode.window.setStatusBarMessage(`Auto-plot configuration loaded from ${path.basename(fileUri.fsPath)}`, 3000);
                    } else {
                        vscode.window.setStatusBarMessage('Invalid configuration file format. Please check the JSON structure.', 3000);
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
            
            if (item.settings) {
                // This is a plot node - copy just this plot's settings
                jsonSettings = JSON.stringify(item.settings.toJSON(), null, 2);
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
            } else {
                vscode.window.showWarningMessage('Selected item has no settings to copy.');
                return;
            }
            
            try {
                await vscode.env.clipboard.writeText(jsonSettings);
                const itemType = item.settings ? 'plot settings' : 'file settings';
                vscode.window.setStatusBarMessage(`JSON ${itemType} copied to clipboard`, 3000);
            } catch (error) {
                vscode.window.setStatusBarMessage(`Failed to copy JSON settings: ${error}`, 3000);
            }
        })
    );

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
            const isOverlay = PlotSettings.isOverlay(settings);
            const overlayHeaderFile =
                isOverlay && settings.overlayFiles
                    ? settings.overlayFiles.find(f => fs.existsSync(f)) ?? settings.overlayFiles[0]
                    : undefined;
            let currentSettings = { ...settings.toJSON() } as {
                x: string;
                y: string[];
                opts?: uPlot.Options;
                subplots?: SubplotLayout;
                subplotGroups?: string[][];
                overlayFiles?: string[];
                overlayAlignMode?: typeof OVERLAY_ALIGN_INDEX | typeof OVERLAY_ALIGN_INTERPOLATE;
                plotComputedColumns?: Record<string, PlotComputedColumnDef>;
                plotComputedColumnPrefix?: string;
            };
            let hasChanges = false;

            const syncCurrentFromPlotSettings = (s: PlotSettings) => {
                const j = s.toJSON();
                currentSettings.x = j.x;
                currentSettings.y = j.y;
                currentSettings.opts = j.opts;
                currentSettings.subplots = j.subplots;
                currentSettings.subplotGroups = j.subplotGroups;
                currentSettings.overlayFiles = j.overlayFiles;
                currentSettings.overlayAlignMode = j.overlayAlignMode;
                currentSettings.plotComputedColumns = j.plotComputedColumns;
                currentSettings.plotComputedColumnPrefix = j.plotComputedColumnPrefix;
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
                            label: '$(symbol-array) Y-Axis Column(s)', 
                            value: 'y', 
                            description: `Current: ${currentSettings.y.join(', ')}`,
                            detail: 'Change the columns used for the Y-axis'
                        },
                        ...(isOverlay
                            ? [
                                {
                                    label: '$(layers) Overlay files',
                                    value: 'overlayFiles',
                                    description: `Current: ${currentSettings.overlayFiles?.length ?? 0} file(s)`,
                                    detail: (currentSettings.overlayFiles ?? []).map(f => path.basename(f)).join(', ') || 'Choose 2+ workspace files (same X/Y columns in each)'
                                },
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
                        ...(!isOverlay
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
                        ...(!isOverlay
                            ? [
                                  {
                                      label: '$(symbol-misc) Computed columns & transforms',
                                      value: 'plotComputeds',
                                      description: `Current: ${Object.keys(currentSettings.plotComputedColumns ?? {}).length} defined`,
                                      detail:
                                          'Expression (validated, auto dependsOn from bracket refs) or Source column + optional transform; Edit Plot Settings mirrors the chart modal'
                                  },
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
                            const headerPath = item.filename ?? overlayHeaderFile;
                            // Get available columns from the file
                            if (headerPath) {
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
                                    continue; // Continue the loop
                                }
                            } else {
                                const xColumn = await vscode.window.showInputBox({
                                    prompt: '$(settings-edit) Enter new X-axis column name',
                                    value: currentSettings.x,
                                    validateInput: (value) => value.trim() ? null : 'Column name cannot be empty'
                                });
                                if (xColumn) {
                                    newValue = xColumn;
                                }
                            }
                            break;
                        }

                        case 'y': {
                            const headerPathY = item.filename ?? overlayHeaderFile;
                            // Get available columns from the file
                            if (headerPathY) {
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
                                    continue; // Continue the loop
                                }
                            } else {
                                const yColumnsInput = await vscode.window.showInputBox({
                                    prompt: '$(settings-edit) Enter Y-axis column name(s) (comma-separated)',
                                    value: currentSettings.y.join(', '),
                                    validateInput: (value) => value.trim() ? null : 'At least one column name is required'
                                });
                                if (yColumnsInput) {
                                    newValue = yColumnsInput.split(',').map(col => col.trim()).filter(col => col);
                                }
                            }
                            break;
                        }

                        case 'plotComputeds': {
                            const ccPrefix = effectivePlotComputedPrefix(currentSettings);
                            const pcIn = { ...(currentSettings.plotComputedColumns ?? {}) };
                            const pickDefinitionKind = async (
                                placeHolder: string,
                                initial: 'expr' | 'source' | undefined
                            ): Promise<'expr' | 'source' | undefined> => {
                                const items = [
                                    {
                                        label: 'Expression',
                                        value: 'expr' as const,
                                        description:
                                            'JavaScript (body of return (…)); validated; dependsOn from params.data["col"] / getValue refs',
                                        picked: initial === 'expr'
                                    },
                                    {
                                        label: 'Source column',
                                        value: 'source' as const,
                                        description: 'Copy a raw column or computed id; ordering follows source',
                                        picked: initial === 'source'
                                    }
                                ];
                                const p = await vscode.window.showQuickPick(items, { placeHolder });
                                return p?.value;
                            };
                            const parseDependsOn = (depStr: string | undefined): string[] | undefined => {
                                if (depStr === undefined) {
                                    return undefined;
                                }
                                const arr = depStr.trim()
                                    ? depStr.split(',').map(s => s.trim()).filter(Boolean)
                                    : [];
                                return arr.length > 0 ? arr : undefined;
                            };
                            const action = await vscode.window.showQuickPick(
                                [
                                    {
                                        label: 'Add computed column',
                                        value: 'addUnified',
                                        description: `Choose Expression or Source; id must start with ${ccPrefix}`
                                    },
                                    { label: 'Edit computed column', value: 'edit' },
                                    { label: 'Remove…', value: 'remove' },
                                    { label: 'Clear all computed columns', value: 'clear' }
                                ],
                                { placeHolder: 'Computed columns & built-in transforms' }
                            );
                            if (!action) {
                                continue;
                            }
                            if (action.value === 'clear') {
                                delete currentSettings.plotComputedColumns;
                                hasChanges = true;
                                continue;
                            }
                            if (action.value === 'remove') {
                                const ids = Object.keys(pcIn);
                                if (ids.length === 0) {
                                    vscode.window.showInformationMessage('No computed columns to remove.');
                                    continue;
                                }
                                const pick = await vscode.window.showQuickPick(ids, {
                                    canPickMany: true,
                                    placeHolder: 'Select computed column id(s) to remove'
                                });
                                if (!pick || pick.length === 0) {
                                    continue;
                                }
                                const next = { ...pcIn };
                                for (const id of pick) {
                                    delete next[id];
                                }
                                currentSettings.plotComputedColumns =
                                    Object.keys(next).length > 0 ? next : undefined;
                                hasChanges = true;
                                continue;
                            }
                            const pickTransform = async (): Promise<PlotSeriesTransform | undefined> => {
                                const items: { label: string; value: PlotSeriesTransform }[] = [
                                    { label: 'Post-transform: none', value: 'none' }
                                ];
                                for (const id of PLOT_SERIES_TRANSFORM_IDS) {
                                    if (id === 'none') {
                                        continue;
                                    }
                                    items.push({ label: `Post-transform: ${id}`, value: id });
                                }
                                const p = await vscode.window.showQuickPick(items, {
                                    placeHolder: 'Built-in transform on this series'
                                });
                                if (!p) {
                                    return undefined;
                                }
                                return p.value;
                            };
                            const promptSynthId = async (placeHolder: string): Promise<string | undefined> => {
                                const id = await vscode.window.showInputBox({
                                    prompt: `Synthetic id (must start with ${ccPrefix})`,
                                    placeHolder,
                                    validateInput: v => {
                                        const t = v.trim();
                                        if (!isPlotComputedColumnId(t, ccPrefix)) {
                                            return `Id must match prefix "${ccPrefix}" + letters/digits/_/-`;
                                        }
                                        return null;
                                    }
                                });
                                return id?.trim();
                            };
                            if (action.value === 'edit') {
                                const ids = Object.keys(pcIn);
                                if (ids.length === 0) {
                                    vscode.window.showInformationMessage('No computed columns to edit.');
                                    continue;
                                }
                                const id = await vscode.window.showQuickPick(ids, {
                                    placeHolder: 'Pick computed column id'
                                });
                                if (!id) {
                                    continue;
                                }
                                const def = pcIn[id];
                                const initialKind: 'expr' | 'source' | undefined =
                                    def.expr?.trim() ? 'expr' : def.source?.trim() ? 'source' : undefined;
                                const kind = await pickDefinitionKind(
                                    'Definition: Expression or Source column?',
                                    initialKind
                                );
                                if (!kind) {
                                    continue;
                                }
                                if (kind === 'expr') {
                                    const expr = await vscode.window.showInputBox({
                                        prompt: 'Expression body (JavaScript, inside return (…))',
                                        value: def.expr ?? '',
                                        validateInput: v => {
                                            const t = (v ?? '').trim();
                                            if (!t) {
                                                return 'Expression is required';
                                            }
                                            const r = compilePlotComputedExpr(t);
                                            return r.ok ? null : (r.error ?? 'Invalid expression');
                                        }
                                    });
                                    if (expr === undefined) {
                                        continue;
                                    }
                                    const ex = expr.trim();
                                    const depStr = await vscode.window.showInputBox({
                                        prompt:
                                            'dependsOn: comma-separated (auto-filled from refs — add extras for dynamic keys)',
                                        value: mergeDependsOnPrefillExpr(ex, id, def.dependsOn)
                                    });
                                    if (depStr === undefined) {
                                        continue;
                                    }
                                    const tr = await pickTransform();
                                    if (tr === undefined) {
                                        continue;
                                    }
                                    const dependsOn = parseDependsOn(depStr);
                                    const entry: PlotComputedColumnDef = {
                                        expr: ex,
                                        dependsOn,
                                        ...(tr !== 'none' ? { transform: tr } : {})
                                    };
                                    currentSettings.plotComputedColumns = { ...pcIn, [id]: entry };
                                    hasChanges = true;
                                    continue;
                                }
                                const source = await vscode.window.showInputBox({
                                    prompt: 'Source column or computed id to copy',
                                    value: def.source ?? '',
                                    validateInput: v => (v.trim() ? null : 'Required')
                                });
                                if (!source) {
                                    continue;
                                }
                                const tr = await pickTransform();
                                if (tr === undefined) {
                                    continue;
                                }
                                const entry: PlotComputedColumnDef = {
                                    source: source.trim(),
                                    ...(tr !== 'none' ? { transform: tr } : {})
                                };
                                currentSettings.plotComputedColumns = { ...pcIn, [id]: entry };
                                hasChanges = true;
                                continue;
                            }
                            if (action.value === 'addUnified') {
                                const kind = await pickDefinitionKind(
                                    'Definition: Expression or Source column?',
                                    undefined
                                );
                                if (!kind) {
                                    continue;
                                }
                                const tid = await promptSynthId(
                                    kind === 'expr' ? `${ccPrefix}total` : `${ccPrefix}sin_delta`
                                );
                                if (!tid) {
                                    continue;
                                }
                                if (kind === 'expr') {
                                    const expr = await vscode.window.showInputBox({
                                        prompt: 'Expression body (e.g. params.data["A"] + params.data["B"])',
                                        value: '',
                                        validateInput: v => {
                                            const t = (v ?? '').trim();
                                            if (!t) {
                                                return 'Expression is required';
                                            }
                                            const r = compilePlotComputedExpr(t);
                                            return r.ok ? null : (r.error ?? 'Invalid expression');
                                        }
                                    });
                                    if (expr === undefined) {
                                        continue;
                                    }
                                    const ex = expr.trim();
                                    const depStr = await vscode.window.showInputBox({
                                        prompt:
                                            'dependsOn: comma-separated (auto-filled from refs — add extras for dynamic keys)',
                                        value: mergeDependsOnPrefillExpr(ex, tid, undefined)
                                    });
                                    if (depStr === undefined) {
                                        continue;
                                    }
                                    const tr = await pickTransform();
                                    if (tr === undefined) {
                                        continue;
                                    }
                                    const dependsOn = parseDependsOn(depStr);
                                    currentSettings.plotComputedColumns = {
                                        ...pcIn,
                                        [tid]: {
                                            expr: ex,
                                            dependsOn,
                                            ...(tr !== 'none' ? { transform: tr } : {})
                                        }
                                    };
                                    hasChanges = true;
                                    continue;
                                }
                                const source = await vscode.window.showInputBox({
                                    prompt: 'Source column or computed id to copy',
                                    validateInput: v => (v.trim() ? null : 'Required')
                                });
                                if (!source) {
                                    continue;
                                }
                                const tr = await pickTransform();
                                if (tr === undefined) {
                                    continue;
                                }
                                currentSettings.plotComputedColumns = {
                                    ...pcIn,
                                    [tid]: {
                                        source: source.trim(),
                                        ...(tr !== 'none' ? { transform: tr } : {})
                                    }
                                };
                                hasChanges = true;
                                continue;
                            }
                            continue;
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
                            const rawNeeded = collectRawColumnKeysForPlot(probe).filter(c => c !== ROW_NUM_NAME);
                            let columnsOk = true;
                            for (const fp of paths) {
                                try {
                                    const headers = await parseCSVHeadersOnly(fp);
                                    const missing = rawNeeded.filter(col => !headers.includes(col));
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
                            const subplotsOptions = [
                                { label: '$(split-horizontal) Horizontal', value: 'horizontal', description: 'Arrange subplots side-by-side' },
                                { label: '$(split-vertical) Vertical', value: 'vertical', description: 'Stack subplots vertically' },
                                { label: '$(layout) Grid', value: 'grid', description: 'Arrange subplots in a grid' },
                                { label: '$(close) None', value: 'none', description: 'Use single plot with all Y-axes' },
                                { label: '$(settings-gear) Use Default', value: undefined, description: 'Use global setting' }
                            ];
                            const selectedSubplots = await vscode.window.showQuickPick(subplotsOptions, {
                                placeHolder: '$(split-vertical) Select subplot layout',
                                matchOnDescription: true
                            });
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
                    }

                    // Update the current settings if a new value was provided
                    if (newValue !== null || newValue === undefined || selectedOption.value === 'title' || selectedOption.value === 'width' || selectedOption.value === 'height' || selectedOption.value === 'subplots' || selectedOption.value === 'subplotGroups') {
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
                    // For global settings, check titles in settingsRoot
                    existingTitles.push(...plotTreeDataProvider.settingsRoot.children
                        .filter(child => child.settings && 'x' in child.settings)
                        .map(child => {
                            const plotSettings = child.settings as PlotSettings;
                            return plotSettings.opts?.title || plotSettings.title;
                        }));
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
                    undefined,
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

export function getWebviewContentFromFile(mediaUri: string, htmlFilePath: string) {
    const filePath = path.resolve(htmlFilePath);
    let html = fs.readFileSync(filePath, { encoding: 'utf-8' });

    // Replace the placeholder with the actual media URI
    html = html.replace(/{{MEDIA_URI}}/g, mediaUri);

    return html;
}