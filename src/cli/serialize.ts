import { constants as bufferConstants } from 'buffer';
import type { GridInfo, PlotInfo, PlotSettings } from '../vsplotter';

/** JSON-safe PlotInfo for embedding in CLI HTML (settings via toJSON()). */
export function serializePlotInfoForCli(info: PlotInfo): Record<string, unknown> {
    const settings = info.settings as PlotSettings;
    return {
        data: info.data,
        opts: info.opts,
        settings: typeof settings?.toJSON === 'function' ? settings.toJSON() : settings,
        enumLabels: info.enumLabels,
        enumAxisConfigs: info.enumAxisConfigs,
        subplots: info.subplots,
        subplotLayout: info.subplotLayout,
        filenames: info.filenames,
        rowCount: info.rowCount,
        xIsDatetime: info.xIsDatetime,
        datetimeTimezone: info.datetimeTimezone,
        decor: info.decor
    };
}

/** JSON-safe GridInfo. */
export function serializeGridInfoForCli(info: GridInfo): Record<string, unknown> {
    return {
        data: info.data,
        gridOptions: info.gridOptions,
        userOptions: info.userOptions,
        filename: info.filename,
        rowCount: info.rowCount
    };
}

const SCRIPT_ESCAPES: Record<string, string> = {
    '<': '\\u003c',
    '>': '\\u003e',
    '&': '\\u0026'
};

/**
 * Escape JSON for embedding inside a <script> tag.
 *
 * Single pass on purpose: chained `.replace()` calls allocate a full-size copy
 * each, so a 380 MB payload used to peak at ~1.5 GB of live strings and could
 * cross V8's 512 MB string cap on the intermediates alone.
 */
export function escapeJsonForScript(json: string): string {
    return json.replace(/[<>&]/g, ch => SCRIPT_ESCAPES[ch]);
}

/** V8 refuses to build a string longer than this (~512 MB); see docs/large-files.md. */
export const MAX_STRING_LENGTH: number = bufferConstants.MAX_STRING_LENGTH;

/** Pretty-print sidecars only while they stay small; indentation costs ~1.6x. */
export const PRETTY_SIDECAR_MAX_BYTES = 32 * 1024 * 1024;

export type StringifyContext = {
    /** What is being serialized, e.g. "grid payload for /data/run.csv". */
    what: string;
    rowCount?: number;
    /** CLI flag that lets the user bound the payload, e.g. "--max-rows". */
    remedyFlag?: string;
};

function formatMb(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

export function isStringCapError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return /Invalid string length|string longer than|ERR_STRING_TOO_LONG/i.test(msg);
}

/**
 * Run an emit step, translating V8's opaque `RangeError: Invalid string length`
 * into a message that names the file, the row count, and the flag to use.
 *
 * Wrap the whole payload → HTML assembly, not just `JSON.stringify`: escaping and
 * template concatenation each build another full-size string, and any of them can
 * be the step that crosses the cap. Escaping is not free either — the synthetic
 * `<Row>` column name appears in every row object and grows by 10 characters.
 */
export function withStringCapContext<T>(ctx: StringifyContext, fn: () => T): T {
    try {
        return fn();
    } catch (err) {
        if (!isStringCapError(err)) {
            throw err;
        }
        const rows = ctx.rowCount !== undefined ? ` (${ctx.rowCount.toLocaleString()} rows)` : '';
        const remedy = ctx.remedyFlag
            ? `Re-run with ${ctx.remedyFlag} <n> to cap the embedded rows.`
            : 'Reduce the number of rows or columns.';
        throw new Error(
            `${ctx.what}${rows} is too large to serialize: it exceeds the ` +
            `${formatMb(MAX_STRING_LENGTH)} maximum length of a single JavaScript string. ` +
            `${remedy} See docs/large-files.md.`
        );
    }
}

/** `JSON.stringify` with a diagnosable failure past the string cap. */
export function stringifyForEmit(value: unknown, ctx: StringifyContext, space?: number): string {
    return withStringCapContext(ctx, () => JSON.stringify(value, null, space) as string);
}

/**
 * Serialize a sidecar JSON file, pretty-printed while small enough to stay
 * readable. Large payloads go compact: `JSON.stringify(x, null, 2)` inflates a
 * wide table by ~1.6x and used to be the first thing to hit the string cap.
 */
export function stringifySidecar(value: unknown, ctx: StringifyContext): string {
    const compact = stringifyForEmit(value, ctx);
    if (compact.length > PRETTY_SIDECAR_MAX_BYTES) {
        return compact;
    }
    return stringifyForEmit(value, ctx, 2);
}
