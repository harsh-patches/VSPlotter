import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    parseFile,
    plotFileColumn,
    plotFileRowCount,
    ensurePlotFileCols,
    materializePlotFileRows,
    materializePlotFileRowRange
} from '../vsplotter';

suite('csv columnar parse', () => {
    const tmp = path.join(os.tmpdir(), `vsp-col-${process.pid}`);

    suiteSetup(() => {
        fs.mkdirSync(tmp, { recursive: true });
    });

    suiteTeardown(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('storeColumnar leaves rowData empty and fills cols', async () => {
        const file = path.join(tmp, 'c.csv');
        fs.writeFileSync(file, 'X,Y\n1,2\n3,4\n5,6\n');
        const data = await parseFile(file, {
            convertNumericColumns: true,
            allowPrompt: false,
            storeColumnar: true
        });
        assert.strictEqual(data.rowData.length, 0);
        assert.ok(data.cols);
        assert.strictEqual(plotFileRowCount(data), 3);
        assert.deepStrictEqual(plotFileColumn(data, 'Y'), [2, 4, 6]);
        const rows = materializePlotFileRows(data, 2);
        assert.strictEqual(rows.rowData.length, 2);
        assert.strictEqual(rows.rowData[1].Y, 4);
    });

    test('ensurePlotFileCols can release row objects', async () => {
        const file = path.join(tmp, 'r.csv');
        fs.writeFileSync(file, 'A\n10\n20\n');
        const data = await parseFile(file, { convertNumericColumns: true, allowPrompt: false });
        assert.ok(data.rowData.length > 0);
        ensurePlotFileCols(data, true);
        assert.strictEqual(data.rowData.length, 0);
        assert.deepStrictEqual(data.cols!.A, [10, 20]);
    });

    test('materializePlotFileRowRange slices columnar and rowData', async () => {
        const file = path.join(tmp, 'range.csv');
        fs.writeFileSync(file, 'X,Y,Z\n1,2,3\n4,5,6\n7,8,9\n10,11,12\n');
        const columnar = await parseFile(file, {
            convertNumericColumns: true,
            allowPrompt: false,
            storeColumnar: true
        });
        const mid = materializePlotFileRowRange(columnar, 1, 2);
        assert.strictEqual(mid.length, 2);
        assert.strictEqual(mid[0].X, 4);
        assert.strictEqual(mid[1].Y, 8);
        const subset = materializePlotFileRowRange(columnar, 0, 1, ['Y']);
        assert.deepStrictEqual(Object.keys(subset[0]).sort(), ['Y']);
        assert.strictEqual(subset[0].Y, 2);
        assert.deepStrictEqual(materializePlotFileRowRange(columnar, 10, 5), []);

        const rows = await parseFile(file, { convertNumericColumns: true, allowPrompt: false });
        const fromRows = materializePlotFileRowRange(rows, 2, 2);
        assert.strictEqual(fromRows.length, 2);
        assert.strictEqual(fromRows[0].X, 7);
        assert.strictEqual(fromRows[1].Z, 12);
    });
});
