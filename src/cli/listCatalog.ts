/**
 * `vsplotter list` — discover dashboards, formats, and bundled HTML templates.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
    VS_TEMPLATES_CONFIG_KEY,
    parseTemplates,
    type BundledTemplateCatalogEntry,
    type DashboardDef
} from '../dashboard';
import { getFormatRegistry, type FormatHandler } from '../formats';
import {
    defaultDashboardCatalogPaths,
    loadDashboardsCatalog,
    loadPeerDashboardCatalog
} from './resolveDash';

export type ListKind = 'dashboards' | 'formats' | 'templates' | 'all';

export type ListedDashboard = {
    name: string;
    title?: string;
    mode?: string;
    source: string;
    authoring: 'json' | 'hook' | 'html';
};

export type ListedFormat = {
    name: string;
    extensions: string[];
    source: 'builtin' | 'workspace' | 'settings';
    module?: string;
    command?: string;
};

export type ListedTemplate = {
    id: string;
    label: string;
    description: string;
    category: string;
    file: string;
    origin: 'bundled' | 'workspace';
};

export type ListCatalogResult = {
    dashboards?: ListedDashboard[];
    formats?: ListedFormat[];
    templates?: ListedTemplate[];
};

export type ListCatalogOptions = {
    extensionRoot: string;
    kind?: ListKind;
    settingsPath?: string;
    cwd?: string;
};

function authoringOf(d: DashboardDef): ListedDashboard['authoring'] {
    if (d.hook) {
        return 'hook';
    }
    if (d.html) {
        return 'html';
    }
    return 'json';
}

function formatSource(h: FormatHandler): ListedFormat['source'] {
    if (h.fromBuiltin) {
        return 'builtin';
    }
    if (h.fromWorkspace) {
        return 'workspace';
    }
    return 'settings';
}

/** Load bundled `templates/index.json` under the extension root. */
export function loadBundledTemplateCatalog(extensionRoot: string): BundledTemplateCatalogEntry[] {
    const indexPath = path.join(
        extensionRoot,
        'media',
        'data',
        'dashboards',
        'templates',
        'index.json'
    );
    if (!fs.existsSync(indexPath)) {
        return [];
    }
    try {
        const raw = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as {
            templates?: BundledTemplateCatalogEntry[];
        };
        return Array.isArray(raw.templates) ? raw.templates : [];
    } catch {
        return [];
    }
}

export function parseListKind(raw: string | undefined): ListKind {
    if (!raw || raw === 'all') {
        return 'all';
    }
    const v = raw.trim().toLowerCase();
    if (v === 'dashboards' || v === 'dashboard' || v === 'dash') {
        return 'dashboards';
    }
    if (v === 'formats' || v === 'format') {
        return 'formats';
    }
    if (v === 'templates' || v === 'template') {
        return 'templates';
    }
    throw new Error(
        `Unknown list kind "${raw}" (expected dashboards|formats|templates|all)\n`
    );
}

export function listCatalog(opts: ListCatalogOptions): ListCatalogResult {
    const kind = opts.kind || 'all';
    const cwd = opts.cwd || process.cwd();
    const out: ListCatalogResult = {};

    if (kind === 'dashboards' || kind === 'all') {
        const peers = loadPeerDashboardCatalog(
            opts.extensionRoot,
            opts.settingsPath,
            cwd
        );
        // Also surface each default catalog path individually when settings is set,
        // so the label includes the file that contributed the name.
        const byName = new Map<string, ListedDashboard>();
        const candidates = opts.settingsPath
            ? [path.resolve(cwd, opts.settingsPath), ...defaultDashboardCatalogPaths(cwd, opts.extensionRoot)]
            : defaultDashboardCatalogPaths(cwd, opts.extensionRoot);
        const seen = new Set<string>();
        for (const cand of candidates) {
            const abs = path.resolve(cand);
            if (seen.has(abs) || !fs.existsSync(abs)) {
                continue;
            }
            seen.add(abs);
            try {
                const loaded = loadDashboardsCatalog(abs, opts.extensionRoot);
                for (const [name, def] of loaded.catalog) {
                    if (!byName.has(name)) {
                        byName.set(name, {
                            name,
                            title: def.title,
                            mode: def.mode,
                            source: abs,
                            authoring: authoringOf(def)
                        });
                    }
                }
            } catch {
                /* skip unreadable catalogs */
            }
        }
        // Include peer-only names (should already be covered).
        for (const [name, def] of peers.catalog) {
            if (!byName.has(name)) {
                byName.set(name, {
                    name,
                    title: def.title,
                    mode: def.mode,
                    source: peers.baseDir,
                    authoring: authoringOf(def)
                });
            }
        }
        out.dashboards = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    if (kind === 'formats' || kind === 'all') {
        const reg = getFormatRegistry();
        const handlers = reg ? reg.getHandlers() : [];
        out.formats = handlers
            .map(h => ({
                name: h.name,
                extensions: h.extensions.slice(),
                source: formatSource(h),
                module: h.module,
                command: h.command
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    if (kind === 'templates' || kind === 'all') {
        const bundled = loadBundledTemplateCatalog(opts.extensionRoot).map(t => ({
            id: t.id,
            label: t.label,
            description: t.description,
            category: t.category,
            file: t.file,
            origin: 'bundled' as const
        }));
        const workspace: ListedTemplate[] = [];
        const settingsCandidates = opts.settingsPath
            ? [path.resolve(cwd, opts.settingsPath)]
            : [
                  path.join(cwd, '.vscode', 'vsplotter.json'),
                  path.join(cwd, 'vsplotter.json')
              ];
        for (const sp of settingsCandidates) {
            if (!fs.existsSync(sp)) {
                continue;
            }
            try {
                const raw = JSON.parse(fs.readFileSync(sp, 'utf8')) as Record<string, unknown>;
                const section = raw[VS_TEMPLATES_CONFIG_KEY];
                if (!section) {
                    continue;
                }
                for (const t of parseTemplates(section)) {
                    workspace.push({
                        id: t.name,
                        label: t.title || t.name,
                        description: t.description || '',
                        category: 'Workspace',
                        file: t.html,
                        origin: 'workspace'
                    });
                }
            } catch {
                /* ignore */
            }
        }
        out.templates = [...bundled, ...workspace];
    }

    return out;
}

/** Human-readable listing for stdout. */
export function formatListCatalogText(result: ListCatalogResult, cwd?: string): string {
    const lines: string[] = [];
    const base = cwd || process.cwd();

    if (result.dashboards) {
        lines.push(`Dashboards (${result.dashboards.length}) — vsplotter dash <name>`);
        if (!result.dashboards.length) {
            lines.push('(none — pass --settings or use the bundled example catalog)');
        } else {
            const rows = result.dashboards.map(d => ({
                name: shellQuote(d.name),
                kind: d.authoring,
                mode: d.mode || '',
                title: d.title && d.title !== d.name ? d.title : ''
            }));
            const wName = Math.max(4, ...rows.map(r => r.name.length));
            const wKind = Math.max(4, ...rows.map(r => r.kind.length));
            const wMode = Math.max(4, ...rows.map(r => r.mode.length));
            lines.push(
                `${pad('NAME', wName)} | ${pad('KIND', wKind)} | ${pad('MODE', wMode)} | TITLE`
            );
            for (const r of rows) {
                lines.push(
                    `${pad(r.name, wName)} | ${pad(r.kind, wKind)} | ${pad(r.mode, wMode)} | ${r.title}`
                );
            }
        }
        lines.push('');
    }

    if (result.formats) {
        lines.push(`Formats (${result.formats.length})`);
        if (!result.formats.length) {
            lines.push('(none — Parquet builtin disabled or --no-formats)');
        } else {
            const rows = result.formats.map(f => ({
                name: f.name,
                ext: f.extensions.map(e => (e.startsWith('.') ? e : `.${e}`)).join(', '),
                source: f.source,
                how: f.module
                    ? `module ${displayPath(f.module, base)}`
                    : f.command
                      ? `cmd ${f.command}`
                      : ''
            }));
            const wName = Math.max(4, ...rows.map(r => r.name.length));
            const wExt = Math.max(3, ...rows.map(r => r.ext.length));
            const wSrc = Math.max(6, ...rows.map(r => r.source.length));
            lines.push(
                `${pad('NAME', wName)} | ${pad('EXT', wExt)} | ${pad('SOURCE', wSrc)} | DETAIL`
            );
            for (const r of rows) {
                lines.push(
                    `${pad(r.name, wName)} | ${pad(r.ext, wExt)} | ${pad(r.source, wSrc)} | ${r.how}`
                );
            }
        }
        lines.push('');
    }

    if (result.templates) {
        lines.push(`Templates (${result.templates.length}) — vsplotter dash <id>`);
        if (!result.templates.length) {
            lines.push('(none)');
        } else {
            const rows = result.templates.map(t => ({
                id: shellQuote(t.id),
                category: t.category || '',
                label: t.label || ''
            }));
            const wId = Math.max(2, ...rows.map(r => r.id.length));
            const wCat = Math.max(8, ...rows.map(r => r.category.length));
            lines.push(`${pad('ID', wId)} | ${pad('CATEGORY', wCat)} | LABEL`);
            for (const r of rows) {
                lines.push(`${pad(r.id, wId)} | ${pad(r.category, wCat)} | ${r.label}`);
            }
        }
        lines.push('');
    }

    return lines.join('\n').replace(/\n+$/, '\n');
}

function pad(s: string, width: number): string {
    return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

/** Quote a catalog name/id for safe shell copy-paste into `vsplotter dash …`. */
export function shellQuote(s: string): string {
    if (/^[A-Za-z0-9._:/-]+$/.test(s)) {
        return s;
    }
    return `'${s.replace(/'/g, `'\\''`)}'`;
}

function displayPath(p: string, cwd: string): string {
    const abs = path.resolve(p);
    const rel = path.relative(cwd, abs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        return rel;
    }
    return abs;
}
