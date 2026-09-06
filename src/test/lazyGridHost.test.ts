import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    decideDashboardGridMode,
    decideGridLoadMode,
    extractLazyPlotFileData,
    fileSizeMb,
    lazyGridShellData,
    openLazyIndex,
    serveLazyGridRows,
    truncateToPreview
} from '../lazyGridHost';
import { plotFileColumn, plotFileRowCount, ROW_NUM_NAME, UserSettings } from '../vsplotter';

/** Minimal UserSettings stand-in — only the large-file knobs matter here. */
function settings(partial: {
    lazyGridThresholdMb?: number;
    lazyGridBlockSize?: number;
    maxClientSideRows?: number;
    clientSidePreviewRows?: number;
    dashboardMaxTableRows?: number;
    csvDelimiter?: string;
}): UserSettings {
    return {
        lazyGridThresholdMb: partial.lazyGridThresholdMb ?? 25,
        lazyGridBlockSize: partial.lazyGridBlockSize ?? 100,
        maxClientSideRows: partial.maxClientSideRows ?? 2_000_000,
        clientSidePreviewRows: partial.clientSidePreviewRows ?? 100_000,
        dashboardMaxTableRows: partial.dashboardMaxTableRows ?? 100_000,
        csvDelimiter: partial.csvDelimiter ?? 'auto'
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

    test('extractLazyPlotFileData projects x+y and honors sort/filter', () => {
        const file = path.join(tmp, 'plot-extract.csv');
        fs.writeFileSync(file, 'Name,Value,Skip\nalpha,30,x\nbeta,10,y\nalphabet,20,z\n');
        const lazy = openLazyIndex(file, settings({}));
        try {
            const all = extractLazyPlotFileData(lazy, { x: 'Name', y: ['Value'] });
            assert.deepStrictEqual(all.data.headers, ['Name', 'Value']);
            assert.strictEqual(plotFileRowCount(all.data), 3);
            assert.strictEqual(all.omitted.length, 0);
            assert.ok(!all.data.cols || !('Skip' in all.data.cols));
            assert.strictEqual(plotFileColumn(all.data, 'Name')[0], 'alpha');
            assert.strictEqual(plotFileColumn(all.data, 'Value')[0], 30);

            const filtered = extractLazyPlotFileData(lazy, {
                x: 'Name',
                y: ['Value'],
                quickFilterText: 'alpha'
            });
            assert.strictEqual(plotFileRowCount(filtered.data), 2);
            assert.ok(plotFileColumn(filtered.data, 'Name').every(v => String(v).includes('alpha')));

            const sorted = extractLazyPlotFileData(lazy, {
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

    test('extractLazyPlotFileData omits computed columns and rejects missing X', () => {
        const file = path.join(tmp, 'plot-computed.csv');
        fs.writeFileSync(file, 'A,B\n1,2\n3,4\n');
        const lazy = openLazyIndex(file, settings({}));
        try {
            const partial = extractLazyPlotFileData(lazy, { x: 'A', y: ['B', 'formulaY'] });
            assert.deepStrictEqual(partial.data.headers, ['A', 'B']);
            assert.deepStrictEqual(partial.omitted, ['formulaY']);
            assert.strictEqual(plotFileRowCount(partial.data), 2);

            assert.throws(
                () => extractLazyPlotFileData(lazy, { x: 'formulaX', y: ['B'] }),
                /formulaX/
            );
            assert.throws(
                () => extractLazyPlotFileData(lazy, { x: 'A', y: ['formulaY'] }),
                /none of the selected Y columns/
            );
        } finally {
            lazy.index.close();
        }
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

    test('fileSizeMb returns 0 for missing paths', () => {
        assert.strictEqual(fileSizeMb(path.join(tmp, 'does-not-exist.csv')), 0);
    });

    test('decideDashboardGridMode prefers lazy for CSV at/above threshold', () => {
        const file = path.join(tmp, 'dash-big.csv');
        fs.writeFileSync(file, 'A,B\n' + '1,2\n'.repeat(20));
        assert.strictEqual(
            decideDashboardGridMode(settings({ lazyGridThresholdMb: 0 }), {
                filePath: file,
                totalRows: 20
            }),
            'lazy'
        );
        assert.strictEqual(
            decideDashboardGridMode(settings({ lazyGridThresholdMb: 25 }), {
                filePath: file,
                totalRows: 20
            }),
            'client'
        );
    });

    test('decideDashboardGridMode previews over maxTableRows and honors forceLazy', () => {
        const file = path.join(tmp, 'dash-preview.csv');
        fs.writeFileSync(file, 'A\n1\n2\n3\n');
        assert.strictEqual(
            decideDashboardGridMode(settings({
                lazyGridThresholdMb: 25,
                dashboardMaxTableRows: 20
            }), {
                filePath: file,
                totalRows: 111
            }),
            'preview'
        );
        assert.strictEqual(
            decideDashboardGridMode(settings({
                lazyGridThresholdMb: 25,
                dashboardMaxTableRows: 20
            }), {
                filePath: file,
                totalRows: 111,
                forceLazy: true
            }),
            'lazy'
        );
        assert.strictEqual(
            decideDashboardGridMode(settings({
                lazyGridThresholdMb: 25,
                dashboardMaxTableRows: 20
            }), {
                filePath: file,
                totalRows: 10
            }),
            'client'
        );
    });
});
