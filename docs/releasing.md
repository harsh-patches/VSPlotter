# Releasing VSPlotter

Canonical checklist for preparing and publishing a Marketplace release. Agents may complete the **preparation** section; humans own credentials and irreversible publication steps.

Agents must **not** tag, push, publish, or create an external release unless a human explicitly requests it.

## Agent preparation

1. Confirm a clean/understood working tree and review the full branch vs `main` (or the previous release tag).
2. Run the version check from [`AGENTS.md`](../AGENTS.md):
   - `git tag -l 'v*' --sort=-v:refname | head -20`
   - Compare to `package.json` version and both `package-lock.json` version locations (`version` and `packages[""].version`).
   - Follow in-progress-version rules: merge into the existing `## [x.y.z]` CHANGELOG section when that version is not tagged yet; do not bump prematurely.
3. Audit user-facing commands, settings, and schema against README, [`docs/html-dashboards.md`](html-dashboards.md), [`docs/custom-formats.md`](custom-formats.md), and CHANGELOG. CHANGELOG should list consolidated user outcomes and **baseline-only** fixes (not branch-internal churn).
4. Verify:
   ```bash
   npm ci
   npm run compile
   npm run lint
   xvfb-run -a npm run test
   ```
   (`pretest` already compiles/lints before the test script.)
5. Build a candidate VSIX with a pinned tool (not an accidental transitive install):
   ```bash
   npx --yes @vscode/vsce@2.32.0 package
   ```
   `vsce` and some of its current transitive dependencies require Node 20 or newer. Upgrade Node when possible. On Node 18, use the built-in `buffer.File` implementation as a packaging-only compatibility shim (this does not change the extension):
   ```bash
   printf 'if (typeof globalThis.File === "undefined") { globalThis.File = require("node:buffer").File; }\n' > /tmp/vsce-file-shim.js
   NODE_OPTIONS="--require /tmp/vsce-file-shim.js" npx --yes @vscode/vsce@2.32.0 package
   ```
   Inspect the VSIX file list/size. Expect runtime `out/`, `media/`, schemas, README, CHANGELOG, license, icon, and package manifest; exclude dependencies, tests, fixtures, development docs/scripts, local screenshots/exports, prior VSIX files, and source maps as configured.
6. Install the exact candidate into an isolated local VS Code profile. Run these commands with the standalone VS Code `code` CLI, not Cursor's compatibility CLI or a remote-container CLI; stop if either command reports that `--user-data-dir` or `--extensions-dir` was ignored.
   ```bash
   CANDIDATE="$(pwd)/vsplotter-$(node -p "require('./package.json').version").vsix"
   rm -rf /tmp/vsplotter-release-user-data /tmp/vsplotter-release-extensions
   code \
     --user-data-dir /tmp/vsplotter-release-user-data \
     --extensions-dir /tmp/vsplotter-release-extensions \
     --install-extension "$CANDIDATE"
   code \
     --user-data-dir /tmp/vsplotter-release-user-data \
     --extensions-dir /tmp/vsplotter-release-extensions \
     --new-window
   ```
   In that window, confirm VSPlotter appears in **Extensions: Show Installed Extensions**, then smoke-test activation, a sample plot, a sample grid, a sample dashboard, the custom-format trust prompt, and release-specific fixes. Uninstall afterward with the same isolated paths:
   ```bash
   code \
     --user-data-dir /tmp/vsplotter-release-user-data \
     --extensions-dir /tmp/vsplotter-release-extensions \
     --uninstall-extension RafaelArvelo.vsplotter
   ```
7. Hand off to a human with: proposed version/tag, commit SHA, test results, VSIX path + checksum, package-contents notes, visual-regression screenshot links (if any), and known limitations.

## Human publication

Marketplace PAT setup and publisher permissions are external prerequisites. Never put tokens in files, commands, logs, or agent handoffs.

Current [`.gitlab-ci.yml`](../.gitlab-ci.yml) runs tests only — it does **not** publish releases.

1. Review the release diff, consolidated CHANGELOG, security/trust behavior, generated screenshots, and the agent handoff.
2. Confirm CI is green on the exact commit to release and no newer commits have landed.
3. Confirm `package.json` / both lockfile version locations / top CHANGELOG heading agree; add the release date on the CHANGELOG heading only when finalizing the release commit.
4. Install and manually smoke-test the candidate VSIX in a clean stable VS Code on at least one supported OS; verify Marketplace README links render.
5. Publish the **exact** candidate/version with the maintainer PAT (`vsce publish` / Marketplace UI). Do not rebuild from a different commit between approval and publish.
6. Verify the Marketplace listing/version/download after publication.
7. Create annotated tag `vX.Y.Z` on the published commit, push the tag, and create the GitLab release from the finalized CHANGELOG summary (attach VSIX/checksum if desired).
8. Verify install/update from the Marketplace and file follow-ups. Never overwrite an already published version — ship a patch release for corrections.
