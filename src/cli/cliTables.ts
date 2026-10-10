/**
 * Shared dashboard table payload helpers (IDE RPC + CLI offline embed).
 * Columnar-only wire format — never send both `rows` and `cols` (JSON.stringify
 * of dual payloads can throw RangeError: Invalid string length on large tables).
 */
import * as path from 'path';
import { plotFileColumn, plotFileRowCount, type PlotFileData } from '../vsplotter';

export type CliTablePayload = {
    headers: string[];
    /** Columnar primary storage (one array per header). */
    cols: Record<string, (string | number | null)[]>;
    rowCount: number;
    totalRows: number;
    truncated: boolean;
    /** Chunked grid sidecar for a large CSV (dashboard CLI). */
    lazyGrid?: {
        enabled: true;
        chunkBase: string;
        chunkSize: number;
        totalRows: number;
        file: string;
    };
};

/** Wire format embedded in offline dashboard HTML (stringifies each table once). */
export type CliTablesBundle = {
    payloads: Record<string, CliTablePayload>;
    /** Lookup key → canonical payload id (usually resolved absolute path). */
    aliases: Record<string, string>;
};

export function rowsToCols(
    headers: string[],
    rows: Record<string, unknown>[]
): Record<string, (string | number | null)[]> {
    const cols: Record<string, (string | number | null)[]> = {};
    for (const h of headers) {
        const col: (string | number | null)[] = new Array(rows.length);
        for (let i = 0; i < rows.length; i++) {
            const v = rows[i][h];
            col[i] = v === undefined ? null : (v as string | number | null);
        }
        cols[h] = col;
    }
    return cols;
}

export function colsToRows(
    headers: string[],
    cols: Record<string, (string | number | null)[]>,
    rowCount: number
): Record<string, string | number | null>[] {
    const rows: Record<string, string | number | null>[] = new Array(rowCount);
    for (let i = 0; i < rowCount; i++) {
        const row: Record<string, string | number | null> = {};
        for (const h of headers) {
            const col = cols[h];
            row[h] = col ? col[i] ?? null : null;
        }
        rows[i] = row;
    }
    return rows;
}

export function plotFileDataToCliPayload(
    data: PlotFileData,
    maxTableRows: number
): CliTablePayload {
    const totalRows = plotFileRowCount(data);
    const truncated = maxTableRows > 0 && totalRows > maxTableRows;
    const n = truncated ? maxTableRows : totalRows;
    if (data.cols) {
        const cols: Record<string, (string | number | null)[]> = {};
        for (const h of data.headers) {
            const src = plotFileColumn(data, h);
            cols[h] = maxTableRows > 0 && src.length > n
                ? src.slice(0, n) as (string | number | null)[]
                : src.slice() as (string | number | null)[];
        }
        return {
            headers: data.headers.slice(),
            cols,
            rowCount: n,
            totalRows,
            truncated
        };
    }
    const sliced = truncated
        ? (data.rowData.slice(0, maxTableRows) as Record<string, unknown>[])
        : (data.rowData as Record<string, unknown>[]);
    return {
        headers: data.headers.slice(),
        cols: rowsToCols(data.headers, sliced),
        rowCount: sliced.length,
        totalRows,
        truncated
    };
}

/**
 * Build a single-copy table bundle. Basename aliases are registered only when unique
 * across the file set (avoids silent overwrite collisions).
 */
export function buildCliTablesBundle(
    files: string[],
    byAbsPath: Map<string, CliTablePayload>
): { bundle: CliTablesBundle; basenameCollisions: string[] } {
    const payloads: Record<string, CliTablePayload> = {};
    const aliases: Record<string, string> = {};
    const basenameCounts = new Map<string, number>();
    for (const f of files) {
        const base = path.basename(f);
        basenameCounts.set(base, (basenameCounts.get(base) || 0) + 1);
    }
    const basenameCollisions: string[] = [];
    for (const [base, n] of basenameCounts) {
        if (n > 1) {
            basenameCollisions.push(base);
        }
    }

    for (const f of files) {
        const abs = path.resolve(f);
        const payload = byAbsPath.get(abs);
        if (!payload) {
            continue;
        }
        payloads[abs] = payload;
        aliases[abs] = abs;
        aliases[f] = abs;
        const base = path.basename(f);
        if ((basenameCounts.get(base) || 0) === 1) {
            aliases[base] = abs;
        }
    }

    return { bundle: { payloads, aliases }, basenameCollisions };
}
