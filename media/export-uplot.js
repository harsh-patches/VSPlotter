/*
 * Shared uPlot → canvas export helper (used by dashboard HTML export).
 * Composites the plot canvas with legend / axis labels via SVG foreignObject.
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

    /**
     * Export a single uPlot instance to a canvas (including legend and axis labels).
     * @param {uPlot} u
     * @returns {Promise<HTMLCanvasElement>}
     */
    function exportUPlotToCanvas(u) {
        return new Promise((resolve, reject) => {
            if (!u || !u.root || !u.ctx || !u.ctx.canvas) {
                reject(new Error('Invalid uPlot instance'));
                return;
            }
            const pxRatio = window.devicePixelRatio || 1;
            const rootRect = u.root.getBoundingClientRect();
            const canvasRect = u.ctx.canvas.getBoundingClientRect();
            const canvasOffsetY = canvasRect.top - rootRect.top;
            const canvasOffsetX = canvasRect.left - rootRect.left;

            const clone = u.root.cloneNode(true);
            const origCanvas = u.ctx.canvas;
            const cw = origCanvas.getBoundingClientRect().width;
            const ch = origCanvas.getBoundingClientRect().height;
            const canvases = clone.querySelectorAll('canvas');
            canvases.forEach(cv => {
                const placeholder = document.createElement('div');
                placeholder.style.cssText =
                    'display:block;width:' + cw + 'px;height:' + ch + 'px;min-width:' + cw +
                    'px;min-height:' + ch + 'px;box-sizing:border-box;';
                cv.parentNode.replaceChild(placeholder, cv);
            });

            // foreignObject requires well-formed XML; escape bare & in cloned HTML/CSS.
            const xmlEscapeAmp = (s) => s.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/g, '&amp;');
            const htmlContent = xmlEscapeAmp(clone.innerHTML);
            const cssContent = xmlEscapeAmp(getUPlotExportCss());
            const w = Math.ceil(rootRect.width * pxRatio);
            const h = Math.ceil(rootRect.height * pxRatio);
            const svgNs = 'http://www.w3.org/2000/svg';
            const xhtmlNs = 'http://www.w3.org/1999/xhtml';

            const svg =
                '<svg xmlns="' + svgNs + '" width="' + rootRect.width + '" height="' + rootRect.height +
                '" viewBox="0 0 ' + rootRect.width + ' ' + rootRect.height + '">' +
                '<defs><style>' + cssContent + '</style></defs>' +
                '<foreignObject width="100%" height="100%" xmlns="' + xhtmlNs + '">' +
                '<div xmlns="http://www.w3.org/1999/xhtml" style="width:' + rootRect.width +
                'px;height:' + rootRect.height + 'px;background:#1e1e1e;font-family:system-ui,sans-serif;">' +
                htmlContent +
                '</div></foreignObject></svg>';

            const out = document.createElement('canvas');
            out.width = w;
            out.height = h;
            const ctx = out.getContext('2d');
            ctx.fillStyle = '#1e1e1e';
            ctx.fillRect(0, 0, w, h);

            ctx.drawImage(u.ctx.canvas, canvasOffsetX * pxRatio, canvasOffsetY * pxRatio);

            const img = new Image();
            img.onload = () => {
                ctx.drawImage(img, 0, 0, rootRect.width, rootRect.height, 0, 0, w, h);
                resolve(out);
            };
            img.onerror = () => reject(new Error('SVG export failed'));
            img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        });
    }

    global.VSPlotterExportUPlot = {
        exportUPlotToCanvas: exportUPlotToCanvas,
        getUPlotExportCss: getUPlotExportCss
    };
})(typeof window !== 'undefined' ? window : this);
