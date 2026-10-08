# Desktop capabilities — decision and assumption register

Stable identifiers for cross-referencing from the [implementation plan](01-trade-study-and-implementation-plan.md) and from future work-package commits/MRs. Do not renumber; append.

Legend — **Status:** `decided` (by this analysis), `owner` (requires repository-owner approval), `open` (unresolved). **Blocks:** work packages that cannot be finished (or in some cases started) until the item is resolved.

## 1. Decisions made by the analysis (DEC-*)

| ID | Decision | Rationale / evidence | Status |
|---|---|---|---|
| DEC-001 | Target architecture is the two-tier hybrid: VS Code auxiliary windows (Tier 1) + loopback service with browser app windows (Tier 2), sharing one host-neutral Host Core. | Plan §6–§8; both tiers pass R1–R4; Electron/Tauri fail or are conditional on R1/R2 and score far lower on the weighted study. | decided |
| DEC-002 | No GUI runtime (Electron, Tauri, WebView2 loader, etc.) is added to the VSIX. | R1/R2; Electron zips are 123–158 MB per platform (Electron v44.4.3 release assets, accessed 2026-09-19). | decided |
| DEC-003 | The CLI entry `src/cli.ts` keeps its structure: `installVscodeStub()` first, then dynamic imports; new modules must be dynamically imported after the stub and must not import `vscode` at module top level unless they are IDE-only. | `src/cli.ts:10,45-47,138-142`; `src/cli/installVscodeStub.ts`. | decided |
| DEC-004 | The frontend keeps a single message-shaped API (`postMessage` / `window 'message'` events) and gains one **transport adapter** (`media/host-transport.js`, new) implementing `vscode` postMessage, the local CLI provider, and WebSocket. The IDE path stays byte-for-byte equivalent when no other transport is configured. | Existing seams: `media/cli-webview-boot.js:379-459`, `media/dashboard.js:30-66`, `media/plot-standalone.js:3987-3993`; AGENTS.md "IDE path unchanged when the provider is unset". | decided |
| DEC-005 | Host-side message handlers move from closures inside `activate()` in `src/extension.ts` into `src/host/` (new) behind a `HostContext` interface; `extension.ts` becomes a thin VS Code adapter. | `src/extension.ts:914` (`activate`), 1990 (`handleDashboardRequest`), 4201–4340 (chart handler), 5235+ (grid handler). | decided |
| DEC-006 | The VSPlotter Service is plain Node (`out/service/*.js`, new). Inside VS Code it is launched with `process.execPath` + `ELECTRON_RUN_AS_NODE=1` (same pattern as `src/formats.ts:510-521`); from the CLI it runs inside the CLI process. | Verified: VS Code 1.138.0 binary runs `out/cli.js` under `ELECTRON_RUN_AS_NODE=1` (plan §4.3). Default process model still subject to OWN-002. | decided |
| DEC-007 | Backend protocol v1 uses WebSocket as the mandatory transport with JSON control frames and binary columnar data frames; length-prefixed TCP is an optional second transport with identical payloads. HTTP is used only for discovery/health. | Plan §7.4; WebSocket is browser-reachable and has mature Rust/C++ libraries; binary frames avoid JSON number cost. Transport set subject to OWN-003. | decided |
| DEC-008 | Untrusted backend data is treated exactly like untrusted file data: schema-validated, size-bounded, never evaluated; dashboard hook/expression sandboxing (`media/dashboard-hook-realm.js`, `src/cli/evalDashExpr.ts`) is unchanged. | Existing security posture (`package.json:22-27` `untrustedWorkspaces: limited`). | decided |
| DEC-009 | Streaming reuses `src/plotDecimate.ts` (min/max envelope) for host-side decimation and uPlot `setData` for incremental redraw; no new charting library. | `media/chart.html:4641` already re-renders via `setData`; `docs/plans/plan-plot-decimation.md` shipped in 1.10.8. | decided |
| DEC-010 | Performance numbers are not claimed in the plan; a benchmark harness work package (WP-021) must produce them before the docs advertise them. | No throughput targets exist in the repo; only file-size measurements in `docs/large-files.md`. | decided |
| DEC-011 | Deliverables live under `docs/plans/desktop/`; `docs/plans/README.md` and `docs/README.md` link to them. | `docs/plans/` is the existing handoff-spec location. | decided |
| DEC-012 | Version policy: desktop work ships as a new **minor** (`1.11.0`) with a fresh `## [1.11.0]` CHANGELOG section, because `1.10.8` is already tagged. | AGENTS.md "Versioning" rule 3; `git tag` shows `v1.10.8`. | decided |
| DEC-013 | Tier 1 uses the public command `workbench.action.moveEditorToNewWindow` after `panel.reveal()`; there is no extension API to create a webview directly in a new window. | microsoft/vscode#213516 (closed `not_planned` 2025-02-13); `editorCommands.ts` `MOVE_EDITOR_INTO_NEW_WINDOW_COMMAND_ID`. | decided |

## 2. Decisions requiring owner approval (OWN-*)

| ID | Question | Options | Recommendation | Blocks |
|---|---|---|---|---|
| OWN-001 | Minimum VS Code version for Tier 1. `engines.vscode` is `^1.60.0`; webviews in floating windows need ≥ 1.88 (March 2024). | (a) keep `^1.60.0` and feature-detect (`vscode.version` ≥ 1.88 → show command; else hide); (b) bump `engines.vscode` to `^1.88.0`. | (a) for 1.11.0; revisit (b) later. Bumping drops users on old VS Code without giving them anything. | WP-004 (final acceptance), WP-020 |
| OWN-002 | Service process model inside VS Code. | (a) child process via `process.execPath` + `ELECTRON_RUN_AS_NODE=1`; (b) `worker_threads` inside the extension host; (c) in-process on the extension host event loop. | (a) default, with (c) as automatic fallback when spawning fails (e.g. `runAsNode` fuse disabled in some fork). (b) cannot own a listening socket independently of the host lifecycle in a simpler way than (a). | WP-006 |
| OWN-003 | Backend transports in v1. | WebSocket only; WebSocket + length-prefixed TCP; also Unix socket / named pipe. | WebSocket mandatory + TCP optional (same frames). Defer IPC sockets. | WP-009, WP-010 |
| OWN-004 | Reference Rust and C++ backends in this repository. | (a) `examples/backends/{rust,cpp}` with build instructions, not built in CI; (b) built in CI (adds toolchains to `.devcontainer/Dockerfile`); (c) separate repository. | (a) now; (b) only if CI images can grow. Sources are excluded from the VSIX by `.vscodeignore` (`examples/` is not listed today — WP-016 must add it, see UQ-011). | WP-010, WP-018 |
| OWN-005 | Standalone Electron/Tauri shell as an optional distribution channel (never in the VSIX). | (a) not planned; (b) spike after Tier 2 ships. | (a). Tier 2 + CLI already gives standalone windows without VS Code. | WP-022 |
| OWN-006 | Browser app-mode launcher. | (a) use discovered Chrome/Edge/Chromium with `--app=` and an isolated `--user-data-dir`; fall back to `vscode.env.openExternal`; (b) always `openExternal` (default browser tab/window). | (a). Reuses `resolveChromeExecutable` in `src/cli/printPdf.ts:146-176`. Default can be a setting `vsplotter.desktop.windowMode`. | WP-007, WP-008 |
| OWN-007 | Performance targets for streaming (signals × update rate × windows). | To be defined by owner; proposal: tiers "T1: 32 signals @ 100 Hz", "T2: 512 signals @ 10 Hz", "T3: 4 signals @ 1 kHz", each with ≤ 100 ms display latency and bounded memory. | Adopt the three tiers as *initial* benchmark scenarios only; publish numbers after WP-021. | WP-011 acceptance, WP-021 |
| OWN-008 | Recording file format. | (a) newline-delimited JSON control + binary chunk files; (b) single CSV per recording (lossy for metadata); (c) both: native format + CSV export via existing pipeline. | (c). | WP-014 |
| OWN-009 | CI platform coverage. `.gitlab-ci.yml` runs Linux Docker only. | (a) Linux only + manual macOS/Windows checklist; (b) add macOS/Windows runners. | (a) for 1.11.0 with the manual matrix in plan §10; (b) when runners exist. | WP-018, validation matrix |
| OWN-010 | Settings surface names (`vsplotter.desktop.*`, `vsplotter.backends`, `__backends__` in `.vscode/vsplotter.json`). | Accept proposed names or rename. | Accept names in plan §8.4. | WP-013, WP-019 |

## 3. Assumptions (ASM-*)

| ID | Assumption | Basis | If false |
|---|---|---|---|
| ASM-001 | VS Code (and Cursor) keep the Electron `runAsNode` fuse enabled, so `ELECTRON_RUN_AS_NODE=1` continues to work. | Verified on VS Code 1.138.0; VS Code's own tooling relies on it; Electron docs note the fuse can disable it. | Service falls back to in-process mode (OWN-002 (c)); CLI users run `node out/cli.js` as documented in `docs/cli.md`. |
| ASM-002 | Auxiliary (floating) windows behave the same on Windows, macOS, and Linux X11/Wayland for webview panels. | VS Code 1.88 notes; test issue microsoft/vscode#208198 lists all three OSs as tested. Not verified by this analysis. | Document per-OS caveats (UQ-001). |
| ASM-003 | A clean Windows 10/11 or macOS machine has a usable browser (Edge / Safari). | OS defaults. | Tier 2 unavailable there — unlikely. |
| ASM-004 | Chromium-based browsers honour `--app=<url>` and `--user-data-dir` for isolated profiles. | Chromium switch list (peter.sh), Chromium man page. | Fall back to `openExternal`. |
| ASM-005 | uPlot 1.6.30 `setData` redraw cost scales roughly linearly in points and is adequate for the point budgets already used (≤ 100 000/series). | Bundled `media/lib/uPlot.iife.min.js` header; existing decimation defaults. | Lower budgets for live plots (setting). |
| ASM-006 | AG Grid Community 32.1.0 can accept periodic row updates (transactions / `setGridOption('rowData')`) at ≤ 10 Hz without UI stalls for ≤ 100 000 rows. | Library version from bundle string `"32.1.0"`. Needs benchmarking (WP-021). | Live grids restricted to tail windows. |
| ASM-007 | The Marketplace has a default VSIX size limit (community reports 25 MiB with exceptions on request). Local `Install from VSIX` has no documented limit. | StackOverflow / GitHub reports, not official docs. | Irrelevant for the recommended design (no size growth); would matter for Electron-in-VSIX. |
| ASM-008 | Users' Rust/C++ backends can link a WebSocket library (tungstenite / tokio-tungstenite; Boost.Beast, uWebSockets, IXWebSocket). | Ecosystem knowledge. | TCP framed transport (OWN-003). |

## 4. Unresolved questions (UQ-*)

| ID | Question | Evidence required | Blocks |
|---|---|---|---|
| UQ-001 | Do VSPlotter webview panels move into floating windows on all three OSs, and what exactly is lost on the reload? (zoom, filters, modal state) | Manual matrix run of WP-004 on Windows/macOS/Linux; screenshots per `docs/agent-gui-regression.md`. | WP-004 acceptance |
| UQ-002 | What is the earliest VS Code version where `workbench.action.moveEditorToNewWindow` works for webview panels (1.85 command exists; 1.88 webview support)? | Test against 1.85, 1.87, 1.88 via `@vscode/test-electron` `version` option. | WP-004, WP-023 |
| UQ-003 | Does Cursor (a VS Code fork the CLI already discovers, `src/cli/paths.ts:121-122`) support floating webview windows? | Manual test in current Cursor. | WP-004 docs |
| UQ-004 | Can a VS Code webview (main or floating) open a `ws://127.0.0.1:<port>` connection under the current CSP, and in Remote setups after `asExternalUri`? | Prototype in WP-006/WP-007; check `connect-src` in `media/dashboard.html:7`. | WP-006, WP-007 |
| UQ-005 | Browser availability on target Linux images (headless CI images have none; typical desktops do). | Owner input on target fleet. | WP-007 UX copy |
| UQ-006 | Actual throughput/latency of the stream path on representative hardware. | WP-021 harness results. | WP-011 acceptance, docs |
| UQ-007 | Do users need TCP/IPC in addition to WebSocket for embedded backends? | Owner/user survey. | OWN-003 |
| UQ-008 | Does spawning `process.execPath` with `ELECTRON_RUN_AS_NODE=1` work from the extension host in Remote-SSH/WSL/Containers (the execPath is the *server's* Node, not Electron)? | Test in a Remote-SSH session; expected to work because `ELECTRON_RUN_AS_NODE` is a no-op for plain Node (comment in `src/formats.ts:507-508`). | WP-006 |
| UQ-009 | Which `media/*.js` files need `data-ide-only` gating adjustments when served over HTTP (Tier 2) rather than CLI offline mode? | Audit during WP-002. | WP-002 |
| UQ-010 | Wayland: do floating windows and browser `--app` windows restore positions? | Manual test. | WP-008 docs |
| UQ-011 | `examples/` is currently **not** excluded by `.vscodeignore` (only `.npmignore` excludes it). Adding reference backends there would ship sources in the VSIX. Confirm the intended exclusion list. | Run `npx @vscode/vsce ls` before/after. | WP-016 |
| UQ-012 | Does AG Grid 32.1.0 infinite row model (already used for lazy grids) suit a live tail-follow mode, or is the client-side row model with transactions better? | Spike in WP-012. | WP-012 |

## 5. Risks (RISK-*)

| ID | Risk | Likelihood / impact | Mitigation | Owning WP |
|---|---|---|---|---|
| RISK-001 | VS Code renames floating-window commands or changes webview reload semantics. | Low / medium | Feature-detect command availability with `vscode.commands.getCommands`; keep `initComplete` handshake as the single re-hydration path; `WebviewPanelSerializer`. | WP-004 |
| RISK-002 | Extension host event loop saturates under streaming. | Medium / high | Child-process service (OWN-002 (a)); batching; backpressure; per-window budgets. | WP-006, WP-011 |
| RISK-003 | Loopback server exposes local files to other local processes/pages. | Medium / high | 127.0.0.1 bind, random bearer token per session, `Origin`/`Host` checks, path allow-list identical to `allowedFiles`, CSP on served shells, no directory listing. | WP-017 |
| RISK-004 | Host Core extraction regresses IDE behaviour. | Medium / high | Incremental extraction per panel type; existing 23 test suite files and GUI screenshot regression (`src/test/guiRegression.screenshots.test.ts`) run at each step. | WP-003 |
| RISK-005 | CLI breaks because a new module imports `vscode` before the stub. | Medium / high | New sub-process regression tests under both `node` and `code --ELECTRON_RUN_AS_NODE` (WP-015); lint rule / import-order test. | WP-015 |
| RISK-006 | Browser popup blockers and `--app` windows spawning as tabs. | Medium / low | Open windows from the host (spawn browser) instead of `window.open`; documented fallback; reuse existing popup guidance in `docs/cli.md`. | WP-007 |
| RISK-007 | Backend protocol churn breaks third-party backends. | Medium / medium | Versioned protocol (`protocolVersion`), capability negotiation, JSON schema in `schemas/`, compatibility tests with the reference backends. | WP-009, WP-020 |
| RISK-008 | Memory growth from unbounded buffers. | Medium / high | Ring buffers with explicit caps (points and bytes) per signal; recording to disk instead of RAM. | WP-011, WP-014 |
| RISK-009 | VSIX accidentally grows (e.g. reference backend sources, recordings, test fixtures). | Low / medium | VSIX content assertion script in WP-016 with an allow-list and size budget. | WP-016 |

## 6. Revision 2026-10-08 — package-manager desktop app

The constraint change and rescore are in [03-revision-package-manager.md](03-revision-package-manager.md). Entries here supersede earlier rows only where the “Supersedes” column says so. Do not renumber the September IDs.

### Decisions (DEC-014–020)

| ID | Decision | Supersedes | Rationale |
|---|---|---|---|
| DEC-014 | R1 splits into R1a and R1b. The extension stays a VSIX and must work with no second install. A desktop executable may be distributed separately through a standard package manager (Cargo, npm, Homebrew, winget, apt). A custom installer is not an acceptable primary channel. | The blanket reading of DEC-002 | Owner direction, 2026-10-08. |
| DEC-015 | Default build order stays the September hybrid: Tier 1 floating VS Code windows, then the TypeScript Host Core and loopback service. Browser `--app` windows are the standalone fallback. | DEC-001’s implication that no further shell will be designed | Rescore: H 454, I 418, E 410, F 390 (max 500). Sensitivity that boosts native windows and Rust-author fit still ranks H first (458) and I second (442). |
| DEC-016 | An optional Tier 3 Rust window shell is in scope after the service exists. Prefer `wry` + `tao` for the spike. Adopt full Tauri 2 only if that spike needs its sidecar, menu, or bundle tooling. The shell embeds `media/` and contains no plot engine. | OWN-005 option (a) “not planned” | R1b allows it. R4 forbids a Rust rewrite of the engine. |
| DEC-017 | The shell’s JS host is discovered, not vendored: `node` on `PATH` (≥ 18), else the VS Code/Cursor executable with `ELECTRON_RUN_AS_NODE=1`, else a hard error that names both. | — | crates.io’s 10 MiB crate limit cannot hold a Node binary. VS Code-as-Node was verified in plan §2.3. `src/formats.ts` already uses this fallback. |
| DEC-018 | The Cargo shell is not part of the 1.11.0 Tier 1 release. | DEC-012’s implication that “desktop work” is one minor | Tier 1 does not need Rust. Shipping them together recreates the September scope problem. |
| DEC-019 | Electron inside the VSIX stays rejected. Electron outside the VSIX is a legal package-manager artifact and the fallback shell only if WebKitGTK/WebView2 cannot run `media/grid.html` and `media/chart.html`. | DEC-002, narrowed | F scores 390, last in the rescore, mostly because typical Electron installers are not Cargo and the app ships a second Chromium. |
| DEC-020 | Do not document `cargo binstall` as the install command until a GitLab artifact URL is shown to work. The first documented install is `cargo install --git` against this repository. | — | cargo-binstall’s default GitLab permalinks are documented as a GitLab EE API feature. This repo is on gitlab.com. |

### Owner decisions (OWN-011–014)

| ID | Question | Options | Recommendation | Blocks |
|---|---|---|---|---|
| OWN-011 | When to start the Rust shell relative to Tier 1. | (a) after Tier 1 and the service; (b) shell spike in parallel with Tier 1; (c) shell instead of Tier 1. | (a). (c) only if a non-VS-Code, non-browser process is a hard product requirement. | WP-022, WP-025 |
| OWN-012 | Window library. | (a) `wry` + `tao`; (b) Tauri 2 from the start. | (a) for the spike. Revisit if menus or sidecar packaging dominate the spike notes. | WP-025 |
| OWN-013 | Linux WebKitGTK as a declared distro dependency. | (a) accept `libwebkit2gtk-4.1-0` from apt/dnf; (b) reject and use Electron (F) on Linux. | (a) unless WP-022 shows AG Grid or uPlot broken. | WP-022 |
| OWN-014 | Prebuilt binary host. | (a) GitLab generic package + explicit binstall `pkg-url`; (b) a second forge used only for release binaries; (c) source install only. | (a). (c) until (a) is demonstrated. | WP-026, UQ-013 |

### Assumptions (ASM-009–011)

| ID | Assumption | Basis | If false |
|---|---|---|---|
| ASM-009 | `cargo install --git` of a `wry` binary is an acceptable install for the desktop audience, including a compile on the user machine. | R1b names Cargo. | Ship prebuilt binaries through OWN-014 before calling Tier 3 done. |
| ASM-010 | WebKitGTK 4.1 and WebView2 can run the existing `media/` UI well enough for a spike gate. | Pages are ordinary HTML/JS. AG Grid 32 and uPlot 1.6.30 have not been tried in those webviews. | DEC-019 fallback: Electron outside the VSIX. |
| ASM-011 | Users who want the desktop shell already have Node or VS Code/Cursor. | CLI requires Node 18+; the extension requires VS Code. | The shell stays optional and Tier 1/2 still work. Do not vendor Node to paper over this. |

### Unresolved questions (UQ-013–016)

| ID | Question | Evidence required | Blocks |
|---|---|---|---|
| UQ-013 | Which GitLab release or generic-package URL does `cargo binstall` accept for this project? | A published test asset and a successful `cargo binstall --pkg-url …`. | WP-026, DEC-020 |
| UQ-014 | Does AG Grid 32.1.0 and uPlot 1.6.30 render and scroll correctly under WebKitGTK 4.1 and WebView2? | WP-022 spike notes and a screenshot. | OWN-013, DEC-019 |
| UQ-015 | Can `wry` open a second window in the same process against the same loopback origin without a new webview profile bug? | Spike with two sessions. | WP-025 |
| UQ-016 | Should the VSIX command *Open in desktop app* shell out to `vsplotter-desktop` on `PATH`, or only document the CLI? | Owner preference (no score impact). | A small follow-up after WP-025; not a Tier 1 blocker |

### Risks (RISK-010–012)

| ID | Risk | Likelihood / impact | Mitigation | Owning WP |
|---|---|---|---|---|
| RISK-010 | System webview cannot run the current grid or chart. | Medium / high | WP-022 before packaging. Fall back to F. | WP-022 |
| RISK-011 | Source install fails for lack of WebKit headers or a JS host. | High / medium | Detect and print the missing package. Do not download it. | WP-025 |
| RISK-012 | `cargo binstall` is documented and then 404s on GitLab. | Medium / medium | DEC-020: source install first. | WP-026 |
