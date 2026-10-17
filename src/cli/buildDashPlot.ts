/**
 * CLI dashboard plot builder — mirrors extension.ts buildDashboardPlot / serializePlotInfo
 * so offline `vsplotter dash` honors subplots, subplotGroups, and datetime X columns.
 */
import * as path from 'path';
import { collectPlotWidgets } from '../dashboardEditor';
import { resolveMatchedSource, type DashboardDef, type DashboardWidget } from '../dashboard';
import { clonePlotFileData } from '../dashboardParseCache';
import {
    applyPlotPointBudget,
    decimatePlotData,
    parseDecimationMode,
    type DecimationMode
} from '../plotDecimate';
import type { CsvRowIndex } from '../csvRowIndex';
import {
    createPlotSeriesWriter,
    lazyPlotWorthIndexing,
    planLazyPlot,
    plotInfoFromEnvelope,
    stableDirKey,
    streamPlotEnvelope,
    type StreamPlotEnvelope
} from '../lazyPlotHost';
import {
    createOverlayPlotInfo,
    createPlotInfo,
    materializePlotFileRows,
    parseFile,
    plotFileRowCount,
    truncatePlotFileToRows,
    PlotSettings,
    ROW_NUM_NAME,
    UserSettings,
    type PlotFileData,
    type PlotInfo,
    type SubplotLayout,
    type XColumnType,
    type DatetimeTimezone,
    type OverlayAlignMode,
    type PlotComputedColumnDef
} from '../vsplotter';

/** Plot-relevant fields sent by dashboard.js sanitizePlotWidget. */
export type SanitizedDashPlotWidget = {
    x?: string | null;
    y?: string | string[];
    opts?: Record<string, unknown>;
    subplots?: string;
    subplotGroups?: string[][];
    plotComputedColumns?: Record<string, unknown>;
    plotComputedColumnPrefix?: string;
    overlayAlignMode?: string;
    xColumnType?: string;
    datetimeTimezone?: string;
};

export type CliDashPlotPayload = {
    data: (number | null)[][];
    opts: unknown;
    subplots?: unknown[];
    subplotLayout?: SubplotLayout;
    enumAxisConfigs?: unknown;
    xIsDatetime?: boolean;
    datetimeTimezone?: DatetimeTimezone;
    downsampled: boolean;
    totalPoints: number;
    drawnPoints?: number;
    rangeWarnings?: string[];
    hostViewportDecimate?: boolean;
    lazyFile?: string;
    /** Relative `plot-series/…` directory for `vsplotter serve` zoom. */
    seriesDir?: string;
};

/** Wire format: fingerprint → serialized plot (same shape as IDE dashboard RPC). */
export type CliDashPlotCache = Record<string, CliDashPlotPayload>;

type PlotWidgetLike = SanitizedDashPlotWidget & {
    type?: string;
    title?: string;
    source?: string;
    overlaySources?: string[];
};

function asYList(y: string | string[] | undefined): string[] {
    if (!y) {
        return [];
    }
    return Array.isArray(y) ? y.slice() : [y];
}

/**
 * Resolve X the same way as media/dashboard.js effectivePlotX / sanitizePlotWidget.
 */
export function effectiveDashPlotX(
    widget: SanitizedDashPlotWidget,
    headers: string[],
    dashboardX?: string
): string | null {
    if (widget && widget.x && String(widget.x).length) {
        return String(widget.x);
    }
    if (dashboardX && headers.includes(dashboardX)) {
        return dashboardX;
    }
    return null;
}

/** Stable fingerprint matching the browser-side cli-dashboard-provider lookup. */
export function cliDashPlotFingerprint(
    kind: 'plot' | 'overlayPlot',
    files: string[],
    widget: SanitizedDashPlotWidget
): string {
    const y = asYList(widget.y);
    const norm = {
        k: kind,
        f: files.slice(),
        w: {
            x: widget.x && String(widget.x).length ? String(widget.x) : null,
            y,
            opts: widget.opts ?? null,
            subplots: widget.subplots ?? null,
            subplotGroups: widget.subplotGroups ?? null,
            plotComputedColumns: widget.plotComputedColumns ?? null,
            plotComputedColumnPrefix: widget.plotComputedColumnPrefix ?? null,
            overlayAlignMode: widget.overlayAlignMode ?? null,
            xColumnType: widget.xColumnType ?? null,
            datetimeTimezone: widget.datetimeTimezone ?? null
        }
    };
    return JSON.stringify(norm);
}

export function dashboardPlotSettingsFromWidget(
    widget: SanitizedDashPlotWidget,
    overlayFiles?: string[]
): PlotSettings {
    const x =
        widget.x && String(widget.x).length ? String(widget.x) : ROW_NUM_NAME;
    return PlotSettings.fromJSON({
        x,
        y: asYList(widget.y),
        opts: widget.opts as never,
        subplots: widget.subplots as SubplotLayout | undefined,
        subplotGroups: widget.subplotGroups,
        overlayFiles: overlayFiles && overlayFiles.length >= 2 ? overlayFiles : undefined,
        plotComputedColumns: widget.plotComputedColumns as
            | Record<string, PlotComputedColumnDef>
            | undefined,
        plotComputedColumnPrefix: widget.plotComputedColumnPrefix,
        overlayAlignMode: widget.overlayAlignMode as OverlayAlignMode | undefined,
        xColumnType: widget.xColumnType as XColumnType | undefined,
        datetimeTimezone: widget.datetimeTimezone as DatetimeTimezone | undefined
    });
}

/** @deprecated Use {@link applyPlotPointBudget} / `decimatePlotData`. Kept as a thin re-export. */
export function downsamplePlotData(
    data: readonly (readonly (number | null)[])[],
    maxPoints: number,
    mode: DecimationMode = 'minmax'
): { data: (number | null)[][]; downsampled: boolean; totalPoints: number; drawnPoints: number } {
    return decimatePlotData(data, maxPoints, mode);
}

export function serializeDashPlotInfo(
    info: PlotInfo,
    maxPlotPoints: number,
    mode?: DecimationMode
): CliDashPlotPayload {
    const decim = mode ?? parseDecimationMode(new UserSettings().decimationMode);
    const ds = applyPlotPointBudget(info, maxPlotPoints, decim);
    const subplots = ds.subplots;
    // Always emit subplotLayout when panels exist — dashboard.js defaults a missing
    // layout to "vertical", which made horizontal/grid CLI caches look stacked.
    const subplotLayout =
        subplots && subplots.length
            ? info.subplotLayout || 'vertical'
            : info.subplotLayout;
    return {
        data: ds.data as (number | null)[][],
        opts: info.opts,
        subplots: ds.subplots,
        subplotLayout,
        enumAxisConfigs: info.enumAxisConfigs,
        xIsDatetime: info.xIsDatetime,
        datetimeTimezone: info.datetimeTimezone,
        downsampled: ds.downsampled,
        totalPoints: ds.totalPoints,
        drawnPoints: ds.drawnPoints,
        rangeWarnings: info.rangeWarnings
    };
}

export function truncatePlotFileData(
    data: PlotFileData,
    maxTableRows: number
): PlotFileData {
    if (maxTableRows <= 0 || plotFileRowCount(data) <= maxTableRows) {
        if (!data.rowData.length && plotFileRowCount(data) > 0) {
            return materializePlotFileRows(data, maxTableRows);
        }
        return data;
    }
    return materializePlotFileRows(truncatePlotFileToRows(data, maxTableRows), maxTableRows);
}

export async function buildCliDashboardPlot(
    file: string,
    widget: SanitizedDashPlotWidget,
    fileData: PlotFileData,
    maxPlotPoints?: number
): Promise<CliDashPlotPayload> {
    const settings = dashboardPlotSettingsFromWidget(widget);
    const plotData = clonePlotFileData(fileData);
    const userSettings = new UserSettings();
    const info = await createPlotInfo(
        file,
        settings,
        userSettings.enumerateStrings,
        plotData,
        { allowPrompt: false },
        true
    );
    return serializeDashPlotInfo(
        info,
        maxPlotPoints ?? userSettings.dashboardMaxPlotPoints ?? 50000
    );
}

export async function buildCliDashboardOverlayPlot(
    files: string[],
    widget: SanitizedDashPlotWidget,
    byAbs: Map<string, PlotFileData>,
    maxPlotPoints?: number
): Promise<CliDashPlotPayload> {
    if (files.length < 2) {
        const f = files[0];
        const data = byAbs.get(path.resolve(f)) || byAbs.get(f);
        if (!data) {
            throw new Error('No parsed table for overlay file: ' + f);
        }
        return buildCliDashboardPlot(f, widget, data, maxPlotPoints);
    }
    const settings = dashboardPlotSettingsFromWidget(widget, files);
    const snapshot = new Map<string, PlotFileData>();
    for (const f of files) {
        const abs = path.resolve(f);
        const data = byAbs.get(abs) || byAbs.get(f);
        if (data) {
            const cloned = clonePlotFileData(data);
            snapshot.set(abs, cloned);
            snapshot.set(f, cloned);
        }
    }
    const userSettings = new UserSettings();
    const info = await createOverlayPlotInfo(
        settings,
        { allowPrompt: false },
        snapshot
    );
    return serializeDashPlotInfo(
        info,
        maxPlotPoints ?? userSettings.dashboardMaxPlotPoints ?? 50000
    );
}

function htmlAttr(tag: string, name: string): string | undefined {
    const re = new RegExp(
        '\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))',
        'i'
    );
    const m = tag.match(re);
    if (!m) {
        return undefined;
    }
    return m[1] ?? m[2] ?? m[3];
}

/** Extract plot widgets from HTML `<vsp-plot>` tags (best-effort attribute parse). */
export function collectPlotWidgetsFromHtml(html: string): PlotWidgetLike[] {
    const out: PlotWidgetLike[] = [];
    if (!html) {
        return out;
    }
    const re = /<vsp-plot\b([^>]*)>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
        const attrs = m[1] || '';
        const yRaw = htmlAttr(attrs, 'y') || '';
        const y = yRaw.split(',').map(s => s.trim()).filter(Boolean);
        const widget: PlotWidgetLike = {
            type: 'plot',
            x: htmlAttr(attrs, 'x'),
            y,
            title: htmlAttr(attrs, 'title'),
            source: htmlAttr(attrs, 'source')
        };
        const subplots = htmlAttr(attrs, 'subplots');
        if (subplots) {
            widget.subplots = subplots.trim();
        }
        const groups = htmlAttr(attrs, 'subplot-groups');
        if (groups !== undefined && groups !== '') {
            widget.subplotGroups = groups
                .split('|')
                .map(g => g.split(',').map(s => s.trim()).filter(Boolean))
                .filter(g => g.length);
        }
        const overlayAlign =
            htmlAttr(attrs, 'overlay-align-mode') || htmlAttr(attrs, 'overlay-align');
        if (overlayAlign) {
            widget.overlayAlignMode = overlayAlign.trim();
        }
        const xColumnType = htmlAttr(attrs, 'x-column-type');
        if (xColumnType) {
            widget.xColumnType = xColumnType.trim();
        }
        const datetimeTimezone = htmlAttr(attrs, 'datetime-timezone');
        if (datetimeTimezone) {
            widget.datetimeTimezone = datetimeTimezone.trim();
        }
        const overlaySources = htmlAttr(attrs, 'overlay-sources');
        if (overlaySources !== undefined && overlaySources !== '') {
            widget.overlaySources = overlaySources
                .split(',')
                .map(s => s.trim())
                .filter(Boolean);
        }
        const precisionRaw = htmlAttr(attrs, 'precision');
        if (precisionRaw !== null && precisionRaw !== undefined && precisionRaw !== '') {
            const n = parseInt(precisionRaw.trim(), 10);
            if (Number.isFinite(n) && n >= 1 && n <= 12) {
                widget.opts = {
                    ...(widget.opts && typeof widget.opts === 'object' ? widget.opts : {}),
                    axes: [{}, { precision: n }]
                };
            }
        }
        out.push(widget);
    }
    return out;
}

function collectJsonPlotWidgets(widgets: unknown[] | undefined): PlotWidgetLike[] {
    if (!widgets || !widgets.length) {
        return [];
    }
    return collectPlotWidgets(widgets as DashboardWidget[]).map(tw => tw as PlotWidgetLike);
}

/**
 * Gather all plot widgets from a dashboard def + resolved HTML (+ include packs).
 */
export function collectCliDashPlotWidgets(
    def: DashboardDef,
    htmlBody?: string,
    htmlIncludes?: Record<string, unknown[]>
): PlotWidgetLike[] {
    const out: PlotWidgetLike[] = [];
    out.push(...collectJsonPlotWidgets(def.widgets as unknown[] | undefined));
    if (htmlBody) {
        out.push(...collectPlotWidgetsFromHtml(htmlBody));
    }
    if (htmlIncludes) {
        for (const pack of Object.values(htmlIncludes)) {
            out.push(...collectJsonPlotWidgets(pack));
        }
    }
    return out;
}

function headersForFile(
    file: string,
    byAbs: Map<string, PlotFileData>
): string[] {
    const abs = path.resolve(file);
    const data = byAbs.get(abs) || byAbs.get(file);
    return data?.headers ?? [];
}

function sanitizeForCache(
    widget: PlotWidgetLike,
    fileForX: string,
    byAbs: Map<string, PlotFileData>,
    dashboardX?: string
): SanitizedDashPlotWidget {
    const headers = headersForFile(fileForX, byAbs);
    const x = effectiveDashPlotX(widget, headers, dashboardX);
    return {
        x,
        y: asYList(widget.y),
        opts: widget.opts,
        subplots: widget.subplots,
        subplotGroups: widget.subplotGroups,
        plotComputedColumns: widget.plotComputedColumns,
        plotComputedColumnPrefix: widget.plotComputedColumnPrefix,
        overlayAlignMode: widget.overlayAlignMode,
        xColumnType: widget.xColumnType,
        datetimeTimezone: widget.datetimeTimezone
    };
}

export type BuildCliDashPlotCacheOptions = {
    def: DashboardDef;
    files: string[];
    /** Absolute path → truncated PlotFileData (same rows as embedded tables). */
    byAbs: Map<string, PlotFileData>;
    htmlBody?: string;
    htmlIncludes?: Record<string, unknown[]>;
    maxPlotPoints?: number;
    /** Large CSVs already indexed by the emitter. Plots stream an envelope instead of `byAbs`. */
    lazyIndexes?: Map<string, CsvRowIndex>;
    /** Emit root; plot-series chunks are written under this directory. */
    seriesOutDir?: string;
};

/**
 * Precompute plot/overlayPlot RPC responses for offline CLI dashboards.
 */
export async function buildCliDashPlotCache(
    opts: BuildCliDashPlotCacheOptions
): Promise<CliDashPlotCache> {
    const { def, files, byAbs, htmlBody, htmlIncludes } = opts;
    const maxPlotPoints =
        opts.maxPlotPoints ?? new UserSettings().dashboardMaxPlotPoints ?? 50000;
    const mode = def.mode || 'per-file';
    const dashboardX = def.x;
    const widgets = collectCliDashPlotWidgets(def, htmlBody, htmlIncludes);
    const cache: CliDashPlotCache = {};
    const userSettings = new UserSettings();
    const decimMode = parseDecimationMode(userSettings.decimationMode);
    /** One envelope (and one `plot-series/` dir) per file + column set, shared by widgets. */
    const envelopes = new Map<string, StreamPlotEnvelope>();

    const putPlot = async (file: string, widget: PlotWidgetLike) => {
        const abs = path.resolve(file);
        const data = byAbs.get(abs) || byAbs.get(file);
        const lazyIndex = opts.lazyIndexes?.get(abs);
        if (!data && !lazyIndex) {
            return;
        }
        const sanitized = sanitizeForCache(widget, file, byAbs, dashboardX);
        if (!asYList(sanitized.y).length) {
            return;
        }
        const key = cliDashPlotFingerprint('plot', [file], sanitized);
        if (cache[key]) {
            return;
        }
        try {
            const settings = dashboardPlotSettingsFromWidget(sanitized);
            const plan = lazyIndex && lazyPlotWorthIndexing(lazyIndex, maxPlotPoints)
                ? planLazyPlot(lazyIndex, settings, {
                    datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled,
                    decimationMode: decimMode
                })
                : undefined;
            if (lazyIndex && plan && plan.ok) {
                const seriesKey = stableDirKey(
                    path.basename(abs),
                    JSON.stringify([abs, plan.columns.x, plan.columns.y, plan.columns.xAxis, maxPlotPoints, decimMode])
                );
                let streamed = envelopes.get(seriesKey);
                if (!streamed) {
                    const writer = opts.seriesOutDir
                        ? createPlotSeriesWriter(
                            lazyIndex,
                            plan.columns,
                            path.join(opts.seriesOutDir, 'plot-series', seriesKey)
                        )
                        : undefined;
                    streamed = streamPlotEnvelope(lazyIndex, plan.columns, maxPlotPoints, decimMode, {
                        sink: writer?.sink
                    });
                    writer?.finish({ ...streamed, maxPoints: maxPlotPoints, mode: decimMode, home: streamed.envelope.data });
                    envelopes.set(seriesKey, streamed);
                }
                const info = await plotInfoFromEnvelope(
                    file,
                    settings,
                    userSettings.enumerateStrings,
                    lazyIndex,
                    plan,
                    streamed,
                    { skipTreeAdd: true }
                );
                const built = serializeDashPlotInfo(info, maxPlotPoints, decimMode);
                built.downsampled = true;
                built.totalPoints = lazyIndex.rowCount;
                built.hostViewportDecimate = true;
                built.lazyFile = abs;
                if (opts.seriesOutDir) {
                    built.seriesDir = path.posix.join('plot-series', seriesKey);
                }
                cache[key] = built;
                return;
            }
            let plotData = data;
            if (lazyIndex) {
                plotData = await parseFile(file, {
                    convertNumericColumns: true,
                    allowPrompt: false,
                    storeColumnar: true
                });
            }
            if (!plotData) {
                return;
            }
            cache[key] = await buildCliDashboardPlot(
                file,
                sanitized,
                plotData,
                maxPlotPoints
            );
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.warn(
                `[vsplotter] Warning: could not prebuild plot for ${path.basename(file)}: ${msg}`
            );
        }
    };

    const putOverlay = async (overlayFiles: string[], widget: PlotWidgetLike) => {
        if (overlayFiles.length < 2) {
            if (overlayFiles.length === 1) {
                await putPlot(overlayFiles[0], widget);
            }
            return;
        }
        const sanitized = sanitizeForCache(
            widget,
            overlayFiles[0],
            byAbs,
            dashboardX
        );
        if (!asYList(sanitized.y).length) {
            return;
        }
        const key = cliDashPlotFingerprint('overlayPlot', overlayFiles, sanitized);
        if (cache[key]) {
            return;
        }
        try {
            cache[key] = await buildCliDashboardOverlayPlot(
                overlayFiles,
                sanitized,
                byAbs,
                maxPlotPoints
            );
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.warn(
                `[vsplotter] Warning: could not prebuild overlay plot: ${msg}`
            );
        }
    };

    for (const widget of widgets) {
        if (widget.overlaySources && widget.overlaySources.length >= 2) {
            const resolved: string[] = [];
            for (const name of widget.overlaySources) {
                const f = resolveMatchedSource(name, files);
                if (f && resolved.indexOf(f) < 0) {
                    resolved.push(f);
                }
            }
            if (resolved.length >= 2) {
                await putOverlay(resolved, widget);
                continue;
            }
            if (resolved.length === 1) {
                await putPlot(resolved[0], widget);
                continue;
            }
        }

        const sourceFile = resolveMatchedSource(widget.source, files);
        if (sourceFile) {
            await putPlot(sourceFile, widget);
            continue;
        }

        const needsOverlay =
            mode === 'aggregate' ||
            mode === 'both' ||
            mode === 'sections' ||
            mode === 'composite';
        if (needsOverlay && files.length >= 2) {
            await putOverlay(files, widget);
        }
        if (mode !== 'aggregate') {
            for (const f of files) {
                await putPlot(f, widget);
            }
        } else if (files.length === 1) {
            await putPlot(files[0], widget);
        }
    }

    return cache;
}
