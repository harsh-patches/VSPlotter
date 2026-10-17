import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    parseFile,
    plotFileColumn,
    plotFileRowCount,
    ensurePlotFileCols,
    materializePlotFileRows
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

    // C1: classic-Mac CR-only line endings must split into rows (was silent 0 rows).
    test('parses CR-only (\\r) line endings without data loss', async () => {
        const file = path.join(tmp, 'cr-only.csv');
        fs.writeFileSync(file, 'a,b\r1,2\r3,4\r');
        const data = await parseFile(file, { convertNumericColumns: true, allowPrompt: false });
        assert.ok(data.headers.includes('a') && data.headers.includes('b'));
        assert.strictEqual(plotFileRowCount(data), 2);
        assert.deepStrictEqual(plotFileColumn(data, 'a'), [1, 3]);
        assert.deepStrictEqual(plotFileColumn(data, 'b'), [2, 4]);
    });

    // Regression guard: CRLF and LF must stay correct alongside the CR-only fix.
    test('parses CRLF and LF line endings the same way', async () => {
        const crlf = path.join(tmp, 'crlf.csv');
        fs.writeFileSync(crlf, 'a,b\r\n1,2\r\n3,4\r\n');
        const d1 = await parseFile(crlf, { convertNumericColumns: true, allowPrompt: false });
        assert.strictEqual(plotFileRowCount(d1), 2);
        assert.deepStrictEqual(plotFileColumn(d1, 'b'), [2, 4]);

        const lf = path.join(tmp, 'lf.csv');
        fs.writeFileSync(lf, 'a,b\n1,2\n3,4\n');
        const d2 = await parseFile(lf, { convertNumericColumns: true, allowPrompt: false });
        assert.strictEqual(plotFileRowCount(d2), 2);
        assert.deepStrictEqual(plotFileColumn(d2, 'b'), [2, 4]);
    });
});
