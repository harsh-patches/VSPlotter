import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

/**
 * Load media/dashboard-hook-realm.js in a sandbox and return window.VSPlotterHookRealm.
 */
function loadRealm(): {
    STDLIB_KEYS: string[];
    DENY_KEYS: string[];
    createHookStdlib: (c?: Console) => Record<string, unknown>;
    compileHookModule: (src: string, stdlib?: Record<string, unknown>) => Function;
} {
    const realmPath = path.join(__dirname, '..', '..', 'media', 'dashboard-hook-realm.js');
    const src = fs.readFileSync(realmPath, 'utf8');
    const sandbox: { window: Record<string, unknown>; console: Console; Math: Math; JSON: JSON } = {
        window: {},
        console,
        Math,
        JSON
    };
    // Provide constructors the stdlib bag copies from the outer realm.
    Object.assign(sandbox, {
        Number, String, Boolean, Array, Object, Date, Map, Set, WeakMap, WeakSet,
        Promise, Error, TypeError, RangeError, parseInt, parseFloat, isFinite, isNaN,
        Infinity, NaN
    });
    vm.runInNewContext(src, sandbox, { filename: realmPath });
    return sandbox.window.VSPlotterHookRealm as ReturnType<typeof loadRealm>;
}

suite('dashboard hook realm', () => {
    const realm = loadRealm();

    test('exposes allowlisted stdlib keys', () => {
        assert.ok(realm.STDLIB_KEYS.includes('Math'));
        assert.ok(realm.STDLIB_KEYS.includes('JSON'));
        assert.ok(realm.STDLIB_KEYS.includes('Promise'));
        assert.ok(realm.DENY_KEYS.includes('document'));
        assert.ok(realm.DENY_KEYS.includes('fetch'));
        assert.ok(realm.DENY_KEYS.includes('vscode'));
    });

    test('compileHookModule runs with Math and JSON', async () => {
        const fn = realm.compileHookModule(`
            export default async function ({ files }) {
                return {
                    max: Math.max(1, 9, 3),
                    json: JSON.stringify({ n: files.length }),
                    abs: Math.abs(-4)
                };
            }
        `);
        const result = await fn({ files: ['a.csv', 'b.csv'], api: {}, ui: {}, params: {} });
        assert.strictEqual(result.max, 9);
        assert.strictEqual(result.json, '{"n":2}');
        assert.strictEqual(result.abs, 4);
    });

    test('document / fetch / window are undefined inside hooks', async () => {
        const fn = realm.compileHookModule(`
            export default async function () {
                return {
                    document: typeof document,
                    fetch: typeof fetch,
                    window: typeof window,
                    vscode: typeof vscode,
                    require: typeof require
                };
            }
        `);
        const result = await fn({ files: [], api: {}, ui: {}, params: {} });
        assert.strictEqual(result.document, 'undefined');
        assert.strictEqual(result.fetch, 'undefined');
        assert.strictEqual(result.window, 'undefined');
        assert.strictEqual(result.vscode, 'undefined');
        assert.strictEqual(result.require, 'undefined');
    });

    test('Array / Map / Date / Promise work', async () => {
        const fn = realm.compileHookModule(`
            export default async function () {
                const m = new Map([['a', 1]]);
                const arr = [3, 1, 2].slice().sort((x, y) => x - y);
                const d = new Date(0).toISOString();
                const p = await Promise.resolve(42);
                return { mapA: m.get('a'), arr: arr, date: d, p: p };
            }
        `);
        const result = await fn({});
        assert.strictEqual(result.mapA, 1);
        assert.strictEqual(JSON.stringify(result.arr), JSON.stringify([1, 2, 3]));
        assert.strictEqual(result.date, '1970-01-01T00:00:00.000Z');
        assert.strictEqual(result.p, 42);
    });

    test('rejects modules without a default function export', () => {
        assert.throws(
            () => realm.compileHookModule('export default 42;'),
            /must export a default function/
        );
    });

    test('params argument is visible to the hook', async () => {
        const fn = realm.compileHookModule(`
            export default async function ({ params }) {
                return params.tempLimit;
            }
        `);
        const result = await fn({ files: [], api: { params: { tempLimit: 125 } }, ui: {}, params: { tempLimit: 125 } });
        assert.strictEqual(result, 125);
    });
});
