import * as fs from 'fs';
import * as path from 'path';
import {
    createOverlayPlotInfo,
    createPlotInfo,
    PlotSettings,
    UserSettings
} from '../vsplotter';
import { copyDirContents, copyFile, ensureDir, mediaDir } from './paths';
import { escapeJsonForScript, serializePlotInfoForCli } from './serialize';

export type EmitPlotOptions = {
    extensionRoot: string;
    files: string[];
    x: string;
    y: string[];
    outDir: string;
    settingsJson?: string;
    title?: string;
};

const PLOT_MEDIA_ROOT = [
    'darktheme.css',
    'computed-column-editor.css',
    'computed-column-editor.js',
    'computed-column-presets.js',
    'print-uplot-theme.js',
    'cli-webview-boot.js'
];

const PLOT_MEDIA_LIB = [
    'uPlot.min.css',
    'uPlot.iife.min.js',
    'codicon.css',
    'codicon.ttf'
];

export async function emitPlot(opts: EmitPlotOptions): Promise<string> {
    const files = opts.files.map(f => path.resolve(f));
    for (const f of files) {
        if (!fs.existsSync(f)) {
            throw new Error(`Input file not found: ${f}`);
        }
    }

    let settings: PlotSettings;
    if (opts.settingsJson) {
        const raw = JSON.parse(fs.readFileSync(path.resolve(opts.settingsJson), 'utf8'));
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

    const userSettings = new UserSettings();
    const info =
        PlotSettings.isOverlay(settings)
            ? await createOverlayPlotInfo(settings, { allowPrompt: false })
            : await createPlotInfo(
                  files[0],
                  settings,
                  userSettings.enumerateStrings,
                  undefined,
                  { allowPrompt: false },
                  true
              );

    const outDir = path.resolve(opts.outDir);
    ensureDir(outDir);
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
    const payloadJson = escapeJsonForScript(JSON.stringify(payload));
    const boot = `
<script src="./cli-webview-boot.js"></script>
<script>
window.__VSPLOTTER_CLI_PAYLOAD__ = ${payloadJson};
window.__VSPLOTTER_CLI_KIND__ = 'plot';
</script>
`;
    // Inject boot before first chart script so acquireVsCodeApi exists.
    html = html.replace(
        '<script src="./computed-column-presets.js"></script>',
        `${boot}\n    <script src="./computed-column-presets.js"></script>`
    );
    // chart.html uses {{MEDIA_URI}} which we already replaced with .
    if (!html.includes('cli-webview-boot.js')) {
        html = html.replace(
            '<script src="./computed-column-presets.js"></script>',
            `${boot}\n    <script src="./computed-column-presets.js"></script>`
        );
    }
    // After MEDIA_URI → ., scripts look like src="./computed-column-presets.js" — good.
    // Original was {{MEDIA_URI}}/computed… → ./computed…
    if (!html.includes('__VSPLOTTER_CLI_PAYLOAD__')) {
        // Fallback: prepend into <head>
        html = html.replace('<head>', `<head>\n${boot}`);
    }

    const indexPath = path.join(outDir, 'index.html');
    fs.writeFileSync(indexPath, html, 'utf8');
    fs.writeFileSync(path.join(outDir, 'plot-info.json'), JSON.stringify(payload, null, 2), 'utf8');
    copyFile(path.join(media, 'cli-webview-boot.js'), path.join(outDir, 'cli-webview-boot.js'));
    return indexPath;
}

function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
