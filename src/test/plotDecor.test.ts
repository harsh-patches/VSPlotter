import * as assert from 'assert';
import * as path from 'path';
import { mean } from '../analysis';
import {
    computePlotDecor,
    createPlotInfo,
    isValidPlotAnnotations,
    isValidPlotDecorConfig,
    isValidPlotLimitSpec,
    isValidPlotReferenceLine,
    isValidPlotSigmaBounds,
    PlotSettings,
    prunePlotDecorForColumns,
    realignPlotSettingsAfterColumnChange,
    writePlotSettingsDraft
} from '../vsplotter';
import type { PlotDecorConfig } from '../plotDecor';

const x = [0, 1, 2, 3, 4];
const yPass = [1, 2, 3, 4, 5];
const yFail = [1, 2, 9, 4, 5];
const seriesY = (name: string, values: (number | null)[]) => [{ name, values }];

suite('computePlotDecor', () => {
    test('returns undefined for absent or empty config', () => {
        assert.strictEqual(computePlotDecor(undefined, seriesY('Y', yPass), x), undefined);
        assert.strictEqual(computePlotDecor({}, seriesY('Y', yPass), x), undefined);
    });

    test('pass/warn/fail gating: value exactly on max is in spec', () => {
        const pass = computePlotDecor(
            { limits: { column: 'Y', min: 1, max: 5 } },
            seriesY('Y', yPass),
            x
        );
        assert.ok(pass?.overlays);
        assert.strictEqual(pass!.overlays![0].status, 'pass');
        assert.ok(!pass!.annotations || pass!.annotations.every(a => a.kind !== 'limit-fail'));

        const warn = computePlotDecor(
            { limits: { column: 'Y', min: 0, max: 10, warnMin: 2, warnMax: 4 } },
            seriesY('Y', yPass),
            x
        );
        assert.strictEqual(warn!.overlays![0].status, 'warn');

        const fail = computePlotDecor(
            { limits: { column: 'Y', min: 1, max: 5 } },
            seriesY('Y', yFail),
            x
        );
        assert.strictEqual(fail!.overlays![0].status, 'fail');
        const failAnns = (fail!.annotations || []).filter(a => a.kind === 'limit-fail');
        assert.ok(failAnns.length >= 1, 'fail regions emitted as annotations');
        assert.strictEqual(failAnns[0].color, 'rgba(241,76,76,0.16)');
    });

    test('sigma control vs series shapes; k defaults to 2', () => {
        const control = computePlotDecor(
            { sigmaBounds: { column: 'Y' } },
            seriesY('Y', yPass),
            x
        );
        const m = mean(yPass);
        assert.ok(control?.bands && control.bands[0].mode === 'control');
        if (control!.bands![0].mode === 'control') {
            assert.strictEqual(control!.bands![0].k, 2);
            assert.strictEqual(control!.bands![0].center, m);
            assert.ok(Number.isFinite(control!.bands![0].lower));
            assert.ok(Number.isFinite(control!.bands![0].upper));
        }

        const seriesMode = computePlotDecor(
            { sigmaBounds: { column: 'Y', k: 1, mode: 'series' } },
            seriesY('Y', yPass),
            x
        );
        assert.ok(seriesMode?.bands && seriesMode.bands[0].mode === 'series');
        if (seriesMode!.bands![0].mode === 'series') {
            assert.strictEqual(seriesMode!.bands![0].k, 1);
            assert.strictEqual(seriesMode!.bands![0].values.length, yPass.length);
            assert.ok(Number.isFinite(seriesMode!.bands![0].half));
        }
    });

    test('sigma band uses caller-provided (post-transform) values', () => {
        const raw = [1, 10, 100];
        const logged = raw.map(Math.log10);
        const bandRaw = computePlotDecor({ sigmaBounds: { k: 1 } }, seriesY('Y', raw), [0, 1, 2]);
        const bandLog = computePlotDecor({ sigmaBounds: { k: 1 } }, seriesY('Y', logged), [0, 1, 2]);
        assert.ok(bandRaw?.bands && bandRaw.bands[0].mode === 'control');
        assert.ok(bandLog?.bands && bandLog.bands[0].mode === 'control');
        if (bandRaw!.bands![0].mode === 'control' && bandLog!.bands![0].mode === 'control') {
            assert.notStrictEqual(bandRaw!.bands![0].center, bandLog!.bands![0].center);
            assert.ok(Math.abs(bandLog!.bands![0].center - mean(logged)) < 1e-12);
        }
    });

    test('refline stat defaults to max; explicit value ignores column', () => {
        const byStat = computePlotDecor(
            { referenceLines: { column: 'Y' } },
            seriesY('Y', yPass),
            x
        );
        assert.strictEqual(byStat!.refLines![0].value, 5);

        const byValue = computePlotDecor(
            { referenceLines: { column: 'Y', value: 1.5, stat: 'max' } },
            seriesY('Y', yPass),
            x
        );
        assert.strictEqual(byValue!.refLines![0].value, 1.5);
        assert.strictEqual(byValue!.refLines![0].series, 'Y');
    });

    test('sigma suppressed when isOverlay; valued refline still applies', () => {
        const bundle = computePlotDecor(
            {
                sigmaBounds: { column: 'Y', k: 2 },
                referenceLines: { value: 3 },
                limits: { column: 'Y', max: 10 }
            },
            seriesY('Y', yPass),
            x,
            { isOverlay: true }
        );
        assert.ok(!bundle?.bands || bundle.bands.length === 0);
        assert.ok(bundle?.refLines && bundle.refLines.length === 1);
        assert.ok(bundle?.overlays && bundle.overlays.length === 1);
    });

    test('non-finite and all-null columns do not produce NaN bounds', () => {
        const allNull = computePlotDecor(
            { sigmaBounds: { column: 'Y' }, referenceLines: { column: 'Y', stat: 'mean' } },
            seriesY('Y', [null, null, null]),
            x
        );
        assert.strictEqual(allNull, undefined);

        const mixed = computePlotDecor(
            { sigmaBounds: { column: 'Y', k: 1 } },
            seriesY('Y', [1, null, NaN as unknown as number, 3]),
            [0, 1, 2, 3]
        );
        assert.ok(mixed?.bands && mixed.bands[0].mode === 'control');
        if (mixed!.bands![0].mode === 'control') {
            assert.ok(Number.isFinite(mixed!.bands![0].center));
            assert.ok(Number.isFinite(mixed!.bands![0].lower));
            assert.ok(Number.isFinite(mixed!.bands![0].upper));
        }
    });

    test('string annotations expression produces points', () => {
        const bundle = computePlotDecor(
            { annotations: 'transitions(col("State"))' },
            [
                { name: 'X', values: [0, 1, 2, 3] },
                { name: 'State', values: [0, 0, 1, 1] }
            ],
            [0, 1, 2, 3],
            { xName: 'X' }
        );
        assert.ok(bundle?.annotations && bundle.annotations.length >= 1);
        assert.ok(Number.isFinite(bundle!.annotations![0].x));
    });

    test('unresolved {{params.name}} limits emit no overlay and warn', () => {
        const bundle = computePlotDecor(
            { limits: { column: 'Y', max: '{{params.cap}}' } },
            seriesY('Y', yPass),
            x
        );
        assert.ok(!bundle?.overlays || bundle.overlays.length === 0);
        assert.ok(bundle?.warnings && bundle.warnings.some(w => /params/.test(w)));
    });

    test('defaults column to first Y and stamps series', () => {
        const bundle = computePlotDecor(
            { limits: { max: 10 }, sigmaBounds: { k: 1 } },
            [
                { name: 'X', values: x },
                { name: 'A', values: yPass },
                { name: 'B', values: yPass }
            ],
            x,
            { xName: 'X' }
        );
        assert.strictEqual(bundle!.overlays![0].series, 'A');
        assert.strictEqual(bundle!.bands![0].series, 'A');
    });

    test('leaves scale unset unless the author set it', () => {
        const bundle = computePlotDecor(
            { limits: { column: 'Y', max: 10, scale: 'numeric' }, sigmaBounds: { column: 'Y' } },
            seriesY('Y', yPass),
            x
        );
        assert.strictEqual(bundle!.overlays![0].scale, 'numeric');
        assert.strictEqual(bundle!.bands![0].scale, undefined);
    });
});

suite('PlotDecorConfig validators', () => {
    test('isValidPlotLimitSpec requires min or max', () => {
        assert.ok(!isValidPlotLimitSpec({}));
        assert.ok(!isValidPlotLimitSpec({ warnMax: 1 }));
        assert.ok(isValidPlotLimitSpec({ max: 1 }));
        assert.ok(isValidPlotLimitSpec({ min: 0, max: '{{params.cap}}' }));
    });

    test('isValidPlotSigmaBounds requires k > 0 when set', () => {
        assert.ok(isValidPlotSigmaBounds({}));
        assert.ok(isValidPlotSigmaBounds({ k: 2, mode: 'series' }));
        assert.ok(!isValidPlotSigmaBounds({ k: 0 }));
        assert.ok(!isValidPlotSigmaBounds({ k: -1 }));
        assert.ok(!isValidPlotSigmaBounds({ mode: 'other' }));
    });

    test('isValidPlotReferenceLine needs value or non-empty column', () => {
        assert.ok(isValidPlotReferenceLine({ value: 3 }));
        assert.ok(isValidPlotReferenceLine({ column: 'Y' }));
        assert.ok(!isValidPlotReferenceLine({}));
        assert.ok(!isValidPlotReferenceLine({ column: '' }));
    });

    test('isValidPlotAnnotations string or points with finite x', () => {
        assert.ok(isValidPlotAnnotations('transitions(col("S"))'));
        assert.ok(isValidPlotAnnotations([{ x: 1, kind: 'rising' }]));
        assert.ok(isValidPlotAnnotations([{ x: 1, xEnd: 2 }]));
        assert.ok(!isValidPlotAnnotations([{ x: 3, xEnd: 1 }]));
        assert.ok(!isValidPlotAnnotations([{ kind: 'x' }]));
        assert.ok(!isValidPlotAnnotations(12));
    });

    test('isValidPlotDecorConfig', () => {
        assert.ok(isValidPlotDecorConfig({}));
        assert.ok(isValidPlotDecorConfig({ limits: { max: 1 } }));
        assert.ok(!isValidPlotDecorConfig({ limits: {} }));
        assert.ok(!isValidPlotDecorConfig({ annotations: { x: 1 } }));
    });

    test('prunePlotDecorForColumns drops unresolved column specs, keeps annotations', () => {
        const cfg: PlotDecorConfig = {
            limits: { column: 'Gone', max: 1 },
            sigmaBounds: { column: 'Keep', k: 2 },
            referenceLines: { column: 'Gone', stat: 'max' },
            annotations: 'transitions(col("Keep"))'
        };
        const pruned = prunePlotDecorForColumns(cfg, new Set(['Keep', 'X']));
        assert.ok(pruned);
        assert.strictEqual(pruned!.limits, undefined);
        assert.ok(pruned!.sigmaBounds);
        assert.strictEqual(pruned!.referenceLines, undefined);
        assert.strictEqual(pruned!.annotations, 'transitions(col("Keep"))');
    });
});

suite('createPlotInfo decorations', () => {
    test('createPlotInfo attaches computed decor from settings', async () => {
        const csv = path.join(__dirname, '..', '..', 'media', 'data', 'sampledata.csv');
        const settings = PlotSettings.fromJSON({
            x: 'X',
            y: ['Sin(x)'],
            decor: { limits: { column: 'Sin(x)', max: 0.3, label: 'cap' } }
        });
        const info = await createPlotInfo(csv, settings, true, undefined, { allowPrompt: false }, true);
        assert.ok(info.decor?.overlays && info.decor.overlays.length === 1);
        assert.strictEqual(info.decor!.overlays![0].status, 'fail');
        assert.ok((info.decor!.annotations || []).some(a => a.kind === 'limit-fail'));
    });

    test('realignPlotSettingsAfterColumnChange drops dangling decor columns', () => {
        const previous = PlotSettings.fromJSON({
            x: 'Time',
            y: ['A', 'B'],
            decor: { limits: { column: 'B', max: 1 } }
        });
        const next = PlotSettings.fromJSON({
            x: 'Time',
            y: ['A'],
            decor: { limits: { column: 'B', max: 1 } }
        });
        const aligned = realignPlotSettingsAfterColumnChange(previous, next);
        assert.ok(!aligned.decor || !aligned.decor.limits);
    });

    test('writePlotSettingsDraft copies pruned decor after an X/Y change', () => {
        const draft = PlotSettings.fromJSON({
            x: 'Time',
            y: ['A', 'B'],
            decor: {
                limits: { column: 'B', max: 1 },
                referenceLines: { column: 'A', stat: 'mean' }
            }
        }).toJSON();
        const previous = PlotSettings.fromJSON(draft);
        draft.y = ['A'];
        const aligned = realignPlotSettingsAfterColumnChange(previous, PlotSettings.fromJSON(draft));
        writePlotSettingsDraft(draft, aligned);
        assert.ok(draft.decor?.referenceLines);
        assert.ok(!draft.decor?.limits);
        const saved = PlotSettings.fromJSON(draft);
        assert.ok(saved.decor?.referenceLines);
        assert.ok(!saved.decor?.limits);
    });

    test('file-pattern auto-plot JSON keeps decor through isValid/fromJSON', () => {
        const raw = {
            x: 'X',
            y: ['Sin(x)', 'Cos(x)'],
            opts: { title: 'File-pattern decorations' },
            decor: {
                limits: { column: 'Sin(x)', min: -0.5, max: 0.5, label: 'sin spec' },
                annotations: 'crossings(col("Sin(x)"), 0)'
            }
        };
        assert.ok(PlotSettings.isValid(raw));
        const s = PlotSettings.fromJSON(raw as Parameters<typeof PlotSettings.fromJSON>[0]);
        assert.deepStrictEqual(s.decor, raw.decor);
        assert.ok(s.toJSON().decor);
    });
});
