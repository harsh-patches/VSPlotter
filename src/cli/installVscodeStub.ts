/**
 * Patch Node's require so `import 'vscode'` / `require('vscode')` resolves to our stub
 * before any vsplotter module is loaded.
 */
import Module from 'module';
import path from 'path';

let installed = false;

export function installVscodeStub(): void {
    if (installed) {
        return;
    }
    installed = true;

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const stub = require('./vscodeStub');
    const mod = Module as unknown as {
        _resolveFilename: (request: string, parent: NodeModule, isMain: boolean, options?: unknown) => string;
        prototype: { require: (id: string) => unknown };
    };

    const originalResolve = mod._resolveFilename;
    mod._resolveFilename = function (
        request: string,
        parent: NodeModule,
        isMain: boolean,
        options?: unknown
    ): string {
        if (request === 'vscode') {
            return path.join(__dirname, 'vscodeStub.js');
        }
        return originalResolve.call(this, request, parent, isMain, options);
    };

    // Also cover already-cached lookups via prototype.require for safety.
    const originalRequire = mod.prototype.require;
    mod.prototype.require = function (this: NodeModule, id: string): unknown {
        if (id === 'vscode') {
            return stub;
        }
        return originalRequire.apply(this, [id]);
    };
}

/** Merge CLI / JSON overrides into the stub's configuration map. */
export function setCliConfigOverrides(overrides: Record<string, unknown>): void {
    const g = globalThis as { __VSPLOTTER_CLI_CONFIG__?: Record<string, unknown> };
    g.__VSPLOTTER_CLI_CONFIG__ = { ...(g.__VSPLOTTER_CLI_CONFIG__ || {}), ...overrides };
}
