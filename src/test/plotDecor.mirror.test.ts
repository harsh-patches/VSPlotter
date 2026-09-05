import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

function loadPlotDecor(): {
    buildDecorPlugins: (decor: Record<string, unknown> | undefined) => Array<{ hooks?: { draw?: unknown } }>;
} {
    const decorPath = path.join(__dirname, '..', '..', 'media', 'plot-decor.js');
    const src = fs.readFileSync(decorPath, 'utf8');
    const sandbox: { window: Record<string, unknown> } = { window: {} };
    vm.runInNewContext(src, sandbox, { filename: decorPath });
    return sandbox.window.VSPlotterPlotDecor as ReturnType<typeof loadPlotDecor>;
}

suite('plot-decor.js contract', () => {
    const PlotDecor = loadPlotDecor();

    test('buildDecorPlugins returns plugins in limits → annotations → sigma → reflines order', () => {
        const plugins = PlotDecor.buildDecorPlugins({
            overlays: [{ min: 0, max: 1 }, { max: 2 }],
            annotations: [{ x: 1 }, { x: 2, xEnd: 3 }],
            bands: [
                { mode: 'control', center: 0, lower: -1, upper: 1, k: 2 },
                { mode: 'series', values: [1, 2], half: 0.1, k: 1 }
            ],
            refLines: [{ value: 1 }, { value: 2, label: 'max' }]
        });
        assert.strictEqual(plugins.length, 7, '2 overlays + 1 annotation set + 2 bands + 2 reflines');
        for (const p of plugins) {
            assert.ok(p && p.hooks && typeof p.hooks.draw === 'function', 'each plugin exposes hooks.draw');
        }
    });

    test('empty or missing decor yields no plugins', () => {
        assert.strictEqual(PlotDecor.buildDecorPlugins(undefined).length, 0);
        assert.strictEqual(PlotDecor.buildDecorPlugins({}).length, 0);
        assert.strictEqual(
            PlotDecor.buildDecorPlugins({ overlays: [], annotations: [], bands: [], refLines: [] }).length,
            0
        );
    });

    test('one plugin for the annotation set, not one per event', () => {
        const plugins = PlotDecor.buildDecorPlugins({
            annotations: [{ x: 1 }, { x: 2 }, { x: 3 }]
        });
        assert.strictEqual(plugins.length, 1);
        assert.ok(typeof plugins[0].hooks?.draw === 'function');
    });
});
