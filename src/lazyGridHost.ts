/**
 * Host-side helpers for threshold-switched lazy (infinite) grids.
 * See docs/large-files.md Phase 2.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
    buildCsvRowIndex,
    buildRowPermutation,
    isCsvLikePath,
    readCsvRowBlock,
    readCsvRowsByPermutation,
    type CsvRowIndex
} from './csvRowIndex';
import { ensureConvertedFile } from './formats';
import type { LazyGridState } from './panelRegistry';
import {
    applyColumnTypesToPlotFileData,
    materializePlotFileRows,
    plotFileRowCount,
    ROW_NUM_NAME,
    truncatePlotFileToRows,
    type DashboardOversizeChoice,
    type DashboardOversizeOpen,
    type GridUserOptions,
    type PlotFileData,
    type RowItems,
    type UserSettings
} from './vsplotter';

export type { DashboardOversizeChoice, DashboardOversizeOpen };

/** globalState key for the last Preview / Load full dashboard size-gate choice. */
export const DASHBOARD_OVERSIZE_LAST_CHOICE_KEY = 'vsplotter.dashboardOversizeLastChoice';

export const DASHBOARD_OVERSIZE_ALWAYS_PREVIEW = 'Always preview';
export const DASHBOARD_OVERSIZE_ALWAYS_FULL = 'Always load full';
export const DASHBOARD_OVERSIZE_LOAD_FULL = 'Load full file';
export const DASHBOARD_OVERSIZE_CANCEL = 'Cancel';

export function parseDashboardOversizeChoice(raw: unknown): DashboardOversizeChoice | undefined {
    return raw === 'preview' || raw === 'full' ? raw : undefined;
}

export function previewFirstRowsLabel(previewRows: number): string {
    return `Preview first ${previewRows.toLocaleString()} rows`;
}

/**
 * Decide whether the IDE dashboard size gate should load, preview, or prompt.
 * `thresholdMb <= 0` disables the gate (full load). A remembered last choice
 * applies only when the setting is `last`.
 */
export function decideDashboardOversizeGate(opts: {
    thresholdMb: number;
    oversizedCount: number;
    oversizeOpen: DashboardOversizeOpen;
    lastChoice?: DashboardOversizeChoice;
}): 'full' | 'preview' | 'prompt' {
    if (!(opts.thresholdMb > 0) || opts.oversizedCount <= 0) {
        return 'full';
    }
    if (opts.oversizeOpen === 'preview') {
        return 'preview';
    }
    if (opts.oversizeOpen === 'full') {
        return 'full';
    }
    if (
        opts.oversizeOpen === 'last' &&
        (opts.lastChoice === 'preview' || opts.lastChoice === 'full')
    ) {
        return opts.lastChoice;
    }
    return 'prompt';
}

export function interpretDashboardOversizePick(
    pick: string | undefined
): { action: DashboardOversizeChoice; remember: 'choice' | 'always' } | { action: 'cancel' } {
    if (pick === DASHBOARD_OVERSIZE_ALWAYS_PREVIEW) {
        return { action: 'preview', remember: 'always' };
    }
    if (pick === DASHBOARD_OVERSIZE_ALWAYS_FULL) {
        return { action: 'full', remember: 'always' };
    }
    if (pick && pick.startsWith('Preview first')) {
        return { action: 'preview', remember: 'choice' };
    }
    if (pick === DASHBOARD_OVERSIZE_LOAD_FULL) {
        return { action: 'full', remember: 'choice' };
    }
    return { action: 'cancel' };
}

export interface DashboardOversizeMemory {
    lastChoice?: DashboardOversizeChoice;
    persistLastChoice?: (choice: DashboardOversizeChoice) => void | PromiseLike<void>;
    persistOversizeOpen?: (mode: DashboardOversizeOpen) => void | PromiseLike<void>;
    /** Test seam; defaults to a VS Code modal warning. */
    ask?: (message: string, buttons: string[]) => Promise<string | undefined>;
}

export type LazyGridDecision =
    | { mode: 'lazy'; indexedPath: string; deleteAfter?: string }
    | { mode: 'client' }
    | { mode: 'refuse'; rowEstimate?: number; reason: string };

/** Resolve the on-disk CSV to index (runs converters when needed). */
export async function resolveIndexableCsvPath(
    filePath: string,
    allowPrompt: boolean
): Promise<{ path: string; deleteAfter?: string; format: 'csv' | 'json' | 'other' } | undefined> {
    if (!filePath) {
        return undefined;
    }
    const converted = await ensureConvertedFile(filePath, { allowPrompt });
    const parsePath = converted?.outputPath || filePath;
    const fmt = converted?.outputFormat
        || (path.extname(parsePath).toLowerCase() === '.json' ? 'json' : undefined);
    if (fmt === 'json') {
        return {
            path: parsePath,
            deleteAfter: converted?.deleteAfterLoad ? converted.outputPath : undefined,
            format: 'json'
        };
    }
    if (isCsvLikePath(parsePath) || fmt === 'csv') {
        return {
            path: parsePath,
            deleteAfter: converted?.deleteAfterLoad ? converted.outputPath : undefined,
            format: 'csv'
        };
    }
    return {
        path: parsePath,
        deleteAfter: converted?.deleteAfterLoad ? converted.outputPath : undefined,
        format: 'other'
    };
}

export function fileSizeMb(filePath: string): number {
    try {
        return fs.statSync(filePath).size / (1024 * 1024);
    } catch {
        return 0;
    }
}

/**
 * Decide whether a grid open should use the offset-index infinite path,
 * the classic client-side path, or be refused.
 */
export function decideGridLoadMode(
    userSettings: UserSettings,
    opts: {
        sourcePath: string;
        indexedPath: string;
        format: 'csv' | 'json' | 'other';
        /** When known (e.g. after a full parse). */
        rowCount?: number;
    }
): LazyGridDecision {
    const threshold = userSettings.lazyGridThresholdMb;
    const sizeMb = fileSizeMb(opts.indexedPath);
    const csvLike = opts.format === 'csv' && isCsvLikePath(opts.indexedPath);

    if (csvLike && (threshold <= 0 || sizeMb >= threshold)) {
        return { mode: 'lazy', indexedPath: opts.indexedPath };
    }

    const maxRows = userSettings.maxClientSideRows;
    if (maxRows > 0 && opts.rowCount !== undefined && opts.rowCount > maxRows) {
        return {
            mode: 'refuse',
            rowEstimate: opts.rowCount,
            reason:
                `This file has ${opts.rowCount.toLocaleString()} rows, which exceeds ` +
                `vsplotter.largeFiles.maxClientSideRows (${maxRows.toLocaleString()}).`
        };
    }
    return { mode: 'client' };
}

export function openLazyIndex(
    indexedPath: string,
    userSettings: UserSettings,
    columnsToInclude?: string[],
    delimiter?: string
): LazyGridState {
    const delim =
        delimiter && delimiter !== 'auto'
            ? delimiter
            : userSettings.csvDelimiter && userSettings.csvDelimiter !== 'auto'
                ? userSettings.csvDelimiter
                : undefined;
    const index = buildCsvRowIndex(indexedPath, {
        delimiter: delim,
        inferColumnTypes: true
    });
    return {
        index,
        indexedPath,
        columnsToInclude,
        blockSize: Math.max(10, userSettings.lazyGridBlockSize || 100)
    };
}

export type GridGetRowsRequest = {
    startRow: number;
    endRow: number;
    sortModel?: Array<{ colId: string; sort: 'asc' | 'desc' }>;
    quickFilterText?: string;
};

export type GridGetRowsResponse = {
    rows: RowItems[];
    lastRow: number;
    totalRows: number;
};

function permutationKey(req: GridGetRowsRequest): string {
    const sort = (req.sortModel && req.sortModel[0]) || null;
    return JSON.stringify({
        q: (req.quickFilterText || '').trim().toLowerCase(),
        col: sort?.colId || '',
        dir: sort?.sort || ''
    });
}

/**
 * Serve one AG Grid infinite-row-model block, rebuilding the sort/filter
 * permutation when the request's sort/quickFilter changed.
 */
export function serveLazyGridRows(
    lazy: LazyGridState,
    req: GridGetRowsRequest,
    userOptions?: GridUserOptions,
    /** When set, only these physical columns are read (sort/filter permutation still uses the grid's columns). */
    readColumns?: string[]
): GridGetRowsResponse {
    const key = permutationKey(req);
    if (lazy.permutationKey !== key) {
        const sort = req.sortModel && req.sortModel[0];
        const q = (req.quickFilterText || '').trim();
        if (!sort && !q) {
            lazy.permutation = undefined;
            lazy.permutationKey = key;
        } else {
            try {
                vscode.window.setStatusBarMessage?.('VSPlotter: indexing rows for sort/filter…', 5000);
            } catch { /* CLI / stub hosts may omit status bar */ }
            lazy.permutation = buildRowPermutation(lazy.index, {
                sortCol: sort?.colId,
                sortDir: sort?.sort,
                quickFilter: q,
                columnsToInclude: lazy.columnsToInclude
            });
            lazy.permutationKey = key;
        }
    }

    const total =
        lazy.permutation !== undefined ? lazy.permutation.length : lazy.index.rowCount;
    const start = Math.max(0, req.startRow | 0);
    const end = Math.max(start, req.endRow | 0);
    const limit = end - start;

    const readOpts = {
        convertNumericColumns: true,
        columnTypes: lazy.index.columnTypes,
        columnsToInclude: readColumns ?? lazy.columnsToInclude
    };

    let rows: RowItems[];
    if (lazy.permutation) {
        rows = readCsvRowsByPermutation(lazy.index, lazy.permutation, start, limit, readOpts);
    } else {
        rows = readCsvRowBlock(lazy.index, start, limit, readOpts);
    }

    if (userOptions?.columnTypes) {
        const fake: PlotFileData = {
            headers: lazy.index.headers,
            rowData: rows,
            columnTypes: lazy.index.columnTypes
        };
        applyColumnTypesToPlotFileData(fake, userOptions.columnTypes, true);
        rows = fake.rowData;
    }

    return { rows, lastRow: total, totalRows: total };
}

export type LazyPlotView = {
    sortModel?: Array<{ colId: string; sort: 'asc' | 'desc' }>;
    quickFilterText?: string;
};

/** Yield so status-bar / webview updates can paint during a long host read. */
function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

/**
 * Materialize x + y source columns for plot-from-grid / grid-linked refresh.
 * Honors the current sort + quick filter permutation. Computed (non-file)
 * columns cannot be evaluated host-side and are listed in `omitted`.
 *
 * Async so the extension host can paint progress while walking large files.
 * Validation errors still reject the returned promise.
 */
export async function extractLazyPlotFileData(
    lazy: LazyGridState,
    opts: {
        x: string;
        y: string[];
        sortModel?: Array<{ colId: string; sort: 'asc' | 'desc' }>;
        quickFilterText?: string;
        userOptions?: GridUserOptions;
        onProgress?: (done: number, total: number) => void;
    }
): Promise<{ data: PlotFileData; omitted: string[] }> {
    const physical = new Set(lazy.index.headers);
    const yCols = Array.isArray(opts.y) ? opts.y : [];
    const requested = [opts.x, ...yCols].filter(c => typeof c === 'string' && c.length > 0);
    const omitted = requested.filter(c => !physical.has(c));

    if (!opts.x || !physical.has(opts.x)) {
        throw new Error(
            `Cannot plot X column "${opts.x || ''}" from a lazy-loaded grid ` +
            `(it is not in the source file). Computed formula columns are not evaluated in lazy mode.`
        );
    }
    const yKeep = yCols.filter(c => physical.has(c));
    if (yKeep.length === 0) {
        throw new Error(
            'Cannot plot from a lazy-loaded grid: none of the selected Y columns exist in the source file. ' +
            'Computed formula columns are not evaluated in lazy mode.'
        );
    }

    const plotCols: string[] = [];
    const seen = new Set<string>();
    for (const c of [opts.x, ...yKeep]) {
        if (!seen.has(c)) {
            seen.add(c);
            plotCols.push(c);
        }
    }

    const viewReq: GridGetRowsRequest = {
        startRow: 0,
        endRow: 0,
        sortModel: opts.sortModel,
        quickFilterText: opts.quickFilterText
    };
    const probe = serveLazyGridRows(lazy, viewReq, opts.userOptions);
    const total = probe.totalRows;
    opts.onProgress?.(0, total);
    const cols: Record<string, (string | number | null)[]> = {};
    for (const h of plotCols) {
        cols[h] = new Array(total);
    }
    // Larger than the scroll-window block: plot extract walks the whole file.
    const block = Math.max(4096, lazy.blockSize || 100);
    let lastYield = Date.now();
    for (let start = 0; start < total; start += block) {
        const chunk = serveLazyGridRows(
            lazy,
            { ...viewReq, startRow: start, endRow: Math.min(total, start + block) },
            opts.userOptions,
            plotCols
        );
        for (let i = 0; i < chunk.rows.length; i++) {
            const dest = start + i;
            const row = chunk.rows[i];
            for (const h of plotCols) {
                const v = row[h];
                cols[h][dest] = v === undefined ? null : v;
            }
        }
        const done = Math.min(total, start + chunk.rows.length);
        opts.onProgress?.(done, total);
        if (Date.now() - lastYield >= 80) {
            await yieldToEventLoop();
            lastYield = Date.now();
        }
    }

    const columnTypes: NonNullable<PlotFileData['columnTypes']> = {};
    if (lazy.index.columnTypes) {
        for (const h of plotCols) {
            const t = lazy.index.columnTypes[h];
            if (t) {
                columnTypes[h] = t;
            }
        }
    }

    return {
        data: {
            headers: plotCols,
            rowData: [],
            columnTypes: Object.keys(columnTypes).length ? columnTypes : undefined,
            cols
        },
        omitted
    };
}

/**
 * Plot-from-grid must read the offset index when the grid is lazy / infinite,
 * or when the host only has an empty `rowData` shell. A webview scroll-cache
 * extract (often 0 rows) is not a successful plot.
 */
export function gridPlotNeedsHostExtract(opts: {
    hasLazyIndex: boolean;
    messageSaysLazy?: boolean;
    hostRowCount: number;
}): boolean {
    return !!(opts.hasLazyIndex || opts.messageSaysLazy || opts.hostRowCount <= 0);
}

/** Headers-only PlotFileData shell used to initialize a lazy grid webview. */
export function lazyGridShellData(index: CsvRowIndex, columnsToInclude?: string[]): PlotFileData {
    let headers = index.headers.slice();
    if (columnsToInclude && columnsToInclude.length) {
        const keep = new Set([ROW_NUM_NAME, ...columnsToInclude]);
        headers = headers.filter(h => keep.has(h));
    }
    return {
        headers,
        rowData: [],
        columnTypes: index.columnTypes
    };
}

/**
 * Prompt when a full in-memory open would exceed maxClientSideRows.
 * Returns the number of rows to load, or undefined if the user cancelled.
 */
export async function promptClientSideRefuse(
    userSettings: UserSettings,
    info: { filePath: string; rowCount: number; reason: string; canLazy?: boolean }
): Promise<'lazy' | { previewRows: number } | undefined> {
    const preview = Math.max(1, userSettings.clientSidePreviewRows || 100000);
    const buttons: string[] = [];
    if (info.canLazy) {
        buttons.push('Open with lazy loading');
    }
    buttons.push(`Open first ${preview.toLocaleString()} rows`, 'Cancel');
    const pick = await vscode.window.showWarningMessage(
        `${path.basename(info.filePath)}: ${info.reason} ` +
            `Raise vsplotter.largeFiles.maxClientSideRows to allow a full load, ` +
            `or open a preview.`,
        { modal: true },
        ...buttons
    );
    if (pick === 'Open with lazy loading') {
        return 'lazy';
    }
    if (pick && pick.startsWith('Open first')) {
        return { previewRows: preview };
    }
    return undefined;
}

/**
 * Prompt when a dashboard would fully parse / eval oversized source files.
 * Returns `'full'`, `{ previewRows }`, or `undefined` if cancelled.
 * When `thresholdMb <= 0`, the gate is disabled and `'full'` is returned.
 * `oversizeOpen` / a remembered last choice can skip the dialog.
 */
export async function promptDashboardFullEvalGate(
    userSettings: UserSettings,
    info: {
        files: string[];
        thresholdMb: number;
        lazySafe?: boolean;
        /** `largeFiles.lazyGridThresholdMb`: files below it are parsed in full even in lazy mode. */
        lazyThresholdMb?: number;
    },
    memory?: DashboardOversizeMemory
): Promise<'full' | 'lazy' | { previewRows: number } | undefined> {
    const thresholdMb = info.thresholdMb;
    const oversized = thresholdMb > 0
        ? info.files.filter(f => fileSizeMb(f) >= thresholdMb)
        : [];
    const preview = Math.max(1, userSettings.clientSidePreviewRows || 100000);
    const decision = decideDashboardOversizeGate({
        thresholdMb,
        oversizedCount: oversized.length,
        oversizeOpen: userSettings.dashboardOversizeOpen || 'prompt',
        lastChoice: memory?.lastChoice
    });
    if (decision === 'preview') {
        return { previewRows: preview };
    }
    if (decision === 'full') {
        return 'full';
    }
    // Open lazily only when every oversized source would really be indexed;
    // otherwise a file between the two thresholds would be parsed in full with no prompt.
    const lazyThreshold = info.lazyThresholdMb ?? 0;
    const allIndexed = oversized.every(f => isCsvLikePath(f) && (lazyThreshold <= 0 || fileSizeMb(f) >= lazyThreshold));
    if (info.lazySafe && allIndexed) {
        return 'lazy';
    }

    const labels = oversized
        .slice(0, 3)
        .map(f => `${path.basename(f)} (${fileSizeMb(f).toFixed(0)} MB)`)
        .join(', ');
    const more = oversized.length > 3 ? ` (+${oversized.length - 3} more)` : '';
    const previewLabel = previewFirstRowsLabel(preview);
    const buttons = [
        previewLabel,
        DASHBOARD_OVERSIZE_LOAD_FULL,
        DASHBOARD_OVERSIZE_ALWAYS_PREVIEW,
        DASHBOARD_OVERSIZE_ALWAYS_FULL,
        DASHBOARD_OVERSIZE_CANCEL
    ];
    const message =
        `Dashboard source file(s) are at or above ${thresholdMb} MB (${labels}${more}). ` +
        `Full-file stats, checks, events, and plots can exhaust extension host memory. ` +
        `Preview uses the first ${preview.toLocaleString()} rows for parse, eval, plots, and events ` +
        `(not only the table widget).`;
    const ask = memory?.ask
        ?? (async (msg, btns) =>
            vscode.window.showWarningMessage(msg, { modal: true }, ...btns));
    const pick = await ask(message, buttons);
    const interpreted = interpretDashboardOversizePick(pick);
    if (interpreted.action === 'cancel') {
        return undefined;
    }
    if (memory?.persistLastChoice) {
        await memory.persistLastChoice(interpreted.action);
    }
    if (memory?.persistOversizeOpen) {
        await memory.persistOversizeOpen(
            interpreted.remember === 'always' ? interpreted.action : 'last'
        );
    }
    return interpreted.action === 'preview' ? { previewRows: preview } : 'full';
}

/** Truncate PlotFileData to the first N rows (refuse-with-opt-in preview). */
export function truncateToPreview(data: PlotFileData, n: number): PlotFileData {
    return truncatePlotFileToRows(data, n);
}

/**
 * Dashboard grid widget wire payload: first `maxRows` row objects (0 = all)
 * and **no** `cols`. Posting untruncated columnar storage (or dual row+col
 * encoding) is what threw `RangeError: Invalid string length` on Load full.
 */
export function prepareDashboardGridWireData(
    data: PlotFileData,
    maxRows: number
): { data: PlotFileData; rowCount: number; totalRows: number; truncated: boolean } {
    const totalRows = plotFileRowCount(data);
    const truncated = maxRows > 0 && totalRows > maxRows;
    let grid = truncated ? truncatePlotFileToRows(data, maxRows) : data;
    if (!grid.rowData.length) {
        grid = materializePlotFileRows(grid, maxRows);
    } else if (truncated && grid.rowData.length > maxRows) {
        grid = materializePlotFileRows(grid, maxRows);
    }
    return {
        data: {
            headers: grid.headers.slice(),
            rowData: grid.rowData,
            columnTypes: grid.columnTypes ? { ...grid.columnTypes } : undefined
        },
        rowCount: grid.rowData.length,
        totalRows,
        truncated
    };
}

export function escapeCsvField(value: unknown, delimiter = ','): string {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'number' && Number.isNaN(value)) {
        return '';
    }
    const s = String(value);
    if (
        s.includes(delimiter) ||
        s.includes('"') ||
        s.includes('\n') ||
        s.includes('\r')
    ) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

/** Stream every matching lazy-grid row as CSV. Returns the number of data rows written. */
export function streamLazyGridCsv(
    lazy: LazyGridState,
    write: (chunk: string) => void,
    opts: {
        headers: string[];
        delimiter?: string;
        bom?: boolean;
        sortModel?: Array<{ colId: string; sort: 'asc' | 'desc' }>;
        quickFilterText?: string;
        userOptions?: GridUserOptions;
        maxRows?: number;
    }
): number {
    const delimiter = opts.delimiter || ',';
    if (opts.bom) {
        write('\uFEFF');
    }
    write(opts.headers.map(h => escapeCsvField(h, delimiter)).join(delimiter) + '\r\n');
    const probe = serveLazyGridRows(
        lazy,
        { startRow: 0, endRow: 0, sortModel: opts.sortModel, quickFilterText: opts.quickFilterText },
        opts.userOptions,
        opts.headers
    );
    const total = opts.maxRows && opts.maxRows > 0
        ? Math.min(probe.totalRows, opts.maxRows)
        : probe.totalRows;
    const block = Math.max(256, lazy.blockSize || 100);
    let written = 0;
    for (let start = 0; start < total; start += block) {
        const chunk = serveLazyGridRows(
            lazy,
            {
                startRow: start,
                endRow: Math.min(total, start + block),
                sortModel: opts.sortModel,
                quickFilterText: opts.quickFilterText
            },
            opts.userOptions,
            opts.headers
        );
        for (const row of chunk.rows) {
            write(
                opts.headers.map(h => escapeCsvField(row[h], delimiter)).join(delimiter) + '\r\n'
            );
            written++;
        }
    }
    return written;
}
