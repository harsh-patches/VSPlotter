import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { parseCSVContent, ROW_NUM_NAME } from '../vsplotter';

function loadCsvExport(): Record<string, any> {
    const exportPath = path.join(__dirname, '..', '..', 'media', 'csv-export.js');
    const src = fs.readFileSync(exportPath, 'utf8');
    const sandbox: { window: Record<string, unknown> } = { window: {} };
    vm.runInNewContext(src, sandbox, { filename: exportPath });
    return sandbox.window.VSPlotterCsvExport as Record<string, any>;
}

function concatChunks(
    Csv: Record<string, any>,
    headers: unknown[],
    rows: unknown[][],
    options?: Record<string, unknown>
): string {
    return Array.from(Csv.csvChunks(headers, rows, options)).join('');
}

function parsedCells(csv: string, delimiter: string = ','): { headers: string[]; values: string[][] } {
    const stripped = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
    const parsed = parseCSVContent(stripped, false, delimiter);
    const dataHeaders = parsed.headers.filter(h => h !== ROW_NUM_NAME);
    const values = parsed.rowData.map(row => dataHeaders.map(h => String(row[h] ?? '')));
    return { headers: dataHeaders, values };
}

suite('csv-export.js serializer', () => {
    const Csv = loadCsvExport();

    test('exposes the public surface', () => {
        assert.strictEqual(typeof Csv.escapeCsvValue, 'function');
        assert.strictEqual(typeof Csv.serializeCsvRows, 'function');
        assert.strictEqual(typeof Csv.csvChunks, 'function');
        assert.strictEqual(Csv.CHUNK_ROWS, 5000);
        assert.strictEqual(Csv.COPY_CONFIRM_ROWS, 50000);
        assert.strictEqual(Csv.COPY_MAX_ROWS, 200000);
    });

    test('null / undefined / NaN become empty fields', () => {
        assert.strictEqual(Csv.escapeCsvValue(null, ','), '');
        assert.strictEqual(Csv.escapeCsvValue(undefined, ','), '');
        assert.strictEqual(Csv.escapeCsvValue(NaN, ','), '');
        const s = Csv.serializeCsvRows([[null, undefined, NaN, 'x']], { bom: false });
        assert.strictEqual(s, ',,,x\r\n');
    });

    test('doubles embedded quotes and quotes delimiter / newline / CR', () => {
        assert.strictEqual(Csv.escapeCsvValue('say "hi"', ','), '"say ""hi"""');
        assert.strictEqual(Csv.escapeCsvValue('a,b', ','), '"a,b"');
        assert.strictEqual(Csv.escapeCsvValue('a;b', ';'), '"a;b"');
        assert.strictEqual(Csv.escapeCsvValue('line\nbreak', ','), '"line\nbreak"');
        assert.strictEqual(Csv.escapeCsvValue('line\rbreak', ','), '"line\rbreak"');
        const s = Csv.serializeCsvRows([['say "hi"', 'a,b']], { bom: false });
        assert.strictEqual(s, '"say ""hi""","a,b"\r\n');
    });

    test('quotes leading and trailing whitespace so round-trip is lossless', () => {
        assert.strictEqual(Csv.escapeCsvValue('  foo  ', ','), '"  foo  "');
        assert.strictEqual(Csv.escapeCsvValue('foo', ','), 'foo');
        assert.strictEqual(Csv.escapeCsvValue('  ', ','), '"  "');
    });

    test('numbers use String(value) with no locale grouping', () => {
        assert.strictEqual(Csv.escapeCsvValue(1234.5, ','), '1234.5');
        assert.strictEqual(Csv.escapeCsvValue(0, ','), '0');
        assert.strictEqual(Csv.escapeCsvValue(-2, ','), '-2');
    });

    test('uses CRLF terminators and a trailing newline', () => {
        const s = Csv.serializeCsvRows([['a', 'b'], ['1', '2']], { bom: false });
        assert.strictEqual(s, 'a,b\r\n1,2\r\n');
        assert.ok(s.endsWith('\r\n'));
        assert.ok(!s.includes('\n') || s.includes('\r\n'));
    });

    test('BOM is optional and defaults off in serializeCsvRows', () => {
        const off = Csv.serializeCsvRows([['a']], { bom: false });
        const on = Csv.serializeCsvRows([['a']], { bom: true });
        const implicit = Csv.serializeCsvRows([['a']]);
        assert.strictEqual(off.charCodeAt(0) !== 0xfeff, true);
        assert.strictEqual(on.charCodeAt(0), 0xfeff);
        assert.strictEqual(on.slice(1), off);
        assert.strictEqual(implicit, off);
    });

    test('custom delimiter is honored', () => {
        const s = Csv.serializeCsvRows([['a', 'b,c'], ['1', '2']], { delimiter: ';', bom: false });
        assert.strictEqual(s, 'a;b,c\r\n1;2\r\n');
        const t = Csv.serializeCsvRows([['a', 'b']], { delimiter: '\t', bom: false });
        assert.strictEqual(t, 'a\tb\r\n');
    });

    test('csvChunks concatenated equals single-shot serializeCsvRows', () => {
        const headers = ['h1', 'h2'];
        const rows = [
            ['a', 'b'],
            ['c', 'd'],
            ['e', 'f'],
            ['g', 'h'],
            ['i', 'j']
        ];
        const opts = { delimiter: ',', bom: true, chunkRows: 2 };
        const single = Csv.serializeCsvRows([headers, ...rows], { delimiter: ',', bom: true });
        const chunked = concatChunks(Csv, headers, rows, opts);
        assert.strictEqual(chunked, single);
        const pieces = Array.from(Csv.csvChunks(headers, rows, opts)) as string[];
        assert.ok(pieces.length >= 2, 'should split into multiple chunks');
        assert.strictEqual(pieces[0].charCodeAt(0), 0xfeff, 'BOM only on first chunk');
        for (let i = 1; i < pieces.length; i++) {
            assert.notStrictEqual(pieces[i].charCodeAt(0), 0xfeff);
        }
        const headerHits = pieces.filter(p => p.includes('h1')).length;
        assert.strictEqual(headerHits, 1, 'headers appear exactly once');
    });

    test('zero-row table still yields a header line', () => {
        const chunks = Array.from(Csv.csvChunks(['A', 'B'], [], { bom: false })) as string[];
        assert.strictEqual(chunks.length, 1);
        assert.strictEqual(chunks[0], 'A,B\r\n');
        const withBom = Array.from(Csv.csvChunks(['A'], [], { bom: true })) as string[];
        assert.strictEqual(withBom[0].charCodeAt(0), 0xfeff);
        assert.strictEqual(withBom[0].slice(1), 'A\r\n');
    });

    test('round-trip through parseCSVContent preserves quoting cases', () => {
        const headers = ['name', 'note', 'n'];
        const rows = [
            ['plain', 'say "hi"', '1'],
            ['  padded  ', 'a,b', '2'],
            ['line\nbreak', 'semi;colon', '3'],
            ['empty-next', '', '4']
        ];
        const csv = Csv.serializeCsvRows([headers, ...rows], { bom: false });
        const { headers: parsedHeaders, values } = parsedCells(csv);
        assert.deepStrictEqual(parsedHeaders, headers);
        assert.deepStrictEqual(values, rows);
    });

    test('round-trip with BOM, custom delimiter, and empty / NaN cells', () => {
        const headers = ['x', 'y'];
        const rows = [
            ['a', 'b'],
            [null, '  z  '],
            [NaN, 'keep']
        ];
        const csv = Csv.serializeCsvRows([headers, ...rows], { delimiter: ';', bom: true });
        assert.strictEqual(csv.charCodeAt(0), 0xfeff);
        const expected = [
            ['a', 'b'],
            ['', '  z  '],
            ['', 'keep']
        ];
        const { headers: parsedHeaders, values } = parsedCells(csv, ';');
        assert.deepStrictEqual(parsedHeaders, headers);
        assert.deepStrictEqual(values, expected);
    });

    test('formatDatetimeIso emits UTC ISO and local offset forms', () => {
        const sec = Date.UTC(2024, 0, 2, 3, 4, 5) / 1000;
        assert.strictEqual(Csv.formatDatetimeIso(sec, 'utc'), '2024-01-02T03:04:05.000Z');
        const local = Csv.formatDatetimeIso(sec, 'local') as string;
        assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/.test(local));
        assert.strictEqual(Csv.formatDatetimeIso(null, 'utc'), '');
        assert.strictEqual(Csv.formatDatetimeIso(NaN, 'utc'), '');
    });

    test('exportBasename strips directories and extensions', () => {
        assert.strictEqual(Csv.exportBasename('/tmp/foo/sampledata.csv'), 'sampledata');
        assert.strictEqual(Csv.exportBasename('C:\\data\\run_001.CSV'), 'run_001');
        assert.strictEqual(Csv.exportBasename(''), 'export');
        assert.strictEqual(Csv.resolveDelimiter('auto'), ',');
        assert.strictEqual(Csv.resolveDelimiter('\t'), '\t');
        assert.strictEqual(Csv.resolveDelimiter(undefined), ',');
    });
});
