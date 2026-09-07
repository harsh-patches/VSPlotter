/**
 * Host-side parse cache + concurrency pool for dashboard file loads.
 *
 * Multi-file dashboards (composite / aggregate / sections) often request the same
 * CSV via table → plot → grid RPCs; without a cache each call re-parses. Parallel
 * webview prefetch can also stampede disk/CPU — the pool caps in-flight parses.
 *
 * Invalidation uses per-key + global epochs so in-flight pool tasks cannot re-commit
 * stale data after {@link DashboardParseCache.invalidate} / {@link DashboardParseCache.clear}.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ExprTable } from './cli/evalDashExpr';
import { plotFileRowCount, type PlotFileData } from './vsplotter';

export type DashboardParseCacheStats = {
    hits: number;
    misses: number;
    parses: number;
};

type CacheEntry = {
    mtimeMs: number;
    size: number;
    data: PlotFileData;
    /** Shared ExprTable for host evalExpr — column refs match `data.cols`. */
    exprTable?: ExprTable;
};

type InflightEntry = {
    promise: Promise<PlotFileData>;
    mtimeMs: number;
    size: number;
};

/** Shallow-clone so plot/grid mutation cannot corrupt the panel cache. */
export function clonePlotFileData(data: PlotFileData): PlotFileData {
    if (data.cols && data.rowData.length === 0) {
        return {
            headers: data.headers.slice(),
            rowData: [],
            columnTypes: data.columnTypes ? { ...data.columnTypes } : undefined,
            cols: data.cols
        };
    }
    return {
        headers: data.headers.slice(),
        rowData: data.rowData.map(row => ({ ...row })),
        columnTypes: data.columnTypes ? { ...data.columnTypes } : undefined,
        cols: data.cols
    };
}

/** Default max concurrent dashboard parses (disk/CPU bound). */
export function defaultDashboardParseConcurrency(): number {
    const cpus = typeof os.cpus === 'function' ? os.cpus().length : 4;
    return Math.max(2, Math.min(4, cpus || 4));
}

/**
 * Simple promise pool — at most `limit` tasks run at once.
 */
export class AsyncPool {
    private active = 0;
    private readonly waiters: Array<() => void> = [];

    constructor(private readonly limit: number) {
        if (limit < 1) {
            throw new Error('AsyncPool limit must be >= 1');
        }
    }

    async run<T>(task: () => Promise<T>): Promise<T> {
        if (this.active >= this.limit) {
            await new Promise<void>(resolve => this.waiters.push(resolve));
        }
        this.active++;
        try {
            return await task();
        } finally {
            this.active--;
            const next = this.waiters.shift();
            if (next) {
                next();
            }
        }
    }
}

/**
 * Per-dashboard-panel cache of parsed {@link PlotFileData}, keyed by resolved path.
 * Entries invalidate when mtime/size change. In-flight parses are deduped.
 */
export class DashboardParseCache {
    private readonly entries = new Map<string, CacheEntry>();
    private readonly inflight = new Map<string, InflightEntry>();
    /** Bumped on {@link clear}; in-flight tasks refuse to commit when this changes. */
    private _generation = 0;
    /** Per-path epoch; bumped on {@link invalidate} for that path. */
    private readonly keyEpoch = new Map<string, number>();
    private readonly pool: AsyncPool;
    readonly stats: DashboardParseCacheStats = { hits: 0, misses: 0, parses: 0 };

    constructor(concurrency: number = defaultDashboardParseConcurrency()) {
        this.pool = new AsyncPool(concurrency);
    }

    /** Monotonic generation — useful for ignoring superseded warm completions. */
    get generation(): number {
        return this._generation;
    }

    static normalizeKey(filePath: string): string {
        return path.normalize(path.resolve(filePath));
    }

    private epochOf(key: string): number {
        return this.keyEpoch.get(key) ?? 0;
    }

    private bumpKeyEpoch(key: string): void {
        this.keyEpoch.set(key, this.epochOf(key) + 1);
    }

    /** Snapshot of cached data for overlay reuse (cloned; resolved paths as keys). */
    snapshot(): Map<string, PlotFileData> {
        const out = new Map<string, PlotFileData>();
        for (const [key, entry] of this.entries) {
            out.set(key, clonePlotFileData(entry.data));
        }
        return out;
    }

    getIfFresh(filePath: string): PlotFileData | undefined {
        const key = DashboardParseCache.normalizeKey(filePath);
        let st: fs.Stats;
        try {
            st = fs.statSync(filePath);
        } catch {
            return undefined;
        }
        const hit = this.entries.get(key);
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
            return hit.data;
        }
        return undefined;
    }

    /**
     * Return a cached ExprTable for a fresh parse entry, building it once via `build`.
     * Column arrays are shared with the cached {@link PlotFileData} (no per-eval copies).
     */
    getOrCreateExprTable(
        filePath: string,
        data: PlotFileData,
        build: (filePath: string, data: PlotFileData) => ExprTable
    ): ExprTable {
        const key = DashboardParseCache.normalizeKey(filePath);
        const entry = this.entries.get(key);
        const rowCount = plotFileRowCount(data);
        if (
            entry &&
            entry.data === data &&
            entry.exprTable &&
            entry.exprTable.rowCount === rowCount
        ) {
            return entry.exprTable;
        }
        const table = build(filePath, data);
        if (entry && entry.data === data) {
            entry.exprTable = table;
        }
        return table;
    }

    /**
     * Return cached data when fresh; otherwise run `parse` under the concurrency pool.
     * Concurrent callers for the same path share one in-flight promise (same mtime/size).
     */
    async getOrParse(
        filePath: string,
        parse: (filePath: string) => Promise<PlotFileData>
    ): Promise<PlotFileData> {
        const key = DashboardParseCache.normalizeKey(filePath);
        const fresh = this.getIfFresh(filePath);
        if (fresh) {
            this.stats.hits++;
            return fresh;
        }

        let st: fs.Stats;
        try {
            st = fs.statSync(filePath);
        } catch (err) {
            throw err;
        }

        const pending = this.inflight.get(key);
        if (pending && pending.mtimeMs === st.mtimeMs && pending.size === st.size) {
            this.stats.hits++;
            return pending.promise;
        }
        if (pending) {
            // File changed while a parse was in flight — stop sharing it; old task will not commit.
            this.inflight.delete(key);
            this.bumpKeyEpoch(key);
        }

        this.stats.misses++;
        const startGeneration = this._generation;
        const startEpoch = this.epochOf(key);
        const startMtime = st.mtimeMs;
        const startSize = st.size;

        const promise = this.pool
            .run(async () => {
                // Re-check after waiting in the pool — another warm may have filled the cache.
                if (this._generation === startGeneration && this.epochOf(key) === startEpoch) {
                    const again = this.entries.get(key);
                    if (again && again.mtimeMs === startMtime && again.size === startSize) {
                        return again.data;
                    }
                }
                this.stats.parses++;
                const data = await parse(filePath);
                let stAfter = st;
                try {
                    stAfter = fs.statSync(filePath);
                } catch {
                    // keep prior stat
                }
                // Refuse to commit after clear/invalidate or if another parse superseded this key.
                if (this._generation === startGeneration && this.epochOf(key) === startEpoch) {
                    this.entries.set(key, {
                        mtimeMs: stAfter.mtimeMs,
                        size: stAfter.size,
                        data
                    });
                }
                return data;
            })
            .then(async (data) => {
                // Even if we did not commit, awaiters must not observe superseded bytes when a
                // newer parse already filled the cache (or can be started outside the pool).
                if (this._generation === startGeneration && this.epochOf(key) === startEpoch) {
                    return data;
                }
                const fresh = this.getIfFresh(filePath);
                if (fresh) {
                    return fresh;
                }
                return this.getOrParse(filePath, parse);
            })
            .finally(() => {
                const cur = this.inflight.get(key);
                if (cur && cur.promise === promise) {
                    this.inflight.delete(key);
                }
            });

        this.inflight.set(key, { promise, mtimeMs: startMtime, size: startSize });
        return promise;
    }

    /** Drop one file (or all entries when omitted). Abandons in-flight sharing for that path. */
    invalidate(filePath?: string): void {
        if (filePath === undefined) {
            this.clear();
            return;
        }
        const key = DashboardParseCache.normalizeKey(filePath);
        this.entries.delete(key);
        this.inflight.delete(key);
        this.bumpKeyEpoch(key);
    }

    clear(): void {
        this._generation++;
        this.entries.clear();
        this.inflight.clear();
        this.keyEpoch.clear();
    }

    get size(): number {
        return this.entries.size;
    }
}
