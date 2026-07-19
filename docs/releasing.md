# Releasing VSPlotter

Canonical checklist for preparing and publishing a Marketplace release. Agents may complete the **preparation** section; humans own credentials and irreversible publication steps.

Agents must **not** tag, push, publish, or create an external release unless a human explicitly requests it.

## Build and install a test candidate

Run these commands from the repository root to compile the extension and produce a test VSIX:

```bash
npm ci
npm run compile
npx --yes @vscode/vsce@2.32.0 package

CANDIDATE="$(pwd)/vsplotter-$(node -p "require('./package.json').version").vsix"
unzip -t "$CANDIDATE"
sha256sum "$CANDIDATE"
```

`vsce` and some of its current transitive dependencies require Node 20 or newer. Upgrade Node when possible. On Node 18, replace the `npx ... package` command above with this packaging-only compatibility workaround:

```bash
printf 'if (typeof globalThis.File === "undefined") { globalThis.File = require("node:buffer").File; }\n' > /tmp/vsce-file-shim.js
NODE_OPTIONS="--require /tmp/vsce-file-shim.js" npx --yes @vscode/vsce@2.32.0 package
```

To test through the UI, open a standalone stable VS Code window, create a temporary profile using **Manage → Profiles → Create a Temporary Profile**, then run **Extensions: Install from VSIX...** and select `$CANDIDATE`. Do not use a normal development profile because an installed copy can conflict with an Extension Development Host.

Alternatively, use the standalone VS Code `code` CLI to create isolated user-data and extension directories:

```bash
CANDIDATE="$(pwd)/vsplotter-$(node -p "require('./package.json').version").vsix"
TEST_ROOT="$(mktemp -d /tmp/vsplotter-release-test.XXXXXX)"
mkdir "$TEST_ROOT/user-data" "$TEST_ROOT/extensions"

code \
  --user-data-dir "$TEST_ROOT/user-data" \
  --extensions-dir "$TEST_ROOT/extensions" \
  --install-extension "$CANDIDATE" \
  --force

code \
  --user-data-dir "$TEST_ROOT/user-data" \
  --extensions-dir "$TEST_ROOT/extensions" \
  --new-window
```

Do not use Cursor's `code` compatibility command or a remote-container CLI for this test. Stop if the command reports that `--user-data-dir` or `--extensions-dir` was ignored; otherwise it may install into the current environment. After the test window is closed, the isolated installation can be removed by deleting the printed `$TEST_ROOT` directory.

In the test window, confirm VSPlotter appears in **Extensions: Show Installed Extensions** with the candidate version. Smoke-test activation, a sample plot, a sample grid, a sample dashboard, the custom-format trust prompt, and release-specific changes.

## Agent preparation

1. Confirm a clean/understood working tree and review the full branch vs `main` (or the previous release tag).
2. Run the version check from [`AGENTS.md`](../AGENTS.md):
   - `git tag -l 'v*' --sort=-v:refname | head -20`
   - Compare to `package.json` version and both `package-lock.json` version locations (`version` and `packages[""].version`).
   - Follow in-progress-version rules: merge into the existing `## [x.y.z]` CHANGELOG section when that version is not tagged yet; do not bump prematurely.
3. Audit user-facing commands, settings, and schema against README, [`docs/README.md`](README.md) (index), the dashboard hub/chapters ([`html-dashboards.md`](html-dashboards.md)), [`docs/custom-formats.md`](custom-formats.md), and CHANGELOG. CHANGELOG should list consolidated user outcomes and **baseline-only** fixes (not branch-internal churn).
4. Verify:
   ```bash
   npm ci
   npm run compile
   npm run lint
   xvfb-run -a npm run test
   ```
   (`pretest` already compiles/lints before the test script.)
   Also smoke the CLI when this release includes CLI changes:
   ```bash
   ./examples/cli/dash-check.sh
   node out/cli.js --help
   ```
5. Build and validate the candidate using [Build and install a test candidate](#build-and-install-a-test-candidate). Use the pinned tool rather than an accidental transitive install.
   Inspect the VSIX file list/size. Expect runtime `out/`, `media/`, schemas, README, CHANGELOG, license, icon, and package manifest; exclude dependencies, tests, fixtures, development docs/scripts, local screenshots/exports, prior VSIX files, and source maps as configured.
6. Install the exact candidate in the isolated test environment described above and complete the smoke test.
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
