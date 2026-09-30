import * as fs from 'fs';
import * as path from 'path';
import { buildCsvRowIndex, isCsvLikePath, readCsvRowBlock } from '../csvRowIndex';
import { fileSizeMb } from '../lazyGridHost';
import {
    applyColumnTypesToPlotFileData,
    buildGridStatisticsPresentation,
    computeColumnStatistics,
    GridInfo,
    GridSettings,
    mergeGridUserOptions,
    parseFile,
    parseGridSettingsFile,
    UserSettings
} from '../vsplotter';
import { truncatePlotFileData } from './buildDashPlot';
import { cliInfoLog, cliParseProgressForFile, cliParseUsesProgress, createCliCountProgressReporter, formatCliSizeSuffix } from './cliLog';
import { copyDirContents, copyFile, ensureDir, mediaDir } from './paths';
import {
    escapeJsonForScript,
    serializeGridInfoForCli,
    stringifyForEmit,
    stringifySidecar,
    withStringCapContext
} from './serialize';

export type EmitGridOptions = {
    extensionRoot: string;
    file: string;
    outDir: string;
    settingsJson?: string;
    title?: string;
    /** Cap embedded rows (0 / undefined = all rows). See docs/large-files.md. */
    maxRows?: number;
    /** Suppress the truncation notice when stdout belongs to another consumer. */
    quiet?: boolean;
};

const GRID_MEDIA_ROOT = [
    'darktheme.css',
    'computed-column-editor.css',
    'computed-column-editor.js',
    'computed-column-presets.js',
    'plot-axis-format.js',
    'plot-scale-range.js',
    'plot-standalone.js',
    'cli-webview-boot.js',
    'csv-export.js'
];

const GRID_MEDIA_LIB = [
    'uPlot.min.css',
    'uPlot.iife.min.js',
    'ag-grid-community.min.js',
    'codicon.css',
    'codicon.ttf'
];

const LAZY_CHUNK_ROWS = 5000;

function writeHtmlPayload(
    html: string,
    payload: Record<string, unknown>,
    stringifyCtx: { what: string; rowCount?: number; remedyFlag?: string }
): string {
    return withStringCapContext(stringifyCtx, () => {
        const payloadJson = escapeJsonForScript(stringifyForEmit(payload, stringifyCtx));
        const boot = `
<script src="./cli-webview-boot.js"></script>
<script>
window.__VSPLOTTER_CLI_PAYLOAD__ = ${payloadJson};
window.__VSPLOTTER_CLI_KIND__ = 'grid';
</script>
`;
        return html.replace(
            '<script src="./computed-column-presets.js"></script>',
            `${boot}\n    <script src="./computed-column-presets.js"></script>`
        );
    });
}

function applyGridTitle(html: string, title?: string): string {
    if (!title) {
        return html;
    }
    if (html.includes('<title>')) {
        return html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`);
    }
    return html.replace('<head>', `<head>\n    <title>${escapeHtml(title)}</title>`);
}

function shouldEmitLazySidecar(file: string, userSettings: UserSettings, maxRows?: number): boolean {
    // Any explicit --max-rows (including 0 = embed everything) stays on the inline path.
    if (maxRows !== undefined) {
        return false;
    }
    if (!isCsvLikePath(file)) {
        return false;
    }
    const threshold = userSettings.lazyGridThresholdMb;
    return threshold <= 0 || fileSizeMb(file) >= threshold;
}

async function emitLazySidecarGrid(
    opts: EmitGridOptions,
    userSettings: UserSettings,
    gridSettings: GridSettings | undefined
): Promise<string> {
    const file = path.resolve(opts.file);
    const columnsToInclude = gridSettings?.getColumnsToInclude();
    const delim =
        userSettings.csvDelimiter && userSettings.csvDelimiter !== 'auto'
            ? userSettings.csvDelimiter
            : undefined;
    const log = !opts.quiet;
    if (log) {
        cliInfoLog(
            'grid',
            `indexing ${path.basename(file)}${formatCliSizeSuffix(file)}…`
        );
    }
    const index = buildCsvRowIndex(file, { delimiter: delim });
    try {
        const gridOptions = {
            ...userSettings.gridOptions,
            ...(gridSettings?.gridOptions || {})
        };
        const userOptions = mergeGridUserOptions(
            userSettings.gridUserOptions,
            gridSettings?.userOptions
        );
        const outDir = path.resolve(opts.outDir);
        ensureDir(outDir);
        const chunkDir = path.join(outDir, 'grid-chunks');
        ensureDir(chunkDir);
        const chunkCount = Math.ceil(index.rowCount / LAZY_CHUNK_ROWS);
        if (log) {
            cliInfoLog(
                'grid',
                `indexed ${index.rowCount.toLocaleString()} rows, writing ` +
                `${chunkCount.toLocaleString()} chunk(s)…`
            );
        }
        const progress = log
            ? createCliCountProgressReporter(
                'grid',
                (done, total, pct) =>
                    `writing chunks: ${pct}% (${done.toLocaleString()}/${total.toLocaleString()})`,
                chunkCount
            )
            : undefined;
        progress?.update(0);
        for (let c = 0; c < chunkCount; c++) {
            const start = c * LAZY_CHUNK_ROWS;
            const rows = readCsvRowBlock(index, start, LAZY_CHUNK_ROWS, {
                convertNumericColumns: true,
                columnsToInclude
            });
            const name = String(c).padStart(4, '0') + '.json';
            fs.writeFileSync(path.join(chunkDir, name), JSON.stringify(rows), 'utf8');
            progress?.update(c + 1);
        }
        progress?.finish();
        const media = mediaDir(opts.extensionRoot);
        copyDirContents(media, outDir, GRID_MEDIA_ROOT);
        copyDirContents(path.join(media, 'lib'), path.join(outDir, 'lib'), GRID_MEDIA_LIB);

        let html = fs.readFileSync(path.join(media, 'grid.html'), 'utf8');
        html = applyGridTitle(html, opts.title);
        const payload: Record<string, unknown> = {
            data: {
                headers: index.headers,
                rowData: [],
                columnTypes: index.columnTypes
            },
            gridOptions,
            userOptions,
            filename: file,
            rowCount: index.rowCount,
            userSettings: {
                gridOptions: userSettings.gridOptions,
                gridUserOptions: userSettings.gridUserOptions
            },
            liveRefreshEnabled: false,
            totalRows: index.rowCount,
            truncated: false,
            lazyGrid: {
                enabled: true,
                blockSize: userSettings.lazyGridBlockSize || 100,
                totalRows: index.rowCount,
                chunkBase: './grid-chunks/',
                chunkSize: LAZY_CHUNK_ROWS,
                sourcePath: file
            }
        };
        if (delim) {
            payload.csvDelimiter = delim;
        }
        const stringifyCtx = {
            what: `Grid sidecar index for ${path.basename(file)}`,
            rowCount: index.rowCount,
            remedyFlag: '--max-rows'
        };
        html = writeHtmlPayload(html, payload, stringifyCtx);
        const indexPath = path.join(outDir, 'index.html');
        fs.writeFileSync(indexPath, html, 'utf8');
        fs.writeFileSync(path.join(outDir, 'grid-info.json'), stringifySidecar(payload, stringifyCtx), 'utf8');
        copyFile(path.join(media, 'cli-webview-boot.js'), path.join(outDir, 'cli-webview-boot.js'));
        if (!opts.quiet) {
            cliInfoLog(
                'grid',
                `lazy sidecar: ${index.rowCount.toLocaleString()} rows in ${chunkCount} chunk(s)`
            );
            cliInfoLog('grid', `Plot Selected: vsplotter serve ${opts.outDir}`);
        }
        return indexPath;
    } finally {
        index.close();
    }
}

export async function emitGrid(opts: EmitGridOptions): Promise<string> {
    const file = path.resolve(opts.file);
    if (!fs.existsSync(file)) {
        throw new Error(`Input file not found: ${file}`);
    }

    const userSettings = new UserSettings();
    let gridSettings: GridSettings | undefined;
    if (opts.settingsJson) {
        const parsed = await parseGridSettingsFile(path.resolve(opts.settingsJson));
        gridSettings = new GridSettings(parsed.gridOptions, parsed.userOptions, opts.title);
    }

    if (shouldEmitLazySidecar(file, userSettings, opts.maxRows)) {
        return emitLazySidecarGrid(opts, userSettings, gridSettings);
    }

    const columnsToInclude = gridSettings?.getColumnsToInclude();
    const log = !opts.quiet;
    if (log) {
        cliInfoLog(
            'grid',
            `loading ${path.basename(file)}${formatCliSizeSuffix(file)}…`
        );
    }
    const parsed = await parseFile(file, {
        convertNumericColumns: true,
        allowPrompt: false,
        columnsToInclude,
        onProgress: cliParseProgressForFile('grid', file, opts.quiet)
    });
    if (log && !cliParseUsesProgress(file)) {
        cliInfoLog('grid', `${path.basename(file)}: ${parsed.rowData.length.toLocaleString()} rows`);
    }

    const totalRows = parsed.rowData.length;
    const explicitMax = opts.maxRows !== undefined;
    const settingsCap = userSettings.maxClientSideRows;
    // Refuse-with-opt-in: without an explicit --max-rows, refuse to embed tables
    // larger than vsplotter.largeFiles.maxClientSideRows (same ceiling as the IDE).
    if (!explicitMax && settingsCap > 0 && totalRows > settingsCap) {
        throw new Error(
            `File has ${totalRows.toLocaleString()} rows, which exceeds ` +
            `vsplotter.largeFiles.maxClientSideRows (${settingsCap.toLocaleString()}). ` +
            `Pass --max-rows N to embed a preview, or --max-rows 0 to embed everything ` +
            `(may hit the ~512 MB JavaScript string cap; see docs/large-files.md).`
        );
    }
    const maxRows = opts.maxRows && opts.maxRows > 0 ? opts.maxRows : 0;
    const fileData = truncatePlotFileData(parsed, maxRows);
    const truncated = fileData.rowData.length < totalRows;
    if (truncated && !opts.quiet) {
        cliInfoLog(
            'grid',
            `embedding first ${fileData.rowData.length.toLocaleString()} of ` +
            `${totalRows.toLocaleString()} rows (--max-rows)`
        );
    }

    const gridOptions = {
        ...userSettings.gridOptions,
        ...(gridSettings?.gridOptions || {})
    };
    const userOptions = mergeGridUserOptions(
        userSettings.gridUserOptions,
        gridSettings?.userOptions
    );
    applyColumnTypesToPlotFileData(fileData, userOptions.columnTypes, true);

    const gridInfo: GridInfo = {
        data: fileData,
        gridOptions,
        userOptions,
        filename: file,
        rowCount: fileData.rowData.length
    };

    let statistics: unknown;
    if (userSettings.computeColumnStatistics) {
        const stats = computeColumnStatistics(fileData);
        statistics = buildGridStatisticsPresentation(fileData, stats, gridOptions);
    }

    const outDir = path.resolve(opts.outDir);
    ensureDir(outDir);
    const media = mediaDir(opts.extensionRoot);
    copyDirContents(media, outDir, GRID_MEDIA_ROOT);
    copyDirContents(path.join(media, 'lib'), path.join(outDir, 'lib'), GRID_MEDIA_LIB);

    let html = fs.readFileSync(path.join(media, 'grid.html'), 'utf8');
    if (opts.title) {
        if (html.includes('<title>')) {
            html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(opts.title)}</title>`);
        } else {
            html = html.replace('<head>', `<head>\n    <title>${escapeHtml(opts.title)}</title>`);
        }
    }

    const payload: Record<string, unknown> = {
        ...serializeGridInfoForCli(gridInfo),
        userSettings: {
            gridOptions: userSettings.gridOptions,
            gridUserOptions: userSettings.gridUserOptions
        },
        statistics,
        liveRefreshEnabled: false,
        totalRows,
        truncated
    };
    if (userSettings.csvDelimiter && userSettings.csvDelimiter !== 'auto') {
        payload.csvDelimiter = userSettings.csvDelimiter;
    }
    const stringifyCtx = {
        what: `Grid payload for ${path.basename(file)}`,
        rowCount: fileData.rowData.length,
        remedyFlag: '--max-rows'
    };
    if (log) {
        cliInfoLog('grid', 'writing output…');
    }
    const shellHtml = html;
    html = withStringCapContext(stringifyCtx, () => {
        const payloadJson = escapeJsonForScript(stringifyForEmit(payload, stringifyCtx));
        const boot = `
<script src="./cli-webview-boot.js"></script>
<script>
window.__VSPLOTTER_CLI_PAYLOAD__ = ${payloadJson};
window.__VSPLOTTER_CLI_KIND__ = 'grid';
</script>
`;
        return shellHtml.replace(
            '<script src="./computed-column-presets.js"></script>',
            `${boot}\n    <script src="./computed-column-presets.js"></script>`
        );
    });

    const indexPath = path.join(outDir, 'index.html');
    fs.writeFileSync(indexPath, html, 'utf8');
    fs.writeFileSync(path.join(outDir, 'grid-info.json'), stringifySidecar(payload, stringifyCtx), 'utf8');
    copyFile(path.join(media, 'cli-webview-boot.js'), path.join(outDir, 'cli-webview-boot.js'));
    return indexPath;
}

function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
