import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** How {@link discoverExtensionRoot} found the install. */
export type ExtensionRootVia =
    | 'flag'
    | 'env'
    | 'cli-package'
    | 'cwd-package'
    | 'node_modules'
    | 'vscode-extension'
    | 'cursor-extension';

export type ExtensionRootDiscovery = {
    root: string;
    via: ExtensionRootVia;
};

export type DiscoverExtensionRootOptions = {
    /** `--extension-root` absolute or relative path. */
    explicit?: string;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    homedir?: string;
    /** Override CLI package root (tests). Default: `path.resolve(__dirname, '..', '..')`. */
    cliPackageRoot?: string;
};

/** True when `dir` has the media assets the CLI needs. */
export function looksLikeVsplotterRoot(dir: string): boolean {
    return (
        fs.existsSync(path.join(dir, 'media', 'chart.html')) &&
        fs.existsSync(path.join(dir, 'package.json'))
    );
}

function readPackageName(dir: string): string | undefined {
    try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
            name?: unknown;
        };
        return typeof raw.name === 'string' ? raw.name : undefined;
    } catch {
        return undefined;
    }
}

/** Repo / npm / VSIX root that identifies as the `vsplotter` package. */
export function isVsplotterPackageRoot(dir: string): boolean {
    return looksLikeVsplotterRoot(dir) && readPackageName(dir) === 'vsplotter';
}

function parseSemverTail(folderName: string): number[] | undefined {
    const m = /-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(folderName);
    if (!m) {
        return undefined;
    }
    const core = m[1].split('-')[0].split('.').map(n => parseInt(n, 10));
    if (core.length !== 3 || core.some(n => !Number.isFinite(n))) {
        return undefined;
    }
    return core;
}

function compareSemverDesc(a: number[], b: number[]): number {
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) {
            return b[i] - a[i];
        }
    }
    return 0;
}

/**
 * Prefer the newest `rafaelarvelo.vsplotter-*` folder under an extensions directory.
 */
export function pickNewestExtensionInstall(extensionsDir: string): string | undefined {
    if (!fs.existsSync(extensionsDir) || !fs.statSync(extensionsDir).isDirectory()) {
        return undefined;
    }
    const prefix = 'rafaelarvelo.vsplotter-';
    const hits: Array<{ dir: string; ver: number[] }> = [];
    for (const name of fs.readdirSync(extensionsDir)) {
        if (!name.toLowerCase().startsWith(prefix)) {
            continue;
        }
        const full = path.join(extensionsDir, name);
        if (!looksLikeVsplotterRoot(full)) {
            continue;
        }
        const ver = parseSemverTail(name) || [0, 0, 0];
        hits.push({ dir: full, ver });
    }
    if (!hits.length) {
        return undefined;
    }
    hits.sort((a, b) => compareSemverDesc(a.ver, b.ver) || b.dir.localeCompare(a.dir));
    return hits[0].dir;
}

function editorExtensionSearchDirs(
    home: string,
    env: NodeJS.ProcessEnv
): Array<{ dir: string; via: ExtensionRootVia }> {
    const out: Array<{ dir: string; via: ExtensionRootVia }> = [];
    const push = (dir: string | undefined, via: ExtensionRootVia) => {
        if (!dir || !dir.trim()) {
            return;
        }
        const abs = path.resolve(dir.trim());
        if (!out.some(x => x.dir === abs)) {
            out.push({ dir: abs, via });
        }
    };

    push(env.VSCODE_EXTENSIONS, 'vscode-extension');
    push(path.join(home, '.vscode', 'extensions'), 'vscode-extension');
    push(path.join(home, '.vscode-insiders', 'extensions'), 'vscode-extension');
    push(path.join(home, '.vscode-server', 'extensions'), 'vscode-extension');
    push(path.join(home, '.cursor', 'extensions'), 'cursor-extension');
    push(path.join(home, '.cursor-server', 'extensions'), 'cursor-extension');

    // macOS application-support layouts
    if (process.platform === 'darwin') {
        push(
            path.join(home, 'Library', 'Application Support', 'Code', 'User', 'extensions'),
            'vscode-extension'
        );
        push(
            path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'extensions'),
            'cursor-extension'
        );
    }

    return out;
}

function discoveryHint(): string {
    return (
        'Could not find a VSPlotter install (media/chart.html + package.json).\n' +
        'Tried: --extension-root, VSPLOTTER_ROOT, this CLI package, cwd/node_modules, ' +
        'and VS Code/Cursor extension folders.\n' +
        'Fix: set VSPLOTTER_ROOT, pass --extension-root <dir>, npm link from a clone, ' +
        'or install the VSPlotter extension.\n' +
        'Diagnose: vsplotter doctor'
    );
}

/**
 * Locate the VSPlotter install root (directory with `media/` + `package.json`).
 *
 * Order:
 * 1. `--extension-root` / explicit
 * 2. `VSPLOTTER_ROOT` or `VSPLOTTER_EXTENSION_ROOT`
 * 3. Package root of this CLI (`out/cli` → install root) — npm link, global, VSIX `out/cli.js`
 * 4. Walk cwd for a `vsplotter` package, or `node_modules/vsplotter`
 * 5. Newest matching install under VS Code / Cursor extension directories
 */
export function discoverExtensionRoot(
    opts: DiscoverExtensionRootOptions = {}
): ExtensionRootDiscovery {
    const env = opts.env ?? process.env;
    const cwd = opts.cwd ?? process.cwd();
    const home = opts.homedir ?? os.homedir();

    if (opts.explicit !== undefined && opts.explicit !== '') {
        const abs = path.resolve(cwd, opts.explicit);
        if (!looksLikeVsplotterRoot(abs)) {
            throw new Error(
                `--extension-root does not look like a VSPlotter install (need media/chart.html): ${abs}`
            );
        }
        return { root: abs, via: 'flag' };
    }

    const envRoot = (env.VSPLOTTER_ROOT || env.VSPLOTTER_EXTENSION_ROOT || '').trim();
    if (envRoot) {
        const abs = path.resolve(envRoot);
        if (!looksLikeVsplotterRoot(abs)) {
            throw new Error(
                `VSPLOTTER_ROOT does not look like a VSPlotter install (need media/chart.html): ${abs}`
            );
        }
        return { root: abs, via: 'env' };
    }

    const fromCli = opts.cliPackageRoot ?? path.resolve(__dirname, '..', '..');
    if (looksLikeVsplotterRoot(fromCli)) {
        return { root: fromCli, via: 'cli-package' };
    }

    let dir = path.resolve(cwd);
    for (let i = 0; i < 16; i++) {
        if (isVsplotterPackageRoot(dir)) {
            return { root: dir, via: 'cwd-package' };
        }
        const nm = path.join(dir, 'node_modules', 'vsplotter');
        if (looksLikeVsplotterRoot(nm)) {
            return { root: path.resolve(nm), via: 'node_modules' };
        }
        const parent = path.dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }

    for (const { dir: extDir, via } of editorExtensionSearchDirs(home, env)) {
        const picked = pickNewestExtensionInstall(extDir);
        if (picked) {
            return { root: picked, via };
        }
    }

    throw new Error(discoveryHint());
}

/**
 * Resolve the extension / repo root (directory that contains `media/` and `package.json`).
 * Prefer the install location of this CLI, then env / editor installs / cwd walk.
 */
export function resolveExtensionRoot(explicit?: string): string {
    return discoverExtensionRoot({ explicit }).root;
}

export function mediaDir(root: string): string {
    return path.join(root, 'media');
}

export function templatesDir(root: string): string {
    return path.join(root, 'media', 'data', 'dashboards', 'templates');
}

/** Resolve a bundled template id (e.g. `gate-card`) or an absolute/relative HTML path. */
export function resolveDashboardTemplate(root: string, idOrPath: string): string {
    const asPath = path.resolve(process.cwd(), idOrPath);
    if (fs.existsSync(asPath) && asPath.toLowerCase().endsWith('.html')) {
        return asPath;
    }
    const stem = idOrPath.replace(/\.html$/i, '');
    const bundled = path.join(templatesDir(root), `${stem}.html`);
    if (fs.existsSync(bundled)) {
        return bundled;
    }
    throw new Error(
        `Dashboard template not found: ${idOrPath}\n` +
            `Tried path ${asPath} and bundled ${bundled}`
    );
}

export function ensureDir(dir: string): void {
    fs.mkdirSync(dir, { recursive: true });
}

export function copyFile(src: string, dest: string): void {
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
}

export function copyDirContents(srcDir: string, destDir: string, names: string[]): void {
    ensureDir(destDir);
    for (const name of names) {
        const from = path.join(srcDir, name);
        if (!fs.existsSync(from)) {
            throw new Error(`Missing media asset: ${from}`);
        }
        const to = path.join(destDir, name);
        const st = fs.statSync(from);
        if (st.isDirectory()) {
            fs.cpSync(from, to, { recursive: true });
        } else {
            copyFile(from, to);
        }
    }
}
