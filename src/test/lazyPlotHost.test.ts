import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildCsvRowIndex, readCsvRowBlock } from '../csvRowIndex';
import { tryEvalStreamableExpr, parseStreamableDashExpr } from '../lazyDashExpr';
import {
    decidePlotLoadMode,
    readPlotWindow,
    readPlotWindowFromChunks,
    rowRangeForXWindow,
    plotUsesSourceColumns,
    streamPlotEnvelope,
    writePlotSeriesDir,
    COARSE_X_STRIDE
} from '../lazyPlotHost';
import { decimatePlotData } from '../plotDecimate';
import { mean, min, max, std } from '../analysis';

function tempCsv(name: string, body: string): { dir: string; file: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-lazy-plot-'));
    const file = path.join(dir, name);
    fs.writeFileSync(file, body, 'utf8');
    return { dir, file };
}

suite('lazyPlotHost', () => {
    test('decidePlotLoadMode follows the grid threshold and refuses uncapped plots', () => {
        const { dir, file } = tempCsv('a.csv', 'x,y\n1,2\n');
        try {
            assert.strictEqual(decidePlotLoadMode(file, 25, 100), 'eager');
            assert.strictEqual(decidePlotLoadMode(file, 0, 100), 'lazy');
            assert.strictEqual(decidePlotLoadMode(file, 0, 0), 'eager');
            assert.strictEqual(decidePlotLoadMode(file.replace(/\.csv$/, '.json'), 0, 100), 'eager');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('plotUsesSourceColumns accepts CSV headers and rejects formula ids', () => {
        const { dir, file } = tempCsv('cols.csv', 't,v\n1,2\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            assert.strictEqual(plotUsesSourceColumns(index, { x: 't', y: ['v'] }), true);
            assert.strictEqual(plotUsesSourceColumns(index, { x: 't', y: ['__vp:v'] }), false);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('streamed minmax indices match decimatePlotData, including a one-sample spike', () => {
        const n = 400;
        const lines = ['x,y,z'];
        for (let i = 0; i < n; i++) {
            const y = Math.sin(i / 20);
            const z = i === 250 ? 42 : i / 10;
            lines.push(`${i},${y},${z}`);
        }
        const { dir, file } = tempCsv('spike.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            const maxPoints = 40;
            const streamed = streamPlotEnvelope(index, { x: 'x', y: ['y', 'z'] }, maxPoints, 'minmax');
            const parsed = readCsvRowBlock(index, 0, n, {
                convertNumericColumns: true,
                columnsToInclude: ['x', 'y', 'z']
            });
            const xs = parsed.map(r => r.x as number);
            const ys = parsed.map(r => r.y as number);
            const zs = parsed.map(r => r.z as number);
            const full = decimatePlotData([xs, ys, zs], maxPoints, 'minmax');
            assert.deepStrictEqual(streamed.indices, full.indices);
            assert.ok(streamed.envelope.data[2].includes(42), 'spike survives the envelope');
            assert.strictEqual(streamed.envelope.totalPoints, n);
            assert.strictEqual(streamed.monotonic, true);
            assert.ok(streamed.rows.length === streamed.indices.length);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('monotonic window covers both edges and a non-monotonic x scans the file', () => {
        const rows = new Uint32Array([0, 1024, 2048, 3072]);
        const xs = new Float64Array([0, 10, 20, 30]);
        const range = rowRangeForXWindow(
            { rows, x: xs, stride: COARSE_X_STRIDE },
            4000,
            10,
            20,
            true
        );
        assert.ok(range.start <= 1024, `start ${range.start}`);
        assert.ok(range.end >= 2048, `end ${range.end}`);
        assert.ok(range.start >= 0 && range.end <= 4000);
        const full = rowRangeForXWindow(
            { rows, x: xs, stride: COARSE_X_STRIDE },
            4000,
            0,
            1,
            false
        );
        assert.deepStrictEqual(full, { start: 0, end: 4000 });
    });

    test('readPlotWindow keeps a spike that sits inside the x window', () => {
        const lines = ['x,y'];
        for (let i = 0; i < 300; i++) {
            lines.push(`${i},${i === 180 ? 99 : 1}`);
        }
        const { dir, file } = tempCsv('win.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            const streamed = streamPlotEnvelope(index, { x: 'x', y: ['y'] }, 30, 'minmax');
            const range = rowRangeForXWindow(
                streamed.coarseX,
                index.rowCount,
                150,
                200,
                streamed.monotonic
            );
            const win = readPlotWindow(index, { x: 'x', y: ['y'] }, range, 20, 'minmax');
            assert.ok(win.data[1].includes(99), 'window decimation keeps the spike');
            assert.ok(win.rows.length > 0);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('empty and single-row files do not throw', () => {
        const { dir, file } = tempCsv('one.csv', 'x,y\n1,2\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            const one = streamPlotEnvelope(index, { x: 'x', y: ['y'] }, 10, 'minmax');
            assert.strictEqual(one.envelope.downsampled, false);
            assert.strictEqual(one.envelope.totalPoints, 1);
            const none = readPlotWindow(index, { x: 'x', y: ['y'] }, { start: 5, end: 5 }, 10, 'minmax');
            assert.strictEqual(none.rows.length, 0);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('plot-series chunks reproduce a window spike without the original scan order', () => {
        const lines = ['x,y'];
        for (let i = 0; i < 250; i++) {
            lines.push(`${i},${i === 40 ? -7 : i}`);
        }
        const { dir, file } = tempCsv('chunks.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        const seriesDir = path.join(dir, 'plot-series');
        try {
            const streamed = streamPlotEnvelope(index, { x: 'x', y: ['y'] }, 20, 'minmax');
            const manifest = writePlotSeriesDir(index, { x: 'x', y: ['y'] }, streamed, seriesDir, 50);
            assert.ok(fs.existsSync(path.join(seriesDir, 'manifest.json')));
            assert.ok(fs.existsSync(path.join(seriesDir, '0000.json')));
            const fromChunks = readPlotWindowFromChunks(
                seriesDir,
                manifest,
                { start: 30, end: 60 },
                10,
                'minmax'
            );
            assert.ok(fromChunks.envelope.data[1].includes(-7));
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

suite('lazyDashExpr', () => {
    test('min/max/mean match analysis.ts and comparisons short-circuit the column store', () => {
        const lines = ['Temp'];
        const values: number[] = [];
        for (let i = 0; i < 50; i++) {
            const v = i === 10 ? 125 : i;
            values.push(v);
            lines.push(String(v));
        }
        const { dir, file } = tempCsv('t.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            assert.ok(parseStreamableDashExpr("max(col('Temp'))"));
            assert.strictEqual(parseStreamableDashExpr("src('other')"), undefined);
            assert.strictEqual(tryEvalStreamableExpr(index, "max(col('Temp'))"), max(values));
            assert.strictEqual(tryEvalStreamableExpr(index, "min(col('Temp'))"), min(values));
            assert.strictEqual(tryEvalStreamableExpr(index, "mean(col('Temp'))"), mean(values));
            const streamedStd = tryEvalStreamableExpr(index, "std(col('Temp'))") as number;
            assert.ok(Math.abs(streamedStd - std(values)) < 1e-9);
            assert.strictEqual(
                tryEvalStreamableExpr(index, "max(col('Temp')) <= 125 && min(col('Temp')) >= 0"),
                true
            );
            assert.strictEqual(
                tryEvalStreamableExpr(index, "max(col('Temp')) < 125"),
                false
            );
            assert.strictEqual(tryEvalStreamableExpr(index, "where(col('Temp'), v => v > 1)"), undefined);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
