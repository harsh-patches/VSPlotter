# Desktop capabilities — revision for a package-manager app (2026-10-08)

**Status:** current recommendation. Research only; nothing implemented.
**Supersedes:** the parts of [00-executive-summary.md](00-executive-summary.md) and [01-trade-study-and-implementation-plan.md](01-trade-study-and-implementation-plan.md) that forbid every executable outside the VSIX (`DEC-002` as a blanket ban, `OWN-005` option (a)). The September evidence, Tier 1 design, and Host Core plan stay in force.
**Register:** `DEC-014`–`DEC-020`, `OWN-011`–`OWN-014`, `ASM-009`–`ASM-011`, `UQ-013`–`UQ-016`, `RISK-010`–`RISK-012` in [02-decision-register.md](02-decision-register.md).

## 1. What changed

The September study treated R1 as: the VSIX is the only artifact, and it must contain every runtime the desktop feature needs. That rule is what rejected Electron-in-VSIX and Tauri.

The revised rule is:

| ID | Rule |
|---|---|
| R1a | The VS Code extension remains a VSIX. Using plots inside VS Code must not require a second install. |
| R1b | A desktop application may be a **separate platform-specific executable**, installed with a **standard package manager**. Cargo is the example (`cargo install`, `cargo binstall`). Peers that count: npm, Homebrew, winget, apt. A custom installer (NSIS, Inno Setup, a hand-written setup program) does not count. |
| R2′ | After that install, runtime stays offline except for loopback and user-configured backends. The package manager may use the network **at install time**. |
| R3 | Unchanged. `out/cli.js` still runs under plain Node and under `ELECTRON_RUN_AS_NODE=1`. |
| R4 | Unchanged. One TypeScript engine, one `media/` frontend. A Rust rewrite of parsing, plots, grids, or dashboards fails this rule. |

September candidates B (Electron inside the VSIX) and C (Tauri as the VSIX runtime) stay rejected. What is newly in scope is a shell that users opt into.

## 2. What a Cargo app can and cannot carry

These limits decide the architecture. They are packaging facts, not preferences.

| Fact | Consequence |
|---|---|
| crates.io rejects a `.crate` larger than **10 MiB** ([The Cargo Book — Publishing](https://doc.rust-lang.org/cargo/reference/publishing.html); server error `max upload size is: 10485760`). | The published crate cannot vendor a Node binary or a second Chromium. `media/` without the GIF demos is small enough to live in the source tree; a vendored Node runtime is not. |
| `cargo install` installs **one binary** (plus whatever that binary embeds). It does not install a sidecar directory. | `media/` and `out/**` must be embedded in the binary (`include_dir` / `rust-embed`) or the shell must find an already-installed VSPlotter (VSIX or npm). |
| `cargo binstall` downloads a prebuilt artifact from the crate’s repository. Default GitLab URLs need **permanent release-asset links**, which cargo-binstall documents as a GitLab EE API feature ([cargo-binstall SUPPORT.md](https://github.com/cargo-bins/cargo-binstall/blob/main/SUPPORT.md)). This project is on GitLab (`gitlab.com/rafyarvelo/vsplotter`). | `cargo binstall vsplotter-desktop` works only after an explicit `[package.metadata.binstall] pkg-url`. Until then the honest install line is `cargo install --git https://gitlab.com/rafyarvelo/vsplotter.git` (builds from source). |
| Tauri 2 on Linux links the **system** `libwebkit2gtk-4.1-0`. Debian packages declare that dependency. Windows uses WebView2, already present on Windows 10 1803+ ([Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), [Debian bundle](https://v2.tauri.app/distribute/debian/)). | The Linux desktop app has a second package-manager dependency. That is allowed under R1b. It is not bundled in the VSIX. |
| Tauri can embed an external binary as a sidecar ([sidecar guide](https://v2.tauri.app/develop/sidecar/)). | A vendored `node` per target triple is possible inside a GitLab release tarball. It does not fit a crates.io crate, and it duplicates the Node runtime VS Code already ships. |
| The plot engine is TypeScript and uses Node APIs (`fs`, `child_process`, optional `hyparquet`). | The Rust process cannot execute that engine. QuickJS cannot either. The shell must start the existing Node entry. |

**JS host discovery** for the shell, in order (DEC-017):

1. `node` on `PATH` (Node ≥ 18, the CLI’s existing requirement).
2. The VS Code or Cursor executable with `ELECTRON_RUN_AS_NODE=1`. Verified 2026-09-19 on VS Code 1.138.0 (plan §2.3). Same pattern as `resolveConverterCommand` in `src/formats.ts`.
3. Fail with a message that names those two installs. No silent download.

## 3. Candidates added in this revision

| ID | Shape | Distribution that satisfies R1b |
|---|---|---|
| E | Rust window shell (`wry`/`tao`, or Tauri 2) + system webview. Embeds `media/`. Spawns the TypeScript service. | `cargo install --git …`; later `cargo binstall` with an explicit pkg-url. Linux also installs `libwebkit2gtk-4.1-0` from apt/dnf. |
| F | Electron app outside the VSIX. One process runs the existing JS and the windows. | Homebrew cask, winget, or a distro package. Electron’s default `.dmg` / NSIS / `.deb` builder is a custom installer and does **not** satisfy R1b unless the artifact is published through one of those package managers. Not a Cargo package. |
| I | September hybrid (A+D) **plus** E as an optional shell. Browser `--app` remains the fallback when the Cargo binary is absent. | VSIX for the extension; Cargo for the shell. |

A, D, and H are the September candidates (VS Code auxiliary windows, loopback + browser, and both). B and C stay out of the rescore.

## 4. Rescore

Weights were rebuilt so “desktop runtime must fit in the VSIX” is no longer a criterion. “Extension stays a VSIX” and “desktop install is a standard package manager” are separate. Window quality and Rust-user distribution weigh more than in September. Weights sum to 100.

| # | Criterion | Weight |
|---|---|---|
| 1 | Extension remains VSIX-only and usable with no second install | 8 |
| 2 | Offline after install | 8 |
| 3 | CLI `ELECTRON_RUN_AS_NODE` model preserved | 6 |
| 4 | Shared TypeScript engine and `media/` UI | 10 |
| 5 | Real OS windows (move, resize, multi-monitor, own process) | 10 |
| 6 | Streaming path (isolation, binary frames, not only `postMessage`) | 8 |
| 7 | Fits Rust/C++ backend authors | 8 |
| 8 | Same behaviour on Windows, macOS, and Linux | 7 |
| 9 | Installed by a standard package manager; no custom installer | 10 |
| 10 | Disk and memory footprint | 4 |
| 11 | One primary language for the engine | 3 |
| 12 | Security (webview sandbox, loopback, no extra Chromium to patch) | 6 |
| 13 | Testable on today’s Linux GitLab CI | 4 |
| 14 | Upstream patch cadence | 6 |
| 15 | Existing extension users see no new requirement | 2 |

Scores are 1–5. Arithmetic is `weight × score`.

| # | A VS Code windows | D Browser service | E Cargo shell | F Electron outside VSIX | H A+D | I A+D+E |
|---|---|---|---|---|---|---|
| 1 | 5 | 5 | 5 | 5 | 5 | 5 |
| 2 | 5 | 4 | 3 | 5 | 5 | 4 |
| 3 | 5 | 5 | 5 | 4 | 5 | 5 |
| 4 | 5 | 5 | 4 | 5 | 5 | 4 |
| 5 | 3 | 3 | 5 | 5 | 4 | 5 |
| 6 | 3 | 4 | 4 | 5 | 4 | 4 |
| 7 | 3 | 5 | 5 | 4 | 5 | 5 |
| 8 | 5 | 4 | 3 | 4 | 4 | 3 |
| 9 | 4 | 5 | 5 | 2 | 5 | 5 |
| 10 | 5 | 5 | 4 | 2 | 5 | 4 |
| 11 | 4 | 4 | 3 | 4 | 4 | 3 |
| 12 | 5 | 4 | 4 | 3 | 4 | 4 |
| 13 | 4 | 4 | 2 | 2 | 4 | 2 |
| 14 | 5 | 4 | 3 | 2 | 4 | 3 |
| 15 | 5 | 4 | 4 | 4 | 4 | 4 |
| **Total** | **431** | **436** | **410** | **390** | **454** | **418** |

Worked totals (weight × score, summed):

- A: `40+40+30+50+30+24+24+35+40+20+12+30+16+30+10 = 431`
- D: `40+32+30+50+30+32+40+28+50+20+12+24+16+24+8 = 436`
- E: `40+24+30+40+50+32+40+21+50+16+9+24+8+18+8 = 410`
- F: `40+40+24+50+50+40+32+28+20+8+12+18+8+12+8 = 390`
- H: `40+40+30+50+40+32+40+28+50+20+12+24+16+24+8 = 454`
- I: `40+32+30+40+50+32+40+21+50+16+9+24+8+18+8 = 418`

Maximum is 500. H is 90.8%. I is 83.6%. E alone is 82.0%. F is 78.0%.

### Why E does not win the table

E scores 5 on real windows and on Cargo. It scores 3 on offline-after-install because Linux still needs WebKitGTK from the distro and the process still needs Node or VS Code. It scores 3 on cross-platform consistency because the UI would run in WebKit on Linux/macOS and WebView2 on Windows, while today’s screenshots are Chromium (VS Code and the CLI’s Chrome PDF path). It scores 2 on current CI because `.gitlab-ci.yml` has no Rust toolchain and no WebKitGTK. Those are the same reasons the September study rejected Tauri, minus the VSIX-size reason, which no longer applies.

### Sensitivity

Raise window quality by 6 and Rust-author fit by 4. Drop CI testability by 4 and patch-cadence by 6 (weights still sum to 100). This is the weighting that most favours a Cargo shell:

| Candidate | Adjustment | New total |
|---|---|---|
| H A+D | `+24+20−16−24` | **458** |
| I A+D+E | `+30+20−8−18` | **442** |
| D | `+18+20−16−24` | **434** |
| E | `+30+20−8−18` | **434** |
| A | `+18+12−16−30` | **415** |
| F | `+30+16−8−12` | **416** |

H still leads. I is the first alternative if the product requirement is a window that is neither VS Code nor a browser. E ties D only under that weighting. F does not lead under either weighting, because criterion 9 scores it 2.

## 5. Recommendation

**Build H first. Treat I as an approved optional phase, not as the first milestone.**

1. **Tier 1** — *Open in New Window* via `workbench.action.moveEditorToNewWindow`. No Cargo, no service. This is still the smallest change that gives movable OS windows inside the editor.
2. **Host Core and loopback service** — one TypeScript host shared by the extension, the CLI, browser windows, and a future shell. Browser `--app` windows are the standalone fallback, not a second product.
3. **Tier 3, only after the service speaks the host protocol** — a Rust shell distributed with Cargo. It embeds `media/`, starts the service with the JS host discovery in §2, and opens native windows onto `http://127.0.0.1`. The VSIX can offer *Open in desktop app* when `vsplotter-desktop` is on `PATH`, and otherwise fall back to Tier 1 or the browser.

Do not port `src/vsplotter.ts` to Rust. Do not vendor Node. Do not block Tier 1 on a Rust toolchain in CI.

### Shell library

Prefer **`wry` + `tao`** (the libraries Tauri uses for the window and the webview) over full Tauri for the first spike.

- The UI is already `media/*.html`. Tauri’s asset bundler, IPC, and permission model would sit beside the host protocol this repo already has to build.
- `wry` is enough to open several OS windows, load `http://127.0.0.1:<port>/…`, and set a window title and size.
- Switch to Tauri 2 only if the spike needs its sidecar packaging, menu APIs, or updater. Record that in the spike result (OWN-012).

### What would flip the recommendation to “Cargo shell first”

Either of these, with evidence:

- A WebKitGTK and WebView2 smoke test shows `media/grid.html` (AG Grid 32.1.0) and `media/chart.html` (uPlot 1.6.30) failing in the system webview. Then F (Electron via winget/Homebrew, still outside the VSIX) becomes the standalone shell, because it is the same Chromium the UI already runs in. Cargo would no longer be the distribution vehicle.
- The owner requires a non-browser, non-VS-Code process before any other desktop work. Then build I’s shell earlier, accepting the CI and WebKit costs. The score table does not by itself justify that reorder.

## 6. Work packages this revision adds or changes

September WP-001…024 stay the Tier 1 / service plan. These deltas apply:

| ID | Change |
|---|---|
| WP-022 | Was a deferred Electron/Tauri spike, blocked on OWN-005. **Now in scope after WP-006.** Spike a `wry` window against a running service. Completion evidence: one Linux window showing `media/data/sampledata.csv` through the service, plus a note on WebKit console errors. |
| WP-025 (new) | `desktop/` crate (new directory). Binary `vsplotter-desktop`. Embeds `media/` excluding `media/gifs/**`. Discovers the JS host (§2). Speaks only HTTP/WebSocket to the service; no plot logic in Rust. |
| WP-026 (new) | Install docs and metadata. `cargo install --git` documented first. `[package.metadata.binstall]` added only when a GitLab generic-package or release URL is known to work with `cargo binstall` (UQ-013). No NSIS, no `.dmg` as the primary artifact. |
| WP-016 | Unchanged rule: the VSIX must not contain `desktop/target/**` or the Rust binary. Add `desktop/**` to the deny-list. |
| WP-004 | Still ships without WP-025. |

Versioning: Tier 1 can still be 1.11.0. The Cargo shell is not part of that release (DEC-018).

## 7. Risks specific to this revision

| ID | Risk | Mitigation |
|---|---|---|
| RISK-010 | WebKitGTK renders AG Grid or uPlot differently from the Chromium webview VS Code uses. | WP-022 spike before any packaging work. Fall back to F only if the spike fails. |
| RISK-011 | `cargo install --git` fails on a clean machine because WebKitGTK headers or a JS host are missing. | Document both packages. Detect and print them. Do not download them from the app. |
| RISK-012 | `cargo binstall` against this GitLab project 404s because permalink layout differs from GitHub. | Do not advertise `cargo binstall` until UQ-013 is demonstrated. |

September risks RISK-001…009 still apply to Tier 1 and the service. In particular, do not treat uPlot `setData` as an append API, do not put the session token in a long-lived query string, and do not overload `vsplotter serve` with a live-session mode (`vsplotter app` stays a separate command).

## 8. Sources

Accessed 2026-10-08 unless noted.

1. The Cargo Book, Publishing on crates.io — 10 MB crate limit. https://doc.rust-lang.org/cargo/reference/publishing.html
2. rust-lang/cargo#16921 — crates.io response `max upload size is: 10485760`. https://github.com/rust-lang/cargo/issues/16921
3. cargo-binstall README and SUPPORT.md — repository release lookup; GitLab permalink caveat. https://github.com/cargo-bins/cargo-binstall/blob/main/README.md https://github.com/cargo-bins/cargo-binstall/blob/main/SUPPORT.md
4. Tauri v2 prerequisites, Debian bundle (`libwebkit2gtk-4.1-0`), sidecar binaries, webview versions. https://v2.tauri.app/start/prerequisites/ https://v2.tauri.app/distribute/debian/ https://v2.tauri.app/develop/sidecar/
5. September empirical CLI run under `ELECTRON_RUN_AS_NODE` — plan §2.3, VS Code 1.138.0.
