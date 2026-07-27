/**
 * Remap dark-UI uPlot axis ink (white/light strokes) for light print / PDF.
 * Axis ticks & labels are canvas-drawn — CSS print rules cannot fix them.
 *
 * Exposes window.VSPlotterPrintUplotTheme.
 */
(function (global) {
    'use strict';

    var LIGHT_AXIS = '#333';
    var LIGHT_GRID = '#ccc';

    function parseRgb(c) {
        if (typeof c !== 'string') {
            return null;
        }
        var s = c.trim().toLowerCase();
        if (s === 'white') {
            return [255, 255, 255];
        }
        if (s === 'black') {
            return [0, 0, 0];
        }
        var m = /^#([0-9a-f]{3})$/i.exec(s);
        if (m) {
            var h3 = m[1];
            return [
                parseInt(h3.charAt(0) + h3.charAt(0), 16),
                parseInt(h3.charAt(1) + h3.charAt(1), 16),
                parseInt(h3.charAt(2) + h3.charAt(2), 16)
            ];
        }
        m = /^#([0-9a-f]{6})$/i.exec(s);
        if (m) {
            var h6 = m[1];
            return [
                parseInt(h6.slice(0, 2), 16),
                parseInt(h6.slice(2, 4), 16),
                parseInt(h6.slice(4, 6), 16)
            ];
        }
        m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(s);
        if (m) {
            return [Number(m[1]), Number(m[2]), Number(m[3])];
        }
        return null;
    }

    /** True when a CSS color is light enough to vanish on a white print page. */
    function isLightCssColor(c) {
        var rgb = parseRgb(c);
        if (!rgb) {
            return false;
        }
        var r = rgb[0] / 255;
        var g = rgb[1] / 255;
        var b = rgb[2] / 255;
        var L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        return L > 0.55;
    }

    function snapshotAxis(ax) {
        return {
            stroke: ax.stroke,
            ticksStroke: ax.ticks ? ax.ticks.stroke : undefined,
            gridStroke: ax.grid ? ax.grid.stroke : undefined
        };
    }

    function applyAxisLight(ax) {
        if (!ax || typeof ax !== 'object') {
            return;
        }
        if (typeof ax.stroke === 'string' && isLightCssColor(ax.stroke)) {
            ax.stroke = LIGHT_AXIS;
        }
        if (ax.ticks && typeof ax.ticks.stroke === 'string' && isLightCssColor(ax.ticks.stroke)) {
            ax.ticks.stroke = LIGHT_AXIS;
        }
        if (ax.grid && typeof ax.grid.stroke === 'string' && isLightCssColor(ax.grid.stroke)) {
            ax.grid.stroke = LIGHT_GRID;
        }
    }

    function restoreAxis(ax, snap) {
        if (!ax || !snap) {
            return;
        }
        if (snap.stroke !== undefined) {
            ax.stroke = snap.stroke;
        }
        if (ax.ticks && snap.ticksStroke !== undefined) {
            ax.ticks.stroke = snap.ticksStroke;
        }
        if (ax.grid && snap.gridStroke !== undefined) {
            ax.grid.stroke = snap.gridStroke;
        }
    }

    /**
     * Patch one uPlot instance for light print. Returns a snapshot for restore.
     * @param {*} u uPlot instance
     * @returns {object|null}
     */
    function applyLightPrintAxes(u) {
        if (!u || !u.axes) {
            return null;
        }
        var snaps = [];
        for (var i = 0; i < u.axes.length; i++) {
            snaps.push(snapshotAxis(u.axes[i]));
            applyAxisLight(u.axes[i]);
        }
        if (typeof u.redraw === 'function') {
            u.redraw(false);
        }
        return { axes: snaps };
    }

    /**
     * Restore axis colors from {@link applyLightPrintAxes} snapshot.
     * @param {*} u uPlot instance
     * @param {object|null} snap
     */
    function restorePrintAxes(u, snap) {
        if (!u || !u.axes || !snap || !snap.axes) {
            return;
        }
        for (var i = 0; i < u.axes.length && i < snap.axes.length; i++) {
            restoreAxis(u.axes[i], snap.axes[i]);
        }
        if (typeof u.redraw === 'function') {
            u.redraw(false);
        }
    }

    /**
     * Apply light print axis theme to many charts.
     * @param {Array} charts
     * @returns {Array<{u:*, snap:object|null}>}
     */
    function applyLightPrintAxesAll(charts) {
        var out = [];
        if (!charts || !charts.length) {
            return out;
        }
        for (var i = 0; i < charts.length; i++) {
            var u = charts[i];
            if (!u) {
                continue;
            }
            out.push({ u: u, snap: applyLightPrintAxes(u) });
        }
        return out;
    }

    /**
     * Restore all charts from {@link applyLightPrintAxesAll} result.
     * @param {Array<{u:*, snap:object|null}>} entries
     */
    function restorePrintAxesAll(entries) {
        if (!entries || !entries.length) {
            return;
        }
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (e && e.u) {
                restorePrintAxes(e.u, e.snap);
            }
        }
    }

    /**
     * Patch axis stroke fields on a plain opts object (before `new uPlot`).
     * Mutates and returns opts.
     */
    function patchOptsForLightPrint(opts) {
        if (!opts || !opts.axes || !opts.axes.length) {
            return opts;
        }
        for (var i = 0; i < opts.axes.length; i++) {
            applyAxisLight(opts.axes[i]);
        }
        return opts;
    }

    global.VSPlotterPrintUplotTheme = {
        isLightCssColor: isLightCssColor,
        applyLightPrintAxes: applyLightPrintAxes,
        restorePrintAxes: restorePrintAxes,
        applyLightPrintAxesAll: applyLightPrintAxesAll,
        restorePrintAxesAll: restorePrintAxesAll,
        patchOptsForLightPrint: patchOptsForLightPrint,
        LIGHT_AXIS: LIGHT_AXIS,
        LIGHT_GRID: LIGHT_GRID
    };
})(typeof window !== 'undefined' ? window : globalThis);
