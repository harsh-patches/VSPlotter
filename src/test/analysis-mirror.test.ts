import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import * as tsAnalysis from '../analysis';

/**
 * Load media/dashboard-analysis.js in a sandbox and return window.VSPlotterAnalysis.
 * Guards against drift between the TS source of truth and the webview mirror.
 */
function loadMirror(): Record<string, any> {
    const mirrorPath = path.join(__dirname, '..', '..', 'media', 'dashboard-analysis.js');
    const src = fs.readFileSync(mirrorPath, 'utf8');
    const sandbox: { window: Record<string, unknown> } = { window: {} };
    vm.runInNewContext(src, sandbox, { filename: mirrorPath });
    return sandbox.window.VSPlotterAnalysis as Record<string, any>;
}

/** deepEqual that survives VM-realm Array/Object identity differences. */
function assertSame(actual: unknown, expected: unknown, label: string) {
    assert.strictEqual(
        JSON.stringify(actual),
        JSON.stringify(expected),
        label
    );
}

suite('analysis mirror parity', () => {
    const mirror = loadMirror();
    const y = [1, 2, 3, 4, 5, null, NaN, 10] as number[];
    const x = [0, 1, 2, 3, 4, 5, 6, 7];
    const a = [1, 2, 3, 4];
    const b = [2, 4, 6, 8];

    function assertClose(actual: number, expected: number, label: string) {
        if (Number.isNaN(expected)) {
            assert.ok(Number.isNaN(actual), label);
        } else {
            assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} vs ${expected}`);
        }
    }

    test('exports the same public function names', () => {
        const tsKeys = Object.keys(tsAnalysis).filter(k => typeof (tsAnalysis as any)[k] === 'function').sort();
        const jsKeys = Object.keys(mirror).filter(k => typeof mirror[k] === 'function').sort();
        assert.deepStrictEqual(jsKeys, tsKeys);
    });

    test('scalar and series helpers match', () => {
        assertClose(mirror.min(y), tsAnalysis.min(y), 'min');
        assertClose(mirror.max(y), tsAnalysis.max(y), 'max');
        assertClose(mirror.mean(y), tsAnalysis.mean(y), 'mean');
        assertClose(mirror.median(y), tsAnalysis.median(y), 'median');
        assertClose(mirror.std(y), tsAnalysis.std(y), 'std');
        assertClose(mirror.variance(y), tsAnalysis.variance(y), 'variance');
        assertClose(mirror.stdSample(y), tsAnalysis.stdSample(y), 'stdSample');
        assertClose(mirror.percentile(y, 90), tsAnalysis.percentile(y, 90), 'percentile');
        assertClose(mirror.corr(a, b), tsAnalysis.corr(a, b), 'corr');
        assertClose(mirror.delta(12, 10), tsAnalysis.delta(12, 10), 'delta');
        assertClose(mirror.pct(12, 10), tsAnalysis.pct(12, 10), 'pct');
        assertSame(mirror.numeric(y), tsAnalysis.numeric(y), 'numeric');
        assertSame(mirror.quantiles(y, [25, 50, 75]), tsAnalysis.quantiles(y, [25, 50, 75]), 'quantiles');
        assertSame(mirror.histogram(y, 4), tsAnalysis.histogram(y, 4), 'histogram');
        assertSame(mirror.rolling(y, 3, 'mean'), tsAnalysis.rolling(y, 3, 'mean'), 'rolling');
        assertSame(mirror.sigmaWindowStats(y, 3), tsAnalysis.sigmaWindowStats(y, 3), 'sigmaWindowStats rolling');
        assertSame(mirror.sigmaWindowStats(a), tsAnalysis.sigmaWindowStats(a), 'sigmaWindowStats global');
        assertSame(mirror.resolveSigmaWindow(2.9), tsAnalysis.resolveSigmaWindow(2.9), 'resolveSigmaWindow');
        assertSame(mirror.cumsum(y), tsAnalysis.cumsum(y), 'cumsum');
        assertSame(mirror.decimate(y, 2), tsAnalysis.decimate(y, 2), 'decimate');
        assertSame(mirror.resample(y, 2, false), tsAnalysis.resample(y, 2, false), 'resample');
        assertSame(mirror.linfit(x, y), tsAnalysis.linfit(x, y), 'linfit');
    });

    test('detectors match on shared fixtures', () => {
        const series = [0, 2, 0, 2, 0, 5, 5, 5, 0];
        assertSame(mirror.crossings(x, series, 1), tsAnalysis.crossings(x, series, 1), 'crossings');
        assertSame(mirror.pulses(x, series, 1), tsAnalysis.pulses(x, series, 1), 'pulses');
        assertSame(mirror.peaks(x, series), tsAnalysis.peaks(x, series), 'peaks');
        assertSame(mirror.regions(x, series, (v: any) => v === 5), tsAnalysis.regions(x, series, v => v === 5), 'regions');
        assertSame(mirror.where(x, series, (v: any) => (v as number) >= 2), tsAnalysis.where(x, series, v => (v as number) >= 2), 'where');
        assertSame(mirror.firstWhere(x, series, (v: any) => v === 5), tsAnalysis.firstWhere(x, series, v => v === 5), 'firstWhere');
    });
});
