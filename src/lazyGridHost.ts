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
    ROW_NUM_NAME,
    type GridUserOptions,
    type PlotFileData,
    type RowItems,
    type UserSettings
} from './vsplotter';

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
    userOptions?: GridUserOptions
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
        columnsToInclude: lazy.columnsToInclude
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

/** Truncate PlotFileData to the first N rows (refuse-with-opt-in preview). */
export function truncateToPreview(data: PlotFileData, n: number): PlotFileData {
    if (n <= 0 || data.rowData.length <= n) {
        return data;
    }
    return {
        headers: data.headers.slice(),
        rowData: data.rowData.slice(0, n),
        columnTypes: data.columnTypes ? { ...data.columnTypes } : undefined
    };
}
