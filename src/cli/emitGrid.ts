import * as fs from 'fs';
import * as path from 'path';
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
import { copyDirContents, copyFile, ensureDir, mediaDir } from './paths';
import { escapeJsonForScript, serializeGridInfoForCli } from './serialize';

export type EmitGridOptions = {
    extensionRoot: string;
    file: string;
    outDir: string;
    settingsJson?: string;
    title?: string;
};

const GRID_MEDIA_ROOT = [
    'darktheme.css',
    'computed-column-editor.css',
    'computed-column-editor.js',
    'computed-column-presets.js',
    'plot-standalone.js',
    'cli-webview-boot.js'
];

const GRID_MEDIA_LIB = [
    'uPlot.min.css',
    'uPlot.iife.min.js',
    'ag-grid-community.min.js',
    'codicon.css',
    'codicon.ttf'
];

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

    const columnsToInclude = gridSettings?.getColumnsToInclude();
    const fileData = await parseFile(file, {
        convertNumericColumns: true,
        allowPrompt: false,
        columnsToInclude
    });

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

    const payload = {
        ...serializeGridInfoForCli(gridInfo),
        userSettings: {
            gridOptions: userSettings.gridOptions,
            gridUserOptions: userSettings.gridUserOptions
        },
        statistics,
        liveRefreshEnabled: false
    };
    const payloadJson = escapeJsonForScript(JSON.stringify(payload));
    const boot = `
<script src="./cli-webview-boot.js"></script>
<script>
window.__VSPLOTTER_CLI_PAYLOAD__ = ${payloadJson};
window.__VSPLOTTER_CLI_KIND__ = 'grid';
</script>
`;
    html = html.replace(
        '<script src="./computed-column-presets.js"></script>',
        `${boot}\n    <script src="./computed-column-presets.js"></script>`
    );

    const indexPath = path.join(outDir, 'index.html');
    fs.writeFileSync(indexPath, html, 'utf8');
    fs.writeFileSync(path.join(outDir, 'grid-info.json'), JSON.stringify(payload, null, 2), 'utf8');
    copyFile(path.join(media, 'cli-webview-boot.js'), path.join(outDir, 'cli-webview-boot.js'));
    return indexPath;
}

function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
