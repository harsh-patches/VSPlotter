import * as fs from 'fs';
import * as path from 'path';
import {
    extractAndResolveHtmlIncludes,
    paramDefaults
} from '../dashboard';
import { buildDashboardColumnPlan } from '../dashboardParseColumns';
import { isCsvLikePath } from '../csvRowIndex';
import { fileSizeMb } from '../lazyGridHost';
import {
    materializePlotFileRowRange,
    parseFile,
    plotFileRowCount,
    UserSettings,
    type PlotFileData
} from '../vsplotter';
import {
    buildCliDashPlotCache,
    collectCliDashGridFiles
} from './buildDashPlot';
import {
    buildCliTablesBundle,
    plotFileDataToCliPayload,
    type CliTablePayload
} from './cliTables';
import { copyDirContents, copyFile, ensureDir, mediaDir } from './paths';
import {
    resolveCliDashboardFiles,
    type ResolvedCliDashboard
} from './resolveDash';
import { cliInfoLog, cliParseUsesProgress, createCliParseProgressReporter } from './cliLog';
import {
    escapeJsonForScript,
    stringifyForEmit,
    stringifySidecar,
    withStringCapContext
} from './serialize';

export type EmitDashOptions = {
    extensionRoot: string;
    resolved: ResolvedCliDashboard;
    outDir: string;
    fileOverrides?: string[];
    title?: string;
    /** Copy source CSVs into outDir/data (opt-in; unused by offline runtime). */
    copySource?: boolean;
    /** Cap embedded table rows (default: UserSettings.dashboardMaxTableRows). */
    maxTableRows?: number;
    /** Cap plot points per series (default: UserSettings.dashboardMaxPlotPoints). */
    maxPlotPoints?: number;
    /**
     * Optional shared parse cache (abs path → PlotFileData). When provided (e.g. after
     * --check), avoids re-parsing the same files for emit.
     */
    parseCache?: Map<string, PlotFileData>;
    /** When true, do not throw on basename collisions — warn via returned meta. */
    allowBasenameCollision?: boolean;
    /** Suppress progress lines (e.g. when stdout carries `--json`). */
    quiet?: boolean;
};

export type EmitDashResult = {
    indexPath: string;
    basenameCollisions: string[];
    truncatedFiles: string[];
    lazyGridFiles?: string[];
};

export type CliDashLazyGridMeta = {
    enabled: true;
    blockSize: number;
    totalRows: number;
    chunkBase: string;
    chunkSize: number;
    headers: string[];
    columnTypes?: PlotFileData['columnTypes'];
};

const DASH_GRID_CHUNK_ROWS = 5000;

function shouldEmitDashGridSidecar(
    file: string,
    userSettings: UserSettings,
    explicitMaxRows?: number
): boolean {
    if (explicitMaxRows !== undefined) {
        return false;
    }
    if (!isCsvLikePath(file)) {
        return false;
    }
    const threshold = userSettings.lazyGridThresholdMb;
    return threshold <= 0 || fileSizeMb(file) >= threshold;
}

function writeDashGridChunks(
    outDir: string,
    id: string,
    data: PlotFileData,
    userSettings: UserSettings
): CliDashLazyGridMeta {
    const chunkDir = path.join(outDir, 'dash-chunks', id);
    ensureDir(chunkDir);
    const totalRows = plotFileRowCount(data);
    const chunkCount = Math.max(1, Math.ceil(totalRows / DASH_GRID_CHUNK_ROWS));
    for (let c = 0; c < chunkCount; c++) {
        const start = c * DASH_GRID_CHUNK_ROWS;
        const rows = materializePlotFileRowRange(data, start, DASH_GRID_CHUNK_ROWS);
        const name = String(c).padStart(4, '0') + '.json';
        fs.writeFileSync(path.join(chunkDir, name), JSON.stringify(rows), 'utf8');
    }
    return {
        enabled: true,
        blockSize: Math.max(10, userSettings.lazyGridBlockSize || 100),
        totalRows,
        chunkBase: `./dash-chunks/${id}/`,
        chunkSize: DASH_GRID_CHUNK_ROWS,
        headers: data.headers.slice(),
        columnTypes: data.columnTypes
    };
}

const DASH_MEDIA_ROOT = [
    'darktheme.css',
    'dashboard-print.css',
    'dashboard-print-dark.css',
    'dashboard.js',
    'dashboard-analysis.js',
    'dashboard-hook-realm.js',
    'plot-decor.js',
    'plot-axis-format.js',
    'export-uplot.js',
    'cli-webview-boot.js',
    'cli-dashboard-provider.js'
];

const DASH_MEDIA_LIB = [
    'uPlot.min.css',
    'uPlot.iife.min.js',
    'ag-grid-community.min.js',
    'codicon.css',
    'codicon.ttf'
];

/**
 * Emit an offline dashboard folder: dashboard shell + embedded CSV tables + local RPC provider.
 * Supports HTML templates and JSON `__dashboards__` widget defs.
 */
export async function emitDashboard(opts: EmitDashOptions): Promise<string> {
    const result = await emitDashboardDetailed(opts);
    return result.indexPath;
}

export async function emitDashboardDetailed(opts: EmitDashOptions): Promise<EmitDashResult> {
    const { resolved } = opts;
    const def = resolved.def;

    if (def.hook && !def.html && !(def.widgets && def.widgets.length)) {
        throw new Error(
            `Dashboard "${def.name}" is hook-only; CLI offline emit supports HTML and JSON widgets. ` +
                `Open it in VS Code, or add widgets/html for CLI export.`
        );
    }

    const files = resolveCliDashboardFiles(def, opts.extensionRoot, opts.fileOverrides);
    if (files.length === 0) {
        throw new Error(
            'Dashboard has no files to embed. Pass --files a.csv b.csv, set files in the def, ' +
                'or use a match pattern that hits CSVs under the cwd / extension media/data.'
        );
    }
    for (const f of files) {
        if (!fs.existsSync(f)) {
            throw new Error(`Dashboard source not found: ${f}`);
        }
    }

    const defWithFiles = {
        ...def,
        title: opts.title || def.title,
        files
    };

    const maxTableRows =
        opts.maxTableRows ?? new UserSettings().dashboardMaxTableRows ?? 100000;
    const parseCache = opts.parseCache || new Map<string, PlotFileData>();
    const byAbs = new Map<string, CliTablePayload>();
    const truncatedFiles: string[] = [];
    const columnPlan = buildDashboardColumnPlan(def, files);
    const quiet = opts.quiet === true;
    const fileTotal = files.length;

    for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const abs = path.resolve(f);
        let data = parseCache.get(abs);
        if (!data) {
            const label = path.basename(f);
            const columnsToInclude = columnPlan.get(f) ?? columnPlan.get(abs);
            const useProgress = cliParseUsesProgress(f);
            if (!quiet) {
                const prefix =
                    fileTotal > 1 ? `${i + 1}/${fileTotal}: ` : '';
                cliInfoLog('dash', `loading ${prefix}${label}…`);
            }
            data = await parseFile(f, {
                convertNumericColumns: true,
                allowPrompt: false,
                columnsToInclude,
                storeColumnar: true,
                onProgress: !quiet && useProgress
                    ? createCliParseProgressReporter(label)
                    : undefined
            });
            parseCache.set(abs, data);
            if (!quiet && !useProgress) {
                cliInfoLog('dash', `${label}: ${plotFileRowCount(data)} rows`);
            }
        }
        const payload = plotFileDataToCliPayload(data, maxTableRows);
        if (payload.truncated) {
            truncatedFiles.push(abs);
        }
        byAbs.set(abs, payload);
    }

    const { bundle, basenameCollisions } = buildCliTablesBundle(files, byAbs);
    if (basenameCollisions.length && !opts.allowBasenameCollision) {
        console.warn(
            `[vsplotter] Warning: duplicate basenames (${basenameCollisions.join(', ')}); ` +
                `basename aliases omitted — use absolute paths in widget source.`
        );
    }
    const title = opts.title || defWithFiles.title || defWithFiles.name;
    const paramValues = paramDefaults(defWithFiles.params);

    let htmlBody = resolved.htmlBody || '';
    let htmlIncludes: Record<string, unknown[]> | undefined;
    if (htmlBody && /<vsp-include\b/i.test(htmlBody)) {
        const extracted = extractAndResolveHtmlIncludes(
            htmlBody,
            resolved.catalog,
            resolved.searchRoots
        );
        if (extracted.errors.length > 0) {
            throw new Error(
                'Dashboard HTML include failed:\n' + extracted.errors.join('\n')
            );
        }
        htmlBody = extracted.body;
        htmlIncludes = extracted.htmlIncludes;
    }

    const userSettings = new UserSettings();
    const maxPlotPoints =
        opts.maxPlotPoints ?? (userSettings.dashboardMaxPlotPoints || 50000);

    // Full tables for plot building (decimated later via maxPlotPoints / minmax).
    const plotByAbs = new Map<string, PlotFileData>();
    for (const f of files) {
        const abs = path.resolve(f);
        const full = parseCache.get(abs);
        if (full) {
            plotByAbs.set(abs, full);
        }
    }

    if (!quiet) {
        cliInfoLog('dash', 'prebuilding plot widgets…');
    }
    const plotCache = await buildCliDashPlotCache({
        def: defWithFiles,
        files,
        byAbs: plotByAbs,
        htmlBody: htmlBody || undefined,
        htmlIncludes,
        maxPlotPoints
    });
    if (!quiet) {
        const n = Object.keys(plotCache).length;
        cliInfoLog('dash', n ? `plot cache ready (${n} chart${n === 1 ? '' : 's'})` : 'no plot widgets to prebuild');
    }

    const lazyGrids: Record<string, CliDashLazyGridMeta> = {};
    const lazyGridFiles: string[] = [];
    const dashPayload = {
        name: defWithFiles.name,
        title,
        mode: defWithFiles.mode || 'per-file',
        layout: defWithFiles.layout,
        columns: defWithFiles.columns,
        x: defWithFiles.x,
        files,
        widgets: defWithFiles.widgets,
        html: htmlBody || undefined,
        htmlPath: resolved.htmlPath,
        htmlIncludes,
        hook: undefined,
        hookPath: undefined,
        report: defWithFiles.report,
        baseline: defWithFiles.baseline,
        baselineFile: undefined,
        params: defWithFiles.params,
        paramValues,
        workspaceTrusted: true,
        maxPlotPoints,
        liveRefreshEnabled: false,
        enumLegendShowIndex: true,
        interactiveExportSizeThresholdBytes: 8 * 1024 * 1024,
        toc: defWithFiles.toc,
        lazyGrids
    };

    const outDir = path.resolve(opts.outDir);
    ensureDir(outDir);
    const media = mediaDir(opts.extensionRoot);
    copyDirContents(media, outDir, DASH_MEDIA_ROOT);
    copyDirContents(path.join(media, 'lib'), path.join(outDir, 'lib'), DASH_MEDIA_LIB);

    if (opts.copySource) {
        const dataDir = path.join(outDir, 'data');
        ensureDir(dataDir);
        for (const f of files) {
            copyFile(f, path.join(dataDir, path.basename(f)));
        }
    }

    const gridFiles = collectCliDashGridFiles(defWithFiles, files, htmlBody, htmlIncludes);
    const usedLazyBasenames = new Set<string>();
    let lazyId = 0;
    for (const f of gridFiles) {
        const abs = path.resolve(f);
        if (!shouldEmitDashGridSidecar(f, userSettings, opts.maxTableRows)) {
            continue;
        }
        const data = parseCache.get(abs);
        if (!data) {
            continue;
        }
        const id = String(lazyId++).padStart(4, '0');
        const meta = writeDashGridChunks(outDir, id, data, userSettings);
        lazyGrids[abs] = meta;
        lazyGridFiles.push(abs);
        const base = path.basename(abs);
        if (!usedLazyBasenames.has(base)) {
            usedLazyBasenames.add(base);
            lazyGrids[base] = meta;
        }
        if (!quiet) {
            const chunks = Math.max(1, Math.ceil(meta.totalRows / DASH_GRID_CHUNK_ROWS));
            cliInfoLog(
                'dash',
                `lazy grid ${base}: ${meta.totalRows.toLocaleString()} rows in ${chunks} chunk(s)`
            );
        }
    }

    let shell = fs.readFileSync(path.join(media, 'dashboard.html'), 'utf8');
    shell = shell.replace(/\{\{MEDIA_URI\}\}/g, '.');
    shell = shell.replace(/<body(\s[^>]*)?>/i, '<body class="vsplotter-cli"$1>');
    shell = shell.replace(
        /<meta http-equiv="Content-Security-Policy"[^>]*>/i,
        '<meta http-equiv="Content-Security-Policy" content="default-src \'self\' \'unsafe-inline\' \'unsafe-eval\' data: blob:;">'
    );
    shell = shell.replace(/\{\{CSP_SOURCE\}\}/g, "'self'");
    if (title) {
        if (/<title>/.test(shell)) {
            shell = shell.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`);
        } else {
            shell = shell.replace('<head>', `<head>\n    <title>${escapeHtml(title)}</title>`);
        }
    }

    if (!quiet) {
        cliInfoLog('dash', 'embedding tables and writing output…');
    }
    const rowCount = Object.values(bundle.payloads).reduce((n, p) => n + p.rowCount, 0);
    const remedyFlag = '--max-rows';
    const emitCtx = { what: `Dashboard "${defWithFiles.name}"`, rowCount, remedyFlag };
    const shellHtml = shell;
    shell = withStringCapContext(emitCtx, () => {
        const tablesJson = escapeJsonForScript(
            stringifyForEmit(bundle, { what: `Dashboard tables for "${defWithFiles.name}"`, rowCount, remedyFlag })
        );
        const payloadJson = escapeJsonForScript(
            stringifyForEmit(dashPayload, { what: `Dashboard payload for "${defWithFiles.name}"`, remedyFlag })
        );
        const plotCacheJson = escapeJsonForScript(
            stringifyForEmit(plotCache, { what: `Dashboard plot cache for "${defWithFiles.name}"`, remedyFlag: '--max-points' })
        );
        const boot = `
<script src="./cli-webview-boot.js"></script>
<script src="./cli-dashboard-provider.js"></script>
<script>
window.__VSPLOTTER_CLI_TABLES__ = ${tablesJson};
window.__VSPLOTTER_CLI_PAYLOAD__ = ${payloadJson};
window.__VSPLOTTER_CLI_PLOT_CACHE__ = ${plotCacheJson};
window.__VSPLOTTER_CLI_KIND__ = 'dashboard';
</script>
`;
        return shellHtml.replace(
            '<script src="./lib/ag-grid-community.min.js"></script>',
            `${boot}\n    <script src="./lib/ag-grid-community.min.js"></script>`
        );
    });

    const indexPath = path.join(outDir, 'index.html');
    fs.writeFileSync(indexPath, shell, 'utf8');
    fs.writeFileSync(
        path.join(outDir, 'dashboard-payload.json'),
        stringifySidecar(dashPayload, { what: `Dashboard payload for "${defWithFiles.name}"`, remedyFlag }),
        'utf8'
    );
    return { indexPath, basenameCollisions, truncatedFiles, lazyGridFiles };
}

function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
