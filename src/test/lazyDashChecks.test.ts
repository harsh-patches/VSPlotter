import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    crossings,
    matchesSequence,
    monotonicViolations,
    stepViolations
} from '../analysis';
import { evalLimitGate, evalTimingGate } from '../dashboard';
import {
    checkTargetFiles,
    lazyCheckKey,
    parseCompareCheck,
    precomputeLazyCheckResults,
    tryStreamDashboardCheck
} from '../lazyDashChecks';
import { buildDashExprCtx, evalDashExpr, exprResultToStatus, plotFileDataToExprTable } from '../cli/evalDashExpr';
import { openCsvIndex } from '../lazyPlotHost';
import { plotFileColumn, parseFile } from '../vsplotter';

function tempCsv(body: string): { dir: string; file: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-lazy-check-'));
    const file = path.join(dir, 'series.csv');
    fs.writeFileSync(file, body, 'utf8');
    return { dir, file };
}

suite('lazyDashChecks', () => {
    test('limits match evalLimitGate, including warn and an empty column', () => {
        const { dir, file } = tempCsv('x,temp\n0,1\n1,2\n2,9\n3,\n');
        const index = openCsvIndex(file);
        try {
            const streamed = tryStreamDashboardCheck(index, {
                limits: { column: 'temp', max: 10, warnMax: 5 }
            }, 'x');
            const gate = evalLimitGate({ column: 'temp', max: 10, warnMax: 5 }, [1, 2, 9]);
            assert.ok(streamed);
            assert.strictEqual(streamed.state, gate.status);
            assert.strictEqual(streamed.state, 'warn');
            assert.strictEqual(streamed.detail, gate.detail);

            const empty = tryStreamDashboardCheck(index, {
                limits: { column: 'missing', min: 0 }
            }, 'x');
            const emptyGate = evalLimitGate({ column: 'missing', min: 0 }, []);
            assert.ok(empty);
            assert.strictEqual(empty.state, emptyGate.status);
            assert.strictEqual(empty.state, 'fail');
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('equals and latest-equals use every row, including an empty file', () => {
        const { dir, file } = tempCsv('state\nRUN\nRUN\nIDLE\n');
        const index = openCsvIndex(file);
        try {
            const all = tryStreamDashboardCheck(index, {
                value: "data.rowCount > 0 && countWhere(col('state'), v => v === 'RUN') === data.rowCount"
            }, undefined);
            assert.ok(all);
            assert.strictEqual(all.state, 'fail');
            assert.strictEqual(all.detail, '2/3');

            const latest = tryStreamDashboardCheck(index, {
                value: "col('state')[data.rowCount - 1] === 'IDLE'"
            }, undefined);
            assert.ok(latest);
            assert.strictEqual(latest.state, 'pass');
            assert.strictEqual(latest.detail, 'IDLE');
            assert.deepStrictEqual(parseCompareCheck("col('state')[data.rowCount - 1] !== 'RUN'"), {
                column: 'state',
                op: '!==',
                literal: 'RUN',
                latest: true
            });
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }

        const emptyPath = tempCsv('state\n');
        const empty = openCsvIndex(emptyPath.file);
        try {
            const latest = tryStreamDashboardCheck(empty, {
                value: "col('state')[data.rowCount - 1] === 'RUN'"
            }, undefined);
            assert.ok(latest);
            assert.strictEqual(latest.state, 'fail');
            const all = tryStreamDashboardCheck(empty, {
                value: "data.rowCount > 0 && countWhere(col('state'), v => v === 'RUN') === data.rowCount"
            }, undefined);
            assert.ok(all);
            assert.strictEqual(all.state, 'fail');
        } finally {
            empty.close();
            fs.rmSync(emptyPath.dir, { recursive: true, force: true });
        }
    });

    test('monotonic, uniform step, and crossings match the series helpers', () => {
        const { dir, file } = tempCsv('x,y\n0,1\n1,2\n2,2\n3,0\n4,5\n');
        const index = openCsvIndex(file);
        try {
            const mono = tryStreamDashboardCheck(index, {
                value: "isMonotonic(col('y'), { direction: 'increasing' })"
            }, 'x');
            const y = [1, 2, 2, 0, 5];
            assert.ok(mono);
            assert.strictEqual(mono.state, 'fail');
            assert.strictEqual(mono.detail, `${monotonicViolations(undefined, y, { direction: 'increasing' }).length} breaks`);

            const step = tryStreamDashboardCheck(index, {
                value: "uniformStep(col('x'), 1)"
            }, 'x');
            assert.ok(step);
            assert.strictEqual(step.state, 'pass');
            assert.strictEqual(step.detail, `${stepViolations(undefined, [0, 1, 2, 3, 4], 1).length} bad steps`);

            const cross = tryStreamDashboardCheck(index, {
                value: "crossings(col('y'), 2, 'rising').length <= 0"
            }, 'x');
            assert.ok(cross);
            assert.strictEqual(cross.detail, `${crossings(undefined, y, 2, 'rising').length} crossings`);
            assert.strictEqual(cross.state, 'fail');
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('timing enter, hold, sequence, and gap match evalTimingGate', async () => {
        const body = [
            't,state',
            ',IDLE',
            '1,IDLE',
            '5,RUN',
            '8,RUN',
            '12,COOL',
            '20,DONE'
        ].join('\n') + '\n';
        const { dir, file } = tempCsv(body);
        const index = openCsvIndex(file);
        try {
            const spec = {
                column: 'state',
                enter: 'RUN',
                within: 10,
                holdMin: 3,
                sequence: ['IDLE', 'RUN', 'COOL'],
                from: 'RUN',
                to: 'DONE',
                gapMax: 20
            };
            const streamed = tryStreamDashboardCheck(index, { timing: spec }, 't');
            const parsed = await parseFile(file, { convertNumericColumns: true, allowPrompt: false });
            const y = plotFileColumn(parsed, 'state') as Array<string | number | null>;
            const x = plotFileColumn(parsed, 't') as Array<number | null>;
            const gate = evalTimingGate(spec, x, y);
            assert.ok(streamed);
            assert.strictEqual(streamed.state, gate.status);
            assert.strictEqual(streamed.detail, gate.detail);
            assert.strictEqual(matchesSequence(y, spec.sequence), streamed.state !== 'fail' || gate.status !== 'fail' || streamed.detail.includes('sequence'));
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('percentile and when stay on the preview', () => {
        const { dir, file } = tempCsv('x,y\n0,1\n1,2\n');
        const index = openCsvIndex(file);
        try {
            assert.strictEqual(tryStreamDashboardCheck(index, {
                value: "percentile(col('y'), 50) <= 2"
            }, 'x'), undefined);
            assert.strictEqual(tryStreamDashboardCheck(index, {
                when: { window: { column: 'y', equals: 1 }, measure: { column: 'y', agg: 'max', max: 2 } }
            }, 'x'), undefined);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('precompute skips param-bound limits and keys each file', () => {
        const { dir, file } = tempCsv('x,y\n0,1\n1,4\n');
        const index = openCsvIndex(file);
        try {
            const widget = {
                type: 'check' as const,
                label: 'peak',
                limits: { column: 'y', max: 5 }
            };
            const results = precomputeLazyCheckResults([widget], new Map([[file, index]]), [file], 'x', {});
            const key = file + '\0' + lazyCheckKey(widget);
            assert.strictEqual(results[key].state, 'pass');
            assert.strictEqual(lazyCheckKey(widget), lazyCheckKey({
                label: 'peak',
                value: '',
                limits: { column: 'y', max: 5 },
                timing: undefined,
                when: undefined,
                severity: undefined,
                format: undefined
            }));
            const skipped = precomputeLazyCheckResults([{
                type: 'check',
                label: 'peak',
                limits: { column: 'y', max: '{{params.limit}}' }
            }], new Map([[file, index]]), [file], 'x', { limit: 1 });
            assert.deepStrictEqual(skipped, {});
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
    test('crossings on a column typed text from a blank first row match the full parse', async () => {
        const { dir, file } = tempCsv('t,v\n0,\n1,0\n2,9\n3,0\n4,9\n');
        const index = openCsvIndex(file);
        try {
            const value = "crossings(col('v'), 5).length <= 1";
            const parsed = await parseFile(file, { convertNumericColumns: true, allowPrompt: false, storeColumnar: true });
            const primary = plotFileDataToExprTable(file, parsed);
            const ctx = buildDashExprCtx({ primary, tablesByAbs: new Map([[primary.file, primary]]) });
            const eager = exprResultToStatus(evalDashExpr(value, ctx), undefined);
            const streamed = tryStreamDashboardCheck(index, { value }, 't');
            assert.ok(streamed);
            assert.strictEqual(streamed.state, eager);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('precompute reads each file once and resolves source like the page', () => {
        const a = tempCsv('x,y\n0,1\n1,4\n');
        const bDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-lazy-check-'));
        const bFile = path.join(bDir, 'data.csv');
        fs.writeFileSync(bFile, 'x,y\n0,100\n1,200\n');
        const ia = openCsvIndex(a.file);
        const ib = openCsvIndex(bFile);
        try {
            const files = [a.file, bFile];
            assert.deepStrictEqual(checkTargetFiles({ source: 'data.csv' }, files), [bFile]);
            // One best-tier match, like the page: run_001.csv is not also not_run_001.csv.
            assert.deepStrictEqual(
                checkTargetFiles({ source: 'run_001.csv' }, ['/r/not_run_001.csv', '/r/run_001.csv']),
                ['/r/run_001.csv']
            );
            const widgets = [
                { type: 'check' as const, label: 'peak', limits: { column: 'y', max: 5 } },
                { type: 'check' as const, label: 'count', value: "count(col('y')) == 2" },
                { type: 'check' as const, label: 'b only', source: 'data.csv', limits: { column: 'y', min: 50 } }
            ];
            const results = precomputeLazyCheckResults(widgets, new Map([[a.file, ia], [bFile, ib]]), files, 'x', {});
            assert.strictEqual(results[a.file + '\0' + lazyCheckKey(widgets[0])].state, 'pass');
            assert.strictEqual(results[bFile + '\0' + lazyCheckKey(widgets[0])].state, 'fail');
            assert.strictEqual(results[a.file + '\0' + lazyCheckKey(widgets[1])].state, 'pass');
            assert.strictEqual(results[bFile + '\0' + lazyCheckKey(widgets[2])].state, 'pass');
            assert.strictEqual(results[a.file + '\0' + lazyCheckKey(widgets[2])], undefined);
        } finally {
            ia.close();
            ib.close();
            fs.rmSync(a.dir, { recursive: true, force: true });
            fs.rmSync(bDir, { recursive: true, force: true });
        }
    });
});
