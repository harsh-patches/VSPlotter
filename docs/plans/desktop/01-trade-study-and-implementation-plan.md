# VSPlotter desktop capabilities — trade study and implementation plan (agent handoff)

> **Revision, 2026-10-08.** A platform-specific executable outside the VSIX is now allowed when a standard package manager installs it. The September scores below assumed the desktop runtime had to live in the VSIX. The current recommendation, rescore, and Cargo/Tauri packaging limits are in [03-revision-package-manager.md](03-revision-package-manager.md). Decisions `DEC-014`–`DEC-020` and `OWN-011`–`OWN-014` supersede the parts of `DEC-002` and `OWN-005` that forbid any out-of-VSIX app.

**Audience:** coding agents implementing the work packages in §8. Read §0, §7, your work package, §9, and §10 before starting. The human-readable overview is [00-executive-summary.md](00-executive-summary.md); stable IDs for decisions/assumptions/questions/risks are in [02-decision-register.md](02-decision-register.md) (`DEC-*`, `OWN-*`, `ASM-*`, `UQ-*`, `RISK-*`).

**Baseline:** `main` @ `17e37e86` (2026-09-08), `package.json` `1.10.8`, tag `v1.10.8` present. All `path:line` references below are against this commit. Line numbers drift; re-locate by symbol name when the file has changed.

**Evidence labels used throughout:** `[REPO]` verified by reading/running repository code; `[EXT]` verified in external documentation (URL + access date in §13); `[ANALYSIS]` engineering judgement; `[ASSUMPTION]` see `ASM-*`; `[OPEN]` see `UQ-*`.

---

## 0. Conventions for implementing agents

- Follow `AGENTS.md`: `npm run compile`, `npm run lint`, `xvfb-run -a npm run test`; short imperative commit subjects with varied verbs; CHANGELOG under a **new** `## [1.11.0]` heading (DEC-012) because `1.10.8` is tagged.
- **CLI parity rule** (from `docs/plans/README.md`): any new `media/*.js` must be added to the copy lists in `src/cli/emitPlot.ts` (`PLOT_MEDIA_ROOT`, `PLOT_MEDIA_LIB`), `src/cli/emitGrid.ts`, `src/cli/emitDash.ts`, or offline HTML silently breaks.
- **CLI stub rule** (DEC-003): `src/cli.ts` installs the `vscode` stub at line 10 and only then dynamically imports engine modules (lines 45–47, 65–66, 122–124, 138–142). Never add a static import of a module that (transitively) imports `vscode` to `src/cli.ts`, `src/service/**` (new), or `src/host/**` (new) unless it is guarded the same way.
- Paths marked **(new)** do not exist yet; the names are proposals. Existing paths are exact.
- Every WP lists "Completion evidence". Produce it in the MR description.

---

## 1. Scope and hard constraints

| ID | Constraint | Interpretation used by this plan |
|---|---|---|
| R1 | VSIX-only installation | The `.vsix` produced by `vsce package` (see `docs/releasing.md`) must remain the only artefact a user needs. No installer, no runtime download, no manually installed dependency. Anything required for desktop features must be inside the VSIX or provided by VS Code itself. |
| R2 | Fully offline install and runtime | No network egress at install or runtime except to `127.0.0.1` (loopback) and to user-configured backend endpoints. No CDN assets, fonts, telemetry, or updaters. |
| R3 | Preserve the CLI execution model | `out/cli.js` stays a plain Node script runnable with `node` **and** with the VS Code executable under `ELECTRON_RUN_AS_NODE=1`; argv, cwd, env, stdout/stderr, and exit codes 0/1/2 unchanged; no dependency on an Electron GUI main process. |
| R4 | Shared implementation, single repository | Extension, CLI, service, and any future shell consume the same TypeScript modules and the same `media/` frontend; only thin host adapters differ. |

---

## 2. Repository findings (with evidence)

### 2.1 Structure and technology stack `[REPO]`

| Finding | Evidence | Why it matters |
|---|---|---|
| Single npm package; TypeScript 5.5, `module: Node16`, `target: ES2022`, `lib: [dom, ES2022]`, `rootDir: src`, `outDir: out`; no bundler. | `tsconfig.json`; `package.json:1184-1194` devDependencies (`typescript ^5.5.4`, `eslint ^8`, `@vscode/test-cli`, `@vscode/test-electron`). | New modules compile with `tsc` only; no esbuild/webpack step exists. Frontend files in `media/` are hand-written ES5/ES2015 scripts loaded by `<script>` tags — not TypeScript. |
| Entry points: extension `./out/extension.js`; CLI bin `vsplotter → ./out/cli.js`. Activation `onStartupFinished`. `engines.vscode ^1.60.0`, `node >=18`. | `package.json:7-10,14-16,17,18-20`. | Tier 1 (floating webviews) needs VS Code ≥ 1.88 → OWN-001. |
| Runtime dependency: only `hyparquet` (optionalDependency), shipped inside the VSIX via `.vscodeignore` negations. | `package.json:1200-1202`; `.vscodeignore` lines `!node_modules/hyparquet/**`. | The VSIX has no native modules and no platform-specific content today — a clean baseline for R1/R2. |
| Source size: `src/extension.ts` 7 413 lines, `src/vsplotter.ts` 8 598 lines, `src/dashboard.ts` 3 210 lines, `media/plot-standalone.js` 5 822 lines, `media/dashboard.js` 5 647 lines, `media/chart.html` 4 765 lines (inline script). | `wc -l` over `src/`, `media/`. | Extraction work (WP-003) is large but mechanical; the frontend is not modular. |
| Frontend libraries: uPlot **1.6.30** (`media/lib/uPlot.iife.min.js`, 49 KB), AG Grid Community **32.1.0** (`media/lib/ag-grid-community.min.js`, 1.7 MB), codicons. | Bundle headers / version strings. | Both are local files; no CDN. uPlot's `setData` is already used for live re-render (`media/chart.html:3453,4604,4641`). |

### 2.2 VS Code extension architecture `[REPO]`

| Finding | Evidence | Why it matters |
|---|---|---|
| `activate()` is one 6 000+-line function; almost all host logic (panel creation, message handlers, RPC, live refresh dispatch) is closures inside it. No `deactivate` export. | `src/extension.ts:914` (`export async function activate`), no `deactivate` match. | Host Core must be *extracted* (DEC-005); there is no reusable host module today. |
| Panels are created with `vscode.window.createWebviewPanel(...)` with `enableScripts: true`, `localResourceRoots: [<ext>/media]`, `retainContextWhenHidden` from settings. Five call sites: dashboard `2442`, sample chart `4128`, chart `4671`, grid `5182`, chart `6155`. | `src/extension.ts:2442-2450, 4128-4136, 4671-4679, 5182-5190, 6155-6163`. | All panels are ordinary editor-area webview panels → eligible for VS Code floating windows (§6.1). |
| HTML shells are loaded from `media/chart.html`, `media/grid.html`, `media/dashboard.html` by `getWebviewContentFromFile(mediaUri, htmlFilePath, extraVars)` which replaces `{{MEDIA_URI}}` and `{{CSP_SOURCE}}`. `grid.html` uses `./` relative URLs rewritten by `rewriteWebviewMediaRelativeUrls`. | `src/extension.ts:7399-7414`; `src/webviewHtml.ts:5-10`; `media/chart.html:7-9,621-627`; `media/grid.html:5-8,450-451,819-823`. | The same shells are served by the CLI (`{{MEDIA_URI}}` → `.`), so serving them over HTTP (Tier 2) is a third instance of an existing pattern. |
| CSP: only `media/dashboard.html:7` declares a `Content-Security-Policy` meta (`default-src 'none'; img-src data: https: {{CSP_SOURCE}}; script-src 'unsafe-inline' 'unsafe-eval' {{CSP_SOURCE}}; style-src 'unsafe-inline' {{CSP_SOURCE}}; font-src {{CSP_SOURCE}} data:`). `chart.html` and `grid.html` have none. The CLI rewrites the dashboard CSP to `default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:`. | `grep -c Content-Security-Policy media/*.html` → 0/0/1; `src/cli/emitDash.ts:263-266`. | Tier 2 must add `connect-src` for the loopback WebSocket and should add CSPs to chart/grid shells (WP-017). |
| Webview ↔ host protocol is an untyped `{ command: string, ... }` union. Inventory: ≈45 inbound commands (`initComplete`, `dashRequest`, `vsplotterPlotViewport`, `vsplotterGridGetRows`, `plotFromGrid`, `savePlotSettings`, `refreshPlot`, `setLiveRefresh`, CSV export handshake, …) and ≈30 outbound (`createPlot`, `createGrid`, `createGridInfinite`, `createGridInit/Chunk/Complete`, `createDashboard`, `dashResponse`, `vsplotterPlotViewportResult`, `gridDataReplace`, `liveRefreshStatus`, …). | `grep -o "message.command === '…'\|case '…':" src/extension.ts`; `grep -o "command: '…'" src/extension.ts src/lazyGridHost.ts`. | This is the de-facto Host Protocol. WP-001 types it; WP-002 transports it; nothing in the frontend needs to change semantically. |
| Init handshake: webview posts `initComplete`; host answers with the payload (`createPlot` / `createGrid*` / `createDashboard`). | `src/extension.ts:2511` (dashboard), `4220` (chart), `5270` (grid), `media/plot-standalone.js:5813-5816`, `media/chart.html:632-635`. | When VS Code moves a webview to a floating window the webview **reloads** (`[EXT]` 1.88 notes); this handshake already re-hydrates from host state. UI-only state (zoom, filters, modals) is lost → WP-004. |
| Dashboard RPC: `dashRequest{requestId, kind: table|plot|overlayPlot|grid|evalExpr, file, files, widget, expr}` → `dashResponse{requestId, ok, result|error}`, guarded by `assertAllowed(file)` against the panel's `allowedFiles`. | `src/extension.ts:1990-2114`. | Path allow-listing is an existing security invariant that the service must preserve (WP-017). |
| Lazy grid RPC: `vsplotterGridGetRows` served by `serveLazyGridRows` over a `CsvRowIndex`; the same functions back the CLI's `/vsp/plot`. | `src/extension.ts:5362`; `src/lazyGridHost.ts:210-296`; `src/cli/serveFolder.ts:8,498-538`. | Proof that host logic can be shared between IDE and a Node HTTP host — already done once. |
| Panel registry and live refresh: `OpenPanelRegistry` tracks charts/grids/dashboards keyed by file; `LiveRefreshService` uses `createFileSystemWatcher` + mtime/size polling, throttled to `liveRefresh.throttleMs` (default 100 ms, min 50); dispatch **re-parses the whole file** and re-posts the payload (`reloadGridPanel`, `scheduleChartReload`, `dashEntry.reload`). | `src/panelRegistry.ts:76-214`; `src/liveRefresh.ts:18-269`; `src/extension.ts:1446,1549,1566-1626`. | "Live" today is file-polling with full re-parse; there is **no** incremental/append or push path. Streaming (WP-011/012) is new capability, not an extension of this. |
| No `WebviewPanelSerializer`, no `getState/setState`, no `extensionKind`. | grep over `src/`, `media/`, `package.json` → 0 matches. | Panels do not survive VS Code restart; aux windows do restore (`[EXT]` 1.86) but the panel content would not → WP-004. Extension kind defaults (runs on the remote in Remote setups). |
| Settings: `UserSettings` class reads `vscode.workspace.getConfiguration` (≈80 `vsplotter.*` keys). | `src/vsplotter.ts:5429+`; `package.json` `contributes.configuration`. | The CLI stub already virtualises this (`src/cli/vscodeStub.ts:132-143`); the service can reuse the same mechanism. |
| Security posture: `untrustedWorkspaces: limited`; JS hooks/expressions run in a curated realm; converters need trust + first-run consent. | `package.json:22-27`; `media/dashboard-hook-realm.js:1-40`; `src/vsplotter.ts:2663-2664`. | Must be preserved unchanged (DEC-008). |

### 2.3 CLI architecture `[REPO]`

| Finding | Evidence | Why it matters |
|---|---|---|
| Entry `src/cli.ts`: shebang `#!/usr/bin/env node`; `installVscodeStub()` first (line 10); all engine modules loaded via `await import(...)` afterwards; `main()` returns exit code; `process.exit(code)` forced because CDP/HTTP sockets can keep the loop alive. | `src/cli.ts:1-10, 34-48, 352-361`. | Any new code path must keep this order (DEC-003). |
| Stub mechanism: monkey-patches `Module._resolveFilename` and `Module.prototype.require` so `'vscode'` resolves to `out/cli/vscodeStub.js`; config overrides via `globalThis.__VSPLOTTER_CLI_CONFIG__`. | `src/cli/installVscodeStub.ts:10-50`; `src/cli/vscodeStub.ts`. | The stub implements only the surfaces `vsplotter.ts` touches at load time and in builders (`workspace.getConfiguration`, `Uri`, `TreeItem`, `EventEmitter`, `FileSystemWatcher`, `window.*` no-ops). The service can reuse the stub as its `vscode` shim, or better, consume Host Core through `HostContext` and never import `vscode`. |
| Exit codes: `2` bad argv/unknown command (`:54,119`), `1` runtime error or FAIL/WARN/SKIP verdict, `0` success. | `src/cli.ts`, `docs/cli.md` "Exit codes". | Regression tests in WP-015 assert these under both launch modes. |
| Root discovery order: `--extension-root` → `VSPLOTTER_ROOT`/`VSPLOTTER_EXTENSION_ROOT` → CLI package root (`path.resolve(__dirname,'..','..')`) → cwd walk → newest `rafaelarvelo.vsplotter-*` under VS Code/Insiders/vscode-server/Cursor/cursor-server extension dirs. | `src/cli/paths.ts:160-217`. | Works from the VSIX install directory, i.e. the CLI is already a VSIX-shipped tool. |
| Commands: `plot`, `grid`, `dash` (`--check`, `--pdf`), `serve`, `list`, `doctor`, `version`, `help`. `serve` is a stdlib `http` server binding `127.0.0.1` by default with `GET /vsp/meta` and `POST /vsp/plot`. | `src/cli.ts:114-135, 172-345`; `src/cli/serveFolder.ts:1-3, 305, 498-538, 555`. | `serve` is the seed of the Tier 2 service: static media + JSON RPC over loopback, already unit-tested (`src/test/cli.test.ts:34,1037`). |
| PDF path spawns a **system** Chrome/Chromium/Edge (`resolveChromeExecutable`: `VSPLOTTER_CHROME`/`CHROME_PATH`, PATH names, common install paths, Playwright cache) and drives it over CDP with a dependency-free WebSocket client. | `src/cli/printPdf.ts:12-20, 146-176, 253, 340-620`. | Reusable for launching browser app windows (Tier 2, WP-007) and proof that the code base already has a loopback WebSocket implementation. |
| Runtime dependencies of the CLI: Node stdlib only (`fs`, `path`, `http`, `net`, `child_process`, `crypto`, `os`) + optional `hyparquet`. | imports across `src/cli/*.ts`. | No native modules → runs identically under Electron-as-Node. |
| **`ELECTRON_RUN_AS_NODE` in the repository is used for spawning `node` converters**, not for launching the CLI: `resolveConverterCommand('node')` returns `[{command:'node'}, {command: process.execPath, env:{...process.env, ELECTRON_RUN_AS_NODE:'1'}}]`, and the spawn sites pass `candidate.env`. Test asserts it. | `src/formats.ts:507-521, 805, 924`; `src/test/formats.test.ts:439`; CHANGELOG line 181. | This is the established, tested pattern for "run our own JS with VS Code's Node without requiring `node` on PATH". The service launcher (WP-006) reuses it verbatim. |
| Documentation states the CLI runs with `node out/cli.js` / `npx vsplotter` and "does not require VS Code". | `docs/cli.md:1-70`; `README.md:132-191`. | The CLI-through-VS-Code-executable mode is *possible* and *verified* (below) but not documented; WP-015/WP-019 document it as a supported launch mode. |

**Empirical verification of R3 (`[REPO]`, run 2026-09-19 on Linux x64 with the `@vscode/test-electron` download of VS Code 1.138.0):**

```text
$ ELECTRON_RUN_AS_NODE=1 .vscode-test/vscode-linux-x64-1.138.0/code -e "console.log(process.version, process.versions.electron)"
v24.18.1 42.10.0
$ ELECTRON_RUN_AS_NODE=1 <code> out/cli.js version                      → 1.10.8            exit 0
$ ELECTRON_RUN_AS_NODE=1 <code> out/cli.js doctor --json                → ok:true, rootVia:cli-package
$ ELECTRON_RUN_AS_NODE=1 <code> out/cli.js dash gate-card --check --json → verdict FAIL     exit 1 (intentional sample FAIL)
$ ELECTRON_RUN_AS_NODE=1 <code> out/cli.js plot media/data/sampledata.csv --x X --y "Sin(x)" --out /tmp/p → index.html written, exit 0
$ ELECTRON_RUN_AS_NODE=1 <code> out/cli.js dash gate-card --out /tmp/d --pdf /tmp/d.pdf → PDF 276 KB via system Chrome, exit 0
$ ELECTRON_RUN_AS_NODE=1 <code> out/cli.js bogus-cmd                     → exit 2
$ cd /tmp && ELECTRON_RUN_AS_NODE=1 <code> -e "console.log(process.cwd(), process.argv.slice(1))" a b --c=d → /tmp ["a","b","--c=d"]
$ ELECTRON_RUN_AS_NODE=1 <code> -e "require('electron')"                → Cannot find module 'electron'
```

Conclusions: argv, cwd, env, stdout/stderr, exit codes, child-process spawning (Chrome), and the stdlib WebSocket client all behave identically to plain Node. In this mode **no Electron API is available** — the VS Code binary cannot be repurposed as a GUI shell for third-party main scripts (`resources/app` is VS Code itself, `[REPO]` listing of `.vscode-test/vscode-linux-x64-1.138.0/resources/`).

### 2.4 Data and visualization architecture `[REPO]`

| Finding | Evidence | Why it matters |
|---|---|---|
| Core data model `PlotFileData` (rows and/or columnar `cols`, `columnTypes`, enum maps); helpers `plotFileRowCount`, `plotFileColumn`, `ensurePlotFileCols`, `truncatePlotFileToRows`, `materializePlotFileRows`. | `src/vsplotter.ts:202-368`. | Columnar storage already exists; a streaming ring buffer can present the same `PlotFileData` shape to `createPlotInfo` (WP-011). |
| Parsing: `parseFile` → `parseCSV`/`parseCSVIncremental` (chunked, progress callbacks, `columnsToInclude`), `parseJSON`, converters via `ensureConvertedFile`; `parseCSVHeadersOnly`; `CsvRowIndex` offset index for lazy grids. | `src/vsplotter.ts:6141-6998`; `src/csvRowIndex.ts`. | Parsers are `vscode`-free in logic (they live in `vsplotter.ts` which imports `vscode` only for tree/UI types). |
| Plot building: `PlotSettings` (class, `fromJSON/toJSON`), `createPlotInfo`, `createOverlayPlotInfo`, `processFileData`, `generateSubplotConfigs`, `toPlotOptions` → `PlotInfo{opts, data, subplots, decor, rowCount, …}`. | `src/vsplotter.ts:1242, 2264, 7226, 7346, 5989, 7988, 8196`. | Shared by IDE, CLI (`src/cli/emitPlot.ts:120-146`) and CLI serve. The service reuses them unchanged. |
| Decimation: `decimatePlotData`, `applyPlotPointBudget`, `parseDecimationMode` (min/max envelope default), host-side zoom RPC `vsplotterPlotViewport`. | `src/plotDecimate.ts`; `src/extension.ts:4237-4271`. | Reused for stream downsampling (DEC-009). |
| Decorations, computed columns, CSV export, analysis: `src/plotDecor.ts`, `src/plotComputedExpr.ts`, `src/csvChartExport.ts`, `src/analysis.ts` are `vscode`-free. | `grep -c 'vscode\.'` → 0 for each. | Directly reusable by the service. |
| Dashboard model/validation `src/dashboard.ts` is `vscode`-free; widgets `plot|grid|table|stat|events|check|compare|markdown`. | `src/dashboard.ts:36-413`. | Reusable. |
| Frontend host seam: `media/cli-webview-boot.js` stubs `acquireVsCodeApi()` (`postMessage` routes `initComplete`→payload, `dashRequest`→`window.__vsplotterDashProvider`); `media/dashboard.js` `hostPost()` prefers `__vsplotterDashProvider`, else `vscode.postMessage`; `media/plot-standalone.js` `isVsCodeEnvironment()`/`isCliOfflineMode()`; `media/chart.html` calls `acquireVsCodeApi()` unconditionally (CLI provides the stub before it runs). | `media/cli-webview-boot.js:379-459`; `media/dashboard.js:15-17, 30-66`; `media/plot-standalone.js:3987-3993, 5807-5820`; `media/chart.html:632`. | **The frontend already has a pluggable host boundary.** WP-002 formalises it as one adapter with a WebSocket implementation. |
| `data-ide-only="true"` toolbar actions hidden under `body.vsplotter-cli`. | `media/chart.html:71,343,347`; `src/cli/emitPlot.ts:157`; `src/cli/emitDash.ts:263`. | Tier 2 windows have a *live* host, so they must not use the CLI class; a third mode flag is needed (WP-002, UQ-009). |

### 2.5 Packaging and release `[REPO]`

| Finding | Evidence | Why it matters |
|---|---|---|
| VSIX contents controlled by `.vscodeignore` (excludes `src/**`, `docs/**`, `scripts/**`, tests, maps, `out/*/**` except `out/cli/**/*.js`, all `node_modules` except `hyparquet`). `examples/**` is **not** excluded. | `.vscodeignore`. | Any new `out/service/**`, `out/host/**` directories are excluded by `out/*/**` unless negated → WP-016 must add `!out/service/**/*.js` etc. UQ-011 for `examples/`. |
| Packaging tool `@vscode/vsce@2.32.0` via `npx` (not a devDependency); Node 18 shim documented; `vsce ls`/`unzip -l` inspection; hyparquet presence asserted. No platform-specific targets used. | `docs/releasing.md:11-27, 80-86`. | Platform-specific VSIXs (`vsce package --target …`) would be a new process; not needed for the recommendation. |
| CI: GitLab, Linux Docker image, `npm ci` + `xvfb-run -a npm run test`; image build job commented out; no packaging or publish job; no Windows/macOS. | `.gitlab-ci.yml`. | OWN-009. |
| Offline characteristics today: extension loads only local `media/`; dashboards allow `img-src https:` (remote images if a dashboard author references them); CLI PDF requires a *system* browser; `npx`/npm publish paths are optional. | `media/dashboard.html:7`; `docs/cli.md` PDF section. | Baseline already satisfies R2 for core features. |

### 2.6 Testing and quality `[REPO]`

| Finding | Evidence | Gap |
|---|---|---|
| 23 Mocha suite files run *inside* a real VS Code via `@vscode/test-cli` (`.vscode-test.mjs`), including GUI screenshot regression (`guiRegression.screenshots.test.ts`, 1 761 lines) and CLI suite (`cli.test.ts`, 1 629 lines). | `src/test/*.test.ts`; `docs/agent-gui-regression.md`. | — |
| CLI tests import CLI modules in-process; **no test spawns `out/cli.js` as a subprocess**, under `node` or under `ELECTRON_RUN_AS_NODE`. `npm run test:cli` runs one `node out/cli.js dash gate-card --check` smoke. | `src/test/cli.test.ts:1-54`; `package.json:1182`. | R3 has no automated end-to-end coverage → WP-015. |
| Headless-Chrome probe for emitted HTML exists (`scripts/offline-dash-probe.js`), plus `scripts/cli-dash-screenshots.js`, `scripts/large-file-bench.js` (spawns `process.execPath` with CLI args). | `scripts/`. | Reusable for Tier 2 browser-window tests (WP-018). |
| No packaging validation in CI; no VSIX content assertion; no "no-network" assertion. | `.gitlab-ci.yml`, `docs/releasing.md`. | WP-016. |

### 2.7 Coupling inventory (`vscode` references per module) `[REPO]`

| Module | `vscode.` refs | Notes |
|---|---|---|
| `src/extension.ts` | 455 | VS Code adapter by nature; contains the host logic to extract. |
| `src/vsplotter.ts` | 121 | 30× `ThemeIcon`, 9× `Uri`, 7× `MarkdownString`, tree items/providers, `workspace.*` (folders, watchers, `findFiles`, `fs`, `getConfiguration`), a few `window.show*`. Parsing/plot builders themselves are UI-free; the CLI stub proves the module loads and works without VS Code. |
| `src/panelRegistry.ts` | 8 | Types only (`vscode.WebviewPanel`) — replaceable by a `PanelHandle` interface. |
| `src/liveRefresh.ts` | 7 | `FileSystemWatcher`, `RelativePattern`, `workspace.workspaceFolders`. |
| `src/lazyGridHost.ts` | 3 | `window.showWarningMessage`, `setStatusBarMessage` — should go through `HostContext.notify`. |
| `src/formats.ts` | 1 | `window.withProgress` (already abstracted via `FormatConversionHost`). |
| All other `src/*.ts` and `src/cli/*.ts` | 0 | Directly reusable. |

---
## 3. Architecture alternatives

All candidates keep the existing extension and CLI. They differ in **where the desktop window's renderer comes from** and **who hosts the JavaScript that today runs in the extension host**.

### 3.1 Candidate A — VS Code-only: auxiliary (floating) windows

- **Renderer:** VS Code's own webview inside a VS Code auxiliary window. `[EXT]` VS Code 1.85 introduced floating editor windows and the commands `workbench.action.moveEditorToNewWindow` / `copyEditorToNewWindow` / `moveEditorGroupToNewWindow` / `newEmptyEditorWindow`; 1.86 restores auxiliary windows on restart; **1.88 extended floating-window support to "all editors that use the webview API"**, with the caveat that moving a webview between windows *reloads its contents* and the editor must restore its own state.
- **Host:** unchanged extension host. Panels are created exactly as today, then moved: `panel.reveal(); await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow')`. `[EXT]` There is no API to create a webview directly in a new window (microsoft/vscode#213516, closed `not_planned`; the reporter confirmed the command-based workaround works).
- **Relationship to CLI:** none; CLI untouched.
- **Limits:** VS Code must be running; VS Code ≥ 1.88 (`[OPEN]` UQ-002 for the exact minimum); webview reloads on move; window chrome is VS Code's; no `ViewColumn` targeting into a specific auxiliary window.

### 3.2 Candidate B — Electron shell bundled in the VSIX

- **Renderer/host:** a prebuilt Electron runtime unpacked inside the extension folder (`<ext>/bin/<platform>/electron…`), launched by the extension with `child_process.spawn` and pointed at `out/desktop/main.js`; windows load `media/*` shells; IPC via `contextBridge`.
- **Packaging:** `[EXT]` Electron prebuilt zips (v44.4.3, 2026-09-18): darwin-arm64 130 MB, darwin-x64 134 MB, linux-x64 123 MB, linux-arm64 124 MB, win32-x64 158 MB, win32-arm64 156 MB. `[EXT]` Platform-specific VSIXs exist (`vsce package --target win32-x64 …`; targets `win32-x64, win32-arm64, linux-x64, linux-arm64, linux-armhf, alpine-x64, alpine-arm64, darwin-x64, darwin-arm64, web`). `[EXT]` vsce preserves POSIX exec bits only when packaging on Linux/macOS; packaging on Windows strips them. `[ASSUMPTION]` macOS Gatekeeper/quarantine behaviour for an Electron.app extracted by VS Code's zip extractor is unverified. `[EXT]` Electron's manual distribution requires the app under `resources/app` or an `app.asar`, or launching the *unbranded* prebuilt binary with an app path.
- **Relationship to CLI:** the CLI must **not** use the bundled Electron (R3 says "VS Code executable"); the Electron runtime would be GUI-only dead weight for CLI users.
- **Limits:** ~10× VSIX size per platform; 6 platform artefacts per release; Electron releases a new major every 8 weeks with security fixes (`[EXT]` security checklist item 16 "Use a current version of Electron") → forced VSIX re-releases; does not work in VS Code Remote (the extension host and the binary are on the server); duplicates the Chromium that VS Code already ships.

### 3.3 Candidate C — Tauri (Rust + system WebView)

- **Renderer:** OS WebView (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux). **Host:** Rust binary (~5–15 MB) with Tauri IPC; the TypeScript Host Core would have to run either in a Node sidecar (again needing a Node — which VS Code supplies only via `ELECTRON_RUN_AS_NODE`) or be reimplemented.
- **Prerequisites:** `[EXT]` Tauri v2 requires Rust (MSVC toolchain on Windows), Xcode CLT on macOS, `libwebkit2gtk-4.1` and friends on Linux, and WebView2 on Windows ("already installed on Windows 10 from version 1803 onward"; otherwise the Evergreen bootstrapper must be installed).
- **Limits:** system WebView is a *runtime* dependency that a clean offline Linux (or a locked-down Windows image) may lack → R2 conditional; three-OS native build matrix (GitLab CI is Linux-only); WebKit vs Chromium rendering differences for uPlot/AG Grid; two languages in the repository.

### 3.4 Candidate D — Loopback service + browser app-mode windows

- **Renderer:** the user's installed browser. Windows are opened by the host with the discovered Chromium/Edge/Chrome binary (`--app=<url> --user-data-dir=<isolated> --window-size=…`) — the same discovery the PDF path already uses (`src/cli/printPdf.ts:146-176`) — or, when none is found, via `vscode.env.openExternal` (default browser). `[EXT]` `--app` "runs URL in app mode: with no browser toolbars".
- **Host:** a loopback HTTP + WebSocket service in Node (extension-launched child process or CLI-embedded) that serves `media/*` shells and speaks the Host Protocol over WebSocket. This generalises `vsplotter serve` (`src/cli/serveFolder.ts`) and the CLI's `acquireVsCodeApi` stub.
- **Relationship to CLI:** `vsplotter serve --live` (or `vsplotter app`) exposes the same service; standalone windows without VS Code become a CLI feature.
- **Remote:** `[EXT]` `vscode.env.openExternal` auto-forwards localhost ports; `vscode.env.asExternalUri` returns the client-side URL for the forwarded port.
- **Limits:** browser windows, not native windows (browser controls persistence; no native menus); popup/first-run friction; requires a browser to exist (`[ASSUMPTION]` ASM-003, `[OPEN]` UQ-005).

### 3.5 Candidate H — Hybrid (A for in-IDE windows, D for standalone/backends), single Host Core

Adopt A and D together behind one host-neutral core and one frontend transport adapter (DEC-001). A gives native-feeling windows inside VS Code at zero packaging cost; D gives windows without VS Code, remote support, and the backend/streaming gateway. B and C remain possible **later** as optional channels on top of the same core (OWN-005).

---

## 4. Hard-constraint feasibility matrix

| Candidate | R1 VSIX-only | R2 Offline | R3 CLI model | R4 Shared code | Notes |
|---|---|---|---|---|---|
| A. Aux windows | **Pass** | **Pass** | **Pass** | **Pass** | Requires VS Code ≥ 1.88 for the feature to be *available*; below that the command is hidden (feature detection). No new artefacts. |
| B. Electron in VSIX | **Conditional** | **Pass** (post-install) | **Pass** (if CLI never touches the bundled runtime) | **Conditional** (needs the same transport adapter as D) | Conditions: platform-specific VSIXs of 125–160 MB; Unix-only packaging for exec bits; unverified macOS Gatekeeper; Marketplace size exception (`[ASSUMPTION]` ASM-007); no Remote. Fails the spirit of "no separate runtime" even if the letter is met. |
| C. Tauri | **Conditional** | **Fail/Conditional** | **Pass** | **Conditional** | System WebView not guaranteed offline on Linux; Windows generally OK on Win10 1803+; Rust toolchain + 3-OS builds. |
| D. Service + browser | **Pass** | **Conditional** (needs any local browser) | **Pass** (extends CLI) | **Pass** | Degrades gracefully when no browser is present. |
| H. Hybrid A+D | **Pass** | **Pass** (Tier 1 unconditional) | **Pass** | **Pass** | Recommended. |

---

## 5. Weighted trade study

### 5.1 Criteria and weights (sum = 100)

Weights reflect the owner's stated priorities: the four hard requirements dominate (their *degree of ease* still differentiates candidates that pass), followed by code reuse and long-term maintenance, because the repository is maintained largely by agents and the owner's explicit concern is "avoiding unnecessary duplication".

| # | Criterion | Weight | Rationale |
|---|---|---|---|
| 1 | VSIX-only installability (ease, size, per-platform artefacts) | 10 | R1 |
| 2 | Offline install/runtime (no external runtime, no downloads) | 8 | R2 |
| 3 | Preservation of the CLI execution model | 6 | R3; all candidates can pass, weight moderates |
| 4 | Code reuse / single implementation | 10 | R4 + owner emphasis |
| 5 | Desktop window quality (independent OS windows, multi-monitor, persistence, shortcuts) | 8 | Core capability requested |
| 6 | Suitability for real-time streaming (transport, process isolation, binary frames) | 8 | Suggested capability |
| 7 | Backend integration ergonomics (Rust/C++ connect easily) | 6 | Suggested capability |
| 8 | Cross-platform consistency (Win/mac/Linux) | 7 | Fleet is mixed |
| 9 | Packaging/release complexity | 8 | Agents prepare releases; humans publish |
| 10 | Footprint (VSIX size, disk, memory) | 4 | Secondary |
| 11 | Developer experience / debuggability | 4 | Secondary |
| 12 | Security posture | 6 | Local files, untrusted data |
| 13 | Testability / CI coverage with current infra | 5 | Linux-only CI |
| 14 | Long-term maintenance (upstream cadence, toolchains) | 7 | Electron cadence, Rust toolchain |
| 15 | Migration risk to existing users | 3 | Existing behaviour must not regress |

### 5.2 Scores (1 = poor, 5 = excellent) with justification

| # | A Aux windows | B Electron-in-VSIX | C Tauri | D Service+browser | H Hybrid |
|---|---|---|---|---|---|
| 1 | 5 — nothing added | 1 — 6 platform VSIXs, 125–160 MB each | 2 — small binaries but per-OS builds | 5 — nothing added | 5 |
| 2 | 5 | 4 — offline after install | 2 — system WebView dependency | 4 — needs a local browser | 5 — Tier 1 unconditional |
| 3 | 5 | 4 — must keep CLI away from bundled runtime | 4 | 5 — CLI gains `serve --live` | 5 |
| 4 | 5 — same panels, same code | 4 — frontend via adapter; host duplicated in Electron main unless service is reused | 3 — Rust host or Node sidecar; WebKit differences | 5 — same shells over HTTP, same Host Core | 5 |
| 5 | 3 — real windows but no direct-open API, reload on move, VS Code chrome | 5 — full control | 5 — full control | 3 — browser windows; persistence browser-managed; no native menus | 4 — union of A and D |
| 6 | 3 — JSON `postMessage`, shared extension-host loop | 4 — IPC + separate main process | 3 — Rust IPC, but Host Core not in Rust | 4 — WebSocket binary frames, child-process service | 4 |
| 7 | 3 — host can connect, no gateway | 4 | 4 — Rust-native | 5 — the service *is* the gateway | 5 |
| 8 | 5 — VS Code handles OS differences | 3 — signing, per-OS quirks | 2 — three WebView engines | 4 — browser variance, Linux availability | 4 |
| 9 | 5 | 1 | 2 | 5 | 5 |
| 10 | 5 | 1 | 4 | 5 | 5 |
| 11 | 4 — VS Code devtools | 3 | 2 — two toolchains | 4 — browser devtools | 4 |
| 12 | 5 — VS Code webview sandbox | 3 — must configure `contextIsolation`/sandbox; another Chromium to patch | 4 | 4 — loopback + token + CSP must be done right | 4 |
| 13 | 4 — `@vscode/test-electron` | 2 — needs per-OS runners | 2 | 4 — headless Chrome probes already exist | 4 |
| 14 | 5 | 1 — 8-week Electron cadence forces re-releases | 2 — Rust + Tauri majors | 4 | 4 |
| 15 | 5 | 3 | 2 | 4 | 4 |

### 5.3 Weighted totals

Weighted total = Σ(weight × score); maximum 500.

| Candidate | Arithmetic | Total | % of max |
|---|---|---|---|
| A | 50+40+30+50+24+24+18+35+40+20+16+30+20+35+15 | **447** | 89.4 % |
| B | 10+32+24+40+40+32+24+21+8+4+12+18+10+7+9 | **291** | 58.2 % |
| C | 20+16+24+30+40+24+24+14+16+16+8+24+10+14+6 | **286** | 57.2 % |
| D | 50+32+30+50+24+32+30+28+40+20+16+24+20+28+12 | **436** | 87.2 % |
| H | 50+40+30+50+32+32+30+28+40+20+16+24+20+28+12 | **452** | 90.4 % |

### 5.4 Sensitivity `[ANALYSIS]`

- Doubling the weight of criterion 5 (window quality) to 16 and halving criteria 1/2 (to 5/4; total weight 99, max 495) still ranks H 439 > A 426 > D 419 ≫ B 310 ≈ C 308. B and C only overtake A/D if criteria 1, 2, 9, 14 are together weighted near zero — i.e. only if the hard requirements are abandoned.
- A alone loses to H only on criteria 5–7 (windows without VS Code, streaming isolation, backend gateway). If the owner drops the "user-provided backend" and "standalone" ambitions, **A alone is sufficient** and Tier 2 can be deferred without redesign, because the Host Core extraction (WP-003) is still what makes A robust.

---

## 6. Technical feasibility investigations

### 6.1 Can VS Code webview panels become independent windows? — Yes, with caveats `[EXT]`/`[REPO]`

- Commands (from `src/vs/workbench/browser/parts/editor/editorCommands.ts`, main, accessed 2026-09-19): `workbench.action.moveEditorToNewWindow`, `workbench.action.copyEditorToNewWindow`, `workbench.action.moveEditorGroupToNewWindow`, `workbench.action.copyEditorGroupToNewWindow`, `workbench.action.newEmptyEditorWindow`. They act on the *active* editor, so the extension must `panel.reveal(undefined, false)` first and then execute the command; do this synchronously after creation to avoid racing with focus changes.
- Webview reload on move: the panel object survives (same `WebviewPanel`, same `onDidReceiveMessage`), but the DOM is recreated and the script re-runs, so `initComplete` fires again and the host re-sends the payload (`src/extension.ts:2511, 4220, 5270`). What is lost: uPlot zoom, AG Grid filter/sort/column state not yet saved, open modals, dashboard scroll. Fix: `getState/setState` snapshots in the frontend plus a host-side `restoreViewState` message (WP-004).
- Restart restore: aux windows restore (1.86) but VSPlotter panels do not because no `WebviewPanelSerializer` is registered. Register one per view type (`vsplotterChart`, `vsplotterGrid`, `vsplotterDashboard` — actual view-type strings must be read from the five `createWebviewPanel` call sites) and persist a small descriptor (file paths, settings JSON, view state) via `setState`.
- `retainContextWhenHidden` is irrelevant to floating windows (the panel is visible there) but keep honouring the settings.
- Multi-monitor and resizing are handled by the OS window; keyboard shortcuts: VS Code keybindings work in aux windows; webview-internal shortcuts keep working because they are DOM handlers.

### 6.2 Can a bundled Electron in a VSIX work? — Technically conditional, strategically poor `[EXT]`/`[ANALYSIS]`

| Question | Answer |
|---|---|
| Runtime | Electron prebuilt binary per platform, unpacked in the extension folder; launched with `spawn(<electron>, [<ext>/out/desktop/main.js])` (prebuilt binaries accept an app path via the default app) or rebranded with `resources/app`. |
| Packaging | Platform-specific VSIX per target via `vsce package --target`; **must be packaged on Linux/macOS** to keep exec bits; Electron's `LICENSES.chromium.html` must ship alongside. 125–160 MB compressed per platform; VS Code keeps each installed version in its own folder. |
| Marketplace | Default package size limits are community-reported at 25 MiB with exceptions on request (ASM-007); local `Install from VSIX` has no documented cap. |
| Frontend reuse | Same `media/*` via `file://` or a custom protocol + preload `contextBridge` exposing `postMessage`/`onMessage` — identical to the WebSocket adapter surface (WP-002). |
| CLI | Unaffected as long as the CLI never resolves to the bundled Electron. |
| Security | Must set `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, CSP, navigation limits, validate IPC `sender` (Electron checklist items 2–4, 7, 13–14, 17). Adds a second Chromium to keep patched. |
| Remote | Not usable: extension host runs on the remote. |
| Verdict | Rejected for the VSIX (DEC-002). Acceptable only as a separately downloaded optional shell later (OWN-005). |

### 6.3 Can Tauri or similar meet R1/R2? — Not reliably `[EXT]`

WebView2 is normally present on Windows 10 1803+/11 but not guaranteed on server/LTSC/locked images; Linux requires `webkit2gtk-4.1` packages; macOS is fine. The renderer is therefore an *external* dependency, violating the intent of R2 on at least one platform. The Rust toolchain also violates the single-language reality of the repo and the Linux-only CI. Rejected (DEC-002).

### 6.4 Shared frontend and module boundaries — feasible with one adapter `[REPO]`

The frontend already talks to three hosts (VS Code webview, CLI offline stub, CLI `serve` sidecar via `__vsplotterDashProvider` / `/vsp/plot`). The host-side logic already runs in two hosts (extension host, CLI process) via the vscode stub. The remaining work is to (a) name the seam (`HostTransport` in the frontend, `HostContext` in the host), (b) type the protocol, and (c) move the handler bodies out of `activate()`.

### 6.5 Backend connectivity from Node/VS Code — feasible with stdlib `[REPO]`/`[ANALYSIS]`

Node 18+ (VS Code ships Node 24 in Electron 42) provides `net` (TCP, Unix sockets, Windows named pipes via `\\.\pipe\`), `http`, `child_process`, and, on Node ≥ 22, a global `WebSocket` **client**. A WebSocket **server** needs either a small in-repo implementation (the repo already has frame encode/decode for the CDP client in `src/cli/printPdf.ts:306-340`; a server needs the handshake and unmasking, ~200 lines) or a dependency (`ws`). Recommendation: implement in-repo to keep the zero-dependency VSIX (decision recorded in WP-006).

---
## 7. Recommended architecture (Hybrid H)

### 7.1 Component overview

```mermaid
flowchart LR
  subgraph FE["Frontend (media/*, unchanged UI code)"]
    HT["host-transport.js (new)<br/>postMessage | local provider | WebSocket"]
    CH["chart.html + plot-standalone.js"]
    GR["grid.html + grid js"]
    DA["dashboard.html + dashboard.js"]
    CH --> HT
    GR --> HT
    DA --> HT
  end

  subgraph CORE["Host Core (src/host/**, new; vscode-free)"]
    PR["protocol/ (new)<br/>typed HostMessage union,<br/>codecs, versions"]
    HC["handlers: chart / grid / dashboard / export"]
    ST["stream engine (new)<br/>ring buffers, batching, decimation"]
    BK["backend clients (new)<br/>WebSocket / TCP framed"]
    ENG["existing engine<br/>vsplotter.ts, dashboard.ts, plotDecimate.ts,<br/>lazyGridHost.ts, formats.ts, csvChartExport.ts"]
    HC --> ENG
    ST --> ENG
    BK --> ST
  end

  subgraph HOSTS["Host adapters"]
    EXT["src/extension.ts (VS Code adapter)<br/>panels, tree, commands, settings"]
    SVC["src/service/** (new)<br/>loopback HTTP + WebSocket"]
    CLI["src/cli.ts (+ serve --live)"]
  end

  EXT -- "webview.postMessage" --> HT
  SVC -- "ws://127.0.0.1" --> HT
  EXT --> HC
  SVC --> HC
  CLI --> SVC
  EXT -. "spawn process.execPath<br/>ELECTRON_RUN_AS_NODE=1" .-> SVC
  UB["User backend (Rust / C++)"] -- "Backend Protocol v1" --> BK
```

### 7.2 Runtime process model

| Mode | Renderer | Host process | Transport | Who starts it |
|---|---|---|---|---|
| M1 IDE panel (today) | VS Code webview, main window | Extension host | `webview.postMessage` | Extension |
| M2 IDE floating window (Tier 1) | VS Code webview, auxiliary window | Extension host | `webview.postMessage` (unchanged) | Extension + `workbench.action.moveEditorToNewWindow` |
| M3 Browser window from IDE (Tier 2) | Browser `--app` window or default browser | **VSPlotter Service** child process (`process.execPath` + `ELECTRON_RUN_AS_NODE=1`), fallback in-process | WebSocket + HTTP static | Extension command *Open in Browser Window* |
| M4 Browser window from CLI (Tier 2) | Browser | Service inside the CLI process | WebSocket + HTTP | `vsplotter serve --live <files…>` / `vsplotter app` |
| M5 CLI offline emit (today) | Any browser, `file://` | none (static payload) | `cli-webview-boot.js` stub | `vsplotter plot/grid/dash` |
| M6 Remote (SSH/WSL/Containers) | Client-side browser | Service on the remote | WebSocket via `asExternalUri`-forwarded port | Extension |

Streaming subscriptions (WP-011) are handled **only** in the service (M3/M4/M6) and, for M1/M2, proxied by the extension host to the service over a single local WebSocket so that the webview keeps using `postMessage` (UQ-004 decides whether webviews may connect directly).

### 7.3 Key data flows

**Open a chart in a floating VS Code window (M2)**

```mermaid
sequenceDiagram
  participant U as User
  participant E as extension.ts
  participant V as VS Code
  participant W as chart webview
  U->>E: command vsplotter.openPlotInNewWindow
  E->>V: createWebviewPanel(...) (unchanged)
  E->>V: panel.reveal(); executeCommand('workbench.action.moveEditorToNewWindow')
  V-->>W: (webview DOM reloads in aux window)
  W->>E: initComplete
  E->>W: createPlot {payload, viewState?}
  W->>W: restore zoom/columns from viewState (getState fallback)
```

**Open a browser window from the IDE (M3)**

```mermaid
sequenceDiagram
  participant E as extension.ts
  participant S as service (child)
  participant B as browser
  E->>S: spawn(process.execPath, [out/service/main.js], env ELECTRON_RUN_AS_NODE=1)
  S-->>E: stdout JSON {port, token}
  E->>S: ws connect (control channel, token)
  E->>S: session.open {kind:'chart', files, settings}
  S-->>E: {sessionId, url: http://127.0.0.1:port/w/<sessionId>?t=<token>}
  E->>B: spawn(chrome, ['--app='+url, '--user-data-dir=...']) or env.openExternal(asExternalUri(url))
  B->>S: GET /w/<sessionId> → chart.html (MEDIA_URI=/media, mode=live)
  B->>S: ws connect /ws/<sessionId>?t=<token>
  B->>S: initComplete
  S->>B: createPlot {payload}
```

**Streaming from a user backend (M3/M4)**

```mermaid
sequenceDiagram
  participant UB as Rust/C++ backend
  participant S as service
  participant W as window
  UB->>S: hello {protocolVersion:1, signals:[{id,name,dtype,unit}], rateHint}
  S->>UB: subscribe {signalIds, maxRateHz?}
  loop every batch
    UB->>S: binary frame {seq, tBase, n, Float64 t[n], Float64 v[n]×k}
    S->>S: append to ring buffers (caps), decimate per window viewport
    S->>W: stream.delta {seq, series deltas or envelope}
  end
  W->>W: uPlot setData(append) / AG Grid tail update
```

### 7.4 Interfaces (contracts to implement in WP-001/WP-009)

**Host Protocol (frontend ↔ host).** Type the existing commands; do not rename them (the frontend keeps working unchanged). New fields are optional and additive.

```ts
// src/protocol/hostMessages.ts (new) — excerpt
export type HostInbound =
  | { command: 'initComplete'; viewState?: ViewState }
  | { command: 'dashRequest'; requestId: string; kind: 'table' | 'plot' | 'overlayPlot' | 'grid' | 'evalExpr'; file?: string; files?: string[]; widget?: unknown; expr?: string; params?: Record<string, number | string>; dashboardX?: string }
  | { command: 'vsplotterPlotViewport'; requestId: string; xMin: number; xMax: number; maxPoints?: number }
  | { command: 'vsplotterGridGetRows'; requestId: string; startRow: number; endRow: number; sortModel?: unknown }
  | { command: 'setLiveRefresh'; enabled: boolean }
  | { command: 'stream.subscribe'; subscriptionId: string; signals: string[]; window: { seconds?: number; points?: number } }   // new
  | { command: 'stream.unsubscribe'; subscriptionId: string }                                                                      // new
  | /* … remaining ≈40 existing commands, typed verbatim … */;

export type HostOutbound =
  | { command: 'createPlot'; /* PlotInfo payload as today */ viewState?: ViewState }
  | { command: 'createGrid' | 'createGridInfinite' | 'createGridInit' | 'createGridChunk' | 'createGridComplete'; /* as today */ }
  | { command: 'createDashboard'; /* as today */ }
  | { command: 'dashResponse'; requestId: string; ok: boolean; result?: unknown; error?: string }
  | { command: 'stream.delta'; subscriptionId: string; seq: number; t: number[]; series: Record<string, (number | null)[]>; envelope?: boolean } // new
  | { command: 'stream.status'; subscriptionId: string; state: 'connecting' | 'live' | 'stalled' | 'closed'; detail?: string }                  // new
  | /* … */;

export interface ViewState { xRange?: [number, number]; yRanges?: Record<string, [number, number]>; gridColumnState?: unknown; gridFilterModel?: unknown; scrollTop?: number }
```

**Frontend transport adapter** (`media/host-transport.js`, new; ES5-compatible like the rest of `media/`):

```js
// window.__vsplotterHost — the only object media/*.js may use to talk to a host
// { post(msg), onMessage(handler), getState(), setState(s), mode: 'vscode'|'cli-offline'|'live' }
// Resolution order: existing acquireVsCodeApi (IDE) → window.__VSPLOTTER_WS_URL__ (live) → cli-webview-boot stub (offline)
```

**Host context** (`src/host/hostContext.ts`, new) — the *only* way Host Core touches the outside world:

```ts
export interface HostContext {
  readonly kind: 'vscode' | 'service' | 'cli';
  settings: SettingsReader;                         // wraps UserSettings / CLI overrides / service config
  fs: { readFile(p: string): Promise<Uint8Array>; stat(p: string): Promise<{ size: number; mtimeMs: number }>; watch(paths: string[], cb: (changed: string[]) => void): Disposable };
  notify(level: 'info' | 'warn' | 'error', message: string): void;
  prompt?(kind: 'quickPick' | 'confirm', opts: unknown): Promise<unknown>; // undefined in service/CLI → callers must have a non-interactive default
  allowedFiles(sessionId: string): ReadonlySet<string>;                    // preserves assertAllowed semantics
  post(sessionId: string, msg: HostOutbound): Promise<boolean>;
}
```

**Backend Protocol v1** (`docs/backend-protocol.md` + `schemas/vsplotter-backend-v1.json`, new; WP-009):

- Transport: WebSocket (mandatory), optional TCP with 4-byte big-endian length prefix per frame (OWN-003). Endpoint configured by the user; the service is the **client** by default (backends are servers) with an optional reverse mode where the backend connects to the service's `/backend` endpoint with the session token.
- Control frames: UTF-8 JSON text; `{"type":"hello","protocolVersion":1,"name":"…","signals":[{"id":"…","name":"…","dtype":"f64|f32|i32|bool|enum","unit":"…","enum":["…"]}],"rateHintHz":100}`, `{"type":"subscribe","signals":["…"],"maxRateHz":…}`, `{"type":"ack"|"error"|"eos"}`.
- Data frames: binary; header `u8 version=1, u8 kind=1(batch), u16 signalCount, u32 seq, u32 n, f64 tBase` then `f64 t[n]` (relative to `tBase`) then per signal `f64 v[n]` (little-endian). Nulls encoded as NaN. Max frame size negotiated (default 4 MiB).
- Semantics: monotonic `seq`; the service detects gaps and reports `stream.status stalled`; backpressure via `subscribe.maxRateHz` and a `pause/resume` control pair.
- Versioning: `protocolVersion` integer; additive fields allowed within a version; JSON schema published; the reference TS client rejects unknown majors.

### 7.5 Service HTTP/WS surface (WP-006)

| Route | Purpose | Auth |
|---|---|---|
| `GET /media/*` | Static `media/` files (same allow-list as `localResourceRoots`) | token cookie or `?t=` |
| `GET /w/:sessionId` | Shell HTML for the session's kind with `{{MEDIA_URI}}=/media`, live-mode flag, `window.__VSPLOTTER_WS_URL__` | token |
| `GET /ws/:sessionId` | WebSocket carrying `HostInbound`/`HostOutbound` JSON (binary frames reserved for `stream.delta` bulk payloads) | token in query + `Origin` check |
| `GET /ws/control` | Extension/CLI control channel: `session.open/close/list`, `window.opened/closed`, `backend.connect/disconnect` | token |
| `GET /health` | `{ok, version, protocolVersion}` | none (loopback only) |
| `POST /vsp/plot`, `GET /vsp/meta` | Existing `serve` sidecar endpoints, kept for compatibility | as today |

Bind `127.0.0.1` (and `::1`) only; port `0` (ephemeral) unless `--port` is given; token = 32 random bytes (`crypto.randomBytes`) per service process; refuse requests with a non-loopback `Host` header or a mismatching `Origin`.

### 7.6 Window management (WP-007/WP-008)

- **Tier 1:** VS Code owns geometry and persistence. VSPlotter persists per-panel `ViewState` and (optionally) a "was floating" flag in `workspaceState`; on restore via the serializer it re-issues `moveEditorToNewWindow` if the flag is set and the command exists.
- **Tier 2:** the service keeps a `WindowRegistry {sessionId, kind, files, geometry?, lastSeen}`; the shell reports `window.geometry` on resize/move (`screenX/Y`, `outerWidth/Height`) so the launcher can pass `--window-position/--window-size` when reopening. Multi-monitor placement is best-effort (browser flags); `[OPEN]` UQ-010 for Wayland.
- **Detachability:** in the IDE, *Open in New Window* (Tier 1) and *Open in Browser Window* (Tier 2) are both offered on the panel title menu and the Plots tree; a floating VS Code panel can be moved back with VS Code's own *Restore Editors to Main Window*.
- **Shortcuts:** contribute keybindings for the two commands (default unbound; documented) and keep webview-internal shortcuts unchanged.
- **Cross-window sync (optional, WP-005):** the panel registry already indexes panels by file; add an opt-in `vsplotter.desktop.syncCursor` that broadcasts `cursor.move {x}` between charts of the same file (both tiers via their transports).

### 7.7 Backend and connection management (WP-013)

- Configuration: `vsplotter.backends: [{ id, name, url: "ws://host:port" | "tcp://host:port", autoConnect, signals?: string[] }]` in settings and `__backends__` in `.vscode/vsplotter.json` (same catalog mechanism as `__dashboards__` / `__formats__`).
- Discovery: explicit URL, or a *port file* (`<workspace>/.vsplotter/backend.json` written by the backend) for local processes.
- Lifecycle: exponential backoff reconnect (0.5 s → 30 s), status in the Plots tree (**Backends** root, mirroring **Formats**), `stream.status` to windows, manual connect/disconnect commands.
- Trust: connecting to non-loopback hosts prompts once per workspace (same trust model as converters); data is validated, never executed.

### 7.8 Real-time streaming design (WP-011/WP-012)

- **Buffers:** per-signal ring buffers (`Float64Array` pairs t/v) with caps in points and seconds; per-session caps in bytes; defaults `vsplotter.streaming.maxPointsPerSignal` (1 000 000) and `vsplotter.streaming.maxSeconds` (3600).
- **Batching:** the service coalesces deltas per window at `vsplotter.streaming.frameIntervalMs` (default 50 ms ≈ 20 fps), sends only points newer than the window's last `seq`; when the visible range holds more than the point budget, sends a min/max envelope computed with `src/plotDecimate.ts` for the viewport (reusing the `vsplotterPlotViewport` semantics).
- **Backpressure:** if a window's WebSocket `bufferedAmount` exceeds a threshold, skip frames (latest-wins) and raise `stream.status stalled`; never buffer unbounded.
- **Recovery:** on reconnect the window sends its last `seq`; the service replays from the ring buffer or sends a full snapshot; gaps are marked with `null` so uPlot draws breaks.
- **Frontend:** chart appends via `setData` (`media/chart.html:4641` already handles `resetScales` semantics); grid live mode shows a tail window with AG Grid transactions (`[OPEN]` UQ-012); dashboards get `stat`/`events` widgets refreshed from stream snapshots via the existing `dashRequest` path with a `live:true` flag.
- **Recording/replay (WP-014):** the service can record a subscription to `<dir>/<name>.vsprec/` (control JSONL + binary batches); replay feeds the same stream engine at 1×/N× speed; `vsplotter rec export <rec> --csv` converts through `PlotFileData` so existing plot/grid/dash commands work on recordings.

### 7.9 Security model

| Concern | Control | WP |
|---|---|---|
| Loopback server reachable by other local users/pages | Bind loopback only; per-process random token in URL and WS query; `Origin`/`Host` validation; no directory listing; static allow-list = `media/` only | WP-006, WP-017 |
| Arbitrary file reads through session RPC | Sessions carry `allowedFiles`; `assertAllowed` semantics preserved from `src/extension.ts:1999-2007` | WP-003, WP-017 |
| Untrusted backend data | Schema-validate control frames; bounds-check binary headers (`n`, `signalCount`, frame size); NaN/Infinity handled; never `eval` | WP-009, WP-011 |
| Webview CSP | Add CSP to `chart.html`/`grid.html`; extend dashboard CSP with `connect-src ws://127.0.0.1:* http://127.0.0.1:*` in live mode only; keep `{{CSP_SOURCE}}` for IDE | WP-017 |
| Browser launched with flags | Isolated `--user-data-dir` under `os.tmpdir()`/global storage; never pass `--no-sandbox` or `--disable-web-security` | WP-007 |
| Restricted (untrusted) workspaces | Backends and `__backends__` catalogs disabled in restricted mode, like converters | WP-013 |
| Remote | Service on the remote binds loopback; only the forwarded URL from `asExternalUri` is shared with the client | WP-007 |
| Process hygiene | Service exits when the parent control socket closes (extension) or on SIGINT (CLI); PID + port recorded in global storage for cleanup | WP-006 |

### 7.10 Settings and commands added (names subject to OWN-010)

| Kind | Name | Default | Purpose |
|---|---|---|---|
| command | `vsplotter.openInNewWindow` | — | Tier 1: move the active VSPlotter panel to a floating window (hidden when unsupported) |
| command | `vsplotter.openInBrowserWindow` | — | Tier 2: open the active panel's content in a browser window via the service |
| command | `vsplotter.backends.connect` / `disconnect` / `showStatus` | — | Backend management |
| setting | `vsplotter.desktop.openPanelsInNewWindow` | `never` (`never`/`always`/`ask`) | Auto-float new panels |
| setting | `vsplotter.desktop.windowMode` | `auto` (`auto`/`app`/`browser`) | `auto` = Chromium `--app` when found, else default browser |
| setting | `vsplotter.desktop.service` | `auto` (`auto`/`child`/`inProcess`/`off`) | Service process model (OWN-002) |
| setting | `vsplotter.backends` | `[]` | Backend definitions |
| setting | `vsplotter.streaming.*` | see §7.8 | Buffer/frame caps |
| CLI | `vsplotter serve --live [files…] [--open] [--backend <url>]`, `vsplotter app <files…>` (alias), `vsplotter rec …` | — | Tier 2 without VS Code |

---
## 8. Work packages

Template per WP: **Objective · Scope (in / out) · Prerequisites · Inputs & interfaces · Outputs · Acceptance criteria · Validation · Completion evidence · Risks / open items · Files.** Sizes are relative effort tags (`S` = one module, isolated; `M` = several modules, one subsystem; `L` = cross-subsystem refactor; `XL` = new subsystem with tests and docs), not time.

Phase grouping: **P1 Foundations** WP-001…003, 015, 023; **P2 Tier 1** WP-004, 005; **P3 Tier 2** WP-006…008, 016, 017, 024; **P4 Backends & streaming** WP-009…014, 021; **P5 Hardening & release** WP-018…020, 022.

---

### WP-001 — Typed Host Protocol contracts `S`

- **Objective:** replace the implicit `{command: string}` protocol with a typed, versioned contract without changing wire shapes.
- **In:** `src/protocol/hostMessages.ts` (new) with `HostInbound`/`HostOutbound` unions covering every command found by `grep` in §2.2; `ViewState`; `PROTOCOL_VERSION = 1`; runtime guards `isHostInbound(msg)`; `src/protocol/index.ts` (new) barrel with **no** `vscode` import.
- **Out:** changing any existing message name or field; frontend changes.
- **Prerequisites:** none (gate for WP-002/003/006).
- **Outputs:** the module; a table in `docs/desktop.md` (WP-019 owns the doc, WP-001 provides the table) listing every command, direction, and owner handler.
- **Acceptance:** `tsc` passes with `src/extension.ts` handlers annotated to the new types at their `switch` entry points (`src/extension.ts:1990, 2510, 4215, 5235`) — annotation only, no behaviour change; a unit test asserts every string literal used in `src/extension.ts` `case '...'`/`command: '...'` appears in the union (script-generated fixture is acceptable).
- **Validation:** `npm run compile && npm run lint && xvfb-run -a npm run test`.
- **Evidence:** test output; diff shows no `media/**` change.
- **Files:** `src/protocol/**` (new), `src/extension.ts` (types only), `src/test/protocol.test.ts` (new).

### WP-002 — Frontend transport adapter `M`

- **Objective:** one host boundary in the frontend with three implementations (VS Code, CLI offline, live WebSocket), IDE path unchanged.
- **In:** `media/host-transport.js` (new) exposing `window.__vsplotterHost` (§7.4); refactor `media/cli-webview-boot.js` to register itself as the `cli-offline` implementation instead of defining `acquireVsCodeApi` ad hoc (keep the stub for backwards compatibility of already-emitted folders); update `media/dashboard.js` `hostPost` (`:30-66`), `media/plot-standalone.js` (`:3987-3993, 5807-5820`), `media/chart.html` (`:632`), `media/grid.html` to obtain the transport from `__vsplotterHost` when present and fall back to the current code when not; add a third body class `vsplotter-live` (UQ-009) so `data-ide-only` actions that *do* work with a live host (refresh, settings, save, export) stay visible while VS Code-only actions (open in editor, tree interactions) hide.
- **Out:** WebSocket server (WP-006); protocol changes.
- **Prerequisites:** WP-001 (names), CLI parity rule (§0).
- **Outputs:** adapter; updated copy lists in `src/cli/emitPlot.ts`, `emitGrid.ts`, `emitDash.ts`; `scripts/offline-dash-probe.js` still passes.
- **Acceptance:** GUI screenshot regression suite unchanged (pixel-identical or reviewed); CLI emitted folders load in headless Chrome with no console errors; `media/host-transport.js` has a WebSocket implementation that can be exercised by a Node test using a mock server.
- **Validation:** `xvfb-run -a npm run test`; `./examples/cli/plot-sample.sh`; `node scripts/offline-dash-probe.js <emitted dir>`.
- **Evidence:** screenshot links per `docs/agent-gui-regression.md`; probe output.
- **Risks:** RISK-004; `chart.html` inline script is 4 000+ lines — edit surgically around `acquireVsCodeApi()`.
- **Files:** `media/host-transport.js` (new), `media/cli-webview-boot.js`, `media/dashboard.js`, `media/plot-standalone.js`, `media/chart.html`, `media/grid.html`, `src/cli/emit*.ts`.

### WP-003 — Host Core extraction `L`

- **Objective:** move host-side message handling out of `activate()` into `vscode`-free modules behind `HostContext`.
- **In:** `src/host/hostContext.ts` (new, §7.4); `src/host/chartHost.ts`, `gridHost.ts`, `dashboardHost.ts`, `exportHost.ts` (new) containing the bodies of the handlers at `src/extension.ts:4215-4340` (chart incl. `vsplotterPlotViewport`, `plotFromGrid`, CSV export), `5235-5420` (grid incl. `vsplotterGridGetRows`, settings save), `1990-2114` (`handleDashboardRequest`), `353` (`handleCsvExportHostMessage`), `224` (`postGridRpc`); `src/host/vscodeHostContext.ts` (new) implementing `HostContext` with the VS Code API; `src/panelRegistry.ts` switched from `vscode.WebviewPanel` to a `PanelHandle` interface; `src/lazyGridHost.ts` and `src/formats.ts` notifications routed through `HostContext.notify`.
- **Out:** tree view, commands, quick picks, settings UI (stay in `extension.ts`); `vsplotter.ts` tree classes (unchanged).
- **Prerequisites:** WP-001. Do it **incrementally**: chart → grid → dashboard → export, one MR each, tests green between steps.
- **Outputs:** `src/host/**`; `extension.ts` reduced to adapter code; a `src/test/hostCore.test.ts` (new) driving handlers with a fake `HostContext` and no VS Code webview.
- **Acceptance:** all existing suites pass; GUI regression screenshots reviewed; `grep -c "vscode\." src/host/*.ts` → 0 except `vscodeHostContext.ts`; the CLI still compiles and `node out/cli.js dash gate-card --check` exits 1.
- **Validation:** full test run after each step; `npm run test:cli`.
- **Evidence:** per-step test logs; line-count delta of `extension.ts`.
- **Risks:** RISK-004, RISK-005 (new modules must not import `vscode` at top level).
- **Files:** `src/host/**` (new), `src/extension.ts`, `src/panelRegistry.ts`, `src/lazyGridHost.ts`, `src/formats.ts`.

### WP-004 — Tier 1: floating windows and state restore `M`

- **Objective:** *Open in New Window* for chart/grid/dashboard panels with faithful state restore after the reload and after VS Code restart.
- **In:** command `vsplotter.openInNewWindow` (title menu `editor/title` for VSPlotter view types, Plots tree context, command palette); feature detection: `vscode.commands.getCommands(true)` includes `workbench.action.moveEditorToNewWindow` **and** `semver(vscode.version) >= 1.88.0` (OWN-001); `ViewState` capture in the frontend (`setState` on change, debounced) and `initComplete{viewState}` → host echoes `viewState` back in `createPlot/createGrid*/createDashboard`; `WebviewPanelSerializer` for each view type persisting `{kind, files, settingsJson, viewState, floating}`; setting `vsplotter.desktop.openPanelsInNewWindow`.
- **Out:** browser windows; cross-window sync (WP-005).
- **Prerequisites:** WP-001, WP-002 (for `getState/setState` plumbing), WP-003 chart step at minimum.
- **Outputs:** commands, serializers, `package.json` contributions, README section.
- **Acceptance:** on VS Code ≥ 1.88 a chart moved to a new window re-renders with the same zoom and the grid keeps filters/column state; on < 1.88 the command is absent from menus and the palette reports "requires VS Code 1.88+"; after *Developer: Reload Window* floating panels return with content; `retainContextWhenHidden` settings still respected.
- **Validation:** new tests in `src/test/` using `@vscode/test-electron` at the pinned VS Code version (`.vscode-test.mjs`) executing the command and asserting `panel.visible` and a second `initComplete`; manual matrix Win/mac/Linux (UQ-001) with screenshots.
- **Evidence:** test log; screenshots of a floating chart and grid on each OS available.
- **Risks:** RISK-001; UQ-002/UQ-003.
- **Files:** `src/extension.ts`, `src/host/viewState.ts` (new), `media/host-transport.js`, `media/*.js`, `package.json`, `README.md`.

### WP-005 — Cross-window synchronisation (optional) `S`

- **Objective:** opt-in cursor/x-range sync across charts of the same file, both tiers.
- **In:** `cursor.move {x}` / `xrange.set {min,max}` messages (add to WP-001 union), fan-out in `OpenPanelRegistry` by file key, setting `vsplotter.desktop.syncCursor`.
- **Out:** syncing grids/dashboards.
- **Prerequisites:** WP-003, WP-004.
- **Acceptance:** two charts of one file in two windows follow each other's cursor with no feedback loop (origin id echoed and ignored).
- **Validation:** unit test on fan-out; manual demo.
- **Files:** `src/host/sync.ts` (new), `media/plot-standalone.js`.

### WP-006 — VSPlotter Service (loopback HTTP + WebSocket) `XL`

- **Objective:** a `vscode`-free Node service that hosts sessions over loopback and is launchable from the extension (child process) and from the CLI (in-process).
- **In:** `src/service/main.ts` (entry; prints `{port, token}` JSON line on stdout), `server.ts` (HTTP static + routes §7.5), `ws.ts` (in-repo RFC 6455 server: handshake, masking, fragmentation, ping/pong, close; reuse frame code from `src/cli/printPdf.ts:306-340`), `sessions.ts` (session registry with `allowedFiles`), `serviceHostContext.ts` (implements `HostContext` with `fs`, settings from a JSON config passed at start, `notify` → stdout JSON events), `launcher.ts` in `src/host/` (spawns `process.execPath` with `ELECTRON_RUN_AS_NODE: '1'`, mirrors `src/formats.ts:507-521`; falls back to in-process `startService()` when spawn fails or `vsplotter.desktop.service = inProcess`); lifecycle: exits when the control socket closes; PID/port persisted in `context.globalStorageUri` for orphan cleanup.
- **Out:** browser launching (WP-007); backends (WP-009+).
- **Prerequisites:** WP-001, WP-003 (handlers), DEC-006, OWN-002.
- **Outputs:** `out/service/**`; `.vscodeignore` negation `!out/service/**/*.js` and `!out/host/**/*.js`, `!out/protocol/**/*.js` (coordinate with WP-016); CLI `vsplotter serve --live` wired in `src/cli.ts` via dynamic import.
- **Acceptance:** `node out/service/main.js --config <json>` and `ELECTRON_RUN_AS_NODE=1 <code> out/service/main.js …` both start, print the port/token, serve `/health`, `/media/chart.html`, accept a WS client with the token, reject without it (401) and with a foreign `Origin` (403); a session opened via the control channel answers `initComplete` with `createPlot` for `media/data/sampledata.csv`; process exits within 2 s of the control socket closing; `vsplotter serve <dir>` behaviour unchanged.
- **Validation:** `src/test/service.test.ts` (new; plain Node `http`/`net` clients, run inside the existing Mocha runner); `npm run test:cli`.
- **Evidence:** test log incl. both launch modes; `curl -s http://127.0.0.1:<port>/health`.
- **Risks:** RISK-002, RISK-003, UQ-008.
- **Files:** `src/service/**` (new), `src/host/launcher.ts` (new), `src/cli.ts`, `src/cli/args.ts`, `.vscodeignore`.

### WP-007 — Browser window launcher `M`

- **Objective:** open a service session as an OS window in the user's browser from the IDE and from the CLI.
- **In:** `src/host/browserLauncher.ts` (new) using `resolveChromeExecutable` (move it from `src/cli/printPdf.ts:146-176` to `src/host/chrome.ts`, keep the PDF import path working) to spawn `--app=<url> --user-data-dir=<isolated> --no-first-run --no-default-browser-check --new-window [--window-size=W,H] [--window-position=X,Y]`; fallback `vscode.env.openExternal(await vscode.env.asExternalUri(url))` in the IDE and `xdg-open`/`open`/`start` in the CLI; command `vsplotter.openInBrowserWindow`; setting `vsplotter.desktop.windowMode`; CLI `--open`.
- **Out:** geometry persistence (WP-008).
- **Prerequisites:** WP-006, OWN-006.
- **Acceptance:** with Chrome/Edge present, a toolbar-less window shows the chart within 3 s locally; without it, the default browser opens the URL; in a Remote-SSH session the URL opened on the client is the `asExternalUri` result and the chart renders (UQ-004/UQ-008 resolved in this WP); CSP allows the WS connection (coordinate with WP-017).
- **Validation:** automated: headless Chrome (`--headless=new --app=…`) driven like `scripts/offline-dash-probe.js` asserting a rendered `.u-series`; manual: Win/mac/Linux and one Remote target.
- **Evidence:** probe log; screenshots.
- **Risks:** RISK-006, ASM-004, UQ-005.
- **Files:** `src/host/browserLauncher.ts` (new), `src/host/chrome.ts` (new), `src/cli/printPdf.ts`, `src/extension.ts`, `src/cli.ts`.

### WP-008 — Window registry and geometry persistence `S`

- **Objective:** remember Tier 2 window geometry and reopen sets of windows.
- **In:** `window.geometry` message from the shell (resize/move, debounced), `WindowRegistry` in the service, persistence to `<globalStorage>/desktop-windows.json` (IDE) or `~/.vsplotter/windows.json` (CLI); command *Reopen last windows*.
- **Prerequisites:** WP-006, WP-007.
- **Acceptance:** closing and reopening a window restores size/position on X11/Windows/macOS; on failure falls back to defaults without error; UQ-010 documented.
- **Files:** `src/service/windows.ts` (new), `media/host-transport.js`.

### WP-009 — Backend Protocol v1 specification and TS client `M`

- **Objective:** publish the wire protocol (§7.4) and implement the service-side client.
- **In:** `docs/backend-protocol.md` (new), `schemas/vsplotter-backend-v1.json` (new), `src/backend/protocol.ts` (codecs; pure functions; `DataView`-based), `src/backend/wsClient.ts` (uses global `WebSocket` when available — Node ≥ 22 / Electron 42 — else the in-repo client from `printPdf.ts`), `src/backend/tcpClient.ts` (optional per OWN-003), `src/backend/reverseEndpoint.ts` (service `/backend` route).
- **Prerequisites:** WP-006; OWN-003.
- **Acceptance:** golden-frame unit tests (hex fixtures) for every frame type incl. malformed/oversized frames rejected without throwing; fuzz test (random bytes) never crashes the decoder; documentation includes byte-level tables and a hello/subscribe/batch example.
- **Validation:** `src/test/backendProtocol.test.ts` (new).
- **Files:** as listed.

### WP-010 — Reference backends (Rust, C++) and simulator `M`

- **Objective:** prove the protocol from both languages and give users a starting point.
- **In:** `examples/backends/sim-node/` (TypeScript simulator used by tests, compiled to `out/…`? — **no**: keep it under `scripts/backend-sim.js` so it ships with neither VSIX nor npm), `examples/backends/rust/` (tokio + tokio-tungstenite, ~150 lines), `examples/backends/cpp/` (single-file with a header-only WS lib such as IXWebSocket or Boost.Beast, CMake), each emitting a sine/noise/step signal set at a configurable rate; READMEs with build/run commands.
- **Prerequisites:** WP-009; OWN-004 (toolchains not in CI by default).
- **Acceptance:** each backend interoperates with the service (`vsplotter serve --live --backend ws://127.0.0.1:9001 --open` shows live traces); the Node simulator is used by WP-011 tests; `.vscodeignore` excludes `examples/backends/**` (UQ-011).
- **Files:** `scripts/backend-sim.js` (new), `examples/backends/**` (new), `.vscodeignore`.

### WP-011 — Stream engine `L`

- **Objective:** bounded, decimated, resumable streaming in the service (§7.8).
- **In:** `src/stream/ringBuffer.ts`, `subscriptions.ts`, `coalescer.ts`, `snapshot.ts` (new); integration with `src/plotDecimate.ts`; `stream.subscribe/unsubscribe/delta/status` handlers in `src/host/streamHost.ts` (new); settings `vsplotter.streaming.*`; extension-host proxy for M1/M2 (the extension forwards `stream.*` between webview `postMessage` and the service control channel).
- **Prerequisites:** WP-006, WP-009, WP-001 (message types).
- **Acceptance:** memory stays under the configured caps under a 1 kHz × 4-signal simulator for 10 minutes (RSS measured); no frame larger than the negotiated max; a window disconnected for 5 s resumes with either delta replay or snapshot and shows a gap marker; frames coalesce at the configured interval; unit tests for ring buffer wrap-around, envelope generation, and seq gap detection.
- **Validation:** `src/test/stream.test.ts` (new) with `scripts/backend-sim.js`; benchmark from WP-021.
- **Risks:** RISK-002, RISK-008; OWN-007 for targets.
- **Files:** `src/stream/**` (new), `src/host/streamHost.ts` (new), `src/extension.ts` (proxy).

### WP-012 — Frontend live rendering `M`

- **Objective:** render `stream.delta` in charts, grids, and dashboards.
- **In:** chart: append path using `setData(data, false)` + `setScale` for follow mode, envelope swap when zoomed out, gap handling; grid: tail-follow mode with AG Grid transactions or `rowData` replace for ≤ N rows (UQ-012); dashboard: `stat`/`events`/`check` widgets refresh from live snapshots; status badge from `stream.status`; pause/resume button; all behind `mode === 'live'`.
- **Prerequisites:** WP-002, WP-011.
- **Acceptance:** 20 fps updates for 32 signals × 10 k visible points without dropped frames on the reference machine (numbers from WP-021, not promised here); no growth of DOM nodes over time; CLI offline mode unaffected (screenshot regression).
- **Files:** `media/chart.html`, `media/plot-standalone.js`, `media/grid.html`, `media/dashboard.js`.

### WP-013 — Backend configuration, discovery, and tree integration `M`

- **Objective:** user-facing management of backends (§7.7).
- **In:** settings schema for `vsplotter.backends`; `__backends__` in `schemas/vsplotter.json` and `.vscode/vsplotter.json` parsing (mirror `parseFormatHandlers` in `src/formats.ts`); port-file discovery; **Backends** root in the Plots tree (mirror `FormatsRootItem`, `src/vsplotter.ts:2590`); commands connect/disconnect/status; restricted-mode gating; CLI `--backend` and `vsplotter list backends`.
- **Prerequisites:** WP-009, WP-011.
- **Acceptance:** a backend defined in `.vscode/vsplotter.json` appears in the tree with live status; disconnect/reconnect works; untrusted workspace hides backends with the same message pattern as converters.
- **Files:** `src/backend/config.ts` (new), `src/vsplotter.ts` (tree root), `src/extension.ts`, `schemas/vsplotter.json`, `src/cli/args.ts`, `src/cli/listCatalog.ts`.

### WP-014 — Recording and replay `M`

- **Objective:** persist streams and replay them through the same engine; export to CSV for the existing pipeline.
- **In:** `src/stream/recorder.ts`, `replayer.ts` (new); `.vsprec/` layout (OWN-008); CLI `vsplotter rec start|stop|export`; IDE commands; `rec export --csv` via `PlotFileData` → `csvChartExport`-compatible output.
- **Prerequisites:** WP-011.
- **Acceptance:** record 60 s from the simulator, replay at 4×, export CSV, and `vsplotter plot` the CSV; recordings survive a service crash (append-only, header rewritten on close).
- **Files:** as listed; `docs/desktop.md` section.

### WP-015 — CLI launch-mode regression tests `S`

- **Objective:** automate R3: the CLI runs identically under `node` and under the VS Code executable with `ELECTRON_RUN_AS_NODE=1`.
- **In:** `src/test/cliSubprocess.test.ts` (new) that spawns `out/cli.js` with (a) `process.execPath` of the test runner's Node and (b) the Electron under test — inside `@vscode/test-electron` the extension host's `process.execPath` **is** the VS Code binary, so spawn `process.execPath` with `ELECTRON_RUN_AS_NODE: '1'`; assert stdout/exit codes for `version` (0), `doctor --json` (0, `ok:true`), `dash gate-card --check --json` (1, `verdict FAIL`), `bogus` (2), `plot … --out <tmp>` (0, `index.html` exists); an import-order test that loads each `out/service/**`, `out/host/**`, `out/protocol/**`, `out/stream/**`, `out/backend/**` module in a fresh Node process **without** the stub and asserts no `Cannot find module 'vscode'`.
- **Prerequisites:** none (do it first; it protects everything else).
- **Acceptance:** tests pass in CI (`xvfb-run -a npm run test`); `docs/cli.md` gains a short "Running with the VS Code executable" subsection listing `ELECTRON_RUN_AS_NODE=1 "<path to code>" out/cli.js …` per OS.
- **Files:** `src/test/cliSubprocess.test.ts` (new), `docs/cli.md`.

### WP-016 — VSIX packaging and offline verification `M`

- **Objective:** guarantee R1/R2 mechanically.
- **In:** `scripts/check-vsix.js` (new): builds with `npx @vscode/vsce@2.32.0 package`, lists contents, asserts an allow-list (`out/*.js`, `out/cli/**`, `out/host/**`, `out/protocol/**`, `out/service/**`, `out/stream/**`, `out/backend/**`, `media/**` minus review shots, `schemas/**`, `node_modules/hyparquet/**`, README/CHANGELOG/LICENSE/icon), a deny-list (`examples/**`, `scripts/**`, `docs/**`, `src/**`, `*.map`, `*.vsix`), and a size budget (default ≤ 15 MB; current VSIX size to be recorded as baseline in the script's first run); `.vscodeignore` updates (`examples/**` — UQ-011; new `!out/<dir>/**/*.js` negations); offline test procedure in `docs/releasing.md`: install the VSIX in an isolated `--user-data-dir/--extensions-dir` with networking disabled (`unshare -n` on Linux) and run chart, grid, dashboard, *Open in New Window*, *Open in Browser Window* (with a local browser), `ELECTRON_RUN_AS_NODE` CLI smoke.
- **Prerequisites:** WP-006 (new out dirs); can start earlier for the baseline.
- **Acceptance:** `node scripts/check-vsix.js` passes; the offline procedure is executed once and its log attached; no outbound connection observed (`ss -tnp` shows only loopback for the VS Code test process, or `strace -f -e connect` filtered).
- **Files:** `scripts/check-vsix.js` (new), `.vscodeignore`, `docs/releasing.md`, `.gitlab-ci.yml` (add a `package` job that runs the check; no publish).

### WP-017 — Security hardening `M`

- **Objective:** implement §7.9 end to end and review it.
- **In:** token/Origin/Host checks (tests for 401/403 paths), CSP for `chart.html`/`grid.html` (IDE + live), `connect-src` for live mode only, frame-size limits, `allowedFiles` in service sessions, browser flag audit, restricted-mode gating, threat-model section in `docs/desktop.md`.
- **Prerequisites:** WP-006, WP-007, WP-009.
- **Acceptance:** negative tests pass; a page on `http://127.0.0.1:<other-port>` cannot connect to the WS (Origin mismatch); CSP does not break IDE panels (screenshot regression); `npm audit --omit=dev` clean (no new deps expected).
- **Files:** `src/service/**`, `media/*.html`, `docs/desktop.md`.

### WP-018 — Tests and CI `M`

- **Objective:** wire all new suites into the existing runner and CI, with headless-Chrome coverage for Tier 2.
- **In:** `.vscode-test.mjs` includes new suites; `scripts/live-window-probe.js` (new, modelled on `offline-dash-probe.js`) starts the service, opens `--headless=new --app=<url>`, asserts rendered series and a `stream.delta` round-trip with `scripts/backend-sim.js`; `.gitlab-ci.yml` runs unit + service + probe (Chrome already available in the dev image per `doctor` output) and the WP-016 package check; manual matrix (§11) as a checklist file `docs/plans/desktop/manual-matrix.md` (new) if OWN-009 = (a).
- **Prerequisites:** WP-006, WP-007, WP-011, WP-016.
- **Acceptance:** CI green on the MR; probe artefacts (PNG) attached.
- **Files:** `.vscode-test.mjs`, `.gitlab-ci.yml`, `scripts/live-window-probe.js` (new).

### WP-019 — Documentation `M`

- **Objective:** user and author docs for the new capabilities.
- **In:** `docs/desktop.md` (new: windows, browser mode, backends, streaming, recording, troubleshooting, threat model), `docs/backend-protocol.md` (WP-009), README sections (commands, settings, keybindings, CLI `serve --live`/`app`/`rec`), `docs/cli.md` (new commands + VS Code-executable launch), `docs/README.md` index rows, `CHANGELOG.md` `## [1.11.0]`.
- **Prerequisites:** the features they describe.
- **Acceptance:** every new command/setting in `package.json` appears in README; `docs/README.md` links resolve; CHANGELOG bullets are user outcomes.
- **Files:** as listed.

### WP-020 — Versioning, compatibility, and release preparation `S`

- **Objective:** ship as `1.11.0` with protocol/compat rules.
- **In:** bump `package.json` and both `package-lock.json` locations (AGENTS.md rule 3; only after confirming `v1.10.8` is the latest tag); `PROTOCOL_VERSION`/`backend protocolVersion` documented; compatibility matrix (VS Code min for Tier 1; Node/Electron versions tested); run the `docs/releasing.md` agent checklist incl. WP-016's offline procedure; hand off to a human (no tag/publish).
- **Prerequisites:** all P1–P4 WPs merged.
- **Acceptance:** release handoff message with VSIX path, checksum, contents notes, screenshot links, known limitations (UQ-* still open).

### WP-021 — Benchmark harness and performance targets `M`

- **Objective:** measure, then document, streaming throughput/latency and memory (DEC-010, OWN-007).
- **In:** extend `scripts/large-file-bench.js` pattern into `scripts/stream-bench.js` (new): drives `scripts/backend-sim.js` at configurable signals × Hz, measures service RSS, frame interval jitter, end-to-end latency (timestamp in frame vs. render `requestAnimationFrame` in headless Chrome), dropped frames; scenarios T1/T2/T3 from OWN-007; results table in `docs/desktop.md`.
- **Prerequisites:** WP-011, WP-012.
- **Acceptance:** reproducible numbers on the CI image and one developer machine; regressions > 20 % fail the (manual) benchmark job.

### WP-022 — Optional standalone shell spike (deferred) `S`

- **Objective:** only if OWN-005 = (b): evaluate an Electron **or** Tauri shell as a separate optional download that embeds the service and loads `media/*` via the WebSocket adapter. Produce a 1-page report; no VSIX change.
- **Prerequisites:** WP-006, WP-007; owner approval.

### WP-023 — Investigation: VS Code version behaviour matrix `S`

- **Objective:** resolve UQ-002/UQ-003 and inform OWN-001.
- **In:** run WP-004's test against VS Code `1.85.2`, `1.87.2`, `1.88.1`, current stable via `.vscode-test.mjs` `version`; test in Cursor manually; record which versions move webview panels successfully.
- **Outputs:** table in `docs/desktop.md`; recommendation for `engines.vscode`.

### WP-024 — Investigation: browser availability and app-mode behaviour per OS `S`

- **Objective:** resolve UQ-005/UQ-010 and inform OWN-006.
- **In:** on Windows 11 (Edge only), macOS (Safari only, then Chrome), Ubuntu GNOME Wayland and X11, Fedora KDE: does `--app` open a toolbar-less window; does `openExternal` open a window vs. tab; do positions restore.
- **Outputs:** table in `docs/desktop.md`; UX copy for the "no browser found" path.

---

## 9. Dependency graph and phasing

```mermaid
flowchart TD
  WP015["WP-015 CLI launch-mode tests"] --> WP001
  WP001["WP-001 Typed protocol"] --> WP002["WP-002 Frontend transport"]
  WP001 --> WP003["WP-003 Host Core extraction"]
  WP002 --> WP004["WP-004 Tier 1 windows"]
  WP003 --> WP004
  WP023["WP-023 VS Code matrix"] -.-> WP004
  WP004 --> WP005["WP-005 Cross-window sync"]
  WP003 --> WP006["WP-006 Service"]
  WP001 --> WP006
  WP006 --> WP007["WP-007 Browser launcher"]
  WP024["WP-024 Browser matrix"] -.-> WP007
  WP007 --> WP008["WP-008 Window registry"]
  WP006 --> WP009["WP-009 Backend protocol v1"]
  WP009 --> WP010["WP-010 Reference backends"]
  WP009 --> WP011["WP-011 Stream engine"]
  WP006 --> WP011
  WP002 --> WP012["WP-012 Live rendering"]
  WP011 --> WP012
  WP011 --> WP013["WP-013 Backend config & tree"]
  WP011 --> WP014["WP-014 Record/replay"]
  WP006 --> WP016["WP-016 VSIX & offline checks"]
  WP006 --> WP017["WP-017 Security"]
  WP007 --> WP017
  WP009 --> WP017
  WP011 --> WP021["WP-021 Benchmarks"]
  WP012 --> WP021
  WP007 --> WP018["WP-018 Tests & CI"]
  WP011 --> WP018
  WP016 --> WP018
  WP018 --> WP019["WP-019 Docs"]
  WP021 --> WP019
  WP019 --> WP020["WP-020 Release prep"]
  WP007 -.-> WP022["WP-022 Optional shell spike"]
```

**Parallelism:** after WP-001, three tracks can run concurrently — frontend (WP-002 → WP-012), host (WP-003 → WP-004/WP-006), and protocol (WP-009 → WP-010). WP-015 and WP-016 (baseline part) can start immediately. Investigation WPs (023/024) are independent and unblock owner decisions early.

**Milestones:** *M-A* Tier 1 usable (WP-001…004, 015); *M-B* Tier 2 usable from IDE and CLI (WP-006…008, 016, 017); *M-C* streaming with a reference backend (WP-009…013, 021); *M-D* release candidate (WP-014, 018…020).

---

## 10. Agent handoff instructions

1. **Before any WP:** read `AGENTS.md`, this document's §0, §7, your WP, and the register entries it cites. Confirm the baseline (`git log -1`, `package.json` version, `git tag -l 'v*'`). If `main` has moved, re-locate cited symbols by name.
2. **Branch/commit:** one MR per WP (WP-003 is split into four MRs). Commit subjects: imperative, varied verbs, e.g. `add typed host protocol union`, `extract chart host handlers`, `wire moveEditorToNewWindow command`, `guard loopback service with session token`.
3. **CHANGELOG:** add bullets under `## [1.11.0]` (create the heading in the first MR that changes user-visible behaviour; WP-020 bumps versions).
4. **Never** add `vscode` imports to `src/protocol`, `src/host` (except `vscodeHostContext.ts`), `src/service`, `src/stream`, `src/backend`; the WP-015 import-order test enforces it.
5. **Never** add runtime npm dependencies without an owner decision; the VSIX must stay dependency-free apart from `hyparquet`.
6. **Frontend edits:** keep ES5-compatible syntax used by `media/*.js`; update CLI copy lists; run the GUI screenshot regression and link every PNG in the MR (per `AGENTS.md` "Visual regression handoff").
7. **Testing gates:** `npm run compile && npm run lint && xvfb-run -a npm run test && npm run test:cli`; plus the WP's own validation list. Attach logs.
8. **Owner decisions:** if your WP is blocked on an `OWN-*` item, implement the recommended option behind a setting/flag and state the assumption in the MR; do not silently pick a different option.
9. **Unresolved questions:** when you resolve a `UQ-*`, update `02-decision-register.md` (status, evidence, date) in the same MR.
10. **Do not** tag, publish, or push to protected branches; release publication is human-owned (`docs/releasing.md`).

---

## 11. Validation and acceptance matrix

| Requirement / capability | Automated check | Manual check | Evidence artefact |
|---|---|---|---|
| R1 VSIX-only | `scripts/check-vsix.js` allow/deny lists + size budget (WP-016) | Install candidate VSIX in isolated dirs (`docs/releasing.md`) | check log, `unzip -l` |
| R2 Offline | Offline install/run under `unshare -n` script (WP-016); `strace`/`ss` loopback-only assertion | Run all features with Wi-Fi off on one Windows/macOS machine | log + screenshots |
| R3 CLI via VS Code executable | `cliSubprocess.test.ts` under `node` and `ELECTRON_RUN_AS_NODE` (WP-015) | `ELECTRON_RUN_AS_NODE=1 "<code>" out/cli.js doctor` on each OS | test log |
| R4 Shared code | import-order test; `grep -c "vscode\."` gate on new dirs; single `media/` served by all hosts | Code review | grep output in MR |
| Tier 1 floating windows | vscode-test executing `moveEditorToNewWindow` + second `initComplete` (WP-004) | Win/mac/Linux: move, resize, multi-monitor, reload window, restore | screenshots per OS |
| Tier 2 browser windows | headless `--app` probe renders series (WP-018) | Chrome/Edge/Safari/default-browser fallback; Remote-SSH | probe PNG, screenshots |
| Backend protocol | golden + fuzz tests (WP-009); interop with Rust and C++ examples (WP-010, manual or CI if toolchains) | Run each reference backend | logs |
| Streaming | ring-buffer/coalescer unit tests; 10-minute soak under caps (WP-011); benchmark (WP-021) | Visual smoothness check | RSS plot, bench table |
| Security | 401/403/Origin/CSP negative tests (WP-017) | Threat-model review | test log |
| Regression | full existing suites + GUI screenshots after every MR | Screenshot review by owner | PNG links |

---

## 12. Risks, assumptions, unresolved questions

Maintained in [02-decision-register.md](02-decision-register.md): `RISK-001…009`, `ASM-001…008`, `UQ-001…012`, `OWN-001…010`. The plan is intentionally robust to the most likely negative outcomes: if Tier 1 proves unreliable on some VS Code version, Tier 2 still delivers windows; if browsers are unavailable on a target Linux fleet, Tier 1 still delivers windows; if the `runAsNode` fuse is ever disabled, the service runs in-process.

---

## 13. References

Repository evidence is cited inline with `path:line` at commit `17e37e86`. External sources (all accessed 2026-09-19):

1. VS Code release notes 1.85 — Floating editor windows and window commands. https://code.visualstudio.com/updates/v1_85
2. VS Code release notes 1.86 — Restore auxiliary windows; notebooks in floating windows. https://code.visualstudio.com/updates/v1_86
3. VS Code release notes 1.88 — "Custom editor support in floating windows … generally all editors that use the webview API … moving a webview-based editor between windows requires the contents of that editor to reload." https://code.visualstudio.com/updates/v1_88
4. microsoft/vscode issue #213516 "Move a webview into another editor window" — closed `not_planned` 2025-02-13; reporter confirms `workbench.action.moveEditorToNewWindow` works for webview panels; no API to open directly in a new window. https://github.com/microsoft/vscode/issues/213516
5. microsoft/vscode `src/vs/workbench/browser/parts/editor/editorCommands.ts` (main) — command ID constants. https://github.com/microsoft/vscode/blob/main/src/vs/workbench/browser/parts/editor/editorCommands.ts
6. microsoft/vscode issue #208198 — test plan for iframe/webview editors in floating windows (macOS/Linux/Windows). https://github.com/microsoft/vscode/issues/208198
7. VS Code Webview API guide — `localResourceRoots`, CSP, `getState`/`setState`, `WebviewPanelSerializer`, `retainContextWhenHidden`. https://code.visualstudio.com/api/extension-guides/webview
8. VS Code Publishing Extensions — platform-specific extensions and targets; "Why does vsce not preserve file attributes?" https://code.visualstudio.com/api/working-with-extensions/publishing-extension
9. VS Code Supporting Remote Development — `vscode.env.openExternal` localhost forwarding, `vscode.env.asExternalUri`, `extensionKind`. https://code.visualstudio.com/api/advanced-topics/remote-extensions
10. Electron docs — Environment Variables: `ELECTRON_RUN_AS_NODE` ("Starts the process as a normal Node.js process … If the `runAsNode` fuse is disabled, `ELECTRON_RUN_AS_NODE` will be ignored"). https://www.electronjs.org/docs/latest/api/environment-variables
11. Electron docs — Application Packaging (prebuilt binaries, `resources/app`, asar, rebranding). https://www.electronjs.org/docs/latest/tutorial/application-distribution
12. Electron docs — Security checklist (context isolation, sandbox, CSP, navigation, IPC sender validation, current version). https://www.electronjs.org/docs/latest/tutorial/security
13. Electron release v44.4.3 (2026-09-18) asset sizes via GitHub API: darwin-arm64 130.1 MB, darwin-x64 134.2 MB, linux-x64 123.0 MB, linux-arm64 124.0 MB, win32-x64 158.2 MB, win32-arm64 156.3 MB. https://api.github.com/repos/electron/electron/releases/latest
14. Tauri v2 Prerequisites — WebView2 ("already installed on Windows 10 (from version 1803 onward)"), `libwebkit2gtk-4.1-dev` on Linux, Rust, Xcode. https://v2.tauri.app/start/prerequisites/
15. Chromium command-line switches — `--app` "launched in application mode". https://peter.sh/experiments/chromium-command-line-switches/ ; Chromium man page: "Runs URL in app mode: with no browser toolbars." https://chromium.googlesource.com/chromium/reference_builds/chrome_linux64/+/0d1bb842adbfba622c7273213b391b3eebba47fc/chrome.1
16. microsoft/vscode-vsce issue #512 — packaging on Windows loses exec bits. https://github.com/microsoft/vscode-vsce/issues/512
17. Marketplace package-size limit (community report: 25 MiB default, exceptions on request) — StackOverflow 66562185. https://stackoverflow.com/questions/66562185 — treated as `[ASSUMPTION]` ASM-007, not official documentation.
18. Empirical run in this analysis: VS Code 1.138.0 (`@vscode/test-electron` download, linux-x64), Electron 42.10.0 / Node 24.18.1, commands listed in §2.3.

