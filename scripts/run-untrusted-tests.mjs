#!/usr/bin/env node
/*
 * Launch VS Code in a GENUINELY UNTRUSTED workspace to run the Restricted Mode
 * integration suite (out/test/untrusted/untrusted.suite.js).
 *
 * The standard @vscode/test-electron `runTests` hardcodes `--disable-workspace-trust`,
 * which makes every workspace trusted and so cannot exercise untrusted behavior. This
 * runner downloads/reuses the same VS Code build but spawns it directly WITHOUT that
 * flag, pointing at a fresh temp workspace (unknown folders are untrusted by default).
 *
 * Exit code 0 = checks passed; non-zero = a check failed or VS Code errored.
 */
import { spawn } from 'node:child_process';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extTests = path.join(REPO, 'out', 'test', 'untrusted', 'untrusted.suite.js');

if (!fs.existsSync(extTests)) {
    console.error(`Missing ${extTests}. Run "npm run compile" first.`);
    process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vsp-untrusted-'));
const workspace = path.join(tmp, 'workspace');
fs.mkdirSync(workspace, { recursive: true });

const vscodeExec = await downloadAndUnzipVSCode();

const args = [
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--disable-updates',
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-dev-shm-usage',
    // NOTE: deliberately NOT passing --disable-workspace-trust.
    '--user-data-dir', path.join(tmp, 'user-data'),
    '--extensions-dir', path.join(tmp, 'extensions'),
    `--extensionDevelopmentPath=${REPO}`,
    `--extensionTestsPath=${extTests}`,
    workspace,
];

console.log('Launching VS Code (untrusted workspace) for Restricted Mode checks…');
const child = spawn(vscodeExec, args, {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_EXTRA_LAUNCH_ARGS: '--disable-dev-shm-usage' },
});
child.on('exit', (code) => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
    if (code === 0) {
        console.log('✓ Restricted Mode integration checks passed.');
    } else {
        console.error(`✗ Restricted Mode integration checks failed (exit ${code}).`);
    }
    process.exit(code ?? 1);
});
