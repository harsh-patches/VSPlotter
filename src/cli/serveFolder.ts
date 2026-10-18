/**
 * `vsplotter serve` — stdlib HTTP server for an emitted grid folder.
 * Static files plus GET /vsp/meta, POST /vsp/plot, and POST /vsp/viewport
 * (lazy plot zoom: CSV offset index, else plot-series chunks).
 */
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { extractLazyPlotFileData, openLazyIndex } from '../lazyGridHost';
import {
    chunkXReader,
    coarseFromJson,
    indexXReader,
    lazyIndexIsStale,
    manifestMatchesIndex,
    openCsvIndex,
    readPlotSeriesHome,
    readPlotSeriesManifest,
    readPlotWindowAsync,
    readPlotWindowFromChunks,
    refineRangeToXWindow,
    rowRangeForXWindow,
    streamPlotEnvelopeAsync,
    subplotDataFor,
    type PlotSeriesManifest
} from '../lazyPlotHost';
import type { CsvRowIndex } from '../csvRowIndex';
import { cliInfoLog, createCliCountProgressReporter, formatCliSizeSuffix } from './cliLog';
import type { LazyGridState } from '../panelRegistry';
import { applyPlotPointBudget, parseDecimationMode } from '../plotDecimate';
import {
    plotFileColumn,
    plotFileRowCount,
    UserSettings,
    type GridUserOptions,
    type PlotFileData,
    type RowItems
} from '../vsplotter';

export type ServeFolderOptions = {
    dir: string;
    port?: number;
    host?: string;
};

export type ServeFolderHandle = {
    url: string;
    port: number;
    host: string;
    close: () => Promise<void>;
};

export type ServePlotMeta = {
    ok: true;
    plot: boolean;
    /** Lazy plot folder can refine zoom via POST /vsp/viewport. */
    viewport?: boolean;
    source: 'csv' | 'chunks' | null;
    filename?: string;
};

export type ServePlotResponse = {
    filteredData: PlotFileData;
    omitted: string[];
    totalPoints: number;
    drawnPoints: number;
    downsampled: boolean;
};

type GridInfoSidecar = {
    filename?: string;
    csvDelimiter?: string;
    rowCount?: number;
    data?: {
        headers?: string[];
        columnTypes?: PlotFileData['columnTypes'];
    };
    userOptions?: GridUserOptions;
    lazyGrid?: {
        enabled?: boolean;
        sourcePath?: string;
        chunkBase?: string;
        chunkSize?: number;
        totalRows?: number;
        blockSize?: number;
    };
};

const CONTENT_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.csv': 'text/csv; charset=utf-8'
};

const MAX_JSON_BODY_BYTES = 1_000_000;
const DEFAULT_PORT = 7788;
const DEFAULT_HOST = '127.0.0.1';

export function parseServePort(raw: string | undefined, fallback = DEFAULT_PORT): number {
    if (raw === undefined) {
        return fallback;
    }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 65535) {
        throw new Error(`Invalid --port "${raw}" (expected 0–65535)\n`);
    }
    return n;
}

export function parseServeHost(raw: string | undefined): string {
    const h = (raw ?? DEFAULT_HOST).trim();
    if (!h) {
        throw new Error('Invalid --host (empty)\n');
    }
    return h;
}

function isPathInsideRoot(root: string, candidate: string): boolean {
    const rel = path.relative(root, candidate);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    const json = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    });
    res.end(json);
}

function readJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let exceeded = false;
        req.on('data', (chunk: Buffer | string) => {
            if (exceeded) {
                return;
            }
            const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
            size += buf.length;
            if (size > maxBytes) {
                exceeded = true;
                req.destroy();
                reject(new Error('JSON body exceeds 1 MB'));
                return;
            }
            chunks.push(buf);
        });
        req.on('end', () => {
            if (exceeded) {
                return;
            }
            const raw = Buffer.concat(chunks).toString('utf8');
            if (!raw.trim()) {
                resolve({});
                return;
            }
            try {
                resolve(JSON.parse(raw));
            } catch {
                reject(new Error('Invalid JSON body'));
            }
        });
        req.on('error', reject);
    });
}

function loadGridInfo(dir: string): GridInfoSidecar | undefined {
    const p = path.join(dir, 'grid-info.json');
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
        return undefined;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as unknown;
        return parsed && typeof parsed === 'object' ? (parsed as GridInfoSidecar) : undefined;
    } catch {
        return undefined;
    }
}

function listChunkFiles(dir: string): string[] {
    const chunkDir = path.join(dir, 'grid-chunks');
    if (!fs.existsSync(chunkDir) || !fs.statSync(chunkDir).isDirectory()) {
        return [];
    }
    return fs
        .readdirSync(chunkDir)
        .filter(name => /^\d+\.json$/.test(name))
        .sort()
        .map(name => path.join(chunkDir, name));
}

function existingFile(candidate: string | undefined): string | undefined {
    if (!candidate || typeof candidate !== 'string') {
        return undefined;
    }
    const abs = path.resolve(candidate);
    try {
        return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : undefined;
    } catch {
        return undefined;
    }
}

function toFiniteNumber(v: unknown): number | null {
    if (typeof v === 'number' && Number.isFinite(v)) {
        return v;
    }
    if (v === null || v === undefined || v === '') {
        return null;
    }
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

function alignedFromPlotFile(data: PlotFileData, x: string, y: string[]): (number | null)[][] {
    const n = plotFileRowCount(data);
    const xCol = plotFileColumn(data, x);
    const series: (number | null)[][] = [new Array(n)];
    for (let i = 0; i < n; i++) {
        series[0][i] = toFiniteNumber(xCol[i]);
    }
    for (const col of y) {
        const src = plotFileColumn(data, col);
        const out: (number | null)[] = new Array(n);
        for (let i = 0; i < n; i++) {
            out[i] = toFiniteNumber(src[i]);
        }
        series.push(out);
    }
    return series;
}

function projectRowData(data: PlotFileData, headers: string[], indices?: number[]): RowItems[] {
    const total = plotFileRowCount(data);
    const idx = indices ?? Array.from({ length: total }, (_, i) => i);
    const rows: RowItems[] = new Array(idx.length);
    for (let i = 0; i < idx.length; i++) {
        const src = idx[i];
        const row: RowItems = {};
        for (const h of headers) {
            const col = plotFileColumn(data, h);
            const v = col[src];
            row[h] = v === undefined ? null : v;
        }
        rows[i] = row;
    }
    return rows;
}

function extractFromChunks(
    dir: string,
    x: string,
    yKeep: string[],
    headers: string[],
    columnTypes?: PlotFileData['columnTypes']
): PlotFileData {
    const files = listChunkFiles(dir);
    if (files.length === 0) {
        throw new Error('No grid-chunks/ to plot from');
    }
    const plotCols = [x, ...yKeep];
    const cols: Record<string, (string | number | null)[]> = {};
    for (const h of plotCols) {
        cols[h] = [];
    }
    for (const file of files) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
        if (!Array.isArray(raw)) {
            continue;
        }
        for (const item of raw) {
            if (!item || typeof item !== 'object') {
                continue;
            }
            const row = item as RowItems;
            for (const h of plotCols) {
                const v = row[h];
                cols[h].push(v === undefined ? null : v);
            }
        }
    }
    const types: NonNullable<PlotFileData['columnTypes']> = {};
    if (columnTypes) {
        for (const h of plotCols) {
            const t = columnTypes[h];
            if (t) {
                types[h] = t;
            }
        }
    }
    return {
        headers: plotCols.filter(h => headers.includes(h) || plotCols.includes(h)),
        rowData: [],
        columnTypes: Object.keys(types).length ? types : undefined,
        cols
    };
}

function waitForInterrupt(): Promise<void> {
    return new Promise(resolve => {
        const stop = () => {
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
            resolve();
        };
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
    });
}

/**
 * Bind an emitted grid (or other CLI) folder. Caller must close().
 */
export function startServeFolder(opts: ServeFolderOptions): Promise<ServeFolderHandle> {
    const root = path.resolve(opts.dir);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        return Promise.reject(new Error(`Directory not found: ${root}`));
    }
    const indexHtml = path.join(root, 'index.html');
    if (!fs.existsSync(indexHtml) || !fs.statSync(indexHtml).isFile()) {
        return Promise.reject(new Error(`Not a VSPlotter emit folder (missing index.html): ${root}`));
    }

    const info = loadGridInfo(root);
    const userSettings = new UserSettings();
    const csvPath =
        existingFile(info?.lazyGrid?.sourcePath) || existingFile(info?.filename);
    let lazy: LazyGridState | undefined;
    let source: ServePlotMeta['source'] = null;
    if (csvPath) {
        cliInfoLog(
            'serve',
            `opening CSV index ${path.basename(csvPath)}${formatCliSizeSuffix(csvPath)}…`
        );
        try {
            lazy = openLazyIndex(
                csvPath,
                userSettings,
                undefined,
                info?.csvDelimiter
            );
            source = 'csv';
            cliInfoLog(
                'serve',
                `indexed ${lazy.index.rowCount.toLocaleString()} rows (Plot Selected from CSV)`
            );
        } catch {
            lazy = undefined;
            source = listChunkFiles(root).length > 0 ? 'chunks' : null;
            if (source === 'chunks') {
                cliInfoLog('serve', 'CSV index failed; Plot Selected will use grid-chunks/');
            }
        }
    } else if (listChunkFiles(root).length > 0) {
        source = 'chunks';
        cliInfoLog('serve', 'Plot Selected from grid-chunks/ (source CSV not found)');
    }

    const physicalHeaders = new Set<string>(
        Array.isArray(info?.data?.headers) ? info!.data!.headers! : lazy?.index.headers ?? []
    );
    const userOptions = info?.userOptions;
    const maxPoints = userSettings.plotMaxRenderPoints ?? 100000;
    const decimMode = parseDecimationMode(userSettings.decimationMode);
    type SeriesEntry = {
        dir: string;
        manifest: PlotSeriesManifest;
        index?: CsvRowIndex;
        /** Full-range answer, computed once ("home" and covering zooms). */
        home?: { data: (number | null)[][]; drawn: number };
    };
    const plotSeriesDirs = new Map<string, SeriesEntry>();
    const dropIndex = (entry: SeriesEntry, rel: string, why: string) => {
        try {
            entry.index?.close();
        } catch {
            /* already closed */
        }
        entry.index = undefined;
        entry.home = undefined;
        cliInfoLog('serve', `${rel}: ${why}; zoom reads ${rel}/ chunks`);
    };
    const registerPlotSeries = (rel: string) => {
        const dir = path.resolve(root, rel);
        if (!dir.startsWith(root)) {
            return;
        }
        const manifest = readPlotSeriesManifest(dir);
        if (!manifest) {
            return;
        }
        const key = rel.replace(/\\/g, '/');
        const entry: SeriesEntry = { dir, manifest };
        plotSeriesDirs.set(key, entry);
        if (!manifest.sourcePath || !fs.existsSync(manifest.sourcePath)) {
            cliInfoLog('serve', `plot viewport will use ${rel}/ chunks`);
            return;
        }
        try {
            entry.index = openCsvIndex(manifest.sourcePath);
        } catch {
            cliInfoLog('serve', `plot viewport will use ${rel}/ chunks`);
            return;
        }
        if (!manifestMatchesIndex(manifest, entry.index)) {
            dropIndex(entry, key, `${path.basename(manifest.sourcePath)} changed since the folder was written`);
            return;
        }
        cliInfoLog(
            'serve',
            `plot viewport indexed ${entry.index.rowCount.toLocaleString()} rows from ` +
            path.basename(manifest.sourcePath)
        );
    };
    registerPlotSeries('plot-series');
    const dashSeriesRoot = path.join(root, 'plot-series');
    if (fs.existsSync(dashSeriesRoot)) {
        for (const name of fs.readdirSync(dashSeriesRoot)) {
            const child = path.join(dashSeriesRoot, name);
            if (fs.existsSync(path.join(child, 'manifest.json'))) {
                registerPlotSeries(path.posix.join('plot-series', name));
            }
        }
    }
    let plotQueue: Promise<void> = Promise.resolve();

    const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
        const run = plotQueue.then(fn, fn);
        plotQueue = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    };

    const meta: ServePlotMeta = {
        ok: true,
        plot: source !== null || plotSeriesDirs.size > 0,
        viewport: plotSeriesDirs.size > 0,
        source,
        filename: csvPath
            ? path.basename(csvPath)
            : typeof info?.filename === 'string'
                ? path.basename(info.filename)
                : undefined
    };

    const handlePlot = async (body: unknown): Promise<ServePlotResponse> => {
        if (!source) {
            throw new Error(
                'This folder has no plot source (original CSV missing and no grid-chunks/).'
            );
        }
        if (!body || typeof body !== 'object') {
            throw new Error('Plot body must be a JSON object');
        }
        const req = body as { x?: unknown; y?: unknown };
        const x = typeof req.x === 'string' ? req.x : '';
        const y = Array.isArray(req.y)
            ? req.y.filter((c): c is string => typeof c === 'string' && c.length > 0)
            : [];
        if (!x || y.length === 0) {
            const err = new Error('Plot requires JSON { x, y[] }');
            (err as Error & { status?: number }).status = 400;
            throw err;
        }

        cliInfoLog(
            'serve',
            `reading plot columns (${x} vs ${y.join(', ')})…`
        );
        let extracted: { data: PlotFileData; omitted: string[] };
        if (source === 'csv' && lazy) {
            let progress: ReturnType<typeof createCliCountProgressReporter> | undefined;
            extracted = await extractLazyPlotFileData(lazy, {
                x,
                y,
                userOptions,
                onProgress: (done, total) => {
                    if (!progress) {
                        progress = createCliCountProgressReporter(
                            'serve',
                            (d, t, pct) =>
                                `reading columns: ${pct}% (${d.toLocaleString()}/${t.toLocaleString()} rows)`,
                            total
                        );
                    }
                    progress.update(done);
                }
            });
            progress?.finish();
        } else {
            cliInfoLog('serve', 'reading grid-chunks…');
            const headers =
                info?.data?.headers && info.data.headers.length
                    ? info.data.headers
                    : Array.from(physicalHeaders);
            const physical = new Set(headers);
            const omitted = [x, ...y].filter(c => !physical.has(c));
            if (!physical.has(x)) {
                const err = new Error(
                    `Cannot plot X column "${x}" from grid-chunks (it is not in the source file). ` +
                    'Computed formula columns are not evaluated in sidecar mode.'
                );
                (err as Error & { status?: number }).status = 400;
                throw err;
            }
            const yKeep = y.filter(c => physical.has(c));
            if (yKeep.length === 0) {
                const err = new Error(
                    'Cannot plot from grid-chunks: none of the selected Y columns exist in the source file. ' +
                    'Computed formula columns are not evaluated in sidecar mode.'
                );
                (err as Error & { status?: number }).status = 400;
                throw err;
            }
            extracted = {
                data: extractFromChunks(root, x, yKeep, headers, info?.data?.columnTypes),
                omitted
            };
        }

        const yKeep = extracted.data.headers.filter(h => h !== x);
        const aligned = alignedFromPlotFile(extracted.data, x, yKeep);
        cliInfoLog('serve', 'applying point budget…');
        const budgeted = applyPlotPointBudget({ data: aligned }, maxPoints, decimMode);
        const rowData = projectRowData(extracted.data, extracted.data.headers, budgeted.indices);
        cliInfoLog(
            'serve',
            `plot ready: ${budgeted.drawnPoints.toLocaleString()} of ` +
            `${budgeted.totalPoints.toLocaleString()} points` +
            (budgeted.downsampled ? ' (minmax)' : '')
        );
        return {
            filteredData: {
                headers: extracted.data.headers.slice(),
                rowData,
                columnTypes: extracted.data.columnTypes
            },
            omitted: extracted.omitted,
            totalPoints: budgeted.totalPoints,
            drawnPoints: budgeted.drawnPoints,
            downsampled: budgeted.downsampled
        };
    };

    const serveStatic = (reqUrl: string, res: http.ServerResponse): void => {
        const rel = decodeURIComponent((reqUrl || '/').split('?')[0]);
        const filePath = path.resolve(root, rel === '/' ? 'index.html' : rel.replace(/^\//, ''));
        if (
            !isPathInsideRoot(root, filePath) ||
            !fs.existsSync(filePath) ||
            fs.statSync(filePath).isDirectory()
        ) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('missing');
            return;
        }
        const ext = path.extname(filePath);
        res.writeHead(200, { 'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
    };

    const handleViewport = async (body: unknown): Promise<Record<string, unknown>> => {
        if (!body || typeof body !== 'object') {
            throw new Error('Viewport body must be a JSON object');
        }
        const req = body as { xmin?: unknown; xmax?: unknown; seriesDir?: unknown };
        const xmin = Number(req.xmin);
        const xmax = Number(req.xmax);
        if (!Number.isFinite(xmin) || !Number.isFinite(xmax)) {
            throw new Error('Viewport xmin and xmax must be numbers');
        }
        const rel = typeof req.seriesDir === 'string' && req.seriesDir.length
            ? req.seriesDir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
            : 'plot-series';
        const entry = plotSeriesDirs.get(rel);
        if (!entry) {
            throw new Error(`No lazy plot series at ${rel}`);
        }
        if (entry.index && lazyIndexIsStale(entry.index)) {
            dropIndex(entry, rel, `${path.basename(entry.manifest.sourcePath)} changed on disk`);
        }
        const { manifest, dir } = entry;
        const budget = manifest.maxPoints && manifest.maxPoints > 0 ? manifest.maxPoints : maxPoints;
        const mode = manifest.mode ?? decimMode;
        const columns = { x: manifest.x, y: manifest.y, xAxis: manifest.xAxis };
        const coarse = coarseFromJson(manifest.coarse);
        const coarseRange = rowRangeForXWindow(coarse, manifest.rowCount, xmin, xmax, manifest.monotonic);
        const whole = coarseRange.start === 0 && coarseRange.end >= manifest.rowCount;
        const lo = Math.min(xmin, xmax);
        const hi = Math.max(xmin, xmax);
        const covers = lo <= manifest.xMin && hi >= manifest.xMax;
        let data: (number | null)[][];
        let drawn: number;
        if (whole || covers) {
            if (!entry.home) {
                // Written at emit time from the same pass as the chunks: no scan needed.
                const stored = readPlotSeriesHome(dir);
                if (stored) {
                    entry.home = { data: stored, drawn: stored[0]?.length ?? 0 };
                }
            }
            if (!entry.home) {
                const full = { start: 0, end: manifest.rowCount };
                const res = entry.index
                    ? (await streamPlotEnvelopeAsync(entry.index, columns, budget, mode)).envelope
                    : readPlotWindowFromChunks(dir, manifest, full, budget, mode).envelope;
                entry.home = { data: res.data, drawn: res.drawnPoints };
            }
            data = entry.home.data;
            drawn = entry.home.drawn;
        } else if (entry.index) {
            const range = manifest.monotonic
                ? refineRangeToXWindow(indexXReader(entry.index, columns), coarseRange, lo, hi, coarse.stride)
                : coarseRange;
            const win = await readPlotWindowAsync(entry.index, columns, range, budget, mode);
            data = win.data;
            drawn = win.drawnPoints;
        } else {
            const range = manifest.monotonic
                ? refineRangeToXWindow(chunkXReader(dir, manifest), coarseRange, lo, hi, coarse.stride)
                : coarseRange;
            const win = readPlotWindowFromChunks(dir, manifest, range, budget, mode).envelope;
            data = win.data;
            drawn = win.drawnPoints;
        }
        const subplots = subplotDataFor(manifest, data);
        return {
            data,
            ...(subplots ? { subplots } : {}),
            drawnPoints: drawn,
            totalPoints: manifest.rowCount,
            downsampled: drawn < manifest.rowCount,
            fullRange: whole || covers
        };
    };

    const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const method = (req.method || 'GET').toUpperCase();

        if (url.pathname === '/vsp/meta') {
            if (method !== 'GET' && method !== 'HEAD') {
                sendJson(res, 405, { error: 'GET /vsp/meta' });
                return;
            }
            sendJson(res, 200, meta);
            return;
        }

        if (url.pathname === '/vsp/plot') {
            if (method !== 'POST') {
                sendJson(res, 405, { error: 'POST /vsp/plot' });
                return;
            }
            let body: unknown;
            try {
                body = await readJsonBody(req, MAX_JSON_BODY_BYTES);
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                const status = msg.includes('1 MB') ? 413 : 400;
                sendJson(res, status, { error: msg });
                return;
            }
            try {
                const result = await enqueue(() => handlePlot(body));
                sendJson(res, 200, result);
            } catch (err) {
                const status = (err as Error & { status?: number }).status ?? 400;
                sendJson(res, status, {
                    error: err instanceof Error ? err.message : String(err)
                });
            }
            return;
        }

        if (url.pathname === '/vsp/viewport') {
            if (method !== 'POST') {
                sendJson(res, 405, { error: 'POST /vsp/viewport' });
                return;
            }
            let body: unknown;
            try {
                body = await readJsonBody(req, MAX_JSON_BODY_BYTES);
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                const status = msg.includes('1 MB') ? 413 : 400;
                sendJson(res, status, { error: msg });
                return;
            }
            try {
                const result = await enqueue(() => handleViewport(body));
                sendJson(res, 200, result);
            } catch (err) {
                const status = (err as Error & { status?: number }).status ?? 400;
                sendJson(res, status, {
                    error: err instanceof Error ? err.message : String(err)
                });
            }
            return;
        }

        if (method !== 'GET' && method !== 'HEAD') {
            res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('method not allowed');
            return;
        }
        serveStatic(url.pathname, res);
    };

    const port = opts.port ?? DEFAULT_PORT;
    const host = parseServeHost(opts.host);

    return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
            void handleRequest(req, res).catch(err => {
                if (!res.headersSent) {
                    sendJson(res, 500, {
                        error: err instanceof Error ? err.message : String(err)
                    });
                }
            });
        });
        server.once('error', reject);
        server.listen(port, host, () => {
            const addr = server.address();
            if (!addr || typeof addr === 'string') {
                reject(new Error('Failed to bind vsplotter serve'));
                return;
            }
            const boundPort = addr.port;
            const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
            resolve({
                url: `http://${displayHost}:${boundPort}/`,
                port: boundPort,
                host,
                close: () =>
                    new Promise((resClose, rejClose) => {
                        try {
                            lazy?.index.close();
                        } catch {
                            /* already closed */
                        }
                        for (const entry of plotSeriesDirs.values()) {
                            try {
                                entry.index?.close();
                            } catch {
                                /* already closed */
                            }
                        }
                        const anyServer = server as http.Server & {
                            closeAllConnections?: () => void;
                        };
                        if (typeof anyServer.closeAllConnections === 'function') {
                            anyServer.closeAllConnections();
                        }
                        server.close(err => (err ? rejClose(err) : resClose()));
                    })
            });
        });
    });
}

/** Print the URL and block until SIGINT/SIGTERM. */
export async function runServeFolder(opts: ServeFolderOptions): Promise<void> {
    const handle = await startServeFolder(opts);
    const displayHost =
        handle.host === '0.0.0.0' || handle.host === '::' ? '127.0.0.1' : handle.host;
    console.log(`http://${displayHost}:${handle.port}/`);
    console.log('Ctrl-C to stop.');
    await waitForInterrupt();
    await handle.close();
}
