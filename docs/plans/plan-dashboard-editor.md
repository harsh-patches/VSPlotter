# Plan — JSON dashboard editor + Open Dashboard from CSV

**Status: proposed.** Review this document before implementing. Do not start coding until the decisions in §1 and the open questions in §14 are accepted (or explicitly overridden).

**Outcome:** a JSON dashboard panel can enter **Edit layout**, reshape widgets against live data, and **Save** or **Cancel**. Right-clicking a CSV (same places as Create Plot / Create Grid) can **Open Dashboard** for that file, including a few schema-agnostic bundled starters that do not write config until the user saves.

**Why:** dashboards are code-authored (`widgets` in `.vscode/vsplotter.json`, HTML fragments, or JS hooks). Plots and grids already open from a file with zero config. The only in-panel dashboard write-back today is **Save params**. Matching registered dashboards already nest under File Explorer files; the file itself still has no Open Dashboard action, and there is no generic “stats for *this* CSV” path.

This is **not** a Grafana 12-column tile board, a visual HTML designer, or a hook IDE. Product discussion that led here: Notion-like **rows of cards**, explicit Edit mode, ephemeral draft, JSON-first canvas.

---

## 0. Product summary

**View mode (default)** stays a report: toolbar (file, params, Live, Export), no handles, plot drag still zooms. HTML Feature Showcase / Run Report look unchanged.

**Edit layout** (JSON dashboards only in this plan):

- Palette of data-aware widgets (Peak of `Temp`, not generic “Stat”).
- Row drop targets: drop onto a row to sit beside neighbors; drop on a between-rows line for a new full-width row.
- Discrete widths (`span` vs dashboard `columns`), not pixel placement.
- Click a card → inspector (label, columns, limits, `source`, format). Raw JSON is Advanced.
- Outline list for reorder (and the only sane mover in a narrow VS Code split).
- File switcher still works: the draft is the **template**, rebound to the selected CSV.

**Save / Cancel:** see §4. Disk does not change until Save.

**Open Dashboard on a CSV:** workspace matches first, then bundled generic starters bound to that file. Generics are ephemeral; **Save as** registers them under `__dashboards__`. Do **not** auto-nest generics under every File Explorer file.

---

## 1. Design decisions

Lock these unless review says otherwise.

### 1.1 JSON canvas only

The layout editor round-trips a widget **array**. That exists for JSON `widgets` (and `localWidgets` when `include` is set). HTML is CSS around `<vsp-*>`; rewriting it from a drag would destroy Feature Showcase. Hooks append widgets in code; there is no list to persist.

| Layer | This plan |
|---|---|
| JSON `widgets` | Full Edit: move, add, inspect, Save / Cancel |
| JSON `include` | Edit **local** widgets only. Included packs stay packs. No silent inlining on Save (`dashboardDefToConfigValue` already writes `localWidgets`) |
| HTML `<vsp-include>` islands | **Out of v1** (they are JSON grids, but hydration + persist is a second seam). Document as follow-up |
| HTML template body | No Edit toggle (or disabled with a one-line reason). **Edit Dashboard Settings** still opens the `.html` file |
| JS `hook` | No visual layout. Params / Live / Export unchanged |

`mode: per-file` / `composite` / `sections` are in scope (always edit the template, not one section clone). `aggregate` and the aggregate half of `both` are **not** a drag canvas — they are derived tables. If Edit is on in `both`, only the per-file widget list is editable.

### 1.2 Notion rows, not 2-D tiles

Keep `layout: "grid" | "rows" | "columns"` and widget `span` (schema max **4**, CSS `.span-2` / `.span-3` / `.span-4` in `media/dashboard.html`). Do **not** add `col` / `row` / `rowSpan` / pixel `x,y` in this plan.

Width chips map to `span` relative to `payload.columns` (clamp as `widgetShell` already does). Height: optional `minHeight` on plot/grid widgets is a **follow-up**, not v1.

### 1.3 Ephemeral draft until Save

Mirror **Save params**: live values re-render without writing `.vscode/vsplotter.json` until an explicit save.

- Entering Edit snapshots the persistable def (widgets or `localWidgets`, `columns`, `layout`, `x`, `title`, `params` defaults if the inspector changes them).
- Cancel / Revert restores the snapshot and exits Edit.
- Save writes via `writeWorkspaceVsplotterConfigAndReload` (same helper as params / New Dashboard from Template).
- Close panel while dirty → Save / Don’t Save / Keep editing.
- File switcher keeps the draft and rebinds data.
- CSV Live refresh: pause while a drag is in progress; if dirty, do not apply a config-file reload on top of the draft (suppress or prompt). Live **data** ticks may still rebuild from cached tables **using the draft widgets**, not the on-disk def.

Revert does **not** undo CSV edits, plot zoom, or grid filters.

### 1.4 Immediate preview

Reuse `rerenderKeepingCache()` (`media/dashboard.js`) for expression / limits / label / reorder after DOM settle.

| Change | Mechanism |
|---|---|
| Reorder, span, duplicate, delete, label | Draft in memory; DOM move or cached re-render |
| Stat / check / events `value`, limits, format | Webview eval against cached tables (debounce typing ~300 ms) |
| Plot Y, decorations, subplots | Existing `plot` / `overlayPlot` RPC with the **draft** widget; tables already cached |
| `source` to a file already in the matched set | Cache hit |
| Dashboard `match` / `glob` / new unmatched file | Out of inspector v1 (Edit Dashboard Settings / JSON) |

### 1.5 Stable widget `id`

Runtime already slugs `widget.id` / title / label for check→plot links (`widgetShell`, `scrollToWidget`) but `id` is **not** on the TypeScript widget types or schema.

- Add optional `id?: string` to every widget type (or a shared base).
- `isValidWidget`: if present, non-empty string; `[a-zA-Z0-9._-]+` is enough.
- On first Edit (and on Save if missing), assign unique ids (`stat-peak-temp`, `plot-temp`, suffix `-2` on collision) so reorder/links survive title edits.
- Do not require ids on dashboards the user never opens in Edit (no migration rewrite of the whole workspace on activate).

### 1.6 Open Dashboard from a file is first-class; generics are not tree spam

Add `vsplotter.openDashboard` (or a thin wrapper) to the **same menus as Create Plot / Create Grid**:

- `explorer/context` when `resourceExtname` is a supported data file (not only `explorerResourceIsFolder`)
- `editor/title/context` for those files
- Plots tree `viewItem == file` (context; inline is optional — the tree is already busy)

Folder Open Dashboard stays folder-scoped. Nested registered dashboard leaves stay as they are (`attachFileExplorerDashboards`).

**Quick pick on a file:**

1. Registered defs whose `files` / `match` / `glob` hit this path (same matching as nesting).
2. Separator.
3. Bundled generics: **Quick stats**, **Numeric overview**, **Categories** (hide Categories if there is no string/enum-like column).
4. Optional: “New dashboard from template…” → existing `newDashboardFromTemplate` then bind files? Skip in v1 to keep the pick short.

Generics:

- Built at open time from headers + a cheap type sniff (`buildGenericDashboardDef` in `src/dashboard.ts`, unit-tested).
- `mode: "per-file"`, `files: [absPath]`, `layout: "grid"`, `columns: 4`.
- Infer X: `Time`, `Date`, `timestamp`, `X`, else row index (`ROW_NUM_NAME`).
- Cap plot Y at the first **6** numeric columns besides X.
- No fake `Temp ≤ 125` gates.
- **Ephemeral:** `ephemeral: true` on the in-memory def (not written). Save is **Save as workspace dashboard** (unique name, `match` derived from basename or exact `files` — prefer a basename-anchored `match` so the next sibling run can use it; review §14).
- **Do not** call `attachFileExplorerDashboards` for generics.

### 1.7 Editor chrome is IDE-only

CLI `vsplotter dash` / export HTML have no Edit toggle (same pattern as chart Settings: `data-ide-only`). Offline pages stay view-only. Saving layout is an IDE config write; CLI never needed it.

### 1.8 Pointer events

Plot widgets use uPlot drag-to-zoom; grids use column resize. Widget drag is **handle-only** (6-dot affordance), not the whole card. While Edit is on, plot zoom may stay enabled **except** when the pointer is on the handle or a drop target. Safer v1: disable plot pan/zoom while Edit is on (toolbar hint: “Exit Edit to zoom charts”). Prefer the safer v1.

---

## 2. Out of scope (this plan)

- 2-D `col`/`row` placement, GridStack, freeform overlap.
- Raising `WidgetSpan` above 4 or generating `.span-N` for `columns > 4`.
- Visual editing of HTML/CSS or hook source.
- Editing widgets that came from `include` packs in place (fork/eject is a follow-up).
- `<vsp-include>` island editor.
- Per-user layout overlay (always write the shared `__dashboards__` entry).
- Dragging files from the VS Code Explorer onto a dashboard to set `source`.
- Events-row → plot zoom / FAIL brush (valuable; separate plan).
- New widget types (sparkline, `<vsp-compare>`, verdict card as a widget).
- Boolean/text param types.

---

## 3. Data model

### 3.1 `id` on widgets (`src/dashboard.ts`)

Add `id?: string` to `MarkdownWidget`, `StatWidget`, `EventsWidget`, `PlotWidget`, `GridWidget`, `CheckWidget`, `CompareWidget` (or extract a `DashboardWidgetBase`).

`isValidWidget`: existing rules plus optional id.

`dashboardDefToConfigValue`: already deep-clones widgets; ids ride along.

### 3.2 Schema (`schemas/vsplotter.json`)

Add `id` to each widget definition (or a `$ref` fragment merged in). Keep `WidgetSpan` 1–4.

Do **not** persist `ephemeral` in the schema; it is a runtime flag on the panel’s `DashboardDef` clone.

### 3.3 Payload to the webview

Today the host posts `def.widgets`, `layout`, `columns`, `mode`, etc. Add:

```ts
editor?: {
    enabled: boolean;       // JSON widgets and not hook/html
    includeLocked: boolean; // true when def.include is set (local widgets only)
    ephemeral: boolean;     // generic / unsaved
};
```

HTML/hook: omit `editor` or `enabled: false`.

### 3.4 Generic def builder (new, testable)

New exports in `src/dashboard.ts` (keep `extension.ts` thin):

```ts
export type GenericDashboardKind = 'stats' | 'numeric' | 'categories';

export function inferDashboardXColumn(headers: string[]): string | undefined;

export function buildGenericDashboardDef(args: {
    kind: GenericDashboardKind;
    filePath: string;
    headers: string[];
    /** Headers that look numeric / datetime; string-like for categories. */
    numericColumns: string[];
    categoricalColumns: string[];
}): DashboardDef;
```

**Quick stats:** markdown title with `{{file.basename}}` / `{{data.rowCount}}`; one `stat` per numeric column (`max`/`min`/`mean` — cap at 12 stats); `grid` with `visibleColumns` capped.

**Numeric overview:** stats row + one `plot` (`x` inferred, `y` first 6 numerics) + `grid`.

**Categories:** for the first categorical column, `transitions(col('…')).length` stat, `events` table, optional numeric plot if any.

Use `col('Name')` with names escaped the same way other generated snippets do (prefer columns that don’t need exotic quoting in v1; skip headers with `'`).

---

## 4. Draft session (Save / Cancel)

### 4.1 Webview state

```js
let layoutDraft = null;      // { widgets, columns, layout, x, title } | null
let layoutSnapshot = null;   // same shape, taken on enter Edit
let layoutDirty = false;
```

Entering Edit: clone persistable widgets from `payload` (if `include`, the host must send `localWidgets` separately from expanded `widgets` — **required**. Today the webview only sees the expanded list).

**Host payload gap:** `parseDashboardsWithErrors` expands includes into `widgets` and keeps `localWidgets` on the def. Confirm `openDashboardPanel` posts both. If it only posts expanded `widgets`, Save would inline packs (bug). Fix: post `widgets` (render) + `localWidgets` + `include` (persist). Edit reorders **local** widgets and leaves included packs as a non-draggable “Included from …” block at the top (v1) or frozen in place.

Simplest v1 if include is messy: **disable Edit** when `include` is set, with status text “Included packs are read-only in this version.” Prefer that if posting `localWidgets` slips. Review §14.

### 4.2 Host messages

| Command | Direction | Action |
|---|---|---|
| `enterDashboardEdit` | webview → host | optional; or Edit is webview-only until Save |
| `saveDashboardLayout` | webview → host | `{ name, widgets, columns?, layout?, x?, title? }` |
| `saveDashboardLayoutAs` | webview → host | ephemeral: `{ suggestedName, def }` → unique `__dashboards__` key |
| `dashboardLayoutSaved` | host → webview | `{ ok, name }` clear dirty |
| `dashboardLayoutSaveFailed` | host → webview | toast already shown |

Cancel never talks to the host: restore snapshot, `rerenderKeepingCache`.

Persist implementation: clone `saveDashboardParamValues` in `src/extension.ts`. Read config, replace `dashboards[name].widgets` (or only local widgets + keep `include`). Use `dashboardDefToConfigValue` on a merged def so `html`/`hook` cannot appear by accident. `withConfigWatcherSuppressed` already exists.

Ephemeral Save as: `uniqueDashboardName`, then `writeWorkspaceVsplotterConfigAndReload`. Prompt for the map key (input box, default `Quick stats · <basename>`).

### 4.3 Dirty close

`panel.onDidDispose` cannot cancel dispose. Use `onDidChangeViewState` / intercept via a custom closer, **or** the pattern: listen to webview `beforeunload` is unreliable in VS Code webviews.

**Decision:** on host `panel.onDidDispose`, if the last message was dirty, we cannot restore the panel easily. **Better:** webview **Save** / **Cancel** are the exit ramps; switching Edit off when dirty prompts in the webview (`window.confirm` or a small modal matching plot Settings). Closing the tab with dirty: host tracks `layoutDirty` from `dashboardEditDirty { dirty }` pings; `onDidDispose` shows a warning toast “Dashboard layout changes were discarded” if dirty — not ideal.

**Preferred:** VS Code `WebviewPanel` doesn’t support `setContext` prevent-close. Track dirty on the host; register `onWillDispose` doesn’t exist. Practical v1: **prompt in the webview when turning Edit off**; closing the editor tab discards (toast). Document it. Follow-up: keep a backup draft in `workspaceState` keyed by dashboard name for “Restore unsaved layout?”

### 4.4 Config watcher vs dirty

If `.vscode/vsplotter.json` changes while dirty, do **not** replace the draft. Toast “Workspace config changed; Save will overwrite” / “Reload to discard your draft.” v1: ignore external edits until Save (Save overwrites) and mention in the toast on Save if mtime changed.

---

## 5. Phase 1 — Edit chrome + persist (no drag yet)

Smallest shippable slice: prove Save / Cancel / include safety.

**UI (`media/dashboard.html` / `dashboard.js`):**

- Toolbar button **Edit layout** (`data-ide-only`), hidden unless `payload.editor.enabled`.
- When on: outline (simple `<ol>` of widget titles), **Move up/down** buttons, span −/+, Duplicate, Delete.
- **Save** / **Cancel** in the toolbar (Cancel disabled when not dirty).
- Status: “Editing · unsaved” vs “Editing”.

**No palette, no inspector, no HTML5 drag** in this phase — keyboard/buttons prove the persist path.

**CSS:** `.dash-widget.is-editing` outline; don’t add handles yet.

**Tests:**

- `isValidWidget` accepts `id`.
- Helper `applyLayoutDraftToConfig(config, name, draft)` unit-tested: include dashboards don’t inline packs; missing entry fails; widgets round-trip.
- Host-free function in `src/dashboard.ts` preferred so `extension.ts` stays a wrapper.

**GUI shot:** `08l-dashboard-edit-reorder-buttons` on **Runs (per file)** or a tiny JSON fixture.

**Docs:** `docs/dashboard-json-widgets.md` + README Dashboards: Edit layout (JSON), Save / Cancel.

---

## 6. Phase 2 — Move widgets by drag

Depends on Phase 1 draft.

**Webview:**

- Drag handle on `.dash-widget` (Codicon `gripper`). `draggable="true"` on the handle only.
- HTML5 DnD on `.dash-grid-layout` / `.dash-rows-layout`: `dragover` / `drop` compute insert index from pointer vs widget midpoints; between-row drop = widget `span = columns`.
- Live refresh paused on `dragstart`, resumed on `dragend`.
- Outline items draggable the same way (sync to widget order).
- Keyboard: Alt+↑ / Alt+↓ reorder; optional.

**Safer plot zoom:** disable uPlot select/drag while `layoutDraft` is active (§1.8).

**Tests:** pure `reorderWidgets(widgets, from, to)` and `setWidgetSpan(widget, span, columns)` in `src/dashboard.ts` or a tiny `media/dashboard-layout.js` loaded in `vm` (see `dashboardHookRealm.test.ts`). Prefer TypeScript helpers the webview can call if we don’t want a new media file — **Decision: put reorder/span in `src/dashboard.ts` and duplicate a 20-line JS helper in `dashboard.js`**, *or* one `media/dashboard-layout.js` used by IDE only (CLI doesn’t edit). Prefer **one `media/dashboard-layout.js`** + `vm` tests so the webview doesn’t drift from TS. Even better: keep logic in `dashboard.js` functions and test via `vm` like hook realm.

**GUI shots:** `08m-dashboard-edit-drag`, `08n-dashboard-edit-outline`.

---

## 7. Phase 3 — Palette + inspector

Depends on Phase 1 (can parallelize with Phase 2 after draft exists).

**Palette:** from `payload.files[0]` headers (host already sends headers on tables). Items:

- Peak / min / mean of each numeric column
- Gate `col ≤ ?` (default max of a round number or empty requiring input)
- Plot X vs first numeric(s)
- Events: crossings / transitions when applicable
- Markdown / grid

Click or drag onto a drop target → `push` widget with new `id`, then `plot` RPC if needed.

**Inspector:** side panel (HTML/CSS in `dashboard.html`). Fields by `type`. Expression textarea with debounce. Live result line for stat/check. Plot: reuse concepts from chart Settings (Y checkboxes) but **do not** embed the full plot-settings modal in v1 — Y list + title + span is enough; decorations stay JSON Advanced.

**Check `link`:** dropdown of plot widget ids/titles.

**GUI shots:** `08o-dashboard-edit-palette`, `08p-dashboard-edit-inspector`.

---

## 8. Phase 4 — Open Dashboard from CSV + generics

Can start after Phase 1 persist exists (Save as). Palette not required for generics.

**`package.json` menus:** add `vsplotter.openDashboard` next to `createChart` / `createAGGrid` for data files. Keep folder `when` as-is (two menu entries with different `when` is fine).

**Command behavior** (`src/extension.ts` `vsplotter.openDashboard`):

If `arg` is a **file** Uri (not folder, not tree dashboard leaf):

1. Collect matching registered defs (reuse `listDashboardExplorerMatches` / `isSingleFileDashboard` logic).
2. Build generic picks via `buildGenericDashboardDef` after a header parse (`parseCSVHeaders` / existing lightweight peek — do not full-parse a 300 MB file; headers + `columnTypes` from first chunk or `UserSettings` parse options).
3. Quick pick. Selecting a registered def binds `files = [that file]` (same as nested leaf). Selecting a generic opens `openDashboardPanel(def, [file], …)` with `editor.ephemeral = true`.

If the workspace has **no** `__dashboards__`, skip the empty-state “add JSON” return **when a file Uri is present**; still offer generics + Show Sample Dashboard.

**Oversize gate:** generics still honor `maxFullEvalFileMb` / `oversizeOpen`.

**Save as** on ephemeral: Phase 1 message `saveDashboardLayoutAs`. After save, `editor.ephemeral = false`, nest under the file on next tree reload.

**Tests:** `buildGenericDashboardDef` fixtures (numeric-only CSV, mixed State column, weird headers). `extension.test.ts` menu `when` clauses include data-file Open Dashboard. Matching pick list unit-test with fake explorer paths.

**GUI shots:** `06e-explorer-file-open-dashboard`, `08q-dashboard-generic-stats`.

**Docs:** `docs/dashboard-configuration.md` Opening; README Dashboards paragraph; cookbook one-liner “right-click a CSV.”

---

## 9. Webview / host seam (summary)

Existing patterns to copy:

- Params: `saveDashboardParams` + `rerenderKeepingCache`
- Config write: `writeWorkspaceVsplotterConfigAndReload`
- Plot updates: `request('plot', { file, widget })`

New messages listed in §4.2 plus `dashboardEditDirty`.

Do not add Edit scripts to `DASH_MEDIA_ROOT` unless the file is also needed for view (prefer `data-ide-only` in the same `dashboard.js` so CLI just hides the button).

---

## 10. CLI, export, print

- No Edit UI in CLI HTML or static export.
- Saved layout is just widgets/span in JSON — CLI already emits that.
- Print CSS: ignore `.dash-edit-handle` / outline (`display: none` in `dashboard-print.css`).

---

## 11. Tests and GUI evidence

| Kind | What |
|---|---|
| Unit | `id` validation; `applyLayoutDraftToConfig`; include does not inline; `buildGenericDashboardDef`; `inferDashboardXColumn`; reorder/span helpers |
| Unit | Menu contributions (`src/test/extension.test.ts` already asserts some dashboard menus) |
| vm | Optional layout helper if extracted to `media/` |
| GUI | Shots in §5–§8; directory `media/gifs/gui-regression-shots/` per [agent-gui-regression.md](../agent-gui-regression.md) |
| CLI | No new emit behavior expected; `npm run test:cli` smoke still green |

Handoff: link every new PNG in the implementing PR and ask for visual review (AGENTS.md visual regression).

---

## 12. Documentation and versioning

**User-facing (implementing PR, not this plan PR):**

- Root `README.md` Dashboards
- [`docs/dashboard-json-widgets.md`](../dashboard-json-widgets.md) — Edit layout, `id`
- [`docs/dashboard-configuration.md`](../dashboard-configuration.md) — Open from file, generics, Save as
- [`docs/html-dashboards.md`](../html-dashboards.md) — one hub sentence + JSON-only editor
- `CHANGELOG.md` — **at implementation time** run `git tag -l 'v*'` (see AGENTS.md). `v1.10.8` is already tagged as of this plan; a later implement will likely open `## [1.10.9]` (or whatever `package.json` is then) and bump **both** `package.json` version fields. Do not bump in a plan-only change.

**This plan** lives at `docs/plans/plan-dashboard-editor.md`. Update [`docs/plans/README.md`](README.md) status when work starts / ships.

---

## 13. Suggested commit series (when implementing)

One logical commit each; vary the verb (AGENTS.md):

1. **Add** optional widget `id` (types, `isValidWidget`, schema, tests)
2. **Wire** layout draft persist helper + `saveDashboardLayout` host path (no UI)
3. **Add** Edit layout toolbar, outline move buttons, Save / Cancel
4. **Handle** drag-and-drop reorder + span chips
5. **Add** palette + inspector
6. **Wire** Open Dashboard on data files + generic defs
7. **Document** editor + file open (README, dashboard chapters, changelog/version per §12)

Do not mix menu work into the first persist commit — keep review diffs small.

---

## 14. Review questions

Please answer before coding:

1. **Include dashboards:** disable Edit entirely in v1, or post `localWidgets` and freeze included packs?
2. **Ephemeral Save as `match`:** basename regex (next `run_*.csv` can reuse) vs exact `files: [abs]` (only this path)?
3. **Dirty tab close:** discard + toast (v1) vs `workspaceState` restore prompt?
4. **Plot zoom during Edit:** disable entirely vs handle-only drag?
5. **Phase ship:** land 1+4 (buttons + Open CSV) without drag/palette, or wait for drag (Phase 2) before release?
6. **Inspector depth:** Y/title/limits only, or embed chart Settings modal for plot widgets in v1?

---

## 15. Follow-ups (not this plan)

- `<vsp-include>` island editing
- HTML attribute inspector (no CSS rewrite)
- Include pack eject
- Events row → plot zoom / FAIL brush
- `minHeight` on plots; span > 4
- Per-user layout overlay
- Keyboard-first a11y pass (focus rings, outline as primary)

---

## 16. Key code today (anchors)

| Piece | Where |
|---|---|
| Widget types / `isValidWidget` / `dashboardDefToConfigValue` / `localWidgets` | `src/dashboard.ts` |
| Schema `WidgetSpan`, widget defs | `schemas/vsplotter.json` |
| Render, `widgetShell`, params rerender, plot RPC | `media/dashboard.js` |
| Grid CSS, `.span-2`…`4`, toolbar | `media/dashboard.html` |
| `saveDashboardParamValues`, `openDashboard`, `openDashboardPanel` | `src/extension.ts` |
| File nesting | `attachFileExplorerDashboards` in `src/vsplotter.ts` |
| Explorer menus | `package.json` `explorer/context` / `editor/title/context` / `view/item/context` |
| Samples | `media/data/dashboards/`, `vsplotter.dashboards.example.json` |
| CLI emit (view only) | `src/cli/emitDash.ts` |
