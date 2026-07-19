import * as fs from 'fs';
import * as vscode from 'vscode';
import { UserSettings, SUPPORTED_FILE_TYPES, getEffectiveFileExtensions, getFormatRegistry } from './vsplotter';
import { normalizePanelFilePath, OpenPanelRegistry } from './panelRegistry';

export type LiveRefreshFileHandler = (filePaths: string[]) => void | Promise<void>;

type FileSnapshot = { mtimeMs: number; size: number };

/**
 * Watches workspace data files and throttles content-change notifications for live refresh.
 *
 * Uses VS Code's FileSystemWatcher when it fires, and also polls mtime/size of files
 * owned by open live panels. Polling is required in environments (Docker/LinuxKit,
 * some remote hosts) where inotify misses continuous appends from an external writer
 * until the writer closes the file.
 */
export class LiveRefreshService implements vscode.Disposable {
    private _watchers: vscode.FileSystemWatcher[] = [];
    private _throttleTimer: NodeJS.Timeout | undefined;
    private _pollTimer: NodeJS.Timeout | undefined;
    private _pendingPaths = new Set<string>();
    private _lastRefreshAt = 0;
    private _fileSnapshots = new Map<string, FileSnapshot>();
    private _polling = false;

    constructor(
        private readonly _registry: OpenPanelRegistry,
        private readonly _onFilesChanged: LiveRefreshFileHandler
    ) {}

    dispose(): void {
        this.clearWatchers();
    }

    syncWatchers(): void {
        const settings = new UserSettings();
        if (!settings.liveRefreshEnabled && !this.hasLivePanels()) {
            this.clearWatchers();
            return;
        }
        if (this._watchers.length === 0) {
            this.setupWatchers(settings);
        }
        this.syncPoller();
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

    /** Absolute paths currently owned by open panels that participate in live refresh. */
    private liveSourceFiles(): string[] {
        const settings = new UserSettings();
        const paths = new Set<string>();
        for (const c of this._registry.getCharts()) {
            if (this._registry.isChartLiveRefreshEnabled(c, settings.liveRefreshEnabled)) {
                for (const p of this._registry.chartSourceFiles(c)) {
                    paths.add(normalizePanelFilePath(p));
                }
            }
        }
        if (settings.liveRefreshRefreshGrids || this._registry.getGrids().some(g => g.liveRefreshEnabled === true)) {
            for (const g of this._registry.getGrids()) {
                if (this._registry.isGridLiveRefreshEnabled(
                    g,
                    settings.liveRefreshEnabled,
                    settings.liveRefreshRefreshGrids
                )) {
                    paths.add(normalizePanelFilePath(g.filePath));
                }
            }
        }
        for (const d of this._registry.getDashboards()) {
            if (this._registry.isDashboardLiveRefreshEnabled(d, settings.liveRefreshEnabled)) {
                for (const p of d.files) {
                    paths.add(normalizePanelFilePath(p));
                }
            }
        }
        return [...paths];
    }

    private clearWatchers(): void {
        this.stopPoller();
        if (this._throttleTimer) {
            clearTimeout(this._throttleTimer);
            this._throttleTimer = undefined;
        }
        this._pendingPaths.clear();
        this._lastRefreshAt = 0;
        this._fileSnapshots.clear();
        this.disposeFileWatchers();
    }

    private disposeFileWatchers(): void {
        for (const w of this._watchers) {
            w.dispose();
        }
        this._watchers = [];
    }

    private setupWatchers(userSettings: UserSettings): void {
        this.disposeFileWatchers();
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
            return;
        }
        const extensions = getEffectiveFileExtensions(userSettings);
        // Conventional brace form: `**/*.{csv,json}` (extensions stored with a leading dot).
        const bare = (extensions.length > 0 ? extensions : SUPPORTED_FILE_TYPES)
            .map(e => (e.startsWith('.') ? e.slice(1) : e));
        const extGlob = bare.join(',');

        for (const folder of workspaceFolders) {
            let watcher: vscode.FileSystemWatcher;
            try {
                watcher = vscode.workspace.createFileSystemWatcher(
                    new vscode.RelativePattern(folder, `**/*.{${extGlob}}`)
                );
            } catch {
                watcher = vscode.workspace.createFileSystemWatcher(`**/*.{${extGlob}}`);
            }
            watcher.onDidChange(uri => {
                this.schedulePath(uri.fsPath);
            });
            // A writer that replaces the file (unlink + create) only fires create.
            watcher.onDidCreate(uri => {
                this.schedulePath(uri.fsPath);
            });
            this._watchers.push(watcher);
        }
    }

    /** Coalesce file events; fire at most once per throttleMs while a stream is active. */
    private schedulePath(fsPath: string): void {
        const settings = new UserSettings();
        // Read the throttle live so setting changes apply without rebuilding watchers.
        const throttleMs = settings.liveRefreshThrottleMs;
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

    private stopPoller(): void {
        this._polling = false;
        if (this._pollTimer) {
            clearTimeout(this._pollTimer);
            this._pollTimer = undefined;
        }
    }

    private syncPoller(): void {
        const files = this.liveSourceFiles();
        if (files.length === 0) {
            this.stopPoller();
            // Drop snapshots for files no panel cares about anymore.
            this._fileSnapshots.clear();
            return;
        }
        // Prune snapshots for paths that are no longer live-watched.
        const live = new Set(files);
        for (const key of this._fileSnapshots.keys()) {
            if (!live.has(key)) {
                this._fileSnapshots.delete(key);
            }
        }
        if (!this._polling) {
            this._polling = true;
            this.armPollTimer(0);
        }
    }

    private armPollTimer(delayMs: number): void {
        if (this._pollTimer) {
            clearTimeout(this._pollTimer);
        }
        this._pollTimer = setTimeout(() => {
            this._pollTimer = undefined;
            void this.pollOnce().finally(() => {
                if (!this._polling) {
                    return;
                }
                const settings = new UserSettings();
                const interval = Math.max(50, settings.liveRefreshThrottleMs);
                this.armPollTimer(interval);
            });
        }, delayMs);
    }

    /** Compare mtime/size of live panel files against the last snapshot; schedule changes. */
    private async pollOnce(): Promise<void> {
        const files = this.liveSourceFiles();
        if (files.length === 0) {
            this.stopPoller();
            return;
        }
        for (const filePath of files) {
            let st: fs.Stats;
            try {
                st = await fs.promises.stat(filePath);
            } catch {
                this._fileSnapshots.delete(filePath);
                continue;
            }
            if (!st.isFile()) {
                continue;
            }
            const next: FileSnapshot = { mtimeMs: st.mtimeMs, size: st.size };
            const prev = this._fileSnapshots.get(filePath);
            this._fileSnapshots.set(filePath, next);
            if (!prev) {
                // First observation — seed only; don't refresh every open panel on register.
                continue;
            }
            if (prev.mtimeMs !== next.mtimeMs || prev.size !== next.size) {
                this.schedulePath(filePath);
            }
        }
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
        this.syncPoller();
    }

    /** Force watcher rebuild (e.g. when format-handler extensions change). */
    rebuildWatchers(): void {
        this.clearWatchers();
        this.syncWatchers();
    }
}
