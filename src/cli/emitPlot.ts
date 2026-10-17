import * as fs from 'fs';
import * as path from 'path';
import {
    collectPhysicalCsvColumnKeysForPlot,
    createOverlayPlotInfo,
    createPlotInfo,
    parseCSVHeadersOnly,
    parseFile,
    PlotSettings,
    plotFileRowCount,
    ROW_NUM_NAME,
    UserSettings,
    validateData,
    type PlotFileData
} from '../vsplotter';
import { applyPlotPointBudget, parseDecimationMode } from '../plotDecimate';
import {
    createPlotSeriesWriter,
    decidePlotLoadMode,
    lazyPlotWorthIndexing,
    openCsvIndex,
    planLazyPlot,
    plotInfoFromEnvelope,
    streamPlotEnvelope,
    subplotGroupsOf
} from '../lazyPlotHost';
import {
    cliInfoLog,
    cliParseProgressForFile,
    cliParseUsesProgress,
    formatCliSizeSuffix
} from './cliLog';
import { copyDirContents, copyFile, ensureDir, mediaDir } from './paths';
import {
    escapeJsonForScript,
    serializePlotInfoForCli,
    stringifyForEmit,
    stringifySidecar,
    withStringCapContext
} from './serialize';

export type EmitPlotOptions = {
    extensionRoot: string;
    files: string[];
    x: string;
    y: string[];
    outDir: string;
    settingsJson?: string;
    title?: string;
    /** Cap embedded points per series (0 = all; undefined uses plot.maxRenderPoints). */
    maxPoints?: number;
    /** Suppress the downsample notice when stdout belongs to another consumer. */
    quiet?: boolean;
};

const PLOT_MEDIA_ROOT = [
    'darktheme.css',
    'computed-column-editor.css',
    'computed-column-editor.js',
    'computed-column-presets.js',
    'cli-webview-boot.js',
    'plot-decor.js',
    'plot-axis-format.js',
    'plot-scale-range.js',
    'plot-decimate.js',
    'csv-export.js'
];

const PLOT_MEDIA_LIB = [
    'uPlot.min.css',
    'uPlot.iife.min.js',
    'codicon.css',
    'codicon.ttf'
];

async function loadPlotFileData(
    filename: string,
    settings: PlotSettings,
    quiet?: boolean
): Promise<PlotFileData> {
    const label = path.basename(filename);
    if (!quiet) {
        cliInfoLog('plot', `loading ${label}${formatCliSizeSuffix(filename)}…`);
    }
    let columnsToInclude: string[] | undefined;
    if (path.extname(filename).toLowerCase() !== '.json') {
        try {
            const headers = await parseCSVHeadersOnly(filename);
            columnsToInclude = collectPhysicalCsvColumnKeysForPlot(settings, headers).filter(
                c => c !== ROW_NUM_NAME
            );
        } catch {
            columnsToInclude = undefined;
        }
    }
    const useProgress = cliParseUsesProgress(filename);
    const data = await parseFile(filename, {
        allowPrompt: false,
        convertNumericColumns: true,
        storeColumnar: true,
        columnsToInclude,
        onProgress: cliParseProgressForFile('plot', filename, quiet)
    });
    if (!quiet && !useProgress) {
        cliInfoLog('plot', `${label}: ${plotFileRowCount(data).toLocaleString()} rows`);
    }
    return data;
}

export async function emitPlot(opts: EmitPlotOptions): Promise<string> {
    const files = opts.files.map(f => path.resolve(f));
    for (const f of files) {
        if (!fs.existsSync(f)) {
            throw new Error(`Input file not found: ${f}`);
        }
    }

    let settings: PlotSettings;
    if (opts.settingsJson) {
        const settingsAbs = path.resolve(opts.settingsJson);
        let settingsText: string;
        try {
            settingsText = fs.readFileSync(settingsAbs, 'utf8');
        } catch {
            throw new Error(`--settings file not found: ${settingsAbs}`);
        }
        let raw: ReturnType<typeof JSON.parse>;
        try {
            raw = JSON.parse(settingsText);
        } catch (err) {
            throw new Error(
                `--settings is not valid JSON (${settingsAbs}): ${err instanceof Error ? err.message : String(err)}`
            );
        }
        settings = PlotSettings.fromJSON(raw);
    } else if (files.length >= 2) {
        settings = new PlotSettings(opts.x, opts.y, opts.title ? { title: opts.title } as never : undefined, undefined, undefined, files);
    } else {
        settings = new PlotSettings(
            opts.x,
            opts.y,
            opts.title ? ({ title: opts.title } as never) : undefined
        );
    }

    const quiet = opts.quiet === true;
    const userSettings = new UserSettings();
    const settingsCap = userSettings.plotMaxRenderPoints;
    const maxPoints =
        opts.maxPoints !== undefined
            ? opts.maxPoints
            : (settingsCap ?? 100000);
    const mode = parseDecimationMode(userSettings.decimationMode);
    const outDir = path.resolve(opts.outDir);
    ensureDir(outDir);

    let lazyTotal = 0;
    let info;
    const canLazySingle = !PlotSettings.isOverlay(settings)
        && files.length === 1
        && decidePlotLoadMode(files[0], userSettings.lazyGridThresholdMb, maxPoints) === 'lazy';
    if (canLazySingle) {
        const delim = userSettings.csvDelimiter && userSettings.csvDelimiter !== 'auto'
            ? userSettings.csvDelimiter
            : undefined;
        let index: ReturnType<typeof openCsvIndex> | undefined;
        try {
            index = openCsvIndex(files[0], delim);
            const plan = lazyPlotWorthIndexing(index, maxPoints)
                ? planLazyPlot(index, settings, {
                    datetimeColumnsEnabled: userSettings.datetimeColumnsEnabled,
                    decimationMode: mode
                })
                : undefined;
            if (plan && !plan.ok && !quiet) {
                cliInfoLog('plot', `full parse (${plan.reason})`);
            }
            if (plan && plan.ok) {
                if (!quiet) {
                    cliInfoLog(
                        'plot',
                        `indexing ${path.basename(files[0])} (${index.rowCount.toLocaleString()} rows)…`
                    );
                }
                const writer = createPlotSeriesWriter(index, plan.columns, path.join(outDir, 'plot-series'));
                const streamed = streamPlotEnvelope(index, plan.columns, maxPoints, mode, { sink: writer.sink });
                info = await plotInfoFromEnvelope(
                    files[0],
                    settings,
                    userSettings.enumerateStrings,
                    index,
                    plan,
                    streamed,
                    { skipTreeAdd: true }
                );
                writer.finish({ ...streamed, maxPoints, mode, subplots: subplotGroupsOf(info), home: streamed.envelope.data });
                lazyTotal = index.rowCount;
                if (!quiet) {
                    cliInfoLog(
                        'plot',
                        `lazy envelope: ${streamed.rows.length.toLocaleString()} of ` +
                        `${index.rowCount.toLocaleString()} points (plot-series/)`
                    );
                }
            }
        } catch (err) {
            info = undefined;
            lazyTotal = 0;
            fs.rmSync(path.join(outDir, 'plot-series'), { recursive: true, force: true });
            const reason = err instanceof Error ? err.message : String(err);
            if (!quiet) {
                cliInfoLog('plot', `index skipped (${reason}); loading the file`);
            }
        } finally {
            index?.close();
        }
    }
    if (!lazyTotal) {
        // A folder re-used from an earlier lazy emit must not advertise stale zoom data.
        fs.rmSync(path.join(outDir, 'plot-series'), { recursive: true, force: true });
    }

    if (!info) {
        info = PlotSettings.isOverlay(settings)
        ? await createOverlayPlotInfo(settings, filePath => {
            const abs = path.resolve(filePath);
            if (!quiet) {
                cliInfoLog('plot', `loading ${path.basename(abs)}${formatCliSizeSuffix(abs)}…`);
            }
            return {
                allowPrompt: false,
                onProgress: cliParseProgressForFile('plot', abs, quiet)
            };
        })
        : await (async () => {
            const fileData = await loadPlotFileData(files[0], settings, quiet);
            if (!quiet) {
                cliInfoLog('plot', 'building chart…');
            }
            return createPlotInfo(
                files[0],
                settings,
                userSettings.enumerateStrings,
                fileData,
                { allowPrompt: false },
                true
            );
        })();
    }

    // Fail loudly (non-zero exit) when the requested columns produced no valid plot
    // data — e.g. a nonexistent --x/--y. validateData logs the specific reason; the
    // IDE tolerates partial data, but the CLI must not write a broken plot and exit 0.
    if (info && Array.isArray(info.data) && !validateData(files[0] ?? 'plot', info.data)) {
        throw new Error(
            'No valid plot data for the requested columns — check the --x / --y column names ' +
                `against the file headers (${path.basename(files[0] ?? 'input')}).`
        );
    }

    const media = mediaDir(opts.extensionRoot);
    copyDirContents(media, outDir, PLOT_MEDIA_ROOT);
    copyDirContents(path.join(media, 'lib'), path.join(outDir, 'lib'), PLOT_MEDIA_LIB);

    let html = fs.readFileSync(path.join(media, 'chart.html'), 'utf8');
    html = html.replace(/\{\{MEDIA_URI\}\}/g, '.');
    // Mark offline CLI shell so chart.html can hide host-only toolbar actions.
    html = html.replace(/<body(\s[^>]*)?>/i, '<body class="vsplotter-cli"$1>');
    if (opts.title) {
        html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(opts.title)}</title>`);
    }

    const payload = serializePlotInfoForCli(info);
    if (userSettings.csvDelimiter && userSettings.csvDelimiter !== 'auto') {
        payload.csvDelimiter = userSettings.csvDelimiter;
    }
    if (lazyTotal > 0) {
        payload.downsampled = true;
        payload.totalPoints = lazyTotal;
        payload.drawnPoints = Array.isArray(payload.data) && payload.data[0]
            ? (payload.data[0] as unknown[]).length
            : payload.drawnPoints;
        payload.hostViewportDecimate = true;
        payload.lazyPlot = {
            enabled: true,
            chunkBase: './plot-series/',
            totalPoints: lazyTotal,
            sourcePath: files[0]
        };
    } else if (maxPoints > 0) {
        if (!quiet) {
            cliInfoLog('plot', 'applying point budget…');
        }
        const ds = applyPlotPointBudget(
            {
                data: payload.data,
                subplots: info.subplots
            },
            maxPoints,
            mode
        );
        payload.data = ds.data;
        payload.subplots = ds.subplots;
        payload.downsampled = ds.downsampled;
        payload.totalPoints = ds.totalPoints;
        payload.drawnPoints = ds.drawnPoints;
        if (ds.downsampled && !quiet) {
            cliInfoLog(
                'plot',
                `embedding ${ds.drawnPoints.toLocaleString()} of ` +
                `${ds.totalPoints.toLocaleString()} points per series` +
                (opts.maxPoints !== undefined ? ' (--max-points)' : ' (plot.maxRenderPoints)')
            );
        }
    }

    const stringifyCtx = {
        what: `Plot payload for ${files.map(f => path.basename(f)).join(', ')}`,
        rowCount: info.rowCount,
        remedyFlag: '--max-points'
    };
    if (!quiet) {
        cliInfoLog('plot', 'writing output…');
    }
    const shellHtml = html;
    html = withStringCapContext(stringifyCtx, () => {
        const payloadJson = escapeJsonForScript(stringifyForEmit(payload, stringifyCtx));
        const boot = `
<script src="./cli-webview-boot.js"></script>
<script>
window.__VSPLOTTER_CLI_PAYLOAD__ = ${payloadJson};
window.__VSPLOTTER_CLI_KIND__ = 'plot';
</script>
`;
        // Inject boot before first chart script so acquireVsCodeApi exists.
        let out = shellHtml.replace(
            '<script src="./computed-column-presets.js"></script>',
            `${boot}\n    <script src="./computed-column-presets.js"></script>`
        );
        // chart.html uses {{MEDIA_URI}} which we already replaced with .
        if (!out.includes('cli-webview-boot.js')) {
            out = out.replace(
                '<script src="./computed-column-presets.js"></script>',
                `${boot}\n    <script src="./computed-column-presets.js"></script>`
            );
        }
        // After MEDIA_URI → ., scripts look like src="./computed-column-presets.js" — good.
        // Original was {{MEDIA_URI}}/computed… → ./computed…
        if (!out.includes('__VSPLOTTER_CLI_PAYLOAD__')) {
            // Fallback: prepend into <head>
            out = out.replace('<head>', `<head>\n${boot}`);
        }
        return out;
    });

    const indexPath = path.join(outDir, 'index.html');
    fs.writeFileSync(indexPath, html, 'utf8');
    fs.writeFileSync(path.join(outDir, 'plot-info.json'), stringifySidecar(payload, stringifyCtx), 'utf8');
    copyFile(path.join(media, 'cli-webview-boot.js'), path.join(outDir, 'cli-webview-boot.js'));
    return indexPath;
}

function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
