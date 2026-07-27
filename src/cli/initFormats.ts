/**
 * Bootstrap format converters for the CLI: conversion host + registry sync.
 * Without this, parseFile never runs ensureConvertedFile (no host / empty registry).
 */
import * as fs from 'fs';
import * as path from 'path';
import {
    VS_FORMATS_CONFIG_KEY,
    setFormatConversionHost,
    type ConversionSidecarRecord,
    type FormatConversionHost,
    type FormatHandler
} from '../formats';
import { syncFormatRegistry, UserSettings } from '../vsplotter';

export type InitCliFormatsOptions = {
    extensionRoot: string;
    /** Workspace root for ${workspaceFolder} and converted outputs. Default: cwd. */
    workspaceRoot?: string;
    /** Explicit `--formats` JSON path(s) containing `__formats__` or a bare handler map. */
    formatsFiles?: string[];
    /** `--settings` / catalog JSON — harvest `__formats__` when present. */
    settingsPath?: string;
    /** Extra `--format-param key=value` pairs for handlers that require params. */
    formatParams?: Record<string, string>;
    /** Skip registry + host entirely. */
    disabled?: boolean;
    /** Persist conversion sidecars under workspace `.vsplotter/`. Default true. */
    persistSidecars?: boolean;
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Cyan progress/info on stdout — never stderr (terminals paint stderr red). */
function formatsInfoLog(msg: string): void {
    const line = `[formats] ${msg}`;
    if (process.env.NO_COLOR || !process.stdout.isTTY) {
        console.log(line);
        return;
    }
    console.log(`\x1b[36m${line}\x1b[0m`);
}

/** Candidate workspace config files that may declare `__formats__`. */
export function defaultFormatConfigPaths(cwd: string = process.cwd()): string[] {
    return [
        path.join(cwd, '.vscode', 'vsplotter.json'),
        path.join(cwd, 'vsplotter.json')
    ];
}

/**
 * Load a JSON file as a workspace-config-shaped object with `__formats__`.
 * Accepts `{ "__formats__": {…} }` or a bare handler map (wrapped automatically).
 */
export function loadFormatsConfigFile(jsonPath: string): Record<string, unknown> {
    const abs = path.resolve(jsonPath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new Error(`Formats config not found: ${abs}`);
    }
    let raw: unknown;
    try {
        raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch (err) {
        throw new Error(
            `Invalid JSON in ${abs}: ${err instanceof Error ? err.message : String(err)}`
        );
    }
    if (!isPlainObject(raw)) {
        throw new Error(`Formats config must be a JSON object: ${abs}`);
    }
    if (isPlainObject(raw[VS_FORMATS_CONFIG_KEY])) {
        return raw;
    }
    // Bare map of handler name → def (same shape as __formats__ values).
    if (Object.keys(raw).length > 0 && looksLikeFormatsMap(raw)) {
        return { [VS_FORMATS_CONFIG_KEY]: raw };
    }
    throw new Error(
        `No __formats__ section in ${abs}. Expected { "__formats__": { "name": {…} } } ` +
            `or a bare handler map.`
    );
}

function looksLikeFormatsMap(raw: Record<string, unknown>): boolean {
    for (const v of Object.values(raw)) {
        if (!isPlainObject(v)) {
            return false;
        }
        if (!Array.isArray(v.extensions) && typeof v.module !== 'string' && typeof v.command !== 'string') {
            return false;
        }
    }
    return true;
}

function parseFormatParamFlags(pairs: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const p of pairs) {
        const eq = p.indexOf('=');
        if (eq <= 0) {
            throw new Error(
                `Invalid --format-param "${p}" (expected key=value)`
            );
        }
        const key = p.slice(0, eq).trim();
        const val = p.slice(eq + 1);
        if (!key) {
            throw new Error(`Invalid --format-param "${p}" (empty key)`);
        }
        out[key] = val;
    }
    return out;
}

export function parseCliFormatParams(flags: string[]): Record<string, string> {
    return parseFormatParamFlags(flags);
}

type SidecarFileStore = {
    get: (outputPath: string) => ConversionSidecarRecord | undefined;
    set: (outputPath: string, record: ConversionSidecarRecord) => void;
    delete: (outputPath: string) => void;
    getAll: () => Array<[string, ConversionSidecarRecord]>;
    clear: () => void;
};

function createSidecarStore(filePath: string | undefined): SidecarFileStore {
    const map = new Map<string, ConversionSidecarRecord>();
    if (filePath && fs.existsSync(filePath)) {
        try {
            const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
            if (isPlainObject(raw)) {
                for (const [k, v] of Object.entries(raw)) {
                    if (isPlainObject(v)) {
                        map.set(path.resolve(k), v as unknown as ConversionSidecarRecord);
                    }
                }
            }
        } catch {
            // ignore corrupt sidecar file
        }
    }
    const persist = () => {
        if (!filePath) {
            return;
        }
        try {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            const obj: Record<string, ConversionSidecarRecord> = {};
            for (const [k, v] of map) {
                obj[k] = v;
            }
            fs.writeFileSync(filePath, JSON.stringify(obj, null, 2), 'utf8');
        } catch (err) {
            console.warn(
                '[formats] failed to persist sidecars:',
                err instanceof Error ? err.message : String(err)
            );
        }
    };
    return {
        get: outputPath => map.get(path.resolve(outputPath)),
        set: (outputPath, record) => {
            map.set(path.resolve(outputPath), record);
            persist();
        },
        delete: outputPath => {
            map.delete(path.resolve(outputPath));
            persist();
        },
        getAll: () => [...map.entries()],
        clear: () => {
            map.clear();
            persist();
        }
    };
}

/**
 * Install a non-interactive FormatConversionHost and sync the format registry.
 * Call once after the vscode stub is installed and before plot/grid/dash work.
 */
export function initCliFormats(opts: InitCliFormatsOptions): {
    workspaceRoot: string;
    handlers: ReturnType<typeof syncFormatRegistry>;
} {
    if (opts.disabled) {
        setFormatConversionHost(undefined);
        syncFormatRegistry([], {}, {
            extensionPath: opts.extensionRoot,
            builtinParquetEnabled: false
        });
        return { workspaceRoot: opts.workspaceRoot || process.cwd(), handlers: [] };
    }

    const workspaceRoot = path.resolve(opts.workspaceRoot || process.cwd());
    const formatParams = opts.formatParams || {};
    const sidecarPath =
        opts.persistSidecars === false
            ? undefined
            : path.join(workspaceRoot, '.vsplotter', 'cli-sidecars.json');
    const sidecars = createSidecarStore(sidecarPath);

    const host: FormatConversionHost = {
        isTrusted: () => true,
        getExtensionPath: () => opts.extensionRoot,
        getWorkspaceFolders: () => [workspaceRoot],
        getExtensionStoragePath: () => path.join(workspaceRoot, '.vsplotter'),
        resolveParams: async (handler: FormatHandler, sourceFile: string, _allowPrompt: boolean) => {
            if (!handler.params || Object.keys(handler.params).length === 0) {
                return { ...formatParams };
            }
            const result: Record<string, string> = { ...formatParams };
            const missing: string[] = [];
            for (const name of Object.keys(handler.params)) {
                if (!result[name]) {
                    missing.push(name);
                }
            }
            if (missing.length) {
                throw new Error(
                    `Format handler "${handler.name}" requires parameter(s) ${missing
                        .map(m => `"${m}"`)
                        .join(', ')} for ${path.basename(sourceFile)}. ` +
                        `Pass --format-param ${missing[0]}=<value>` +
                        (missing.length > 1 ? ' (and similarly for the rest)' : '') +
                        '.'
                );
            }
            return result;
        },
        // CLI auto-allows workspace converters (no modal). Documented in docs/cli.md.
        ensureConsent: async () => true,
        getSidecar: p => sidecars.get(p),
        setSidecar: (p, r) => sidecars.set(p, r),
        deleteSidecar: p => sidecars.delete(p),
        getAllSidecars: () => sidecars.getAll(),
        clearAllSidecars: () => sidecars.clear(),
        log: msg => {
            formatsInfoLog(msg);
        },
        deleteOutputAfterLoadDefault: () => new UserSettings().formatsDeleteOutputAfterLoad,
        notifyError: msg => {
            console.error(`[formats] ${msg}`);
        }
    };
    setFormatConversionHost(host);

    // Optional: expose folders on the vscode stub for any code that reads them.
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const stub = require('./vscodeStub') as {
            workspace: { workspaceFolders?: Array<{ uri: { fsPath: string }; name: string; index: number }> };
            Uri: { file: (p: string) => { fsPath: string } };
        };
        stub.workspace.workspaceFolders = [
            { uri: stub.Uri.file(workspaceRoot), name: path.basename(workspaceRoot), index: 0 }
        ];
    } catch {
        // stub may not be loaded yet in unit tests that only call sync
    }

    const workspaceConfigs: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    const pushConfig = (cfgPath: string, required: boolean) => {
        const abs = path.resolve(cfgPath);
        if (seen.has(abs)) {
            return;
        }
        seen.add(abs);
        if (!fs.existsSync(abs)) {
            if (required) {
                throw new Error(`Formats config not found: ${abs}`);
            }
            return;
        }
        try {
            const cfg = loadFormatsConfigFile(abs);
            workspaceConfigs.push(cfg);
        } catch (err) {
            if (required) {
                throw err;
            }
            // Settings/catalog may be dashboards-only — ignore missing __formats__.
            const msg = err instanceof Error ? err.message : String(err);
            if (!/No __formats__ section/.test(msg)) {
                console.warn(`[formats] skip ${abs}: ${msg}`);
            }
        }
    };

    for (const p of opts.formatsFiles || []) {
        pushConfig(p, true);
    }
    if (opts.settingsPath) {
        pushConfig(opts.settingsPath, false);
    }
    for (const p of defaultFormatConfigPaths(workspaceRoot)) {
        pushConfig(p, false);
    }

    const settings = new UserSettings();
    const handlers = syncFormatRegistry(workspaceConfigs, settings.formatHandlers, {
        extensionPath: opts.extensionRoot,
        builtinParquetEnabled: settings.builtinFormatsParquet
    });

    return { workspaceRoot, handlers };
}
