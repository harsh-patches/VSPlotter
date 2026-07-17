import * as vscode from 'vscode';
import { UserSettings, SUPPORTED_FILE_TYPES, getEffectiveFileExtensions, getFormatRegistry } from './vsplotter';
import { normalizePanelFilePath, OpenPanelRegistry } from './panelRegistry';

export type LiveRefreshFileHandler = (filePaths: string[]) => void | Promise<void>;

/**
 * Watches workspace data files and throttles content-change notifications for live refresh.
 */
export class LiveRefreshService implements vscode.Disposable {
    private _watchers: vscode.FileSystemWatcher[] = [];
    private _throttleTimer: NodeJS.Timeout | undefined;
    private _pendingPaths = new Set<string>();
    private _lastRefreshAt = 0;
    private _lastEnabled = false;

    constructor(
        private readonly _registry: OpenPanelRegistry,
        private readonly _onFilesChanged: LiveRefreshFileHandler
    ) {}

    dispose(): void {
        this.clearWatchers();
    }

    syncWatchers(): void {
        const settings = new UserSettings();
        const enabled = settings.liveRefreshEnabled;
        this._lastEnabled = enabled;
        if (!enabled && !this.hasLivePanels()) {
            this.clearWatchers();
            return;
        }
        if (this._watchers.length > 0) {
            return;
        }
        this.setupWatchers(settings);
    }

    private hasLivePanels(): boolean {
        const settings = new UserSettings();
        return this._registry.getCharts().some(c =>
            this._registry.isChartLiveRefreshEnabled(c, settings.liveRefreshEnabled)
        ) || this._registry.getGrids().some(g =>
            this._registry.isGridLiveRefreshEnabled(g, settings.liveRefreshEnabled, settings.liveRefreshRefreshGrids)
        ) || this._registry.getDashboards().some(d =>
            this._registry.isDashboardLiveRefreshEnabled(d, settings.liveRefreshEnabled)
        );
    }

    private clearWatchers(): void {
        if (this._throttleTimer) {
            clearTimeout(this._throttleTimer);
            this._throttleTimer = undefined;
        }
        this._pendingPaths.clear();
        this._lastRefreshAt = 0;
        for (const w of this._watchers) {
            w.dispose();
        }
        this._watchers = [];
    }

    private setupWatchers(userSettings: UserSettings): void {
        this.clearWatchers();
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
            return;
        }
        const extensions = getEffectiveFileExtensions(userSettings);
        const extGlob = (extensions.length > 0 ? extensions : SUPPORTED_FILE_TYPES).join(',');

        for (const folder of workspaceFolders) {
            let watcher: vscode.FileSystemWatcher;
            try {
                watcher = vscode.workspace.createFileSystemWatcher(
                    new vscode.RelativePattern(folder, `**/*{${extGlob}}`)
                );
            } catch {
                watcher = vscode.workspace.createFileSystemWatcher(`**/*{${extGlob}}`);
            }
            watcher.onDidChange(uri => {
                this.schedulePath(uri.fsPath, userSettings.liveRefreshThrottleMs);
            });
            this._watchers.push(watcher);
        }
    }

  /** Coalesce file events; fire at most once per throttleMs while a stream is active. */
    private schedulePath(fsPath: string, throttleMs: number): void {
        const settings = new UserSettings();
        if (!settings.liveRefreshEnabled && !this.hasLivePanels()) {
            return;
        }
        // Ignore derived conversion outputs — live refresh watches source files only.
        if (getFormatRegistry()?.isRecordedOutput(fsPath)) {
            return;
        }
        this._pendingPaths.add(normalizePanelFilePath(fsPath));
        if (this._throttleTimer) {
            return;
        }
        const now = Date.now();
        const sinceLast = this._lastRefreshAt === 0 ? throttleMs : now - this._lastRefreshAt;
        const delay = sinceLast >= throttleMs ? 0 : throttleMs - sinceLast;
        this._throttleTimer = setTimeout(() => {
            const paths = [...this._pendingPaths];
            this._pendingPaths.clear();
            this._throttleTimer = undefined;
            this._lastRefreshAt = Date.now();
            if (paths.length > 0) {
                void Promise.resolve(this._onFilesChanged(paths)).catch(err => {
                    console.warn('Live refresh handler error:', err);
                });
            }
        }, delay);
    }

    /** Call when workspace live-refresh setting or panel live toggles change. */
    onConfigurationOrPanelsChanged(): void {
        const settings = new UserSettings();
        if (!settings.liveRefreshEnabled && !this.hasLivePanels()) {
            this.clearWatchers();
            return;
        }
        if (this._watchers.length === 0) {
            this.setupWatchers(settings);
        }
    }

    /** Force watcher rebuild (e.g. when format-handler extensions change). */
    rebuildWatchers(): void {
        this.clearWatchers();
        this.syncWatchers();
    }
}
