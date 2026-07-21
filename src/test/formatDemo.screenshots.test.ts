/**
 * Headless UI smoke screenshots for custom file formats.
 * Run: xvfb-run -a npm run test -- --grep "Format demo screenshots"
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
} from '../vsplotter';
import {
    type FormatConversionHost,
    type ConversionSidecarRecord,
} from '../formats';

const EXT_ROOT = path.join(__dirname, '..', '..');
const SHOTS = path.join(EXT_ROOT, 'media', 'gifs', 'format-demo-shots');
const DEMO_DIR = path.join(EXT_ROOT, 'media', 'data', 'format-demo');
const PARQUET_FILE = path.join(DEMO_DIR, 'run.parquet');
const VSPEX_FILE = path.join(DEMO_DIR, 'run.vspexample');
const EXAMPLE_JSON = path.join(DEMO_DIR, 'vsplotter.formats.example.json');
const CONVERTER = path.join(DEMO_DIR, 'vspexample_to_table.js');
const EXPORTS = path.join(EXT_ROOT, '.vsplotter', 'gui-test-exports');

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

/** Wait until an export path exists and its size is stable above minBytes (avoids truncated reads). */
async function waitForStableExportFile(
    output: string,
    label: string,
    minBytes = 5000,
    timeoutMs = 30000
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
                assert.ok(html.length > minBytes, `${label} export was unexpectedly small`);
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

async function exportRenderedDashboard(): Promise<void> {
    fs.mkdirSync(EXPORTS, { recursive: true });
    const output = path.join(EXPORTS, 'format-demo.html');
    if (fs.existsSync(output)) {
        fs.unlinkSync(output);
    }

    await vscode.commands.executeCommand('vsplotter.exportDashboardTo', {
        name: 'Format Demo',
        output,
        scope: 'current',
        format: 'static'
    });

    const html = await waitForStableExportFile(output, 'Format Demo');
    assert.ok(!html.includes('Dashboard error:'), 'Format Demo rendered an error');
    for (const text of ['Custom format demo', 'Rows', 'Sensors from custom format']) {
        assert.ok(html.includes(text), `Format Demo export missing "${text}"`);
    }
}

suite('Format demo screenshots', function () {
    this.timeout(240000);

    let workspaceConfigPath = '';
    let originalWorkspaceConfig: string | undefined;
    let originalFormatHost: FormatConversionHost | undefined;

    suiteSetup(async () => {
        assert.ok(fs.existsSync(PARQUET_FILE), 'demo run.parquet missing');
        assert.ok(fs.existsSync(VSPEX_FILE), 'demo run.vspexample missing');
        assert.ok(fs.existsSync(CONVERTER), 'demo converter missing');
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

        // Dark theme for higher-contrast screenshots. Disable autoDetectColorScheme first
        // (the test host enables it, which otherwise ignores colorTheme under headless).
        await vscode.workspace.getConfiguration('window').update(
            'autoDetectColorScheme', false, vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('workbench').update(
            'colorTheme', 'Default Dark Modern', vscode.ConfigurationTarget.Global
        );
        await sleep(1500);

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
        // fileExtensions update fires onDidChangeConfiguration → syncFormatRegistry from
        // real settings (empty formatHandlers), which wipes the injected handler.
        installDemoHandlers();

        const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        assert.ok(root, 'workspace folder required for screenshot demo');
        workspaceConfigPath = path.join(root, '.vscode', 'vsplotter.json');
        originalWorkspaceConfig = fs.existsSync(workspaceConfigPath)
            ? fs.readFileSync(workspaceConfigPath, 'utf8')
            : undefined;
        fs.mkdirSync(path.dirname(workspaceConfigPath), { recursive: true });
        fs.copyFileSync(EXAMPLE_JSON, workspaceConfigPath);
        await plotTreeDataProvider.reloadAutoPlotConfigs(vscode);
        await sleep(800);
        installDemoHandlers();
        // Defensive: any prior config reload may have replaced the registry.
        if (!getFormatRegistry()?.resolveHandler(PARQUET_FILE)) {
            installDemoHandlers();
        }
        assert.ok(getFormatConversionHost(), 'conversion host must be available');
        assert.ok(getFormatRegistry()?.resolveHandler(PARQUET_FILE), 'parquet handler must be registered');
        assert.ok(getFormatRegistry()?.resolveHandler(VSPEX_FILE), 'vspexample handler must be registered');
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

    test('capture custom-format feature screenshots', async () => {
        // 1) Show example __formats__ config
        const cfgDoc = await vscode.workspace.openTextDocument(EXAMPLE_JSON);
        await vscode.window.showTextDocument(cfgDoc, { preview: false });
        await sleep(1200);
        shot('01-formats-config-json');

        // 2) Convert .parquet → CSV (built-in hyparquet)
        const data = await parseFile(PARQUET_FILE, { allowPrompt: false });
        assert.ok(data.headers.includes('temp'));
        assert.ok(data.rowData.length >= 10);

        const converted = path.join(
            vscode.workspace.workspaceFolders![0].uri.fsPath,
            '.vsplotter',
            'converted',
            'run.csv'
        );
        assert.ok(fs.existsSync(converted), `expected converted CSV at ${converted}`);

        const csvDoc = await vscode.workspace.openTextDocument(converted);
        await vscode.window.showTextDocument(csvDoc, { preview: false });
        await sleep(1000);
        shot('02-converted-csv');

        // 2b) Cheap assertion: .vspexample reference plugin still converts
        const vspexData = await parseFile(VSPEX_FILE, { allowPrompt: false });
        assert.ok(vspexData.headers.includes('temp'));
        assert.ok(vspexData.rowData.length >= 10);

        // 3) Plot via createPlotInfo + createChart with known settings (no quick-pick hang)
        const settings = PlotSettings.fromJSON({
            x: 'time',
            y: ['temp', 'pressure'],
            opts: { title: 'Sensors (.parquet → CSV)' } as any
        });
        // Pass settings explicitly so createChart skips interactive column picks.
        await withTimeout(
            Promise.resolve(
                vscode.commands.executeCommand(
                    'vsplotter.createChart',
                    vscode.Uri.file(PARQUET_FILE),
                    settings
                )
            ),
            25000,
            'createChart'
        );
        await sleep(4500);
        shot('03-plot-from-parquet');

        // 4) Grid from .parquet
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand('vsplotter.createAGGrid', vscode.Uri.file(PARQUET_FILE))),
            20000,
            'createAGGrid'
        );
        await sleep(3500);
        shot('04-grid-from-parquet');

        // 5) Plots tree — free sidebar space, refresh, reveal roots
        await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar').then(
            () => undefined, () => undefined
        );
        await vscode.commands.executeCommand('workbench.files.action.collapseExplorerFolders').then(
            () => undefined, () => undefined
        );
        await vscode.workspace.getConfiguration('vsplotter').update(
            'fileExplorerExcludePattern',
            'node_modules|\\.vscode-test|[/\\\\]out[/\\\\]|[/\\\\]dist[/\\\\]',
            vscode.ConfigurationTarget.Global
        );
        await withTimeout(
            Promise.resolve(vscode.commands.executeCommand('vsplotter.refreshExplorer')),
            90000,
            'refreshExplorer'
        );
        await vscode.commands.executeCommand('vsplotterPlots.focus');
        const treeView = getPlotsTreeView();
        if (treeView) {
            for (const root of [
                plotTreeDataProvider.fileExplorerRoot,
                plotTreeDataProvider.savedPlotsRoot,
                plotTreeDataProvider.dashboardsRoot,
                plotTreeDataProvider.formatsRoot
            ]) {
                await treeView.reveal(root, { expand: 1, focus: true, select: false }).then(
                    () => undefined, () => undefined
                );
            }
            await treeView.reveal(plotTreeDataProvider.fileExplorerRoot, {
                expand: 2, focus: true, select: true
            }).then(() => undefined, () => undefined);
        }
        await sleep(1200);
        shot('05-plots-tree');

        // 5b) Formats tree node — scroll to and focus the registered-converters root
        if (treeView) {
            await treeView.reveal(plotTreeDataProvider.formatsRoot, {
                expand: 2, focus: true, select: true
            }).then(() => undefined, () => undefined);
        }
        await sleep(1000);
        shot('05b-formats-node');

        // 6) Dashboard — open by exact name and wait for dashboard.js renderComplete via
        // programmatic export. Inspecting the HTML catches blank/error renders.
        await exportRenderedDashboard();
        shot('06-dashboard');

        // 7) Formats output channel
        const channel = vscode.window.createOutputChannel('VSPlotter Formats');
        channel.appendLine('[demo] Custom format screenshots');
        channel.appendLine(`[demo] Source: ${PARQUET_FILE}`);
        channel.appendLine(`[demo] Converted: ${converted}`);
        channel.appendLine(`[demo] Rows: ${data.rowData.length}`);
        channel.appendLine(`[demo] Headers: ${data.headers.join(', ')}`);
        channel.show(true);
        await sleep(1200);
        shot('07-formats-output-channel');

        const pngs = fs.readdirSync(SHOTS).filter(f => f.endsWith('.png')).sort();
        console.log('Screenshots written:', pngs);
        assert.ok(pngs.length >= 4, `expected ≥4 screenshots in ${SHOTS}, found ${pngs.join(',')}`);
    });
});
