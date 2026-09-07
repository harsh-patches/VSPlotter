import * as assert from 'assert';
import { computePlotDecor } from '../plotDecor';
import { mean, rolling, std } from '../analysis';

suite('plotDecor annotation expressions', () => {
    test('compares enumerated columns as labels and keeps series on the bundle', () => {
        const x = [0, 1, 2, 3, 4];
        // Dense codes: FAIL=0, NO_TEST=1, PASS=2
        const enumTest = [2, 2, 0, 0, 1];
        const bundle = computePlotDecor(
            {
                annotations:
                    'withColor(regions(col("EnumTest"), v => v === "FAIL"), "red")' +
                    '.map(e => Object.assign(e, { series: "EnumTest" }))'
            },
            [
                { name: 'X', values: x },
                { name: 'EnumTest', values: enumTest }
            ],
            x,
            {
                xName: 'X',
                enumLabels: { EnumTest: ['FAIL', 'NO_TEST', 'PASS'] }
            }
        );
        assert.ok(bundle?.annotations?.length, 'expected FAIL region annotation');
        const fail = bundle!.annotations!.find(a => a.color === 'red');
        assert.ok(fail, 'expected red FAIL band');
        assert.strictEqual(fail!.x, 2);
        assert.strictEqual(fail!.xEnd, 3);
        assert.strictEqual(fail!.series, 'EnumTest');
    });
});

suite('plotDecor sigmaBounds', () => {
    const x = [0, 1, 2, 3, 4];
    const y = [1, 2, 10, 3, 4];
    const series = [
        { name: 'X', values: x },
        { name: 'Y', values: y }
    ];

    test('control without window is scalar μ±kσ (k defaults to 2)', () => {
        const bundle = computePlotDecor({ sigmaBounds: { column: 'Y' } }, series, x, { xName: 'X' });
        const band = bundle?.bands?.[0];
        assert.ok(band && band.mode === 'control');
        if (band && band.mode === 'control') {
            assert.strictEqual(typeof band.center, 'number');
            assert.strictEqual(band.center, mean(y));
            assert.strictEqual(band.k, 2);
            assert.strictEqual(band.lower, mean(y) - 2 * std(y));
            assert.strictEqual(band.upper, mean(y) + 2 * std(y));
        }
    });

    test('series without window is y ± scalar kσ', () => {
        const bundle = computePlotDecor(
            { sigmaBounds: { column: 'Y', k: 1, mode: 'series' } },
            series,
            x,
            { xName: 'X' }
        );
        const band = bundle?.bands?.[0];
        assert.ok(band && band.mode === 'series');
        if (band && band.mode === 'series') {
            assert.strictEqual(typeof band.half, 'number');
            assert.strictEqual(band.half, std(y));
            assert.deepStrictEqual(band.values, y);
        }
    });

    test('series + window emits per-point half from rolling σ', () => {
        const bundle = computePlotDecor(
            { sigmaBounds: { column: 'Y', k: 2, mode: 'series', window: 3 } },
            series,
            x,
            { xName: 'X' }
        );
        const band = bundle?.bands?.[0];
        assert.ok(band && band.mode === 'series');
        if (band && band.mode === 'series') {
            assert.ok(Array.isArray(band.half));
            const half = band.half as Array<number | null>;
            assert.strictEqual(half[0], null);
            assert.strictEqual(half[1], null);
            const rollStd = rolling(y, 3, 'std');
            assert.ok(typeof rollStd[2] === 'number');
            assert.ok(Math.abs((half[2] as number) - 2 * (rollStd[2] as number)) < 1e-12);
            const finite = half.filter((h): h is number => typeof h === 'number');
            assert.ok(finite.length >= 2);
            assert.ok(finite.some(h => h !== finite[0]), 'rolling σ varies');
        }
    });

    test('control + window is rolling μ ± k rolling σ', () => {
        const bundle = computePlotDecor(
            { sigmaBounds: { column: 'Y', k: 2, mode: 'control', window: 3 } },
            series,
            x,
            { xName: 'X' }
        );
        const band = bundle?.bands?.[0];
        assert.ok(band && band.mode === 'control');
        if (band && band.mode === 'control') {
            assert.ok(Array.isArray(band.center));
            const center = band.center as Array<number | null>;
            assert.strictEqual(center[0], null);
            assert.strictEqual(center[2], rolling(y, 3, 'mean')[2]);
        }
    });

    test('window 1 is treated as omitted (global)', () => {
        const bundle = computePlotDecor(
            { sigmaBounds: { column: 'Y', window: 1, mode: 'control' } },
            series,
            x,
            { xName: 'X' }
        );
        const band = bundle?.bands?.[0];
        assert.ok(band && band.mode === 'control');
        if (band && band.mode === 'control') {
            assert.strictEqual(typeof band.center, 'number');
        }
    });

    test('sigma is skipped on overlay plots', () => {
        const bundle = computePlotDecor(
            { sigmaBounds: { column: 'Y', k: 2 }, referenceLines: { column: 'Y', stat: 'mean' } },
            series,
            x,
            { xName: 'X', isOverlay: true }
        );
        assert.ok(!bundle?.bands || bundle.bands.length === 0);
        assert.ok(bundle?.refLines && bundle.refLines.length >= 1);
    });
});
