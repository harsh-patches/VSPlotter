/**
 * Surgical `.vscode/vsplotter.json` upserts for one plot/grid, and Open Saved Plot picks.
 * Keeps reserved sections (__dashboards__, …) intact — unlike assembleMergedAutoPlotConfig.
 */
import * as path from 'path';
import { basenameAnchoredMatch } from './dashboardEditor';
import { GridSettings, type GridOptions, type GridUserOptions } from './vsplotter';

export { basenameAnchoredMatch };

/** Top-level keys that are not file-pattern plot/grid buckets. */
export const AUTO_PLOT_RESERVED_KEYS = new Set([
    '__overlays__',
    '__dashboards__',
    '__templates__',
    '__formats__'
]);

export type AutoPlotEntryKind = 'plot' | 'grid';

export type OpenSavedPlotPick =
    | { kind: 'separator'; label: string }
    | {
          kind: 'plot' | 'grid' | 'createPlot' | 'createGrid';
          label: string;
          description?: string;
          detail?: string;
          source: 'tree' | 'config' | 'global' | 'action';
          settings?: Record<string, unknown>;
          jsonKey?: string;
      };

export type TreeSavedEntry = {
    kind: 'plot' | 'grid';
    title: string;
    settings: Record<string, unknown>;
    /** Absolute path of the tree file this entry was nested under. */
    filePath?: string;
};

/** Build a {@link GridSettings} from a plain auto-plot JSON object. */
export function gridSettingsFromPlain(plain: Record<string, unknown>): GridSettings {
    return new GridSettings(
        plain.gridOptions as GridOptions | undefined,
        plain.userOptions as GridUserOptions | undefined,
        typeof plain.title === 'string' ? plain.title : undefined
    );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function cloneJson<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T;
}

function isReservedAutoPlotKey(key: string): boolean {
    return key === '' || AUTO_PLOT_RESERVED_KEYS.has(key);
}

/** Same loose `.*basename.*ext$` key historically used by `generateFilePattern`. */
export function looseBasenameFilePattern(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    const basename = path.basename(filePath, ext);
    const escapedBasename = basename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return `.*${escapedBasename}.*\\${ext}$`;
}

export function toPlainSettings(value: unknown): Record<string, unknown> | undefined {
    if (!isPlainObject(value)) {
        return undefined;
    }
    const withToJson = value as { toJSON?: () => unknown };
    if (typeof withToJson.toJSON === 'function') {
        const j = withToJson.toJSON();
        return isPlainObject(j) ? j : undefined;
    }
    return value;
}

export function plainSettingsKey(value: unknown): string {
    const plain = toPlainSettings(value);
    return JSON.stringify(plain ?? value ?? null);
}

export function isGridPlain(value: unknown): boolean {
    const plain = toPlainSettings(value);
    if (!plain) {
        return false;
    }
    return Boolean(plain.gridOptions || plain.userOptions);
}

export function isPlotPlain(value: unknown): boolean {
    const plain = toPlainSettings(value);
    if (!plain) {
        return false;
    }
    return typeof plain.x === 'string' && Array.isArray(plain.y);
}

export function isOverlayPlain(value: unknown): boolean {
    const plain = toPlainSettings(value);
    return Array.isArray(plain?.overlayFiles) && (plain!.overlayFiles as unknown[]).length >= 2;
}

function sameKind(value: unknown, kind: AutoPlotEntryKind): boolean {
    if (kind === 'grid') {
        return isGridPlain(value);
    }
    return isPlotPlain(value) && !isGridPlain(value);
}

export function plotSettingsWithTitle(
    plain: Record<string, unknown>,
    title: string
): Record<string, unknown> {
    const optsRaw = plain.opts;
    const opts =
        optsRaw && typeof optsRaw === 'object' && !Array.isArray(optsRaw)
            ? { ...(optsRaw as Record<string, unknown>) }
            : {};
    const trimmed = title.trim();
    if (trimmed) {
        opts.title = trimmed;
    } else {
        delete opts.title;
    }
    const next = { ...plain };
    if (Object.keys(opts).length > 0) {
        next.opts = opts;
    } else {
        delete next.opts;
    }
    return next;
}

function bucketOf(config: Record<string, unknown>, pattern: string): unknown[] {
    const raw = config[pattern];
    return Array.isArray(raw) ? raw.slice() : [];
}

/** Drop entries whose plain JSON matches `plain` under each pattern; delete empty buckets. */
export function removePlainFromPatterns(
    config: Record<string, unknown>,
    patterns: string[],
    plain: unknown
): Record<string, unknown> {
    const next = { ...config };
    const target = plainSettingsKey(plain);
    for (const pattern of patterns) {
        if (isReservedAutoPlotKey(pattern) || !Array.isArray(next[pattern])) {
            continue;
        }
        const filtered = (next[pattern] as unknown[]).filter(s => plainSettingsKey(s) !== target);
        if (filtered.length === 0) {
            delete next[pattern];
        } else {
            next[pattern] = filtered;
        }
    }
    return next;
}

/** Append `next` under `pattern`, dropping a same-kind entry with the same JSON. */
export function upsertPlainIntoPattern(
    config: Record<string, unknown>,
    pattern: string,
    next: unknown,
    kind: AutoPlotEntryKind
): Record<string, unknown> {
    if (isReservedAutoPlotKey(pattern)) {
        return config;
    }
    const out = { ...config };
    const nextKey = plainSettingsKey(next);
    const filtered = bucketOf(out, pattern).filter(s => {
        if (!sameKind(s, kind)) {
            return true;
        }
        return plainSettingsKey(s) !== nextKey;
    });
    filtered.push(cloneJson(toPlainSettings(next) ?? next));
    out[pattern] = filtered;
    return out;
}

function matchingAutoPlotPatterns(config: Record<string, unknown>, filePath: string): string[] {
    const keys: string[] = [];
    for (const key of Object.keys(config)) {
        if (patternMatchesFile(key, filePath)) {
            keys.push(key);
        }
    }
    return keys;
}

/**
 * Write one plot/grid under a basename-anchored key (`(?:^|[\\/])run_001\\.csv$`).
 * Removes the previous and next JSON from every non-reserved pattern that matches
 * the file (including the historical loose `.*basename.*ext$` key) so reload does not duplicate.
 */
export function upsertWorkspaceAutoPlotEntry(
    config: Record<string, unknown>,
    filePath: string,
    next: Record<string, unknown>,
    options: { previous?: Record<string, unknown>; kind: AutoPlotEntryKind }
): Record<string, unknown> {
    const anchored = basenameAnchoredMatch(filePath);
    const loose = looseBasenameFilePattern(filePath);
    const patterns = Array.from(new Set([
        anchored,
        loose,
        ...matchingAutoPlotPatterns(config, filePath)
    ]));
    let out: Record<string, unknown> = { ...config };
    const drop = [options.previous, next].filter(
        (v): v is Record<string, unknown> => v !== undefined
    );
    const seen = new Set<string>();
    for (const p of drop) {
        const k = plainSettingsKey(p);
        if (seen.has(k)) {
            continue;
        }
        seen.add(k);
        out = removePlainFromPatterns(out, patterns, p);
    }
    return upsertPlainIntoPattern(out, anchored, next, options.kind);
}

function patternMatchesFile(pattern: string, filePath: string): boolean {
    if (isReservedAutoPlotKey(pattern)) {
        return false;
    }
    try {
        return new RegExp(pattern).test(filePath);
    } catch {
        return false;
    }
}

function plotPickMeta(plain: Record<string, unknown>): { label: string; description: string } {
    const y = Array.isArray(plain.y) ? (plain.y as unknown[]).map(v => String(v)) : [];
    const opts = isPlainObject(plain.opts) ? plain.opts : undefined;
    const title =
        (typeof opts?.title === 'string' && opts.title.trim()) ||
        (y.length ? y.join(', ') : 'Plot');
    const x = typeof plain.x === 'string' ? plain.x : '';
    return {
        label: title,
        description: x ? `X: ${x}, Y: ${y.join(', ')}` : `Y: ${y.join(', ')}`
    };
}

function gridPickMeta(plain: Record<string, unknown>): { label: string; description: string } {
    const title = typeof plain.title === 'string' && plain.title.trim() ? plain.title.trim() : 'Grid';
    const user = isPlainObject(plain.userOptions) ? plain.userOptions : undefined;
    const visible = Array.isArray(user?.visibleColumns)
        ? (user!.visibleColumns as unknown[]).map(v => String(v))
        : [];
    return {
        label: title,
        description: visible.length ? `Columns: ${visible.join(', ')}` : 'Grid view'
    };
}

function sourceDetail(
    source: 'tree' | 'config' | 'global',
    itemPath: string | undefined,
    openedPath: string
): string {
    if (source === 'global') {
        return 'Saved Plot Settings';
    }
    if (source === 'config') {
        return 'Workspace config';
    }
    if (itemPath && path.resolve(itemPath) !== path.resolve(openedPath)) {
        return `Same name · ${path.dirname(itemPath)}`;
    }
    return 'This file';
}

/**
 * Quick-pick rows for Open Saved Plot: tree (basename), matching file-pattern entries,
 * global `""` recipes that apply to `headers`, then Create Plot / Create Grid.
 */
export function collectOpenSavedPlotPicks(input: {
    filePath: string;
    headers: string[];
    treeItems: TreeSavedEntry[];
    config: Record<string, unknown>;
    /** Global `""` recipes only. Per-file and tree plots stay listed when this returns false. */
    plotAppliesTo?: (settings: Record<string, unknown>, headers: string[]) => boolean;
    /**
     * Dedupe key. Callers should pass `PlotSettings.fromJSON(x).json` / `GridSettings.json`
     * so a hand-written config entry and its tree node collapse to one row.
     */
    canonicalKey?: (settings: Record<string, unknown>, kind: 'plot' | 'grid') => string;
}): OpenSavedPlotPick[] {
    const seen = new Set<string>();
    const plots: OpenSavedPlotPick[] = [];
    const grids: OpenSavedPlotPick[] = [];
    const applies = input.plotAppliesTo;

    const pushEntry = (
        kind: 'plot' | 'grid',
        plain: Record<string, unknown>,
        source: 'tree' | 'config' | 'global',
        titleHint?: string,
        itemPath?: string
    ): void => {
        if (kind === 'plot' && isOverlayPlain(plain)) {
            return;
        }
        // Column filtering applies to global recipes only, and only when headers were read.
        if (
            kind === 'plot' &&
            source === 'global' &&
            input.headers.length > 0 &&
            applies &&
            !applies(plain, input.headers)
        ) {
            return;
        }
        let jsonKey = plainSettingsKey(plain);
        if (input.canonicalKey) {
            try {
                jsonKey = input.canonicalKey(plain, kind);
            } catch {
                // Keep the plain JSON key when settings cannot be reconstructed.
            }
        }
        if (seen.has(jsonKey)) {
            return;
        }
        seen.add(jsonKey);
        if (kind === 'plot') {
            const meta = plotPickMeta(plain);
            plots.push({
                kind: 'plot',
                label: titleHint || meta.label,
                description: meta.description,
                detail: sourceDetail(source, itemPath, input.filePath),
                source,
                settings: cloneJson(plain),
                jsonKey
            });
        } else {
            const meta = gridPickMeta(plain);
            grids.push({
                kind: 'grid',
                label: titleHint || meta.label,
                description: meta.description,
                detail: sourceDetail(source, itemPath, input.filePath),
                source,
                settings: cloneJson(plain),
                jsonKey
            });
        }
    };

    for (const item of input.treeItems) {
        const plain = toPlainSettings(item.settings);
        if (!plain) {
            continue;
        }
        pushEntry(item.kind, plain, 'tree', item.title, item.filePath);
    }

    for (const [pattern, value] of Object.entries(input.config)) {
        if (!Array.isArray(value)) {
            continue;
        }
        const global = pattern === '';
        if (!global && !patternMatchesFile(pattern, input.filePath)) {
            continue;
        }
        const source: 'config' | 'global' = global ? 'global' : 'config';
        for (const entry of value) {
            const plain = toPlainSettings(entry);
            if (!plain) {
                continue;
            }
            if (isGridPlain(plain)) {
                pushEntry('grid', plain, source);
            } else if (isPlotPlain(plain)) {
                pushEntry('plot', plain, source);
            }
        }
    }

    const out: OpenSavedPlotPick[] = [];
    if (plots.length) {
        out.push({ kind: 'separator', label: 'Saved plots' });
        out.push(...plots);
    }
    if (grids.length) {
        out.push({ kind: 'separator', label: 'Saved grids' });
        out.push(...grids);
    }
    out.push({ kind: 'separator', label: 'New' });
    out.push({
        kind: 'createPlot',
        label: 'Create Plot',
        description: 'Choose columns for this file',
        source: 'action'
    });
    out.push({
        kind: 'createGrid',
        label: 'Create Grid',
        description: 'Open a table for this file',
        source: 'action'
    });
    return out;
}
