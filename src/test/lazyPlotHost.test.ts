import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildCsvRowIndex, CsvIndexStaleError, csvIndexChanged, readCsvRowBlock } from '../csvRowIndex';
import { tryEvalStreamableExpr, parseStreamableDashExpr } from '../lazyDashExpr';
import {
    applyWholeFileSigma,
    createPlotSeriesWriter,
    decidePlotLoadMode,
    lazyPlotSettings,
    manifestMatchesIndex,
    planLazyPlot,
    stableDirKey,
    subplotDataFor,
    windowRowRange,
    writePlotWindowCsv,
    readPlotWindow,
    type LazyPlotSettingsLike,
    readPlotWindowFromChunks,
    rowRangeForXWindow,
    plotUsesSourceColumns,
    streamPlotEnvelope,
    writePlotSeriesDir,
    COARSE_X_STRIDE
} from '../lazyPlotHost';
import { decimatePlotData } from '../plotDecimate';
import { parseDatetimeSeries } from '../datetime';
import { PlotSettings } from '../vsplotter';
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
    test('monotonic is checked on every row, not only the coarse samples', () => {
        // Two loggers merged in 512-row blocks; every 1024th row sits in the leading block.
        const lines = ['t,v'];
        const n = 20481;
        for (let i = 0; i < n; i++) {
            const lagging = Math.floor(i / 512) % 2 === 1;
            lines.push(`${lagging ? i - 3000 : i},${lagging ? 1 : 0}`);
        }
        const { dir, file } = tempCsv('merged.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            const cols = { x: 't', y: ['v'] };
            const streamed = streamPlotEnvelope(index, cols, 500, 'minmax');
            assert.strictEqual(streamed.monotonic, false);
            const range = windowRowRange(index, cols, streamed.coarseX, 9000, 9400, streamed.monotonic);
            const all = readCsvRowBlock(index, 0, index.rowCount, { convertNumericColumns: true });
            const inWindow = (r: { t?: unknown }) => typeof r.t === 'number' && r.t >= 9000 && r.t <= 9400;
            assert.strictEqual(
                all.slice(range.start, range.end).filter(inWindow).length,
                all.filter(inWindow).length,
                'a zoom must not drop rows that sit between coarse samples'
            );
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('windowRowRange narrows a monotonic window to its rows plus one neighbour', () => {
        const lines = ['x,y'];
        for (let i = 0; i < 5000; i++) {
            lines.push(`${i},${i % 7}`);
        }
        const { dir, file } = tempCsv('mono.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            const cols = { x: 'x', y: ['y'] };
            const streamed = streamPlotEnvelope(index, cols, 100, 'minmax');
            assert.strictEqual(streamed.monotonic, true);
            assert.deepStrictEqual(
                windowRowRange(index, cols, streamed.coarseX, 1000, 1100, true),
                { start: 999, end: 1102 }
            );
            const win = readPlotWindow(index, cols, { start: 999, end: 1102 }, 100, 'minmax');
            const inside = win.data[0].filter(x => x !== null && x >= 1000 && x <= 1100).length;
            assert.ok(inside >= win.data[0].length - 2, 'decimation budget is spent inside the window');
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('planLazyPlot parses text Y and computed columns in full', () => {
        const { dir, file } = tempCsv('mixed.csv', 't,v,state\n0,1,IDLE\n1,2,RUN\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        const opts = { datetimeColumnsEnabled: true, decimationMode: 'minmax' as const };
        try {
            assert.strictEqual(planLazyPlot(index, { x: 't', y: ['v'] }, opts).ok, true);
            const text = planLazyPlot(index, { x: 't', y: ['state'] }, opts);
            assert.strictEqual(text.ok, false);
            assert.strictEqual(planLazyPlot(index, { x: 'state', y: ['v'] }, opts).ok, false);
            assert.strictEqual(planLazyPlot(index, {
                x: 't', y: ['v'], plotComputedColumns: { d: {} }
            }, opts).ok, false);
            assert.strictEqual(planLazyPlot(index, {
                x: 't', y: ['v'], decor: { sigmaBounds: { column: 'v', window: 20 } }
            }, opts).ok, false, 'rolling σ needs every sample');
            assert.strictEqual(planLazyPlot(index, {
                x: 't', y: ['v'], decor: { referenceLines: { stat: 'median' } }
            }, opts).ok, false, 'median needs every sample');
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('epoch-millisecond X streams in seconds, matching the chart axis', () => {
        const lines = ['timestamp_ms,v'];
        for (let i = 0; i < 3000; i++) {
            lines.push(`${1700000000000 + i * 1000},${Math.sin(i / 50)}`);
        }
        const { dir, file } = tempCsv('ms.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            const plan = planLazyPlot(index, { x: 'timestamp_ms', y: ['v'] }, {
                datetimeColumnsEnabled: true,
                decimationMode: 'minmax'
            });
            assert.ok(plan.ok);
            assert.deepStrictEqual(plan.columns.xAxis, { kind: 'datetime', format: undefined, epochUnit: 'ms' });
            const streamed = streamPlotEnvelope(index, plan.columns, 100, 'minmax');
            const eagerX = parseDatetimeSeries([1700000000000, 1700002999000]);
            assert.strictEqual(streamed.xMin, eagerX[0]);
            assert.strictEqual(streamed.xMax, eagerX[1]);
            const range = windowRowRange(index, plan.columns, streamed.coarseX, 1700001000, 1700001100, true);
            assert.deepStrictEqual(range, { start: 999, end: 1102 });
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('σ bands and reference lines use whole-file statistics, not envelope rows', () => {
        const lines = ['t,v'];
        const values: number[] = [];
        let seed = 7;
        for (let i = 0; i < 4000; i++) {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            const v = (seed / 2147483648) * 2 - 1;
            values.push(v);
            lines.push(`${i},${v}`);
        }
        const { dir, file } = tempCsv('noise.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            const settings: LazyPlotSettingsLike = {
                x: 't',
                y: ['v'],
                decor: { referenceLines: [{ stat: 'mean' }, { value: 3 }] }
            };
            const plan = planLazyPlot(index, settings, { datetimeColumnsEnabled: true, decimationMode: 'minmax' });
            assert.ok(plan.ok);
            const streamed = streamPlotEnvelope(index, plan.columns, 200, 'minmax');
            assert.ok(Math.abs(streamed.stats.v.mean - mean(values)) < 1e-12);
            assert.ok(Math.abs(streamed.stats.v.std - std(values)) < 1e-12);
            const envelopeStd = std(streamed.envelope.data[1] as number[]);
            assert.ok(envelopeStd > std(values) * 1.3, 'the envelope alone overstates σ');
            const decor = { bands: [{ mode: 'control', series: 'v', k: 2, center: 0, lower: -9, upper: 9 }] };
            applyWholeFileSigma(decor, streamed.stats, 'v');
            assert.ok(Math.abs((decor.bands[0].upper as number) - (mean(values) + 2 * std(values))) < 1e-12);
            const pinned = lazyPlotSettings(settings, plan, streamed.stats);
            const linesOut = pinned.decor!.referenceLines as Array<{ value?: number }>;
            assert.ok(Math.abs((linesOut[0].value as number) - mean(values)) < 1e-12);
            assert.strictEqual(linesOut[1].value, 3);
            assert.strictEqual(pinned.xColumnType, 'number');
            const cls = PlotSettings.fromJSON({ x: 't', y: ['v'] });
            assert.ok(lazyPlotSettings(cls, plan, streamed.stats) instanceof PlotSettings, 'class prototype survives');
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('a file truncated under its index throws instead of returning stale memory', () => {
        const lines = ['t,label'];
        for (let i = 0; i < 5000; i++) {
            lines.push(`${i},row${i}`);
        }
        const { dir, file } = tempCsv('shrink.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            assert.strictEqual(csvIndexChanged(index), false);
            fs.truncateSync(file, 200);
            assert.strictEqual(csvIndexChanged(index), true);
            assert.throws(() => readCsvRowBlock(index, 3000, 5, {}), CsvIndexStaleError);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('columnar plot-series chunks, manifest checks, and subplot splits', () => {
        const lines = ['x,y,z'];
        for (let i = 0; i < 250; i++) {
            lines.push(`${i},${i === 40 ? -7 : i},${2 * i}`);
        }
        const { dir, file } = tempCsv('cols.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        const seriesDir = path.join(dir, 'plot-series');
        try {
            const cols = { x: 'x', y: ['y', 'z'], xAxis: { kind: 'number' as const } };
            const writer = createPlotSeriesWriter(index, cols, seriesDir, 100);
            const streamed = streamPlotEnvelope(index, cols, 20, 'minmax', { sink: writer.sink });
            const manifest = writer.finish({ ...streamed, maxPoints: 20, mode: 'minmax', subplots: [['z'], ['y']] });
            const chunk = JSON.parse(fs.readFileSync(path.join(seriesDir, '0000.json'), 'utf8'));
            assert.deepStrictEqual(Object.keys(chunk).sort(), ['start', 'x', 'ys']);
            assert.strictEqual(chunk.x.length, 100);
            assert.strictEqual(manifest.version, 2);
            assert.strictEqual(manifestMatchesIndex(manifest, index), true);
            const fromChunks = readPlotWindowFromChunks(seriesDir, manifest, { start: 30, end: 60 }, 10, 'minmax');
            assert.ok(fromChunks.envelope.data[1].includes(-7));
            const parts = subplotDataFor(manifest, fromChunks.envelope.data)!;
            assert.strictEqual(parts.length, 2);
            assert.strictEqual(parts[0].data[1], fromChunks.envelope.data[2], 'panel 0 is z');
            assert.strictEqual(manifestMatchesIndex({ ...manifest, rowCount: 249 }, index), false);
            assert.strictEqual(manifestMatchesIndex({ ...manifest, sourceMtimeMs: 1 }, index), false);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('version 1 row chunks still read', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-lazy-v1-'));
        try {
            const rows = Array.from({ length: 50 }, (_, i) => ({ '<Row>': i + 1, x: i, y: i === 25 ? 99 : 1 }));
            fs.writeFileSync(path.join(dir, '0000.json'), JSON.stringify({ start: 0, rows }));
            const manifest = {
                sourcePath: '/missing.csv', rowCount: 50, chunkRows: 100, x: 'x', y: ['y'],
                monotonic: true, coarse: { stride: 1024, rows: [0, 49], x: [0, 49] }, xMin: 0, xMax: 49
            };
            const res = readPlotWindowFromChunks(dir, manifest, { start: 0, end: 50 }, 10, 'minmax');
            assert.ok(res.envelope.data[1].includes(99));
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('stableDirKey separates same-named files and column sets', () => {
        const a = stableDirKey('data.csv', '/runs/a/data.csv');
        const b = stableDirKey('data.csv', '/runs/b/data.csv');
        assert.notStrictEqual(a, b);
        assert.ok(a.startsWith('data.csv-'));
        assert.strictEqual(a, stableDirKey('data.csv', '/runs/a/data.csv'));
    });

    test('writePlotWindowCsv keeps only rows inside the x window', async () => {
        const lines = ['x,y'];
        for (let i = 0; i < 3000; i++) {
            lines.push(`${i},${i * 2}`);
        }
        const { dir, file } = tempCsv('export.csv', lines.join('\n') + '\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            let text = '';
            const n = await writePlotWindowCsv(index, { x: 'x', y: ['y'] }, { start: 0, end: 3000 }, chunk => {
                text += chunk;
            }, { headers: ['x', 'y'], xRange: { lo: 100, hi: 110 } });
            assert.strictEqual(n, 11);
            const body = text.trim().split('\r\n');
            assert.strictEqual(body[0], 'x,y');
            assert.strictEqual(body[1], '100,200');
            assert.strictEqual(body[11], '110,220');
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
    test('blank cells are skipped like col(), and std stays accurate far from zero', () => {
        const { dir, file } = tempCsv('blanks.csv', 't,v\n1,10\n2,\n3,12\n5,11\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            assert.strictEqual(tryEvalStreamableExpr(index, "min(col('v'))"), 10);
            assert.strictEqual(tryEvalStreamableExpr(index, "count(col('v'))"), 3);
            assert.strictEqual(tryEvalStreamableExpr(index, "mean(col('v'))"), 11);
            assert.strictEqual(tryEvalStreamableExpr(index, "min(col('v')) >= 10"), true);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
        const values: number[] = [];
        const lines = ['v'];
        for (let i = 0; i < 2000; i++) {
            const v = 1.7e9 + (i % 7) * 0.001;
            values.push(Number(v.toFixed(3)));
            lines.push(v.toFixed(3));
        }
        const big = tempCsv('offset.csv', lines.join('\n') + '\n');
        const bigIndex = buildCsvRowIndex(big.file, { inferColumnTypes: true });
        try {
            const streamed = tryEvalStreamableExpr(bigIndex, "std(col('v'))") as number;
            assert.ok(Math.abs(streamed - std(values)) / std(values) < 1e-3, `std ${streamed} vs ${std(values)}`);
        } finally {
            bigIndex.close();
            fs.rmSync(big.dir, { recursive: true, force: true });
        }
    });

    test('a column typed as text from a blank first row matches the full parse', async () => {
        const { dir, file } = tempCsv('firstblank.csv', 't,v\n1,\n2,5\n3,6\n');
        const index = buildCsvRowIndex(file, { inferColumnTypes: true });
        try {
            // Eager parse types `v` as text from its first row, so col('v') has no numbers.
            assert.ok(Number.isNaN(tryEvalStreamableExpr(index, "max(col('v'))") as number));
            assert.strictEqual(tryEvalStreamableExpr(index, "count(col('v'))"), 0);
        } finally {
            index.close();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
