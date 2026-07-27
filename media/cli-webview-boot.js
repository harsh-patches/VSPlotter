/**
 * VSPlotter CLI webview boot — stub acquireVsCodeApi for offline HTML folders.
 * Used by `vsplotter plot|grid|dash` emitters. Loads before chart/grid/dashboard scripts.
 *
 * Also handles Print → PDF query params:
 *   ?vsp-pdf=1&vsp-pdf-theme=dark|light&vsp-pdf-mode=live|static
 * and sets window.__VSPLOTTER_PDF_READY__ when the view is printable.
 */
(function () {
    'use strict';

    function pdfQuery() {
        try {
            var q = new URLSearchParams(window.location.search || '');
            var w = parseFloat(q.get('vsp-pdf-paper-w') || '');
            var h = parseFloat(q.get('vsp-pdf-paper-h') || '');
            var m = parseFloat(q.get('vsp-pdf-margin') || '');
            return {
                pdf: q.get('vsp-pdf') === '1',
                theme: q.get('vsp-pdf-theme') === 'dark' ? 'dark' : 'light',
                mode: q.get('vsp-pdf-mode') === 'static' ? 'static' : 'live',
                landscape: q.get('vsp-pdf-landscape') === '1',
                paperWidthIn: isFinite(w) && w > 0 ? w : 8.5,
                paperHeightIn: isFinite(h) && h > 0 ? h : 11,
                marginIn: isFinite(m) && m >= 0 ? m : 0.4
            };
        } catch (_) {
            return {
                pdf: false,
                theme: 'light',
                mode: 'live',
                landscape: false,
                paperWidthIn: 8.5,
                paperHeightIn: 11,
                marginIn: 0.4
            };
        }
    }

    var pdfOpts = pdfQuery();
    window.__VSPLOTTER_PDF_OPTS__ = pdfOpts;
    window.__VSPLOTTER_PDF_READY__ = false;

    function signalPdfReady() {
        window.__VSPLOTTER_PDF_READY__ = true;
        try {
            document.documentElement.setAttribute('data-vsp-pdf-ready', '1');
        } catch (_) { /* ignore */ }
    }

    function applyPdfChrome() {
        if (!pdfOpts.pdf) {
            return;
        }
        try {
            document.documentElement.classList.add('vsp-pdf');
            document.documentElement.classList.add(
                pdfOpts.theme === 'dark' ? 'vsp-pdf-theme-dark' : 'vsp-pdf-theme-light'
            );
            if (document.body) {
                document.body.classList.add('vsp-pdf');
                document.body.classList.add(
                    pdfOpts.theme === 'dark' ? 'vsp-pdf-theme-dark' : 'vsp-pdf-theme-light'
                );
            }
            // @page geometry for --print-to-pdf fallback (CDP uses Page.printToPDF).
            try {
                var pageW = pdfOpts.landscape ? pdfOpts.paperHeightIn : pdfOpts.paperWidthIn;
                var pageH = pdfOpts.landscape ? pdfOpts.paperWidthIn : pdfOpts.paperHeightIn;
                var pageCss =
                    '@media print{@page{size:' +
                    pageW +
                    'in ' +
                    pageH +
                    'in;margin:' +
                    pdfOpts.marginIn +
                    'in;}}';
                var style = document.getElementById('vsp-pdf-page-geometry');
                if (!style) {
                    style = document.createElement('style');
                    style.id = 'vsp-pdf-page-geometry';
                    document.head.appendChild(style);
                }
                style.textContent = pageCss;
            } catch (_) { /* ignore */ }
            // Disable light print stylesheet when dark theme requested.
            if (pdfOpts.theme === 'dark') {
                var sheets = document.querySelectorAll('link[rel="stylesheet"]');
                for (var i = 0; i < sheets.length; i++) {
                    var href = sheets[i].getAttribute('href') || '';
                    if (href.indexOf('dashboard-print.css') >= 0 && href.indexOf('dark') < 0) {
                        sheets[i].disabled = true;
                    }
                }
                // Ensure dark print CSS is present.
                var hasDark = false;
                for (var j = 0; j < sheets.length; j++) {
                    var h2 = sheets[j].getAttribute('href') || '';
                    if (h2.indexOf('dashboard-print-dark') >= 0) {
                        hasDark = true;
                        sheets[j].disabled = false;
                    }
                }
                if (!hasDark) {
                    var link = document.createElement('link');
                    link.rel = 'stylesheet';
                    link.href = './dashboard-print-dark.css';
                    document.head.appendChild(link);
                } else {
                    for (var k = 0; k < sheets.length; k++) {
                        var h3 = sheets[k].getAttribute('href') || '';
                        if (h3.indexOf('dashboard-print-dark') >= 0) {
                            sheets[k].disabled = false;
                            sheets[k].media = 'all';
                        }
                    }
                }
            }
        } catch (_) { /* ignore */ }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', applyPdfChrome);
    } else {
        applyPdfChrome();
    }

    function waitForSelector(sel, timeoutMs) {
        return new Promise(function (resolve) {
            var start = Date.now();
            function tick() {
                if (document.querySelector(sel)) {
                    resolve(true);
                    return;
                }
                if (Date.now() - start > timeoutMs) {
                    resolve(false);
                    return;
                }
                requestAnimationFrame(tick);
            }
            tick();
        });
    }

    /**
     * For dashboards in static PDF mode: flatten uPlot canvases to <img> before ready.
     */
    function flattenPlotsForStaticPdf() {
        try {
            var hosts = document.querySelectorAll('.dash-plot, [data-vsp-plot]');
            for (var i = 0; i < hosts.length; i++) {
                var host = hosts[i];
                var canvas = host.querySelector('canvas');
                if (!canvas || typeof canvas.toDataURL !== 'function') {
                    continue;
                }
                try {
                    var url = canvas.toDataURL('image/png');
                    var img = document.createElement('img');
                    img.className = 'export-plot-img';
                    img.src = url;
                    img.alt = 'plot';
                    host.innerHTML = '';
                    host.appendChild(img);
                } catch (_) { /* tainted canvas / empty */ }
            }
        } catch (_) { /* ignore */ }
    }

    /**
     * Dark-UI plots use white axis ink. For light PDF/print, recolor before capture.
     */
    function applyLightPdfAxisTheme() {
        if (pdfOpts.theme !== 'light') {
            return;
        }
        try {
            var api = window.VSPlotterPrintUplotTheme;
            if (!api || typeof api.applyLightPrintAxesAll !== 'function') {
                return;
            }
            var charts = [];
            if (typeof window.__vsplotterGetUplotCharts === 'function') {
                charts = window.__vsplotterGetUplotCharts() || [];
            }
            if (!charts.length) {
                // Standalone plot webview: walk .uplot roots via uPlot instances on hosts.
                var hosts = document.querySelectorAll('.uplot');
                for (var i = 0; i < hosts.length; i++) {
                    var root = hosts[i];
                    // chart.html / plot-standalone may stash the instance on the host.
                    var u = root._uplot || (root.parentElement && root.parentElement._uplot);
                    if (u && u.axes) {
                        charts.push(u);
                    }
                }
            }
            if (charts.length) {
                api.applyLightPrintAxesAll(charts);
            }
        } catch (_) { /* ignore */ }
    }

    function afterDashboardRenderComplete() {
        if (!pdfOpts.pdf) {
            return;
        }
        var finish = function () {
            applyLightPdfAxisTheme();
            if (pdfOpts.mode === 'static') {
                flattenPlotsForStaticPdf();
                // Allow images to decode
                setTimeout(signalPdfReady, 100);
            } else {
                signalPdfReady();
            }
        };
        // One more frame so AG Grid / uPlot layout settle.
        requestAnimationFrame(function () {
            setTimeout(finish, 50);
        });
    }

    function armPlotOrGridReady(kind) {
        if (!pdfOpts.pdf) {
            return;
        }
        var sel = kind === 'grid' ? '.ag-root, .ag-root-wrapper' : '.uplot';
        waitForSelector(sel, 60000).then(function () {
            requestAnimationFrame(function () {
                applyLightPdfAxisTheme();
                setTimeout(signalPdfReady, 150);
            });
        });
    }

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
                        armPlotOrGridReady('plot');
                    } else if (kind === 'grid' && payload) {
                        deliver({ command: 'createGrid', data: payload });
                        armPlotOrGridReady('grid');
                    } else if (kind === 'dashboard' && payload) {
                        deliver({ command: 'createDashboard', data: payload });
                        // Ready signaled on renderComplete below.
                    }
                    return;
                }
                if (msg.command === 'renderComplete') {
                    afterDashboardRenderComplete();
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

    // Safety: if nothing signals ready within 90s while in PDF mode, force ready
    // so CDP print can proceed (partial content better than hang).
    if (pdfOpts.pdf) {
        setTimeout(function () {
            if (!window.__VSPLOTTER_PDF_READY__) {
                signalPdfReady();
            }
        }, 90000);
    }
})();
