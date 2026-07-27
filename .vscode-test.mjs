import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	files: 'out/test/**/*.test.js',
	// Open the repo as a workspace so format/dashboard demos and path resolution work.
	workspaceFolder: '.',
	// Containers often give Electron only 64MB of /dev/shm. Without this flag,
	// crashed test hosts leave Chromium shm mappings held by orphan gsettings
	// processes and the next run dies with "No space left on device" in font_data.
	launchArgs: [
		'--disable-dev-shm-usage',
		'--user-data-dir',
		'/tmp/vsplotter-vscode-user-data',
	],
	env: {
		// Also steer Chromium via Electron's extra-args channel (belt and suspenders).
		ELECTRON_EXTRA_LAUNCH_ARGS: '--disable-dev-shm-usage'
	},
	mocha: {
		ui: 'tdd',
		timeout: 20000,
	},
});
