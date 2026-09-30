import * as assert from 'assert';
import * as path from 'path';
import {
    AUTO_PLOT_RESERVED_KEYS,
    basenameAnchoredMatch,
    collectOpenSavedPlotPicks,
    isOverlayPlain,
    looseBasenameFilePattern,
    plotSettingsWithTitle,
    removePlainFromPatterns,
    upsertWorkspaceAutoPlotEntry
} from '../workspacePersist';
import { PlotSettings } from '../vsplotter';

suite('workspacePersist helpers', () => {
    const csvPath = '/data/runs/run_001.csv';

    test('basenameAnchoredMatch vs loose generateFilePattern', () => {
        const anchored = basenameAnchoredMatch(csvPath);
        assert.strictEqual(anchored, '(?:^|[\\\\/])run_001\\.csv$');
        assert.strictEqual(looseBasenameFilePattern(csvPath), '.*run_001.*\\.csv$');
        const re = new RegExp(anchored);
        assert.ok(re.test('/other/run_001.csv'));
        assert.ok(re.test('run_001.csv'));
        assert.ok(re.test('C:\\data\\run_001.csv'));
        assert.ok(!re.test('/other/myrun_001.csv'));
        assert.ok(!re.test('/x/old_run_001.csv'));
        assert.ok(!re.test('/other/run_001_extra.csv'));
        assert.ok(AUTO_PLOT_RESERVED_KEYS.has('__dashboards__'));
    });

    test('upsertWorkspaceAutoPlotEntry writes one plot and keeps reserved keys', () => {
        const plot = { x: 'Time', y: ['Temp'], opts: { title: 'Peak Temp' } };
        const config = {
            __dashboards__: { Runs: { widgets: [] } },
            __formats__: { parquet: { extensions: ['.parquet'] } },
            '.*other\\.csv$': [{ x: 't', y: ['v'] }]
        };
        const next = upsertWorkspaceAutoPlotEntry(config, csvPath, plot, { kind: 'plot' });
        assert.deepStrictEqual(next.__dashboards__, config.__dashboards__);
        assert.deepStrictEqual(next.__formats__, config.__formats__);
        assert.deepStrictEqual(next['.*other\\.csv$'], config['.*other\\.csv$']);
        const bucket = next[basenameAnchoredMatch(csvPath)] as unknown[];
        assert.strictEqual(bucket.length, 1);
        assert.deepStrictEqual(bucket[0], plot);
        assert.strictEqual(Object.keys(next).filter(k => !k.startsWith('__') && k !== '.*other\\.csv$').length, 1);
    });

    test('upsert moves a plot off the loose pattern onto the anchored key', () => {
        const plot = { x: 'Time', y: ['Temp'] };
        const otherGrid = { title: 'Grid', userOptions: { visibleColumns: ['Time'] } };
        const loose = looseBasenameFilePattern(csvPath);
        const config = {
            [loose]: [plot, otherGrid]
        };
        const titled = plotSettingsWithTitle(plot, 'Named');
        const next = upsertWorkspaceAutoPlotEntry(config, csvPath, titled, {
            kind: 'plot',
            previous: plot
        });
        const looseBucket = next[loose] as unknown[] | undefined;
        assert.ok(looseBucket);
        assert.strictEqual(looseBucket!.length, 1);
        assert.deepStrictEqual(looseBucket![0], otherGrid);
        const anchored = next[basenameAnchoredMatch(csvPath)] as unknown[];
        assert.strictEqual(anchored.length, 1);
        assert.strictEqual((anchored[0] as { opts?: { title?: string } }).opts?.title, 'Named');
    });

    test('upsert grid replaces previous and leaves sibling plots', () => {
        const plot = { x: 'Time', y: ['Temp'] };
        const grid1 = { title: 'v1', userOptions: { visibleColumns: ['Time'] } };
        const grid2 = { title: 'v2', userOptions: { visibleColumns: ['Time', 'Temp'] } };
        const anchored = basenameAnchoredMatch(csvPath);
        const config = { [anchored]: [plot, grid1] };
        const next = upsertWorkspaceAutoPlotEntry(config, csvPath, grid2, {
            kind: 'grid',
            previous: grid1
        });
        const bucket = next[anchored] as Array<Record<string, unknown>>;
        assert.strictEqual(bucket.length, 2);
        assert.deepStrictEqual(bucket.find(e => e.x === 'Time'), plot);
        assert.deepStrictEqual(bucket.find(e => e.title === 'v2'), grid2);
        assert.ok(!bucket.some(e => e.title === 'v1'));
    });

    test('removePlainFromPatterns drops empty buckets', () => {
        const plot = { x: 'Time', y: ['Temp'] };
        const key = basenameAnchoredMatch(csvPath);
        const config = { [key]: [plot], __dashboards__: { A: {} } };
        const next = removePlainFromPatterns(config, [key], plot);
        assert.ok(!(key in next));
        assert.ok(next.__dashboards__);
    });

    test('upsert removes the previous plot from a custom pattern that matches the file', () => {
        const previous = { x: 'Time', y: ['Temp'] };
        const sibling = { x: 'Time', y: ['Other'] };
        const next = { x: 'Time', y: ['Temp'], opts: { title: 'Named' } };
        const custom = 'data/.*\\.csv$';
        const file = '/ws/data/run_001.csv';
        const config = {
            [custom]: [previous, sibling],
            __dashboards__: { A: { widgets: [] } }
        };
        const out = upsertWorkspaceAutoPlotEntry(config, file, next, {
            kind: 'plot',
            previous
        });
        const customBucket = out[custom] as unknown[];
        assert.deepStrictEqual(customBucket, [sibling]);
        const anchored = out[basenameAnchoredMatch(file)] as Array<{ opts?: { title?: string } }>;
        assert.strictEqual(anchored.length, 1);
        assert.strictEqual(anchored[0].opts?.title, 'Named');
        assert.deepStrictEqual(out.__dashboards__, config.__dashboards__);
    });

    test('collectOpenSavedPlotPicks matches basename, appliesTo, skips overlays, always offers create', () => {
        const headers = ['Time', 'Temp', 'Status'];
        const treePlot = { x: 'Time', y: ['Temp'], opts: { title: 'Tree plot' } };
        const otherFilePlot = { x: 'Time', y: ['Temp'], opts: { title: 'Same basename other path' } };
        const globalOk = { x: 'Time', y: ['Status'], opts: { title: 'Global status' } };
        const globalNo = { x: 'Nope', y: ['Missing'] };
        const overlay = { x: 'Time', y: ['Temp'], overlayFiles: ['/a.csv', '/b.csv'] };
        const grid = { title: 'Narrow', userOptions: { visibleColumns: ['Time'] } };
        const config = {
            '': [globalOk, globalNo],
            [basenameAnchoredMatch(csvPath)]: [otherFilePlot, overlay, grid],
            __dashboards__: { Runs: {} }
        };
        const picks = collectOpenSavedPlotPicks({
            filePath: csvPath,
            headers,
            treeItems: [{ kind: 'plot', title: 'Tree plot', settings: treePlot }],
            config,
            plotAppliesTo: (s, h) =>
                PlotSettings.fromJSON(s as Parameters<typeof PlotSettings.fromJSON>[0]).appliesTo({
                    headers: h,
                    rowData: []
                })
        });
        const labels = picks.filter(p => p.kind !== 'separator').map(p => p.label);
        assert.ok(labels.includes('Tree plot'));
        assert.ok(labels.includes('Global status'));
        assert.ok(labels.includes('Narrow'));
        assert.ok(!labels.some(l => l.includes('Missing') || l === 'Nope'));
        assert.ok(
            !picks.some(p => p.kind === 'plot' && p.settings && isOverlayPlain(p.settings)),
            'overlay recipes must not appear for a single file'
        );
        assert.ok(labels.includes('Create Plot'));
        assert.ok(labels.includes('Create Grid'));
        assert.strictEqual(picks.filter(p => p.kind === 'createPlot' || p.kind === 'createGrid').length, 2);
        const treeJson = JSON.stringify(treePlot);
        const dupes = picks.filter(p => p.kind === 'plot' && p.jsonKey === treeJson);
        assert.ok(dupes.length <= 1, 'tree + config same JSON must dedupe');
    });

    test('collectOpenSavedPlotPicks keeps file plots when headers are empty and labels other folders', () => {
        const treePlot = { x: 'Time', y: ['Temp'], opts: { title: 'Tree plot' } };
        const configPlot = { x: 'Nope', y: ['Missing'], opts: { title: 'Config plot' } };
        const globalPlot = { y: ['Missing'], x: 'Nope', opts: { title: 'Global missing' } };
        const handWrittenTwin = { y: ['Temp'], x: 'Time', opts: { title: 'Tree plot' } };
        const picks = collectOpenSavedPlotPicks({
            filePath: csvPath,
            headers: [],
            treeItems: [{
                kind: 'plot',
                title: 'Tree plot',
                settings: treePlot,
                filePath: '/other/run_001.csv'
            }],
            config: {
                '': [globalPlot],
                [basenameAnchoredMatch(csvPath)]: [configPlot, handWrittenTwin]
            },
            plotAppliesTo: () => false,
            canonicalKey: (plain, kind) => {
                if (kind !== 'plot') {
                    return JSON.stringify(plain);
                }
                return PlotSettings.fromJSON(plain as Parameters<typeof PlotSettings.fromJSON>[0]).json;
            }
        });
        const labels = picks.filter(p => p.kind !== 'separator').map(p => ('label' in p ? p.label : ''));
        assert.ok(labels.includes('Tree plot'));
        assert.ok(labels.includes('Config plot'));
        assert.ok(labels.includes('Global missing'));
        const treeRows = picks.filter(p => p.kind === 'plot' && p.label === 'Tree plot');
        assert.strictEqual(treeRows.length, 1);
        const tree = treeRows[0];
        assert.ok(tree && tree.kind === 'plot' && tree.detail && tree.detail.includes('/other'));
        const plots = picks.filter(p => p.kind === 'plot' && p.label === 'Global missing');
        assert.strictEqual(plots.length, 1);
    });

    test('collectOpenSavedPlotPicks still offers create when nothing is saved', () => {
        const picks = collectOpenSavedPlotPicks({
            filePath: path.join('/tmp', 'empty.csv'),
            headers: ['A'],
            treeItems: [],
            config: {}
        });
        assert.deepStrictEqual(
            picks.filter(p => p.kind !== 'separator').map(p => p.kind),
            ['createPlot', 'createGrid']
        );
    });
});
