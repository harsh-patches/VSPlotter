/*
 * Shared uPlot → canvas export helper (used by dashboard HTML export).
 * Draws the plot canvas and paints title/legend from series opts (Chromium
 * often fails to rasterize SVG foreignObject HTML when loaded as an Image).
 */
(function (global) {
    'use strict';

    function getUPlotExportCss() {
        let css = 'html,body{margin:0;padding:0;background:#1e1e1e;}';
        css += ':root{--vscode-bg:#1e1e1e;--uplot-bg:#252526;--vscode-text:#d4d4d4;--vscode-border:#3e3e3e;}';
        css += '.uplot{background:#1e1e1e;color:#d4d4d4;}';
        css += '.uplot .u-title,.uplot .u-legend,.uplot .u-axis-label,.uplot .u-value{color:#d4d4d4;}';
        css += '.uplot .u-legend,.uplot .uplot-legend{background:#252526;border:1px solid #3e3e3e;color:#d4d4d4;}';
        try {
            for (let i = 0; i < document.styleSheets.length; i++) {
                const sheet = document.styleSheets[i];
                if (sheet.href && (sheet.href.indexOf('uPlot') >= 0 || sheet.href.indexOf('darktheme') >= 0)) {
                    try {
                        const rules = sheet.cssRules || sheet.rules;
                        if (rules) {
                            for (let j = 0; j < rules.length; j++) {
                                css += rules[j].cssText || '';
                            }
                        }
                    } catch (_) { /* CORS may block */ }
                }
            }
        } catch (_) { /* ignore */ }
        css += '.uplot .u-title{font-size:clamp(12px,2vw,18px);font-weight:600;padding:4px 0;}';
        css += '.uplot .u-label{font-size:clamp(10px,1.5vw,14px);}';
        css += '.uplot .u-value{font-size:clamp(9px,1.2vw,12px);}';
        return css;
    }

    function paintUPlotLegend(ctx, u, topPx, canvasW, legendAreaH, pxRatio) {
        const series = u.series || [];
        const items = [];
        for (let i = 1; i < series.length; i++) {
            const s = series[i];
            if (!s || s.show === false) {
                continue;
            }
            const label = (s.label != null && String(s.label).length) ? String(s.label) : ('Y' + i);
            let color = '#d4d4d4';
            if (typeof s.stroke === 'string' && s.stroke) {
                color = s.stroke;
            } else if (s.stroke && typeof s.stroke === 'function') {
                try {
                    const c = s.stroke(u, i);
                    if (typeof c === 'string' && c) {
                        color = c;
                    }
                } catch (_) { /* ignore */ }
            }
            items.push({ label: label, color: color });
        }
        if (!items.length) {
            return;
        }
        const fontPx = Math.round(13 * pxRatio);
        const marker = Math.round(10 * pxRatio);
        const gap = Math.round(14 * pxRatio);
        const pad = Math.round(8 * pxRatio);
        ctx.font = fontPx + 'px system-ui,sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        let totalW = 0;
        const widths = [];
        for (let i = 0; i < items.length; i++) {
            const tw = ctx.measureText(items[i].label).width;
            widths.push(tw);
            totalW += marker + Math.round(4 * pxRatio) + tw + (i ? gap : 0);
        }
        let x = Math.max(pad, (canvasW - totalW) / 2);
        const y = topPx + legendAreaH / 2;
        for (let i = 0; i < items.length; i++) {
            ctx.fillStyle = items[i].color;
            ctx.fillRect(x, y - marker / 2, marker, marker);
            x += marker + Math.round(4 * pxRatio);
            ctx.fillStyle = '#d4d4d4';
            ctx.fillText(items[i].label, x, y);
            x += widths[i] + gap;
        }
    }

    /**
     * Export a single uPlot instance to a canvas (including title + legend).
     * @param {uPlot} u
     * @returns {Promise<HTMLCanvasElement>}
     */
    function exportUPlotToCanvas(u) {
        return new Promise((resolve, reject) => {
            try {
                if (!u || !u.root || !u.ctx || !u.ctx.canvas) {
                    reject(new Error('Invalid uPlot instance'));
                    return;
                }
                const pxRatio = window.devicePixelRatio || 1;
                const plotCanvas = u.ctx.canvas;
                const canvasRect = plotCanvas.getBoundingClientRect();
                const titleEl = u.root.querySelector('.u-title');
                const legendEl = u.root.querySelector('.u-legend');
                const titleVisible = titleEl && getComputedStyle(titleEl).display !== 'none'
                    && (titleEl.textContent || '').trim().length > 0;
                const legendVisible = legendEl && getComputedStyle(legendEl).display !== 'none';
                const titleText = titleVisible ? (titleEl.textContent || '').trim() : '';
                const titleH = titleVisible
                    ? Math.max(22, Math.ceil(titleEl.getBoundingClientRect().height || 22))
                    : 0;
                const legendH = legendVisible
                    ? Math.max(24, Math.ceil(legendEl.getBoundingClientRect().height || 24) + 4)
                    : 0;
                const plotW = Math.max(1, Math.ceil(canvasRect.width));
                const plotH = Math.max(1, Math.ceil(canvasRect.height));
                const w = Math.ceil(plotW * pxRatio);
                const h = Math.ceil((titleH + plotH + legendH) * pxRatio);

                const out = document.createElement('canvas');
                out.width = w;
                out.height = h;
                const ctx = out.getContext('2d');
                ctx.fillStyle = '#1e1e1e';
                ctx.fillRect(0, 0, w, h);

                let yCursor = 0;
                if (titleH > 0 && titleText) {
                    ctx.fillStyle = '#d4d4d4';
                    ctx.font = '600 ' + Math.round(16 * pxRatio) + 'px system-ui,sans-serif';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(titleText, w / 2, (titleH / 2) * pxRatio);
                    yCursor = titleH * pxRatio;
                }

                ctx.drawImage(
                    plotCanvas,
                    0, 0, plotCanvas.width, plotCanvas.height,
                    0, yCursor, plotW * pxRatio, plotH * pxRatio
                );
                yCursor += plotH * pxRatio;

                if (legendH > 0) {
                    paintUPlotLegend(ctx, u, yCursor, w, legendH * pxRatio, pxRatio);
                }
                resolve(out);
            } catch (err) {
                reject(err instanceof Error ? err : new Error(String(err)));
            }
        });
    }

    global.VSPlotterExportUPlot = {
        exportUPlotToCanvas: exportUPlotToCanvas,
        getUPlotExportCss: getUPlotExportCss
    };
})(typeof window !== 'undefined' ? window : this);
