import * as fs from 'fs';
import * as path from 'path';

/**
 * Resolve the extension / repo root (directory that contains `media/` and `package.json`).
 * Prefer the install location of this CLI (`out/cli/…` → repo root), then cwd walk.
 */
export function resolveExtensionRoot(explicit?: string): string {
    if (explicit) {
        const abs = path.resolve(explicit);
        if (!fs.existsSync(path.join(abs, 'media'))) {
            throw new Error(`--extension-root does not contain media/: ${abs}`);
        }
        return abs;
    }
    // out/cli/paths.js → ../../
    const fromCli = path.resolve(__dirname, '..', '..');
    if (fs.existsSync(path.join(fromCli, 'media', 'chart.html'))) {
        return fromCli;
    }
    let dir = process.cwd();
    for (let i = 0; i < 8; i++) {
        if (fs.existsSync(path.join(dir, 'media', 'chart.html')) &&
            fs.existsSync(path.join(dir, 'package.json'))) {
            return dir;
        }
        const parent = path.dirname(dir);
        if (parent === dir) {
            break;
        }
        dir = parent;
    }
    throw new Error(
        'Could not find VSPlotter root (media/chart.html). Pass --extension-root or run from the repo.'
    );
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
