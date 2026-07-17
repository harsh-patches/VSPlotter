import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	files: 'out/test/**/*.test.js',
	// Open the repo as a workspace so format/dashboard demos and path resolution work.
	workspaceFolder: '.',
	mocha: {
		ui: 'tdd',
		timeout: 20000,
	},
});
