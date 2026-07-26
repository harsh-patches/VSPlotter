/**
 * Built-in in-process Parquet → table converter (hyparquet).
 *
 * Registered by VSPlotter as a default format handler for `.parquet` unless
 * overridden by workspace `__formats__` / `vsplotter.formatHandlers`.
 *
 * Nested LIST/STRUCT/MAP cell values are JSON-stringified into one column.
 *
 * Loads hyparquet via `ctx.importModule` (host-side dynamic import) because the
 * plugin VM does not support bare `import()` and hyparquet is ESM-only.
 */
'use strict';

const path = require('path');

function cellValue(value) {
    if (value === null || value === undefined) {
        return value;
    }
    if (typeof value === 'bigint') {
        const asNum = Number(value);
        return Number.isSafeInteger(asNum) ? asNum : value.toString();
    }
    if (typeof value === 'object') {
        if (value instanceof Date) {
            return value.toISOString();
        }
        // Nested LIST/STRUCT/MAP (and typed arrays) → JSON string column.
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    return value;
}

export default async function convert(ctx) {
    ctx.log(`Reading Parquet ${ctx.sourcePath}`);
    const entry = path.join(ctx.extensionPath, 'node_modules', 'hyparquet', 'src', 'node.js');
    let asyncBufferFromFile;
    let parquetReadObjects;
    try {
        ({ asyncBufferFromFile, parquetReadObjects } = await ctx.importModule(entry));
    } catch (err) {
        throw new Error(
            `Failed to load hyparquet from ${entry}: ${err && err.message ? err.message : String(err)}. ` +
                '`hyparquet` is an optionalDependency — install it next to VSPlotter ' +
                '(`npm install hyparquet` in the package root) or disable ' +
                '`vsplotter.builtinFormats.parquet`.'
        );
    }

    const file = await asyncBufferFromFile(ctx.sourcePath);
    const objects = await parquetReadObjects({ file });
    if (!Array.isArray(objects) || objects.length === 0) {
        throw new Error(`Parquet file has no rows: ${ctx.sourcePath}`);
    }

    const headerSet = new Set();
    for (const row of objects) {
        if (row && typeof row === 'object') {
            for (const key of Object.keys(row)) {
                headerSet.add(key);
            }
        }
    }
    const headers = [...headerSet];
    if (headers.length === 0) {
        throw new Error(`Parquet file has no columns: ${ctx.sourcePath}`);
    }

    const rows = [];
    const n = objects.length;
    for (let i = 0; i < n; i++) {
        const src = objects[i] || {};
        const out = {};
        for (const h of headers) {
            out[h] = cellValue(src[h]);
        }
        rows.push(out);
        ctx.reportProgress({
            message: `Parsed ${i + 1} of ${n} rows`,
            increment: 100 / n
        });
    }

    ctx.log(`Parsed ${rows.length} rows, ${headers.length} columns from ${ctx.sourcePath}`);
    return { headers, rows };
}
