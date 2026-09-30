/**
 * JSON dashboard layout editor helpers (host + tests).
 * Webview Edit chrome lives in media/dashboard.js; persist writes __dashboards__.
 */
import { createRequire } from 'module';
import * as path from 'path';
import {
    VS_DASHBOARDS_CONFIG_KEY,
    dashboardDefToConfigValue,
    isValidWidget,
    rollupScopeError,
    uniqueDashboardName,
    type DashboardDef,
    type DashboardLayout,
    type DashboardMode,
    type DashboardWidget,
    type CheckWidget,
    type GateWidget,
    type KpisWidget,
    type PlotWidget,
    type StatWidget
} from './dashboard';

const requireLayout = createRequire(__filename);
const layoutJs = requireLayout(path.join(__dirname, '..', 'media', 'dashboard-layout.js')) as {
    DEFAULT_DASHBOARD_COLUMNS: number;
    defaultMinSpan(type: string | undefined): number;
    effectiveMinSpan(widget: { type?: string; minSpan?: number }, columns?: number): number;
    setWidgetSpan<T extends { type?: string; span?: number; minSpan?: number }>(
        widget: T,
        span: number,
        columns?: number
    ): T;
    clampWidgetSpans<T>(widgets: T[], columns?: number): T[];
    gateKickerLabel(g: GateWidget): string;
    checkEditsLimits(widget: {
        type?: string;
        limits?: unknown;
        timing?: unknown;
        when?: unknown;
        value?: unknown;
    }): boolean;
    COMPARE_OP_CHOICES: string[];
    compareOpLabel(op: string | undefined): string;
    compareCheckValue(
        columnExpr: string,
        literalJs: string,
        op: string | undefined,
        latest: boolean
    ): { value: string; detail: string };
    parseCompareCheck(expr: string | undefined): {
        column: string;
        op: string;
        literal: string;
        numericLiteral: boolean;
        latest: boolean;
    } | null;
    compareCheckLabel(column: string, op: string | undefined, token: string | number, latest: boolean): string;
    compareCheckLabelTracks(
        label: string | undefined,
        column: string,
        op: string | undefined,
        token: string | number,
        latest: boolean
    ): boolean;
    effectiveDashboardColumns(columns?: number): number;
};

/** Column count used when a dashboard omits `columns`. */
export const DEFAULT_DASHBOARD_COLUMNS = layoutJs.DEFAULT_DASHBOARD_COLUMNS;

export const defaultMinSpan = layoutJs.defaultMinSpan;
export const effectiveMinSpan = layoutJs.effectiveMinSpan;
export const setWidgetSpan = layoutJs.setWidgetSpan;

export function gateKickerLabel(g: GateWidget): string {
    return layoutJs.gateKickerLabel(g);
}

/** True when Edit layout should show Min / Max / Warn on this check. */
export function checkEditsLimits(widget: {
    type?: string;
    limits?: unknown;
    timing?: unknown;
    when?: unknown;
    value?: unknown;
}): boolean {
    return layoutJs.checkEditsLimits(widget);
}

/** Equals / Latest equals: UI operator, or `==` when the value is not one of the six. */
export function compareOpLabel(op: string | undefined): string {
    return layoutJs.compareOpLabel(op);
}

/** Expression body for an Equals or Latest equals check. */
export function compareCheckValue(
    columnExpr: string,
    literalJs: string,
    op: string | undefined,
    latest: boolean
): { value: string; detail: string } {
    return layoutJs.compareCheckValue(columnExpr, literalJs, op, latest);
}

/** Column, operator, and literal from an Equals / Latest equals expression. */
export function parseCompareCheck(expr: string | undefined): {
    column: string;
    op: string;
    literal: string;
    numericLiteral: boolean;
    latest: boolean;
} | null {
    return layoutJs.parseCompareCheck(expr);
}

export function compareCheckLabel(
    column: string,
    op: string | undefined,
    token: string | number,
    latest: boolean
): string {
    return layoutJs.compareCheckLabel(column, op, token, latest);
}

export function compareCheckLabelTracks(
    label: string | undefined,
    column: string,
    op: string | undefined,
    token: string | number,
    latest: boolean
): boolean {
    return layoutJs.compareCheckLabelTracks(label, column, op, token, latest);
}

export function clampWidgetSpans<T>(widgets: T[], columns?: number): T[] {
    return layoutJs.clampWidgetSpans(widgets, columns);
}

/** Must match `ROW_NUM_NAME` in vsplotter.ts (avoid importing that module here). */
const ROW_INDEX_NAME = '<Row>';

/** Optional widget `id` pattern (schema + isValidWidget). */
export const WIDGET_ID_PATTERN = /^[a-zA-Z0-9._-]+$/;

export type GenericDashboardKind = 'stats' | 'numeric' | 'categories';

export type LayoutDraft = {
    widgets: DashboardWidget[];
    columns?: number;
    layout?: DashboardLayout;
    x?: string;
    title?: string;
    /**
     * Authored `match` regex. `null` or `''` clears a stored pattern.
     * Omit when the user did not change it.
     */
    match?: string | null;
    mode?: DashboardMode;
};

export const DASHBOARD_MODES = ['per-file', 'aggregate', 'both', 'sections', 'composite'] as const;

export function isDashboardMode(v: unknown): v is DashboardMode {
    return typeof v === 'string' && (DASHBOARD_MODES as readonly string[]).includes(v);
}

/** Undefined when `match` is empty or a valid regular expression. */
export function invalidMatchReason(match: string): string | undefined {
    if (!match) {
        return undefined;
    }
    try {
        new RegExp(match);
        return undefined;
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return `match is not a valid regular expression (${detail})`;
    }
}

/** First invalid widget, named by index and type. */
export function invalidWidgetsReason(widgets: unknown): string | undefined {
    if (!Array.isArray(widgets)) {
        return 'widgets are missing';
    }
    for (let i = 0; i < widgets.length; i++) {
        if (!isValidWidget(widgets[i])) {
            const raw = widgets[i];
            const t = raw && typeof raw === 'object' && 'type' in raw ? (raw as { type?: unknown }).type : undefined;
            const typeBit = typeof t === 'string' && t ? ` (type "${t}")` : '';
            return `widget #${i + 1}${typeBit} is invalid`;
        }
    }
    return undefined;
}

/** Why a host save must be rejected. Undefined when Edit layout is allowed. */
export function layoutSaveBlockedReason(def: DashboardDef): string | undefined {
    const flags = dashboardEditorFlags(def);
    if (flags.enabled) {
        return undefined;
    }
    if (flags.includeLocked) {
        return 'Included packs are read-only in this version.';
    }
    if (def.html || def.hook) {
        return 'HTML and hook dashboards cannot be edited as JSON layout.';
    }
    return 'This dashboard cannot be edited as JSON layout.';
}

/** Ephemeral canvases and names missing from the workspace file use Save as. */
export function shouldSaveLayoutAs(def: DashboardDef, config: Record<string, unknown>): boolean {
    return def.ephemeral === true || !workspaceHasDashboardEntry(config, def.name);
}

/** JSON of `__dashboards__[name]`, or undefined when that entry is absent. */
export function dashboardConfigEntryJson(
    config: Record<string, unknown>,
    name: string
): string | undefined {
    const dashboardsRaw = config[VS_DASHBOARDS_CONFIG_KEY];
    if (!dashboardsRaw || typeof dashboardsRaw !== 'object' || Array.isArray(dashboardsRaw)) {
        return undefined;
    }
    const entry = (dashboardsRaw as Record<string, unknown>)[name];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return undefined;
    }
    return JSON.stringify(entry);
}

/**
 * True when the on-disk entry still matches the snapshot taken when the panel opened.
 * A missing snapshot allows the save (the panel had nothing to compare).
 */
export function dashboardEntryUnchanged(
    before: string | undefined,
    config: Record<string, unknown>,
    name: string
): boolean {
    if (before === undefined) {
        return true;
    }
    return before === dashboardConfigEntryJson(config, name);
}

/**
 * Drop layout/title/columns/x/match/mode that the host filled into the webview payload
 * and the user did not change, so Save does not write those defaults into the file.
 */
export function pruneHostFilledLayoutFields(def: DashboardDef, draft: LayoutDraft): LayoutDraft {
    const next: LayoutDraft = { widgets: draft.widgets };
    if (typeof draft.columns === 'number' && draft.columns !== def.columns) {
        next.columns = draft.columns;
    }
    if (draft.layout && draft.layout !== def.layout) {
        if (!(def.layout === undefined && draft.layout === 'grid')) {
            next.layout = draft.layout;
        }
    }
    if (typeof draft.x === 'string' && draft.x !== def.x) {
        next.x = draft.x;
    }
    if (typeof draft.title === 'string') {
        const trimmed = draft.title.trim();
        const filled = def.title || def.name;
        const unchanged =
            trimmed === (def.title || '') ||
            (def.title === undefined && (trimmed === filled || trimmed === ''));
        if (!unchanged) {
            next.title = trimmed;
        }
    }
    if (typeof draft.match === 'string') {
        const trimmed = draft.match.trim();
        const prev = def.match ?? '';
        if (trimmed !== prev) {
            next.match = trimmed === '' ? null : trimmed;
        }
    } else if (draft.match === null && def.match) {
        next.match = null;
    }
    if (draft.mode && isDashboardMode(draft.mode)) {
        const prev = def.mode || 'per-file';
        if (draft.mode !== prev) {
            next.mode = draft.mode;
        }
    }
    return next;
}

/** Parse a layout-save message. `match` may be `''` to clear the pattern. */
export function layoutDraftFromMessage(message: {
    widgets?: unknown;
    columns?: unknown;
    layout?: unknown;
    x?: unknown;
    title?: unknown;
    match?: unknown;
    mode?: unknown;
}): { draft?: LayoutDraft; error?: string } {
    const widgetError = invalidWidgetsReason(message.widgets);
    if (widgetError || !Array.isArray(message.widgets)) {
        return { error: widgetError || 'widgets are missing' };
    }
    const draft: LayoutDraft = { widgets: message.widgets };
    if (typeof message.columns === 'number' && Number.isFinite(message.columns)) {
        draft.columns = message.columns;
    }
    if (message.layout === 'grid' || message.layout === 'rows' || message.layout === 'columns') {
        draft.layout = message.layout;
    }
    if (typeof message.x === 'string') {
        draft.x = message.x;
    }
    if (typeof message.title === 'string') {
        draft.title = message.title;
    }
    if (message.match !== undefined && message.match !== null) {
        if (typeof message.match !== 'string') {
            return { error: 'match must be a string' };
        }
        const trimmed = message.match.trim();
        const reason = invalidMatchReason(trimmed);
        if (reason) {
            return { error: reason };
        }
        draft.match = trimmed;
    }
    if (message.mode !== undefined && message.mode !== null && message.mode !== '') {
        if (!isDashboardMode(message.mode)) {
            return { error: `mode "${String(message.mode)}" is not a dashboard mode` };
        }
        draft.mode = message.mode;
    }
    return { draft };
}

export type ApplyLayoutDraftResult =
    | { ok: true; config: Record<string, unknown> }
    | { ok: false; reason: string };

export type DashboardEditorFlags = {
    enabled: boolean;
    includeLocked: boolean;
    ephemeral: boolean;
};

const X_COLUMN_CANDIDATES = ['Time', 'Date', 'timestamp', 'Timestamp', 'datetime', 'Datetime', 'X', 'x', 't'];

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function cloneJson<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T;
}

function widgetTitle(w: DashboardWidget): string {
    const anyW = w as DashboardWidget & { title?: string; label?: string; text?: string };
    if (typeof anyW.title === 'string' && anyW.title.trim()) {
        return anyW.title.trim();
    }
    if (typeof anyW.label === 'string' && anyW.label.trim()) {
        return anyW.label.trim();
    }
    if (w.type === 'markdown' && typeof anyW.text === 'string') {
        const line = anyW.text.split('\n').find(s => s.trim()) || 'markdown';
        return line.replace(/^#+\s*/, '').slice(0, 40);
    }
    if (w.type === 'kpis') {
        return 'KPIs';
    }
    if (w.type === 'verdict') {
        return 'Verdict';
    }
    if (w.type === 'rollup') {
        return 'Rollup';
    }
    if (w.type === 'gate') {
        return 'Gate';
    }
    return w.type;
}

/** True when `id` is a valid optional widget id (missing is ok). */
export function isValidWidgetId(id: unknown): boolean {
    return typeof id === 'string' && id.length > 0 && WIDGET_ID_PATTERN.test(id);
}

/** Slug a label into a widget id stem (`stat-peak-temp`). */
export function slugifyWidgetId(raw: string): string {
    const s = String(raw || '')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    return s || 'widget';
}

/** Assign unique `id`s to widgets that lack one (or collide). Does not mutate the input array. */
export function ensureWidgetIds(widgets: DashboardWidget[]): DashboardWidget[] {
    const used = new Set<string>();
    const out: DashboardWidget[] = [];
    for (const w of widgets) {
        const copy = { ...w } as DashboardWidget;
        const existing = typeof copy.id === 'string' && isValidWidgetId(copy.id) ? copy.id : '';
        let id = existing && !used.has(existing) ? existing : '';
        if (!id) {
            const stem = slugifyWidgetId(`${copy.type}-${widgetTitle(copy)}`);
            id = stem;
            let n = 2;
            while (used.has(id)) {
                id = `${stem}-${n++}`;
            }
        }
        used.add(id);
        copy.id = id;
        out.push(copy);
    }
    return out;
}

export function reorderWidgets<T>(widgets: T[], from: number, to: number): T[] {
    const list = widgets.slice();
    if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < 0 ||
        to < 0 ||
        from >= list.length ||
        to >= list.length ||
        from === to
    ) {
        return list;
    }
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    return list;
}

/** Editor chrome flags posted on the dashboard payload. */
export function dashboardEditorFlags(def: DashboardDef): DashboardEditorFlags {
    const includeLocked = Array.isArray(def.include) && def.include.length > 0;
    const jsonCanvas = !def.html && !def.hook && Array.isArray(def.widgets);
    return {
        enabled: jsonCanvas && !includeLocked,
        includeLocked,
        ephemeral: def.ephemeral === true
    };
}

/** True when `__dashboards__[name]` exists in workspace config. */
export function workspaceHasDashboardEntry(
    config: Record<string, unknown>,
    name: string
): boolean {
    if (!name) {
        return false;
    }
    const dashboardsRaw = config[VS_DASHBOARDS_CONFIG_KEY];
    if (!dashboardsRaw || typeof dashboardsRaw !== 'object' || Array.isArray(dashboardsRaw)) {
        return false;
    }
    const entry = (dashboardsRaw as Record<string, unknown>)[name];
    return !!entry && typeof entry === 'object' && !Array.isArray(entry);
}

/**
 * Show Sample Dashboard opens bundled defs that are not workspace entries.
 * Mark JSON canvases (no html / hook / include) ephemeral so Edit layout uses **Save as**.
 */
export function markSampleJsonDashboardEphemeral(def: DashboardDef): DashboardDef {
    if (def.html || def.hook || (Array.isArray(def.include) && def.include.length > 0)) {
        return def;
    }
    return { ...def, ephemeral: true };
}

/**
 * Write a layout draft onto `__dashboards__[name]`.
 * Include / html / hook dashboards are rejected (v1 does not inline packs).
 */
export function applyLayoutDraftToConfig(
    config: Record<string, unknown>,
    name: string,
    draft: LayoutDraft
): ApplyLayoutDraftResult {
    if (!name || typeof name !== 'string') {
        return { ok: false, reason: 'dashboard name is required' };
    }
    const next = cloneJson(config);
    const dashboardsRaw = next[VS_DASHBOARDS_CONFIG_KEY];
    if (!dashboardsRaw || typeof dashboardsRaw !== 'object' || Array.isArray(dashboardsRaw)) {
        return { ok: false, reason: `dashboard "${name}" is not registered under __dashboards__.` };
    }
    const dashboards = dashboardsRaw as Record<string, unknown>;
    const entry = dashboards[name];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, reason: `no __dashboards__ entry named "${name}".` };
    }
    const entryObj = entry as Record<string, unknown>;
    if (entryObj.include !== undefined) {
        return { ok: false, reason: 'Included packs are read-only in this version.' };
    }
    if (entryObj.html !== undefined || entryObj.hook !== undefined) {
        return { ok: false, reason: 'HTML and hook dashboards cannot be edited as JSON layout.' };
    }
    const widgetError = invalidWidgetsReason(draft.widgets);
    if (widgetError) {
        return { ok: false, reason: widgetError };
    }
    if (typeof draft.match === 'string' && draft.match.trim()) {
        const matchError = invalidMatchReason(draft.match.trim());
        if (matchError) {
            return { ok: false, reason: matchError };
        }
    }
    if (draft.mode !== undefined && !isDashboardMode(draft.mode)) {
        return { ok: false, reason: `mode "${String(draft.mode)}" is not a dashboard mode` };
    }
    const scopeErr = rollupScopeError(draft.widgets);
    if (scopeErr) {
        return { ok: false, reason: scopeErr };
    }
    const columnSource = typeof draft.columns === 'number'
        ? draft.columns
        : (typeof entryObj.columns === 'number' ? entryObj.columns : undefined);
    entryObj.widgets = cloneJson(ensureWidgetIds(clampWidgetSpans(draft.widgets, columnSource)));
    if (draft.columns !== undefined) {
        entryObj.columns = draft.columns;
    }
    if (draft.layout !== undefined) {
        entryObj.layout = draft.layout;
    }
    if (draft.x !== undefined) {
        entryObj.x = draft.x;
    }
    if (draft.title !== undefined) {
        const trimmed = draft.title.trim();
        if (!trimmed) {
            delete entryObj.title;
        } else {
            entryObj.title = trimmed;
        }
    }
    if (draft.match !== undefined) {
        const trimmed = typeof draft.match === 'string' ? draft.match.trim() : '';
        if (!trimmed) {
            delete entryObj.match;
        } else {
            entryObj.match = trimmed;
        }
    }
    if (draft.mode !== undefined) {
        entryObj.mode = draft.mode;
    }
    next[VS_DASHBOARDS_CONFIG_KEY] = dashboards;
    return { ok: true, config: next };
}

/** Insert (or replace) a dashboard def under `__dashboards__`. */
export function insertDashboardConfigEntry(
    config: Record<string, unknown>,
    name: string,
    def: DashboardDef
): ApplyLayoutDraftResult {
    if (!name) {
        return { ok: false, reason: 'dashboard name is required' };
    }
    const next = cloneJson(config);
    const dashboardsRaw = next[VS_DASHBOARDS_CONFIG_KEY];
    const dashboards: Record<string, unknown> =
        dashboardsRaw && typeof dashboardsRaw === 'object' && !Array.isArray(dashboardsRaw)
            ? { ...(dashboardsRaw as Record<string, unknown>) }
            : {};
    const widgets = ensureWidgetIds(def.widgets || []);
    const scopeErr = rollupScopeError(widgets);
    if (scopeErr) {
        return { ok: false, reason: scopeErr };
    }
    const persistable: DashboardDef = {
        ...def,
        name,
        widgets
    };
    delete persistable.ephemeral;
    dashboards[name] = dashboardDefToConfigValue(persistable);
    next[VS_DASHBOARDS_CONFIG_KEY] = dashboards;
    return { ok: true, config: next };
}

/**
 * `run_001.csv` → `(?:^|[\\/])run_001\\.csv$`.
 * Matches that basename at the start of the path or after a slash, so `myrun_001.csv` does not match.
 */
export function basenameAnchoredMatch(filePath: string): string {
    const escaped = path.basename(filePath).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return `(?:^|[\\\\/])${escaped}$`;
}

/** Unique `__dashboards__` key from a preferred label. */
export function uniqueDashboardConfigName(
    preferred: string,
    config: Record<string, unknown>
): string {
    const dashboardsRaw = config[VS_DASHBOARDS_CONFIG_KEY];
    const keys =
        dashboardsRaw && typeof dashboardsRaw === 'object' && !Array.isArray(dashboardsRaw)
            ? Object.keys(dashboardsRaw as Record<string, unknown>)
            : [];
    return uniqueDashboardName(preferred, new Set(keys));
}

/**
 * Multi-file / comparison defs keep their selectors.
 * A single file with no match/glob/baseline gets a basename match, even if mode is not per-file.
 */
export function saveAsPreservesSelectors(def: DashboardDef): boolean {
    if (Array.isArray(def.files) && def.files.length > 1) {
        return true;
    }
    if (def.glob || def.baseline) {
        return true;
    }
    return !!(def.match && def.mode && def.mode !== 'per-file');
}

/** Strip runtime-only fields. Single-file defs get a basename `match`; multi-file defs keep selectors. */
export function dashboardDefForSaveAs(def: DashboardDef, filePath: string): DashboardDef {
    const columns = def.columns === undefined
        ? DEFAULT_DASHBOARD_COLUMNS
        : layoutJs.effectiveDashboardColumns(def.columns);
    const widgets = ensureWidgetIds(clampWidgetSpans(def.widgets || [], columns));
    const out: DashboardDef = {
        name: def.name,
        title: def.title,
        mode: def.mode || 'per-file',
        columns,
        x: def.x,
        widgets,
        fileExplorer: def.fileExplorer !== false
    };
    if (def.layout) {
        out.layout = def.layout;
    }
    if (saveAsPreservesSelectors(def)) {
        if (def.match !== undefined) {
            out.match = def.match;
        }
        if (def.glob !== undefined) {
            out.glob = def.glob;
        }
        if (def.files && def.files.length > 1) {
            out.files = cloneJson(def.files);
        }
        if (def.baseline) {
            out.baseline = def.baseline;
        }
        if (def.toc !== undefined) {
            out.toc = def.toc;
        }
    } else if (def.match) {
        out.match = def.match;
    } else if (filePath) {
        out.match = basenameAnchoredMatch(filePath);
    }
    if (def.params) {
        out.params = cloneJson(def.params);
    }
    if (def.report) {
        out.report = cloneJson(def.report);
    }
    return out;
}

export function inferDashboardXColumn(headers: string[]): string | undefined {
    const list = (headers || []).filter(h => h && h !== ROW_INDEX_NAME);
    for (const c of X_COLUMN_CANDIDATES) {
        if (list.includes(c)) {
            return c;
        }
    }
    return undefined;
}

/** True when a header is safe inside `col('…')` (skip exotic quoting in v1). */
export function isSimpleColName(name: string): boolean {
    return typeof name === 'string' && name.length > 0 && !name.includes("'");
}

export function colExpr(name: string): string {
    return `col('${name}')`;
}

export function inferColumnKinds(args: {
    headers: string[];
    rows?: Array<Record<string, unknown>>;
    columnTypes?: Record<string, string>;
}): { numericColumns: string[]; categoricalColumns: string[] } {
    const headers = (args.headers || []).filter(h => h && h !== ROW_INDEX_NAME && isSimpleColName(h));
    const numeric: string[] = [];
    const categorical: string[] = [];
    const rows = args.rows || [];
    const types = args.columnTypes || {};

    for (const h of headers) {
        const declared = types[h];
        if (declared === 'number') {
            numeric.push(h);
            continue;
        }
        if (declared === 'datetime') {
            continue;
        }
        if (declared === 'text') {
            categorical.push(h);
            continue;
        }
        let num = 0;
        let str = 0;
        const seen = new Set<string>();
        for (const row of rows) {
            const v = row[h];
            if (v === null || v === undefined || v === '') {
                continue;
            }
            if (typeof v === 'number' && Number.isFinite(v)) {
                num++;
                continue;
            }
            const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
            if (Number.isFinite(n) && String(n) === String(v).trim()) {
                num++;
            } else {
                str++;
                seen.add(String(v));
            }
        }
        if (num > str && num > 0) {
            numeric.push(h);
        } else if (str > 0) {
            const uniqueOk = seen.size <= 20 || seen.size / Math.max(1, str) <= 0.5;
            if (uniqueOk) {
                categorical.push(h);
            }
        }
    }
    return { numericColumns: numeric, categoricalColumns: categorical };
}

function capGridColumns(headers: string[], x: string | undefined, extra: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (h: string | undefined) => {
        if (!h || h === ROW_INDEX_NAME || seen.has(h) || !isSimpleColName(h)) {
            return;
        }
        seen.add(h);
        out.push(h);
    };
    add(x);
    for (const h of extra) {
        add(h);
    }
    for (const h of headers) {
        add(h);
        if (out.length >= 8) {
            break;
        }
    }
    return out;
}

function kpisFromNumeric(
    numeric: string[],
    reducers: Array<'max' | 'min' | 'mean'>,
    cap: number
): KpisWidget {
    const items: Array<StatWidget | CheckWidget> = [];
    for (const col of numeric) {
        if (items.length >= cap) {
            break;
        }
        const reducer = reducers[items.length % reducers.length];
        const label =
            reducer === 'max' ? `Peak ${col}` : reducer === 'min' ? `Min ${col}` : `Mean ${col}`;
        items.push({
            type: 'stat',
            label,
            value: `${reducer}(${colExpr(col)})`,
            format: '2'
        });
    }
    return {
        type: 'kpis',
        id: 'kpis-band',
        span: 4,
        minSpan: 3,
        items
    };
}

/**
 * Schema-agnostic starter dashboard bound to one file (ephemeral until Save as).
 */
export function buildGenericDashboardDef(args: {
    kind: GenericDashboardKind;
    filePath: string;
    headers: string[];
    numericColumns: string[];
    categoricalColumns: string[];
}): DashboardDef {
    const base = path.basename(args.filePath);
    const headers = (args.headers || []).filter(h => h && h !== ROW_INDEX_NAME);
    const numeric = args.numericColumns.filter(isSimpleColName);
    const categorical = args.categoricalColumns.filter(isSimpleColName);
    const x = inferDashboardXColumn(headers) || ROW_INDEX_NAME;
    const yPlot = numeric.filter(c => c !== x).slice(0, 6);
    const gridCols = capGridColumns(headers, x === ROW_INDEX_NAME ? undefined : x, numeric);

    const kindLabel =
        args.kind === 'stats'
            ? 'Quick stats'
            : args.kind === 'numeric'
              ? 'Numeric overview'
              : 'Categories';

    const widgets: DashboardWidget[] = [
        {
            type: 'markdown',
            span: 4,
            text: `# ${kindLabel} — {{file.basename}}\n**Rows:** {{data.rowCount}}`
        }
    ];

    if (args.kind === 'stats' || args.kind === 'numeric') {
        if (numeric.length) {
            widgets.push(kpisFromNumeric(numeric, ['max', 'min', 'mean'], 8));
        }
        if (args.kind === 'numeric') {
            widgets.push({
                type: 'verdict',
                span: 4,
                minSpan: 3,
                title: 'Overall'
            });
            if (yPlot.length) {
                widgets.push({
                    type: 'plot',
                    span: 4,
                    title: yPlot.length === 1 ? yPlot[0] : `${yPlot[0]} + ${yPlot.length - 1} more`,
                    x,
                    y: yPlot
                } as PlotWidget);
            }
        }
        widgets.push({
            type: 'grid',
            span: 4,
            title: 'Data',
            userOptions: { visibleColumns: gridCols }
        });
    } else {
        const cat = categorical[0];
        if (cat) {
            widgets.push({
                type: 'stat',
                span: 2,
                label: `${cat} transitions`,
                value: `transitions(${colExpr(cat)}).length`
            });
            widgets.push({
                type: 'events',
                span: 4,
                title: `${cat} transitions`,
                value: `transitions(${colExpr(cat)})`
            });
        }
        if (yPlot.length) {
            widgets.push({
                type: 'plot',
                span: 4,
                title: yPlot[0],
                x,
                y: yPlot.slice(0, 3)
            } as PlotWidget);
        }
        widgets.push({
            type: 'grid',
            span: 4,
            title: 'Data',
            userOptions: { visibleColumns: capGridColumns(headers, cat, yPlot) }
        });
    }

    return {
        name: `${kindLabel} · ${base}`,
        title: `${kindLabel} · ${base}`,
        ephemeral: true,
        fileExplorer: false,
        mode: 'per-file',
        layout: 'grid',
        columns: 4,
        x: x === ROW_INDEX_NAME ? undefined : x,
        files: [args.filePath],
        widgets: ensureWidgetIds(widgets)
    };
}

export function genericDashboardPickLabel(kind: GenericDashboardKind): string {
    if (kind === 'stats') {
        return 'Quick stats';
    }
    if (kind === 'numeric') {
        return 'Numeric overview';
    }
    return 'Categories';
}

/** Project a gate widget onto a plot (shared limits / Y / annotations). */
export function gateToPlotWidget(g: GateWidget): PlotWidget {
    const y =
        Array.isArray(g.y) && g.y.length
            ? g.y
            : g.limits?.column
              ? [g.limits.column]
              : undefined;
    const plot: PlotWidget = {
        type: 'plot',
        id: g.id,
        span: g.span,
        source: g.source,
        title: g.title,
        x: g.x,
        y,
        opts: g.opts,
        annotations: g.annotations,
        sigmaBounds: g.sigmaBounds,
        referenceLines: g.referenceLines
    };
    if (g.limits) {
        plot.limits = g.limits;
    }
    return plot;
}

function primaryGateCheck(g: GateWidget): CheckWidget | undefined {
    const hasValue = typeof g.value === 'string' && g.value.length > 0;
    const hasLimits = g.limits !== undefined;
    const hasTiming = g.timing !== undefined;
    const hasWhen = g.when !== undefined;
    if (!hasValue && !hasLimits && !hasTiming && !hasWhen) {
        return undefined;
    }
    const check: CheckWidget = {
        type: 'check',
        id: g.id ? `${g.id}-check` : undefined,
        label: g.label || g.title || 'Gate',
        source: g.source,
        format: g.format,
        severity: g.severity,
        detail: g.detail,
        detailPass: g.detailPass,
        detailFail: g.detailFail,
        detailWarn: g.detailWarn,
        link: g.id
    };
    if (hasLimits) {
        check.limits = g.limits;
    }
    if (hasTiming) {
        check.timing = g.timing;
    }
    if (hasWhen) {
        check.when = g.when;
    }
    if (hasValue) {
        check.value = g.value;
    }
    return check;
}

/** Primary + extra checks owned by a gate card. */
export function gateToCheckWidgets(g: GateWidget): CheckWidget[] {
    const out: CheckWidget[] = [];
    const primary = primaryGateCheck(g);
    if (primary) {
        out.push(primary);
    }
    if (Array.isArray(g.checks)) {
        for (const c of g.checks) {
            if (c && c.type === 'check') {
                out.push({ ...c, source: c.source || g.source, link: c.link || g.id });
            }
        }
    }
    return out;
}

/** Flatten JSON widgets to check widgets (gate + kpis nested). */
export function collectCheckWidgets(widgets: DashboardWidget[] | undefined): CheckWidget[] {
    if (!widgets || !widgets.length) {
        return [];
    }
    const out: CheckWidget[] = [];
    for (const w of widgets) {
        if (!w) {
            continue;
        }
        if (w.type === 'check') {
            out.push(w);
        } else if (w.type === 'gate') {
            out.push(...gateToCheckWidgets(w));
        } else if (w.type === 'kpis' && Array.isArray(w.items)) {
            for (const item of w.items) {
                if (item && item.type === 'check') {
                    out.push(item);
                }
            }
        }
    }
    return out;
}

/** Flatten JSON widgets to plot widgets (gate projects to a plot). */
export function collectPlotWidgets(widgets: DashboardWidget[] | undefined): PlotWidget[] {
    if (!widgets || !widgets.length) {
        return [];
    }
    const out: PlotWidget[] = [];
    for (const w of widgets) {
        if (!w) {
            continue;
        }
        if (w.type === 'plot') {
            out.push(w);
        } else if (w.type === 'gate') {
            out.push(gateToPlotWidget(w));
        }
    }
    return out;
}

export function isKpisWidget(w: unknown): w is KpisWidget {
    return isPlainObject(w) && w.type === 'kpis';
}
