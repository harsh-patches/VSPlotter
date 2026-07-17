/**
 * Custom file-format handlers: declarative converters that write CSV/JSON to a
 * configured output path, then feed the existing parseFile pipeline.
 *
 * Keep vscode-free where possible; host-facing concerns (trust, consent, prompts,
 * memento) are injected via {@link FormatConversionHost}.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/** Reserved top-level key in `.vscode/vsplotter.json` for format handlers. */
export const VS_FORMATS_CONFIG_KEY = '__formats__';

export type FormatOutputFormat = 'csv' | 'json';

export type FormatParamDef = {
    prompt: string;
    listArg: string;
};

export type FormatHandler = {
    /** Map key from `__formats__` / settings (for logging). */
    name: string;
    extensions: string[];
    command: string;
    args: string[];
    /** Output path template (may contain `${…}` variables). */
    output: string;
    outputFormat: FormatOutputFormat;
    deleteOutputAfterLoad?: boolean;
    timeoutMs: number;
    params?: Record<string, FormatParamDef>;
    /** True when loaded from workspace `.vscode/vsplotter.json` (needs consent). */
    fromWorkspace: boolean;
};

export type FormatVarContext = {
    file: string;
    fileDir: string;
    fileBasename: string;
    fileBasenameNoExt: string;
    output?: string;
    workspaceFolder: string;
    extensionPath: string;
};

/** Sidecar freshness record stored per output path. */
export type ConversionSidecarRecord = {
    sourcePath: string;
    sourceMtimeMs: number;
    sourceSize: number;
    commandLine: string;
    params: Record<string, string>;
};

export type FormatParseContext = {
    /** When false, missing pinned params error instead of prompting (dashboards). Default true. */
    allowPrompt?: boolean;
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isExtensionString(v: unknown): v is string {
    return typeof v === 'string' && /^\.[A-Za-z0-9_+-]+$/.test(v);
}

function isValidParamDef(v: unknown): v is FormatParamDef {
    return isPlainObject(v)
        && typeof v.prompt === 'string'
        && v.prompt.length > 0
        && typeof v.listArg === 'string'
        && v.listArg.length > 0;
}

/**
 * Validate one handler object (name supplied separately).
 * Invalid handlers are rejected by {@link parseFormatHandlers}.
 */
export function isValidFormatHandler(obj: unknown): boolean {
    if (!isPlainObject(obj)) {
        return false;
    }
    if (!Array.isArray(obj.extensions) || obj.extensions.length === 0 || !obj.extensions.every(isExtensionString)) {
        return false;
    }
    if (typeof obj.command !== 'string' || obj.command.trim().length === 0) {
        return false;
    }
    if (!Array.isArray(obj.args) || !obj.args.every(a => typeof a === 'string')) {
        return false;
    }
    if (typeof obj.output !== 'string' || obj.output.trim().length === 0) {
        return false;
    }
    if (obj.outputFormat !== undefined && obj.outputFormat !== 'csv' && obj.outputFormat !== 'json') {
        return false;
    }
    if (obj.deleteOutputAfterLoad !== undefined && typeof obj.deleteOutputAfterLoad !== 'boolean') {
        return false;
    }
    if (obj.timeoutMs !== undefined && (typeof obj.timeoutMs !== 'number' || !Number.isFinite(obj.timeoutMs) || obj.timeoutMs <= 0)) {
        return false;
    }
    if (obj.params !== undefined) {
        if (!isPlainObject(obj.params)) {
            return false;
        }
        for (const def of Object.values(obj.params)) {
            if (!isValidParamDef(def)) {
                return false;
            }
        }
    }
    return true;
}

export type ParseFormatHandlersResult = {
    handlers: FormatHandler[];
    warnings: string[];
};

/**
 * Parse a `__formats__` / `formatHandlers` map into validated handlers.
 * Invalid entries are skipped with warnings.
 */
export function parseFormatHandlers(
    raw: unknown,
    fromWorkspace: boolean,
    warnings: string[] = []
): FormatHandler[] {
    if (!isPlainObject(raw)) {
        if (raw !== undefined && raw !== null) {
            warnings.push('format handlers must be an object map of name → handler');
        }
        return [];
    }
    const out: FormatHandler[] = [];
    for (const [name, def] of Object.entries(raw)) {
        if (!isValidFormatHandler(def)) {
            warnings.push(`Skipping invalid format handler "${name}"`);
            continue;
        }
        const d = def as Record<string, unknown>;
        const extensions = (d.extensions as string[]).map(e => e.toLowerCase());
        out.push({
            name,
            extensions,
            command: (d.command as string).trim(),
            args: [...(d.args as string[])],
            output: d.output as string,
            outputFormat: d.outputFormat === 'json' ? 'json' : 'csv',
            deleteOutputAfterLoad: typeof d.deleteOutputAfterLoad === 'boolean' ? d.deleteOutputAfterLoad : undefined,
            timeoutMs: typeof d.timeoutMs === 'number' ? d.timeoutMs : 30000,
            params: d.params as Record<string, FormatParamDef> | undefined,
            fromWorkspace
        });
    }
    return out;
}

/** Replace `${var}` placeholders. Unknown placeholders are left unchanged. */
export function substituteFormatVariables(template: string, ctx: FormatVarContext): string {
    const map: Record<string, string | undefined> = {
        file: ctx.file,
        fileDir: ctx.fileDir,
        fileBasename: ctx.fileBasename,
        fileBasenameNoExt: ctx.fileBasenameNoExt,
        output: ctx.output,
        workspaceFolder: ctx.workspaceFolder,
        extensionPath: ctx.extensionPath
    };
    return template.replace(/\$\{([A-Za-z]+)\}/g, (match, key: string) => {
        const v = map[key];
        return v !== undefined ? v : match;
    });
}

/** Sanitize a param value for use in an output filename. */
export function sanitizeForFilename(value: string): string {
    return value.replace(/[^A-Za-z0-9._+-]+/g, '_').replace(/^_+|_+$/g, '') || 'param';
}

export function buildFormatVarContext(
    sourceFile: string,
    workspaceFolder: string,
    extensionPath: string,
    params: Record<string, string> = {},
    output?: string
): FormatVarContext {
    const file = path.resolve(sourceFile);
    const fileDir = path.dirname(file);
    const fileBasename = path.basename(file);
    const ext = path.extname(fileBasename);
    let fileBasenameNoExt = ext.length > 0 ? fileBasename.slice(0, -ext.length) : fileBasename;
    const keys = Object.keys(params).sort();
    if (keys.length > 0) {
        const suffix = keys.map(k => `${sanitizeForFilename(k)}-${sanitizeForFilename(params[k])}`).join('_');
        fileBasenameNoExt = `${fileBasenameNoExt}_${suffix}`;
    }
    return {
        file,
        fileDir,
        fileBasename,
        fileBasenameNoExt,
        output,
        workspaceFolder,
        extensionPath
    };
}

/**
 * Resolve the absolute output path for a handler + source file + params.
 * Relative `output` templates are resolved against the source file's directory.
 */
export function resolveOutputPath(
    handler: FormatHandler,
    sourceFile: string,
    workspaceFolder: string,
    extensionPath: string,
    params: Record<string, string> = {}
): string {
    const ctx = buildFormatVarContext(sourceFile, workspaceFolder, extensionPath, params);
    const substituted = substituteFormatVariables(handler.output, ctx);
    if (path.isAbsolute(substituted)) {
        return path.normalize(substituted);
    }
    return path.normalize(path.resolve(ctx.fileDir, substituted));
}

/**
 * True when `outputPath` is inside one of the allowed roots (workspace folders or extension storage).
 */
export function isOutputPathAllowed(outputPath: string, allowedRoots: string[]): boolean {
    const resolved = path.resolve(outputPath);
    for (const root of allowedRoots) {
        if (!root) {
            continue;
        }
        const normalizedRoot = path.resolve(root);
        if (resolved === normalizedRoot || resolved.startsWith(normalizedRoot + path.sep)) {
            return true;
        }
    }
    return false;
}

export function buildCommandLine(command: string, args: string[]): string {
    const quote = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
    return [command, ...args].map(quote).join(' ');
}

export function buildConverterArgs(
    handler: FormatHandler,
    sourceFile: string,
    outputPath: string,
    workspaceFolder: string,
    extensionPath: string,
    params: Record<string, string>
): string[] {
    const ctx = buildFormatVarContext(sourceFile, workspaceFolder, extensionPath, params, outputPath);
    const args = handler.args.map(a => substituteFormatVariables(a, ctx));
    for (const [key, value] of Object.entries(params)) {
        args.push(`--${key}`, value);
    }
    return args;
}

/** Args for `--list` enumeration: drop `${output}` placeholders and do not pass output path. */
export function buildListArgs(
    handler: FormatHandler,
    sourceFile: string,
    workspaceFolder: string,
    extensionPath: string,
    listArg: string
): string[] {
    const ctx = buildFormatVarContext(sourceFile, workspaceFolder, extensionPath, {});
    const args = handler.args
        .filter(a => !a.includes('${output}'))
        .map(a => substituteFormatVariables(a, ctx));
    args.push(listArg);
    return args;
}

export type SidecarStore = {
    get(outputPath: string): ConversionSidecarRecord | undefined;
    set(outputPath: string, record: ConversionSidecarRecord): void;
    delete(outputPath: string): void;
    entries(): Array<[string, ConversionSidecarRecord]>;
    clear(): void;
};

export function isOutputFresh(
    sourceFile: string,
    outputPath: string,
    commandLine: string,
    params: Record<string, string>,
    record: ConversionSidecarRecord | undefined
): boolean {
    try {
        if (!fs.existsSync(outputPath)) {
            return false;
        }
        const sourceStat = fs.statSync(sourceFile);
        const outputStat = fs.statSync(outputPath);
        if (outputStat.mtimeMs < sourceStat.mtimeMs) {
            return false;
        }
        if (!record) {
            return false;
        }
        if (record.sourcePath !== path.resolve(sourceFile)) {
            return false;
        }
        if (record.sourceMtimeMs !== sourceStat.mtimeMs || record.sourceSize !== sourceStat.size) {
            return false;
        }
        if (record.commandLine !== commandLine) {
            return false;
        }
        const a = record.params || {};
        const b = params || {};
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        for (const k of keys) {
            if (a[k] !== b[k]) {
                return false;
            }
        }
        return true;
    } catch {
        return false;
    }
}

export type FormatLog = (message: string) => void;

function stderrTail(buf: string, maxLines: number = 50): string {
    const lines = buf.split(/\r?\n/).filter(l => l.length > 0);
    return lines.slice(-maxLines).join('\n');
}

/**
 * Resolve the executable for `command`. Bare `python` tries `python3` then `python`.
 */
export function resolveConverterCommand(command: string): string[] {
    if (command === 'python') {
        return ['python3', 'python'];
    }
    return [command];
}

/**
 * Spawn a converter (no shell). Verifies output exists and is non-empty on exit 0.
 */
export function runConverter(
    command: string,
    args: string[],
    outputPath: string,
    timeoutMs: number,
    log: FormatLog = () => {}
): Promise<void> {
    return new Promise((resolve, reject) => {
        const candidates = resolveConverterCommand(command);
        let attempt = 0;

        const trySpawn = (cmd: string) => {
            log(`Running: ${buildCommandLine(cmd, args)}`);
            const started = Date.now();
            let stderr = '';
            let settled = false;
            let child: ChildProcessWithoutNullStreams;
            try {
                child = spawn(cmd, args, {
                    shell: false,
                    windowsHide: true
                });
            } catch (err: any) {
                if (err?.code === 'ENOENT' && attempt + 1 < candidates.length) {
                    attempt++;
                    trySpawn(candidates[attempt]);
                    return;
                }
                reject(new Error(
                    err?.code === 'ENOENT'
                        ? `\`${command}\` not found — check the \`command\` in your format handler`
                        : (err?.message || String(err))
                ));
                return;
            }

            const timer = setTimeout(() => {
                if (settled) {
                    return;
                }
                settled = true;
                try {
                    child.kill('SIGKILL');
                } catch {
                    /* ignore */
                }
                reject(new Error(`Converter timed out after ${timeoutMs}ms`));
            }, timeoutMs);

            child.stderr.on('data', (chunk: Buffer) => {
                stderr += chunk.toString('utf8');
                if (stderr.length > 64 * 1024) {
                    stderr = stderr.slice(-64 * 1024);
                }
            });
            child.stdout.on('data', () => {
                /* converters write to ${output}; ignore stdout */
            });

            child.on('error', (err: NodeJS.ErrnoException) => {
                if (settled) {
                    return;
                }
                if (err.code === 'ENOENT' && attempt + 1 < candidates.length) {
                    clearTimeout(timer);
                    attempt++;
                    trySpawn(candidates[attempt]);
                    return;
                }
                settled = true;
                clearTimeout(timer);
                reject(new Error(
                    err.code === 'ENOENT'
                        ? `\`${command}\` not found — check the \`command\` in your format handler`
                        : (err.message || String(err))
                ));
            });

            child.on('close', (code) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                const elapsed = Date.now() - started;
                const tail = stderrTail(stderr);
                if (tail) {
                    log(tail);
                }
                if (code !== 0) {
                    const first = tail.split('\n').find(l => l.trim().length > 0) || `exit code ${code}`;
                    reject(new Error(`Converter failed (${elapsed}ms): ${first}`));
                    return;
                }
                try {
                    const st = fs.statSync(outputPath);
                    if (!st.isFile() || st.size <= 0) {
                        reject(new Error(`Converter exited 0 but output is missing or empty: ${outputPath}`));
                        return;
                    }
                } catch {
                    reject(new Error(`Converter exited 0 but output was not created: ${outputPath}`));
                    return;
                }
                log(`Converted OK in ${elapsed}ms → ${outputPath}`);
                resolve();
            });
        };

        trySpawn(candidates[0]);
    });
}

/**
 * Run a listArg invocation and return non-empty stdout lines.
 */
export function listParamOptions(
    command: string,
    args: string[],
    timeoutMs: number,
    log: FormatLog = () => {}
): Promise<string[]> {
    return new Promise((resolve, reject) => {
        const candidates = resolveConverterCommand(command);
        let attempt = 0;

        const trySpawn = (cmd: string) => {
            log(`Listing: ${buildCommandLine(cmd, args)}`);
            let stdout = '';
            let stderr = '';
            let settled = false;
            let child: ChildProcessWithoutNullStreams;
            try {
                child = spawn(cmd, args, { shell: false, windowsHide: true });
            } catch (err: any) {
                if (err?.code === 'ENOENT' && attempt + 1 < candidates.length) {
                    attempt++;
                    trySpawn(candidates[attempt]);
                    return;
                }
                reject(new Error(
                    err?.code === 'ENOENT'
                        ? `\`${command}\` not found — check the \`command\` in your format handler`
                        : (err?.message || String(err))
                ));
                return;
            }

            const timer = setTimeout(() => {
                if (settled) {
                    return;
                }
                settled = true;
                try { child.kill('SIGKILL'); } catch { /* ignore */ }
                reject(new Error(`List command timed out after ${timeoutMs}ms`));
            }, timeoutMs);

            child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
            child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });

            child.on('error', (err: NodeJS.ErrnoException) => {
                if (settled) {
                    return;
                }
                if (err.code === 'ENOENT' && attempt + 1 < candidates.length) {
                    clearTimeout(timer);
                    attempt++;
                    trySpawn(candidates[attempt]);
                    return;
                }
                settled = true;
                clearTimeout(timer);
                reject(new Error(
                    err.code === 'ENOENT'
                        ? `\`${command}\` not found — check the \`command\` in your format handler`
                        : (err.message || String(err))
                ));
            });

            child.on('close', (code) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                if (code !== 0) {
                    const first = stderrTail(stderr).split('\n').find(l => l.trim()) || `exit code ${code}`;
                    reject(new Error(`List command failed: ${first}`));
                    return;
                }
                const lines = stdout.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);
                resolve(lines);
            });
        };

        trySpawn(candidates[0]);
    });
}

type ChangeListener = () => void;

/**
 * Merged format-handler registry (workspace config wins over settings).
 */
export class FormatRegistry {
    private _byExt = new Map<string, FormatHandler>();
    private _handlers: FormatHandler[] = [];
    private _listeners = new Set<ChangeListener>();
    private _recordedOutputs = new Set<string>();

    onDidChange(listener: ChangeListener): { dispose: () => void } {
        this._listeners.add(listener);
        return {
            dispose: () => { this._listeners.delete(listener); }
        };
    }

    private fire(): void {
        for (const l of this._listeners) {
            try { l(); } catch { /* ignore */ }
        }
    }

    /**
     * Replace contents. `workspaceHandlers` win over `settingsHandlers` on extension conflicts.
     */
    replace(workspaceHandlers: FormatHandler[], settingsHandlers: FormatHandler[]): string[] {
        const warnings: string[] = [];
        const byExt = new Map<string, FormatHandler>();

        const add = (h: FormatHandler, priority: 'workspace' | 'settings') => {
            for (const ext of h.extensions) {
                const key = ext.toLowerCase();
                const existing = byExt.get(key);
                if (existing) {
                    if (priority === 'settings') {
                        warnings.push(
                            `Format extension ${key}: ignoring settings handler "${h.name}" (already claimed by "${existing.name}")`
                        );
                        continue;
                    }
                    // workspace overwriting settings (or earlier workspace)
                    if (existing.fromWorkspace) {
                        warnings.push(
                            `Format extension ${key}: "${h.name}" overrides earlier workspace handler "${existing.name}"`
                        );
                    }
                }
                byExt.set(key, h);
            }
        };

        for (const h of settingsHandlers) {
            add(h, 'settings');
        }
        for (const h of workspaceHandlers) {
            add(h, 'workspace');
        }

        this._byExt = byExt;
        // Unique handlers by name+extensions identity
        const seen = new Set<FormatHandler>();
        this._handlers = [];
        for (const h of byExt.values()) {
            if (!seen.has(h)) {
                seen.add(h);
                this._handlers.push(h);
            }
        }
        this.fire();
        return warnings;
    }

    resolveHandler(filename: string): FormatHandler | undefined {
        const ext = path.extname(filename).toLowerCase();
        if (!ext) {
            return undefined;
        }
        return this._byExt.get(ext);
    }

    allHandledExtensions(): string[] {
        return [...this._byExt.keys()].sort();
    }

    getHandlers(): FormatHandler[] {
        return [...this._handlers];
    }

    /** Track converted output paths so discovery can exclude them. */
    recordOutputPath(outputPath: string): void {
        this._recordedOutputs.add(path.normalize(path.resolve(outputPath)));
    }

    unrecordOutputPath(outputPath: string): void {
        this._recordedOutputs.delete(path.normalize(path.resolve(outputPath)));
    }

    clearRecordedOutputs(): void {
        this._recordedOutputs.clear();
    }

    isRecordedOutput(filePath: string): boolean {
        return this._recordedOutputs.has(path.normalize(path.resolve(filePath)));
    }

    getRecordedOutputs(): string[] {
        return [...this._recordedOutputs];
    }

    /** Seed recorded outputs from sidecar store (e.g. on activate). */
    seedRecordedOutputs(paths: string[]): void {
        for (const p of paths) {
            this.recordOutputPath(p);
        }
    }
}

/** Host-injected UI / state for conversion (vscode-backed in extension.ts). */
export interface FormatConversionHost {
    isTrusted(): boolean;
    getExtensionPath(): string;
    getWorkspaceFolders(): string[];
    /** Optional extension globalStorage path (allowed as output root). */
    getExtensionStoragePath?(): string | undefined;
    /** Resolve params for a handler; may prompt when allowPrompt is true. */
    resolveParams(
        handler: FormatHandler,
        sourceFile: string,
        allowPrompt: boolean
    ): Promise<Record<string, string>>;
    /** Consent for workspace-declared converters. Return false to abort. */
    ensureConsent(handler: FormatHandler, commandLine: string): Promise<boolean>;
    getSidecar(outputPath: string): ConversionSidecarRecord | undefined;
    setSidecar(outputPath: string, record: ConversionSidecarRecord): void;
    deleteSidecar(outputPath: string): void;
    getAllSidecars(): Array<[string, ConversionSidecarRecord]>;
    clearAllSidecars(): void;
    log(message: string): void;
    deleteOutputAfterLoadDefault(): boolean;
    /** Notify user of conversion failure (optional). */
    notifyError?(message: string): void;
}

let _formatRegistry: FormatRegistry | undefined;
let _formatHost: FormatConversionHost | undefined;

export function setFormatRegistry(registry: FormatRegistry | undefined): void {
    _formatRegistry = registry;
}

export function getFormatRegistry(): FormatRegistry | undefined {
    return _formatRegistry;
}

export function setFormatConversionHost(host: FormatConversionHost | undefined): void {
    _formatHost = host;
}

export function getFormatConversionHost(): FormatConversionHost | undefined {
    return _formatHost;
}

export type EnsureConvertedResult = {
    outputPath: string;
    outputFormat: FormatOutputFormat;
    deleteAfterLoad: boolean;
};

/**
 * Ensure a registered format's output file is fresh, converting if needed.
 * Throws on failure (caller must not fall through to parsing the source).
 */
export async function ensureConvertedFile(
    sourceFile: string,
    parseCtx: FormatParseContext = {},
    registry: FormatRegistry | undefined = _formatRegistry,
    host: FormatConversionHost | undefined = _formatHost
): Promise<EnsureConvertedResult | undefined> {
    if (!registry) {
        return undefined;
    }
    const handler = registry.resolveHandler(sourceFile);
    if (!handler) {
        return undefined;
    }
    if (!host) {
        throw new Error(
            `Format handler "${handler.name}" is registered for ${path.extname(sourceFile)} ` +
            'but the conversion host is not initialized'
        );
    }
    if (!host.isTrusted()) {
        throw new Error(
            `Cannot convert ${path.basename(sourceFile)}: workspace is untrusted. ` +
            'Trust the workspace to run format converters.'
        );
    }

    const allowPrompt = parseCtx.allowPrompt !== false;
    const params = await host.resolveParams(handler, sourceFile, allowPrompt);
    const workspaceFolders = host.getWorkspaceFolders();
    const workspaceFolder = (() => {
        const resolved = path.resolve(sourceFile);
        for (const folder of workspaceFolders) {
            const root = path.resolve(folder);
            if (resolved === root || resolved.startsWith(root + path.sep)) {
                return root;
            }
        }
        return workspaceFolders[0] || path.dirname(resolved);
    })();
    const extensionPath = host.getExtensionPath();
    const outputPath = resolveOutputPath(handler, sourceFile, workspaceFolder, extensionPath, params);

    const allowedRoots = [...workspaceFolders];
    const storage = host.getExtensionStoragePath?.();
    if (storage) {
        allowedRoots.push(storage);
    }
    if (!isOutputPathAllowed(outputPath, allowedRoots)) {
        throw new Error(
            `Format handler "${handler.name}" resolved output outside the workspace: ${outputPath}`
        );
    }

    const args = buildConverterArgs(handler, sourceFile, outputPath, workspaceFolder, extensionPath, params);
    const commandLine = buildCommandLine(handler.command, args);
    const record = host.getSidecar(outputPath);

    if (!isOutputFresh(sourceFile, outputPath, commandLine, params, record)) {
        if (!(await host.ensureConsent(handler, commandLine))) {
            throw new Error(`Converter for ${path.basename(sourceFile)} was denied`);
        }
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        try {
            // Write via temp + rename helper is the converter's job; host just awaits exit.
            await runConverter(handler.command, args, outputPath, handler.timeoutMs, host.log);
        } catch (err: any) {
            const msg = err?.message || String(err);
            host.notifyError?.(msg);
            throw err;
        }
        const sourceStat = fs.statSync(sourceFile);
        host.setSidecar(outputPath, {
            sourcePath: path.resolve(sourceFile),
            sourceMtimeMs: sourceStat.mtimeMs,
            sourceSize: sourceStat.size,
            commandLine,
            params: { ...params }
        });
        registry.recordOutputPath(outputPath);
    } else {
        registry.recordOutputPath(outputPath);
        host.log(`Using fresh converted output: ${outputPath}`);
    }

    const deleteAfterLoad = handler.deleteOutputAfterLoad ?? host.deleteOutputAfterLoadDefault();
    return {
        outputPath,
        outputFormat: handler.outputFormat,
        deleteAfterLoad
    };
}

/** Delete recorded conversion outputs and clear sidecars. Returns number deleted. */
export function cleanConvertedOutputs(
    registry: FormatRegistry | undefined = _formatRegistry,
    host: FormatConversionHost | undefined = _formatHost
): number {
    if (!host) {
        return 0;
    }
    let deleted = 0;
    for (const [outputPath] of host.getAllSidecars()) {
        try {
            if (fs.existsSync(outputPath)) {
                fs.unlinkSync(outputPath);
                deleted++;
            }
        } catch (err) {
            host.log(`Failed to delete ${outputPath}: ${err}`);
        }
        host.deleteSidecar(outputPath);
        registry?.unrecordOutputPath(outputPath);
    }
    host.clearAllSidecars();
    registry?.clearRecordedOutputs();
    return deleted;
}

/**
 * In-memory sidecar store for tests.
 */
export class MemorySidecarStore implements SidecarStore {
    private map = new Map<string, ConversionSidecarRecord>();

    get(outputPath: string): ConversionSidecarRecord | undefined {
        return this.map.get(path.normalize(path.resolve(outputPath)));
    }
    set(outputPath: string, record: ConversionSidecarRecord): void {
        this.map.set(path.normalize(path.resolve(outputPath)), record);
    }
    delete(outputPath: string): void {
        this.map.delete(path.normalize(path.resolve(outputPath)));
    }
    entries(): Array<[string, ConversionSidecarRecord]> {
        return [...this.map.entries()];
    }
    clear(): void {
        this.map.clear();
    }
}
