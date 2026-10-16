/**
 * Headless GUI regression screenshots — automatable subset of docs/agent-gui-regression.md.
 *
 * Run (needs a sized Xvfb screen for `import -window root`):
 *   xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep 'GUI regression screenshots'
 *
 * PR-scoped packs (test titles carry pack keywords so --grep can select):
 *   --grep 'GUI regression.*dashboard'
 *   --grep 'GUI regression.*(plot|grid)'
 *
 * Screenshots land in media/gifs/gui-regression-shots/. Scenarios assert a strong signal
 * (parsed data / artifact) plus a non-trivial screenshot. See the doc for the full matrix.
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as vscode from 'vscode';
import {
    syncFormatRegistry,
    updateSupportedExtensionsContext,
    getFormatRegistry,
    getFormatConversionHost,
    setFormatConversionHost,
    parseFile,
    plotTreeDataProvider,
    getPlotsTreeView,
    UserSettings,
    PlotSettings,
    toPlotOptions,
    sanitizeCombinedSingleChartScalesAndSeries,
    GridSettings,
    isExplorerFolderTreeItem,
    folderFilterFromOpenDashboardArg,
} from '../vsplotter';
import { decideGridLoadMode } from '../lazyGridHost';
import { basenameAnchoredMatch } from '../workspacePersist';
import {
    type FormatConversionHost,
    type ConversionSidecarRecord,
} from '../formats';

const EXT_ROOT = path.join(__dirname, '..', '..');
const SHOTS = path.join(EXT_ROOT, 'media', 'gifs', 'gui-regression-shots');
const DATA = path.join(EXT_ROOT, 'media', 'data');
const SAMPLE_CSV = path.join(DATA, 'sampledata.csv');
const RUNS_DIR = path.join(DATA, 'dashboards', 'runs');
const REPORT_HTML = path.join(DATA, 'dashboards', 'report.html');
const INCLUDE_SHELL_HTML = path.join(DATA, 'dashboards', 'runs-include-shell.html');
const FEATURE_SHOWCASE_HTML = path.join(DATA, 'dashboards', 'templates', 'feature-showcase.html');
const SAMPLE_DASHBOARDS = path.join(DATA, 'dashboards', 'vsplotter.dashboards.example.json');
const SPLIT_DIR = path.join(DATA, 'dashboards', 'split');
const DEMO_DIR = path.join(DATA, 'format-demo');
const PARQUET_FILE = path.join(DEMO_DIR, 'run.parquet');
const VSPEX_FILE = path.join(DEMO_DIR, 'run.vspexample');
const CONVERTER = path.join(DEMO_DIR, 'vspexample_to_table.js');
const EXPORTS = path.join(EXT_ROOT, '.vsplotter', 'gui-test-exports');

/** Absolute paths of every CSV under media/data/dashboards/runs/ (nested run_003/data.csv etc.). */
function listRunCsvFiles(): string[] {
    if (!fs.existsSync(RUNS_DIR)) {
        return [];
    }
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const name of fs.readdirSync(dir)) {
            const full = path.join(dir, name);
            if (fs.statSync(full).isDirectory()) {
                walk(full);
            } else if (name.endsWith('.csv')) {
                out.push(full);
            }
        }
    };
    walk(RUNS_DIR);
    return out.sort();
}

/** Synthetic sine + one-sample spike for minmax decimation shots (not committed). */
function writeSpikeCsv(filePath: string, rows: number, spikeAt: number, spike = 42): void {
    const lines = ['Time,Signal'];
    for (let i = 0; i < rows; i++) {
        const y = Math.sin(i / 500) + (i === spikeAt ? spike : 0);
        lines.push(`${i},${y}`);
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            p,
            new Promise<undefined>(resolve => {
                timer = setTimeout(() => {
                    console.warn(`Timeout: ${label}`);
                    resolve(undefined);
                }, ms);
            })
        ]);
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

function shot(name: string): void {
    fs.mkdirSync(SHOTS, { recursive: true });
    const out = path.join(SHOTS, `${name}.png`);
    if (!process.env.DISPLAY) {
        console.warn(`No DISPLAY — skipping screenshot ${name}`);
        return;
    }
    try {
        execFileSync('import', ['-window', 'root', '-quality', '90', out], {
            timeout: 15000,
            env: process.env
        });
        const st = fs.statSync(out);
        console.log(`SHOT ${name}: ${st.size} bytes → ${out}`);
    } catch (err) {
        console.warn(`SHOT ${name} failed:`, err);
    }
}

/** Mean brightness of the main editor crop (skips left sidebar / chrome). */
function editorCropMean(pngPath: string): number {
    const out = execFileSync(
        'convert',
        [pngPath, '-crop', '1100x700+380+70', '+repage', '-format', '%[fx:mean]', 'info:'],
        { encoding: 'utf8', timeout: 15000 }
    );
    return Number(out.trim());
}

async function dismissNotifications(): Promise<void> {
    await vscode.commands.executeCommand('notifications.clearAll').then(
        () => undefined, () => undefined
    );
    await vscode.commands.executeCommand('workbench.action.closeMessages').then(
        () => undefined, () => undefined
    );
}

/**
 * Capture until the editor area looks painted under the dark theme.
 * Blank/unpainted plot webviews after heavy dashboard packs tend to be a solid
 * light-gray panel (mean ~0.45–0.50); rendered plots/grids sit ~0.12–0.20.
 */
async function shotUntilPainted(
    name: string,
    options: { maxMean?: number; attempts?: number; settleMs?: number } = {}
): Promise<void> {
    const maxMean = options.maxMean ?? 0.32;
    const attempts = options.attempts ?? 6;
    const settleMs = options.settleMs ?? 2000;

    if (!process.env.DISPLAY) {
        shot(name);
        return;
    }

    let lastMean = Number.NaN;
    for (let i = 0; i < attempts; i++) {
        await sleep(settleMs);
        await dismissNotifications();
        shot(name);
        const png = path.join(SHOTS, `${name}.png`);
        if (!fs.existsSync(png)) {
            continue;
        }
        lastMean = editorCropMean(png);
        console.log(`SHOT ${name} paint check attempt ${i + 1}/${attempts}: mean=${lastMean}`);
        if (Number.isFinite(lastMean) && lastMean < maxMean) {
            return;
        }
    }
    assert.fail(
        `screenshot ${name} stayed blank/unpainted ` +
        `(editor crop mean=${lastMean}, want < ${maxMean})`
    );
}

/** Wait until an export path exists and its size is stable above minBytes (avoids truncated reads). */
async function waitForStableExportFile(
    output: string,
    label: string,
    minBytes = 5000,
    // Heavy composite dashboards (Feature Showcase) can exceed 30s under Xvfb.
    timeoutMs = 90000
): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (!fs.existsSync(output) && Date.now() < deadline) {
        await sleep(100);
    }
    assert.ok(fs.existsSync(output), `${label} did not finish rendering/exporting`);

    let lastSize = -1;
    let stableHits = 0;
    while (Date.now() < deadline) {
        let size = 0;
        try {
            size = fs.statSync(output).size;
        } catch {
            size = 0;
        }
        if (size > minBytes && size === lastSize) {
            stableHits++;
            if (stableHits >= 2) {
                const html = fs.readFileSync(output, 'utf8');
                assert.ok(
                    html.length > minBytes,
                    `${label} export was unexpectedly small`
                );
                return html;
            }
        } else {
            stableHits = 0;
        }
        lastSize = size;
        await sleep(100);
    }
    const finalSize = fs.existsSync(output) ? fs.statSync(output).size : 0;
    assert.fail(
        `${label} export did not stabilize above ${minBytes} bytes (last size=${finalSize})`
    );
}

async function exportRenderedDashboard(
    name: string,
    outputName: string,
    expectedText: string[],
    format: 'static' | 'interactive' = 'static'
): Promise<string> {
    fs.mkdirSync(EXPORTS, { recursive: true });
    const output = path.join(EXPORTS, outputName);
    if (fs.existsSync(output)) {
        fs.unlinkSync(output);
    }

    await vscode.commands.executeCommand('vsplotter.exportDashboardTo', {
        name,
        output,
        scope: 'current',
        format
    });

    const html = await waitForStableExportFile(output, `dashboard "${name}"`);
    assert.ok(!html.includes('Dashboard error:'), `dashboard "${name}" rendered an error`);
    for (const text of expectedText) {
        assert.ok(html.includes(text), `dashboard "${name}" export missing "${text}"`);
    }
    return html;
}

/** Open self-contained export HTML in a webview so `shot()` can capture cell colors. */
async function previewExportedHtmlInWebview(
    html: string,
    title: string
): Promise<vscode.WebviewPanel> {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors').then(
        () => undefined, () => undefined
    );
    await sleep(600);
    await dismissNotifications();
    const panel = vscode.window.createWebviewPanel(
        'vsplotterGuiExportPreview',
        title,
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: true }
    );
    panel.webview.html = html;
    return panel;
}

/** Parse the interactive export widget payload (plots/grids) out of an exported HTML doc. */
function parseInteractiveExportPayload(html: string): {
    plots: Array<{
        id: number;
        data: unknown[][];
        opts?: {
            series?: Array<{ stroke?: string; label?: string }>;
            scales?: { x?: { time?: boolean } };
        };
        decor?: { overlays?: unknown[]; annotations?: unknown[] };
    }>;
    grids: unknown[];
} {
    const m = html.match(
        /<script type="application\/vnd\.vsplotter\.export\+json" id="vsp-export-payload">\s*([\s\S]*?)\s*<\/script>/
    );
    assert.ok(m, 'interactive export must embed a vsp-export-payload script');
    return JSON.parse(m![1]);
}

function installDemoHandlers(): void {
    syncFormatRegistry([], {
        vspexample: {
            extensions: ['.vspexample'],
            module: CONVERTER,
            output: '${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv',
            outputFormat: 'csv'
        }
    }, {
        extensionPath: EXT_ROOT,
        builtinParquetEnabled: true
    });
}

/** Make the Plots tree fill the sidebar and show its root sections for a screenshot. */
async function preparePlotsTreeShot(): Promise<void> {
    // Free horizontal space (chat) — Plots now owns the primary sidebar via activity bar.
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar').then(
        () => undefined, () => undefined
    );

    // Scope the explorer scan so refresh finishes quickly with shipped fixtures only.
    await vscode.workspace.getConfiguration('vsplotter').update(
        'fileExplorerIncludePattern',
        'media[/\\\\]data',
        vscode.ConfigurationTarget.Global
    );
    await vscode.workspace.getConfiguration('vsplotter').update(
        'fileExplorerExcludePattern',
        'node_modules|\\.vscode-test|[/\\\\]out[/\\\\]|[/\\\\]dist[/\\\\]',
        vscode.ConfigurationTarget.Global
    );

    // Serialize against activate()'s background initialize(); require files found.
    const initDone = await withTimeout(
        plotTreeDataProvider.initialize(vscode).then(() => 'done' as const),
        120000,
        'plotTreeDataProvider.initialize'
    );
    assert.ok(initDone === 'done', 'tree initialize timed out');
    const fileCount = plotTreeDataProvider.fileExplorerRoot.getFileItemMap().size;
    assert.ok(fileCount > 0, `expected explorer files after scan, got ${fileCount}`);
    const samplePaths = [...plotTreeDataProvider.fileExplorerRoot.getFileItemMap().keys()].slice(0, 5);
    console.log(`Explorer scan: ${fileCount} files; sample: ${samplePaths.join(' | ')}`);
    assert.ok(
        samplePaths.some(p => p.includes(`${path.sep}media${path.sep}data`) || p.includes('/media/data')),
        `expected media/data fixtures in explorer, got ${samplePaths.join(',')}`
    );
    await sleep(800);

    await vscode.commands.executeCommand('vsplotterPlots.focus').then(
        () => undefined, () => undefined
    );
    await sleep(600);

    const treeView = getPlotsTreeView();
    assert.ok(treeView, 'plots TreeView not registered');

    await vscode.commands.executeCommand('workbench.actions.treeView.vsplotterPlots.collapseAll').then(
        () => undefined, () => undefined
    );
    await sleep(300);

    const roots = [
        plotTreeDataProvider.fileExplorerRoot,
        plotTreeDataProvider.savedPlotsRoot,
        plotTreeDataProvider.settingsRoot,
        plotTreeDataProvider.gridSettingsRoot,
        plotTreeDataProvider.dashboardsRoot
    ];
    for (const root of roots) {
        await treeView.reveal(root, { expand: false, focus: false, select: false }).then(
            () => undefined, () => undefined
        );
    }
    // Initial load is collapsed: select File Explorer without expanding children.
    await treeView.reveal(plotTreeDataProvider.fileExplorerRoot, {
        expand: false, focus: true, select: true
    }).then(() => undefined, () => undefined);
    await sleep(800);

    const top = await Promise.resolve(plotTreeDataProvider.getChildren());
    const labels = (top || []).map(t => String(t.label));
    assert.ok(labels.includes('File Explorer'), `expected File Explorer root, got ${labels.join(',')}`);
    assert.ok(labels.includes('Saved Plots'), `expected Saved Plots root, got ${labels.join(',')}`);
    assert.ok(labels.includes('Dashboards'), `expected Dashboards root, got ${labels.join(',')}`);
}

suite('GUI regression screenshots', function () {
    this.timeout(240000);

    let workspaceConfigPath = '';
    let originalWorkspaceConfig: string | undefined;
    let originalFormatHost: FormatConversionHost | undefined;

    suiteSetup(async () => {
        assert.ok(fs.existsSync(SAMPLE_CSV), 'sampledata.csv missing');
        assert.ok(fs.existsSync(PARQUET_FILE), 'demo run.parquet missing');
        assert.ok(fs.existsSync(VSPEX_FILE), 'demo run.vspexample missing');
        fs.mkdirSync(SHOTS, { recursive: true });
        for (const f of fs.readdirSync(SHOTS)) {
            if (f.endsWith('.png')) {
                fs.unlinkSync(path.join(SHOTS, f));
            }
        }

        const ext = vscode.extensions.getExtension('RafaelArvelo.vsplotter');
        assert.ok(ext, 'vsplotter extension not found');
        await ext.activate();
        await sleep(500);

        // Force a dark theme for higher-contrast screenshots (dashboards use VS Code theme
        // variables, which read washed-out under the default light theme). The test host sets
        // window.autoDetectColorScheme=true, which ignores colorTheme and follows the (light)
        // headless OS scheme — disable it first so colorTheme is honored.
        await vscode.workspace.getConfiguration('window').update(
            'autoDetectColorScheme', false, vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('workbench').update(
            'colorTheme', 'Default Dark Modern', vscode.ConfigurationTarget.Global
        );
        await sleep(1500);

        // Inject a conversion host so custom-format converters run non-interactively.
        originalFormatHost = getFormatConversionHost();
        const sidecars = new Map<string, ConversionSidecarRecord>();
        const host: FormatConversionHost = {
            isTrusted: () => true,
            getExtensionPath: () => ext.extensionPath,
            getWorkspaceFolders: () =>
                (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath),
            resolveParams: async () => ({}),
            ensureConsent: async () => true,
            getSidecar: p => sidecars.get(path.resolve(p)),
            setSidecar: (p, r) => { sidecars.set(path.resolve(p), r); },
            deleteSidecar: p => { sidecars.delete(path.resolve(p)); },
            getAllSidecars: () => [...sidecars.entries()],
            clearAllSidecars: () => { sidecars.clear(); },
            log: msg => console.log('[formats]', msg),
            deleteOutputAfterLoadDefault: () => new UserSettings().formatsDeleteOutputAfterLoad,
        };
        setFormatConversionHost(host);

        installDemoHandlers();
        await updateSupportedExtensionsContext(vscode);
        await vscode.workspace.getConfiguration('vsplotter').update(
            'fileExtensions',
            ['.csv', '.json', '.vspexample', '.parquet'],
            vscode.ConfigurationTarget.Global
        );

        // Install deterministic dashboard definitions with explicit files. Preserve any
        // developer config and restore it after the suite.
        const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        assert.ok(root, 'workspace folder required for screenshot demo');
        workspaceConfigPath = path.join(root, '.vscode', 'vsplotter.json');
        originalWorkspaceConfig = fs.existsSync(workspaceConfigPath)
            ? fs.readFileSync(workspaceConfigPath, 'utf8')
            : undefined;
        const runFiles = listRunCsvFiles();
        const sampleRaw = JSON.parse(fs.readFileSync(SAMPLE_DASHBOARDS, 'utf8'));
        const signalSummary = sampleRaw.__dashboards__['Signal Summary'];
        const cfg = {
            // Keep the .vspexample handler in the workspace config so config reloads (e.g.
            // during the explorer refresh test) re-register it via the normal pipeline.
            __formats__: {
                vspexample: {
                    extensions: ['.vspexample'],
                    module: '${workspaceFolder}/media/data/format-demo/vspexample_to_table.js',
                    output: '${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv',
                    outputFormat: 'csv'
                }
            },
            // File-pattern grid preset for sampledata — used by the auto-apply off/on shots.
            // Default vsplotter.gridAutoApplyFilePatternPresets=false means Create Grid ignores this.
            '.*sampledata\\.csv$': [{
                title: 'Sampledata narrow grid',
                userOptions: {
                    enableColumnQuickFilter: true,
                    enableAutofitOnLoad: false,
                    visibleColumns: ['X', 'Sin(x)', 'Cos(x)']
                }
            }],
            __dashboards__: {
                'Runs (HTML report)': {
                    title: 'Runs — HTML template',
                    mode: 'per-file',
                    x: 'Time',
                    html: REPORT_HTML,
                    files: runFiles
                },
                'Runs (HTML include shell)': {
                    ...sampleRaw.__dashboards__['Runs (HTML include shell)'],
                    html: INCLUDE_SHELL_HTML,
                    files: runFiles
                },
                'Signal Summary': {
                    ...signalSummary,
                    files: [SAMPLE_CSV]
                },
                'Parameterized Rolling': {
                    title: 'Parameterized Rolling Checks',
                    mode: 'per-file',
                    x: 'Time',
                    html: path.join(DATA, 'dashboards', 'templates', 'parameterized-rolling.html'),
                    files: [path.join(RUNS_DIR, 'run_001.csv')]
                },
                'Feature Showcase': {
                    title: 'Feature Showcase',
                    mode: 'composite',
                    x: 'Time',
                    html: FEATURE_SHOWCASE_HTML,
                    baseline: 'run_001.csv',
                    files: [
                        ...runFiles,
                        path.join(SPLIT_DIR, 'telemetry.csv'),
                        path.join(SPLIT_DIR, 'process.csv'),
                        SAMPLE_CSV
                    ]
                },
                'Subplot Layouts': {
                    title: 'Subplot Layouts',
                    mode: 'per-file',
                    x: 'X',
                    // Match shipped samples: span:4 needs columns:4 (default columns:2
                    // collapses full-bleed widgets and starves horizontal subplot hosts).
                    columns: 4,
                    files: [SAMPLE_CSV],
                    widgets: [
                        {
                            type: 'plot',
                            span: 4,
                            title: 'Horizontal Sin | Cos',
                            x: 'X',
                            y: ['Sin(x)', 'Cos(x)'],
                            subplots: 'horizontal'
                        },
                        {
                            type: 'plot',
                            span: 4,
                            title: 'Grid Sin+Cos | EnumTest',
                            x: 'X',
                            y: ['Sin(x)', 'Cos(x)', 'EnumTest'],
                            subplots: 'grid',
                            subplotGroups: [['Sin(x)', 'Cos(x)'], ['EnumTest']]
                        },
                        {
                            type: 'plot',
                            span: 4,
                            title: 'Vertical Sin | Cos',
                            x: 'X',
                            y: ['Sin(x)', 'Cos(x)'],
                            subplots: 'vertical'
                        }
                    ]
                },
                'Runs (aggregate)': {
                    ...sampleRaw.__dashboards__['Runs (aggregate)'],
                    files: runFiles
                },
                'Runs (both)': {
                    ...sampleRaw.__dashboards__['Runs (both)'],
                    files: runFiles
                },
                'Runs (sections)': {
                    ...sampleRaw.__dashboards__['Runs (sections)'],
                    files: runFiles
                },
                'Runs (charts pack)': {
                    ...sampleRaw.__dashboards__['Runs (charts pack)'],
                    files: runFiles
                },
                'Runs (include pack)': {
                    ...sampleRaw.__dashboards__['Runs (include pack)'],
                    files: runFiles
                },
                'Grid truncation': {
                    title: 'Grid truncation',
                    mode: 'per-file',
                    x: 'X',
                    files: [SAMPLE_CSV],
                    columns: 1,
                    widgets: [
                        {
                            type: 'stat',
                            label: 'Max X (full file)',
                            value: "max(col('X'))",
                            format: '2'
                        },
                        {
                            type: 'grid',
                            span: 1,
                            title: 'Truncated grid',
                            userOptions: {
                                visibleColumns: ['X', 'Sin(x)'],
                                enableAutofitOnLoad: true
                            }
                        }
                    ]
                },
                'Grid cellClassRules': {
                    title: 'Grid cellClassRules',
                    mode: 'per-file',
                    x: 'X',
                    files: [SAMPLE_CSV],
                    layout: 'grid',
                    columns: 1,
                    widgets: [
                        {
                            type: 'markdown',
                            span: 1,
                            text: '# Dashboard grid cellClassRules\nX column bands: info / ok / warning.'
                        },
                        {
                            type: 'grid',
                            span: 1,
                            title: 'X with cellClassRules',
                            gridOptions: {
                                pagination: true,
                                paginationPageSize: 20,
                                columnDefs: [
                                    {
                                        field: 'X',
                                        headerName: 'X',
                                        cellClassRules: {
                                            'cell-info': 'value >= 0 && value < 4',
                                            'cell-ok': 'value >= 4 && value < 8',
                                            'cell-warning': 'value >= 8 && value < 12'
                                        }
                                    },
                                    { field: 'Sin(x)', headerName: 'Sin(x)' },
                                    { field: 'Cos(x)', headerName: 'Cos(x)' },
                                    { field: 'EnumTest', headerName: 'EnumTest' }
                                ]
                            },
                            userOptions: {
                                visibleColumns: ['X', 'Sin(x)', 'Cos(x)', 'EnumTest'],
                                enableAutofitOnLoad: true,
                                // Regression: embedded grids must apply columnFilters via setFilterModel.
                                columnFilters: {
                                    X: {
                                        filterType: 'number',
                                        type: 'lessThan',
                                        filter: 12
                                    }
                                }
                            }
                        }
                    ]
                },
                'Gate cards (JSON)': {
                    ...sampleRaw.__dashboards__['Gate cards (JSON)'],
                    files: [path.join(RUNS_DIR, 'run_001.csv')]
                }
            }
        };
        fs.mkdirSync(path.dirname(workspaceConfigPath), { recursive: true });
        fs.writeFileSync(workspaceConfigPath, JSON.stringify(cfg, null, 2));
        await plotTreeDataProvider.reloadAutoPlotConfigs(vscode);
        await sleep(800);
        installDemoHandlers();
    });

    // Dispose webview panels between scenarios. Retained plot/grid/dashboard webviews
    // otherwise accumulate and crash the renderer under Xvfb (GPU disabled).
    async function closePanels(): Promise<void> {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors').then(
            () => undefined, () => undefined
        );
        await sleep(600);
    }

    teardown(async () => {
        await closePanels();
    });

    suiteTeardown(async () => {
        getFormatRegistry()?.replace([], []);
        setFormatConversionHost(originalFormatHost);
        await vscode.workspace.getConfiguration('workbench').update(
            'colorTheme', undefined, vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('window').update(
            'autoDetectColorScheme', undefined, vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('vsplotter').update(
            'fileExtensions',
            undefined,
            vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('vsplotter').update(
            'fileExplorerExcludePattern',
            undefined,
            vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('vsplotter').update(
            'fileExplorerIncludePattern',
            undefined,
            vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('vsplotter').update(
            'gridAutoApplyFilePatternPresets',
            undefined,
            vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('vsplotter').update(
            'plot.maxRenderPoints',
            undefined,
            vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('vsplotter').update(
            'decimationMode',
            undefined,
            vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('vsplotter').update(
            'largeFiles.lazyGridThresholdMb',
            undefined,
            vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('vsplotter').update(
            'dashboard.maxTableRows',
            undefined,
            vscode.ConfigurationTarget.Global
        );
        if (workspaceConfigPath) {
            if (originalWorkspaceConfig === undefined) {
                if (fs.existsSync(workspaceConfigPath)) {
                    fs.unlinkSync(workspaceConfigPath);
                }
            } else {
                fs.writeFileSync(workspaceConfigPath, originalWorkspaceConfig);
            }
            await plotTreeDataProvider.reloadAutoPlotConfigs(vscode);
        }
    });

    // Pack: plot  (matches --grep 'GUI regression.*(plot|grid)')
    test('plot — sample chart and multi-Y from sampledata', async () => {
        const d = await parseFile(SAMPLE_CSV, { allowPrompt: false });
        assert.ok(d.headers.includes('Sin(x)'), 'expected Sin(x) column');
        assert.ok(d.rowData.length > 0, 'expected sample rows');

        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand('vsplotter.showSampleChart')),
            15000,
            'showSampleChart'
        );
        await sleep(3500);
        shot('01-plot-sample');

        const settings = PlotSettings.fromJSON({
            x: 'X',
            y: ['Sin(x)', 'Cos(x)'],
            opts: { title: 'Sin / Cos (multi-Y)' } as any
        });
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(SAMPLE_CSV), settings
            )),
            25000,
            'createChart'
        );
        await sleep(4000);
        shot('02-plot-multi-y');
    });

    test('plot — save to workspace and open saved plot', async function () {
        this.timeout(60000);
        const settings = PlotSettings.fromJSON({
            x: 'X',
            y: ['Sin(x)'],
            opts: { title: 'Sin vs X' } as any
        });
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(SAMPLE_CSV), settings
            )),
            25000,
            'createChart(save-workspace)'
        );
        await sleep(2500);
        shot('27-save-plot-workspace');

        const originalInput = vscode.window.showInputBox;
        vscode.window.showInputBox = (async () => 'Workspace Sin vs X') as typeof vscode.window.showInputBox;
        try {
            const savedPlots = plotTreeDataProvider.savedPlotsRoot.getSavedPlotsForFile(SAMPLE_CSV);
            const session = savedPlots.find(p => {
                const s = p.settings as PlotSettings | undefined;
                return !!(s && s.x === 'X' && Array.isArray(s.y) && s.y.length === 1 && s.y[0] === 'Sin(x)');
            });
            assert.ok(session, 'session plot must exist in Saved Plots before persist');
            let saved = false;
            const saveP = Promise.resolve(
                vscode.commands.executeCommand('vsplotter.savePlotToWorkspace', session)
            ).then(() => { saved = true; });
            await withTimeout(saveP, 20000, 'savePlotToWorkspace');
            assert.ok(saved, 'savePlotToWorkspace timed out');
        } finally {
            vscode.window.showInputBox = originalInput;
        }

        const cfgPath = path.join(
            vscode.workspace.workspaceFolders![0].uri.fsPath,
            '.vscode',
            'vsplotter.json'
        );
        const disk = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
        const dashboards = disk.__dashboards__ as Record<string, unknown> | undefined;
        assert.ok(dashboards && dashboards['Signal Summary'], 'Save to workspace must not drop dashboards');
        assert.ok(disk['.*sampledata\\.csv$'], 'must keep the existing sampledata grid pattern');
        const anchored = disk[basenameAnchoredMatch(SAMPLE_CSV)] as Array<{ x?: string; y?: string[]; opts?: { title?: string } }>;
        assert.ok(Array.isArray(anchored), 'expected basename-anchored plot bucket');
        const plotEntry = anchored.find(e => e?.opts?.title === 'Workspace Sin vs X');
        assert.ok(plotEntry, 'persisted plot missing from vsplotter.json');
        assert.strictEqual(plotEntry.x, 'X');
        assert.deepStrictEqual(plotEntry.y, ['Sin(x)']);

        const fileItem = plotTreeDataProvider.fileExplorerRoot.findFileItem(SAMPLE_CSV);
        assert.ok(fileItem, 'sampledata.csv file node');
        const nested = fileItem!.children.filter(c => {
            const s = c.settings as PlotSettings | undefined;
            return !!(s && 'x' in (s as object) && s.title === 'Workspace Sin vs X');
        });
        assert.ok(nested.length >= 1, 'persisted plot must nest under the file');

        await closePanels();
        const originalPick = vscode.window.showQuickPick;
        vscode.window.showQuickPick = (async (items: unknown) => {
            const list = Array.isArray(items)
                ? items as Array<{ label?: string; pick?: { kind?: string } }>
                : [];
            return (
                list.find(i => i.label === 'Workspace Sin vs X') ||
                list.find(i => i.pick?.kind === 'plot') ||
                list[0]
            );
        }) as unknown as typeof vscode.window.showQuickPick;
        try {
            let opened = false;
            const openP = Promise.resolve(
                vscode.commands.executeCommand('vsplotter.openSavedPlot', vscode.Uri.file(SAMPLE_CSV))
            ).then(() => { opened = true; });
            await withTimeout(openP, 25000, 'openSavedPlot');
            assert.ok(opened, 'openSavedPlot timed out');
        } finally {
            vscode.window.showQuickPick = originalPick;
        }
        await sleep(3500);
        shot('28-open-saved-plot');
    });

    test('plot — Y-axis precision (sig figs) on chart and Axes tab', async () => {
        const settings6 = PlotSettings.fromJSON({
            x: 'X',
            y: ['Sin(x)'],
            opts: {
                title: 'Precision: 6 sig figs (Sin)',
                axes: [
                    { label: 'X', side: 2 },
                    { scale: 'numeric', label: 'Sin(x)', side: 3, precision: 6 }
                ]
            } as any
        });
        const opts6 = toPlotOptions(settings6);
        assert.strictEqual((opts6.axes?.[1] as { precision?: number }).precision, 6);

        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(SAMPLE_CSV), settings6
            )),
            25000,
            'createChart(precision-6)'
        );
        await sleep(4000);
        shot('23-plot-y-precision-ticks');

        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand('vsplotter.openChartPlotSettings', 'ps-axes')),
            10000,
            'openChartPlotSettings(ps-axes)'
        );
        await sleep(2000);
        shot('24-plot-settings-axes-precision');

        await closePanels();

        const dual = PlotSettings.fromJSON({
            x: 'X',
            y: ['Sin(x)', 'Cos(x)'],
            subplots: 'none',
            opts: {
                title: 'Precision: dual Y — Sin 4 / Cos 6',
                series: [
                    { label: 'X' },
                    { label: 'Sin(x)', scale: 'numeric' },
                    { label: 'Cos(x)', scale: 'cos', stroke: '#c5860a' }
                ],
                scales: {
                    x: { time: false },
                    numeric: {},
                    cos: {}
                },
                axes: [
                    { label: 'X', side: 2, scale: 'x' },
                    { scale: 'numeric', label: 'Sin (4 sf)', side: 3, precision: 4 },
                    { scale: 'cos', label: 'Cos (6 sf)', side: 1, precision: 6 }
                ]
            } as any
        });
        const dualOpts = toPlotOptions(dual);
        sanitizeCombinedSingleChartScalesAndSeries(dualOpts, dual);
        assert.strictEqual(dualOpts.axes?.length, 3);
        assert.strictEqual((dualOpts.axes?.[1] as { precision?: number }).precision, 4);
        assert.strictEqual((dualOpts.axes?.[2] as { precision?: number }).precision, 6);
        assert.strictEqual((dualOpts.series?.[2] as { scale?: string }).scale, 'cos');

        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(SAMPLE_CSV), dual
            )),
            25000,
            'createChart(precision-dual)'
        );
        await sleep(4000);
        shot('25-plot-y-precision-dual');
    });

    test('plot — chart decorations (limits, sigma, settings tab, subplots)', async () => {
        const failLimit = PlotSettings.fromJSON({
            x: 'X',
            y: ['Sin(x)'],
            opts: { title: 'Decor: failing limit' } as any,
            decor: {
                limits: { column: 'Sin(x)', min: -0.4, max: 0.4, label: 'sin spec' }
            }
        });
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(SAMPLE_CSV), failLimit
            )),
            25000,
            'createChart(decor limits)'
        );
        await sleep(4000);
        shot('14-chart-decor-limits');

        await closePanels();

        const sigmaRef = PlotSettings.fromJSON({
            x: 'X',
            y: ['Cos(x)'],
            opts: { title: 'Decor: σ + mean refline' } as any,
            decor: {
                sigmaBounds: { column: 'Cos(x)', k: 2, mode: 'control' },
                referenceLines: { column: 'Cos(x)', stat: 'mean', label: 'μ' }
            }
        });
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(SAMPLE_CSV), sigmaRef
            )),
            25000,
            'createChart(decor sigma)'
        );
        await sleep(4000);
        shot('15-chart-decor-sigma-refline');

        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand('vsplotter.openChartPlotSettings', 'ps-decor')),
            10000,
            'openChartPlotSettings'
        );
        await sleep(2000);
        shot('16-chart-decor-settings-tab');

        await closePanels();

        const rollingSigma = PlotSettings.fromJSON({
            x: 'X',
            y: ['Sin(x)'],
            opts: { title: 'Decor: rolling σ tube' } as any,
            decor: {
                sigmaBounds: { column: 'Sin(x)', k: 2, mode: 'series', window: 3 }
            }
        });
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(SAMPLE_CSV), rollingSigma
            )),
            25000,
            'createChart(decor rolling sigma)'
        );
        await sleep(4000);
        shot('26-chart-decor-sigma-rolling');

        await closePanels();

        const exprHelp = PlotSettings.fromJSON({
            x: 'X',
            y: ['Sin(x)'],
            opts: { title: 'Decor: detector expression' } as any,
            decor: {
                annotations: 'crossings(col("Sin(x)"), 0)'
            }
        });
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(SAMPLE_CSV), exprHelp
            )),
            25000,
            'createChart(decor expr help)'
        );
        await sleep(2500);
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand('vsplotter.openChartPlotSettings', 'ps-decor')),
            10000,
            'openChartPlotSettings(expr)'
        );
        await sleep(2000);
        shot('22-chart-decor-detector-expr');

        await closePanels();

        const subplots = PlotSettings.fromJSON({
            x: 'X',
            y: ['Sin(x)', 'Cos(x)'],
            subplots: 'vertical',
            opts: { title: 'Decor: subplot routing' } as any,
            decor: {
                limits: { column: 'Sin(x)', min: -0.4, max: 0.4, label: 'sin only' }
            }
        });
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(SAMPLE_CSV), subplots
            )),
            25000,
            'createChart(decor subplots)'
        );
        await sleep(4500);
        shot('17-chart-decor-subplots');
    });

    test('plot — minmax decimation keeps a spike and shows drawn-count', async () => {
        const spikeCsv = path.join(EXPORTS, 'decimate-spike.csv');
        const rows = 20000;
        const spikeAt = 10000;
        writeSpikeCsv(spikeCsv, rows, spikeAt, 42);
        const parsed = await parseFile(spikeCsv, { allowPrompt: false, storeColumnar: true });
        assert.ok(parsed.headers.includes('Signal'), 'spike fixture must have Signal');

        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prevBudget = cfg.inspect('plot.maxRenderPoints')?.globalValue;
        const prevMode = cfg.inspect('decimationMode')?.globalValue;
        await cfg.update('plot.maxRenderPoints', 2000, vscode.ConfigurationTarget.Global);
        await cfg.update('decimationMode', 'minmax', vscode.ConfigurationTarget.Global);
        try {
            const settings = PlotSettings.fromJSON({
                x: 'Time',
                y: ['Signal'],
                opts: { title: 'Minmax: spike must survive' } as any
            });
            await withTimeout(
                Promise.resolve(vscode.commands.executeCommand(
                    'vsplotter.createChart', vscode.Uri.file(spikeCsv), settings
                )),
                25000,
                'createChart(decimate spike)'
            );
            await vscode.commands.executeCommand('workbench.action.closeOtherEditors').then(
                () => undefined, () => undefined
            );
            await shotUntilPainted('18-plot-decimation-spike-visible', {
                maxMean: 0.32,
                attempts: 6,
                settleMs: 2000
            });
            // Same frame includes the file-info bar: "20,000 (drawn N)".
            shot('19-plot-decimation-row-count-note');
        } finally {
            await cfg.update(
                'plot.maxRenderPoints',
                prevBudget === undefined ? undefined : prevBudget,
                vscode.ConfigurationTarget.Global
            );
            await cfg.update(
                'decimationMode',
                prevMode === undefined ? undefined : prevMode,
                vscode.ConfigurationTarget.Global
            );
        }
    });

    test('plot — lazy open from the offset index (spike, σ band, epoch-ms axis)', async () => {
        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prevThreshold = cfg.inspect('largeFiles.lazyGridThresholdMb')?.globalValue;
        const prevBudget = cfg.inspect('plot.maxRenderPoints')?.globalValue;
        await cfg.update('largeFiles.lazyGridThresholdMb', 0, vscode.ConfigurationTarget.Global);
        await cfg.update('plot.maxRenderPoints', 2000, vscode.ConfigurationTarget.Global);
        try {
            const spikeCsv = path.join(EXPORTS, 'lazy-spike.csv');
            writeSpikeCsv(spikeCsv, 20000, 10000, 42);
            const settings = PlotSettings.fromJSON({
                x: 'Time',
                y: ['Signal'],
                opts: { title: 'Lazy: spike and whole-file ±2σ band' } as any,
                decor: { sigmaBounds: { column: 'Signal', k: 2 } }
            });
            await withTimeout(
                Promise.resolve(vscode.commands.executeCommand(
                    'vsplotter.createChart', vscode.Uri.file(spikeCsv), settings
                )),
                25000,
                'createChart(lazy spike)'
            );
            await vscode.commands.executeCommand('workbench.action.closeOtherEditors').then(
                () => undefined, () => undefined
            );
            await shotUntilPainted('29-plot-lazy-open-spike-sigma', { maxMean: 0.32, attempts: 6, settleMs: 2000 });

            const msCsv = path.join(EXPORTS, 'lazy-epoch-ms.csv');
            const lines = ['timestamp_ms,Signal'];
            for (let i = 0; i < 20000; i++) {
                lines.push(`${1700000000000 + i * 1000},${Math.sin(i / 500)}`);
            }
            fs.mkdirSync(path.dirname(msCsv), { recursive: true });
            fs.writeFileSync(msCsv, lines.join('\n') + '\n');
            await withTimeout(
                Promise.resolve(vscode.commands.executeCommand(
                    'vsplotter.createChart',
                    vscode.Uri.file(msCsv),
                    PlotSettings.fromJSON({
                        x: 'timestamp_ms',
                        y: ['Signal'],
                        opts: { title: 'Lazy: epoch-ms time axis (Nov 2023)' } as any
                    })
                )),
                25000,
                'createChart(lazy epoch ms)'
            );
            await vscode.commands.executeCommand('workbench.action.closeOtherEditors').then(
                () => undefined, () => undefined
            );
            await shotUntilPainted('30-plot-lazy-datetime-ms', { maxMean: 0.32, attempts: 6, settleMs: 2000 });
        } finally {
            await cfg.update('largeFiles.lazyGridThresholdMb', prevThreshold, vscode.ConfigurationTarget.Global);
            await cfg.update('plot.maxRenderPoints', prevBudget, vscode.ConfigurationTarget.Global);
        }
    });

    // Pack: grid  (matches --grep 'GUI regression.*(plot|grid)')
    test('grid — sample grid and grid from file', async () => {
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand('vsplotter.showSampleGrid')),
            15000,
            'showSampleGrid'
        );
        await sleep(3000);
        shot('03-grid-sample');

        // Pattern preset is loaded, but auto-apply defaults off — expect full column set.
        const offSettings = new UserSettings();
        assert.strictEqual(
            offSettings.gridAutoApplyFilePatternPresets,
            false,
            'gridAutoApplyFilePatternPresets should default to false'
        );
        const offResolved = plotTreeDataProvider.resolveEffectiveGridSettings(
            SAMPLE_CSV,
            offSettings
        );
        assert.strictEqual(
            offResolved.userOptions.visibleColumns,
            undefined,
            'file-pattern visibleColumns must not merge when auto-apply is off'
        );

        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createAGGrid', vscode.Uri.file(SAMPLE_CSV)
            )),
            20000,
            'createAGGrid'
        );
        await sleep(3000);
        shot('04-grid-from-file');
    });

    // Pack: grid — file-pattern auto-apply setting
    test('grid — file-pattern preset auto-apply off vs on', async () => {
        // Off (default): Create Grid shows all columns despite matching pattern preset.
        await vscode.workspace.getConfiguration('vsplotter').update(
            'gridAutoApplyFilePatternPresets',
            false,
            vscode.ConfigurationTarget.Global
        );
        let offResolved = plotTreeDataProvider.resolveEffectiveGridSettings(
            SAMPLE_CSV,
            new UserSettings()
        );
        assert.strictEqual(offResolved.userOptions.visibleColumns, undefined);

        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createAGGrid', vscode.Uri.file(SAMPLE_CSV)
            )),
            20000,
            'createAGGrid(no auto-apply)'
        );
        await sleep(3000);
        shot('11-grid-pattern-no-autoapply');

        await closePanels();

        // On: same Create Grid path merges the sampledata narrow-grid preset.
        await vscode.workspace.getConfiguration('vsplotter').update(
            'gridAutoApplyFilePatternPresets',
            true,
            vscode.ConfigurationTarget.Global
        );
        const onResolved = plotTreeDataProvider.resolveEffectiveGridSettings(
            SAMPLE_CSV,
            new UserSettings()
        );
        assert.deepStrictEqual(
            onResolved.userOptions.visibleColumns,
            ['X', 'Sin(x)', 'Cos(x)'],
            'file-pattern visibleColumns should merge when auto-apply is on'
        );

        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createAGGrid', vscode.Uri.file(SAMPLE_CSV)
            )),
            20000,
            'createAGGrid(auto-apply)'
        );
        await sleep(3000);
        shot('12-grid-pattern-autoapply');

        await closePanels();

        // Explicit preset click still applies even when auto-apply is turned back off.
        await vscode.workspace.getConfiguration('vsplotter').update(
            'gridAutoApplyFilePatternPresets',
            false,
            vscode.ConfigurationTarget.Global
        );
        const explicit = new GridSettings(
            undefined,
            {
                enableColumnQuickFilter: true,
                enableAutofitOnLoad: false,
                visibleColumns: ['X', 'Sin(x)', 'Cos(x)']
            },
            'Sampledata narrow grid'
        );
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.createAGGrid', vscode.Uri.file(SAMPLE_CSV), explicit
            )),
            20000,
            'createAGGrid(explicit preset)'
        );
        await sleep(3000);
        shot('13-grid-pattern-explicit-click');

        // Leave setting at default for later tests.
        await vscode.workspace.getConfiguration('vsplotter').update(
            'gridAutoApplyFilePatternPresets',
            false,
            vscode.ConfigurationTarget.Global
        );
    });

    test('grid — lazy infinite model when threshold is 0', async () => {
        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prev = cfg.inspect('largeFiles.lazyGridThresholdMb')?.globalValue;
        await cfg.update('largeFiles.lazyGridThresholdMb', 0, vscode.ConfigurationTarget.Global);
        try {
            const decision = decideGridLoadMode(new UserSettings(), {
                sourcePath: SAMPLE_CSV,
                indexedPath: SAMPLE_CSV,
                format: 'csv'
            });
            assert.strictEqual(decision.mode, 'lazy', 'threshold 0 must select the infinite path');
            await withTimeout(
                Promise.resolve(vscode.commands.executeCommand(
                    'vsplotter.createAGGrid', vscode.Uri.file(SAMPLE_CSV)
                )),
                20000,
                'createAGGrid(lazy)'
            );
            await vscode.commands.executeCommand('workbench.action.closeOtherEditors').then(
                () => undefined, () => undefined
            );
            await sleep(800);
            await shotUntilPainted('21-grid-lazy-infinite', {
                maxMean: 0.32,
                attempts: 6,
                settleMs: 2000
            });
        } finally {
            await cfg.update(
                'largeFiles.lazyGridThresholdMb',
                prev === undefined ? undefined : prev,
                vscode.ConfigurationTarget.Global
            );
        }
    });

    // Pack: tree/explorer
    // Pack: tree / explorer
    test('tree — focus plots view and refresh explorer', async () => {
        await preparePlotsTreeShot();
        assert.strictEqual(
            plotTreeDataProvider.fileExplorerRoot.collapsibleState,
            vscode.TreeItemCollapsibleState.Collapsed,
            'File Explorer must start collapsed'
        );
        shot('05-plots-tree');

        type FolderNode = {
            children?: Array<{ label?: string | { label?: string }; filename?: string; children?: unknown[]; contextValue?: string }>;
            label?: string | { label?: string };
            filename?: string;
            contextValue?: string;
        };
        const findFolder = (node: FolderNode, name: string): FolderNode | undefined => {
            const label = typeof node.label === 'string' ? node.label : node.label?.label;
            if (label === name || (node.filename && node.filename.endsWith(name))) {
                return node;
            }
            for (const child of node.children || []) {
                const hit = findFolder(child as FolderNode, name);
                if (hit) { return hit; }
            }
            return undefined;
        };

        const treeView = getPlotsTreeView();
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand('vsplotter.refreshExplorer')),
            120000,
            'refreshExplorer'
        );
        await sleep(800);
        assert.strictEqual(
            plotTreeDataProvider.fileExplorerRoot.collapsibleState,
            vscode.TreeItemCollapsibleState.Collapsed,
            'Refresh Explorer must leave File Explorer collapsed'
        );
        shot('06-explorer-refreshed');

        // Later nest / open-in-editor shots need media/data visible.
        if (treeView) {
            const dataFolder =
                findFolder(plotTreeDataProvider.fileExplorerRoot as FolderNode, 'data') ||
                findFolder(plotTreeDataProvider.fileExplorerRoot as FolderNode, 'media');
            if (dataFolder) {
                await treeView.reveal(dataFolder as any, {
                    expand: 2, focus: true, select: true
                }).then(() => undefined, () => undefined);
            } else {
                await treeView.reveal(plotTreeDataProvider.fileExplorerRoot, {
                    expand: 3, focus: true, select: true
                }).then(() => undefined, () => undefined);
            }
        }
        await sleep(800);

        // Context-menu "Open in VSCode Editor" on a File Explorer node opens the file
        // in a regular editor tab.
        const fileMap = plotTreeDataProvider.fileExplorerRoot.getFileItemMap();
        const fileItem =
            fileMap.get(SAMPLE_CSV) ??
            [...fileMap.entries()].find(
                ([p]) => path.resolve(p) === path.resolve(SAMPLE_CSV)
            )?.[1];
        assert.ok(fileItem, 'sampledata.csv must be present in the explorer file map');
        await vscode.commands.executeCommand('vsplotter.openFileInEditor', fileItem);
        await sleep(800);
        const active = vscode.window.activeTextEditor;
        assert.ok(active, 'expected an active text editor after Open in VSCode Editor');
        assert.strictEqual(
            path.resolve(active!.document.uri.fsPath),
            path.resolve(SAMPLE_CSV),
            'editor must show the tree node file'
        );
        shot('06b-open-in-editor');

        // Dashboards with files/match/glob nest under matching File Explorer files by default.
        const run001 = path.join(RUNS_DIR, 'run_001.csv');
        const nestFile =
            fileMap.get(run001) ??
            [...fileMap.entries()].find(
                ([p]) => path.resolve(p) === path.resolve(run001)
            )?.[1];
        assert.ok(nestFile, 'run_001.csv must be present in the explorer file map');
        const nestedDashboards = nestFile.children.filter(c => c.dashboardDef);
        assert.ok(
            nestedDashboards.length > 0,
            `expected nested dashboards under run_001.csv, got ${nestFile.children.map(c => String(c.label)).join(',') || '(none)'}`
        );
        // Close the editor so the Plots tree is the visual focus for the nest shot.
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor').then(
            () => undefined, () => undefined
        );
        await sleep(400);
        await vscode.commands.executeCommand('vsplotterPlots.focus').then(
            () => undefined, () => undefined
        );
        await sleep(400);
        if (treeView) {
            await treeView.reveal(nestFile as any, {
                expand: true, focus: true, select: false
            }).then(() => undefined, () => undefined);
            await sleep(400);
            await treeView.reveal(nestedDashboards[0] as any, {
                expand: false, focus: true, select: true
            }).then(() => undefined, () => undefined);
        }
        await sleep(1000);
        shot('06c-explorer-dashboard-nest');

        // Open Dashboard from a Plots tree folder node — same folderFilter as Explorer right-click.
        const runsFolder = findFolder(plotTreeDataProvider.fileExplorerRoot as FolderNode, 'runs');
        assert.ok(
            runsFolder && typeof runsFolder.filename === 'string',
            'runs folder must exist in the File Explorer tree'
        );
        assert.ok(
            isExplorerFolderTreeItem(runsFolder),
            `expected folder contextValue on runs node, got ${runsFolder.contextValue}`
        );
        assert.strictEqual(
            folderFilterFromOpenDashboardArg(runsFolder),
            path.resolve(runsFolder.filename!),
            'openDashboard arg helper must resolve the tree folder path'
        );

        const originalShowQuickPick = vscode.window.showQuickPick;
        vscode.window.showQuickPick = (async (items: unknown) => {
            const list = Array.isArray(items)
                ? items as Array<{ label?: string; def?: { name?: string } }>
                : [];
            return (
                list.find(i =>
                    i.def?.name === 'Runs (HTML report)' || i.label === 'Runs (HTML report)'
                ) || list[0]
            );
        }) as unknown as typeof vscode.window.showQuickPick;
        try {
            let opened = false;
            const openP = Promise.resolve(
                vscode.commands.executeCommand('vsplotter.openDashboard', runsFolder)
            ).then(() => {
                opened = true;
            });
            await withTimeout(openP, 25000, 'openDashboard(runs folder tree item)');
            assert.ok(opened, 'openDashboard(runs folder) timed out before completing');
        } finally {
            vscode.window.showQuickPick = originalShowQuickPick;
        }
        if (treeView) {
            await treeView.reveal(runsFolder as any, {
                expand: true, focus: true, select: true
            }).then(() => undefined, () => undefined);
        }
        await shotUntilPainted('06d-explorer-folder-open-dashboard', {
            maxMean: 0.32,
            attempts: 8,
            settleMs: 2000
        });

        await closePanels();
        await dismissNotifications();

        const originalFilePick = vscode.window.showQuickPick;
        vscode.window.showQuickPick = (async (items: unknown) => {
            const list = Array.isArray(items)
                ? items as Array<{ label?: string; genericKind?: string; def?: { name?: string } }>
                : [];
            return (
                list.find(i => i.label === 'Quick stats' || i.genericKind === 'stats') ||
                list.find(i => i.def?.name === 'Signal Summary') ||
                list[0]
            );
        }) as unknown as typeof vscode.window.showQuickPick;
        try {
            let openedFile = false;
            const openFileP = Promise.resolve(
                vscode.commands.executeCommand('vsplotter.openDashboard', vscode.Uri.file(SAMPLE_CSV))
            ).then(() => {
                openedFile = true;
            });
            await withTimeout(openFileP, 25000, 'openDashboard(sampledata.csv)');
            assert.ok(openedFile, 'openDashboard(file) timed out before completing');
        } finally {
            vscode.window.showQuickPick = originalFilePick;
        }
        await shotUntilPainted('06e-explorer-file-open-dashboard', {
            maxMean: 0.38,
            attempts: 8,
            settleMs: 2000
        });
        shot('08q-dashboard-generic-stats');

        // Reuse the open panel. Folder-scoped open of a runs dashboard must stay on
        // runs/* (Feature Showcase is the wrong pick here: folder filter drops
        // process.csv / sampledata.csv and the live view shows "source not found").
        const scopedHtml = await exportRenderedDashboard(
            'Runs (HTML report)',
            'runs-html-report-folder-scoped.html',
            ['Peak Temp', 'Sources:'],
            'static'
        );
        assert.ok(
            !/source not found/i.test(scopedHtml),
            'folder-scoped runs dashboard must not show missing composite sources'
        );
        const sourcesLine = scopedHtml.match(/Sources:\s*([^<\n]+)/);
        assert.ok(sourcesLine, 'folder-scoped export must include Sources meta line');
        const sources = sourcesLine![1];
        assert.ok(sources.includes('run_001'), `expected run_001 in Sources, got: ${sources}`);
        assert.ok(
            !/\bsampledata\.csv\b/i.test(sources),
            `folder filter must exclude sampledata.csv from Sources, got: ${sources}`
        );
        assert.ok(
            !/\btelemetry\.csv\b/i.test(sources),
            `folder filter must exclude telemetry.csv from Sources, got: ${sources}`
        );

        await closePanels();
        await dismissNotifications();
    });

    // Pack: dashboard  (matches --grep 'GUI regression.*dashboard')
    test('dashboard — registered HTML report and bundled samples', async () => {
        const dashboards = plotTreeDataProvider.getDashboards();
        assert.ok(dashboards.length > 0, 'expected at least one registered dashboard');

        // Programmatic export opens the named dashboard and only writes after dashboard.js
        // posts renderComplete. Inspecting the export catches blank/error renders.
        await exportRenderedDashboard(
            'Runs (HTML report)',
            'runs-report.html',
            ['run_001.csv', 'Peak Temp', 'Verdict: PASS']
        );
        shot('07-dashboard-html-report');

        // Dispose the dashboard webview before opening the next one to spare the renderer.
        await closePanels();

        await exportRenderedDashboard(
            'Signal Summary',
            'signal-summary.html',
            ['Signal Summary', 'Max Sin(x)', 'Sin+Cos | EnumTest']
        );
        shot('08-dashboard-sample');

        await closePanels();

        // Interactive export must remount plots with their real opts (series strokes,
        // numeric x scale) and serialized limit-corridor decor — regression for the
        // invisible plot line in exported parameterized dashboards.
        const interactiveHtml = await exportRenderedDashboard(
            'Parameterized Rolling',
            'parameterized-rolling-interactive.html',
            ['Parameterized rolling checks', 'VSPlotterPlotDecor'],
            'interactive'
        );
        const payload = parseInteractiveExportPayload(interactiveHtml);
        assert.ok(payload.plots.length >= 1, 'expected at least one exported plot');
        const plot = payload.plots[0];
        assert.ok(plot.data && plot.data.length >= 2, 'plot data must include x + y series');
        const series = plot.opts?.series || [];
        assert.ok(series.length >= 2, 'exported plot opts must include series definitions');
        assert.ok(
            typeof series[1].stroke === 'string' && series[1].stroke.length > 0,
            'exported Y series must keep its stroke color (invisible-line regression)'
        );
        assert.strictEqual(
            plot.opts?.scales?.x?.time, false,
            'exported x scale must stay numeric (not fall back to uPlot time axis)'
        );
        assert.ok(
            (plot.decor?.overlays || []).length >= 1,
            'limit corridor decor must be serialized into the export payload'
        );
        shot('08b-dashboard-parameterized-interactive');

        await closePanels();

        // Feature Showcase narrative: default FAIL from tight Pressure demo; Temp stays
        // on the accepted / parameterized story.
        const showcaseHtml = await exportRenderedDashboard(
            'Feature Showcase',
            'feature-showcase.html',
            [
                'Feature Showcase',
                'Primary run gates (expected FAIL)',
                'Peak pressure ≤ 2.4',
                'tempLimit',
                'Out of spec'
            ]
        );
        assert.ok(
            /Primary run gates \(expected FAIL\)[\s\S]*?check-fail|check-fail[\s\S]*?Primary run gates \(expected FAIL\)/.test(showcaseHtml) ||
            showcaseHtml.includes('expected FAIL — intentional tight Pressure'),
            'hero Primary run gates card must FAIL (expected) with the Pressure demo'
        );
        assert.ok(
            showcaseHtml.includes('Pressure with tight max=2.4') ||
            showcaseHtml.includes('Peak pressure ≤ 2.4'),
            'showcase export must include the intentional Pressure fail recipe'
        );
        assert.ok(
            !showcaseHtml.includes('Peak temp ≤ 120°'),
            'showcase must not use a hard-coded Temp ≤ 120 as the intentional fail'
        );
        shot('08c-dashboard-feature-showcase');
        // Leave a clean renderer for the format pack (plot webviews otherwise stay blank).
        await closePanels();
        await dismissNotifications();

        // Dashboard subplot layouts must match chart.html (not always-vertical stacks).
        // Widen the editor so horizontal/grid panels are readable in the PNG.
        await vscode.commands.executeCommand('workbench.action.closeSidebar').then(
            () => undefined, () => undefined
        );
        await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar').then(
            () => undefined, () => undefined
        );
        await sleep(600);
        const subplotHtml = await exportRenderedDashboard(
            'Subplot Layouts',
            'subplot-layouts.html',
            [
                'Horizontal Sin | Cos',
                'Grid Sin+Cos | EnumTest',
                'Vertical Sin | Cos',
                'dash-subplots-horizontal',
                'dash-subplots-grid',
                'dash-subplots-vertical'
            ]
        );
        assert.ok(
            subplotHtml.includes('dash-subplots-horizontal'),
            'horizontal layout must emit dash-subplots-horizontal wrapper'
        );
        assert.ok(
            subplotHtml.includes('dash-subplots-grid'),
            'grid layout must emit dash-subplots-grid wrapper'
        );
        assert.ok(
            subplotHtml.includes('dash-subplots-vertical'),
            'vertical layout must emit dash-subplots-vertical wrapper'
        );
        // Export PNGs must not be the collapsed ~90px hosts from span>columns.
        const subplotPngWidths = [...subplotHtml.matchAll(
            /data:image\/png;base64,([A-Za-z0-9+/=]+)/g
        )].map((m) => {
            const buf = Buffer.from(m[1].slice(0, 96), 'base64');
            return buf.readUInt32BE(16);
        });
        assert.ok(subplotPngWidths.length >= 4, 'subplot export must embed plot PNGs');
        for (const w of subplotPngWidths) {
            assert.ok(
                w >= 280,
                `subplot export PNG width ${w}px is too narrow (span/columns collapse?)`
            );
        }
        shot('08d-dashboard-subplot-layouts');
        await closePanels();
        await dismissNotifications();

        // Aggregate / both / sections — path labels in the File column and section headings.
        const aggHtml = await exportRenderedDashboard(
            'Runs (aggregate)',
            'runs-aggregate.html',
            ['Per-file summary', 'Temp overlay', 'Peak Temp', 'run_003/data.csv', 'run_004/data.csv', 'WARN']
        );
        assert.ok(
            aggHtml.includes('Per-file summary'),
            'aggregate mode must collapse stats into Per-file summary'
        );
        assert.ok(
            aggHtml.includes('run_003/data.csv') && aggHtml.includes('run_004/data.csv'),
            'aggregate File column must disambiguate shared data.csv basenames'
        );
        assert.ok(
            /badge-warn|summary-file badge-warn|>WARN</.test(aggHtml),
            'aggregate summary must include a WARN row (peak warn band on run_002)'
        );
        shot('08e-dashboard-runs-aggregate');
        await closePanels();

        await exportRenderedDashboard(
            'Runs (both)',
            'runs-both.html',
            ['Runs — combined view', 'Per-file summary', 'Temp / Pressure vs Time']
        );
        shot('08f-dashboard-runs-both');
        await closePanels();

        const sectionsHtml = await exportRenderedDashboard(
            'Runs (sections)',
            'runs-sections.html',
            ['Peak Temp']
        );
        const sectionRunFiles = listRunCsvFiles();
        assert.ok(
            sectionRunFiles.length >= 2,
            'sections shot needs multiple run CSVs'
        );
        for (const f of sectionRunFiles) {
            assert.ok(
                sectionsHtml.includes(f),
                `sections heading must include full path ${f}`
            );
        }
        shot('08g-dashboard-runs-sections');
        await closePanels();
        await dismissNotifications();

        await exportRenderedDashboard(
            'Runs (include pack)',
            'runs-include-pack.html',
            ['Runs — include pack', 'Peak Temp', 'Temp overlay', 'Temp / Pressure vs Time', 'Per-file summary']
        );
        shot('08i-dashboard-runs-include-pack');
        await closePanels();
        await dismissNotifications();

        const includeShellHtml = await exportRenderedDashboard(
            'Runs (HTML include shell)',
            'runs-html-include-shell.html',
            [
                'Runs — HTML include shell',
                'Thermal KPIs',
                'Thermal',
                'Charts pack',
                'Peak Temp',
                'Temp / Pressure vs Time'
            ]
        );
        assert.ok(
            /dash-rollup-card/.test(includeShellHtml),
            'HTML include shell must emit a section rollup card'
        );
        shot('08j-dashboard-html-include-shell');
        shot('08u-dashboard-section-rollup');
        await closePanels();
        await dismissNotifications();

        // Embedded dashboard grids must compile string cellClassRules (same as plot-standalone)
        // and carry those colors into static HTML export tables.
        const cellRulesHtml = await exportRenderedDashboard(
            'Grid cellClassRules',
            'grid-cell-class-rules.html',
            ['X with cellClassRules', 'Dashboard grid cellClassRules']
        );
        assert.ok(
            /class="[^"]*\bcell-info\b/.test(cellRulesHtml),
            'static export must apply cellClassRules classes (cell-info)'
        );
        assert.ok(
            /class="[^"]*\bcell-ok\b/.test(cellRulesHtml) ||
                /class="[^"]*\bcell-warning\b/.test(cellRulesHtml),
            'static export must apply cellClassRules classes (cell-ok or cell-warning)'
        );
        assert.ok(
            cellRulesHtml.includes('background-color') || cellRulesHtml.includes('backgroundColor'),
            'static export must embed grid cell styles'
        );
        // columnFilters (X < 12) → 30 sampledata rows; unfiltered would be 111.
        const tbodyMatch = cellRulesHtml.match(/<tbody>([\s\S]*?)<\/tbody>/);
        assert.ok(tbodyMatch, 'static export must include a grid tbody');
        const filteredRows = (tbodyMatch![1].match(/<tr\b/g) || []).length;
        assert.ok(
            filteredRows >= 25 && filteredRows <= 35,
            `columnFilters must reduce export rows (got ${filteredRows}, expected ~30 for X < 12)`
        );
        // Live panel (AG Grid) — colored X bands.
        await sleep(2000);
        await dismissNotifications();
        shot('08h-dashboard-grid-cell-class-rules');

        // Static export preview — same bands on <td class="cell-*"> (export regression).
        // Free horizontal space so the full-width export table isn't squeezed by chrome.
        await vscode.commands.executeCommand('workbench.action.closeSidebar').then(
            () => undefined, () => undefined
        );
        await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar').then(
            () => undefined, () => undefined
        );
        const exportPreview = await previewExportedHtmlInWebview(
            cellRulesHtml,
            'Export: Grid cellClassRules'
        );
        await sleep(2500);
        await dismissNotifications();
        shot('08k-dashboard-grid-cell-class-rules-export');
        exportPreview.dispose();
        await vscode.commands.executeCommand('vsplotterPlots.focus').then(
            () => undefined, () => undefined
        );

        const cellRulesInteractive = await exportRenderedDashboard(
            'Grid cellClassRules',
            'grid-cell-class-rules-interactive.html',
            ['X with cellClassRules'],
            'interactive'
        );
        const cellPayload = parseInteractiveExportPayload(cellRulesInteractive);
        assert.ok(Array.isArray(cellPayload.grids) && cellPayload.grids.length >= 1);
        const g0 = cellPayload.grids[0] as {
            columnClassRules?: Record<string, Record<string, string>>;
            styles?: Record<string, unknown>;
        };
        assert.ok(g0.columnClassRules && g0.columnClassRules.X, 'interactive payload keeps X cellClassRules');
        assert.ok(g0.styles && g0.styles['cell-info'], 'interactive payload keeps cell styles');
        await closePanels();
        await dismissNotifications();
    });

    test('dashboard — edit layout and JSON composites', async () => {
        await vscode.commands.executeCommand('workbench.action.closeSidebar').then(
            () => undefined, () => undefined
        );
        await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar').then(
            () => undefined, () => undefined
        );
        await sleep(600);

        await exportRenderedDashboard(
            'Signal Summary',
            'signal-summary-edit.html',
            ['Signal Summary', 'Max Sin(x)']
        );
        await vscode.commands.executeCommand('vsplotter.dashboardEditorAction', 'enter');
        await shotUntilPainted('08l-dashboard-edit-reorder-buttons', {
            maxMean: 0.42,
            attempts: 8,
            settleMs: 1500
        });
        await vscode.commands.executeCommand('vsplotter.dashboardEditorAction', 'moveDown');
        await sleep(800);
        shot('08m-dashboard-edit-drag');
        shot('08n-dashboard-edit-outline');
        await vscode.commands.executeCommand('vsplotter.dashboardEditorAction', 'deselect');
        await vscode.commands.executeCommand('vsplotter.dashboardEditorAction', 'inspectColumn', 'Sin(x)');
        await sleep(800);
        shot('08o-dashboard-edit-palette');
        await vscode.commands.executeCommand('vsplotter.dashboardEditorAction', 'select', 0);
        await sleep(400);
        shot('08p-dashboard-edit-inspector');

        await closePanels();
        await dismissNotifications();

        const originalGenericPick = vscode.window.showQuickPick;
        vscode.window.showQuickPick = (async (items: unknown) => {
            const list = Array.isArray(items)
                ? items as Array<{ label?: string; genericKind?: string }>
                : [];
            return (
                list.find(i => i.label === 'Quick stats' || i.genericKind === 'stats') ||
                list[0]
            );
        }) as unknown as typeof vscode.window.showQuickPick;
        try {
            let openedGeneric = false;
            const genericP = Promise.resolve(
                vscode.commands.executeCommand('vsplotter.openDashboard', vscode.Uri.file(SAMPLE_CSV))
            ).then(() => {
                openedGeneric = true;
            });
            await withTimeout(genericP, 25000, 'openDashboard(Quick stats)');
            assert.ok(openedGeneric, 'openDashboard(Quick stats) timed out before completing');
        } finally {
            vscode.window.showQuickPick = originalGenericPick;
        }
        await shotUntilPainted('08q-dashboard-generic-stats', {
            maxMean: 0.38,
            attempts: 8,
            settleMs: 2000
        });

        await closePanels();
        await dismissNotifications();

        const gateHtml = await exportRenderedDashboard(
            'Gate cards (JSON)',
            'gate-cards-json.html',
            ['Gate cards (JSON)', 'Peak temp', 'Overall acceptance', 'Thermal', 'Peak Temp']
        );
        assert.ok(
            /dash-gate-card/.test(gateHtml),
            'JSON gate export must emit dash-gate-card'
        );
        assert.ok(
            /dash-gate-kicker/.test(gateHtml) && /dash-gate-status/.test(gateHtml),
            'JSON gate export must emit recipe kicker + status chip'
        );
        assert.ok(
            /Warn band/.test(gateHtml) && /Max-only/.test(gateHtml),
            'JSON gate kicker must use HTML recipe categories, not the widget title'
        );
        assert.ok(
            /dash-gate-checks/.test(gateHtml) && /check-label/.test(gateHtml),
            'JSON gate export must keep nested check chrome + 12px label'
        );
        assert.ok(
            /dash-verdict/.test(gateHtml),
            'JSON verdict export must emit dash-verdict'
        );
        assert.ok(
            /dash-rollup-card/.test(gateHtml),
            'JSON rollup export must emit dash-rollup-card'
        );
        assert.ok(
            /dash-kpis/.test(gateHtml),
            'JSON kpis export must emit dash-kpis'
        );
        shot('08r-dashboard-json-gate-card');
        shot('08s-dashboard-verdict-widget');
        shot('08t-dashboard-kpis-band');

        await vscode.commands.executeCommand('vsplotter.dashboardEditorAction', 'enter');
        await sleep(1500);
        const kpiProbe = await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.dashboardEditorAction',
                'probeKpiItems'
            )),
            15000,
            'probeKpiItems'
        ) as {
            kpiHandles?: number;
            kpiRemoves?: number;
            kpiLabels?: string[];
            error?: string;
        };
        assert.ok(kpiProbe, 'KPI item probe timed out');
        assert.ok(!kpiProbe.error, kpiProbe.error || 'KPI item probe error');
        assert.strictEqual(kpiProbe.kpiHandles, 3, 'each KPI item needs a gripper');
        assert.strictEqual(kpiProbe.kpiRemoves, 3, 'each KPI item needs Remove');
        assert.deepStrictEqual(
            kpiProbe.kpiLabels,
            ['Peak Temp', '100° crossings', 'Peak ≤ 125°']
        );
        await sleep(400);
        shot('08v-dashboard-kpis-edit');

        const probe = await withTimeout(
            Promise.resolve(vscode.commands.executeCommand(
                'vsplotter.dashboardEditorAction',
                'probeInspector'
            )),
            15000,
            'probeInspector'
        ) as {
            titleFocused?: boolean;
            maxFocused?: boolean;
            minFocused?: boolean;
            limits?: { min?: number; max?: number; warnMax?: number } | null;
            title?: string;
            error?: string;
        };
        assert.ok(probe, 'inspector probe timed out');
        assert.ok(!probe.error, probe.error || 'inspector probe error');
        assert.strictEqual(probe.titleFocused, true, 'Title field must keep focus while typing');
        assert.strictEqual(probe.maxFocused, true, 'Max field must keep focus while typing');
        assert.strictEqual(probe.minFocused, true, 'Min field must keep focus while typing');
        assert.strictEqual(probe.limits && probe.limits.max, 130);
        assert.strictEqual(probe.limits && probe.limits.min, undefined);
        assert.strictEqual(probe.limits && probe.limits.warnMax, 120);
        assert.ok(probe.title && probe.title.endsWith('!'), 'typed title must stick');

        await closePanels();
        await dismissNotifications();
        await vscode.commands.executeCommand('vsplotterPlots.focus').then(
            () => undefined, () => undefined
        );
    });

    test('dashboard — table truncation note with full-file stat', async () => {
        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prev = cfg.inspect('dashboard.maxTableRows')?.globalValue;
        await cfg.update('dashboard.maxTableRows', 20, vscode.ConfigurationTarget.Global);
        try {
            const html = await exportRenderedDashboard(
                'Grid truncation',
                'grid-truncation.html',
                [
                    'Showing first 20 of 111 rows',
                    'vsplotter.dashboard.maxTableRows',
                    'Max X (full file)'
                ]
            );
            assert.ok(
                /43\.59/.test(html),
                'stat max(X) must use the full file (43.59), not the truncated prefix (~8)'
            );
            assert.ok(
                !html.includes('>8.25<') && !html.includes('>7.85<'),
                'truncated-prefix max(X) must not appear as the stat value'
            );
            shot('20-dashboard-table-truncated');
        } finally {
            await cfg.update(
                'dashboard.maxTableRows',
                prev === undefined ? undefined : prev,
                vscode.ConfigurationTarget.Global
            );
        }
    });

    // Pack: format  (matches --grep 'GUI regression.*(plot|grid)' via wording, and formats)
    test('format — convert .parquet then plot and grid from it', async () => {
        // After the dashboard pack the renderer is stressed and export toasts linger —
        // clear editors/notifications before opening a fresh plot webview.
        await closePanels();
        await dismissNotifications();
        await sleep(2500);
        installDemoHandlers();

        assert.ok(getFormatRegistry()?.resolveHandler(PARQUET_FILE), 'parquet handler must be registered');
        const data = await parseFile(PARQUET_FILE, { allowPrompt: false });
        assert.ok(data.headers.includes('temp'), 'expected converted temp column');
        assert.ok(data.rowData.length >= 10, 'expected converted rows');

        // Cheap reference-plugin assertion (vspexample still converts).
        assert.ok(getFormatRegistry()?.resolveHandler(VSPEX_FILE), 'vspexample handler must be registered');
        const vspexData = await parseFile(VSPEX_FILE, { allowPrompt: false });
        assert.ok(vspexData.headers.includes('temp'));

        const converted = path.join(
            vscode.workspace.workspaceFolders![0].uri.fsPath,
            '.vsplotter', 'converted', 'run.csv'
        );
        assert.ok(fs.existsSync(converted), `expected converted CSV at ${converted}`);

        const settings = PlotSettings.fromJSON({
            x: 'time',
            y: ['temp', 'pressure'],
            opts: { title: 'Sensors (.parquet → CSV)' } as any
        });
        // createChart resolves to undefined on success — race a done flag so we can
        // detect a true hang separately from the normal void return.
        await closePanels();
        await dismissNotifications();
        let chartDone = false;
        const chartP = Promise.resolve(
            vscode.commands.executeCommand(
                'vsplotter.createChart', vscode.Uri.file(PARQUET_FILE), settings
            )
        ).finally(() => { chartDone = true; });
        await withTimeout(chartP, 25000, 'createChart(parquet)');
        assert.ok(chartDone, 'createChart(parquet) timed out before completing');
        // Keep the plot webview as the only editor so the root-window shot is not a
        // blank text tab left over from opening .parquet in the explorer.
        await vscode.commands.executeCommand('workbench.action.closeOtherEditors').then(
            () => undefined, () => undefined
        );
        await sleep(800);
        await shotUntilPainted('09-plot-from-parquet', {
            maxMean: 0.32,
            attempts: 8,
            settleMs: 2500
        });

        await closePanels();
        await dismissNotifications();
        await sleep(1000);
        let gridDone = false;
        const gridP = Promise.resolve(
            vscode.commands.executeCommand(
                'vsplotter.createAGGrid', vscode.Uri.file(PARQUET_FILE)
            )
        ).finally(() => { gridDone = true; });
        await withTimeout(gridP, 20000, 'createAGGrid(parquet)');
        assert.ok(gridDone, 'createAGGrid(parquet) timed out before completing');
        await vscode.commands.executeCommand('workbench.action.closeOtherEditors').then(
            () => undefined, () => undefined
        );
        await sleep(800);
        await shotUntilPainted('10-grid-from-parquet', {
            maxMean: 0.32,
            attempts: 6,
            settleMs: 2500
        });
    });

    test('summary — screenshots written', async () => {
        const pngs = fs.readdirSync(SHOTS).filter(f => f.endsWith('.png')).sort();
        console.log('GUI regression screenshots:', pngs);
        // When DISPLAY is unset (plain `npm run test`) shots are skipped by design.
        if (process.env.DISPLAY) {
            assert.ok(pngs.length >= 10, `expected ≥10 screenshots in ${SHOTS}, found ${pngs.join(',')}`);
        }
    });
});
