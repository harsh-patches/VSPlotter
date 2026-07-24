import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { serveStaticDir } from './localStaticServer';

const PATH_CANDIDATES = [
    'google-chrome-stable',
    'google-chrome',
    'chromium',
    'chromium-browser',
    'chrome',
    'msedge',
    'microsoft-edge'
];

function commonInstallPaths(): string[] {
    if (process.platform === 'darwin') {
        return [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
        ];
    }
    if (process.platform === 'win32') {
        const local = process.env.LOCALAPPDATA || '';
        const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files';
        const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
        return [
            path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
        ];
    }
    return [
        '/usr/bin/google-chrome-stable',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/snap/bin/chromium',
        '/usr/bin/microsoft-edge',
        '/usr/bin/microsoft-edge-stable'
    ];
}

function isExecutableFile(p: string): boolean {
    try {
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
            return false;
        }
        fs.accessSync(p, fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

function findOnPath(name: string): string | undefined {
    const pathEnv = process.env.PATH || '';
    const sep = process.platform === 'win32' ? ';' : ':';
    const exts =
        process.platform === 'win32'
            ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')
            : [''];
    for (const dir of pathEnv.split(sep)) {
        if (!dir) {
            continue;
        }
        for (const ext of exts) {
            const candidate = path.join(
                dir,
                name + (ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? ext : '')
            );
            if (isExecutableFile(candidate)) {
                return candidate;
            }
            if (!ext && isExecutableFile(path.join(dir, name))) {
                return path.join(dir, name);
            }
        }
    }
    return undefined;
}

function playwrightChromeCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
    const home = env.HOME || env.USERPROFILE || '';
    if (!home) {
        return [];
    }
    const roots = [
        path.join(home, '.cache', 'ms-playwright'),
        path.join(home, 'Library', 'Caches', 'ms-playwright'),
        path.join(home, 'AppData', 'Local', 'ms-playwright')
    ];
    const out: string[] = [];
    for (const root of roots) {
        if (!fs.existsSync(root)) {
            continue;
        }
        let entries: string[] = [];
        try {
            entries = fs.readdirSync(root).filter(n => n.startsWith('chromium'));
        } catch {
            continue;
        }
        for (const ent of entries) {
            const candidates = [
                path.join(root, ent, 'chrome-linux', 'chrome'),
                path.join(root, ent, 'chrome-mac', 'Chromium'),
                path.join(root, ent, 'chrome-mac-arm64', 'Chromium'),
                path.join(root, ent, 'chrome-win', 'chrome.exe'),
                path.join(root, ent, 'chrome-win64', 'chrome.exe')
            ];
            for (const c of candidates) {
                if (isExecutableFile(c)) {
                    out.push(c);
                }
            }
        }
    }
    return out;
}

/**
 * Resolve a Chrome / Chromium / Edge binary for headless Print → PDF.
 * Honors VSPLOTTER_CHROME then CHROME_PATH, then PATH names, common install paths,
 * and a local Playwright Chromium cache when present.
 */
export function resolveChromeExecutable(
    env: NodeJS.ProcessEnv = process.env
): string | undefined {
    const override = env.VSPLOTTER_CHROME || env.CHROME_PATH;
    if (override && override.trim()) {
        const abs = path.resolve(override.trim());
        if (fs.existsSync(abs)) {
            return abs;
        }
        return undefined;
    }

    for (const name of PATH_CANDIDATES) {
        const found = findOnPath(name);
        if (found) {
            return found;
        }
    }

    for (const p of commonInstallPaths()) {
        if (isExecutableFile(p)) {
            return p;
        }
    }

    const pw = playwrightChromeCandidates(env);
    if (pw.length) {
        return pw[0];
    }
    return undefined;
}

export type PdfTheme = 'light' | 'dark';
export type PdfMode = 'live' | 'static';

export type PrintHtmlPdfOptions = {
    htmlDir: string;
    pdfPath: string;
    /** Max ms to wait for the browser process (default 120s). */
    timeoutMs?: number;
    /** Override browser binary (tests / tooling). */
    chromePath?: string;
    /** Virtual time budget ms for CLI fallback print (default 15000). */
    virtualTimeBudgetMs?: number;
    /** Print theme (default light). Dark uses dashboard-print-dark.css via query + body class. */
    theme?: PdfTheme;
    /** live = hydrate then print; static = flatten charts to images first (dashboards). */
    mode?: PdfMode;
    landscape?: boolean;
    /** Paper width inches (default letter 8.5). */
    paperWidthIn?: number;
    /** Paper height inches (default letter 11). */
    paperHeightIn?: number;
    /** Uniform margin inches (default 0.4). */
    marginIn?: number;
    /** Extra query params appended to index.html. */
    extraQuery?: Record<string, string>;
};

/** @deprecated Use PrintHtmlPdfOptions — kept for existing call sites. */
export type PrintDashboardPdfOptions = PrintHtmlPdfOptions;

function buildPrintUrl(baseUrl: string, opts: PrintHtmlPdfOptions): string {
    const u = new URL(baseUrl);
    u.searchParams.set('vsp-pdf', '1');
    u.searchParams.set('vsp-pdf-theme', opts.theme || 'light');
    u.searchParams.set('vsp-pdf-mode', opts.mode || 'live');
    if (opts.extraQuery) {
        for (const [k, v] of Object.entries(opts.extraQuery)) {
            u.searchParams.set(k, v);
        }
    }
    return u.toString();
}

function runChromePrint(opts: {
    chrome: string;
    url: string;
    pdfAbs: string;
    headlessArg: string;
    virtualTimeBudgetMs: number;
    timeoutMs: number;
}): Promise<{ code: number | null; stderr: string; stdout: string }> {
    const args = [
        opts.headlessArg,
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--no-pdf-header-footer',
        '--lang=en-US',
        `--virtual-time-budget=${opts.virtualTimeBudgetMs}`,
        `--print-to-pdf=${opts.pdfAbs}`,
        opts.url
    ];

    return new Promise((resolve, reject) => {
        const child = spawn(opts.chrome, args, {
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let stdout = '';
        let stderr = '';
        child.stdout?.on('data', (d: Buffer) => {
            stdout += d.toString();
        });
        child.stderr?.on('data', (d: Buffer) => {
            stderr += d.toString();
        });

        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error(`Chrome print timed out after ${opts.timeoutMs}ms`));
        }, opts.timeoutMs);

        child.on('error', err => {
            clearTimeout(timer);
            reject(err);
        });
        child.on('close', code => {
            clearTimeout(timer);
            resolve({ code, stderr, stdout });
        });
    });
}

type CdpClient = {
    send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
    close: () => void;
};

async function httpGetJson<T>(url: string): Promise<T> {
    return new Promise((resolve, reject) => {
        http
            .get(url, res => {
                let body = '';
                res.on('data', c => {
                    body += c;
                });
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(body) as T);
                    } catch (err) {
                        reject(err);
                    }
                });
            })
            .on('error', reject);
    });
}

function connectCdp(wsUrl: string): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
        const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
        if (!WS) {
            reject(new Error('WebSocket is not available in this Node runtime'));
            return;
        }
        const ws = new WS(wsUrl);
        let nextId = 1;
        const pending = new Map<
            number,
            { resolve: (v: unknown) => void; reject: (e: Error) => void }
        >();
        let opened = false;

        const timer = setTimeout(() => {
            if (!opened) {
                try {
                    ws.close();
                } catch {
                    /* ignore */
                }
                reject(new Error('CDP WebSocket connect timed out'));
            }
        }, 15000);

        ws.addEventListener('open', () => {
            opened = true;
            clearTimeout(timer);
            resolve({
                send(method, params) {
                    const id = nextId++;
                    return new Promise((res, rej) => {
                        pending.set(id, { resolve: res, reject: rej });
                        ws.send(JSON.stringify({ id, method, params: params || {} }));
                    });
                },
                close() {
                    try {
                        ws.close();
                    } catch {
                        /* ignore */
                    }
                }
            });
        });
        ws.addEventListener('message', ev => {
            try {
                const msg = JSON.parse(String(ev.data)) as {
                    id?: number;
                    result?: unknown;
                    error?: { message?: string };
                };
                if (msg.id === undefined || msg.id === null) {
                    return;
                }
                const p = pending.get(msg.id);
                if (!p) {
                    return;
                }
                pending.delete(msg.id);
                if (msg.error) {
                    p.reject(new Error(msg.error.message || 'CDP error'));
                } else {
                    p.resolve(msg.result);
                }
            } catch {
                /* ignore malformed */
            }
        });
        ws.addEventListener('error', () => {
            if (!opened) {
                clearTimeout(timer);
                reject(new Error('CDP WebSocket error'));
            }
        });
    });
}

function spawnChromeCdp(
    chrome: string,
    userDataDir: string,
    port: number
): ChildProcess {
    const args = [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${userDataDir}`,
        '--lang=en-US',
        'about:blank'
    ];
    return spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'] });
}

async function waitForDebugPort(port: number, timeoutMs: number): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            await httpGetJson(`http://127.0.0.1:${port}/json/version`);
            return;
        } catch {
            await new Promise(r => setTimeout(r, 100));
        }
    }
    throw new Error(`Chrome DevTools port ${port} did not become ready`);
}

async function findFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const s = http.createServer();
        s.listen(0, '127.0.0.1', () => {
            const addr = s.address();
            if (!addr || typeof addr === 'string') {
                s.close();
                reject(new Error('Failed to allocate debug port'));
                return;
            }
            const port = addr.port;
            s.close(() => resolve(port));
        });
        s.on('error', reject);
    });
}

async function printViaCdp(opts: {
    chrome: string;
    url: string;
    pdfAbs: string;
    timeoutMs: number;
    theme: PdfTheme;
    landscape: boolean;
    paperWidthIn: number;
    paperHeightIn: number;
    marginIn: number;
}): Promise<void> {
    const port = await findFreePort();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-pdf-'));
    const child = spawnChromeCdp(opts.chrome, userDataDir, port);
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
        stderr += d.toString();
    });

    const kill = () => {
        try {
            child.kill('SIGKILL');
        } catch {
            /* ignore */
        }
        try {
            fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
            /* ignore */
        }
    };

    try {
        await waitForDebugPort(port, 20000);
        const targets = await httpGetJson<Array<{ webSocketDebuggerUrl?: string; type?: string }>>(
            `http://127.0.0.1:${port}/json/list`
        );
        const page =
            targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl) ||
            targets.find(t => t.webSocketDebuggerUrl);
        if (!page?.webSocketDebuggerUrl) {
            throw new Error('No CDP page target available');
        }
        const cdp = await connectCdp(page.webSocketDebuggerUrl);
        try {
            await cdp.send('Page.enable');
            await cdp.send('Runtime.enable');
            await cdp.send('Page.navigate', { url: opts.url });
            await cdp.send('Page.setLifecycleEventsEnabled', { enabled: true });

            // Prefer print media so theme stylesheets apply; dark theme CSS is print-scoped.
            await cdp.send('Emulation.setEmulatedMedia', {
                media: 'print',
                features: [{ name: 'prefers-color-scheme', value: opts.theme === 'dark' ? 'dark' : 'light' }]
            });

            const deadline = Date.now() + opts.timeoutMs;
            let ready = false;
            while (Date.now() < deadline) {
                const ev = (await cdp.send('Runtime.evaluate', {
                    expression:
                        '!!(window.__VSPLOTTER_PDF_READY__ === true || window.__VSPLOTTER_PDF_READY__ === "1")',
                    returnByValue: true
                })) as { result?: { value?: boolean } };
                if (ev?.result?.value) {
                    ready = true;
                    break;
                }
                await new Promise(r => setTimeout(r, 150));
            }
            if (!ready) {
                // Soft-fail: still attempt print (virtual-time fallback path may have been better)
                // but surface a note in stderr for debugging.
                stderr += '\n[vsplotter] PDF ready signal timed out; printing anyway\n';
            }

            // Extra settle for fonts / layout after ready.
            await new Promise(r => setTimeout(r, 250));

            const m = String(opts.marginIn);
            const result = (await cdp.send('Page.printToPDF', {
                landscape: opts.landscape,
                displayHeaderFooter: false,
                printBackground: true,
                paperWidth: opts.paperWidthIn,
                paperHeight: opts.paperHeightIn,
                marginTop: m,
                marginBottom: m,
                marginLeft: m,
                marginRight: m,
                preferCSSPageSize: false
            })) as { data?: string };

            if (!result?.data) {
                throw new Error('Page.printToPDF returned no data');
            }
            fs.writeFileSync(opts.pdfAbs, Buffer.from(result.data, 'base64'));
        } finally {
            cdp.close();
        }
    } catch (err) {
        const detail = stderr.trim();
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`CDP PDF print failed: ${msg}${detail ? `\n${detail}` : ''}`);
    } finally {
        kill();
    }
}

/**
 * Serve an offline HTML folder and print index.html to PDF via headless Chrome.
 * Prefers CDP (readiness wait + print options); falls back to --print-to-pdf.
 */
export async function printHtmlPdf(opts: PrintHtmlPdfOptions): Promise<string> {
    const htmlDir = path.resolve(opts.htmlDir);
    const indexPath = path.join(htmlDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
        throw new Error(`Missing ${indexPath} — emit the HTML folder before --pdf`);
    }

    const pdfAbs = path.resolve(opts.pdfPath);
    fs.mkdirSync(path.dirname(pdfAbs), { recursive: true });
    if (fs.existsSync(pdfAbs)) {
        fs.unlinkSync(pdfAbs);
    }

    const chrome = opts.chromePath || resolveChromeExecutable();
    if (!chrome) {
        throw new Error(
            'No Chrome/Chromium/Edge found for --pdf. Install one, or set VSPLOTTER_CHROME / CHROME_PATH to the browser binary.'
        );
    }

    const timeoutMs = opts.timeoutMs ?? 120_000;
    const virtualTimeBudgetMs = opts.virtualTimeBudgetMs ?? 15_000;
    const theme: PdfTheme = opts.theme === 'dark' ? 'dark' : 'light';
    const mode: PdfMode = opts.mode === 'static' ? 'static' : 'live';
    const landscape = !!opts.landscape;
    const paperWidthIn = opts.paperWidthIn ?? 8.5;
    const paperHeightIn = opts.paperHeightIn ?? 11;
    const marginIn = opts.marginIn ?? 0.4;

    const server = await serveStaticDir(htmlDir);
    const url = buildPrintUrl(server.baseUrl, { ...opts, theme, mode });

    try {
        try {
            await printViaCdp({
                chrome,
                url,
                pdfAbs,
                timeoutMs,
                theme,
                landscape,
                paperWidthIn,
                paperHeightIn,
                marginIn
            });
        } catch (cdpErr) {
            // Fallback for older Chromium / environments where CDP handshake fails.
            const attempt = async (headlessArg: string) =>
                runChromePrint({
                    chrome,
                    url,
                    pdfAbs,
                    headlessArg,
                    virtualTimeBudgetMs,
                    timeoutMs
                });

            let result = await attempt('--headless=new');
            const pdfOk = () => fs.existsSync(pdfAbs) && fs.statSync(pdfAbs).size > 1024;

            if (!pdfOk()) {
                result = await attempt('--headless');
            }

            if (!pdfOk()) {
                const detail = (result.stderr || result.stdout || '').trim();
                const cdpMsg = cdpErr instanceof Error ? cdpErr.message : String(cdpErr);
                throw new Error(
                    `PDF print failed (exit ${result.code}). CDP: ${cdpMsg}${detail ? `\n${detail}` : ''}`
                );
            }
        }

        if (!fs.existsSync(pdfAbs) || fs.statSync(pdfAbs).size <= 1024) {
            throw new Error('PDF print produced an empty or missing file');
        }

        return pdfAbs;
    } finally {
        await server.close().catch(() => undefined);
    }
}

/** @deprecated Alias for {@link printHtmlPdf}. */
export async function printDashboardPdf(opts: PrintDashboardPdfOptions): Promise<string> {
    return printHtmlPdf(opts);
}
