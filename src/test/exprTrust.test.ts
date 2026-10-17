import * as assert from 'assert';
import * as vsplotter from '../vsplotter';
import {
    setExpressionTrustGate,
    resetExpressionTrustGate,
    expressionsAllowed,
    assertExpressionsAllowed
} from '../exprTrust';

suite('exprTrust gate', () => {
    teardown(() => resetExpressionTrustGate());

    test('defaults to allowed (CLI / tests unaffected)', () => {
        resetExpressionTrustGate();
        assert.strictEqual(expressionsAllowed(), true);
        assert.doesNotThrow(() => assertExpressionsAllowed('x'));
    });

    test('honors the wired predicate and fails closed on a throwing one', () => {
        setExpressionTrustGate(() => false);
        assert.strictEqual(expressionsAllowed(), false);
        assert.throws(() => assertExpressionsAllowed('plot computed column expressions'),
            /untrusted .* restricted/);
        setExpressionTrustGate(() => { throw new Error('boom'); });
        assert.strictEqual(expressionsAllowed(), false); // never fails open
    });
});

suite('plot computed columns: Restricted Mode gating', () => {
    teardown(() => resetExpressionTrustGate());

    function exprSettings() {
        return new vsplotter.PlotSettings(
            't', ['vp:dbl'], undefined, undefined, undefined, undefined,
            { 'vp:dbl': { expr: 'params.data["t"] * 2' } }, 'vp:'
        );
    }
    function sourceSettings() {
        return new vsplotter.PlotSettings(
            't', ['vp:cp'], undefined, undefined, undefined, undefined,
            { 'vp:cp': { source: 't', transform: 'delta' } }, 'vp:'
        );
    }
    function fixture() {
        const fileData: vsplotter.PlotFileData = {
            headers: [vsplotter.ROW_NUM_NAME, 't'],
            rowData: [{ [vsplotter.ROW_NUM_NAME]: 0, t: 10 }, { [vsplotter.ROW_NUM_NAME]: 1, t: 13 }]
        };
        return fileData;
    }

    test('expr computed columns evaluate when trusted (default)', () => {
        resetExpressionTrustGate();
        const settings = exprSettings();
        const fileData = fixture();
        const enumData = vsplotter.processFileData(fileData, settings, false);
        vsplotter.evaluateAndMergePlotComputedColumns(enumData, fileData, settings);
        assert.deepStrictEqual(enumData.data['vp:dbl'] as (number | null)[], [20, 26]);
    });

    test('expr computed columns are refused when untrusted', () => {
        setExpressionTrustGate(() => false);
        const settings = exprSettings();
        const fileData = fixture();
        const enumData = vsplotter.processFileData(fileData, settings, false);
        assert.throws(
            () => vsplotter.evaluateAndMergePlotComputedColumns(enumData, fileData, settings),
            /untrusted .* restricted/
        );
    });

    test('source / transform columns still work when untrusted', () => {
        setExpressionTrustGate(() => false);
        const settings = sourceSettings();
        const fileData = fixture();
        const enumData = vsplotter.processFileData(fileData, settings, false);
        assert.doesNotThrow(() =>
            vsplotter.evaluateAndMergePlotComputedColumns(enumData, fileData, settings));
        assert.deepStrictEqual(enumData.data['vp:cp'] as (number | null)[], [0, 3]);
    });
});
