/**
 * Curated JS realm for dashboard hooks.
 *
 * Hooks compile in a Function scope where allowlisted fundamentals (Math, JSON, …)
 * are bound as parameters, and a denylist of host/DOM/network globals is shadowed
 * with `undefined`. This makes the language surface intentional and testable.
 *
 * Exposed as window.VSPlotterHookRealm for the webview and for Node vm tests.
 */
(function (root) {
    'use strict';

    /** Globals intentionally available inside hook modules. */
    var STDLIB_KEYS = [
        'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON',
        'Date', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise',
        'Error', 'TypeError', 'RangeError',
        'parseInt', 'parseFloat', 'isFinite', 'isNaN', 'Infinity', 'NaN',
        'console'
    ];

    /**
     * Host / DOM / network names shadowed to undefined inside the hook module.
     * (Also blocks constructing new Function / eval via free-variable lookup.)
     */
    var DENY_KEYS = [
        'document', 'window', 'globalThis', 'self', 'frames', 'parent', 'top', 'opener',
        'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource',
        'localStorage', 'sessionStorage', 'indexedDB', 'caches',
        'vscode', 'acquireVsCodeApi', 'require', 'process', 'Buffer',
        'eval', 'Function', 'importScripts',
        'navigator', 'location', 'history', 'screen',
        'alert', 'confirm', 'prompt', 'open', 'print',
        'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
        'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
        'Worker', 'SharedWorker', 'ServiceWorker', 'BroadcastChannel',
        '__vsplotterDashProvider', '__VSPLOTTER_CLI_TABLES__', '__VSPLOTTER_CLI_PAYLOAD__',
        'VSPlotterAnalysis', 'VSPlotterHookRealm', 'VSPlotterPlotDecor', 'VSPlotterExportUPlot'
    ];

    function createHookStdlib(consoleRef) {
        var c = consoleRef || (typeof console !== 'undefined' ? console : null);
        var consoleSafe = {
            log: function () {
                if (c && typeof c.log === 'function') {
                    return c.log.apply(c, arguments);
                }
            },
            warn: function () {
                if (c && typeof c.warn === 'function') {
                    return c.warn.apply(c, arguments);
                }
            },
            error: function () {
                if (c && typeof c.error === 'function') {
                    return c.error.apply(c, arguments);
                }
            }
        };
        return {
            Math: Math,
            Number: Number,
            String: String,
            Boolean: Boolean,
            Array: Array,
            Object: Object,
            JSON: JSON,
            Date: Date,
            Map: Map,
            Set: Set,
            WeakMap: WeakMap,
            WeakSet: WeakSet,
            Promise: Promise,
            Error: Error,
            TypeError: TypeError,
            RangeError: RangeError,
            parseInt: parseInt,
            parseFloat: parseFloat,
            isFinite: isFinite,
            isNaN: isNaN,
            Infinity: Infinity,
            NaN: NaN,
            console: consoleSafe
        };
    }

    /**
     * Compile hook source to a default-exported async builder function.
     * @param {string} src Hook module source (may use `export default`)
     * @param {object} [stdlib] From createHookStdlib(); defaults to a fresh bag
     * @returns {Function} default export
     */
    function compileHookModule(src, stdlib) {
        var bag = stdlib || createHookStdlib();
        var body = String(src == null ? '' : src).replace(/export\s+default\s+/, 'module.exports = ');
        // `module` / `exports` are real CommonJS-style params (not denied) so
        // `export default` → `module.exports =` rewriting keeps working.
        var paramNames = STDLIB_KEYS.concat(DENY_KEYS).concat(['module', 'exports']);
        var paramValues = STDLIB_KEYS.map(function (k) { return bag[k]; })
            .concat(DENY_KEYS.map(function () { return undefined; }));

        var hookModule = { exports: {} };
        paramValues.push(hookModule, hookModule.exports);

        // eslint-disable-next-line no-new-func
        var factory = Function.apply(null, paramNames.concat([body]));
        factory.apply(null, paramValues);

        var exported = hookModule.exports && hookModule.exports.default
            ? hookModule.exports.default
            : hookModule.exports;
        if (typeof exported !== 'function') {
            throw new Error('Hook module must export a default function');
        }
        return exported;
    }

    root.VSPlotterHookRealm = {
        STDLIB_KEYS: STDLIB_KEYS.slice(),
        DENY_KEYS: DENY_KEYS.slice(),
        createHookStdlib: createHookStdlib,
        compileHookModule: compileHookModule
    };
})(typeof window !== 'undefined' ? window : globalThis);
