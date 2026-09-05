/**
 * Numeric axis / legend formatters for uPlot.
 *
 * uPlot's default `fmtNum` is `Intl.NumberFormat(locale)` with
 * maximumFractionDigits: 3, so 1.23e-5 and a tight 1.0012–1.0018 range both
 * collapse to identical "0" / "1.001" ticks. Functions cannot live in saved
 * JSON opts — attach them at plot mount via applyNumericAxisFormatters.
 */
(function (root) {
    'use strict';

    function trimExp(s) {
        return String(s)
            .replace(/(\.\d*?)0+e/i, '$1e')
            .replace(/\.e/i, 'e')
            .replace(/e\+/i, 'e');
    }

    function asFiniteNumber(v) {
        if (v == null || v === '') {
            return null;
        }
        const n = typeof v === 'number' ? v : Number(v);
        return Number.isFinite(n) ? n : null;
    }

    function formatNumericTick(v, incr) {
        const n = asFiniteNumber(v);
        if (n === null) {
            return '';
        }
        if (n === 0) {
            return '0';
        }
        const mag = Math.abs(n);
        const step = incr > 0 && Number.isFinite(incr) ? incr : null;

        if (mag < 1e-3 || mag >= 1e6) {
            let sig = 4;
            if (step && mag > 0) {
                sig = Math.min(8, Math.max(2, Math.ceil(-Math.log10(step / mag)) + 1));
            }
            return trimExp(n.toExponential(sig));
        }

        let dec = 0;
        if (step) {
            dec = Math.max(0, Math.ceil(-Math.log10(step) - 1e-12));
        } else if (mag < 1) {
            dec = Math.min(8, Math.max(0, Math.ceil(-Math.log10(mag)) + 2));
        }
        return n.toFixed(Math.min(dec, 12));
    }

    function formatNumericValue(v) {
        const n = asFiniteNumber(v);
        if (n === null) {
            return '';
        }
        if (n === 0) {
            return '0';
        }
        const mag = Math.abs(n);
        if (mag < 1e-3 || mag >= 1e6) {
            return trimExp(n.toExponential(4));
        }
        return String(+n.toPrecision(6));
    }

    function numericAxisValues(_u, splits, _axisIdx, _space, foundIncr) {
        return splits.map(function (v) {
            return formatNumericTick(v, foundIncr);
        });
    }

    function numericLegendValue(_u, v) {
        return formatNumericValue(v);
    }

    function numericAxisSize(_self, values) {
        let max = 4;
        if (values) {
            for (let i = 0; i < values.length; i++) {
                if (values[i] == null) {
                    continue;
                }
                const n = String(values[i]).length;
                if (n > max) {
                    max = n;
                }
            }
        }
        return Math.min(160, Math.max(56, 18 + max * 8));
    }

    function isXAxis(axis, index) {
        if (!axis) {
            return index === 0;
        }
        if (axis.scale === 'x') {
            return true;
        }
        if (axis.side === 0 || axis.side === 2) {
            return true;
        }
        if (axis.side === 1 || axis.side === 3) {
            return false;
        }
        return index === 0;
    }

    function isTimeScale(opts, scaleKey) {
        const scales = opts && opts.scales;
        if (!scales || !scaleKey) {
            return false;
        }
        const sc = scales[scaleKey];
        return !!(sc && sc.time);
    }

    function applyNumericAxisFormatters(opts) {
        if (!opts || !Array.isArray(opts.axes)) {
            return opts;
        }
        for (let i = 0; i < opts.axes.length; i++) {
            const axis = opts.axes[i];
            if (!axis || typeof axis !== 'object') {
                continue;
            }
            const xAxis = isXAxis(axis, i);
            const scaleKey = axis.scale != null ? axis.scale : (xAxis ? 'x' : undefined);
            if (isTimeScale(opts, scaleKey) || (xAxis && isTimeScale(opts, 'x'))) {
                continue;
            }
            if (axis.values != null) {
                continue;
            }
            axis.values = numericAxisValues;
            if (!xAxis && axis.size == null) {
                axis.size = numericAxisSize;
            }
        }
        if (Array.isArray(opts.series)) {
            const xIsTime = isTimeScale(opts, 'x');
            for (let i = 0; i < opts.series.length; i++) {
                const s = opts.series[i];
                if (!s || typeof s !== 'object' || s.value != null) {
                    continue;
                }
                if (i === 0 && xIsTime) {
                    continue;
                }
                s.value = numericLegendValue;
            }
        }
        return opts;
    }

    const api = {
        formatNumericTick: formatNumericTick,
        formatNumericValue: formatNumericValue,
        numericAxisValues: numericAxisValues,
        numericAxisSize: numericAxisSize,
        applyNumericAxisFormatters: applyNumericAxisFormatters
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    root.VSPlotterAxisFormat = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
