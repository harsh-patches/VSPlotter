import { spawn } from 'child_process';
import * as fs from 'fs';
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
    // Linux / other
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
            const candidate = path.join(dir, name + (ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? ext : ''));
            if (isExecutableFile(candidate)) {
                return candidate;
            }
            // Also try bare name on Unix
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

export type PrintDashboardPdfOptions = {
    htmlDir: string;
    pdfPath: string;
    /** Max ms to wait for the browser process (default 120s). */
    timeoutMs?: number;
    /** Override browser binary (tests / tooling). */
    chromePath?: string;
    /** Virtual time budget ms passed to Chromium (default 15000). */
    virtualTimeBudgetMs?: number;
};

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

/**
 * Serve an offline dashboard folder and print index.html to PDF via headless Chrome.
 */
export async function printDashboardPdf(opts: PrintDashboardPdfOptions): Promise<string> {
    const htmlDir = path.resolve(opts.htmlDir);
    const indexPath = path.join(htmlDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
        throw new Error(`Missing ${indexPath} — emit the dashboard before --pdf`);
    }

    const pdfAbs = path.resolve(opts.pdfPath);
    fs.mkdirSync(path.dirname(pdfAbs), { recursive: true });
    if (fs.existsSync(pdfAbs)) {
        fs.unlinkSync(pdfAbs);
    }

    const chrome =
        opts.chromePath ||
        resolveChromeExecutable();
    if (!chrome) {
        throw new Error(
            'No Chrome/Chromium/Edge found for --pdf. Install one, or set VSPLOTTER_CHROME / CHROME_PATH to the browser binary.'
        );
    }

    const timeoutMs = opts.timeoutMs ?? 120_000;
    const virtualTimeBudgetMs = opts.virtualTimeBudgetMs ?? 15_000;
    const server = await serveStaticDir(htmlDir);

    try {
        const attempt = async (headlessArg: string) =>
            runChromePrint({
                chrome,
                url: server.baseUrl,
                pdfAbs,
                headlessArg,
                virtualTimeBudgetMs,
                timeoutMs
            });

        let result = await attempt('--headless=new');
        const pdfOk = () =>
            fs.existsSync(pdfAbs) && fs.statSync(pdfAbs).size > 1024;

        if (!pdfOk()) {
            // Older Chromium builds may not accept --headless=new
            result = await attempt('--headless');
        }

        if (!pdfOk()) {
            const detail = (result.stderr || result.stdout || '').trim();
            throw new Error(
                `PDF print failed (exit ${result.code})${detail ? `:\n${detail}` : ''}`
            );
        }

        return pdfAbs;
    } finally {
        await server.close().catch(() => undefined);
    }
}
