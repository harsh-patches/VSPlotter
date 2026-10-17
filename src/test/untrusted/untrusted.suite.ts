/*
 * Restricted Mode integration checks.
 *
 * This suite runs in a GENUINELY UNTRUSTED workspace — launched by
 * scripts/run-untrusted-tests.mjs WITHOUT `--disable-workspace-trust`, so the
 * default test harness (which forces trust) does not and must not run it. The
 * file is named `*.suite.ts`, not `*.test.ts`, to stay out of the default glob.
 *
 * It proves end-to-end that, with workspace.isTrusted === false, the extension
 * wires the expression trust gate closed and host-side plot computed-column
 * expressions are refused rather than evaluated as Node code.
 */
import * as vscode from 'vscode';
import * as assert from 'assert';
import { expressionsAllowed } from '../../exprTrust';
import * as vsplotter from '../../vsplotter';

export async function run(): Promise<void> {
    // Activate the extension so activate() wires setExpressionTrustGate(isTrusted).
    const ext = vscode.extensions.getExtension('RafaelArvelo.vsplotter');
    if (ext && !ext.isActive) {
        await ext.activate();
    }

    // 1) The harness must be a real untrusted workspace.
    assert.strictEqual(
        vscode.workspace.isTrusted,
        false,
        'expected an untrusted workspace (launch without --disable-workspace-trust)'
    );

    // 2) The extension must have closed the expression trust gate.
    assert.strictEqual(
        expressionsAllowed(),
        false,
        'expression gate should be closed when the workspace is untrusted'
    );

    // 3) A plot computed-column `expr` (arbitrary Node in the host) must be refused.
    const fileData: vsplotter.PlotFileData = {
        headers: [vsplotter.ROW_NUM_NAME, 't'],
        rowData: [{ [vsplotter.ROW_NUM_NAME]: 0, t: 10 }, { [vsplotter.ROW_NUM_NAME]: 1, t: 13 }]
    };
    const settings = new vsplotter.PlotSettings(
        't', ['vp:x'], undefined, undefined, undefined, undefined,
        { 'vp:x': { expr: 'params.data["t"] * 2' } }, 'vp:'
    );
    const enumData = vsplotter.processFileData(fileData, settings, false);
    assert.throws(
        () => vsplotter.evaluateAndMergePlotComputedColumns(enumData, fileData, settings),
        /untrusted .* restricted/,
        'untrusted workspace must refuse host-side plot computed-column expressions'
    );

    // 4) Declarative source/transform columns must still work untrusted.
    const safeSettings = new vsplotter.PlotSettings(
        't', ['vp:cp'], undefined, undefined, undefined, undefined,
        { 'vp:cp': { source: 't', transform: 'delta' } }, 'vp:'
    );
    const safeEnum = vsplotter.processFileData(fileData, safeSettings, false);
    assert.doesNotThrow(() =>
        vsplotter.evaluateAndMergePlotComputedColumns(safeEnum, fileData, safeSettings));

    // eslint-disable-next-line no-console
    console.log('UNTRUSTED CHECKS PASSED');
}
