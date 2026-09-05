import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { LiveRefreshService } from '../liveRefresh';
import { OpenPanelRegistry } from '../panelRegistry';
import { UserSettings } from '../vsplotter';

suite('LiveRefreshService', () => {
    test('throttles continuous file events instead of deferring until idle', () => {
        const registry = new OpenPanelRegistry();
        const mockPanel = {
            active: false,
            onDidDispose: (_cb: () => void) => ({ dispose: () => {} }),
        } as unknown as vscode.WebviewPanel;
        registry.registerChart({
            panel: mockPanel,
            state: {
                filePath: '/tmp/a.csv',
                dataSource: 'file',
                liveRefreshEnabled: true,
            },
            userSettings: new UserSettings(),
        });
        const fired: string[][] = [];
        const service = new LiveRefreshService(registry, paths => {
            fired.push([...paths]);
        });

        const originalSetTimeout = global.setTimeout;
        const originalClearTimeout = global.clearTimeout;
        const originalDateNow = Date.now;
        const timers = new Map<number, { fn: () => void; at: number }>();
        let now = 0;
        let nextId = 1;

        Date.now = () => now;
        (global as any).setTimeout = (fn: () => void, ms?: number) => {
            const id = nextId++;
            timers.set(id, { fn, at: now + (ms ?? 0) });
            return id as unknown as NodeJS.Timeout;
        };
        (global as any).clearTimeout = (id: NodeJS.Timeout | undefined) => {
            if (id !== undefined) {
                timers.delete(id as unknown as number);
            }
        };

        const advance = (ms: number) => {
            now += ms;
            const due = [...timers.entries()].filter(([, t]) => t.at <= now);
            for (const [id, t] of due) {
                timers.delete(id);
                t.fn();
            }
        };

        try {
            // schedulePath reads throttle from UserSettings (default 100).
            (service as any).schedulePath('/tmp/a.csv');
            advance(0);
            assert.strictEqual(fired.length, 1);
            assert.deepStrictEqual(fired[0], ['/tmp/a.csv']);

            for (let i = 0; i < 5; i++) {
                (service as any).schedulePath('/tmp/a.csv');
            }
            assert.strictEqual(timers.size, 1, 'continuous events should coalesce behind one timer');
            assert.strictEqual(fired.length, 1, 'should not fire again until throttle elapses');

            advance(100);
            assert.strictEqual(fired.length, 2);
            assert.deepStrictEqual(fired[1], ['/tmp/a.csv']);
        } finally {
            global.setTimeout = originalSetTimeout;
            global.clearTimeout = originalClearTimeout;
            Date.now = originalDateNow;
            service.dispose();
        }
    });

    test('poller detects appends even when FileSystemWatcher is silent', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsplotter-live-'));
        const csv = path.join(dir, 'stream.csv');
        fs.writeFileSync(csv, 'timestamp,sine\n0,0\n', 'utf8');

        const registry = new OpenPanelRegistry();
        const mockPanel = {
            active: false,
            onDidDispose: (_cb: () => void) => ({ dispose: () => {} }),
        } as unknown as vscode.WebviewPanel;
        registry.registerChart({
            panel: mockPanel,
            state: {
                filePath: csv,
                dataSource: 'file',
                liveRefreshEnabled: true,
            },
            userSettings: new UserSettings(),
        });

        const fired: string[] = [];
        const service = new LiveRefreshService(registry, paths => {
            fired.push(...paths);
        });

        try {
            // Start the poller the same way panel registration does.
            service.onConfigurationOrPanelsChanged();
            assert.ok((service as any)._polling, 'poller should start for a live panel');

            // Seed snapshot (first observation must not fire).
            await (service as any).pollOnce();
            assert.strictEqual(fired.length, 0, 'first poll seeds without firing');

            // Simulate the streaming script: keep-append + flush.
            fs.appendFileSync(csv, '1,0.5\n', 'utf8');
            await (service as any).pollOnce();

            // schedulePath may delay 0ms; flush microtasks/timers.
            await new Promise(resolve => setTimeout(resolve, 20));
            assert.ok(
                fired.some(p => path.normalize(p) === path.normalize(csv)),
                `poller should schedule the appended file, got: ${JSON.stringify(fired)}`
            );
        } finally {
            service.dispose();
            try {
                fs.rmSync(dir, { recursive: true, force: true });
            } catch {
                /* ignore */
            }
        }
    });
});
