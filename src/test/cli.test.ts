import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseArgs, flagStrings, flagBool, parseCountFlag } from '../cli/args';
import {
    escapeJsonForScript,
    stringifyForEmit,
    stringifySidecar,
    withStringCapContext,
    PRETTY_SIDECAR_MAX_BYTES
} from '../cli/serialize';
import { checkDashboard, checkExitCode, parseJsonChecks } from '../cli/checkDash';
import { listCatalog, parseListKind, formatListCatalogText } from '../cli/listCatalog';
import { evalDashExpr, buildDashExprCtx, plotFileDataToExprTable, capEvalExprResult, EVAL_EXPR_MAX_EVENTS, DASH_EXPR_TIMEOUT_MS } from '../cli/evalDashExpr';
import { emitPlot } from '../cli/emitPlot';
import { emitGrid } from '../cli/emitGrid';
import {
    resolveExtensionRoot,
    resolveDashboardTemplate,
    discoverExtensionRoot,
    pickNewestExtensionInstall,
    looksLikeVsplotterRoot
} from '../cli/paths';
import { runDoctor, formatDoctorText } from '../cli/doctor';
import {
    resolveCliDashboard,
    loadDashboardsCatalog,
    resolveCliDashboardFiles,
    defaultDashboardCatalogPaths,
    catalogAssetBaseDir
} from '../cli/resolveDash';
import { emitDashboard } from '../cli/emitDash';
import { startServeFolder } from '../cli/serveFolder';
import {
    buildCliDashPlotCache,
    cliDashPlotFingerprint,
    truncatePlotFileData,
    collectPlotWidgetsFromHtml
} from '../cli/buildDashPlot';
import { initCliFormats, parseCliFormatParams, loadFormatsConfigFile } from '../cli/initFormats';
import { printDashboardPdf, printHtmlPdf, resolveChromeExecutable } from '../cli/printPdf';
import { buildCliTablesBundle, plotFileDataToCliPayload } from '../cli/cliTables';
import {
    getFormatRegistry,
    getFormatConversionHost,
    getBuiltinFormatHandlers,
    isHyparquetAvailable,
    hyparquetEntryPath
} from '../formats';
import { parseFile } from '../vsplotter';
import * as vscode from 'vscode';

suite('VSPlotter CLI', () => {
    const root = resolveExtensionRoot();
    const tmpRoot = path.join(root, 'out', 'cli-test-tmp');

    suiteSetup(() => {
        fs.mkdirSync(tmpRoot, { recursive: true });
    });

    test('parseArgs plot flags', () => {
        const p = parseArgs([
            'plot',
            'a.csv',
            '--x',
            'Time',
            '--y',
            'Temp',
            'Pressure',
            '--out',
            'out/p'
        ]);
        assert.strictEqual(p.command, 'plot');
        assert.deepStrictEqual(p.positionals, ['a.csv']);
        assert.strictEqual(p.flags.x, 'Time');
        assert.deepStrictEqual(flagStrings(p.flags, 'y'), ['Temp', 'Pressure']);
        assert.strictEqual(p.flags.out, 'out/p');
    });

    test('parseArgs dash --check', () => {
        const p = parseArgs(['dash', 'gate-card', '--check', '--allow-warn']);
        assert.strictEqual(p.command, 'dash');
        assert.ok(flagBool(p.flags, 'check'));
        assert.ok(flagBool(p.flags, 'allow-warn'));
    });

    test('parseArgs pdf theme/mode/landscape', () => {
        const p = parseArgs([
            'dash',
            'gate-card',
            '--pdf',
            'out/g.pdf',
            '--pdf-theme',
            'dark',
            '--pdf-mode',
            'static',
            '--pdf-landscape',
            '--copy-source'
        ]);
        assert.strictEqual(p.flags.pdf, 'out/g.pdf');
        assert.strictEqual(p.flags['pdf-theme'], 'dark');
        assert.strictEqual(p.flags['pdf-mode'], 'static');
        assert.ok(flagBool(p.flags, 'pdf-landscape'));
        assert.ok(flagBool(p.flags, 'copy-source'));
    });

    test('parseArgs plot --pdf', () => {
        const p = parseArgs([
            'plot',
            'a.csv',
            '--x',
            'X',
            '--y',
            'Y',
            '--pdf',
            'out/a.pdf'
        ]);
        assert.strictEqual(p.command, 'plot');
        assert.strictEqual(p.flags.pdf, 'out/a.pdf');
    });

    test('emitDashboard embeds single-copy table bundle (no data/ by default)', async function () {
        this.timeout(30000);
        const outDir = path.join(tmpRoot, 'bundle-embed');
        const csv = path.join(root, 'media/data/sampledata.csv');
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: path.join(root, 'examples/cli/ci-gate-pass.json')
        });
        // Force files via override
        const indexPath = await emitDashboard({
            extensionRoot: root,
            resolved,
            fileOverrides: [csv],
            outDir
        });
        const html = fs.readFileSync(indexPath, 'utf8');
        assert.ok(html.includes('"payloads"'));
        assert.ok(html.includes('"aliases"'));
        // Each table payload should appear once (columnar), not triple-keyed rows
        const payloadsMatches = html.match(/"rowCount":/g) || [];
        assert.ok(payloadsMatches.length >= 1);
        assert.ok(!fs.existsSync(path.join(outDir, 'data')), 'data/ copy is opt-in');
        assert.ok(fs.existsSync(path.join(outDir, 'dashboard-print-dark.css')));
        assert.ok(html.includes('dashboard-print.css'));
        assert.ok(fs.existsSync(path.join(outDir, 'cli-webview-boot.js')));
        const boot = fs.readFileSync(path.join(outDir, 'cli-webview-boot.js'), 'utf8');
        assert.ok(boot.includes('vsp-pdf-theme-force'), 'PDF boot injects always-on theme CSS');
        assert.ok(boot.includes('applyLightPdfAxisInk'), 'PDF boot remaps light-theme axes');
    });

    test('emitDashboard plot cache honors subplots and datetime X', async function () {
        this.timeout(60000);
        const outDir = path.join(tmpRoot, 'plot-cache');
        const sample = path.join(root, 'media/data/sampledata.csv');
        const goog = path.join(root, 'media/data/finance/GOOG.csv');
        const catalog = path.join(tmpRoot, 'plot-cache-dash.json');
        fs.writeFileSync(
            catalog,
            JSON.stringify({
                __dashboards__: {
                    'CLI plot cache': {
                        title: 'CLI plot cache',
                        mode: 'per-file',
                        x: 'X',
                        files: [sample, goog],
                        widgets: [
                            {
                                type: 'plot',
                                title: 'Horizontal Sin|Cos',
                                x: 'X',
                                y: ['Sin(x)', 'Cos(x)'],
                                subplots: 'horizontal',
                                source: 'sampledata.csv'
                            },
                            {
                                type: 'plot',
                                title: 'GOOG close',
                                x: 'Date',
                                y: ['Adj Close'],
                                source: 'GOOG.csv'
                            },
                            {
                                type: 'plot',
                                title: 'Forced numeric Date',
                                x: 'Date',
                                y: ['Adj Close'],
                                xColumnType: 'number',
                                source: 'GOOG.csv'
                            }
                        ]
                    }
                }
            }),
            'utf8'
        );
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: catalog,
            name: 'CLI plot cache'
        });
        const indexPath = await emitDashboard({
            extensionRoot: root,
            resolved,
            outDir
        });
        const html = fs.readFileSync(indexPath, 'utf8');
        assert.ok(
            html.includes('__VSPLOTTER_CLI_PLOT_CACHE__'),
            'offline shell must embed prebuilt plot cache'
        );
        const m = html.match(
            /__VSPLOTTER_CLI_PLOT_CACHE__ = (.+?);\nwindow\.__VSPLOTTER_CLI_KIND__/s
        );
        assert.ok(m, 'plot cache script assignment');
        const cache = JSON.parse(m![1]) as Record<
            string,
            {
                subplotLayout?: string;
                subplots?: unknown[];
                xIsDatetime?: boolean;
                opts?: { scales?: { x?: { time?: boolean } } };
                data: number[][];
            }
        >;
        const entries = Object.values(cache);
        assert.ok(entries.length >= 3, `expected >=3 cached plots, got ${entries.length}`);

        const horizontal = entries.find(e => e.subplotLayout === 'horizontal');
        assert.ok(horizontal, 'horizontal subplot layout must be cached');
        assert.strictEqual(horizontal!.subplots!.length, 2);

        const datetime = entries.find(
            e => e.xIsDatetime === true && e.opts?.scales?.x?.time === true
        );
        assert.ok(datetime, 'ISO Date column must enable time scale');
        assert.ok(
            typeof datetime!.data[0][0] === 'number' && datetime!.data[0][0] > 1e9,
            'datetime X must be Unix seconds, not ISO strings'
        );

        const forcedKey = Object.keys(cache).find(k => {
            const w = JSON.parse(k).w;
            return w.xColumnType === 'number' && w.x === 'Date';
        });
        assert.ok(forcedKey, 'xColumnType:number plot must be cached under distinct fingerprint');
        assert.notStrictEqual(
            cache[forcedKey!].xIsDatetime,
            true,
            'xColumnType:number must not enable datetime axis'
        );
    });

    test('buildCliDashPlotCache fingerprint matches provider lookup shape', async function () {
        this.timeout(30000);
        const csv = path.join(root, 'media/data/sampledata.csv');
        const data = await parseFile(csv, { convertNumericColumns: true, allowPrompt: false });
        const abs = path.resolve(csv);
        const byAbs = new Map([[abs, truncatePlotFileData(data, 100000)]]);
        const def = {
            name: 'fp',
            mode: 'per-file' as const,
            x: 'X',
            files: [abs],
            widgets: [
                {
                    type: 'plot' as const,
                    x: 'X',
                    y: ['Sin(x)', 'Cos(x)'],
                    subplots: 'vertical'
                }
            ]
        };
        const cache = await buildCliDashPlotCache({ def, files: [abs], byAbs });
        const fp = cliDashPlotFingerprint('plot', [abs], {
            x: 'X',
            y: ['Sin(x)', 'Cos(x)'],
            subplots: 'vertical'
        });
        assert.ok(cache[fp], 'fingerprint from sanitizePlotWidget-shaped request must hit cache');
        assert.strictEqual(cache[fp].subplotLayout, 'vertical');
        assert.strictEqual(cache[fp].subplots!.length, 2);
    });

    test('collectPlotWidgetsFromHtml reads subplots and x-column-type', () => {
        const html = `
          <vsp-plot x="Date" y="Adj Close" x-column-type="datetime" datetime-timezone="utc"></vsp-plot>
          <vsp-plot
            x="Time" y="Temp,Pressure"
            subplots="grid"
            subplot-groups="Temp|Pressure"
            source="run_001.csv"></vsp-plot>
        `;
        const widgets = collectPlotWidgetsFromHtml(html);
        assert.strictEqual(widgets.length, 2);
        assert.strictEqual(widgets[0].xColumnType, 'datetime');
        assert.strictEqual(widgets[0].datetimeTimezone, 'utc');
        assert.deepStrictEqual(widgets[1].y, ['Temp', 'Pressure']);
        assert.strictEqual(widgets[1].subplots, 'grid');
        assert.deepStrictEqual(widgets[1].subplotGroups, [['Temp'], ['Pressure']]);
        assert.strictEqual(widgets[1].source, 'run_001.csv');

        const horizontalWidgets = collectPlotWidgetsFromHtml(
            '<vsp-plot x="X" y="Sin(x),Cos(x)" subplots="horizontal"></vsp-plot>'
        );
        assert.strictEqual(horizontalWidgets.length, 1);
        assert.strictEqual(horizontalWidgets[0].subplots, 'horizontal');
    });

    test('collectPlotWidgetsFromHtml reads precision into opts.axes', () => {
        const widgets = collectPlotWidgetsFromHtml(
            '<vsp-plot x="Time" y="Temp,Pressure" precision="4"></vsp-plot>'
        );
        assert.strictEqual(widgets.length, 1);
        assert.deepStrictEqual(widgets[0].opts, { axes: [{}, { precision: 4 }] });

        const bad = collectPlotWidgetsFromHtml(
            '<vsp-plot x="Time" y="Temp" precision="99"></vsp-plot>'
        );
        assert.strictEqual(bad[0].opts, undefined);
    });

    test('emitDashboard --copy-source writes data/', async function () {
        this.timeout(30000);
        const outDir = path.join(tmpRoot, 'copy-source');
        const csv = path.join(root, 'media/data/sampledata.csv');
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: path.join(root, 'examples/cli/ci-gate-pass.json')
        });
        await emitDashboard({
            extensionRoot: root,
            resolved,
            fileOverrides: [csv],
            outDir,
            copySource: true
        });
        assert.ok(fs.existsSync(path.join(outDir, 'data', 'sampledata.csv')));
    });

    test('plotFileDataToCliPayload is columnar-only (no rows dual-encode)', () => {
        const headers = ['X', 'Y', 'Z'];
        const rowData: Record<string, number>[] = [];
        for (let i = 0; i < 200; i++) {
            rowData.push({ X: i, Y: i * 2, Z: i * 3 });
        }
        const payload = plotFileDataToCliPayload({ headers, rowData, columnTypes: {} }, 0);
        assert.ok(payload.cols);
        assert.strictEqual(payload.rowCount, 200);
        assert.strictEqual((payload as { rows?: unknown }).rows, undefined);
        // Dual rows+cols roughly doubles JSON wire size (regression: IDE postMessage Invalid string length).
        const columnar = JSON.stringify(payload);
        const dual = JSON.stringify({ ...payload, rows: rowData });
        assert.ok(
            dual.length > columnar.length * 1.5,
            `expected dual rows+cols much larger (got ${dual.length} vs ${columnar.length})`
        );
    });

    test('buildCliTablesBundle aliases basename only when unique', () => {
        const payload = {
            headers: ['A'],
            cols: { A: [1, 2] },
            rowCount: 2,
            totalRows: 2,
            truncated: false
        };
        const a = path.join(tmpRoot, 'run', 'a.csv');
        const b = path.join(tmpRoot, 'other', 'a.csv');
        const map = new Map([
            [path.resolve(a), payload],
            [path.resolve(b), payload]
        ]);
        const { bundle, basenameCollisions } = buildCliTablesBundle([a, b], map);
        assert.deepStrictEqual(basenameCollisions, ['a.csv']);
        assert.ok(!bundle.aliases['a.csv'], 'ambiguous basename omitted');
        assert.ok(bundle.aliases[path.resolve(a)]);
    });

    test('printHtmlPdf dark theme when Chrome is available', async function () {
        this.timeout(120000);
        const chrome = resolveChromeExecutable();
        if (!chrome) {
            this.skip();
        }
        const outDir = path.join(tmpRoot, 'pdf-gate-dark');
        const pdfPath = path.join(tmpRoot, 'pdf-gate-dark.pdf');
        const resolved = resolveCliDashboard({ extensionRoot: root, ref: 'gate-card' });
        await emitDashboard({ extensionRoot: root, resolved, outDir });
        const written = await printHtmlPdf({
            htmlDir: outDir,
            pdfPath,
            chromePath: chrome,
            theme: 'dark',
            mode: 'live',
            timeoutMs: 90000
        });
        assert.strictEqual(written, path.resolve(pdfPath));
        assert.ok(fs.statSync(pdfPath).size > 1024);
    });

    test('checkDashboard expands vsp-include packs', async function () {
        this.timeout(30000);
        const dir = path.join(tmpRoot, 'include-check');
        fs.mkdirSync(dir, { recursive: true });
        const pack = {
            widgets: [
                {
                    type: 'check',
                    label: 'Include Peak Temp',
                    limits: { column: 'Temp', max: 200 }
                }
            ]
        };
        fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify(pack));
        const html = `<script type="application/vnd.vsplotter+json">
{"title":"Include check shell","mode":"per-file","x":"Time"}
</script>
<div><vsp-include src="pack.json"></vsp-include></div>`;
        const htmlPath = path.join(dir, 'shell.html');
        fs.writeFileSync(htmlPath, html);
        const csv = path.join(root, 'media/data/dashboards/runs/run_001.csv');
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: htmlPath
        });
        const result = await checkDashboard({
            extensionRoot: root,
            resolved,
            fileOverrides: [csv]
        });
        assert.ok(
            result.checks.some(c => c.label === 'Include Peak Temp' && c.kind === 'limits'),
            'expected check from included JSON pack'
        );
        assert.ok(result.parseCache instanceof Map);
        assert.notStrictEqual(result.verdict, 'FAIL');
    });

    test('checkDashboard source does not false-match path suffixes', async function () {
        this.timeout(30000);
        const dir = path.join(tmpRoot, 'source-suffix');
        fs.mkdirSync(dir, { recursive: true });
        // Shared headers; distinct Temp peaks so the bound file is observable.
        const goodCsv = path.join(dir, 'run_001.csv');
        const decoyCsv = path.join(dir, 'not_run_001.csv');
        fs.writeFileSync(
            goodCsv,
            'Time,Temp\n0,10\n1,20\n'
        );
        fs.writeFileSync(
            decoyCsv,
            'Time,Temp\n0,999\n1,999\n'
        );
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: path.join(root, 'examples/cli/ci-gate-pass.json')
        });
        // Override widgets via a tiny single-def that checks Temp max=50 on source run_001.csv
        const shell = path.join(dir, 'gate.json');
        fs.writeFileSync(
            shell,
            JSON.stringify({
                title: 'Suffix gate',
                mode: 'per-file',
                x: 'Time',
                files: [decoyCsv, goodCsv],
                widgets: [
                    {
                        type: 'check',
                        label: 'Temp band',
                        source: 'run_001.csv',
                        limits: { column: 'Temp', max: 50 }
                    }
                ]
            })
        );
        const r = resolveCliDashboard({ extensionRoot: root, ref: shell });
        const result = await checkDashboard({ extensionRoot: root, resolved: r });
        const check = result.checks.find(c => c.label === 'Temp band');
        assert.ok(check);
        assert.strictEqual(
            check!.status,
            'pass',
            'must bind run_001.csv (peak 20), not not_run_001.csv (peak 999)'
        );
    });

    test('checkDashboard source stem suffix matches run_*_data_002', async function () {
        this.timeout(30000);
        const dir = path.join(tmpRoot, 'source-stem');
        fs.mkdirSync(dir, { recursive: true });
        const csv = path.join(dir, 'run_20260729_data_002.csv');
        fs.writeFileSync(csv, 'Time,Temp\n0,10\n1,20\n');
        const shell = path.join(dir, 'gate.json');
        fs.writeFileSync(
            shell,
            JSON.stringify({
                title: 'Stem gate',
                mode: 'per-file',
                x: 'Time',
                files: [csv],
                widgets: [
                    {
                        type: 'check',
                        label: 'Temp band',
                        source: 'data_002',
                        limits: { column: 'Temp', max: 50 }
                    }
                ]
            })
        );
        const r = resolveCliDashboard({ extensionRoot: root, ref: shell });
        const result = await checkDashboard({
            extensionRoot: root,
            resolved: r,
            fileOverrides: [csv]
        });
        const check = result.checks.find(c => c.label === 'Temp band');
        assert.ok(check);
        assert.strictEqual(check!.status, 'pass', 'must resolve source data_002 via stem suffix');
    });

    test('resolveCliDashboardFiles match scan includes parquet when formats enabled', async function () {
        this.timeout(30000);
        const ws = path.join(tmpRoot, 'match-parquet-ws');
        fs.mkdirSync(path.join(ws, 'data'), { recursive: true });
        const parquetSrc = path.join(root, 'media/data/format-demo/run.parquet');
        const parquetCopy = path.join(ws, 'data', 'run.parquet');
        fs.copyFileSync(parquetSrc, parquetCopy);
        initCliFormats({ extensionRoot: root, workspaceRoot: ws });
        const prev = process.cwd();
        try {
            process.chdir(ws);
            const files = resolveCliDashboardFiles(
                {
                    name: 'Parquet match',
                    mode: 'per-file',
                    match: '.*run\\.parquet$'
                } as never,
                root
            );
            assert.ok(
                files.some((f: string) => f.endsWith('run.parquet')),
                `expected parquet in match scan, got: ${files.join(',')}`
            );
        } finally {
            process.chdir(prev);
        }
    });

    test('resolveChromeExecutable honors VSPLOTTER_CHROME', () => {
        const fake = path.join(tmpRoot, 'fake-chrome');
        fs.writeFileSync(fake, '#!/bin/sh\nexit 0\n');
        fs.chmodSync(fake, 0o755);
        const found = resolveChromeExecutable({ VSPLOTTER_CHROME: fake });
        assert.strictEqual(found, path.resolve(fake));
        assert.strictEqual(
            resolveChromeExecutable({ VSPLOTTER_CHROME: path.join(tmpRoot, 'missing-chrome-xyz') }),
            undefined
        );
        const noExec = path.join(tmpRoot, 'nonexec-chrome');
        fs.writeFileSync(noExec, '#!/bin/sh\nexit 0\n');
        fs.chmodSync(noExec, 0o644);
        assert.strictEqual(resolveChromeExecutable({ VSPLOTTER_CHROME: noExec }), undefined);
    });

    test('defaultDashboardCatalogPaths prefers bundled catalog under extensionRoot', () => {
        const foreignCwd = path.join(tmpRoot, 'foreign-cwd');
        fs.mkdirSync(foreignCwd, { recursive: true });
        const paths = defaultDashboardCatalogPaths(foreignCwd, root);
        const bundled = path.join(root, 'media/data/dashboards/vsplotter.dashboards.example.json');
        assert.ok(
            paths.some(p => path.resolve(p) === path.resolve(bundled)),
            'bundled example catalog must resolve from extensionRoot, not only cwd'
        );
    });

    test('resolveCliDashboard named dashboard from bundled catalog outside repo cwd', () => {
        const foreignCwd = path.join(tmpRoot, 'foreign-cwd-resolve');
        fs.mkdirSync(foreignCwd, { recursive: true });
        const prev = process.cwd();
        try {
            process.chdir(foreignCwd);
            const resolved = resolveCliDashboard({
                extensionRoot: root,
                ref: 'Runs (charts pack)'
            });
            assert.strictEqual(resolved.def.name, 'Runs (charts pack)');
        } finally {
            process.chdir(prev);
        }
    });

    test('printDashboardPdf gate-card when Chrome is available', async function () {
        this.timeout(120000);
        const chrome = resolveChromeExecutable();
        if (!chrome) {
            this.skip();
        }
        const outDir = path.join(tmpRoot, 'pdf-gate-card');
        const pdfPath = path.join(tmpRoot, 'pdf-gate-card.pdf');
        const resolved = resolveCliDashboard({ extensionRoot: root, ref: 'gate-card' });
        await emitDashboard({
            extensionRoot: root,
            resolved,
            outDir
        });
        const written = await printDashboardPdf({
            htmlDir: outDir,
            pdfPath,
            chromePath: chrome,
            virtualTimeBudgetMs: 10000
        });
        assert.strictEqual(written, path.resolve(pdfPath));
        assert.ok(fs.existsSync(pdfPath));
        assert.ok(fs.statSync(pdfPath).size > 1024, 'PDF should be non-trivial');
    });

    test('resolveDashboardTemplate gate-card', () => {
        const p = resolveDashboardTemplate(root, 'gate-card');
        assert.ok(fs.existsSync(p));
        assert.ok(p.endsWith('gate-card.html'));
    });

    test('checkDashboard gate-card intentional FAIL', async () => {
        const resolved = resolveCliDashboard({ extensionRoot: root, ref: 'gate-card' });
        const result = await checkDashboard({
            extensionRoot: root,
            resolved
        });
        assert.strictEqual(result.verdict, 'FAIL');
        assert.ok(result.checks.some(c => c.status === 'pass'));
        assert.ok(result.checks.some(c => c.status === 'fail'));
        assert.strictEqual(checkExitCode(result, false), 1);
        // Skeleton comment checks must not appear
        assert.ok(!result.checks.some(c => c.label === 'Value within band'));
    });

    test('checkDashboard sections mode evaluates every matched file', async function () {
        this.timeout(30000);
        const resolved = resolveCliDashboard({ extensionRoot: root, ref: 'Runs (sections)' });
        const result = await checkDashboard({
            extensionRoot: root,
            resolved,
            quiet: true
        });
        assert.ok(result.files.length >= 4, 'expected four run CSVs, got ' + result.files.length);
        const peak = result.checks.filter(c => c.label === 'Peak ≤ 125°');
        assert.ok(peak.length >= 4, 'one Peak check per file, got ' + peak.length);
        assert.ok(peak.some(c => c.status === 'fail'), 'run_003/004 exceed 125°');
        assert.ok(peak.some(c => c.status === 'pass'), 'run_001/002 stay ≤ 125°');
        assert.strictEqual(result.verdict, 'FAIL');
        assert.strictEqual(checkExitCode(result, false), 1);
        assert.ok(peak.every(c => !!c.file), 'each per-file row carries the file path');
    });

    test('resolveCliDashboard single-def JSON file', () => {
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: path.join(root, 'examples/cli/ci-gate-pass.json')
        });
        assert.ok(resolved.def.widgets?.some(w => w.type === 'check'));
        assert.ok(!resolved.htmlPath);
    });

    test('resolveCliDashboard catalog by --name', () => {
        const catalogPath = path.join(root, 'examples/cli/ci-gates.json');
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: catalogPath,
            name: 'CI Gate FAIL'
        });
        assert.strictEqual(resolved.def.name, 'CI Gate FAIL');
    });

    test('resolveCliDashboard name via --settings', () => {
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: 'CI Gate WARN',
            settingsPath: path.join(root, 'examples/cli/ci-gates.json')
        });
        assert.strictEqual(resolved.def.name, 'CI Gate WARN');
    });

    test('loadDashboardsCatalog example file expands includes', () => {
        const example = path.join(root, 'media/data/dashboards/vsplotter.dashboards.example.json');
        const loaded = loadDashboardsCatalog(example, root);
        assert.ok(loaded.catalog.has('Runs (per file)'));
        const def = loaded.catalog.get('Runs (per file)')!;
        assert.ok((def.widgets?.length || 0) > 4, 'include packs expand into widgets');
    });

    test('catalogAssetBaseDir treats .vscode/vsplotter.json as workspace-relative', () => {
        assert.strictEqual(
            catalogAssetBaseDir('/ws/.vscode/vsplotter.json'),
            path.normalize('/ws')
        );
        assert.strictEqual(
            catalogAssetBaseDir('/ws/vsplotter.json'),
            path.normalize('/ws')
        );
    });

    test('resolveCliDashboard by name finds html under .vscode/dashboards', () => {
        const ws = path.join(tmpRoot, 'vscode-html-name');
        const vscodeDir = path.join(ws, '.vscode');
        const dashDir = path.join(vscodeDir, 'dashboards');
        fs.mkdirSync(dashDir, { recursive: true });
        const htmlPath = path.join(dashDir, 'finance-dashboard.html');
        fs.writeFileSync(
            htmlPath,
            `<!DOCTYPE html><html><body>
<script type="application/vnd.vsplotter+json" id="vsp-dashboard">
{"title":"Finance Dashboard","x":"Date","files":[]}
</script>
<div>hi</div></body></html>`
        );
        const settingsPath = path.join(vscodeDir, 'vsplotter.json');
        fs.writeFileSync(
            settingsPath,
            JSON.stringify({
                __dashboards__: {
                    'Finance Dashboard': {
                        title: 'Finance Dashboard',
                        html: '.vscode/dashboards/finance-dashboard.html'
                    }
                }
            })
        );

        const loaded = loadDashboardsCatalog(settingsPath, root);
        assert.ok(
            loaded.searchRoots.some(r => path.normalize(r) === path.normalize(ws)),
            `expected workspace root in searchRoots, got ${loaded.searchRoots.join(', ')}`
        );
        assert.ok(
            !loaded.searchRoots.includes(path.join(ws, '.vscode', '.vscode', 'dashboards')),
            'must not nest .vscode/.vscode/dashboards'
        );

        const prevCwd = process.cwd();
        try {
            process.chdir(ws);
            const resolved = resolveCliDashboard({
                extensionRoot: root,
                ref: 'Finance Dashboard',
                settingsPath: settingsPath
            });
            assert.ok(resolved.htmlPath);
            assert.strictEqual(path.normalize(resolved.htmlPath!), path.normalize(htmlPath));
            assert.ok((resolved.htmlBody || '').includes('hi'));
        } finally {
            process.chdir(prevCwd);
        }
    });

    test('resolveCliDashboard HTML shell loads peer catalog for dashboard= includes', () => {
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: 'runs-include-shell'
        });
        assert.ok(resolved.htmlPath?.endsWith('runs-include-shell.html'));
        assert.ok(
            resolved.catalog.has('Runs (charts pack)'),
            'peer catalog must expose named JSON packs for <vsp-include dashboard="…">'
        );
    });

    test('emitDashboard HTML shell resolves src + dashboard= includes', async function () {
        this.timeout(30000);
        const outDir = path.join(tmpRoot, 'include-shell');
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: path.join(root, 'media/data/dashboards/runs-include-shell.html')
        });
        const indexPath = await emitDashboard({
            extensionRoot: root,
            resolved,
            fileOverrides: [path.join(root, 'media/data/dashboards/runs/run_001.csv')],
            outDir
        });
        assert.ok(fs.existsSync(indexPath));
        const payload = JSON.parse(
            fs.readFileSync(path.join(outDir, 'dashboard-payload.json'), 'utf8')
        );
        assert.ok(payload.htmlIncludes, 'htmlIncludes stamped for offline hydrate');
        const slots = Object.keys(payload.htmlIncludes);
        assert.ok(slots.length >= 2, `expected ≥2 include slots, got ${slots.join(',')}`);
        const allWidgets = slots.flatMap((id: string) => payload.htmlIncludes[id] || []);
        assert.ok(allWidgets.some((w: { label?: string }) => w.label === 'Peak Temp'));
        assert.ok(allWidgets.some((w: { type?: string }) => w.type === 'plot'));
    });

    test('parseJsonChecks reads limits, when, and expr', () => {
        const parsed = parseJsonChecks([
            { type: 'check', label: 'Peak', limits: { column: 'Temp', max: 125 } },
            {
                type: 'check',
                label: 'When',
                when: {
                    window: { source: 'process.csv', column: 'State', equals: 'RUN' },
                    measure: { source: 'telemetry.csv', column: 'Temp', agg: 'max', max: 125 }
                }
            },
            { type: 'check', label: 'Expr', value: 'max(col("Temp")) <= 125' },
            {
                type: 'check',
                label: 'Invalid when falls through to limits',
                when: { window: { source: 'x' } } as never,
                limits: { column: 'Temp', max: 125 }
            },
            { type: 'stat', label: 'x', value: '1' } as never
        ]);
        assert.strictEqual(parsed.length, 4);
        assert.ok(parsed[0].limits);
        assert.ok(parsed[1].when);
        assert.strictEqual(parsed[2].value, 'max(col("Temp")) <= 125');
        assert.ok(parsed[3].limits, 'invalid when must not block limits');
        assert.strictEqual(parsed[3].when, undefined);
    });

    test('parseJsonChecks flattens gate and kpis nested checks', () => {
        const parsed = parseJsonChecks([
            {
                type: 'gate',
                title: 'Peak temp',
                y: ['Temp'],
                limits: { column: 'Temp', max: 125 },
                checks: [{ type: 'check', label: 'extra', value: 'true' }]
            } as never,
            {
                type: 'kpis',
                items: [
                    { type: 'stat', label: 'x', value: '1' },
                    { type: 'check', label: 'kpi', limits: { column: 'Pressure', max: 3 } }
                ]
            } as never
        ]);
        assert.ok(parsed.length >= 3);
        assert.ok(parsed.some(c => c.limits && c.limits.column === 'Temp'));
        assert.ok(parsed.some(c => c.label === 'extra'));
        assert.ok(parsed.some(c => c.label === 'kpi'));
    });

    test('parseVspChecks keeps expr with > inside quotes', async () => {
        const html = `
          <vsp-check label="Has crossings"
            expr="crossings(col('Temp'), 100).length > 0"
            detail="crossings(col('Temp'), 100).length + ' crossings'"></vsp-check>
          <vsp-check label="Entity gt"
            expr="countWhere(col('Temp'), v =&gt; v &gt; 110) &gt; 0"></vsp-check>
        `;
        const outDir = path.join(tmpRoot, 'gt-expr-html');
        fs.mkdirSync(outDir, { recursive: true });
        const htmlPath = path.join(outDir, 'gt-check.html');
        fs.writeFileSync(
            htmlPath,
            `<!--vsplotter\n{"mode":"per-file","x":"Time"}\n-->\n${html}`
        );
        const run001 = path.join(root, 'media/data/dashboards/runs/run_001.csv');
        const resolved = resolveCliDashboard({ extensionRoot: root, ref: htmlPath });
        const result = await checkDashboard({
            extensionRoot: root,
            resolved,
            fileOverrides: [run001]
        });
        const has = result.checks.find(c => c.label === 'Has crossings');
        const ent = result.checks.find(c => c.label === 'Entity gt');
        assert.ok(has, 'quoted > must not truncate vsp-check attrs');
        assert.strictEqual(has!.kind, 'expr');
        assert.strictEqual(has!.status, 'pass', JSON.stringify(has));
        assert.ok(ent);
        assert.strictEqual(ent!.status, 'pass', JSON.stringify(ent));
    });

    test('checkDashboard JSON single-def PASS', async () => {
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: path.join(root, 'examples/cli/ci-gate-pass.json')
        });
        const result = await checkDashboard({ extensionRoot: root, resolved });
        assert.strictEqual(result.verdict, 'PASS');
        assert.ok(result.checks.some(c => c.kind === 'limits' && c.status === 'pass'));
        assert.strictEqual(checkExitCode(result, false), 0);
    });

    test('checkDashboard JSON catalog name FAIL', async () => {
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: 'CI Gate FAIL',
            settingsPath: path.join(root, 'examples/cli/ci-gates.json')
        });
        const result = await checkDashboard({ extensionRoot: root, resolved });
        assert.strictEqual(result.verdict, 'FAIL');
        assert.strictEqual(checkExitCode(result, true), 1);
    });

    test('checkDashboard named example with --files', async () => {
        const example = path.join(root, 'media/data/dashboards/vsplotter.dashboards.example.json');
        const run001 = path.join(root, 'media/data/dashboards/runs/run_001.csv');
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: 'Runs (per file)',
            settingsPath: example
        });
        const result = await checkDashboard({
            extensionRoot: root,
            resolved,
            fileOverrides: [run001]
        });
        // Declarative limits and expr checks both evaluate in Node
        assert.ok(result.checks.some(c => c.kind === 'limits' && c.status === 'pass'));
        assert.ok(result.checks.some(c => c.kind === 'expr' && c.status === 'pass'));
        assert.ok(!result.checks.some(c => c.kind === 'expr' && c.status === 'skip'));
        assert.notStrictEqual(result.verdict, 'FAIL');
    });

    test('checkDashboard evaluates JSON expr gates', async () => {
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: path.join(root, 'examples/cli/ci-gate-expr.json')
        });
        const result = await checkDashboard({ extensionRoot: root, resolved });
        assert.strictEqual(result.verdict, 'PASS');
        assert.ok(result.checks.every(c => c.kind === 'expr' && c.status === 'pass'));
        assert.strictEqual(checkExitCode(result, false), 0);
    });

    test('checkDashboard evaluates when + src() expr', async () => {
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: path.join(root, 'examples/cli/ci-gate-when.json')
        });
        const result = await checkDashboard({ extensionRoot: root, resolved });
        assert.strictEqual(result.verdict, 'PASS', JSON.stringify(result.checks, null, 2));
        assert.ok(result.checks.some(c => c.kind === 'when' && c.status === 'pass'));
        assert.ok(result.checks.some(c => c.kind === 'expr' && c.status === 'pass'));
    });

    test('checkDashboard HTML split-run when/expr', async function () {
        this.timeout(30000);
        const processCsv = path.join(root, 'media/data/dashboards/split/process.csv');
        const telemetryCsv = path.join(root, 'media/data/dashboards/split/telemetry.csv');
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: 'split-run'
        });
        const result = await checkDashboard({
            extensionRoot: root,
            resolved,
            fileOverrides: [processCsv, telemetryCsv]
        });
        assert.ok(result.checks.some(c => c.kind === 'when' && c.status === 'pass'));
        assert.ok(result.checks.some(c => c.kind === 'expr' && c.status === 'pass'));
        assert.ok(result.checks.some(c => c.kind === 'timing'));
        assert.notStrictEqual(result.verdict, 'FAIL', JSON.stringify(result.checks, null, 2));
    });

    test('evalDashExpr sandboxes col/max helpers', () => {
        const table = plotFileDataToExprTable('/tmp/t.csv', {
            headers: ['Temp'],
            rowData: [{ Temp: 10 }, { Temp: 20 }, { Temp: 15 }],
            columnTypes: { Temp: 'number' }
        });
        const ctx = buildDashExprCtx({
            primary: table,
            tablesByAbs: new Map([[table.file, table]])
        });
        assert.strictEqual(evalDashExpr('max(col("Temp"))', ctx), 20);
        assert.strictEqual(evalDashExpr('max(col("Temp")) <= 25', ctx), true);
    });

    test('evalDashExpr interrupts a runaway expression (timeout, not hang)', function () {
        // D1: a runaway expression must terminate, not hang dash --check / the host.
        this.timeout(DASH_EXPR_TIMEOUT_MS + 10000);
        const table = plotFileDataToExprTable('/tmp/t.csv', {
            headers: ['Temp'],
            rowData: [{ Temp: 1 }],
            columnTypes: { Temp: 'number' }
        });
        const ctx = buildDashExprCtx({ primary: table, tablesByAbs: new Map([[table.file, table]]) });
        const started = Date.now();
        assert.throws(() => evalDashExpr('(function(){ while (true) {} })()', ctx));
        const elapsed = Date.now() - started;
        assert.ok(
            elapsed < DASH_EXPR_TIMEOUT_MS + 5000,
            `expected timeout near ${DASH_EXPR_TIMEOUT_MS}ms, took ${elapsed}ms`
        );
        // A normal expression still evaluates after the timeout path.
        assert.strictEqual(evalDashExpr('max(col("Temp"))', ctx), 1);
    });

    test('evalDashExpr src() does not false-match path suffixes', () => {
        const good = plotFileDataToExprTable('/data/run_001.csv', {
            headers: ['Temp'],
            rowData: [{ Temp: 10 }],
            columnTypes: { Temp: 'number' }
        });
        const decoy = plotFileDataToExprTable('/data/not_run_001.csv', {
            headers: ['Temp'],
            rowData: [{ Temp: 999 }],
            columnTypes: { Temp: 'number' }
        });
        const tablesByAbs = new Map([
            [decoy.file, decoy],
            [good.file, good]
        ]);
        const ctx = buildDashExprCtx({ primary: good, tablesByAbs });
        assert.strictEqual(
            evalDashExpr("max(src('run_001.csv').col('Temp'))", ctx),
            10
        );
        assert.throws(() => evalDashExpr("src('missing.csv').col('Temp')", ctx));
    });

    test('plotFileDataToExprTable shares columnar refs (no per-eval slice)', () => {
        const col = [1, 2, 3, 4, 5];
        const data = {
            headers: ['Temp'],
            rowData: [] as Array<Record<string, number>>,
            cols: { Temp: col },
            columnTypes: { Temp: 'number' as const }
        };
        const table = plotFileDataToExprTable('/tmp/shared.csv', data);
        assert.strictEqual(table.cols.Temp, col);
        const huge = Array.from({ length: EVAL_EXPR_MAX_EVENTS + 50 }, (_, i) => ({ index: i }));
        const capped = capEvalExprResult(huge) as unknown[];
        assert.strictEqual(capped.length, EVAL_EXPR_MAX_EVENTS);
        assert.strictEqual((capped as { truncated?: boolean }).truncated, true);
        assert.strictEqual((capped as { total?: number }).total, huge.length);
    });

    test('parseListKind aliases', () => {
        assert.strictEqual(parseListKind(undefined), 'all');
        assert.strictEqual(parseListKind('dash'), 'dashboards');
        assert.strictEqual(parseListKind('formats'), 'formats');
        assert.throws(() => parseListKind('nope'));
    });

    test('listCatalog returns dashboards formats templates', () => {
        initCliFormats({ extensionRoot: root });
        const all = listCatalog({ extensionRoot: root, kind: 'all' });
        assert.ok((all.dashboards?.length || 0) > 0, 'bundled dashboards');
        assert.ok(all.dashboards!.some(d => d.name === 'Runs (charts pack)'));
        assert.ok((all.templates?.length || 0) >= 5, 'bundled templates');
        assert.ok(all.templates!.some(t => t.id === 'gate-card'));
        assert.ok((all.formats?.length || 0) >= 1, 'builtin parquet');
        const text = formatListCatalogText(all, root);
        assert.ok(text.includes('Dashboards'));
        assert.ok(text.includes('Templates'));
        assert.ok(text.includes('vsplotter dash <name>'));
        assert.ok(text.includes("'Runs (charts pack)'"), 'names with spaces/parens are shell-quoted');
        assert.ok(text.includes('|'), 'columns delimited with |');
        assert.ok(text.includes('KIND'), 'table header includes KIND');
        assert.ok(!text.includes('From '), 'no per-catalog tree grouping');
    });

    test('shellQuote only quotes when needed', async () => {
        const { shellQuote } = await import('../cli/listCatalog.js');
        assert.strictEqual(shellQuote('gate-card'), 'gate-card');
        assert.strictEqual(shellQuote('Runs (both)'), "'Runs (both)'");
        assert.strictEqual(shellQuote("it's"), `'it'\\''s'`);
    });

    test('parseArgs list command', () => {
        const p = parseArgs(['list', 'templates', '--json']);
        assert.strictEqual(p.command, 'list');
        assert.deepStrictEqual(p.positionals, ['templates']);
        assert.strictEqual(p.flags.json, true);
    });

    test('parseArgs doctor command', () => {
        const p = parseArgs(['doctor', '--json']);
        assert.strictEqual(p.command, 'doctor');
        assert.strictEqual(p.flags.json, true);
    });

    test('parseArgs serve command', () => {
        const p = parseArgs(['serve', 'out/g', '--port', '7790']);
        assert.strictEqual(p.command, 'serve');
        assert.deepStrictEqual(p.positionals, ['out/g']);
        assert.strictEqual(p.flags.port, '7790');
    });

    test('discoverExtensionRoot prefers VSPLOTTER_ROOT over cwd decoys', () => {
        const foreign = path.join(tmpRoot, 'doctor-foreign-cwd');
        fs.mkdirSync(foreign, { recursive: true });
        const found = discoverExtensionRoot({
            cwd: foreign,
            env: { ...process.env, VSPLOTTER_ROOT: root },
            cliPackageRoot: path.join(foreign, 'not-a-package')
        });
        assert.strictEqual(found.via, 'env');
        assert.strictEqual(path.resolve(found.root), path.resolve(root));
    });

    test('discoverExtensionRoot finds node_modules/vsplotter from cwd', () => {
        const project = path.join(tmpRoot, 'nm-project');
        const nm = path.join(project, 'node_modules', 'vsplotter');
        fs.mkdirSync(path.join(nm, 'media'), { recursive: true });
        fs.writeFileSync(path.join(nm, 'package.json'), JSON.stringify({ name: 'vsplotter', version: '0.0.0' }));
        fs.writeFileSync(path.join(nm, 'media', 'chart.html'), '<html></html>');
        const found = discoverExtensionRoot({
            cwd: project,
            env: {},
            cliPackageRoot: path.join(project, 'missing-cli-root'),
            homedir: path.join(tmpRoot, 'empty-home')
        });
        assert.strictEqual(found.via, 'node_modules');
        assert.strictEqual(path.resolve(found.root), path.resolve(nm));
    });

    test('pickNewestExtensionInstall prefers highest semver', () => {
        const extRoot = path.join(tmpRoot, 'fake-ext');
        const older = path.join(extRoot, 'rafaelarvelo.vsplotter-1.9.0');
        const newer = path.join(extRoot, 'rafaelarvelo.vsplotter-1.10.4');
        for (const d of [older, newer]) {
            fs.mkdirSync(path.join(d, 'media'), { recursive: true });
            fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'vsplotter' }));
            fs.writeFileSync(path.join(d, 'media', 'chart.html'), '<html></html>');
        }
        assert.strictEqual(pickNewestExtensionInstall(extRoot), newer);
    });

    test('discoverExtensionRoot finds cursor extension folder', () => {
        // Isolate outside the repo so cwd walk cannot hit /workspace.
        const island = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-discover-'));
        const home = path.join(island, 'fake-home');
        const ext = path.join(home, '.cursor', 'extensions', 'rafaelarvelo.vsplotter-1.10.4');
        fs.mkdirSync(path.join(ext, 'media'), { recursive: true });
        fs.writeFileSync(path.join(ext, 'package.json'), JSON.stringify({ name: 'vsplotter' }));
        fs.writeFileSync(path.join(ext, 'media', 'chart.html'), '<html></html>');
        const found = discoverExtensionRoot({
            cwd: path.join(island, 'nowhere'),
            env: {},
            cliPackageRoot: path.join(island, 'missing-cli'),
            homedir: home
        });
        assert.strictEqual(found.via, 'cursor-extension');
        assert.strictEqual(path.resolve(found.root), path.resolve(ext));
    });

    test('runDoctor reports healthy install', () => {
        initCliFormats({ extensionRoot: root });
        const report = runDoctor({
            explicit: root,
            cwd: tmpRoot
        });
        assert.ok(report.ok, formatDoctorText(report));
        assert.strictEqual(report.rootVia, 'flag');
        assert.ok(report.checks.some(c => c.id === 'root' && c.ok));
        assert.ok(
            report.checks.some(
                c => c.id === 'hyparquet' && c.ok && /available \(built-in Parquet registered\)/.test(c.detail)
            ),
            formatDoctorText(report)
        );
        assert.ok(looksLikeVsplotterRoot(report.root!));
        const text = formatDoctorText(report);
        assert.ok(text.includes('OK'));
    });

    test('runDoctor includes --settings catalog candidate', () => {
        const settings = path.join(root, 'examples/cli/ci-gates.json');
        const report = runDoctor({
            explicit: root,
            cwd: tmpRoot,
            settingsPath: settings
        });
        assert.ok(report.catalogs.some(c => c.path === path.resolve(tmpRoot, settings) || c.path === path.resolve(settings)));
        assert.ok(report.catalogs.some(c => c.exists && c.path.endsWith('ci-gates.json')));
    });

    test('runDoctor fails when root missing', () => {
        const island = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-doctor-miss-'));
        const report = runDoctor({
            cwd: path.join(island, 'empty'),
            env: {},
            cliPackageRoot: path.join(island, 'missing'),
            homedir: path.join(island, 'no-home')
        });
        assert.strictEqual(report.ok, false, formatDoctorText(report));
        assert.ok(report.rootError);
    });

    test('resolveExtensionRoot still works', () => {
        assert.ok(looksLikeVsplotterRoot(resolveExtensionRoot(root)));
    });

    test('emitPlot writes index.html', async function () {
        this.timeout(20000);
        const outDir = path.join(tmpRoot, 'plot');
        const indexPath = await emitPlot({
            extensionRoot: root,
            files: [path.join(root, 'media/data/sampledata.csv')],
            x: 'X',
            y: ['Sin(x)'],
            outDir,
            title: 'CLI test plot'
        });
        assert.ok(fs.existsSync(indexPath));
        const html = fs.readFileSync(indexPath, 'utf8');
        assert.ok(html.includes('__VSPLOTTER_CLI_PAYLOAD__'));
        assert.ok(html.includes('cli-webview-boot.js'));
        assert.ok(/<body[^>]*class="vsplotter-cli"/.test(html), 'CLI plot HTML marks body.vsplotter-cli');
        assert.ok(fs.existsSync(path.join(outDir, 'plot-info.json')));
    });

    test('emitPlot rejects a nonexistent --y column (no silent exit 0)', async function () {
        // C2: a bad column must fail, not write a broken empty-series plot and exit 0.
        this.timeout(20000);
        await assert.rejects(
            emitPlot({
                extensionRoot: root,
                files: [path.join(root, 'media/data/sampledata.csv')],
                x: 'X',
                y: ['NoSuchColumn'],
                outDir: path.join(tmpRoot, 'plot-badcol'),
                quiet: true
            }),
            /No valid plot data|--x \/ --y/
        );
    });

    test('emitPlot copies plot-decor.js and embeds decor bundle', async function () {
        this.timeout(20000);
        const outDir = path.join(tmpRoot, 'plot-decor');
        const indexPath = await emitPlot({
            extensionRoot: root,
            files: [path.join(root, 'media/data/sampledata.csv')],
            x: 'X',
            y: ['Sin(x)'],
            outDir,
            settingsJson: path.join(root, 'examples/cli/plot-decor.json')
        });
        const html = fs.readFileSync(indexPath, 'utf8');
        assert.ok(html.includes('plot-decor.js'), 'emitted HTML references plot-decor.js');
        assert.ok(
            fs.existsSync(path.join(outDir, 'plot-decor.js')),
            'plot-decor.js is copied into the output dir'
        );
        assert.ok(html.includes('plot-axis-format.js'), 'emitted HTML references plot-axis-format.js');
        assert.ok(
            fs.existsSync(path.join(outDir, 'plot-axis-format.js')),
            'plot-axis-format.js is copied into the output dir'
        );
        assert.ok(html.includes('plot-scale-range.js'), 'emitted HTML references plot-scale-range.js');
        assert.ok(
            fs.existsSync(path.join(outDir, 'plot-scale-range.js')),
            'plot-scale-range.js is copied into the output dir'
        );
        assert.ok(html.includes('csv-export.js'), 'emitted HTML references csv-export.js');
        assert.ok(
            fs.existsSync(path.join(outDir, 'csv-export.js')),
            'csv-export.js is copied into the output dir'
        );
        const sidecar = JSON.parse(fs.readFileSync(path.join(outDir, 'plot-info.json'), 'utf8'));
        assert.ok(sidecar.decor, 'payload sidecar contains computed decor');
        assert.ok(Array.isArray(sidecar.decor.overlays) && sidecar.decor.overlays.length >= 1);
        const htmlHasDecor = html.includes('"overlays"') || html.includes('decor');
        assert.ok(htmlHasDecor, '__VSPLOTTER_CLI_PAYLOAD__ includes decor');
    });

    test('emitPlot rolling sigmaBounds emits per-point half', async function () {
        this.timeout(20000);
        const outDir = path.join(tmpRoot, 'plot-decor-rolling');
        const indexPath = await emitPlot({
            extensionRoot: root,
            files: [path.join(root, 'media/data/sampledata.csv')],
            x: 'X',
            y: ['Sin(x)'],
            outDir,
            settingsJson: path.join(root, 'examples/cli/plot-decor-rolling.json')
        });
        assert.ok(fs.existsSync(indexPath));
        const sidecar = JSON.parse(fs.readFileSync(path.join(outDir, 'plot-info.json'), 'utf8'));
        const band = sidecar.decor && sidecar.decor.bands && sidecar.decor.bands[0];
        assert.ok(band, 'rolling plot has a sigma band');
        assert.strictEqual(band.mode, 'series');
        assert.ok(Array.isArray(band.half), 'half is per-point for windowed series mode');
        const finite = (band.half as Array<number | null>).filter(
            (h: number | null) => typeof h === 'number' && Number.isFinite(h)
        );
        assert.ok(finite.length > 0, 'rolling window produced finite half-widths');
    });

    test('emitGrid writes index.html', async function () {
        this.timeout(20000);
        const outDir = path.join(tmpRoot, 'grid');
        const indexPath = await emitGrid({
            extensionRoot: root,
            file: path.join(root, 'media/data/sampledata.csv'),
            outDir
        });
        assert.ok(fs.existsSync(indexPath));
        const html = fs.readFileSync(indexPath, 'utf8');
        assert.ok(html.includes('__VSPLOTTER_CLI_KIND__'));
        assert.ok(html.includes('csv-export.js'), 'emitted grid HTML references csv-export.js');
        assert.ok(
            fs.existsSync(path.join(outDir, 'csv-export.js')),
            'csv-export.js is copied into the grid output dir'
        );
        assert.ok(fs.existsSync(path.join(outDir, 'grid-info.json')));
    });

    test('parseCountFlag accepts 0/positive and rejects the rest', () => {
        assert.strictEqual(parseCountFlag(parseArgs(['grid', 'a.csv']).flags, 'max-rows'), undefined);
        assert.strictEqual(parseCountFlag(parseArgs(['grid', 'a.csv', '--max-rows', '0']).flags, 'max-rows'), 0);
        assert.strictEqual(
            parseCountFlag(parseArgs(['grid', 'a.csv', '--max-rows', '5000']).flags, 'max-rows'),
            5000
        );
        for (const bad of ['abc', '1.5', '-5']) {
            assert.throws(
                () => parseCountFlag(parseArgs(['grid', 'a.csv', `--max-rows=${bad}`]).flags, 'max-rows'),
                /Invalid --max-rows/,
                `expected --max-rows=${bad} to be rejected`
            );
        }
        // `--max-rows -5` and a bare `--max-rows` both arrive as `true`; uncapping
        // silently would run the very load the user asked to bound.
        assert.throws(
            () => parseCountFlag(parseArgs(['grid', 'a.csv', '--max-rows', '-5']).flags, 'max-rows'),
            /Missing or negative value for --max-rows/
        );
    });

    test('escapeJsonForScript neutralizes script-breaking characters in one pass', () => {
        assert.strictEqual(
            escapeJsonForScript('{"a":"</script><b>&x"}'),
            '{"a":"\\u003c/script\\u003e\\u003cb\\u003e\\u0026x"}'
        );
        // Idempotence matters: the output is embedded verbatim into HTML.
        assert.ok(!escapeJsonForScript('<>&').includes('<'));
    });

    test('stringifyForEmit reports the string cap with file, rows, and remedy', () => {
        assert.strictEqual(stringifyForEmit({ a: 1 }, { what: 'x' }), '{"a":1}');

        // Force the RangeError V8 raises past MAX_STRING_LENGTH without allocating 512 MB.
        const exploding = {
            toJSON() {
                throw new RangeError('Invalid string length');
            }
        };
        assert.throws(
            () => stringifyForEmit(exploding, {
                what: 'Grid payload for run.csv',
                rowCount: 4966842,
                remedyFlag: '--max-rows'
            }),
            (err: Error) =>
                /Grid payload for run\.csv/.test(err.message) &&
                /4,966,842 rows/.test(err.message) &&
                /512 MB/.test(err.message) &&
                /--max-rows/.test(err.message) &&
                /docs\/large-files\.md/.test(err.message)
        );

        // Unrelated failures must not be relabelled as a size problem.
        const boom = { toJSON() { throw new TypeError('nope'); } };
        assert.throws(() => stringifyForEmit(boom, { what: 'x' }), /nope/);
    });

    test('withStringCapContext covers escaping and HTML assembly, not just stringify', () => {
        assert.strictEqual(withStringCapContext({ what: 'x' }, () => 'ok'), 'ok');

        // Escaping and template concatenation each build another full-size string,
        // so the cap can be crossed after JSON.stringify already succeeded.
        assert.throws(
            () => withStringCapContext(
                { what: 'Grid payload for run.csv', rowCount: 10, remedyFlag: '--max-rows' },
                () => { throw new RangeError('Invalid string length'); }
            ),
            /Grid payload for run\.csv \(10 rows\) is too large to serialize.*--max-rows/s
        );
        assert.throws(
            () => withStringCapContext({ what: 'x' }, () => { throw new TypeError('unrelated'); }),
            /unrelated/
        );
        // Without a remedy flag the message must still say what to do.
        assert.throws(
            () => withStringCapContext({ what: 'x' }, () => { throw new RangeError('Invalid string length'); }),
            /Reduce the number of rows or columns/
        );
    });

    test('stringifySidecar pretty-prints small payloads and compacts large ones', () => {
        const small = stringifySidecar({ a: 1, b: [1, 2] }, { what: 'small' });
        assert.ok(small.includes('\n'), 'small sidecars stay readable');
        assert.deepStrictEqual(JSON.parse(small), { a: 1, b: [1, 2] });

        const large = stringifySidecar(
            { blob: 'x'.repeat(PRETTY_SIDECAR_MAX_BYTES + 1024) },
            { what: 'large' }
        );
        assert.ok(large.length > PRETTY_SIDECAR_MAX_BYTES, 'fixture must exceed the threshold');
        assert.ok(!large.includes('\n'), 'large sidecars are emitted compact');
        assert.strictEqual(
            JSON.parse(large).blob.length,
            PRETTY_SIDECAR_MAX_BYTES + 1024,
            'compacting must not lose data'
        );
    });

    test('emitGrid --max-rows caps embedded rows and records the total', async function () {
        this.timeout(20000);
        const outDir = path.join(tmpRoot, 'grid-max-rows');
        await emitGrid({
            extensionRoot: root,
            file: path.join(root, 'media/data/sampledata.csv'),
            outDir,
            maxRows: 5,
            quiet: true
        });
        const sidecar = JSON.parse(fs.readFileSync(path.join(outDir, 'grid-info.json'), 'utf8'));
        assert.strictEqual(sidecar.data.rowData.length, 5);
        assert.strictEqual(sidecar.truncated, true);
        assert.ok(sidecar.totalRows > 5, 'totalRows keeps the untruncated count');
    });

    test('emitGrid embeds every row when uncapped', async function () {
        this.timeout(20000);
        const outDir = path.join(tmpRoot, 'grid-uncapped');
        await emitGrid({
            extensionRoot: root,
            file: path.join(root, 'media/data/sampledata.csv'),
            outDir,
            quiet: true
        });
        const sidecar = JSON.parse(fs.readFileSync(path.join(outDir, 'grid-info.json'), 'utf8'));
        assert.strictEqual(sidecar.truncated, false);
        assert.strictEqual(sidecar.data.rowData.length, sidecar.totalRows);
    });

    test('emitGrid refuses when rows exceed maxClientSideRows without --max-rows', async function () {
        this.timeout(20000);
        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prev = cfg.inspect('largeFiles.maxClientSideRows')?.globalValue;
        await cfg.update('largeFiles.maxClientSideRows', 3, vscode.ConfigurationTarget.Global);
        try {
            await assert.rejects(
                () => emitGrid({
                    extensionRoot: root,
                    file: path.join(root, 'media/data/sampledata.csv'),
                    outDir: path.join(tmpRoot, 'grid-refuse'),
                    quiet: true
                }),
                /maxClientSideRows|--max-rows/
            );
            // Explicit --max-rows still works under the same cap.
            await emitGrid({
                extensionRoot: root,
                file: path.join(root, 'media/data/sampledata.csv'),
                outDir: path.join(tmpRoot, 'grid-refuse-ok'),
                maxRows: 2,
                quiet: true
            });
            const sidecar = JSON.parse(
                fs.readFileSync(path.join(tmpRoot, 'grid-refuse-ok', 'grid-info.json'), 'utf8')
            );
            assert.strictEqual(sidecar.data.rowData.length, 2);
            assert.strictEqual(sidecar.truncated, true);
        } finally {
            await cfg.update(
                'largeFiles.maxClientSideRows',
                prev === undefined ? undefined : prev,
                vscode.ConfigurationTarget.Global
            );
        }
    });

    test('emitGrid writes chunked sidecars when lazy threshold is 0', async function () {
        this.timeout(20000);
        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prev = cfg.inspect('largeFiles.lazyGridThresholdMb')?.globalValue;
        await cfg.update('largeFiles.lazyGridThresholdMb', 0, vscode.ConfigurationTarget.Global);
        try {
            const outDir = path.join(tmpRoot, 'grid-sidecar');
            await emitGrid({
                extensionRoot: root,
                file: path.join(root, 'media/data/sampledata.csv'),
                outDir,
                quiet: true
            });
            const sidecar = JSON.parse(fs.readFileSync(path.join(outDir, 'grid-info.json'), 'utf8'));
            assert.ok(sidecar.lazyGrid && sidecar.lazyGrid.enabled);
            assert.ok(sidecar.lazyGrid.chunkBase);
            assert.ok(path.isAbsolute(sidecar.lazyGrid.sourcePath));
            assert.ok(fs.existsSync(sidecar.lazyGrid.sourcePath));
            assert.strictEqual(sidecar.data.rowData.length, 0);
            const chunks = fs.readdirSync(path.join(outDir, 'grid-chunks'));
            assert.ok(chunks.length >= 1);
            const first = JSON.parse(fs.readFileSync(path.join(outDir, 'grid-chunks', chunks[0]), 'utf8'));
            assert.ok(Array.isArray(first) && first.length > 0);

            const embedDir = path.join(tmpRoot, 'grid-sidecar-max-rows-0');
            await emitGrid({
                extensionRoot: root,
                file: path.join(root, 'media/data/sampledata.csv'),
                outDir: embedDir,
                maxRows: 0,
                quiet: true
            });
            const embedded = JSON.parse(fs.readFileSync(path.join(embedDir, 'grid-info.json'), 'utf8'));
            assert.ok(!embedded.lazyGrid?.enabled, '--max-rows 0 must embed, not write sidecars');
            assert.ok(embedded.data.rowData.length > 0);
        } finally {
            await cfg.update(
                'largeFiles.lazyGridThresholdMb',
                prev === undefined ? undefined : prev,
                vscode.ConfigurationTarget.Global
            );
        }
    });

    test('emitPlot writes a plot-series envelope and serve viewport keeps a spike', async function () {
        this.timeout(30000);
        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prevThreshold = cfg.inspect('largeFiles.lazyGridThresholdMb')?.globalValue;
        const prevPoints = cfg.inspect('plot.maxRenderPoints')?.globalValue;
        await cfg.update('largeFiles.lazyGridThresholdMb', 0, vscode.ConfigurationTarget.Global);
        await cfg.update('plot.maxRenderPoints', 20, vscode.ConfigurationTarget.Global);
        let handle: Awaited<ReturnType<typeof startServeFolder>> | undefined;
        try {
            const csv = path.join(tmpRoot, 'lazy-plot.csv');
            const lines = ['x,y'];
            for (let i = 0; i < 120; i++) {
                lines.push(`${i},${i === 70 ? 12345 : Math.sin(i / 8)}`);
            }
            fs.writeFileSync(csv, lines.join('\n') + '\n');
            const outDir = path.join(tmpRoot, 'lazy-plot-out');
            await emitPlot({
                extensionRoot: root,
                files: [csv],
                x: 'x',
                y: ['y'],
                outDir,
                quiet: true
            });
            const manifest = JSON.parse(
                fs.readFileSync(path.join(outDir, 'plot-series', 'manifest.json'), 'utf8')
            );
            assert.strictEqual(manifest.rowCount, 120);
            assert.ok(fs.existsSync(path.join(outDir, 'plot-series', '0000.json')));
            const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
            assert.ok(html.includes('"hostViewportDecimate":true') || html.includes('"hostViewportDecimate": true'));
            handle = await startServeFolder({ dir: outDir, port: 0 });
            const res = await fetch(handle.url + 'vsp/viewport', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ xmin: 60, xmax: 80 })
            });
            const body = await res.json() as { data?: number[][]; error?: string };
            assert.strictEqual(res.ok, true, body.error || 'viewport failed');
            assert.ok(body.data && body.data[1].includes(12345), 'zoomed window keeps the spike');
        } finally {
            if (handle) {
                await handle.close();
            }
            await cfg.update(
                'largeFiles.lazyGridThresholdMb',
                prevThreshold === undefined ? undefined : prevThreshold,
                vscode.ConfigurationTarget.Global
            );
            await cfg.update(
                'plot.maxRenderPoints',
                prevPoints === undefined ? undefined : prevPoints,
                vscode.ConfigurationTarget.Global
            );
        }
    });

    /** Run `body` with `largeFiles.lazyGridThresholdMb` forced (0 = every CSV is lazy). */
    async function withLazyThreshold<T>(mb: number, body: () => Promise<T>): Promise<T> {
        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prev = cfg.inspect('largeFiles.lazyGridThresholdMb')?.globalValue;
        await cfg.update('largeFiles.lazyGridThresholdMb', mb, vscode.ConfigurationTarget.Global);
        try {
            return await body();
        } finally {
            await cfg.update('largeFiles.lazyGridThresholdMb', prev, vscode.ConfigurationTarget.Global);
        }
    }

    test('dash --check on a small CSV keeps full-parse semantics (blank cells are not 0)', async function () {
        this.timeout(30000);
        const dir = path.join(tmpRoot, 'small-blank-gate');
        fs.mkdirSync(dir, { recursive: true });
        const csv = path.join(dir, 'small.csv');
        fs.writeFileSync(csv, 't,v\n1,10\n2,\n3,12\n4,11\n');
        const shell = path.join(dir, 'gate.json');
        fs.writeFileSync(shell, JSON.stringify({
            title: 'small', mode: 'per-file', x: 't', files: [csv],
            widgets: [
                { type: 'check', label: 'min', value: "min(col('v')) >= 10" },
                { type: 'check', label: 'mean', value: "mean(col('v')) >= 10.5", detail: "mean(col('v'))" }
            ]
        }));
        for (const mb of [25, 0]) {
            const result = await withLazyThreshold(mb, () => checkDashboard({
                extensionRoot: root,
                resolved: resolveCliDashboard({ extensionRoot: root, ref: shell })
            }));
            assert.strictEqual(result.verdict, 'PASS', `threshold ${mb}: ${JSON.stringify(result.checks)}`);
            assert.strictEqual(result.checks.find(c => c.label === 'mean')!.detail, '11');
        }
    });

    test('dash --check resolves src() peers when the CSVs are lazy', async function () {
        this.timeout(30000);
        const resolved = resolveCliDashboard({
            extensionRoot: root,
            ref: path.join(root, 'examples/cli/ci-gate-when.json')
        });
        const eager = await checkDashboard({ extensionRoot: root, resolved });
        const lazy = await withLazyThreshold(0, () => checkDashboard({
            extensionRoot: root,
            resolved: resolveCliDashboard({ extensionRoot: root, ref: path.join(root, 'examples/cli/ci-gate-when.json') })
        }));
        assert.strictEqual(eager.verdict, 'PASS');
        assert.strictEqual(lazy.verdict, eager.verdict, JSON.stringify(lazy.checks));
        assert.deepStrictEqual(lazy.checks.map(c => c.status), eager.checks.map(c => c.status));
    });

    test('lazy dash gives each plot column set and each source file its own sidecar dir', async function () {
        this.timeout(60000);
        const dir = path.join(tmpRoot, 'lazy-dash-dirs');
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(path.join(dir, 'a'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'b'), { recursive: true });
        const sig = path.join(dir, 'sig.csv');
        const sigLines = ['t,v,w'];
        for (let i = 0; i < 3000; i++) {
            sigLines.push(`${i},${Math.sin(i / 50).toFixed(4)},${1000 + i}`);
        }
        fs.writeFileSync(sig, sigLines.join('\n') + '\n');
        for (const [sub, base] of [['a', 0], ['b', 1000]] as const) {
            const rows = ['t,v'];
            for (let i = 0; i < 50; i++) {
                rows.push(`${i},${base + i}`);
            }
            fs.writeFileSync(path.join(dir, sub, 'data.csv'), rows.join('\n') + '\n');
        }
        const shell = path.join(dir, 'dash.json');
        fs.writeFileSync(shell, JSON.stringify({
            title: 'dirs', mode: 'per-file', x: 't',
            files: [sig, path.join(dir, 'a', 'data.csv'), path.join(dir, 'b', 'data.csv')],
            widgets: [
                { type: 'plot', title: 'V', x: 't', y: ['v'] },
                { type: 'plot', title: 'W', x: 't', y: ['w'] },
                { type: 'grid', title: 'rows' }
            ]
        }));
        const outDir = path.join(dir, 'out');
        await withLazyThreshold(0, () => emitDashboard({
            extensionRoot: root,
            resolved: resolveCliDashboard({ extensionRoot: root, ref: shell }),
            outDir,
            maxTableRows: 10,
            maxPlotPoints: 200,
            quiet: true
        }));
        const seriesRoot = path.join(outDir, 'plot-series');
        const ys = fs.readdirSync(seriesRoot)
            .map(d => JSON.parse(fs.readFileSync(path.join(seriesRoot, d, 'manifest.json'), 'utf8')).y.join(','))
            .sort();
        assert.deepStrictEqual(ys, ['v', 'w'], 'one series dir per column set');
        const grids = fs.readdirSync(path.join(outDir, 'dash-grids')).filter(d => d.startsWith('data.csv-'));
        const firstValues = grids
            .map(d => JSON.parse(fs.readFileSync(path.join(outDir, 'dash-grids', d, '0000.json'), 'utf8'))[0].v)
            .sort((x, y) => x - y);
        assert.deepStrictEqual(firstValues, [0, 1000], 'a/data.csv and b/data.csv keep separate chunks');
        // The page-side provider must hand lazyGrid through to the grid widget.
        const vm = await import('vm');
        const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
        const tablesJson = html.match(/__VSPLOTTER_CLI_TABLES__ = ([\s\S]*?);\nwindow\.__VSPLOTTER_CLI_PAYLOAD__/);
        assert.ok(tablesJson, 'embedded tables bundle');
        const sandbox: Record<string, unknown> = { location: { protocol: 'http:' } };
        sandbox.window = sandbox;
        vm.createContext(sandbox);
        vm.runInContext('window.__VSPLOTTER_CLI_TABLES__ = ' + tablesJson![1], sandbox);
        vm.runInContext(fs.readFileSync(path.join(root, 'media/cli-dashboard-provider.js'), 'utf8'), sandbox);
        const provider = sandbox.__vsplotterDashProvider as (msg: unknown) => Promise<{ lazyGrid?: { totalRows: number } }>;
        const grid = await provider({ kind: 'grid', file: path.join(dir, 'a', 'data.csv'), widget: {} });
        assert.strictEqual(grid.lazyGrid?.totalRows, 50);
    });

    test('serve zooms an epoch-ms plot in seconds and ignores a rewritten source', async function () {
        this.timeout(60000);
        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prevPoints = cfg.inspect('plot.maxRenderPoints')?.globalValue;
        await cfg.update('plot.maxRenderPoints', 100, vscode.ConfigurationTarget.Global);
        let handle: Awaited<ReturnType<typeof startServeFolder>> | undefined;
        try {
            const csv = path.join(tmpRoot, 'lazy-ms.csv');
            const lines = ['timestamp_ms,v'];
            for (let i = 0; i < 5000; i++) {
                lines.push(`${1700000000000 + i * 1000},${i % 13}`);
            }
            fs.writeFileSync(csv, lines.join('\n') + '\n');
            const outDir = path.join(tmpRoot, 'lazy-ms-out');
            await withLazyThreshold(0, () => emitPlot({
                extensionRoot: root, files: [csv], x: 'timestamp_ms', y: ['v'], outDir, quiet: true
            }));
            const ask = async () => {
                const res = await fetch(handle!.url + 'vsp/viewport', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ xmin: 1700001000, xmax: 1700001100 })
                });
                const body = await res.json() as { data: (number | null)[][] };
                const xs = body.data[0].filter((x): x is number => x !== null);
                return { n: xs.length, inside: xs.filter(x => x >= 1700001000 && x <= 1700001100).length };
            };
            handle = await startServeFolder({ dir: outDir, port: 0 });
            const live = await ask();
            assert.ok(live.inside >= live.n - 2 && live.inside > 50, JSON.stringify(live));
            await handle.close();
            // Rewrite the source with a different x spacing: zoom must keep the folder's own data.
            const shifted = ['timestamp_ms,v'];
            for (let i = 0; i < 5000; i++) {
                shifted.push(`${1700000000000 + i * 2000},${i % 13}`);
            }
            fs.writeFileSync(csv, shifted.join('\n') + '\n');
            handle = await startServeFolder({ dir: outDir, port: 0 });
            const stale = await ask();
            assert.ok(stale.inside >= stale.n - 2 && stale.inside > 50, JSON.stringify(stale));
        } finally {
            if (handle) {
                await handle.close();
            }
            await cfg.update('plot.maxRenderPoints', prevPoints, vscode.ConfigurationTarget.Global);
        }
    });

    test('vsplotter serve plots sidecar from CSV index and chunk fallback', async function () {
        this.timeout(30000);
        const cfg = vscode.workspace.getConfiguration('vsplotter');
        const prev = cfg.inspect('largeFiles.lazyGridThresholdMb')?.globalValue;
        await cfg.update('largeFiles.lazyGridThresholdMb', 0, vscode.ConfigurationTarget.Global);
        let handle: Awaited<ReturnType<typeof startServeFolder>> | undefined;
        try {
            const outDir = path.join(tmpRoot, 'grid-serve');
            await emitGrid({
                extensionRoot: root,
                file: path.join(root, 'media/data/sampledata.csv'),
                outDir,
                quiet: true
            });

            handle = await startServeFolder({ dir: outDir, port: 0, host: '127.0.0.1' });
            const metaRes = await fetch(`${handle.url}vsp/meta`);
            assert.strictEqual(metaRes.status, 200);
            const meta = (await metaRes.json()) as { plot: boolean; source: string };
            assert.strictEqual(meta.plot, true);
            assert.strictEqual(meta.source, 'csv');

            const plotRes = await fetch(`${handle.url}vsp/plot`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ x: 'X', y: ['Sin(x)'] })
            });
            assert.strictEqual(plotRes.status, 200);
            const plot = (await plotRes.json()) as {
                drawnPoints: number;
                totalPoints: number;
                downsampled: boolean;
                filteredData: { rowData: Array<Record<string, unknown>> };
            };
            assert.ok(plot.drawnPoints > 0);
            assert.strictEqual(plot.filteredData.rowData.length, plot.drawnPoints);
            assert.ok(plot.filteredData.rowData.some(r => r['Sin(x)'] !== null && r['Sin(x)'] !== undefined));
            await handle.close();
            handle = undefined;

            const sidecarPath = path.join(outDir, 'grid-info.json');
            const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
            sidecar.lazyGrid.sourcePath = path.join(tmpRoot, 'missing-source.csv');
            sidecar.filename = sidecar.lazyGrid.sourcePath;
            fs.writeFileSync(sidecarPath, JSON.stringify(sidecar), 'utf8');

            handle = await startServeFolder({ dir: outDir, port: 0, host: '127.0.0.1' });
            const fallbackMeta = (await (await fetch(`${handle.url}vsp/meta`)).json()) as {
                plot: boolean;
                source: string;
            };
            assert.strictEqual(fallbackMeta.plot, true);
            assert.strictEqual(fallbackMeta.source, 'chunks');
            const fallbackRes = await fetch(`${handle.url}vsp/plot`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ x: 'X', y: ['Sin(x)'] })
            });
            assert.strictEqual(fallbackRes.status, 200);
            const fallback = (await fallbackRes.json()) as {
                drawnPoints: number;
                filteredData: { rowData: Array<Record<string, unknown>> };
            };
            assert.ok(fallback.drawnPoints > 0);
            assert.strictEqual(fallback.filteredData.rowData.length, fallback.drawnPoints);
        } finally {
            if (handle) {
                await handle.close();
            }
            await cfg.update(
                'largeFiles.lazyGridThresholdMb',
                prev === undefined ? undefined : prev,
                vscode.ConfigurationTarget.Global
            );
        }
    });

    test('emitPlot --max-points downsamples every series to the cap', async function () {
        this.timeout(20000);
        const outDir = path.join(tmpRoot, 'plot-max-points');
        await emitPlot({
            extensionRoot: root,
            files: [path.join(root, 'media/data/sampledata.csv')],
            x: 'X',
            y: ['Sin(x)', 'Cos(x)'],
            outDir,
            maxPoints: 10,
            quiet: true
        });
        const sidecar = JSON.parse(fs.readFileSync(path.join(outDir, 'plot-info.json'), 'utf8'));
        assert.strictEqual(sidecar.downsampled, true);
        assert.ok(sidecar.totalPoints > 10, 'totalPoints keeps the pre-downsample count');
        for (const series of sidecar.data) {
            assert.ok(
                series.length <= 11,
                `series length ${series.length} must stay at the cap (+1 for the retained last point)`
            );
        }
        // All series must stay aligned or uPlot renders garbage.
        const lengths = new Set(sidecar.data.map((s: unknown[]) => s.length));
        assert.strictEqual(lengths.size, 1, 'downsampling must keep series aligned');
    });

    test('parseCliFormatParams parses key=value', () => {
        assert.deepStrictEqual(parseCliFormatParams(['dataset=/a/b', 'x=1']), {
            dataset: '/a/b',
            x: '1'
        });
        assert.throws(() => parseCliFormatParams(['novalue']));
    });

    test('loadFormatsConfigFile reads demo catalog', () => {
        const cfg = loadFormatsConfigFile(
            path.join(root, 'media/data/format-demo/vsplotter.formats.example.json')
        );
        assert.ok(cfg.__formats__);
        assert.ok((cfg.__formats__ as Record<string, unknown>).vspexample);
    });

    test('initCliFormats registers built-in Parquet and parses run.parquet', async function () {
        this.timeout(30000);
        const ws = path.join(tmpRoot, 'formats-ws');
        fs.mkdirSync(ws, { recursive: true });
        const { handlers } = initCliFormats({
            extensionRoot: root,
            workspaceRoot: ws
        });
        assert.ok(getFormatConversionHost(), 'host installed');
        assert.ok(handlers.some(h => h.fromBuiltin && h.extensions.includes('.parquet')));
        assert.ok(getFormatRegistry()?.resolveHandler('x.parquet'));

        const parquet = path.join(root, 'media/data/format-demo/run.parquet');
        const data = await parseFile(parquet, { allowPrompt: false });
        assert.ok(data.headers.includes('time'));
        assert.ok(data.headers.includes('temp'));
        assert.ok(data.rowData.length > 0);
        assert.ok(fs.existsSync(path.join(ws, '.vsplotter', 'converted', 'run.csv')));
    });

    test('initCliFormats --formats loads vspexample handler', async function () {
        this.timeout(30000);
        const ws = path.join(tmpRoot, 'formats-vspex-ws');
        fs.mkdirSync(ws, { recursive: true });
        initCliFormats({
            extensionRoot: root,
            workspaceRoot: ws,
            formatsFiles: [path.join(root, 'media/data/format-demo/vsplotter.formats.example.json')]
        });
        assert.ok(getFormatRegistry()?.resolveHandler('x.vspexample'));
        const src = path.join(root, 'media/data/format-demo/run.vspexample');
        const data = await parseFile(src, { allowPrompt: false });
        assert.ok(data.headers.includes('time'));
        assert.ok(data.rowData.length > 0);
    });

    test('initCliFormats --no-formats clears handlers', () => {
        initCliFormats({ extensionRoot: root, disabled: true });
        assert.strictEqual(getFormatConversionHost(), undefined);
        assert.strictEqual(getFormatRegistry()?.resolveHandler('x.parquet'), undefined);
    });

    test('getBuiltinFormatHandlers skips Parquet when hyparquet optional dep missing', () => {
        assert.ok(isHyparquetAvailable(root), 'dev install should have hyparquet');
        assert.ok(fs.existsSync(hyparquetEntryPath(root)));
        const withHp = getBuiltinFormatHandlers(root, { parquetEnabled: true });
        assert.ok(withHp.some(h => h.name === 'parquet'));

        const island = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-no-hp-'));
        fs.mkdirSync(path.join(island, 'media'), { recursive: true });
        fs.writeFileSync(path.join(island, 'package.json'), JSON.stringify({ name: 'vsplotter' }));
        assert.strictEqual(isHyparquetAvailable(island), false);
        assert.deepStrictEqual(getBuiltinFormatHandlers(island, { parquetEnabled: true }), []);
        assert.deepStrictEqual(getBuiltinFormatHandlers(root, { parquetEnabled: false }), []);
    });
});
