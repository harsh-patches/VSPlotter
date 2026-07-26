/**
 * `vsplotter doctor` — print install / environment diagnostics for CI and support.
 */
import * as fs from 'fs';
import * as path from 'path';
import { getFormatRegistry, isHyparquetAvailable } from '../formats';
import { defaultDashboardCatalogPaths } from './resolveDash';
import { resolveChromeExecutable } from './printPdf';
import {
    discoverExtensionRoot,
    looksLikeVsplotterRoot,
    type DiscoverExtensionRootOptions,
    type ExtensionRootVia
} from './paths';

export type DoctorCheck = {
    id: string;
    ok: boolean;
    detail: string;
};

export type DoctorReport = {
    ok: boolean;
    node: string;
    platform: string;
    arch: string;
    cwd: string;
    packageVersion?: string;
    root?: string;
    rootVia?: ExtensionRootVia;
    rootError?: string;
    chrome?: string;
    chromeOk: boolean;
    catalogs: Array<{ path: string; exists: boolean }>;
    formats: Array<{ name: string; extensions: string[]; source: string }>;
    checks: DoctorCheck[];
    hints: string[];
};

export type RunDoctorOptions = DiscoverExtensionRootOptions & {
    /** Already-initialized format registry is read via getFormatRegistry(). */
    settingsPath?: string;
};

function readPackageVersion(root: string): string | undefined {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
            version?: unknown;
        };
        return typeof pkg.version === 'string' ? pkg.version : undefined;
    } catch {
        return undefined;
    }
}

function nodeMajor(version: string): number {
    const m = /^v?(\d+)/.exec(version);
    return m ? parseInt(m[1], 10) : 0;
}

/** Collect install / runtime diagnostics. Does not throw when root is missing. */
export function runDoctor(opts: RunDoctorOptions = {}): DoctorReport {
    const env = opts.env ?? process.env;
    const cwd = opts.cwd ?? process.cwd();
    const checks: DoctorCheck[] = [];
    const hints: string[] = [];

    const nodeOk = nodeMajor(process.version) >= 18;
    checks.push({
        id: 'node',
        ok: nodeOk,
        detail: nodeOk
            ? `${process.version} (>= 18 required)`
            : `${process.version} — Node.js 18+ is required`
    });
    if (!nodeOk) {
        hints.push('Upgrade Node.js to 18 or newer.');
    }

    let root: string | undefined;
    let rootVia: ExtensionRootVia | undefined;
    let rootError: string | undefined;
    try {
        const found = discoverExtensionRoot(opts);
        root = found.root;
        rootVia = found.via;
        checks.push({
            id: 'root',
            ok: true,
            detail: `${root} (via ${rootVia})`
        });
    } catch (err) {
        rootError = err instanceof Error ? err.message : String(err);
        checks.push({
            id: 'root',
            ok: false,
            detail: rootError.split('\n')[0]
        });
        hints.push(
            'Set VSPLOTTER_ROOT to the install directory, pass --extension-root, ' +
                'npm link from a clone after compile, or install the VSPlotter VS Code/Cursor extension.'
        );
    }

    const packageVersion = root ? readPackageVersion(root) : undefined;
    if (root) {
        const mediaOk = looksLikeVsplotterRoot(root);
        checks.push({
            id: 'media',
            ok: mediaOk,
            detail: mediaOk
                ? path.join(root, 'media', 'chart.html')
                : `missing media/chart.html under ${root}`
        });
        const cliJs = path.join(root, 'out', 'cli.js');
        const cliOk = fs.existsSync(cliJs);
        checks.push({
            id: 'cli-entry',
            ok: cliOk,
            detail: cliOk ? cliJs : `missing ${cliJs} (run npm run compile)`
        });
        if (!cliOk) {
            hints.push('From a source checkout: npm install && npm run compile');
        }
    }

    const chrome = resolveChromeExecutable(env);
    const chromeOk = !!chrome;
    // Chrome is optional (only --pdf needs it); never fail doctor for a missing browser.
    checks.push({
        id: 'chrome',
        ok: true,
        detail: chromeOk
            ? chrome!
            : 'not found (optional; needed for --pdf — set VSPLOTTER_CHROME)'
    });
    if (!chromeOk) {
        hints.push('For PDF export, install Chrome/Chromium/Edge or set VSPLOTTER_CHROME.');
    }

    const catalogPaths: string[] = [];
    if (opts.settingsPath) {
        catalogPaths.push(path.resolve(cwd, opts.settingsPath));
    }
    for (const p of root
        ? defaultDashboardCatalogPaths(cwd, root)
        : defaultDashboardCatalogPaths(cwd)) {
        if (!catalogPaths.includes(p)) {
            catalogPaths.push(p);
        }
    }
    const catalogs = catalogPaths.map(p => ({
        path: p,
        exists: fs.existsSync(p)
    }));
    const catalogHit = catalogs.some(c => c.exists);
    checks.push({
        id: 'catalogs',
        ok: catalogHit || !!root,
        detail: catalogHit
            ? catalogs
                  .filter(c => c.exists)
                  .map(c => c.path)
                  .join('; ')
            : 'No dashboard catalog found under cwd (bundled example still works when root resolves)'
    });

    const reg = getFormatRegistry();
    const formats = (reg ? reg.getHandlers() : []).map(h => ({
        name: h.name,
        extensions: h.extensions.slice(),
        source: h.fromBuiltin ? 'builtin' : h.fromWorkspace ? 'workspace' : 'settings'
    }));
    checks.push({
        id: 'formats',
        ok: true,
        detail: formats.length
            ? formats.map(f => `${f.name} (${f.source})`).join(', ')
            : 'No format handlers registered (use without --no-formats, or pass --formats)'
    });

    if (root) {
        const hp = isHyparquetAvailable(root);
        const parquetRegistered = formats.some(f => f.name === 'parquet' && f.source === 'builtin');
        let detail: string;
        if (hp && parquetRegistered) {
            detail = 'available (built-in Parquet registered)';
        } else if (hp && !parquetRegistered) {
            detail =
                'installed but built-in Parquet not registered ' +
                '(disabled via --no-formats / vsplotter.builtinFormats.parquet, or formats not initialized)';
        } else {
            detail =
                'missing optionalDependency — built-in .parquet converter not registered; ' +
                'run `npm install hyparquet` in the package root to enable';
        }
        checks.push({
            id: 'hyparquet',
            ok: true, // optionalDependency — absence is not fatal
            detail
        });
        if (!hp) {
            hints.push(
                'Optional: install hyparquet for built-in Parquet (`npm install hyparquet` in the VSPlotter root).'
            );
        }
    }

    if (env.VSPLOTTER_ROOT || env.VSPLOTTER_EXTENSION_ROOT) {
        checks.push({
            id: 'env-root',
            ok: true,
            detail: env.VSPLOTTER_ROOT || env.VSPLOTTER_EXTENSION_ROOT || ''
        });
    }

    const ok = checks.every(c => c.ok) && !!root;
    return {
        ok,
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cwd,
        packageVersion,
        root,
        rootVia,
        rootError,
        chrome: chrome || undefined,
        chromeOk,
        catalogs,
        formats,
        checks,
        // Keep soft advisories (optional Chrome / hyparquet) even when overall OK.
        hints
    };
}

/** Human-readable doctor output. */
export function formatDoctorText(report: DoctorReport): string {
    const lines: string[] = [];
    lines.push(`vsplotter doctor — ${report.ok ? 'OK' : 'ISSUES FOUND'}`);
    lines.push(`  Node:     ${report.node} (${report.platform}/${report.arch})`);
    lines.push(`  cwd:      ${report.cwd}`);
    if (report.packageVersion) {
        lines.push(`  version:  ${report.packageVersion}`);
    }
    if (report.root) {
        lines.push(`  root:     ${report.root}`);
        lines.push(`  via:      ${report.rootVia}`);
    } else {
        lines.push(`  root:     (not found)`);
    }
    lines.push(`  chrome:   ${report.chrome || '(none)'}`);
    lines.push('');
    lines.push('Checks:');
    for (const c of report.checks) {
        lines.push(`  ${c.ok ? '✓' : '✗'} ${c.id}: ${c.detail}`);
    }
    if (report.catalogs.length) {
        lines.push('');
        lines.push('Catalog candidates:');
        for (const c of report.catalogs) {
            lines.push(`  ${c.exists ? '✓' : '·'} ${c.path}`);
        }
    }
    if (report.formats.length) {
        lines.push('');
        lines.push('Formats:');
        for (const f of report.formats) {
            const ext = f.extensions.map(e => (e.startsWith('.') ? e : `.${e}`)).join(', ');
            lines.push(`  ${f.name}  ${ext}  (${f.source})`);
        }
    }
    if (report.hints.length) {
        lines.push('');
        lines.push('Hints:');
        for (const h of report.hints) {
            lines.push(`  • ${h}`);
        }
    }
    lines.push('');
    lines.push(
        'Install tips: npm link (from a compiled clone) · VSPLOTTER_ROOT=<install> · ' +
            'VS Code/Cursor extension · docs/cli.md#install--run'
    );
    return lines.join('\n') + '\n';
}
