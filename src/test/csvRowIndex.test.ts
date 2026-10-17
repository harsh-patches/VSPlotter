import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    buildCsvRowIndex,
    buildRowPermutation,
    isCsvLikePath,
    readCsvRowBlock,
    readCsvRowsByPermutation,
    splitRecord
} from '../csvRowIndex';
import { ROW_NUM_NAME } from '../vsplotter';

suite('csvRowIndex', () => {
    const tmp = path.join(os.tmpdir(), `vsp-rowindex-${process.pid}`);

    suiteSetup(() => {
        fs.mkdirSync(tmp, { recursive: true });
    });

    suiteTeardown(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('isCsvLikePath recognizes csv/tsv/txt and rejects json', () => {
        assert.ok(isCsvLikePath('/a/b.csv'));
        assert.ok(isCsvLikePath('/a/b.TSV'));
        assert.ok(!isCsvLikePath('/a/b.json'));
        assert.ok(!isCsvLikePath('/a/b.parquet'));
    });

    test('splitRecord handles quotes and escaped quotes', () => {
        assert.deepStrictEqual(splitRecord('a,"b,c","d""e"', ','), ['a', 'b,c', 'd"e']);
    });

    test('buildCsvRowIndex + readCsvRowBlock round-trip with quoted newlines', () => {
        const file = path.join(tmp, 'quoted.csv');
        fs.writeFileSync(
            file,
            'Name,Note,Value\n' +
            'alpha,"line1\nline2",10\n' +
            'beta,plain,20\n' +
            'gamma,"x""y",30'
        );
        const index = buildCsvRowIndex(file);
        try {
            assert.strictEqual(index.rowCount, 3);
            assert.deepStrictEqual(index.fileHeaders, ['Name', 'Note', 'Value']);
            assert.ok(index.headers[0] === ROW_NUM_NAME);

            const all = readCsvRowBlock(index, 0, 10, { convertNumericColumns: true });
            assert.strictEqual(all.length, 3);
            assert.strictEqual(all[0][ROW_NUM_NAME], 1);
            assert.strictEqual(all[0].Name, 'alpha');
            assert.strictEqual(all[0].Note, 'line1\nline2');
            assert.strictEqual(all[0].Value, 10);
            assert.strictEqual(all[2].Name, 'gamma');
            assert.strictEqual(all[2].Note, 'x"y');

            const mid = readCsvRowBlock(index, 1, 1);
            assert.strictEqual(mid.length, 1);
            assert.strictEqual(mid[0][ROW_NUM_NAME], 2);
            assert.strictEqual(mid[0].Name, 'beta');
        } finally {
            index.close();
        }
    });

    // C1: the lazy byte-offset index must split CR-only (classic-Mac) files too.
    test('CR-only (\\r) line endings are indexed (lazy path)', () => {
        const file = path.join(tmp, 'cr-only.csv');
        fs.writeFileSync(file, 'A,B\r1,2\r3,4\r');
        const index = buildCsvRowIndex(file);
        try {
            assert.strictEqual(index.rowCount, 2);
            assert.deepStrictEqual(index.fileHeaders, ['A', 'B']);
            const all = readCsvRowBlock(index, 0, 10, { convertNumericColumns: true });
            assert.strictEqual(all.length, 2);
            assert.strictEqual(all[0].A, 1);
            assert.strictEqual(all[0].B, 2);
            assert.strictEqual(all[1].A, 3);
            assert.strictEqual(all[1].B, 4);
        } finally {
            index.close();
        }
    });

    test('CRLF (\\r\\n) line endings stay correct (lazy path)', () => {
        const file = path.join(tmp, 'crlf-lazy.csv');
        fs.writeFileSync(file, 'A,B\r\n1,2\r\n3,4\r\n');
        const index = buildCsvRowIndex(file);
        try {
            assert.strictEqual(index.rowCount, 2);
            assert.deepStrictEqual(index.fileHeaders, ['A', 'B']);
            const all = readCsvRowBlock(index, 0, 10, { convertNumericColumns: true });
            assert.strictEqual(all.length, 2);
            assert.strictEqual(all[1].B, 4);
        } finally {
            index.close();
        }
    });

    test('trailing record without final newline is indexed', () => {
        const file = path.join(tmp, 'no-nl.csv');
        fs.writeFileSync(file, 'A,B\n1,2\n3,4');
        const index = buildCsvRowIndex(file);
        try {
            assert.strictEqual(index.rowCount, 2);
            const last = readCsvRowBlock(index, 1, 1, { convertNumericColumns: true })[0];
            assert.strictEqual(last.A, 3);
            assert.strictEqual(last.B, 4);
        } finally {
            index.close();
        }
    });

    test('CRLF line endings', () => {
        const file = path.join(tmp, 'crlf.csv');
        fs.writeFileSync(file, 'X,Y\r\n10,a\r\n20,b\r\n');
        const index = buildCsvRowIndex(file);
        try {
            assert.strictEqual(index.rowCount, 2);
            const rows = readCsvRowBlock(index, 0, 2, { convertNumericColumns: true });
            assert.strictEqual(rows[0].X, 10);
            assert.strictEqual(rows[1].Y, 'b');
        } finally {
            index.close();
        }
    });

    test('column projection keeps ROW_NUM and requested columns only', () => {
        const file = path.join(tmp, 'wide.csv');
        fs.writeFileSync(file, 'A,B,C\n1,2,3\n4,5,6\n');
        const index = buildCsvRowIndex(file);
        try {
            const rows = readCsvRowBlock(index, 0, 2, {
                convertNumericColumns: true,
                columnsToInclude: ['C']
            });
            assert.deepStrictEqual(Object.keys(rows[0]).sort(), [ROW_NUM_NAME, 'C'].sort());
            assert.strictEqual(rows[1].C, 6);
        } finally {
            index.close();
        }
    });

    test('buildRowPermutation filters and sorts', () => {
        const file = path.join(tmp, 'perm.csv');
        fs.writeFileSync(file, 'Name,Value\ncarol,30\nalice,10\nbob,20\n');
        const index = buildCsvRowIndex(file);
        try {
            const filtered = buildRowPermutation(index, { quickFilter: 'o' });
            // carol, bob
            assert.deepStrictEqual([...filtered], [0, 2]);

            const sorted = buildRowPermutation(index, {
                sortCol: 'Value',
                sortDir: 'asc'
            });
            assert.deepStrictEqual([...sorted], [1, 2, 0]); // alice, bob, carol

            const rows = readCsvRowsByPermutation(index, sorted, 0, 3, {
                convertNumericColumns: true
            });
            assert.strictEqual(rows[0].Name, 'alice');
            assert.strictEqual(rows[2].Name, 'carol');
        } finally {
            index.close();
        }
    });

    test('custom delimiter via option', () => {
        const file = path.join(tmp, 'semi.csv');
        fs.writeFileSync(file, 'A;B\n1;2\n3;4\n');
        const index = buildCsvRowIndex(file, { delimiter: ';' });
        try {
            assert.strictEqual(index.delimiter, ';');
            assert.deepStrictEqual(index.fileHeaders, ['A', 'B']);
            const rows = readCsvRowBlock(index, 0, 2, { convertNumericColumns: true });
            assert.strictEqual(rows[1].B, 4);
        } finally {
            index.close();
        }
    });
});
