import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    DASHBOARD_OVERSIZE_ALWAYS_FULL,
    DASHBOARD_OVERSIZE_ALWAYS_PREVIEW,
    DASHBOARD_OVERSIZE_LOAD_FULL,
    decideDashboardOversizeGate,
    decideGridLoadMode,
    extractLazyPlotFileData,
    gridPlotNeedsHostExtract,
    fileSizeMb,
    interpretDashboardOversizePick,
    lazyGridShellData,
    openLazyIndex,
    parseDashboardOversizeChoice,
    prepareDashboardGridWireData,
    previewFirstRowsLabel,
    promptDashboardFullEvalGate,
    serveLazyGridRows,
    truncateToPreview
} from '../lazyGridHost';
import {
    materializePlotFileRows,
    plotFileColumn,
    plotFileRowCount,
    parseCSV,
    ROW_NUM_NAME,
    UserSettings,
    type DashboardOversizeOpen
} from '../vsplotter';

/** Minimal UserSettings stand-in — only the large-file knobs matter here. */
function settings(partial: {
    lazyGridThresholdMb?: number;
    lazyGridBlockSize?: number;
    maxClientSideRows?: number;
    clientSidePreviewRows?: number;
    csvDelimiter?: string;
    dashboardOversizeOpen?: DashboardOversizeOpen;
}): UserSettings {
    return {
        lazyGridThresholdMb: partial.lazyGridThresholdMb ?? 25,
        lazyGridBlockSize: partial.lazyGridBlockSize ?? 100,
        maxClientSideRows: partial.maxClientSideRows ?? 2_000_000,
        clientSidePreviewRows: partial.clientSidePreviewRows ?? 100_000,
        csvDelimiter: partial.csvDelimiter ?? 'auto',
        dashboardOversizeOpen: partial.dashboardOversizeOpen ?? 'prompt'
    } as UserSettings;
}

suite('lazyGridHost', () => {
    const tmp = path.join(os.tmpdir(), `vsp-lazyhost-${process.pid}`);

    suiteSetup(() => {
        fs.mkdirSync(tmp, { recursive: true });
    });

    suiteTeardown(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('decideGridLoadMode prefers lazy for CSV at/above threshold', () => {
        const file = path.join(tmp, 'big-enough.csv');
        // ~30 KB is enough when threshold is 0 (always-lazy)
        fs.writeFileSync(file, 'A,B\n' + '1,2\n'.repeat(100));
        const decision = decideGridLoadMode(settings({ lazyGridThresholdMb: 0 }), {
            sourcePath: file,
            indexedPath: file,
            format: 'csv'
        });
        assert.strictEqual(decision.mode, 'lazy');
        if (decision.mode === 'lazy') {
            assert.strictEqual(decision.indexedPath, file);
        }
    });

    test('decideGridLoadMode stays client-side for small CSV under threshold', () => {
        const file = path.join(tmp, 'tiny.csv');
        fs.writeFileSync(file, 'A,B\n1,2\n3,4\n');
        const decision = decideGridLoadMode(settings({ lazyGridThresholdMb: 25 }), {
            sourcePath: file,
            indexedPath: file,
            format: 'csv',
            rowCount: 2
        });
        assert.strictEqual(decision.mode, 'client');
    });

    test('decideGridLoadMode refuses oversized client-side opens', () => {
        const file = path.join(tmp, 'json-like.csv');
        fs.writeFileSync(file, 'A\n1\n');
        const decision = decideGridLoadMode(settings({
            lazyGridThresholdMb: 25,
            maxClientSideRows: 1000
        }), {
            sourcePath: file,
            indexedPath: file,
            format: 'json',
            rowCount: 5000
        });
        assert.strictEqual(decision.mode, 'refuse');
        if (decision.mode === 'refuse') {
            // toLocaleString() may insert separators (5,000); match digits loosely.
            assert.ok(/5[,.]?000/.test(decision.reason), decision.reason);
            assert.ok(/maxClientSideRows/.test(decision.reason));
        }
    });

    test('openLazyIndex + serveLazyGridRows returns blocks and lastRow', () => {
        const file = path.join(tmp, 'serve.csv');
        const lines = ['Name,Value'];
        for (let i = 0; i < 50; i++) {
            lines.push(`r${i},${i * 10}`);
        }
        fs.writeFileSync(file, lines.join('\n'));
        const lazy = openLazyIndex(file, settings({ lazyGridBlockSize: 10 }));
        try {
            assert.strictEqual(lazy.index.rowCount, 50);
            assert.strictEqual(lazy.blockSize, 10);
            const shell = lazyGridShellData(lazy.index);
            assert.strictEqual(shell.rowData.length, 0);
            assert.ok(shell.headers.includes(ROW_NUM_NAME));
            assert.ok(shell.headers.includes('Name'));

            const page = serveLazyGridRows(lazy, { startRow: 10, endRow: 20 });
            assert.strictEqual(page.rows.length, 10);
            assert.strictEqual(page.lastRow, 50);
            assert.strictEqual(page.totalRows, 50);
            assert.strictEqual(page.rows[0][ROW_NUM_NAME], 11);
            assert.strictEqual(page.rows[0].Name, 'r10');
            assert.strictEqual(page.rows[0].Value, 100);
        } finally {
            lazy.index.close();
        }
    });

    test('serveLazyGridRows applies quick filter via permutation', () => {
        const file = path.join(tmp, 'filter.csv');
        fs.writeFileSync(file, 'Name,Value\nalpha,1\nbeta,2\nalphabet,3\ngamma,4\n');
        const lazy = openLazyIndex(file, settings({}));
        try {
            const page = serveLazyGridRows(lazy, {
                startRow: 0,
                endRow: 10,
                quickFilterText: 'alpha'
            });
            assert.strictEqual(page.totalRows, 2);
            assert.strictEqual(page.rows.length, 2);
            assert.ok(page.rows.every(r => String(r.Name).includes('alpha')));
        } finally {
            lazy.index.close();
        }
    });

    test('extractLazyPlotFileData projects x+y and honors sort/filter', async () => {
        const file = path.join(tmp, 'plot-extract.csv');
        fs.writeFileSync(file, 'Name,Value,Skip\nalpha,30,x\nbeta,10,y\nalphabet,20,z\n');
        const lazy = openLazyIndex(file, settings({}));
        try {
            const all = await extractLazyPlotFileData(lazy, { x: 'Name', y: ['Value'] });
            assert.deepStrictEqual(all.data.headers, ['Name', 'Value']);
            assert.strictEqual(plotFileRowCount(all.data), 3);
            assert.strictEqual(all.omitted.length, 0);
            assert.ok(!all.data.cols || !('Skip' in all.data.cols));
            assert.strictEqual(plotFileColumn(all.data, 'Name')[0], 'alpha');
            assert.strictEqual(plotFileColumn(all.data, 'Value')[0], 30);

            const filtered = await extractLazyPlotFileData(lazy, {
                x: 'Name',
                y: ['Value'],
                quickFilterText: 'alpha'
            });
            assert.strictEqual(plotFileRowCount(filtered.data), 2);
            assert.ok(plotFileColumn(filtered.data, 'Name').every(v => String(v).includes('alpha')));

            const sorted = await extractLazyPlotFileData(lazy, {
                x: 'Name',
                y: ['Value'],
                sortModel: [{ colId: 'Value', sort: 'asc' }]
            });
            assert.deepStrictEqual(
                plotFileColumn(sorted.data, 'Value'),
                [10, 20, 30]
            );
        } finally {
            lazy.index.close();
        }
    });

    test('extractLazyPlotFileData omits computed columns and rejects missing X', async () => {
        const file = path.join(tmp, 'plot-computed.csv');
        fs.writeFileSync(file, 'A,B\n1,2\n3,4\n');
        const lazy = openLazyIndex(file, settings({}));
        try {
            const partial = await extractLazyPlotFileData(lazy, { x: 'A', y: ['B', 'formulaY'] });
            assert.deepStrictEqual(partial.data.headers, ['A', 'B']);
            assert.deepStrictEqual(partial.omitted, ['formulaY']);
            assert.strictEqual(plotFileRowCount(partial.data), 2);

            await assert.rejects(
                () => extractLazyPlotFileData(lazy, { x: 'formulaX', y: ['B'] }),
                /formulaX/
            );
            await assert.rejects(
                () => extractLazyPlotFileData(lazy, { x: 'A', y: ['formulaY'] }),
                /none of the selected Y columns/
            );
        } finally {
            lazy.index.close();
        }
    });

    test('extractLazyPlotFileData reports progress including zero then total', async () => {
        const file = path.join(tmp, 'plot-progress.csv');
        const lines = ['X,Y'];
        for (let i = 0; i < 20; i++) {
            lines.push(`${i},${i * 2}`);
        }
        fs.writeFileSync(file, lines.join('\n'));
        const lazy = openLazyIndex(file, settings({ lazyGridBlockSize: 5 }));
        try {
            const ticks: Array<[number, number]> = [];
            const extracted = await extractLazyPlotFileData(lazy, {
                x: 'X',
                y: ['Y'],
                onProgress: (done, total) => ticks.push([done, total])
            });
            assert.strictEqual(plotFileRowCount(extracted.data), 20);
            assert.ok(ticks.length >= 2, `expected start+finish progress, got ${ticks.length}`);
            assert.deepStrictEqual(ticks[0], [0, 20]);
            assert.deepStrictEqual(ticks[ticks.length - 1], [20, 20]);
        } finally {
            lazy.index.close();
        }
    });

    test('gridPlotNeedsHostExtract ignores empty webview cache extracts', () => {
        assert.strictEqual(
            gridPlotNeedsHostExtract({ hasLazyIndex: true, hostRowCount: 0 }),
            true
        );
        assert.strictEqual(
            gridPlotNeedsHostExtract({ hasLazyIndex: false, messageSaysLazy: true, hostRowCount: 0 }),
            true
        );
        assert.strictEqual(
            gridPlotNeedsHostExtract({ hasLazyIndex: false, hostRowCount: 0 }),
            true
        );
        assert.strictEqual(
            gridPlotNeedsHostExtract({ hasLazyIndex: false, hostRowCount: 100 }),
            false
        );
        const shell = { headers: ['X', 'Y'], rowData: [] };
        assert.strictEqual(plotFileRowCount(shell), 0);
    });

    test('truncateToPreview keeps headers and caps rows', () => {
        const data = {
            headers: [ROW_NUM_NAME, 'A'],
            rowData: [
                { [ROW_NUM_NAME]: 1, A: 1 },
                { [ROW_NUM_NAME]: 2, A: 2 },
                { [ROW_NUM_NAME]: 3, A: 3 }
            ]
        };
        const out = truncateToPreview(data, 2);
        assert.strictEqual(out.rowData.length, 2);
        assert.deepStrictEqual(out.headers, data.headers);
        assert.strictEqual(truncateToPreview(data, 10).rowData.length, 3);
    });

    test('materializePlotFileRows slices leftover full-file cols', () => {
        const cols = {
            X: Array.from({ length: 500 }, (_, i) => i),
            Y: Array.from({ length: 500 }, (_, i) => i * 2)
        };
        const out = materializePlotFileRows(
            { headers: ['X', 'Y'], rowData: [], cols },
            20
        );
        assert.strictEqual(out.rowData.length, 20);
        assert.strictEqual(out.cols!.X.length, 20);
        assert.strictEqual(cols.X.length, 500);
        assert.deepStrictEqual(out.rowData[0], { X: 0, Y: 0 });
        assert.deepStrictEqual(out.rowData[19], { X: 19, Y: 38 });
    });

    test('prepareDashboardGridWireData omits cols and caps rows (Load full postMessage)', () => {
        const n = 4000;
        const cols = {
            X: Array.from({ length: n }, (_, i) => i),
            Y: Array.from({ length: n }, (_, i) => `ts-${i}-2026-01-01T00:00:00Z`)
        };
        const src = { headers: ['X', 'Y'], rowData: [] as Array<Record<string, string | number | null>>, cols };
        const fullJson = JSON.stringify({ data: { headers: src.headers, rowData: [], cols } });
        const wire = prepareDashboardGridWireData(src, 50);
        assert.strictEqual(wire.totalRows, n);
        assert.strictEqual(wire.truncated, true);
        assert.strictEqual(wire.rowCount, 50);
        assert.strictEqual(wire.data.rowData.length, 50);
        assert.strictEqual(wire.data.cols, undefined);
        const wireJson = JSON.stringify(wire);
        assert.ok(
            wireJson.length * 8 < fullJson.length,
            `expected capped row-only payload much smaller (got ${wireJson.length} vs ${fullJson.length})`
        );
        assert.ok(!wireJson.includes('"cols"'));
    });

    test('truncateToPreview caps columnar cols', () => {
        const data = {
            headers: ['X', 'Y'],
            rowData: [] as Array<Record<string, number>>,
            cols: {
                X: [0, 1, 2, 3, 4],
                Y: [10, 11, 12, 13, 14]
            }
        };
        const out = truncateToPreview(data, 2);
        assert.strictEqual(plotFileRowCount(out), 2);
        assert.deepStrictEqual(out.cols!.X, [0, 1]);
        assert.deepStrictEqual(out.cols!.Y, [10, 11]);
    });

    test('parseCSV maxRows stops early (dashboard preview)', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-maxrows-'));
        const file = path.join(dir, 'big.csv');
        const lines = ['X,Y'];
        for (let i = 0; i < 500; i++) {
            lines.push(`${i},${i * 2}`);
        }
        fs.writeFileSync(file, lines.join('\n'));
        try {
            const data = await parseCSV(file, { maxRows: 25, storeColumnar: true });
            assert.strictEqual(plotFileRowCount(data), 25);
            assert.ok(data.cols);
            assert.strictEqual(data.cols!.X.length, 25);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('fileSizeMb returns 0 for missing paths', () => {
        assert.strictEqual(fileSizeMb(path.join(tmp, 'does-not-exist.csv')), 0);
    });

    test('decideDashboardOversizeGate skips the dialog for settings and last choice', () => {
        assert.strictEqual(
            decideDashboardOversizeGate({
                thresholdMb: 0,
                oversizedCount: 2,
                oversizeOpen: 'prompt'
            }),
            'full'
        );
        assert.strictEqual(
            decideDashboardOversizeGate({
                thresholdMb: 25,
                oversizedCount: 0,
                oversizeOpen: 'prompt'
            }),
            'full'
        );
        assert.strictEqual(
            decideDashboardOversizeGate({
                thresholdMb: 25,
                oversizedCount: 1,
                oversizeOpen: 'preview'
            }),
            'preview'
        );
        assert.strictEqual(
            decideDashboardOversizeGate({
                thresholdMb: 25,
                oversizedCount: 1,
                oversizeOpen: 'full'
            }),
            'full'
        );
        assert.strictEqual(
            decideDashboardOversizeGate({
                thresholdMb: 25,
                oversizedCount: 1,
                oversizeOpen: 'last',
                lastChoice: 'preview'
            }),
            'preview'
        );
        assert.strictEqual(
            decideDashboardOversizeGate({
                thresholdMb: 25,
                oversizedCount: 1,
                oversizeOpen: 'last'
            }),
            'prompt'
        );
        assert.strictEqual(
            decideDashboardOversizeGate({
                thresholdMb: 25,
                oversizedCount: 1,
                oversizeOpen: 'prompt',
                lastChoice: 'full'
            }),
            'prompt'
        );
    });

    test('interpretDashboardOversizePick maps Always vs one-shot buttons', () => {
        assert.deepStrictEqual(
            interpretDashboardOversizePick(DASHBOARD_OVERSIZE_ALWAYS_PREVIEW),
            { action: 'preview', remember: 'always' }
        );
        assert.deepStrictEqual(
            interpretDashboardOversizePick(DASHBOARD_OVERSIZE_ALWAYS_FULL),
            { action: 'full', remember: 'always' }
        );
        assert.deepStrictEqual(
            interpretDashboardOversizePick(previewFirstRowsLabel(100000)),
            { action: 'preview', remember: 'choice' }
        );
        assert.deepStrictEqual(
            interpretDashboardOversizePick(DASHBOARD_OVERSIZE_LOAD_FULL),
            { action: 'full', remember: 'choice' }
        );
        assert.deepStrictEqual(interpretDashboardOversizePick('Cancel'), { action: 'cancel' });
        assert.deepStrictEqual(interpretDashboardOversizePick(undefined), { action: 'cancel' });
        assert.strictEqual(parseDashboardOversizeChoice('preview'), 'preview');
        assert.strictEqual(parseDashboardOversizeChoice('nope'), undefined);
    });

    test('promptDashboardFullEvalGate honors oversizeOpen and persists Always / last choice', async () => {
        const file = path.join(tmp, 'oversize-gate.csv');
        fs.writeFileSync(file, 'A,B\n1,2\n');
        const tinyThreshold = 1e-9;

        const skipped = await promptDashboardFullEvalGate(
            settings({ dashboardOversizeOpen: 'full', clientSidePreviewRows: 50 }),
            { files: [file], thresholdMb: tinyThreshold },
            {
                ask: async () => {
                    throw new Error('dialog should be skipped when oversizeOpen is full');
                }
            }
        );
        assert.strictEqual(skipped, 'full');

        const remembered = await promptDashboardFullEvalGate(
            settings({ dashboardOversizeOpen: 'last', clientSidePreviewRows: 50 }),
            { files: [file], thresholdMb: tinyThreshold },
            {
                lastChoice: 'preview',
                ask: async () => {
                    throw new Error('dialog should be skipped when last choice is stored');
                }
            }
        );
        assert.deepStrictEqual(remembered, { previewRows: 50 });

        let last: string | undefined;
        let mode: string | undefined;
        const always = await promptDashboardFullEvalGate(
            settings({ dashboardOversizeOpen: 'prompt', clientSidePreviewRows: 50 }),
            { files: [file], thresholdMb: tinyThreshold },
            {
                ask: async (_msg, buttons) => {
                    assert.ok(buttons.includes(DASHBOARD_OVERSIZE_ALWAYS_PREVIEW));
                    assert.ok(buttons.includes(DASHBOARD_OVERSIZE_ALWAYS_FULL));
                    return DASHBOARD_OVERSIZE_ALWAYS_PREVIEW;
                },
                persistLastChoice: choice => { last = choice; },
                persistOversizeOpen: next => { mode = next; }
            }
        );
        assert.deepStrictEqual(always, { previewRows: 50 });
        assert.strictEqual(last, 'preview');
        assert.strictEqual(mode, 'preview');

        last = undefined;
        mode = undefined;
        const oneShot = await promptDashboardFullEvalGate(
            settings({ dashboardOversizeOpen: 'prompt', clientSidePreviewRows: 50 }),
            { files: [file], thresholdMb: tinyThreshold },
            {
                ask: async () => DASHBOARD_OVERSIZE_LOAD_FULL,
                persistLastChoice: choice => { last = choice; },
                persistOversizeOpen: next => { mode = next; }
            }
        );
        assert.strictEqual(oneShot, 'full');
        assert.strictEqual(last, 'full');
        assert.strictEqual(mode, 'last');
    });
});
