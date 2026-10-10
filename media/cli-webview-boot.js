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
        // Never claim ready while the dashboard is still on its loading banner.
        try {
            var banner = document.getElementById('dash-load-banner');
            if (banner && !banner.hidden && /Loading/i.test(banner.textContent || '')) {
                return;
            }
            if (document.querySelector('.dash-widget-pending')) {
                return;
            }
        } catch (_) { /* ignore */ }
        window.__VSPLOTTER_PDF_READY__ = true;
        try {
            document.documentElement.setAttribute('data-vsp-pdf-ready', '1');
        } catch (_) { /* ignore */ }
    }

    function forcePdfReady() {
        window.__VSPLOTTER_PDF_READY__ = true;
        try {
            document.documentElement.setAttribute('data-vsp-pdf-ready', '1');
        } catch (_) { /* ignore */ }
    }

    function injectPdfThemeCss() {
        var id = 'vsp-pdf-theme-force';
        var style = document.getElementById(id);
        if (!style) {
            style = document.createElement('style');
            style.id = id;
            document.head.appendChild(style);
        }
        // NOT wrapped in @media print — Page.printToPDF has been observed to drop
        // print-only backgrounds even with printBackground=true. Always-on rules
        // with print-color-adjust pin ink for the disposable PDF capture page.
        var adj =
            '-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important;';
        if (pdfOpts.theme === 'dark') {
            style.textContent =
                'html.vsp-pdf-theme-dark,html.vsp-pdf-theme-dark body,' +
                'html.vsp-pdf-theme-dark .export-doc,html.vsp-pdf-theme-dark #dashboard-root,' +
                'html.vsp-pdf-theme-dark .dash-widget,html.vsp-pdf-theme-dark .report-hero,' +
                'html.vsp-pdf-theme-dark .recipe,html.vsp-pdf-theme-dark .gate-page,' +
                'html.vsp-pdf-theme-dark .gate-hero,html.vsp-pdf-theme-dark .gate-hint,' +
                'html.vsp-pdf-theme-dark .export-header,html.vsp-pdf-theme-dark .uplot,' +
                'html.vsp-pdf-theme-dark .uplot .uplot-legend,html.vsp-pdf-theme-dark .dash-plot,' +
                'html.vsp-pdf-theme-dark [data-vsp-plot],html.vsp-pdf-theme-dark .export-plot-img,' +
                'html.vsp-pdf-theme-dark table.dash-table th,' +
                'html.vsp-pdf-theme-dark table.dash-table td:not([class*="cell-"]){' +
                'background:#1e1e1e!important;color:#e8e8e8!important;' +
                adj +
                '}' +
                'html.vsp-pdf-theme-dark .uplot .u-legend,' +
                'html.vsp-pdf-theme-dark .uplot .u-legend *,' +
                'html.vsp-pdf-theme-dark .uplot .u-legend th,' +
                'html.vsp-pdf-theme-dark .uplot .u-legend td,' +
                'html.vsp-pdf-theme-dark .uplot .u-title,' +
                'html.vsp-pdf-theme-dark .uplot .u-value,' +
                'html.vsp-pdf-theme-dark .uplot .u-label,' +
                'html.vsp-pdf-theme-dark .uplot .uplot-legend,' +
                'html.vsp-pdf-theme-dark .uplot .uplot-legend *{' +
                'color:#f2f2f2!important;' +
                '}' +
                'html.vsp-pdf-theme-dark .widget-title,html.vsp-pdf-theme-dark .stat-label,' +
                'html.vsp-pdf-theme-dark .check-label,html.vsp-pdf-theme-dark .check-detail,' +
                'html.vsp-pdf-theme-dark .lead,html.vsp-pdf-theme-dark .recipe-note,' +
                'html.vsp-pdf-theme-dark .dash-gate-note,' +
                'html.vsp-pdf-theme-dark .gate-hero .sub,html.vsp-pdf-theme-dark .export-meta{' +
                'color:#dddddd!important;}' +
                'html.vsp-pdf-theme-dark .stat-value,html.vsp-pdf-theme-dark .section-heading,' +
                'html.vsp-pdf-theme-dark .recipe-kicker,html.vsp-pdf-theme-dark .dash-gate-kicker,' +
                'html.vsp-pdf-theme-dark .gate-hero .eyebrow{' +
                'color:#4fc1ff!important;}' +
                '#dashboard-toolbar,#dashboard-fileinfo,#params-bar,.export-toolbar,' +
                '.widget-actions,.report-toc,.back-top{display:none!important;}' +
                /* Unlock scrollport so Page.printToPDF paginates the full document. */
                'html.vsp-pdf,html.vsp-pdf body,html.vsp-pdf #dashboard-root,html.vsp-pdf .export-doc{' +
                'height:auto!important;max-height:none!important;overflow:visible!important;min-height:0!important;}' +
                'html.vsp-pdf body{display:block!important;}' +
                /* Unlock static export tables only — NOT live .dash-grid-host (height:auto
                   collapses virtualized AG Grid row viewports to empty pagination bars). */
                'html.vsp-pdf .events-scroll,html.vsp-pdf .export-grid,html.vsp-pdf .export-grid-root{' +
                'max-height:none!important;height:auto!important;overflow:visible!important;}' +
                'html.vsp-pdf .export-page,html.vsp-pdf .report-hero{page-break-inside:avoid;break-inside:avoid;}' +
                'html.vsp-pdf .export-page{page-break-after:always;break-after:page;}' +
                'html.vsp-pdf .export-page:last-child{page-break-after:auto;break-after:auto;}';
        } else {
            // Light PDF: white page + white plot tiles; axes remapped to dark ink below.
            style.textContent =
                'html.vsp-pdf-theme-light,html.vsp-pdf-theme-light body,' +
                'html.vsp-pdf-theme-light .export-doc,html.vsp-pdf-theme-light #dashboard-root,' +
                'html.vsp-pdf-theme-light .dash-widget,html.vsp-pdf-theme-light .report-hero,' +
                'html.vsp-pdf-theme-light .recipe,html.vsp-pdf-theme-light .gate-page,' +
                'html.vsp-pdf-theme-light .gate-hero,html.vsp-pdf-theme-light .gate-hint,' +
                'html.vsp-pdf-theme-light .export-header,html.vsp-pdf-theme-light .uplot,' +
                'html.vsp-pdf-theme-light .uplot .uplot-legend,html.vsp-pdf-theme-light .dash-plot,' +
                'html.vsp-pdf-theme-light [data-vsp-plot],html.vsp-pdf-theme-light .export-plot-img,' +
                'html.vsp-pdf-theme-light table.dash-table th,' +
                'html.vsp-pdf-theme-light table.dash-table td:not([class*="cell-"]){' +
                'background:#ffffff!important;color:#111111!important;' +
                adj +
                '}' +
                'html.vsp-pdf-theme-light .widget-title,html.vsp-pdf-theme-light .stat-label,' +
                'html.vsp-pdf-theme-light .check-label,html.vsp-pdf-theme-light .check-detail,' +
                'html.vsp-pdf-theme-light .lead,html.vsp-pdf-theme-light .recipe-note,' +
                'html.vsp-pdf-theme-light .dash-gate-note,' +
                'html.vsp-pdf-theme-light .gate-hero .sub,html.vsp-pdf-theme-light .export-meta,' +
                'html.vsp-pdf-theme-light .uplot .uplot-title,' +
                'html.vsp-pdf-theme-light .uplot .uplot-legend,' +
                'html.vsp-pdf-theme-light .uplot .uplot-legend th,' +
                'html.vsp-pdf-theme-light .uplot .uplot-legend td{' +
                'color:#333333!important;}' +
                'html.vsp-pdf-theme-light .stat-value,html.vsp-pdf-theme-light .section-heading,' +
                'html.vsp-pdf-theme-light .recipe-kicker,html.vsp-pdf-theme-light .dash-gate-kicker,' +
                'html.vsp-pdf-theme-light .gate-hero .eyebrow{' +
                'color:#0a5a8a!important;}' +
                '#dashboard-toolbar,#dashboard-fileinfo,#params-bar,.export-toolbar,' +
                '.widget-actions,.report-toc,.back-top{display:none!important;}' +
                'html.vsp-pdf,html.vsp-pdf body,html.vsp-pdf #dashboard-root,html.vsp-pdf .export-doc{' +
                'height:auto!important;max-height:none!important;overflow:visible!important;min-height:0!important;}' +
                'html.vsp-pdf body{display:block!important;}' +
                'html.vsp-pdf .events-scroll,html.vsp-pdf .export-grid,html.vsp-pdf .export-grid-root{' +
                'max-height:none!important;height:auto!important;overflow:visible!important;}' +
                'html.vsp-pdf .export-page,html.vsp-pdf .report-hero{page-break-inside:avoid;break-inside:avoid;}' +
                'html.vsp-pdf .export-page{page-break-after:always;break-after:page;}' +
                'html.vsp-pdf .export-page:last-child{page-break-after:auto;break-after:auto;}';
        }
    }

    /**
     * PDF axis ink is applied at uPlot mount in dashboard.js (buildUplotOpts).
     * Do not mutate live axes + redraw here — that clears series paths in headless
     * Chromium and yields blank plot tiles in the PDF.
     */
    function applyPdfAxisInk() {
        /* intentionally a no-op; kept so CDP / callers can invoke safely */
    }

    /** @deprecated Use applyPdfAxisInk — kept for any external callers. */
    function applyLightPdfAxisInk() {
        applyPdfAxisInk();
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

            // PDF capture uses always-on injected theme CSS. Disable the @media-print
            // sheets so they cannot fight (e.g. light sheet keeping dark plot tiles).
            var sheets = document.querySelectorAll('link[rel="stylesheet"]');
            for (var i = 0; i < sheets.length; i++) {
                var href = sheets[i].getAttribute('href') || '';
                if (
                    href.indexOf('dashboard-print.css') >= 0 ||
                    href.indexOf('dashboard-print-dark') >= 0
                ) {
                    sheets[i].disabled = true;
                }
            }
            injectPdfThemeCss();
        } catch (_) { /* ignore */ }
    }

    // Expose for CDP print path to re-pin axis ink immediately before capture.
    try {
        window.__vsplotterApplyPdfAxisInk = applyPdfAxisInk;
    } catch (_) { /* ignore */ }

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

    /** Replace live AG Grid with static tables (same as IDE export flatten). */
    function flattenGridsForPdf() {
        try {
            if (typeof window.__vsplotterFlattenGridsForPdf === 'function') {
                window.__vsplotterFlattenGridsForPdf(document);
                return;
            }
        } catch (_) { /* fall through */ }
        // Fallback: empty hosts if dashboard.js helper is unavailable.
        try {
            var hosts = document.querySelectorAll('.dash-grid-host');
            for (var i = 0; i < hosts.length; i++) {
                var h = hosts[i];
                var snap = h._vsExportGrid;
                if (!snap || !snap.headers) {
                    continue;
                }
                var wrap = document.createElement('div');
                wrap.className = 'export-grid-root';
                var table = document.createElement('table');
                table.className = 'dash-table export-grid';
                var thead = document.createElement('thead');
                var hr = document.createElement('tr');
                for (var c = 0; c < snap.headers.length; c++) {
                    var th = document.createElement('th');
                    th.textContent = snap.headers[c];
                    hr.appendChild(th);
                }
                thead.appendChild(hr);
                table.appendChild(thead);
                var tbody = document.createElement('tbody');
                var rows = snap.rows || [];
                for (var r = 0; r < rows.length; r++) {
                    var tr = document.createElement('tr');
                    for (var c2 = 0; c2 < snap.headers.length; c2++) {
                        var td = document.createElement('td');
                        var v = rows[r][snap.headers[c2]];
                        td.textContent = v == null ? '' : String(v);
                        tr.appendChild(td);
                    }
                    tbody.appendChild(tr);
                }
                table.appendChild(tbody);
                wrap.appendChild(table);
                if (h.parentNode) {
                    h.parentNode.replaceChild(wrap, h);
                }
            }
        } catch (_) { /* ignore */ }
    }

    function afterDashboardRenderComplete() {
        if (!pdfOpts.pdf) {
            return;
        }
        var finish = function () {
            applyPdfAxisInk();
            // Always flatten grids for PDF — live AG Grid + print CSS height:auto
            // collapses the row viewport (pagination-only empty bars).
            flattenGridsForPdf();
            if (pdfOpts.mode === 'static') {
                flattenPlotsForStaticPdf();
                // Allow images to decode
                setTimeout(signalPdfReady, 100);
            } else {
                // One more frame after axis remap / grid flatten so layout settles.
                requestAnimationFrame(function () {
                    setTimeout(signalPdfReady, 50);
                });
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
                applyPdfAxisInk();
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
                        var gridCmd = payload.lazyGrid && payload.lazyGrid.enabled
                            ? 'createGridInfinite'
                            : 'createGrid';
                        deliver({ command: gridCmd, data: payload });
                        armPlotOrGridReady('grid');
                    } else if (kind === 'dashboard' && payload) {
                        deliver({ command: 'createDashboard', data: payload });
                        // Ready signaled on renderComplete below.
                    }
                    return;
                }
                if (msg.command === 'vsplotterPlotViewport') {
                    fetch('/vsp/viewport', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            xmin: msg.xmin,
                            xmax: msg.xmax,
                            seriesDir: msg.seriesDir || 'plot-series'
                        })
                    }).then(function (res) {
                        return res.json().then(function (body) {
                            if (!res.ok || !body || body.error) {
                                return;
                            }
                            deliver(Object.assign({ command: 'vsplotterPlotViewportResult' }, body));
                        });
                    }).catch(function () {
                        /* Static open keeps the embedded envelope. */
                    });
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
    // so CDP print can proceed (partial content better than hang). Uses forcePdfReady
    // so a stuck "Loading…" banner cannot block the fallback forever.
    if (pdfOpts.pdf) {
        setTimeout(function () {
            if (!window.__VSPLOTTER_PDF_READY__) {
                forcePdfReady();
            }
        }, 90000);
    }
})();
