import * as assert from 'assert';
import {
    crossings,
    firstCross,
    lastCross,
    transitions,
    pulses,
    peaks,
    plateaus,
    outliers,
    dwell,
    countWhere,
    regions,
    where,
    firstWhere,
    timeWhen,
    maxDwell,
    maxRegionWidth,
    timeUntil,
    statePath,
    matchesSequence,
    forwardDelta,
    uniformStep,
    stepViolations,
    isMonotonic,
    monotonicViolations,
    implies,
    violationCount,
    violations,
    withColor,
    min,
    max,
    mean,
    median,
    std,
    sum,
    count,
    numeric,
    variance,
    stdSample,
    percentile,
    quantiles,
    histogram,
    corr,
    rolling,
    resolveSigmaWindow,
    sigmaWindowStats,
    cumsum,
    linfit,
    decimate,
    resample,
    delta,
    pct
} from '../analysis';

suite('analysis: crossings', () => {
    test('detects rising and falling crossings with interpolated x', () => {
        const x = [0, 1, 2, 3, 4];
        const y = [0, 2, 0, 2, 0];
        const c = crossings(x, y, 1);
        assert.strictEqual(c.length, 4);
        assert.strictEqual(c[0].kind, 'rising');
        assert.strictEqual(c[0].x, 0.5);
        assert.strictEqual(c[1].kind, 'falling');
        assert.strictEqual(c[1].x, 1.5);
    });

    test('dir filter restricts to rising only', () => {
        const y = [0, 2, 0, 2, 0];
        const c = crossings(undefined, y, 1, 'rising');
        assert.strictEqual(c.length, 2);
        assert.ok(c.every(p => p.kind === 'rising'));
    });

    test('uses index as x when x omitted', () => {
        const c = crossings(undefined, [0, 10], 5);
        assert.strictEqual(c.length, 1);
        assert.strictEqual(c[0].x, 0.5);
    });

    test('firstCross and lastCross', () => {
        const y = [0, 2, 0, 2, 0];
        assert.strictEqual(firstCross(undefined, y, 1)!.kind, 'rising');
        assert.strictEqual(lastCross(undefined, y, 1)!.kind, 'falling');
        assert.strictEqual(firstCross(undefined, [0, 0, 0], 1), null);
    });

    test('ignores non-finite gaps', () => {
        const y = [0, null, 2, NaN, 0];
        const c = crossings([0, 1, 2, 3, 4], y as number[], 1);
        assert.strictEqual(c.length, 2);
    });
});

suite('analysis: transitions', () => {
    test('emits from/to on categorical change', () => {
        const y = ['IDLE', 'IDLE', 'RUN', 'RUN', 'STOP'];
        const t = transitions([0, 1, 2, 3, 4], y);
        assert.strictEqual(t.length, 2);
        assert.deepStrictEqual([t[0].from, t[0].to], ['IDLE', 'RUN']);
        assert.strictEqual(t[0].x, 2);
        assert.deepStrictEqual([t[1].from, t[1].to], ['RUN', 'STOP']);
    });

    test('skips nulls and works on numbers', () => {
        const y = [1, null, 1, 2, 2];
        const t = transitions(undefined, y as number[]);
        assert.strictEqual(t.length, 1);
        assert.strictEqual(t[0].from, 1);
        assert.strictEqual(t[0].to, 2);
        assert.strictEqual(t[0].y, 2);
    });
});

suite('analysis: pulses', () => {
    test('single pulse with width and positive area', () => {
        const x = [0, 1, 2, 3, 4];
        const y = [0, 2, 2, 2, 0];
        const p = pulses(x, y, 1);
        assert.strictEqual(p.length, 1);
        assert.strictEqual(p[0].kind, 'pulse');
        assert.strictEqual(p[0].x, 0.5);
        assert.strictEqual(p[0].xEnd, 3.5);
        assert.strictEqual(p[0].width, 3);
        assert.strictEqual(p[0].y, 2);
        assert.ok((p[0].area ?? 0) > 0);
    });

    test('two separate pulses', () => {
        const y = [0, 2, 0, 2, 0];
        const p = pulses(undefined, y, 1);
        assert.strictEqual(p.length, 2);
    });

    test('series starting above level', () => {
        const p = pulses([0, 1, 2], [5, 5, 0], 1);
        assert.strictEqual(p.length, 1);
        assert.strictEqual(p[0].x, 0);
    });
});

suite('analysis: peaks', () => {
    test('finds local maxima', () => {
        const y = [0, 3, 0, 5, 0, 1, 0];
        const p = peaks(undefined, y);
        assert.deepStrictEqual(p.map(e => e.index), [1, 3, 5]);
    });

    test('minProminence filters small bumps', () => {
        const y = [0, 3, 0, 5, 0, 1, 0];
        const p = peaks(undefined, y, { minProminence: 2 });
        assert.deepStrictEqual(p.map(e => e.index), [1, 3]);
    });

    test('minDistance thins nearby peaks keeping taller', () => {
        const x = [0, 1, 2, 3, 4];
        const y = [0, 3, 0, 5, 0];
        const p = peaks(x, y, { minDistance: 3 });
        assert.strictEqual(p.length, 1);
        assert.strictEqual(p[0].index, 3);
    });
});

suite('analysis: plateaus', () => {
    test('detects flat region within tolerance', () => {
        const x = [0, 1, 2, 3, 4];
        const y = [0, 5, 5.05, 4.98, 0];
        const pl = plateaus(x, y, 0.1);
        assert.strictEqual(pl.length, 1);
        assert.strictEqual(pl[0].index, 1);
        assert.strictEqual(pl[0].endIndex, 3);
        assert.ok(Math.abs((pl[0].y ?? 0) - 5.01) < 0.02);
    });
});

suite('analysis: outliers', () => {
    test('flags a large deviation', () => {
        const y = [1, 1, 1, 1, 100, 1, 1, 1];
        const o = outliers(undefined, y, 2);
        assert.strictEqual(o.length, 1);
        assert.strictEqual(o[0].index, 4);
        assert.strictEqual(o[0].y, 100);
    });

    test('no outliers on flat series', () => {
        assert.strictEqual(outliers(undefined, [2, 2, 2, 2], 3).length, 0);
    });
});

suite('analysis: dwell', () => {
    test('sums forward intervals in a state', () => {
        const x = [0, 1, 2, 4, 8];
        const y = ['A', 'B', 'B', 'A', 'A'];
        assert.strictEqual(dwell(x, y, 'B'), 3);
    });
});

suite('analysis: countWhere / regions', () => {
    test('countWhere counts samples meeting a condition', () => {
        const y = [0, 3, 0, 12, 14, 20, 0];
        assert.strictEqual(countWhere(y, v => v === 0), 3);
        assert.strictEqual(countWhere(y, v => (v as number) < 5), 4);
        assert.strictEqual(countWhere(y, v => (v as number) > 10 && (v as number) < 15), 2);
    });

    test('countWhere works on categorical columns', () => {
        const y = ['A', 'B', 'B', 'A', 'B'];
        assert.strictEqual(countWhere(y, v => v === 'B'), 3);
    });

    test('regions returns one event per contiguous episode', () => {
        const x = [0, 1, 2, 3, 4, 5, 6];
        const y = [0, 12, 13, 0, 0, 11, 12];
        const r = regions(x, y, v => (v as number) > 10);
        assert.strictEqual(r.length, 2);
        assert.strictEqual(r[0].index, 1);
        assert.strictEqual(r[0].endIndex, 2);
        assert.strictEqual(r[0].width, 2);
        assert.strictEqual(r[1].index, 5);
        assert.strictEqual(r[1].endIndex, 6);
    });

    test('regions closes an episode that runs to the end', () => {
        const r = regions(undefined, [0, 5, 5, 5], v => v === 5);
        assert.strictEqual(r.length, 1);
        assert.strictEqual(r[0].index, 1);
        assert.strictEqual(r[0].endIndex, 3);
    });
});

suite('analysis: stats', () => {
    test('scalar reducers ignore non-finite values', () => {
        const y = [1, 2, 3, 4, null, NaN] as number[];
        assert.strictEqual(min(y), 1);
        assert.strictEqual(max(y), 4);
        assert.strictEqual(mean(y), 2.5);
        assert.strictEqual(median(y), 2.5);
        assert.strictEqual(sum(y), 10);
        assert.strictEqual(count(y), 4);
        assert.ok(Math.abs(std([2, 4, 4, 4, 5, 5, 7, 9]) - 2) < 1e-9);
    });

    test('empty series stats are NaN', () => {
        assert.ok(Number.isNaN(mean([])));
        assert.ok(Number.isNaN(std([])));
    });

    test('numeric filters to finite values', () => {
        assert.deepStrictEqual(numeric([1, null, NaN, 2]), [1, 2]);
    });

    test('variance and stdSample', () => {
        const y = [2, 4, 4, 4, 5, 5, 7, 9];
        assert.ok(Math.abs(variance(y) - 4) < 1e-9);
        assert.ok(Math.abs(stdSample(y) - Math.sqrt(32 / 7)) < 1e-9);
        assert.ok(Number.isNaN(stdSample([1])));
    });

    test('percentile and quantiles', () => {
        const y = [0, 10, 20, 30, 40];
        assert.strictEqual(percentile(y, 0), 0);
        assert.strictEqual(percentile(y, 100), 40);
        assert.strictEqual(percentile(y, 50), 20);
        assert.strictEqual(percentile(y, 25), 10);
        const q = quantiles(y, [0, 50, 100]);
        assert.strictEqual(q.p0, 0);
        assert.strictEqual(q.p50, 20);
        assert.strictEqual(q.p100, 40);
        assert.ok(Number.isNaN(percentile([], 50)));
    });

    test('histogram bins finite values', () => {
        const bins = histogram([1, 2, 3, 4, 5], 2);
        assert.strictEqual(bins.length, 2);
        assert.strictEqual(bins[0].count + bins[1].count, 5);
        assert.deepStrictEqual(histogram([]), []);
        assert.strictEqual(histogram([3, 3, 3], 5).length, 1);
    });

    test('corr is Pearson correlation', () => {
        assert.ok(Math.abs(corr([1, 2, 3, 4], [2, 4, 6, 8]) - 1) < 1e-9);
        assert.ok(Math.abs(corr([1, 2, 3, 4], [8, 6, 4, 2]) + 1) < 1e-9);
        assert.ok(Number.isNaN(corr([1], [1])));
    });

    test('rolling trailing window', () => {
        const r = rolling([1, 2, 3, 4, 5], 3, 'mean');
        assert.strictEqual(r[0], null);
        assert.strictEqual(r[1], null);
        assert.strictEqual(r[2], 2);
        assert.strictEqual(r[3], 3);
        assert.strictEqual(r[4], 4);
    });

    test('sigmaWindowStats global vs rolling', () => {
        assert.strictEqual(resolveSigmaWindow(1), undefined);
        assert.strictEqual(resolveSigmaWindow(2.9), 2);
        const y = [1, 2, 3, 4, 5];
        const g = sigmaWindowStats(y);
        assert.strictEqual(g.kind, 'global');
        if (g.kind === 'global') {
            assert.strictEqual(g.mean, 3);
            assert.ok(Math.abs(g.std - Math.sqrt(2)) < 1e-12);
        }
        const r = sigmaWindowStats(y, 1);
        assert.strictEqual(r.kind, 'global', 'window < 2 is omitted');
        const w = sigmaWindowStats(y, 3);
        assert.strictEqual(w.kind, 'rolling');
        if (w.kind === 'rolling') {
            assert.strictEqual(w.mean[0], null);
            assert.strictEqual(w.mean[2], 2);
            assert.ok(w.std[0] === null);
            assert.ok(typeof w.std[2] === 'number' && Number.isFinite(w.std[2]));
        }
    });

    test('cumsum skips non-finite', () => {
        assert.deepStrictEqual(cumsum([1, 2, null, 3]), [1, 3, null, 6]);
    });

    test('linfit recovers known line', () => {
        const x = [0, 1, 2, 3];
        const y = [1, 3, 5, 7]; // y = 2x + 1
        const fit = linfit(x, y);
        assert.ok(Math.abs(fit.slope - 2) < 1e-9);
        assert.ok(Math.abs(fit.intercept - 1) < 1e-9);
        assert.ok(Math.abs(fit.r2 - 1) < 1e-9);
    });

    test('decimate / resample keep every n-th finite', () => {
        assert.deepStrictEqual(decimate([1, 2, 3, 4, 5], 2), [1, null, 3, null, 5]);
        assert.deepStrictEqual(resample([1, 2, 3, 4], 2, false), [1, 3]);
    });

    test('delta and pct', () => {
        assert.strictEqual(delta(12, 10), 2);
        assert.strictEqual(pct(12, 10), 20);
        assert.ok(Number.isNaN(pct(1, 0)));
    });
});

suite('analysis: temporal helpers', () => {
    const x = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const y = ['IDLE', 'IDLE', 'RUN', 'RUN', 'X', 'COOLDOWN', 'COOLDOWN', 'IDLE', 'IDLE'];

    test('where lists every matching sample; firstWhere / timeWhen take the first', () => {
        const all = where(x, y, v => v === 'IDLE');
        assert.strictEqual(all.length, 4);
        assert.deepStrictEqual(all.map(e => e.index), [0, 1, 7, 8]);
        assert.ok(all.every(e => e.kind === 'where'));

        const hot = where([0, 1, 2, 3, 4], [90, 105, 112, 99, 120], v => (v as number) > 110);
        assert.strictEqual(hot.length, 2);
        assert.strictEqual(hot[0].index, 2);
        assert.strictEqual(hot[0].y, 112);
        assert.strictEqual(hot[1].y, 120);

        const ev = firstWhere(x, y, v => v === 'RUN');
        assert.ok(ev);
        assert.strictEqual(ev!.index, 2);
        assert.strictEqual(ev!.x, 2);
        assert.strictEqual(timeWhen(x, y, v => v === 'RUN'), 2);
        assert.strictEqual(timeWhen(x, y, v => v === 'MISSING'), null);
        assert.deepStrictEqual(where(x, y, v => v === 'MISSING'), []);
    });

    test('maxDwell / maxRegionWidth use region widths', () => {
        assert.strictEqual(maxDwell(x, y, 'RUN'), 2);
        assert.strictEqual(maxDwell(x, y, 'IDLE'), 2);
        assert.strictEqual(maxDwell(x, y, 'GONE'), 0);
        assert.strictEqual(maxRegionWidth(x, y, v => v === 'COOLDOWN'), 2);
    });

    test('dwell and regions widths agree for the same episode', () => {
        const xs = [0, 10, 20, 30, 40];
        const ys = [0, 1, 1, 1, 0];
        assert.strictEqual(dwell(xs, ys, 1), 30);
        const r = regions(xs, ys, v => v === 1);
        assert.strictEqual(r.length, 1);
        assert.strictEqual(r[0].width, 30);
    });

    test('transitions skips NaN holes', () => {
        const xs = [0, 1, 2, 3, 4];
        const ys = [1, NaN, NaN, 2, 2];
        const t = transitions(xs, ys);
        assert.strictEqual(t.length, 1);
        assert.strictEqual(t[0].from, 1);
        assert.strictEqual(t[0].to, 2);
        assert.strictEqual(t[0].index, 3);
    });

    test('timeUntil handles direct and indirect paths', () => {
        // Leave RUN at index 4 (X), enter COOLDOWN at 5 → Δx = 1
        assert.strictEqual(timeUntil(x, y, 'RUN', 'COOLDOWN'), 1);
        const direct = ['A', 'A', 'B', 'B'];
        assert.strictEqual(timeUntil([0, 1, 2, 3], direct, 'A', 'B'), 0);
    });

    test('timeUntil returns null when never left or never reached', () => {
        assert.strictEqual(timeUntil([0, 1, 2], ['RUN', 'RUN', 'RUN'], 'RUN', 'COOLDOWN'), null);
        assert.strictEqual(timeUntil(x, y, 'MISSING', 'COOLDOWN'), null);
        assert.strictEqual(timeUntil(x, y, 'RUN', 'MISSING'), null);
    });

    test('statePath and matchesSequence (contiguous subsequence)', () => {
        assert.deepStrictEqual(statePath(y), ['IDLE', 'RUN', 'X', 'COOLDOWN', 'IDLE']);
        assert.strictEqual(matchesSequence(y, ['IDLE', 'RUN', 'X', 'COOLDOWN']), true);
        assert.strictEqual(matchesSequence(y, ['RUN', 'COOLDOWN']), false); // gap (X)
        assert.strictEqual(matchesSequence(y, ['IDLE', 'RUN']), true);
        assert.strictEqual(matchesSequence(y, ['COOLDOWN', 'IDLE']), true);
    });
});

suite('analysis: series-shape helpers', () => {
    test('forwardDelta with and without modulus', () => {
        assert.strictEqual(forwardDelta(3, 5), 2);
        assert.strictEqual(forwardDelta(65535, 0, 65536), 1);
        assert.strictEqual(forwardDelta(5, 4, 65536), 65535);
    });

    test('uniformStep / stepViolations plain and uint16 wrap', () => {
        assert.strictEqual(uniformStep([1, 2, 3, 4], 1), true);
        assert.strictEqual(uniformStep([1, 2, 4], 1), false);
        assert.strictEqual(stepViolations(undefined, [1, 2, 4], 1).length, 1);
        assert.strictEqual(stepViolations(undefined, [1, 2, 4], 1)[0].y, 2);
        const wrap = [65534, 65535, 0, 1];
        assert.strictEqual(uniformStep(wrap, 1, { modulus: 65536 }), true);
        assert.strictEqual(uniformStep([5, 4], 1, { modulus: 65536 }), false);
        assert.strictEqual(uniformStep([42], 1), true);
    });

    test('isMonotonic / monotonicViolations directions and wrap', () => {
        assert.strictEqual(isMonotonic([1, 2, 2, 3]), true);
        assert.strictEqual(isMonotonic([1, 2, 2, 3], { direction: 'increasing' }), false);
        assert.strictEqual(isMonotonic([3, 2, 1], { direction: 'decreasing' }), true);
        assert.strictEqual(isMonotonic([1, 3, 2]), false);
        assert.strictEqual(monotonicViolations(undefined, [1, 3, 2]).length, 1);
        const wrap = [65534, 65535, 0, 1];
        assert.strictEqual(isMonotonic(wrap, { direction: 'nondecreasing', modulus: 65536 }), true);
        assert.strictEqual(isMonotonic([5, 4], { direction: 'nondecreasing', modulus: 65536 }), false);
    });
});

suite('analysis: implication helpers', () => {
    test('implies / violationCount / violations', () => {
        const state = ['IDLE', 'OPERATE', 'OPERATE', 'IDLE'];
        const temp = [90, 100, 130, 90];
        const ante = (i: number) => state[i] === 'OPERATE';
        const cons = (i: number) => temp[i] <= 120;
        assert.strictEqual(implies(4, ante, cons), false);
        assert.strictEqual(violationCount(4, ante, cons), 1);
        const vs = violations([0, 1, 2, 3], 4, ante, cons);
        assert.strictEqual(vs.length, 1);
        assert.strictEqual(vs[0].index, 2);
        assert.strictEqual(vs[0].kind, 'violation');
        // Vacuous: antecedent never holds.
        assert.strictEqual(implies(4, () => false, () => false), true);
        assert.strictEqual(violationCount(4, () => false, () => false), 0);
    });
});

suite('analysis: withColor', () => {
    test('sets color on shallow copies without mutating input', () => {
        const src = [{ index: 0, x: 1, kind: 'step' }, { index: 2, x: 3, kind: 'mono', color: 'blue' }];
        const out = withColor(src, 'red');
        assert.strictEqual(out.length, 2);
        assert.strictEqual(out[0].color, 'red');
        assert.strictEqual(out[1].color, 'red');
        assert.notStrictEqual(out[0], src[0]);
        assert.strictEqual(src[0].color, undefined);
        assert.strictEqual(src[1].color, 'blue');
    });

    test('non-array / empty color edge cases', () => {
        assert.deepStrictEqual(withColor(null, 'red'), []);
        assert.deepStrictEqual(withColor(undefined, 'red'), []);
        const src = [{ index: 0, x: 1, kind: 'step', color: 'blue' }];
        const empty = withColor(src, '');
        assert.strictEqual(empty.length, 1);
        assert.strictEqual(empty[0].color, 'blue');
        assert.notStrictEqual(empty[0], src[0]);
        const bad = withColor(src, 1 as unknown as string);
        assert.strictEqual(bad[0].color, 'blue');
        assert.strictEqual(withColor([null, { index: 1, x: 2, kind: 'v' }], 'red')[0], null);
        assert.strictEqual(withColor([null, { index: 1, x: 2, kind: 'v' }], 'red')[1].color, 'red');
    });
});
