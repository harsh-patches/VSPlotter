import * as assert from 'assert';
import {
    alignedXExtent,
    applyPlotPointBudget,
    decimatePlotData,
    projectDecorBands,
    rangeCoversAlignedX,
    sliceAlignedByX,
    stridePlotData
} from '../plotDecimate';

suite('plotDecimate', () => {
    test('single-sample transient survives minmax to a 50× smaller budget', () => {
        const n = 100000;
        const x: (number | null)[] = new Array(n);
        const y: (number | null)[] = new Array(n);
        for (let i = 0; i < n; i++) {
            x[i] = i;
            y[i] = Math.sin(i / 500);
        }
        y[43170] = 42;
        const out = decimatePlotData([x, y], 2000, 'minmax');
        assert.strictEqual(out.downsampled, true);
        assert.strictEqual(out.totalPoints, n);
        assert.ok(out.drawnPoints <= 2000 + 4, `drawn ${out.drawnPoints}`);
        assert.ok(out.data[1].includes(42), 'spike must survive minmax');
        assert.strictEqual(out.data[0].length, out.data[1].length);
    });

    test('stride drops the same transient (legacy behaviour)', () => {
        const n = 100000;
        const x: (number | null)[] = new Array(n);
        const y: (number | null)[] = new Array(n);
        for (let i = 0; i < n; i++) {
            x[i] = i;
            y[i] = Math.sin(i / 500);
        }
        y[43170] = 42;
        const out = stridePlotData([x, y], 2000);
        assert.strictEqual(out.data[1].includes(42), false);
    });

    test('constant series plus ramping x yields equal-length columns', () => {
        const x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
        const y = [5, 5, 5, 5, 5, 5, 5, 5, 5, 5];
        const z = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
        const out = decimatePlotData([x, y, z], 3, 'minmax');
        const lengths = out.data.map(s => s.length);
        assert.strictEqual(new Set(lengths).size, 1, `ragged ${lengths.join(',')}`);
        const stride = stridePlotData([x, y, z], 3);
        assert.strictEqual(new Set(stride.data.map(s => s.length)).size, 1);
    });

    test('global min/max of every series are present', () => {
        const x = [0, 1, 2, 3, 4, 5, 6, 7];
        const a = [1, 2, 9, 3, 0, 4, 5, 6];
        const b = [10, -4, 1, 2, 3, 8, 1, 0];
        const out = decimatePlotData([x, a, b], 4, 'minmax');
        assert.ok(out.data[1].includes(9) && out.data[1].includes(0));
        assert.ok(out.data[2].includes(10) && out.data[2].includes(-4));
    });

    test('total <= maxPoints returns unchanged and downsampled=false', () => {
        const data = [[1, 2, 3], [4, 5, 6]];
        const out = decimatePlotData(data, 10, 'minmax');
        assert.strictEqual(out.downsampled, false);
        assert.deepStrictEqual(out.data, data);
        assert.notStrictEqual(out.data[0], data[0]);
    });

    test('maxPoints <= 0 and mode off disable decimation', () => {
        const data = [[0, 1, 2, 3, 4], [1, 2, 3, 4, 5]];
        assert.strictEqual(decimatePlotData(data, 0, 'minmax').downsampled, false);
        assert.strictEqual(decimatePlotData(data, 2, 'off').downsampled, false);
    });

    test('empty, single-row, and all-null series do not throw', () => {
        assert.doesNotThrow(() => decimatePlotData([], 10));
        assert.doesNotThrow(() => decimatePlotData([[1], [2]], 1));
        const out = decimatePlotData(
            [[0, 1, 2, 3], [null, null, null, null], [1, 2, 3, 4]],
            2,
            'minmax'
        );
        assert.strictEqual(out.data[0].length, out.data[1].length);
        assert.strictEqual(out.data[0].length, out.data[2].length);
    });

    test('output stays within budget for 1, 2, and 10 y series', () => {
        const n = 5000;
        const x = Array.from({ length: n }, (_, i) => i);
        for (const ys of [1, 2, 10]) {
            const data: (number | null)[][] = [x];
            for (let s = 0; s < ys; s++) {
                data.push(x.map(i => Math.sin(i / 10 + s)));
            }
            const budget = 200;
            const out = decimatePlotData(data, budget, 'minmax');
            assert.ok(
                out.drawnPoints <= budget + 4,
                `${ys} series drew ${out.drawnPoints} (budget ${budget})`
            );
        }
    });

    test('sliceAlignedByX keeps equal lengths', () => {
        const data = [
            [0, 1, 2, 3, 4, 5],
            [10, 11, 12, 13, 14, 15],
            [20, 21, 22, 23, 24, 25]
        ];
        const sliced = sliceAlignedByX(data, 2, 4);
        assert.deepStrictEqual(sliced[0], [2, 3, 4]);
        assert.strictEqual(new Set(sliced.map(s => s.length)).size, 1);
    });

    test('alignedXExtent and rangeCoversAlignedX', () => {
        const data: (number | null)[][] = [
            [0, 1, 2, 3, 4, 5],
            [10, 11, 12, 13, 14, 15]
        ];
        assert.deepStrictEqual(alignedXExtent(data), { min: 0, max: 5 });
        assert.strictEqual(rangeCoversAlignedX(data, 0, 5), true);
        assert.strictEqual(rangeCoversAlignedX(data, -1, 6), true);
        assert.strictEqual(rangeCoversAlignedX(data, 1, 5), false);
        assert.strictEqual(rangeCoversAlignedX(data, 10, 10.001), false);
        const emptySlice = sliceAlignedByX(data, 10, 10.001);
        assert.strictEqual(emptySlice[0].length, 0);
        assert.strictEqual(emptySlice[1].length, 0);
    });

    test('projectDecorBands maps per-point arrays through indices', () => {
        const decor = {
            bands: [
                { mode: 'series' as const, values: [10, 20, 30, 40], half: [1, 2, 3, 4], k: 2 },
                { mode: 'control' as const, center: 0, lower: -1, upper: 1, k: 2 }
            ]
        };
        const out = projectDecorBands(decor, [0, 2]);
        const series = out.bands[0];
        assert.ok(series.mode === 'series');
        if (series.mode === 'series') {
            assert.deepStrictEqual(series.values, [10, 30]);
            assert.deepStrictEqual(series.half, [1, 3]);
        }
        const control = out.bands[1];
        assert.deepStrictEqual(control, decor.bands[1]);
    });

    test('applyPlotPointBudget projects rolling bands with the same indices', () => {
        const n = 200;
        const x = Array.from({ length: n }, (_, i) => i);
        const y = x.map(i => Math.sin(i / 8));
        const half = y.map((_, i) => (i < 5 ? null : 0.1 + i * 0.001));
        const info = {
            data: [x, y],
            decor: {
                bands: [{ mode: 'series' as const, values: y.slice(), half: half.slice(), k: 2 }]
            }
        };
        const capped = applyPlotPointBudget(info, 40, 'minmax');
        assert.strictEqual(capped.downsampled, true);
        const band = capped.decor?.bands[0];
        assert.ok(band && band.mode === 'series');
        if (band && band.mode === 'series' && Array.isArray(band.half)) {
            assert.strictEqual(band.values.length, capped.data[0].length);
            assert.strictEqual(band.half.length, capped.data[0].length);
        }
    });
});
