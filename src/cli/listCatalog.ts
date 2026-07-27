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
export function formatListCatalogText(result: ListCatalogResult): string {
    const lines: string[] = [];
    if (result.dashboards) {
        lines.push(`Dashboards (${result.dashboards.length}):`);
        if (!result.dashboards.length) {
            lines.push('  (none — pass --settings or use the bundled example catalog)');
        }
        for (const d of result.dashboards) {
            const title = d.title && d.title !== d.name ? ` — ${d.title}` : '';
            const mode = d.mode ? ` [${d.mode}]` : '';
            lines.push(`  ${d.name}${title}${mode}  (${d.authoring})`);
            lines.push(`      ${d.source}`);
        }
        lines.push('');
    }
    if (result.formats) {
        lines.push(`Formats (${result.formats.length}):`);
        if (!result.formats.length) {
            lines.push('  (none — Parquet builtin disabled or --no-formats)');
        }
        for (const f of result.formats) {
            const ext = f.extensions.map(e => (e.startsWith('.') ? e : `.${e}`)).join(', ');
            const how = f.module ? `module ${f.module}` : f.command ? `cmd ${f.command}` : '';
            lines.push(`  ${f.name}  ${ext}  (${f.source}${how ? '; ' + how : ''})`);
        }
        lines.push('');
    }
    if (result.templates) {
        lines.push(`Templates (${result.templates.length}):`);
        if (!result.templates.length) {
            lines.push('  (none)');
        }
        for (const t of result.templates) {
            lines.push(`  ${t.id}  — ${t.label}  [${t.category}/${t.origin}]`);
            if (t.description) {
                lines.push(`      ${t.description}`);
            }
        }
        lines.push('');
    }
    return lines.join('\n').replace(/\n+$/, '\n');
}
