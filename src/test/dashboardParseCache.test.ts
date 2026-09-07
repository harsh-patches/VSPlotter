import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    AsyncPool,
    DashboardParseCache,
    clonePlotFileData,
    defaultDashboardParseConcurrency
} from '../dashboardParseCache';
import { plotFileDataToExprTable } from '../cli/evalDashExpr';
import type { PlotFileData } from '../vsplotter';

function makeData(label: string, rows = 1): PlotFileData {
    const rowData: Record<string, string | number>[] = [];
    for (let i = 0; i < rows; i++) {
        rowData.push({ X: i, [label]: i + 1 });
    }
    return {
        headers: ['X', label],
        rowData,
        columnTypes: { X: 'number', [label]: 'number' }
    };
}

function withTempFile(name: string, body: string): { dir: string; file: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-dash-cache-'));
    const file = path.join(dir, name);
    fs.writeFileSync(file, body, 'utf8');
    return { dir, file };
}

function rmTemp(dir: string): void {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        // ignore
    }
}

suite('dashboardParseCache', () => {
    test('defaultDashboardParseConcurrency is between 2 and 4', () => {
        const n = defaultDashboardParseConcurrency();
        assert.ok(n >= 2 && n <= 4);
    });

    test('clonePlotFileData isolates headers, rows, and columnTypes', () => {
        const src = makeData('Y');
        const copy = clonePlotFileData(src);
        copy.headers.push('Z');
        copy.rowData[0].Y = 99;
        copy.columnTypes!.Y = 'text';
        assert.deepStrictEqual(src.headers, ['X', 'Y']);
        assert.strictEqual(src.rowData[0].Y, 1);
        assert.strictEqual(src.columnTypes!.Y, 'number');
    });

    test('AsyncPool caps concurrency', async () => {
        const pool = new AsyncPool(2);
        let active = 0;
        let maxActive = 0;
        const tasks = Array.from({ length: 6 }, (_, i) =>
            pool.run(async () => {
                active++;
                maxActive = Math.max(maxActive, active);
                await new Promise(r => setTimeout(r, 20));
                active--;
                return i;
            })
        );
        const results = await Promise.all(tasks);
        assert.deepStrictEqual(results, [0, 1, 2, 3, 4, 5]);
        assert.strictEqual(maxActive, 2);
    });

    test('getOrParse caches by mtime/size and dedupes in-flight', async () => {
        const { dir, file } = withTempFile('a.csv', 'X,Y\n1,2\n');
        const cache = new DashboardParseCache(2);
        let parses = 0;
        const parse = async () => {
            parses++;
            await new Promise(r => setTimeout(r, 30));
            return makeData('Y');
        };

        try {
            const [a, b] = await Promise.all([
                cache.getOrParse(file, parse),
                cache.getOrParse(file, parse)
            ]);
            assert.strictEqual(parses, 1, 'in-flight callers share one parse');
            assert.strictEqual(a.headers[1], 'Y');
            assert.strictEqual(b.headers[1], 'Y');
            assert.strictEqual(cache.stats.parses, 1);
            assert.ok(cache.stats.hits >= 1);

            const c = await cache.getOrParse(file, parse);
            assert.strictEqual(parses, 1, 'fresh cache hit must not re-parse');
            assert.strictEqual(c.rowData.length, 1);
            assert.ok(cache.stats.hits >= 2);

            await new Promise(r => setTimeout(r, 20));
            fs.writeFileSync(file, 'X,Y\n1,2\n3,4\n', 'utf8');
            await cache.getOrParse(file, parse);
            assert.strictEqual(parses, 2);
            assert.strictEqual(cache.stats.parses, 2);

            cache.invalidate(file);
            assert.strictEqual(cache.size, 0);
            await cache.getOrParse(file, parse);
            assert.strictEqual(parses, 3);

            cache.clear();
            assert.strictEqual(cache.getIfFresh(file), undefined);
        } finally {
            rmTemp(dir);
        }
    });

    test('invalidate abandons in-flight sharing and refuses stale commit', async () => {
        const { dir, file } = withTempFile('stale.csv', 'X,Y\n1,2\n');
        const cache = new DashboardParseCache(1);
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });
        let parses = 0;

        const slowParse = async () => {
            parses++;
            await gate;
            return makeData('old', 1);
        };

        try {
            const first = cache.getOrParse(file, slowParse);
            // Let the pool task start and block inside parse.
            await new Promise(r => setTimeout(r, 10));

            cache.invalidate(file);
            assert.strictEqual(cache.size, 0);

            // New caller must not join the abandoned in-flight promise.
            let secondParses = 0;
            const second = cache.getOrParse(file, async () => {
                secondParses++;
                return makeData('new', 2);
            });

            release();
            const [fromFirst, fromSecond] = await Promise.all([first, second]);
            assert.strictEqual(fromSecond.headers[1], 'new');
            assert.strictEqual(fromSecond.rowData.length, 2);
            assert.strictEqual(parses, 1);
            assert.strictEqual(secondParses, 1);
            // Abandoned first awaiter must resolve to the fresher parse, not stale bytes.
            assert.strictEqual(fromFirst.headers[1], 'new');
            assert.strictEqual(fromFirst.rowData.length, 2);

            // Stale first parse must not re-populate the cache.
            const fresh = cache.getIfFresh(file);
            assert.ok(fresh);
            assert.strictEqual(fresh!.headers[1], 'new');
            assert.strictEqual(fresh!.rowData.length, 2);
        } finally {
            release();
            rmTemp(dir);
        }
    });

    test('clear bumps generation and blocks stale commit after reload', async () => {
        const { dir, file } = withTempFile('clear.csv', 'X,Y\n1,2\n');
        const cache = new DashboardParseCache(1);
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });

        try {
            const gen0 = cache.generation;
            const first = cache.getOrParse(file, async () => {
                await gate;
                return makeData('stale');
            });
            await new Promise(r => setTimeout(r, 10));

            cache.clear();
            assert.ok(cache.generation > gen0);
            assert.strictEqual(cache.size, 0);

            // Queue a fresh parse behind the still-running (but abandoned) pool task.
            const secondPromise = cache.getOrParse(file, async () => makeData('fresh', 3));
            release();
            const [, second] = await Promise.all([first, secondPromise]);
            assert.strictEqual(second.headers[1], 'fresh');

            const after = cache.getIfFresh(file);
            assert.ok(after);
            assert.strictEqual(after!.headers[1], 'fresh', 'stale clear() task must not overwrite');
            assert.strictEqual(after!.rowData.length, 3);
        } finally {
            release();
            rmTemp(dir);
        }
    });

    test('superseded in-flight awaiters receive fresh data, not stale parse bytes', async () => {
        const { dir, file } = withTempFile('rpc-stale.csv', 'X,Y\n1,2\n');
        const cache = new DashboardParseCache(1);
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });

        try {
            const first = cache.getOrParse(file, async () => {
                await gate;
                return makeData('stale', 1);
            });
            await new Promise(r => setTimeout(r, 10));

            cache.clear();
            const second = cache.getOrParse(file, async () => makeData('fresh', 5));
            release();
            const [fromFirst, fromSecond] = await Promise.all([first, second]);

            assert.strictEqual(fromSecond.headers[1], 'fresh');
            assert.strictEqual(fromSecond.rowData.length, 5);
            // Callers that started before clear must not observe the abandoned parse payload.
            assert.strictEqual(fromFirst.headers[1], 'fresh');
            assert.strictEqual(fromFirst.rowData.length, 5);
        } finally {
            release();
            rmTemp(dir);
        }
    });

    test('snapshot returns cloned tables under resolved-path keys', async () => {
        const { dir, file } = withTempFile('b.csv', 'A\n1\n');
        const cache = new DashboardParseCache(1);
        try {
            await cache.getOrParse(file, async () => makeData('A'));
            const snap = cache.snapshot();
            const key = DashboardParseCache.normalizeKey(file);
            assert.ok(snap.has(key));
            const cloned = snap.get(key)!;
            cloned.columnTypes!.A = 'text';
            cloned.rowData[0].A = 999;
            const cached = cache.getIfFresh(file)!;
            assert.strictEqual(cached.columnTypes!.A, 'number');
            assert.strictEqual(cached.rowData[0].A, 1);
        } finally {
            rmTemp(dir);
        }
    });

    test('getOrCreateExprTable reuses one table per cached file', async () => {
        const { dir, file } = withTempFile('expr.csv', 'X,Y\n1,2\n3,4\n');
        const cache = new DashboardParseCache(1);
        try {
            const colY = [2, 4];
            const data: PlotFileData = {
                headers: ['X', 'Y'],
                rowData: [],
                cols: { X: [1, 3], Y: colY },
                columnTypes: { X: 'number', Y: 'number' }
            };
            await cache.getOrParse(file, async () => data);
            const a = cache.getOrCreateExprTable(file, data, plotFileDataToExprTable);
            const b = cache.getOrCreateExprTable(file, data, plotFileDataToExprTable);
            assert.strictEqual(a, b);
            assert.strictEqual(a.cols.Y, colY);
        } finally {
            rmTemp(dir);
        }
    });
});
