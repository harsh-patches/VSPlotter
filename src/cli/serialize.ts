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
        datetimeTimezone: info.datetimeTimezone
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

/** Escape JSON for embedding inside a <script> tag. */
export function escapeJsonForScript(json: string): string {
    return json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}
