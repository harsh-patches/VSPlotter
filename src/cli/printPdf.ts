import { spawn, type ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { URL } from 'url';
import { serveStaticDir } from './localStaticServer';
import { cliInfoLog } from './cliLog';

const PATH_CANDIDATES = [
    'google-chrome-stable',
    'google-chrome',
    'chromium',
    'chromium-browser',
    'chrome',
    'msedge',
    'microsoft-edge'
];

/** True when a PDF still contains the pre-hydration banner (latin1 scan of PDF bytes). */
function pdfLooksStuckLoading(buf: Buffer): boolean {
    return /Loading dashboard/i.test(buf.toString('latin1'));
}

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
        const st = fs.statSync(p);
        if (!st.isFile()) {
            return false;
        }
        // Root often passes access(X_OK) without +x; require an execute bit on Unix.
        if (process.platform !== 'win32' && (st.mode & 0o111) === 0) {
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
        if (isExecutableFile(abs)) {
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
    // Geometry for --print-to-pdf fallback (@page CSS). CDP uses Page.printToPDF params.
    const landscape = !!opts.landscape;
    const paperWidthIn = opts.paperWidthIn ?? 8.5;
    const paperHeightIn = opts.paperHeightIn ?? 11;
    const marginIn = opts.marginIn ?? 0.4;
    if (landscape) {
        u.searchParams.set('vsp-pdf-landscape', '1');
    }
    u.searchParams.set('vsp-pdf-paper-w', String(paperWidthIn));
    u.searchParams.set('vsp-pdf-paper-h', String(paperHeightIn));
    u.searchParams.set('vsp-pdf-margin', String(marginIn));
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

/** Encode a masked client→server WebSocket frame (CDP text + pongs must be masked). */
function encodeWsFrame(opcode: number, payload: Buffer | string = ''): Buffer {
    const data = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
    const len = data.length;
    const mask = crypto.randomBytes(4);
    let header: Buffer;
    if (len < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x80 | (opcode & 0x0f); // FIN + opcode
        header[1] = 0x80 | len; // MASK + len
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | (opcode & 0x0f);
        header[1] = 0x80 | 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | (opcode & 0x0f);
        header[1] = 0x80 | 127;
        header.writeUInt32BE(0, 2);
        header.writeUInt32BE(len, 6);
    }
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) {
        masked[i] = data[i] ^ mask[i % 4];
    }
    return Buffer.concat([header, mask, masked]);
}

function encodeWsTextFrame(payload: string): Buffer {
    return encodeWsFrame(0x1, payload);
}

/**
 * CDP WebSocket client. Prefers a dependency-free net implementation (Node 18+
 * without global WebSocket); falls back to global WebSocket when available.
 */
function connectCdp(wsUrl: string): Promise<CdpClient> {
    return connectCdpNet(wsUrl).catch(netErr => {
        const globalWs = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
        if (!globalWs) {
            return Promise.reject(netErr);
        }
        return connectCdpGlobal(globalWs, wsUrl);
    });
}

function connectCdpGlobal(
    WS: typeof WebSocket,
    wsUrl: string
): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
        const ws = new WS(wsUrl);
        let nextId = 1;
        const pending = new Map<
            number,
            { resolve: (v: unknown) => void; reject: (e: Error) => void }
        >();
        let opened = false;

        const rejectPending = (err: Error) => {
            for (const [, p] of pending) {
                p.reject(err);
            }
            pending.clear();
        };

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
                        try {
                            ws.send(JSON.stringify({ id, method, params: params || {} }));
                        } catch (err) {
                            pending.delete(id);
                            rej(err instanceof Error ? err : new Error(String(err)));
                        }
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
            const e = new Error('CDP WebSocket error');
            rejectPending(e);
            if (!opened) {
                clearTimeout(timer);
                reject(e);
            }
        });
        ws.addEventListener('close', () => {
            rejectPending(new Error('CDP WebSocket closed'));
        });
    });
}

function connectCdpNet(wsUrl: string): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const fail = (err: Error) => {
            if (!settled) {
                settled = true;
                reject(err);
            }
        };

        let u: URL;
        try {
            u = new URL(wsUrl);
        } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
            return;
        }
        if (u.protocol !== 'ws:' && u.protocol !== 'http:') {
            // CDP debug URLs are ws://127.0.0.1 — reject others without TLS support here.
            reject(new Error(`Unsupported CDP WebSocket URL: ${wsUrl}`));
            return;
        }

        const key = crypto.randomBytes(16).toString('base64');
        const port = Number(u.port) || 80;
        const socket = net.connect({ host: u.hostname, port });
        let buf = Buffer.alloc(0);
        let upgraded = false;
        let nextId = 1;
        const pending = new Map<
            number,
            { resolve: (v: unknown) => void; reject: (e: Error) => void }
        >();

        const rejectPending = (err: Error) => {
            for (const [, p] of pending) {
                p.reject(err);
            }
            pending.clear();
        };

        const timer = setTimeout(() => {
            socket.destroy();
            fail(new Error('CDP WebSocket connect timed out'));
        }, 15000);

        socket.on('error', err => {
            clearTimeout(timer);
            const e = err instanceof Error ? err : new Error(String(err));
            rejectPending(e);
            fail(e);
        });

        socket.on('close', () => {
            clearTimeout(timer);
            const e = new Error('CDP WebSocket closed');
            rejectPending(e);
            fail(e);
        });

        socket.on('connect', () => {
            const pathAndQuery = `${u.pathname}${u.search || ''}`;
            const req =
                `GET ${pathAndQuery} HTTP/1.1\r\n` +
                `Host: ${u.hostname}:${port}\r\n` +
                `Upgrade: websocket\r\n` +
                `Connection: Upgrade\r\n` +
                `Sec-WebSocket-Key: ${key}\r\n` +
                `Sec-WebSocket-Version: 13\r\n` +
                `\r\n`;
            socket.write(req);
        });

        const handleMessages = (text: string) => {
            try {
                const msg = JSON.parse(text) as {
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
                /* ignore */
            }
        };

        const consumeFrames = () => {
            while (buf.length >= 2) {
                const b0 = buf[0];
                const b1 = buf[1];
                const opcode = b0 & 0x0f;
                const masked = (b1 & 0x80) !== 0;
                let len = b1 & 0x7f;
                let offset = 2;
                if (len === 126) {
                    if (buf.length < 4) {
                        return;
                    }
                    len = buf.readUInt16BE(2);
                    offset = 4;
                } else if (len === 127) {
                    if (buf.length < 10) {
                        return;
                    }
                    len = Number(buf.readBigUInt64BE(2));
                    offset = 10;
                }
                const maskLen = masked ? 4 : 0;
                if (buf.length < offset + maskLen + len) {
                    return;
                }
                let payload = buf.subarray(offset + maskLen, offset + maskLen + len);
                if (masked) {
                    const mask = buf.subarray(offset, offset + 4);
                    const decoded = Buffer.alloc(len);
                    for (let i = 0; i < len; i++) {
                        decoded[i] = payload[i] ^ mask[i % 4];
                    }
                    payload = decoded;
                }
                buf = buf.subarray(offset + maskLen + len);

                if (opcode === 0x8) {
                    // close
                    const e = new Error('CDP WebSocket received close');
                    rejectPending(e);
                    socket.end();
                    return;
                }
                if (opcode === 0x9) {
                    // ping → masked pong (RFC 6455: client frames must be masked)
                    try {
                        socket.write(encodeWsFrame(0xa, payload));
                    } catch {
                        /* ignore broken socket during pong */
                    }
                    continue;
                }
                if (opcode === 0x1) {
                    handleMessages(payload.toString('utf8'));
                }
                // ignore binary / continuation for CDP
            }
        };

        socket.on('data', (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            if (!upgraded) {
                const idx = buf.indexOf('\r\n\r\n');
                if (idx < 0) {
                    return;
                }
                const header = buf.subarray(0, idx).toString('utf8');
                buf = buf.subarray(idx + 4);
                if (!/^HTTP\/1\.1 101/i.test(header)) {
                    clearTimeout(timer);
                    socket.destroy();
                    fail(new Error(`CDP WebSocket upgrade failed: ${header.split('\r\n')[0]}`));
                    return;
                }
                upgraded = true;
                clearTimeout(timer);
                if (!settled) {
                    settled = true;
                    resolve({
                        send(method, params) {
                            const id = nextId++;
                            return new Promise((res, rej) => {
                                pending.set(id, { resolve: res, reject: rej });
                                try {
                                    socket.write(
                                        encodeWsTextFrame(
                                            JSON.stringify({
                                                id,
                                                method,
                                                params: params || {}
                                            })
                                        )
                                    );
                                } catch (err) {
                                    pending.delete(id);
                                    rej(err instanceof Error ? err : new Error(String(err)));
                                }
                            });
                        },
                        close() {
                            try {
                                socket.end();
                            } catch {
                                /* ignore */
                            }
                        }
                    });
                }
            }
            if (upgraded) {
                consumeFrames();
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
        // Chromium 111+ rejects CDP websockets without this.
        '--remote-allow-origins=*',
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

/**
 * Chromium 120 headless often starts with an empty /json/list even after about:blank.
 * Create a page target when needed so CDP has a webSocketDebuggerUrl.
 */
async function resolveCdpPageTarget(
    port: number,
    timeoutMs: number
): Promise<{ webSocketDebuggerUrl: string }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        let targets: Array<{ webSocketDebuggerUrl?: string; type?: string }> = [];
        try {
            targets = await httpGetJson(`http://127.0.0.1:${port}/json/list`);
        } catch {
            await new Promise(r => setTimeout(r, 100));
            continue;
        }
        const page =
            targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl) ||
            targets.find(t => t.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) {
            return { webSocketDebuggerUrl: page.webSocketDebuggerUrl };
        }
        // Force-create a blank page target (PUT /json/new).
        try {
            await new Promise<void>((resolve, reject) => {
                const req = http.request(
                    {
                        hostname: '127.0.0.1',
                        port,
                        path: '/json/new?about:blank',
                        method: 'PUT'
                    },
                    res => {
                        res.resume();
                        res.on('end', () => resolve());
                    }
                );
                req.on('error', reject);
                req.end();
            });
        } catch {
            /* retry */
        }
        await new Promise(r => setTimeout(r, 100));
    }
    throw new Error('No CDP page target available');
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
            if (child.stdout) {
                child.stdout.destroy();
            }
            if (child.stderr) {
                child.stderr.destroy();
            }
        } catch {
            /* ignore */
        }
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
        const run = async () => {
            await waitForDebugPort(port, 20000);
            const page = await resolveCdpPageTarget(port, 15000);
            const cdp = await connectCdp(page.webSocketDebuggerUrl);
            try {
                await cdp.send('Page.enable');
                await cdp.send('Runtime.enable');

                // 2× device scale so uPlot canvas axis ticks stay sharp in the PDF
                // (1× thin white glyphs anti-alias into muddy gray under print).
                try {
                    await cdp.send('Emulation.setDeviceMetricsOverride', {
                        width: 1200,
                        height: 1600,
                        deviceScaleFactor: 2,
                        mobile: false
                    });
                } catch {
                    /* older Chromium */
                }

                // CRITICAL: hydrate under screen media. Emulating print *before* navigate
                // stalls requestAnimationFrame-driven dashboard mounts in headless Chrome,
                // so PDFs captured only "Loading dashboard…".
                await cdp.send('Page.navigate', { url: opts.url });
                await cdp.send('Page.setLifecycleEventsEnabled', { enabled: true });

                const readyExpr =
                    '(function(){' +
                    'if(!(window.__VSPLOTTER_PDF_READY__===true||window.__VSPLOTTER_PDF_READY__==="1"))return false;' +
                    'var b=document.getElementById("dash-load-banner");' +
                    'if(b&&!b.hidden&&/Loading/i.test(b.textContent||""))return false;' +
                    'if(document.querySelector(".dash-widget-pending"))return false;' +
                    'return !!(document.querySelector(".uplot,.dash-verdict,.recipe,.stat-value,.dash-widget,.ag-root"));' +
                    '})()';

                const deadline = Date.now() + opts.timeoutMs;
                let ready = false;
                while (Date.now() < deadline) {
                    const ev = (await cdp.send('Runtime.evaluate', {
                        expression: readyExpr,
                        returnByValue: true
                    })) as { result?: { value?: boolean } };
                    if (ev?.result?.value) {
                        ready = true;
                        break;
                    }
                    await new Promise(r => setTimeout(r, 150));
                }
                if (!ready) {
                    stderr +=
                        '\n[vsplotter] PDF ready signal timed out (still loading?); printing anyway\n';
                }

                // Extra settle for fonts / layout after ready.
                await new Promise(r => setTimeout(r, 300));

                // Switch to print media only for capture (theme CSS is always-on via boot).
                const bg =
                    opts.theme === 'dark'
                        ? { r: 30, g: 30, b: 30, a: 1 }
                        : { r: 255, g: 255, b: 255, a: 1 };
                try {
                    await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: bg });
                } catch {
                    /* older Chromium */
                }
                try {
                    await cdp.send('Emulation.setEmulatedMedia', {
                        media: 'print',
                        features: [
                            {
                                name: 'prefers-color-scheme',
                                value: opts.theme === 'dark' ? 'dark' : 'light'
                            }
                        ]
                    });
                } catch {
                    /* ignore */
                }
                await new Promise(r => setTimeout(r, 100));

                // Expand the layout viewport to the full document height so print
                // pagination sees the unlocked scrollport (not a 1600px clip).
                try {
                    const hEv = (await cdp.send('Runtime.evaluate', {
                        expression:
                            'Math.max(document.documentElement.scrollHeight||0,' +
                            'document.body&&document.body.scrollHeight||0,1600)',
                        returnByValue: true
                    })) as { result?: { value?: number } };
                    const fullH = Math.max(1600, Math.ceil(Number(hEv?.result?.value) || 1600));
                    await cdp.send('Emulation.setDeviceMetricsOverride', {
                        width: 1200,
                        height: Math.min(fullH, 16384),
                        deviceScaleFactor: 2,
                        mobile: false
                    });
                    await new Promise(r => setTimeout(r, 80));
                } catch {
                    /* older Chromium */
                }

                // Margins must be numbers — string values make Chromium return Invalid parameters.
                const m = opts.marginIn;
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
        };

        let timedOut = false;
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                run().catch(err => {
                    // If we already timed out and killed Chrome, swallow late I/O errors.
                    if (timedOut) {
                        return;
                    }
                    throw err;
                }),
                new Promise<never>((_, rej) => {
                    timeoutHandle = setTimeout(() => {
                        timedOut = true;
                        rej(new Error(`CDP PDF print timed out after ${opts.timeoutMs}ms`));
                    }, opts.timeoutMs + 30_000);
                })
            ]);
        } finally {
            if (timeoutHandle !== undefined) {
                clearTimeout(timeoutHandle);
            }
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
    // Fallback --print-to-pdf cannot poll readiness; keep budget high so hydration can finish.
    const virtualTimeBudgetMs = opts.virtualTimeBudgetMs ?? Math.min(timeoutMs, 60_000);
    const theme: PdfTheme = opts.theme === 'dark' ? 'dark' : 'light';
    const mode: PdfMode = opts.mode === 'static' ? 'static' : 'live';
    const landscape = !!opts.landscape;
    const paperWidthIn = opts.paperWidthIn ?? 8.5;
    const paperHeightIn = opts.paperHeightIn ?? 11;
    const marginIn = opts.marginIn ?? 0.4;

    const server = await serveStaticDir(htmlDir);
    const url = buildPrintUrl(server.baseUrl, { ...opts, theme, mode });
    cliInfoLog(
        'pdf',
        `printing ${path.basename(htmlDir)} → ${path.basename(pdfAbs)} (${mode}, ${theme})…`
    );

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
            const cdpMsg = cdpErr instanceof Error ? cdpErr.message : String(cdpErr);
            console.error(`[vsplotter] CDP PDF failed (${cdpMsg.split('\n')[0]}); trying --print-to-pdf`);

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
            const pdfOk = () =>
                fs.existsSync(pdfAbs) &&
                fs.statSync(pdfAbs).size > 1024 &&
                !pdfLooksStuckLoading(fs.readFileSync(pdfAbs));

            if (!pdfOk()) {
                result = await attempt('--headless');
            }

            if (!pdfOk()) {
                const detail = (result.stderr || result.stdout || '').trim();
                const stuck =
                    fs.existsSync(pdfAbs) && pdfLooksStuckLoading(fs.readFileSync(pdfAbs));
                throw new Error(
                    `PDF print failed (exit ${result.code})${stuck ? ' — still showing Loading dashboard…' : ''}. CDP: ${cdpMsg}${detail ? `\n${detail}` : ''}`
                );
            }
        }

        if (!fs.existsSync(pdfAbs) || fs.statSync(pdfAbs).size <= 1024) {
            throw new Error('PDF print produced an empty or missing file');
        }
        if (pdfLooksStuckLoading(fs.readFileSync(pdfAbs))) {
            throw new Error('PDF print captured Loading dashboard… (hydration never finished)');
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
