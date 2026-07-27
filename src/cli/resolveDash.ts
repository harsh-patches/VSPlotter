import * as fs from 'fs';
import * as path from 'path';
import {
    VS_DASHBOARDS_CONFIG_KEY,
    dashboardAssetSearchRoots,
    dashboardValidationError,
    mergeDashboardDef,
    parseDashboardsWithErrors,
    parseEmbeddedDashboardManifest,
    resolveDashboardAssetPath,
    substituteExtensionPaths,
    type DashboardDef,
    type EmbeddedDashboardConfig
} from '../dashboard';
import { getEffectiveFileExtensions } from '../vsplotter';

/** Unified dashboard handle for CLI emit / check. */
export type ResolvedCliDashboard = {
    /** Display path or `catalog#name` for logs / JSON results. */
    sourceLabel: string;
    def: DashboardDef;
    /** Absolute HTML template path when the dashboard uses Layer 2 HTML. */
    htmlPath?: string;
    /** HTML body (tags) after stripping the embedded manifest. */
    htmlBody?: string;
    /** Catalog map (for `<vsp-include dashboard="…">` resolution). */
    catalog: ReadonlyMap<string, DashboardDef>;
    /** Search roots for fragments / relative html paths. */
    searchRoots: readonly string[];
    /** Directory of the settings/catalog or HTML file (cwd fallback). */
    baseDir: string;
};

export type ResolveCliDashboardOptions = {
    extensionRoot: string;
    /** Positional: template id, HTML path, JSON catalog path, or dashboard name. */
    ref: string;
    /** `--name` when `ref` is a JSON catalog with multiple dashboards. */
    name?: string;
    /** `--settings` path to `.vscode/vsplotter.json` or a `__dashboards__` JSON file. */
    settingsPath?: string;
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Default catalog candidates: workspace settings, then the bundled example catalog
 * under `extensionRoot` (install / package root). Also accepts a cwd-relative copy
 * when developing from the repo checkout.
 */
export function defaultDashboardCatalogPaths(
    cwd: string = process.cwd(),
    extensionRoot?: string
): string[] {
    const bundledRel = path.join(
        'media',
        'data',
        'dashboards',
        'vsplotter.dashboards.example.json'
    );
    const out = [
        path.join(cwd, '.vscode', 'vsplotter.json'),
        path.join(cwd, 'vsplotter.json')
    ];
    const seen = new Set<string>();
    const pushUnique = (p: string) => {
        const abs = path.resolve(p);
        if (seen.has(abs)) {
            return;
        }
        seen.add(abs);
        out.push(p);
    };
    if (extensionRoot) {
        pushUnique(path.join(extensionRoot, bundledRel));
    }
    pushUnique(path.join(cwd, bundledRel));
    return out;
}

/**
 * Workspace / project root for resolving relative `html` / include paths from a
 * settings catalog. Files under `.vscode/` (e.g. `.vscode/vsplotter.json`) use the
 * parent directory so paths like `.vscode/dashboards/foo.html` match the IDE
 * (workspace-relative), not `.vscode/.vscode/dashboards/…`.
 */
export function catalogAssetBaseDir(catalogJsonPath: string): string {
    const dir = path.dirname(path.resolve(catalogJsonPath));
    if (path.basename(dir) === '.vscode') {
        return path.dirname(dir);
    }
    return dir;
}

/**
 * Load `__dashboards__` from a settings / example JSON file.
 * Also accepts a bare map of name→def, or a single dashboard object (uses file stem as name).
 */
export function loadDashboardsCatalog(
    jsonPath: string,
    extensionRoot: string
): {
    catalog: Map<string, DashboardDef>;
    dashboards: DashboardDef[];
    errors: Array<{ name: string; reason: string }>;
    searchRoots: string[];
    baseDir: string;
} {
    const abs = path.resolve(jsonPath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new Error(`Dashboard settings not found: ${abs}`);
    }
    let raw: unknown;
    try {
        raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch (err) {
        throw new Error(
            `Invalid JSON in ${abs}: ${err instanceof Error ? err.message : String(err)}`
        );
    }

    const baseDir = catalogAssetBaseDir(abs);
    const dashData = path.join(extensionRoot, 'media', 'data', 'dashboards');
    const searchRoots = dashboardAssetSearchRoots(baseDir, extensionRoot);
    if (!searchRoots.includes(dashData)) {
        searchRoots.push(dashData);
    }
    // Also search next to the catalog file (for packs that live beside vsplotter.json).
    const catalogDir = path.dirname(abs);
    if (catalogDir !== baseDir && !searchRoots.includes(catalogDir)) {
        searchRoots.push(catalogDir);
    }

    let mapRaw: unknown;
    if (isPlainObject(raw) && isPlainObject(raw[VS_DASHBOARDS_CONFIG_KEY])) {
        mapRaw = raw[VS_DASHBOARDS_CONFIG_KEY];
    } else if (isPlainObject(raw) && looksLikeDashboardMap(raw)) {
        mapRaw = raw;
    } else if (isPlainObject(raw) && dashboardValidationError(raw) === null) {
        const stem = path.basename(abs, path.extname(abs)) || 'Dashboard';
        mapRaw = { [stem]: raw };
    } else {
        throw new Error(
            `No __dashboards__ section in ${abs}. Expected { "__dashboards__": { "Name": {…} } } ` +
                `or a single dashboard object with widgets/html/hook/include.`
        );
    }

    const { dashboards, errors } = parseDashboardsWithErrors(mapRaw, abs, { searchRoots });
    const catalog = new Map<string, DashboardDef>();
    for (const d of dashboards) {
        catalog.set(d.name, d);
    }
    return { catalog, dashboards, errors, searchRoots, baseDir };
}

/** Heuristic: object whose values look like dashboard defs (not a single def). */
function looksLikeDashboardMap(raw: Record<string, unknown>): boolean {
    const keys = Object.keys(raw);
    if (keys.length === 0) {
        return false;
    }
    if (keys.length === 1 && dashboardValidationError(raw[keys[0]]) === null) {
        return true;
    }
    let ok = 0;
    for (const v of Object.values(raw)) {
        if (dashboardValidationError(v) === null) {
            ok++;
        }
    }
    return ok > 0 && ok >= Math.ceil(keys.length / 2);
}

function readHtmlTemplate(
    htmlPath: string
): { config: EmbeddedDashboardConfig | undefined; body: string } {
    const html = fs.readFileSync(htmlPath, 'utf8');
    return parseEmbeddedDashboardManifest(html);
}

/**
 * Attach HTML body / merge embedded manifest when `def.html` is set.
 */
export function hydrateHtmlDashboard(
    def: DashboardDef,
    searchRoots: readonly string[]
): Pick<ResolvedCliDashboard, 'def' | 'htmlPath' | 'htmlBody'> {
    if (!def.html) {
        return { def };
    }
    const absHtml = resolveDashboardAssetPath(def.html, searchRoots);
    if (!absHtml) {
        throw new Error(
            `Dashboard "${def.name}" html not found: ${def.html}\n` +
                `Searched: ${searchRoots.join(', ')}`
        );
    }
    const loaded = readHtmlTemplate(absHtml);
    const merged = mergeDashboardDef({ ...def, html: absHtml }, loaded.config);
    return {
        def: merged,
        htmlPath: absHtml,
        htmlBody: loaded.body
    };
}

function finalize(
    def: DashboardDef,
    opts: {
        sourceLabel: string;
        catalog: ReadonlyMap<string, DashboardDef>;
        searchRoots: readonly string[];
        baseDir: string;
        htmlPath?: string;
        htmlBody?: string;
    }
): ResolvedCliDashboard {
    const hydrated =
        opts.htmlPath !== undefined
            ? { def, htmlPath: opts.htmlPath, htmlBody: opts.htmlBody }
            : hydrateHtmlDashboard(def, opts.searchRoots);
    return {
        sourceLabel: opts.sourceLabel,
        def: hydrated.def,
        htmlPath: hydrated.htmlPath,
        htmlBody: hydrated.htmlBody,
        catalog: opts.catalog,
        searchRoots: opts.searchRoots,
        baseDir: opts.baseDir
    };
}

function resolveBundledOrHtmlPath(extensionRoot: string, idOrPath: string): string | undefined {
    const asPath = path.resolve(process.cwd(), idOrPath);
    if (fs.existsSync(asPath) && asPath.toLowerCase().endsWith('.html')) {
        return asPath;
    }
    const stem = idOrPath.replace(/\.html$/i, '');
    const candidates = [
        path.join(extensionRoot, 'media', 'data', 'dashboards', 'templates', `${stem}.html`),
        // Sample shells like runs-include-shell.html live next to the catalog (not under templates/).
        path.join(extensionRoot, 'media', 'data', 'dashboards', `${stem}.html`)
    ];
    for (const bundled of candidates) {
        if (fs.existsSync(bundled)) {
            return bundled;
        }
    }
    return undefined;
}

/**
 * Merge `__dashboards__` peers so HTML `<vsp-include dashboard="Name">` can resolve
 * registered JSON packs. Loads `--settings` first, then default catalog paths.
 */
export function loadPeerDashboardCatalog(
    extensionRoot: string,
    settingsPath?: string,
    cwd: string = process.cwd()
): {
    catalog: Map<string, DashboardDef>;
    searchRoots: string[];
    baseDir: string;
} {
    const catalog = new Map<string, DashboardDef>();
    const searchRoots: string[] = [];
    let baseDir = cwd;
    let gotFirst = false;
    const candidates = settingsPath
        ? [path.resolve(cwd, settingsPath), ...defaultDashboardCatalogPaths(cwd, extensionRoot)]
        : defaultDashboardCatalogPaths(cwd, extensionRoot);
    const seen = new Set<string>();
    for (const cand of candidates) {
        const abs = path.resolve(cand);
        if (seen.has(abs) || !fs.existsSync(abs)) {
            continue;
        }
        seen.add(abs);
        try {
            const loaded = loadDashboardsCatalog(abs, extensionRoot);
            for (const e of loaded.errors) {
                console.warn(`Skipping invalid dashboard "${e.name}": ${e.reason}`);
            }
            for (const [name, def] of loaded.catalog) {
                if (!catalog.has(name)) {
                    catalog.set(name, def);
                }
            }
            for (const root of loaded.searchRoots) {
                if (!searchRoots.includes(root)) {
                    searchRoots.push(root);
                }
            }
            if (!gotFirst) {
                baseDir = loaded.baseDir;
                gotFirst = true;
            }
        } catch (err) {
            if (settingsPath && abs === path.resolve(cwd, settingsPath)) {
                throw err;
            }
        }
    }
    return { catalog, searchRoots, baseDir };
}

/**
 * Resolve a CLI `dash` argument to a dashboard def (+ optional HTML).
 *
 * Accepts:
 * - Bundled template id or `.html` path (existing behaviour)
 * - `.json` settings / `__dashboards__` file (+ optional `--name`)
 * - Dashboard name looked up in `--settings` or default catalog paths
 */
export function resolveCliDashboard(opts: ResolveCliDashboardOptions): ResolvedCliDashboard {
    const ref = opts.ref.trim();
    if (!ref) {
        throw new Error('dash requires a template id, HTML/JSON path, or dashboard name');
    }

    const absRef = path.resolve(process.cwd(), ref);

    // 1) Explicit JSON catalog / single-def file
    if (fs.existsSync(absRef) && absRef.toLowerCase().endsWith('.json')) {
        const loaded = loadDashboardsCatalog(absRef, opts.extensionRoot);
        const pickName = opts.name?.trim();
        let def: DashboardDef | undefined;
        if (pickName) {
            def = loaded.catalog.get(pickName);
            if (!def) {
                const names = [...loaded.catalog.keys()].sort();
                throw new Error(
                    `Dashboard "${pickName}" not found in ${absRef}.\n` +
                        `Available: ${names.length ? names.join(', ') : '(none)'}`
                );
            }
        } else if (loaded.dashboards.length === 1) {
            def = loaded.dashboards[0];
        } else {
            const names = [...loaded.catalog.keys()].sort();
            throw new Error(
                `Multiple dashboards in ${absRef}; pass --name <Name>.\n` +
                    `Available: ${names.join(', ')}`
            );
        }
        for (const e of loaded.errors) {
            console.warn(`Skipping invalid dashboard "${e.name}": ${e.reason}`);
        }
        return finalize(def, {
            sourceLabel: `${absRef}#${def.name}`,
            catalog: loaded.catalog,
            searchRoots: loaded.searchRoots,
            baseDir: loaded.baseDir
        });
    }

    // 2) HTML path or bundled template id
    const htmlPath = resolveBundledOrHtmlPath(opts.extensionRoot, ref);
    if (htmlPath) {
        const { config, body } = readHtmlTemplate(htmlPath);
        const slash = Math.max(htmlPath.lastIndexOf('/'), htmlPath.lastIndexOf('\\'));
        const basename = slash >= 0 ? htmlPath.slice(slash + 1) : htmlPath;
        const stem = basename.replace(/\.html?$/i, '') || 'Dashboard';
        const base: DashboardDef = {
            name: stem,
            title: config?.title || stem,
            html: htmlPath,
            mode: config?.mode || 'per-file'
        };
        const def = mergeDashboardDef(base, config);
        const baseDir = path.dirname(htmlPath);
        const searchRoots = dashboardAssetSearchRoots(baseDir, opts.extensionRoot);
        const dashData = path.join(opts.extensionRoot, 'media', 'data', 'dashboards');
        if (!searchRoots.includes(dashData)) {
            searchRoots.push(dashData);
        }
        // Peer catalog so <vsp-include dashboard="Name"> resolves without requiring
        // the HTML open to go through a named __dashboards__ entry.
        const peers = loadPeerDashboardCatalog(
            opts.extensionRoot,
            opts.settingsPath,
            process.cwd()
        );
        const catalog = new Map(peers.catalog);
        catalog.set(def.name, def);
        for (const root of peers.searchRoots) {
            if (!searchRoots.includes(root)) {
                searchRoots.push(root);
            }
        }
        return finalize(def, {
            sourceLabel: htmlPath,
            catalog,
            searchRoots,
            baseDir,
            htmlPath,
            htmlBody: body
        });
    }

    // 3) Dashboard name → look up in --settings or default catalogs
    const name = opts.name?.trim() || ref;
    const tried: string[] = [];
    const candidates = opts.settingsPath
        ? [path.resolve(process.cwd(), opts.settingsPath)]
        : defaultDashboardCatalogPaths(process.cwd(), opts.extensionRoot);

    for (const cand of candidates) {
        tried.push(cand);
        if (!fs.existsSync(cand)) {
            continue;
        }
        try {
            const loaded = loadDashboardsCatalog(cand, opts.extensionRoot);
            const def = loaded.catalog.get(name);
            if (def) {
                for (const e of loaded.errors) {
                    console.warn(`Skipping invalid dashboard "${e.name}": ${e.reason}`);
                }
                return finalize(def, {
                    sourceLabel: `${cand}#${def.name}`,
                    catalog: loaded.catalog,
                    searchRoots: loaded.searchRoots,
                    baseDir: loaded.baseDir
                });
            }
        } catch (err) {
            if (opts.settingsPath) {
                throw err;
            }
        }
    }

    throw new Error(
        `Dashboard not found: ${ref}\n` +
            `Tried HTML/template path, then catalogs:\n  - ${tried.join('\n  - ')}\n` +
            `Pass --settings path/to/vsplotter.json, or a .html / .json path.`
    );
}

/**
 * Resolve CSV/JSON sources for a dashboard.
 * Order: `--files` overrides → `def.files` (`{{EXTENSION}}`) → `match` scan → empty.
 */
export function resolveCliDashboardFiles(
    def: DashboardDef,
    extensionRoot: string,
    fileOverrides?: string[],
    scanRoots?: string[]
): string[] {
    if (fileOverrides && fileOverrides.length > 0) {
        return fileOverrides.map(f => path.resolve(f));
    }

    const seen = new Set<string>();
    const out: string[] = [];
    const push = (files: string[]) => {
        for (const f of files) {
            const key = path.normalize(path.resolve(f));
            if (seen.has(key)) {
                continue;
            }
            try {
                if (fs.existsSync(f) && fs.statSync(f).isFile()) {
                    seen.add(key);
                    out.push(path.resolve(f));
                }
            } catch {
                // skip
            }
        }
    };

    if (def.files && def.files.length > 0) {
        push(substituteExtensionPaths(def.files, extensionRoot));
    }

    if (out.length === 0 && def.match) {
        let re: RegExp;
        try {
            re = new RegExp(def.match);
        } catch (err) {
            throw new Error(
                `Invalid dashboard match regex "${def.match}": ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
        }
        const roots = scanRoots?.length
            ? scanRoots
            : [process.cwd(), path.join(extensionRoot, 'media', 'data')];
        const hits: string[] = [];
        for (const root of roots) {
            if (!fs.existsSync(root)) {
                continue;
            }
            walkDataFiles(root, hits);
        }
        push(hits.filter(f => re.test(f.replace(/\\/g, '/'))));
    }

    if (out.length === 0 && def.glob) {
        throw new Error(
            `Dashboard "${def.name}" uses glob "${def.glob}" which the CLI cannot resolve. ` +
                `Pass --files explicitly, or set files: […] / match on the dashboard.`
        );
    }

    return out.sort();
}

const SKIP_DIRS = new Set([
    'node_modules',
    '.git',
    'out',
    '.vsplotter',
    '.vscode-test',
    'dist'
]);

function isCliDashboardMatchCandidate(fileName: string): boolean {
    const ext = path.extname(fileName).toLowerCase();
    if (!ext) {
        return false;
    }
    // Include registered format converters (Parquet, workspace __formats__, …)
    // plus core tabular types even if settings somehow omit them.
    const allowed = new Set(
        getEffectiveFileExtensions().map(e => e.toLowerCase())
    );
    allowed.add('.csv');
    allowed.add('.tsv');
    allowed.add('.json');
    return allowed.has(ext);
}

function walkDataFiles(dir: string, out: string[], depth = 0): void {
    if (depth > 12) {
        return;
    }
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const ent of entries) {
        if (SKIP_DIRS.has(ent.name)) {
            continue;
        }
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) {
            walkDataFiles(p, out, depth + 1);
        } else if (ent.isFile() && isCliDashboardMatchCandidate(ent.name)) {
            out.push(p);
        }
    }
}
