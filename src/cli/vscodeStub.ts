/**
 * Minimal `vscode` stand-in so Node can import `vsplotter.ts` without the extension host.
 * Only the surfaces touched at module load / plot-grid builders are implemented.
 */

type ConfigMap = Record<string, unknown>;

function readCliConfig(): ConfigMap {
    const g = globalThis as { __VSPLOTTER_CLI_CONFIG__?: ConfigMap };
    return g.__VSPLOTTER_CLI_CONFIG__ && typeof g.__VSPLOTTER_CLI_CONFIG__ === 'object'
        ? g.__VSPLOTTER_CLI_CONFIG__!
        : {};
}

function getNested(obj: ConfigMap, key: string): unknown {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
        return obj[key];
    }
    // Support dotted keys written flat ("gridOptions.pagination") and nested objects.
    const parts = key.split('.');
    let cur: unknown = obj;
    for (const p of parts) {
        if (!cur || typeof cur !== 'object' || !(p in (cur as object))) {
            return undefined;
        }
        cur = (cur as ConfigMap)[p];
    }
    return cur;
}

export class MarkdownString {
    public value: string;
    public isTrusted?: boolean;
    constructor(value?: string) {
        this.value = value ?? '';
    }
    appendMarkdown(value: string): this {
        this.value += value;
        return this;
    }
    appendText(value: string): this {
        this.value += value;
        return this;
    }
}

export class ThemeIcon {
    constructor(public readonly id: string, public readonly color?: unknown) {}
}

export class Uri {
    public readonly fsPath: string;
    public readonly path: string;
    public readonly scheme: string;
    constructor(fsPath: string, scheme = 'file') {
        this.fsPath = fsPath;
        this.path = fsPath;
        this.scheme = scheme;
    }
    static file(path: string): Uri {
        return new Uri(path, 'file');
    }
    static parse(value: string): Uri {
        return new Uri(value, 'file');
    }
    toString(): string {
        return this.fsPath;
    }
}

export enum TreeItemCollapsibleState {
    None = 0,
    Collapsed = 1,
    Expanded = 2
}

export class TreeItem {
    public label: string | { label: string };
    public collapsibleState: TreeItemCollapsibleState;
    public id?: string;
    public iconPath?: unknown;
    public tooltip?: unknown;
    public description?: string;
    public contextValue?: string;
    public command?: unknown;
    public resourceUri?: Uri;
    constructor(
        label: string | { label: string },
        collapsibleState: TreeItemCollapsibleState = TreeItemCollapsibleState.None
    ) {
        this.label = label;
        this.collapsibleState = collapsibleState;
    }
}

export class EventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    get event(): (listener: (e: T) => unknown) => { dispose: () => void } {
        return (listener: (e: T) => unknown) => {
            this.listeners.push(listener);
            return {
                dispose: () => {
                    this.listeners = this.listeners.filter(l => l !== listener);
                }
            };
        };
    }
    fire(data: T): void {
        for (const l of [...this.listeners]) {
            l(data);
        }
    }
    dispose(): void {
        this.listeners = [];
    }
}

export class FileSystemWatcher {
    private _onDidChange = new EventEmitter<Uri>();
    private _onDidCreate = new EventEmitter<Uri>();
    private _onDidDelete = new EventEmitter<Uri>();
    readonly onDidChange = this._onDidChange.event;
    readonly onDidCreate = this._onDidCreate.event;
    readonly onDidDelete = this._onDidDelete.event;
    dispose(): void {
        this._onDidChange.dispose();
        this._onDidCreate.dispose();
        this._onDidDelete.dispose();
    }
}

const configuration = {
    get<T>(key: string, defaultValue?: T): T {
        const fromCli = getNested(readCliConfig(), key);
        if (fromCli !== undefined) {
            return fromCli as T;
        }
        return defaultValue as T;
    },
    update: async () => undefined,
    has: () => false,
    inspect: () => undefined
};

export const workspace = {
    getConfiguration: (_section?: string) => configuration,
    workspaceFolders: undefined as undefined | Array<{ uri: Uri; name: string; index: number }>,
    onDidChangeConfiguration: new EventEmitter<unknown>().event,
    onDidChangeWorkspaceFolders: new EventEmitter<unknown>().event,
    createFileSystemWatcher: (_glob?: string) => new FileSystemWatcher(),
    findFiles: async () => [] as Uri[],
    asRelativePath: (p: string | Uri) => (typeof p === 'string' ? p : p.fsPath),
    fs: {
        readFile: async () => new Uint8Array(),
        writeFile: async () => undefined,
        stat: async () => ({ type: 1, ctime: 0, mtime: 0, size: 0 })
    }
};

export const window = {
    showWarningMessage: async (..._args: unknown[]) => undefined,
    showErrorMessage: async (..._args: unknown[]) => undefined,
    showInformationMessage: async (..._args: unknown[]) => undefined,
    showQuickPick: async () => undefined,
    createOutputChannel: () => ({
        appendLine: () => undefined,
        append: () => undefined,
        show: () => undefined,
        dispose: () => undefined
    }),
    activeTextEditor: undefined,
    visibleTextEditors: [] as unknown[],
    withProgress: async (_opts: unknown, task: (progress: unknown) => Promise<unknown>) =>
        task({ report: () => undefined })
};

export const commands = {
    executeCommand: async () => undefined,
    registerCommand: () => ({ dispose: () => undefined })
};

export const env = {
    appName: 'vsplotter-cli',
    machineId: 'cli',
    sessionId: 'cli'
};

export const version = '1.60.0';

export default {
    MarkdownString,
    ThemeIcon,
    Uri,
    TreeItem,
    TreeItemCollapsibleState,
    EventEmitter,
    FileSystemWatcher,
    workspace,
    window,
    commands,
    env,
    version
};
