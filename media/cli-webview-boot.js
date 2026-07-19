/**
 * VSPlotter CLI webview boot — stub acquireVsCodeApi for offline HTML folders.
 * Used by `vsplotter plot|grid|dash` emitters. Loads before chart/grid/dashboard scripts.
 */
(function () {
    'use strict';

    if (typeof window.acquireVsCodeApi === 'function') {
        return;
    }

    var pendingHost = [];
    var listeners = [];

    function deliver(msg) {
        var ev = { data: msg };
        listeners.forEach(function (fn) {
            try {
                fn(ev);
            } catch (e) {
                console.error(e);
            }
        });
        window.dispatchEvent(new MessageEvent('message', { data: msg }));
    }

    window.acquireVsCodeApi = function () {
        return {
            postMessage: function (msg) {
                if (!msg || !msg.command) {
                    return;
                }
                if (msg.command === 'initComplete') {
                    var kind = window.__VSPLOTTER_CLI_KIND__;
                    var payload = window.__VSPLOTTER_CLI_PAYLOAD__;
                    if (kind === 'plot' && payload) {
                        deliver({ command: 'createPlot', data: payload });
                    } else if (kind === 'grid' && payload) {
                        deliver({ command: 'createGrid', data: payload });
                    } else if (kind === 'dashboard' && payload) {
                        deliver({ command: 'createDashboard', data: payload });
                    }
                    return;
                }
                if (msg.command === 'dashRequest') {
                    var provider = window.__vsplotterDashProvider;
                    if (typeof provider === 'function') {
                        Promise.resolve(provider(msg))
                            .then(function (result) {
                                deliver({
                                    command: 'dashResponse',
                                    requestId: msg.requestId,
                                    ok: true,
                                    result: result
                                });
                            })
                            .catch(function (err) {
                                deliver({
                                    command: 'dashResponse',
                                    requestId: msg.requestId,
                                    ok: false,
                                    error: (err && err.message) || String(err)
                                });
                            });
                        return;
                    }
                }
                // Ignore IDE-only commands (export, live refresh, open grid, …) offline.
                pendingHost.push(msg);
            },
            getState: function () {
                return null;
            },
            setState: function () {
                return undefined;
            }
        };
    };

    // chart.html listens via window.addEventListener('message'); keep that path.
    // Some hosts also stash a direct listener list — not required for CLI.
})();
