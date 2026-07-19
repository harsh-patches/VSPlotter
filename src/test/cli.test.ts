import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { parseArgs, flagStrings, flagBool } from '../cli/args';
import { checkDashboard, checkExitCode } from '../cli/checkDash';
import { emitPlot } from '../cli/emitPlot';
import { emitGrid } from '../cli/emitGrid';
import { resolveExtensionRoot, resolveDashboardTemplate } from '../cli/paths';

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

    test('resolveDashboardTemplate gate-card', () => {
        const p = resolveDashboardTemplate(root, 'gate-card');
        assert.ok(fs.existsSync(p));
        assert.ok(p.endsWith('gate-card.html'));
    });

    test('checkDashboard gate-card intentional FAIL', async () => {
        const templatePath = resolveDashboardTemplate(root, 'gate-card');
        const result = await checkDashboard({
            extensionRoot: root,
            templatePath
        });
        assert.strictEqual(result.verdict, 'FAIL');
        assert.ok(result.checks.some(c => c.status === 'pass'));
        assert.ok(result.checks.some(c => c.status === 'fail'));
        assert.strictEqual(checkExitCode(result, false), 1);
        // Skeleton comment checks must not appear
        assert.ok(!result.checks.some(c => c.label === 'Value within band'));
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
        assert.ok(fs.existsSync(path.join(outDir, 'grid-info.json')));
    });
});
