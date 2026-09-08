import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import * as tsDecimate from '../plotDecimate';

function loadMirror(): {
    decimatePlotData: typeof tsDecimate.decimatePlotData;
    stridePlotData: typeof tsDecimate.stridePlotData;
    sliceAlignedByX: typeof tsDecimate.sliceAlignedByX;
    alignedXExtent: typeof tsDecimate.alignedXExtent;
    rangeCoversAlignedX: typeof tsDecimate.rangeCoversAlignedX;
} {
    const mirrorPath = path.join(__dirname, '..', '..', 'media', 'plot-decimate.js');
    const src = fs.readFileSync(mirrorPath, 'utf8');
    const sandbox: { window: Record<string, unknown>; globalThis: Record<string, unknown> } = {
        window: {},
        globalThis: {}
    };
    sandbox.globalThis = sandbox.window;
    vm.runInNewContext(src, sandbox, { filename: mirrorPath });
    return sandbox.window.VSPlotterPlotDecimate as {
        decimatePlotData: typeof tsDecimate.decimatePlotData;
        stridePlotData: typeof tsDecimate.stridePlotData;
        sliceAlignedByX: typeof tsDecimate.sliceAlignedByX;
        alignedXExtent: typeof tsDecimate.alignedXExtent;
        rangeCoversAlignedX: typeof tsDecimate.rangeCoversAlignedX;
    };
}

suite('plotDecimate mirror parity', () => {
    const mirror = loadMirror();

    test('minmax / stride / slice match the TypeScript module', () => {
        const n = 4000;
        const x = Array.from({ length: n }, (_, i) => i);
        const y = x.map(i => (i === 1234 ? 99 : Math.sin(i / 30)));
        const z = x.map(i => (i === 2000 ? -7 : i * 0.01));
        const data = [x, y, z];

        const cases: Array<[number, tsDecimate.DecimationMode]> = [
            [200, 'minmax'],
            [200, 'stride'],
            [0, 'minmax'],
            [10000, 'minmax'],
            [50, 'off']
        ];
        for (const [budget, mode] of cases) {
            const ts = tsDecimate.decimatePlotData(data, budget, mode);
            const js = mirror.decimatePlotData(data, budget, mode);
            assert.strictEqual(JSON.stringify(js), JSON.stringify(ts), `mode=${mode} budget=${budget}`);
        }

        const slicedTs = tsDecimate.sliceAlignedByX(data, 100, 250);
        const slicedJs = mirror.sliceAlignedByX(data, 100, 250);
        assert.strictEqual(JSON.stringify(slicedJs), JSON.stringify(slicedTs));

        assert.strictEqual(
            JSON.stringify(mirror.alignedXExtent(data)),
            JSON.stringify(tsDecimate.alignedXExtent(data))
        );
        assert.strictEqual(mirror.rangeCoversAlignedX(data, 0, n - 1), true);
        assert.strictEqual(tsDecimate.rangeCoversAlignedX(data, 0, n - 1), true);
        assert.strictEqual(mirror.rangeCoversAlignedX(data, 10, 20), false);
        assert.strictEqual(tsDecimate.rangeCoversAlignedX(data, 10, 20), false);
    });
});
