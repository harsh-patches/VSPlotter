import * as path from 'path';
import * as vscode from 'vscode';
import type { CsvRowIndex } from './csvRowIndex';
import type { CoarseXIndex, LazyPlotPlan, PlotColumns, SeriesStats } from './lazyPlotHost';
import type { DecimationMode } from './plotDecimate';
import type { GridSettings, PlotInfo, UserSettings } from './vsplotter';

/** Normalize paths for registry lookups (absolute, platform separators). */
export function normalizePanelFilePath(filePath: string): string {
    return path.normalize(path.resolve(filePath));
}

/** Host-side state for a threshold-switched lazy plot (offset index, not the series). */
export type LazyPlotState = {
    index: CsvRowIndex;
    columns: PlotColumns;
    coarseX: CoarseXIndex;
    monotonic: boolean;
    totalPoints: number;
    xMin: number;
    xMax: number;
    maxPoints: number;
    mode: DecimationMode;
    /** How the stream converted this plot (X mode, columns). */
    plan: Extract<LazyPlotPlan, { ok: true }>;
    /** Whole-file Y statistics (σ bands and reference lines on every zoom). */
    stats: Record<string, SeriesStats>;
    /** Bumped per zoom request so a slow answer cannot overwrite a newer one. */
    viewportSeq?: number;
};

export type ChartPanelState = {
    plotInfo?: PlotInfo;
    filePath: string | undefined;
    linkedGridPanel?: vscode.WebviewPanel;
    dataSource: 'file' | 'grid';
    /** Per-panel live refresh; undefined follows workspace `liveRefresh.enabled`. */
    liveRefreshEnabled?: boolean;
    /** Present when the chart is backed by an offset index instead of a full series. */
    lazyPlot?: LazyPlotState;
};

export type RegisteredChart = {
    panel: vscode.WebviewPanel;
    state: ChartPanelState;
    userSettings: UserSettings;
};

/** Host-side state for a threshold-switched infinite (lazy) grid. */
export type LazyGridState = {
    index: CsvRowIndex;
    /** Absolute path actually indexed (may be a converted temp CSV). */
    indexedPath: string;
    columnsToInclude?: string[];
    blockSize: number;
    /** File-ordinal permutation under the active sort/filter; identity when unset. */
    permutation?: Uint32Array;
    /** Cache key for the current permutation. */
    permutationKey?: string;
};

export type RegisteredGrid = {
    panel: vscode.WebviewPanel;
    filePath: string;
    gridSettings?: GridSettings;
    rowCount: number;
    liveRefreshEnabled?: boolean;
    /** Present when the grid is backed by an offset index instead of full rowData. */
    lazy?: LazyGridState;
};

export type RegisteredDashboard = {
    panel: vscode.WebviewPanel;
    /** Absolute source files this dashboard reads (union across widgets). */
    files: string[];
    /** Dashboard definition (mode/title used by export scope prompts). */
    def?: {
        name: string;
        title?: string;
        mode?: string;
    };
    /** Per-panel live refresh; undefined follows workspace `liveRefresh.enabled`. */
    liveRefreshEnabled?: boolean;
    /** Re-post the dashboard payload to the webview (used by live refresh). */
    reload?: () => void | Promise<void>;
    /** When set, the next export saves to this path (skipping the save dialog) after render. */
    pendingExportOutputPath?: string;
    /** Scope for a deferred programmatic export triggered on renderComplete. */
    pendingExportScope?: 'current' | 'all';
    /** Format for a deferred programmatic export triggered on renderComplete. */
    pendingExportFormat?: 'interactive' | 'static';
    /** Ask the webview for an interactive-export size estimate (command-palette path). */
    requestExportEstimate?: () => Promise<number>;
    /** Webview Edit layout draft is dirty (toast on tab close). */
    layoutDirty?: boolean;
    /** JSON of `__dashboards__[name]` when the panel opened (stale-save guard). */
    openedConfigEntryJson?: string;
    /** Test hook: resolves `vsplotter.dashboardEditorAction('probeInspector')`. */
    inspectorProbeWait?: (result: unknown) => void;
};

/**
 * Tracks open chart and grid webview panels for live file refresh.
 */
export class OpenPanelRegistry {
    private readonly _charts = new Set<RegisteredChart>();
    private readonly _grids = new Set<RegisteredGrid>();
    private readonly _dashboards = new Set<RegisteredDashboard>();

    registerChart(entry: RegisteredChart): void {
        this._charts.add(entry);
        entry.panel.onDidDispose(() => {
            this._charts.delete(entry);
            if (entry.state.lazyPlot) {
                try {
                    entry.state.lazyPlot.index.close();
                } catch {
                    /* ignore */
                }
                entry.state.lazyPlot = undefined;
            }
        });
    }

    registerGrid(entry: RegisteredGrid): void {
        this._grids.add(entry);
        entry.panel.onDidDispose(() => {
            this._grids.delete(entry);
            if (entry.lazy) {
                try {
                    entry.lazy.index.close();
                } catch {
                    /* ignore */
                }
                entry.lazy = undefined;
            }
        });
    }

    registerDashboard(entry: RegisteredDashboard): void {
        this._dashboards.add(entry);
        entry.panel.onDidDispose(() => {
            this._dashboards.delete(entry);
        });
    }

    getCharts(): RegisteredChart[] {
        return [...this._charts];
    }

    getGrids(): RegisteredGrid[] {
        return [...this._grids];
    }

    getDashboards(): RegisteredDashboard[] {
        return [...this._dashboards];
    }

    getDashboardsForFile(filePath: string): RegisteredDashboard[] {
        const key = normalizePanelFilePath(filePath);
        return this.getDashboards().filter(d => d.files.some(p => normalizePanelFilePath(p) === key));
    }

    findDashboardByPanel(panel: vscode.WebviewPanel): RegisteredDashboard | undefined {
        return this.getDashboards().find(d => d.panel === panel);
    }

    isDashboardLiveRefreshEnabled(entry: RegisteredDashboard, workspaceEnabled: boolean): boolean {
        if (entry.liveRefreshEnabled === true) {
            return true;
        }
        if (entry.liveRefreshEnabled === false) {
            return false;
        }
        return workspaceEnabled && entry.files.length > 0;
    }

    getChartsForFile(filePath: string): RegisteredChart[] {
        const key = normalizePanelFilePath(filePath);
        return this.getCharts().filter(c => this.chartSourceFiles(c).some(p => normalizePanelFilePath(p) === key));
    }

    getGridsForFile(filePath: string): RegisteredGrid[] {
        const key = normalizePanelFilePath(filePath);
        return this.getGrids().filter(g => normalizePanelFilePath(g.filePath) === key);
    }

    getChartsLinkedToGrid(gridPanel: vscode.WebviewPanel): RegisteredChart[] {
        return this.getCharts().filter(c => c.state.linkedGridPanel === gridPanel);
    }

    findChartByPanel(panel: vscode.WebviewPanel): RegisteredChart | undefined {
        return this.getCharts().find(c => c.panel === panel);
    }

    findGridByPanel(panel: vscode.WebviewPanel): RegisteredGrid | undefined {
        return this.getGrids().find(g => g.panel === panel);
    }

    /** Absolute paths this chart depends on for file-based refresh (empty for grid-only). */
    chartSourceFiles(entry: RegisteredChart): string[] {
        const s = entry.state.plotInfo?.settings;
        if (!s) {
            return entry.state.filePath ? [entry.state.filePath] : [];
        }
        if (s.overlayFiles && s.overlayFiles.length >= 2) {
            return [...s.overlayFiles];
        }
        if (entry.state.dataSource === 'grid') {
            return [];
        }
        return entry.state.filePath ? [entry.state.filePath] : [];
    }

    isChartLiveRefreshEnabled(entry: RegisteredChart, workspaceEnabled: boolean): boolean {
        if (!workspaceEnabled) {
            return entry.state.liveRefreshEnabled === true;
        }
        if (entry.state.dataSource === 'grid') {
            return false;
        }
        if (entry.state.liveRefreshEnabled === false) {
            return false;
        }
        return this.chartSourceFiles(entry).length > 0;
    }

    /** Whether a grid-linked chart should replot after its source grid reloads from a file watch. */
    isGridLinkedChartLiveRefreshEnabled(entry: RegisteredChart, workspaceEnabled: boolean): boolean {
        if (entry.state.dataSource !== 'grid') {
            return false;
        }
        if (entry.state.liveRefreshEnabled === true) {
            return true;
        }
        if (entry.state.liveRefreshEnabled === false) {
            return false;
        }
        return workspaceEnabled;
    }

    isGridLiveRefreshEnabled(entry: RegisteredGrid, workspaceEnabled: boolean, refreshGrids: boolean): boolean {
        if (!workspaceEnabled || !refreshGrids) {
            return entry.liveRefreshEnabled === true;
        }
        if (entry.liveRefreshEnabled === false) {
            return false;
        }
        return true;
    }
}
