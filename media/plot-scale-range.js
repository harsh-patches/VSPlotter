/**
 * Home axis windows for uPlot 1.6.
 *
 * A saved scale `range: [min, max]` is wrapped by uPlot as a constant function,
 * so drag-zoom snaps back to that pair. This rewrites each complete pair into
 * an initial min/max plus a passthrough range function. Double-click restores
 * the pair. One-sided ranges stay on uPlot's soft/hard path.
 *
 * An X home replaces uPlot's double-click (that would expand X to the full
 * series). A home that is only on Y still runs that reset, then puts Y back.
 *
 * Y-axis drag stays off (uPlot default). Enum domains that are also a complete
 * pair zoom the same way and reset to the full category span.
 *
 * Attach: window.VSPlotterScaleRange.installZoomableHomeRanges(opts, hooks?)
 */
(function (root) {
    'use strict';

    function finitePair(range) {
        return Array.isArray(range)
            && range.length >= 2
            && typeof range[0] === 'number'
            && typeof range[1] === 'number'
            && Number.isFinite(range[0])
            && Number.isFinite(range[1]);
    }

    function passthrough(lo, hi) {
        return function (_u, min, max) {
            if (min == null || max == null || !Number.isFinite(min) || !Number.isFinite(max)) {
                return [lo, hi];
            }
            return [min, max];
        };
    }

    /**
     * @param {object} opts uPlot options. Mutated.
     * @param {{ onHomeReset?: function }} [hooks] called after scales are restored.
     * @returns {{ x: [number, number] | null, byKey: Record<string, [number, number]> }}
     */
    function installZoomableHomeRanges(opts, hooks) {
        const empty = { x: null, byKey: {} };
        if (!opts || !opts.scales || typeof opts.scales !== 'object' || Array.isArray(opts.scales)) {
            return empty;
        }
        const byKey = {};
        const keys = Object.keys(opts.scales);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const sc = opts.scales[key];
            if (!sc || typeof sc !== 'object' || Array.isArray(sc) || !finitePair(sc.range)) {
                continue;
            }
            const lo = sc.range[0];
            const hi = sc.range[1];
            byKey[key] = [lo, hi];
            sc.min = lo;
            sc.max = hi;
            sc.auto = false;
            sc.range = passthrough(lo, hi);
        }
        const names = Object.keys(byKey);
        if (!names.length) {
            return empty;
        }
        const homes = { x: byKey.x || null, byKey: byKey };
        opts.cursor = opts.cursor || {};
        opts.cursor.bind = opts.cursor.bind || {};
        const prev = opts.cursor.bind.dblclick;
        opts.cursor.bind.dblclick = function (u, targ, handler) {
            const prevListener = typeof prev === 'function' ? prev(u, targ, handler) : null;
            return function (ev) {
                const restore = function () {
                    const apply = function () {
                        for (let n = 0; n < names.length; n++) {
                            const k = names[n];
                            if (u && typeof u.setScale === 'function') {
                                u.setScale(k, { min: byKey[k][0], max: byKey[k][1] });
                            }
                        }
                    };
                    if (u && typeof u.batch === 'function') {
                        u.batch(apply);
                    } else {
                        apply();
                    }
                    if (hooks && typeof hooks.onHomeReset === 'function') {
                        hooks.onHomeReset(u, homes);
                    }
                };
                if (homes.x) {
                    restore();
                    return null;
                }
                // Y-only (or other non-X) homes must not swallow the click.
                // uPlot's handler resets X; a prior factory (decimated viewport)
                // does the same. Restore non-X homes afterwards.
                if (prevListener) {
                    prevListener(ev);
                } else if (typeof handler === 'function') {
                    handler(ev);
                }
                restore();
                return null;
            };
        };
        return homes;
    }

    const api = { installZoomableHomeRanges: installZoomableHomeRanges };
    const g = root || (typeof globalThis !== 'undefined' ? globalThis : {});
    g.VSPlotterScaleRange = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
