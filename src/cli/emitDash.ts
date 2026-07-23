import * as fs from 'fs';
import * as path from 'path';
import {
    buildAdHocDashboardDef,
    paramDefaults,
    parseEmbeddedDashboardManifest,
    substituteExtensionPaths,
    extractAndResolveHtmlIncludes,
    dashboardAssetSearchRoots
} from '../dashboard';
import { parseFile } from '../vsplotter';
import { copyDirContents, copyFile, ensureDir, mediaDir } from './paths';
import { escapeJsonForScript } from './serialize';

export type EmitDashOptions = {
    extensionRoot: string;
    templatePath: string;
    outDir: string;
    fileOverrides?: string[];
    title?: string;
};

const DASH_MEDIA_ROOT = [
    'darktheme.css',
    'dashboard-print.css',
    'dashboard.js',
    'dashboard-analysis.js',
    'dashboard-hook-realm.js',
    'plot-decor.js',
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
 * Plot/grid fidelity uses the browser local builder (same idea as standalone); tables come from
 * Node `parseFile` so CSV parsing matches the extension.
 */
export async function emitDashboard(opts: EmitDashOptions): Promise<string> {
    const htmlRaw = fs.readFileSync(opts.templatePath, 'utf8');
    const { config, body } = parseEmbeddedDashboardManifest(htmlRaw);

    let files: string[] = [];
    if (opts.fileOverrides && opts.fileOverrides.length > 0) {
        files = opts.fileOverrides.map(f => path.resolve(f));
    } else if (config?.files && config.files.length > 0) {
        files = substituteExtensionPaths([...config.files], opts.extensionRoot).map(f =>
            path.resolve(f)
        );
    }
    if (files.length === 0) {
        throw new Error(
            'Dashboard has no files to embed. Pass --files a.csv b.csv or set files in the template manifest.'
        );
    }
    for (const f of files) {
        if (!fs.existsSync(f)) {
            throw new Error(`Dashboard source not found: ${f}`);
        }
    }

    const embedded = config
        ? {
              ...config,
              title: opts.title || config.title
          }
        : opts.title
          ? { title: opts.title }
          : undefined;
    const def = buildAdHocDashboardDef(opts.templatePath, embedded);
    // Prefer resolved absolute files for the offline payload (override manifest placeholders).
    const defWithFiles = { ...def, files };

    const tables: Record<string, { headers: string[]; rows: Record<string, unknown>[]; rowCount: number }> =
        {};
    for (const f of files) {
        const data = await parseFile(f, { convertNumericColumns: true, allowPrompt: false });
        const payload = {
            headers: data.headers,
            rows: data.rowData as Record<string, unknown>[],
            rowCount: data.rowData.length
        };
        tables[f] = payload;
        tables[path.basename(f)] = payload;
        tables[path.resolve(f)] = payload;
    }

    const title = opts.title || defWithFiles.title || defWithFiles.name;
    const paramValues = paramDefaults(defWithFiles.params);

    let htmlBody = body;
    let htmlIncludes: Record<string, unknown[]> | undefined;
    if (/<vsp-include\b/i.test(body)) {
        // CLI has no __dashboards__ catalog — prefer src= fragment paths.
        const roots = dashboardAssetSearchRoots(
            path.dirname(opts.templatePath),
            opts.extensionRoot
        );
        // Also search the bundled dashboards dir (fragments live there).
        const dashData = path.join(opts.extensionRoot, 'media', 'data', 'dashboards');
        const searchRoots = roots.includes(dashData) ? roots : [...roots, dashData];
        const extracted = extractAndResolveHtmlIncludes(body, new Map(), searchRoots);
        if (extracted.errors.length > 0) {
            throw new Error(
                'Dashboard HTML include failed (CLI resolves src= fragments only; ' +
                    'dashboard= names need the IDE catalog):\n' +
                    extracted.errors.join('\n')
            );
        }
        htmlBody = extracted.body;
        htmlIncludes = extracted.htmlIncludes;
    }

    const dashPayload = {
        name: defWithFiles.name,
        title,
        mode: defWithFiles.mode || 'per-file',
        layout: defWithFiles.layout,
        columns: defWithFiles.columns,
        x: defWithFiles.x,
        files,
        widgets: defWithFiles.widgets,
        html: htmlBody,
        htmlPath: opts.templatePath,
        htmlIncludes,
        hook: undefined,
        hookPath: undefined,
        report: defWithFiles.report,
        baseline: defWithFiles.baseline,
        baselineFile: undefined,
        params: defWithFiles.params,
        paramValues,
        workspaceTrusted: true,
        maxPlotPoints: 50000,
        liveRefreshEnabled: false,
        enumLegendShowIndex: true,
        interactiveExportSizeThresholdBytes: 8 * 1024 * 1024
    };

    const outDir = path.resolve(opts.outDir);
    ensureDir(outDir);
    const media = mediaDir(opts.extensionRoot);
    copyDirContents(media, outDir, DASH_MEDIA_ROOT);
    copyDirContents(path.join(media, 'lib'), path.join(outDir, 'lib'), DASH_MEDIA_LIB);

    // Copy CSVs for inspection / re-open
    const dataDir = path.join(outDir, 'data');
    ensureDir(dataDir);
    for (const f of files) {
        copyFile(f, path.join(dataDir, path.basename(f)));
    }

    let shell = fs.readFileSync(path.join(media, 'dashboard.html'), 'utf8');
    shell = shell.replace(/\{\{MEDIA_URI\}\}/g, '.');
    // Mark offline CLI shell so dashboard.html can hide the IDE toolbar.
    shell = shell.replace(/<body(\s[^>]*)?>/i, '<body class="vsplotter-cli"$1>');
    // Relax CSP for file:// / local static servers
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

    const tablesJson = escapeJsonForScript(JSON.stringify(tables));
    const payloadJson = escapeJsonForScript(JSON.stringify(dashPayload));
    const boot = `
<script src="./cli-webview-boot.js"></script>
<script src="./cli-dashboard-provider.js"></script>
<script>
window.__VSPLOTTER_CLI_TABLES__ = ${tablesJson};
window.__VSPLOTTER_CLI_PAYLOAD__ = ${payloadJson};
window.__VSPLOTTER_CLI_KIND__ = 'dashboard';
</script>
`;
    shell = shell.replace(
        '<script src="./lib/ag-grid-community.min.js"></script>',
        `${boot}\n    <script src="./lib/ag-grid-community.min.js"></script>`
    );

    const indexPath = path.join(outDir, 'index.html');
    fs.writeFileSync(indexPath, shell, 'utf8');
    fs.writeFileSync(
        path.join(outDir, 'dashboard-payload.json'),
        JSON.stringify(dashPayload, null, 2),
        'utf8'
    );
    return indexPath;
}

function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
