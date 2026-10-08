# VSPlotter desktop capabilities — executive summary

**Status:** revised 2026-10-08 (research and planning only; nothing implemented).
**Baseline reviewed:** `main` @ `17e37e8` (2026-09-08), `package.json` version `1.10.8` (tagged `v1.10.8`).
**Companion documents:** [trade study and implementation plan](01-trade-study-and-implementation-plan.md) (September baseline), [revision for a package-manager desktop app](03-revision-package-manager.md) (current), [decision and assumption register](02-decision-register.md).

## Current recommendation (2026-10-08)

The extension stays a VSIX. A desktop application may now be a **separate, optional executable installed with a standard package manager** (Cargo is the example). That change does **not** replace the September hybrid as the default build. It adds an optional native shell after the shared host exists.

1. **Tier 1 — Floating VS Code windows.** Still the first thing to ship. No extra install.
2. **Tier 2 — Loopback service.** Still the shared host for the CLI, browser windows, backends, and any native shell. Browser `--app` windows stay a fallback, not the native product.
3. **Tier 3 — Optional Cargo-distributed window shell.** A small Rust binary (`wry`/`tao`, or Tauri 2 if its sidecar and bundle tooling earn their keep) loads the same `media/` pages and talks to the TypeScript Host Core. Install with `cargo install --git` and, once release assets exist, `cargo binstall`. Do not put this binary in the VSIX. Do not rewrite the plot engine in Rust. Do not vendor Node inside the crate (crates.io’s crate limit is 10 MiB). The shell uses `node` on `PATH`, or the installed VS Code/Cursor executable with `ELECTRON_RUN_AS_NODE=1`.

Electron inside the VSIX stays rejected. An Electron app outside the VSIX is a legal package-manager artifact (winget, Homebrew) but a worse fit than Cargo: its usual packages are per-OS installers, and it ships a second Chromium. Use it only if the system webview cannot run the existing AG Grid / uPlot UI.

The rescore is in [03-revision-package-manager.md](03-revision-package-manager.md). Weighted totals under the new rules: hybrid A+D **454**, browser service **436**, VS Code windows only **431**, hybrid A+Cargo shell **418**, Cargo shell alone **410**, Electron-outside-VSIX **390** (maximum 500). The Cargo shell wins native window chrome and the Rust install story. It loses on the system WebKit dependency, a second language, and current Linux-only CI.

## September 2026 recommendation

Adopt a **two-tier, host-neutral architecture** that adds desktop-style windows without introducing a new GUI runtime:

1. **Tier 1 — Floating VS Code windows.** Reuse VS Code's own auxiliary-window feature. Every VSPlotter chart, grid, and dashboard panel gains an *Open in New Window* action that moves the existing webview panel into an independently movable, resizable, multi-monitor OS window (VS Code ≥ 1.88 supports webview panels in floating windows). This is the zero-packaging path and covers the core "movable and resizable windows" requirement inside the IDE.
2. **Tier 2 — Loopback service + browser app windows.** Extract the host-side logic that today lives in `src/extension.ts` closures into a host-neutral **Host Core**, and run it behind a small loopback HTTP + WebSocket **VSPlotter Service** (plain Node, launched with VS Code's own executable under `ELECTRON_RUN_AS_NODE` — the exact mechanism `src/formats.ts` already uses). The service serves the *same* `media/` shells the extension and CLI already use and opens them as standalone windows in the local browser (Chromium/Edge `--app` mode when available, default browser otherwise). The same service is the gateway for **user-provided Rust/C++ backends** and **real-time streaming**, and is exposed from the CLI (`vsplotter serve --live`) so windows work without VS Code at all.

A standalone Electron or Tauri application was **not recommended as the September default**. The October revision keeps that default and changes the rejection: an optional Cargo-distributed shell is now in scope. It must never be required to install or use the VSIX.

## September alternatives

The October rescore (candidates E, F, I) is in the revision document. This table is the September verdict under the old VSIX-only rule.

| Candidate | Verdict | Why |
|---|---|---|
| A. VS Code-only (auxiliary windows) | **Adopt (Tier 1)** | Real OS windows, no packaging change, works offline and in Remote; limitation: no standalone use without VS Code, webview reloads when moved (state must be restored). |
| B. Electron shell bundled in the VSIX | **Reject** | Technically possible only with platform-specific VSIXs of ~125–160 MB each (Electron 44.4.3 zips), Unix-only packaging for exec bits, unverified macOS Gatekeeper behaviour, no Remote support, and an 8-week Electron security cadence that would force VSIX re-releases. It duplicates the Chromium VS Code already ships. |
| C. Tauri (or similar) | **Reject** | Depends on a *system* WebView (WebView2 / WebKitGTK) that a clean offline Linux or Windows image may not have; adds a Rust toolchain and a three-OS build matrix the repo's Linux-only GitLab CI does not have. |
| D. Loopback service + browser windows | **Adopt (Tier 2)** | Generalises what `vsplotter serve` and `media/cli-webview-boot.js` already do; needs only a local browser; remote-safe via `vscode.env.asExternalUri`; natural backend gateway. |

## Hard requirements

| Requirement | Result | Notes |
|---|---|---|
| R1 VSIX-only install | **Pass** | Nothing new is added to the VSIX beyond TypeScript/JS already compiled into `out/` and `media/`. No installer, runtime download, or native binary. |
| R2 Fully offline | **Pass** (Tier 1 unconditional; Tier 2 conditional on a local browser) | Loopback only; no CDN, fonts, or updates. Tier 2 needs a browser: Windows (Edge) and macOS (Safari) always have one; a headless/kiosk Linux image may not — the feature degrades to Tier 1 with a clear message. |
| R3 Existing CLI via `ELECTRON_RUN_AS_NODE` | **Pass** | Empirically verified on VS Code 1.138.0 (Electron 42.10.0 / Node 24.18.1): `plot`, `dash --check`, `--pdf`, `doctor`, exit codes 0/1/2, cwd and argv pass-through all work through the VS Code executable. The plan forbids any static import of new modules ahead of the vscode stub in `src/cli.ts` and adds sub-process regression tests for both `node` and `code` launch modes. |
| R4 Shared code, one repo | **Pass** | Host Core is extracted from `src/extension.ts`; the frontend gains one transport adapter; the CLI, extension, service and any future shell all consume the same modules. |

## Main trade-offs

- **Refactor cost is front-loaded.** `src/extension.ts` (7 413 lines) holds most host logic inside `activate()`; extracting a Host Core with a typed protocol is the largest work item and gates parallel work. It also pays down the current untyped `command: '<string>'` message protocol (≈70 distinct commands).
- **Tier 1 depends on a VS Code version newer than the declared minimum** (`engines.vscode ^1.60.0`). Either feature-detect (recommended) or bump the minimum (owner decision).
- **Tier 2 gives browser windows, not native windows.** No native menus, browser-managed window persistence, popup-blocker friction on first use. In exchange, zero runtime shipped and full CLI parity.
- **Streaming performance targets are not defined anywhere in the repository.** Live refresh today re-parses whole files at ≥ 100 ms; a true streaming path (bounded ring buffers, batching, min/max decimation reuse) must be benchmarked before promising numbers.

## Most significant risks

1. VS Code changing floating-window command IDs or webview-in-auxiliary-window behaviour (mitigation: feature detection, `WebviewPanelSerializer`, state restore on reload).
2. Extension-host event-loop contention under sustained streaming (mitigation: service runs as a child process launched via `process.execPath` + `ELECTRON_RUN_AS_NODE=1`, or a worker thread).
3. Loopback server security (mitigation: 127.0.0.1 bind, per-session token, Origin checks, CSP, bounded frame sizes, existing `allowedFiles` guards retained).
4. Linux desktops without a browser or with Wayland quirks (mitigation: graceful degradation to Tier 1; documented).

## Proposed phases

1. **Foundations** — typed protocol contracts, frontend transport adapter, Host Core extraction, CLI sub-process regression tests.
2. **Tier 1 windows** — *Open in New Window*, state restore, serializer, cross-window sync.
3. **Tier 2 service** — loopback service, browser window launcher, CLI `serve --live`, packaging and offline verification.
4. **Backends and streaming** — backend protocol v1, stream engine, reference Rust/C++ backends, recording/replay, benchmarks.
5. **Hardening and release** — security review, docs, CI, versioned release (new minor).

## Decisions that need repository-owner approval

See the [decision register](02-decision-register.md) (`OWN-*` entries). The blocking ones are: minimum VS Code version policy (OWN-001), service process model (OWN-002), backend transport set for v1 (OWN-003), whether reference Rust/C++ backends live in this repo (OWN-004), whether to build a browser app-mode launcher at all versus default-browser only (OWN-006), performance targets (OWN-007), and CI platform coverage (OWN-009).
