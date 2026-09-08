/**
 * Numeric axis / legend formatters for uPlot.
 *
 * uPlot's default `fmtNum` is `Intl.NumberFormat(locale)` with
 * maximumFractionDigits: 3, so 1.23e-5 and a tight 1.0012–1.0018 range both
 * collapse to identical "0" / "1.001" ticks. Functions cannot live in saved
 * JSON opts — attach them at plot mount via applyNumericAxisFormatters.
 *
 * Optional `opts.axes[i].precision` (integer 1–12 significant figures) overrides
 * the auto increment-aware tick / legend format for that Y axis and series on
 * the same scale. Trailing zeros are kept so the requested figure count is
 * visible (`0.5` at 6 sf → `0.500000`). X / datetime / enum axes ignore it.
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

    /**
     * Integer significant figures in 1..12, or null when unset / invalid.
     * Accepts number or numeric string from JSON / Axes tab.
     */
    function normalizePrecision(v) {
        if (v == null || v === '') {
            return null;
        }
        const n = typeof v === 'number' ? v : Number(v);
        if (!Number.isFinite(n)) {
            return null;
        }
        const i = Math.trunc(n);
        if (i < 1 || i > 12) {
            return null;
        }
        return i;
    }

    /**
     * Format `n` to exactly `precision` significant figures, keeping trailing
     * zeros so a request of 6 sf renders `0.500000` rather than `0.5`.
     * Do not coerce through unary `+` — that strips the zeros `toPrecision` added.
     */
    function formatWithPrecision(n, precision) {
        if (n === 0) {
            return Number(0).toPrecision(precision);
        }
        const mag = Math.abs(n);
        let s;
        if (mag < 1e-3 || mag >= 1e6) {
            s = n.toExponential(precision - 1);
        } else {
            s = n.toPrecision(precision);
        }
        return String(s).replace(/e\+/i, 'e');
    }

    function formatNumericTick(v, incr, precision) {
        const n = asFiniteNumber(v);
        if (n === null) {
            return '';
        }
        const prec = normalizePrecision(precision);
        if (prec != null) {
            return formatWithPrecision(n, prec);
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

    function formatNumericValue(v, precision) {
        const n = asFiniteNumber(v);
        if (n === null) {
            return '';
        }
        const prec = normalizePrecision(precision);
        if (prec != null) {
            return formatWithPrecision(n, prec);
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

    function makeAxisValues(precision) {
        const prec = normalizePrecision(precision);
        if (prec == null) {
            return numericAxisValues;
        }
        return function (_u, splits, _axisIdx, _space, foundIncr) {
            return splits.map(function (v) {
                return formatNumericTick(v, foundIncr, prec);
            });
        };
    }

    function numericLegendValue(_u, v) {
        return formatNumericValue(v);
    }

    function makeLegendValue(precision) {
        const prec = normalizePrecision(precision);
        if (prec == null) {
            return numericLegendValue;
        }
        return function (_u, v) {
            return formatNumericValue(v, prec);
        };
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
        return Math.min(180, Math.max(64, 24 + max * 8));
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
        /** @type {Map<string, number>} scale key → precision for legend matching */
        const scalePrecision = new Map();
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
            const prec = xAxis ? null : normalizePrecision(axis.precision);
            axis.values = makeAxisValues(prec);
            if (!xAxis && axis.size == null) {
                axis.size = numericAxisSize;
            }
            if (!xAxis && prec != null && scaleKey) {
                scalePrecision.set(String(scaleKey), prec);
            }
            // Combined numeric Y often omits scale on the axis object; series use 'numeric'.
            if (!xAxis && prec != null && !scaleKey) {
                scalePrecision.set('numeric', prec);
                scalePrecision.set('y', prec);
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
                const serScale = s.scale != null ? String(s.scale) : (i === 0 ? 'x' : 'numeric');
                const prec = scalePrecision.has(serScale) ? scalePrecision.get(serScale) : null;
                s.value = makeLegendValue(prec);
            }
        }
        return opts;
    }

    const api = {
        normalizePrecision: normalizePrecision,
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
