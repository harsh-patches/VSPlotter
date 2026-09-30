/**
 * Shared JSON-dashboard layout math for the webview and the host.
 * Loaded before media/dashboard.js (global VsplotterLayout) and required from src/dashboardEditor.ts.
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    root.VsplotterLayout = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    /** Column count when a dashboard omits `columns` (matches the rendered grid). */
    const DEFAULT_DASHBOARD_COLUMNS = 2;
    const MAX_DASHBOARD_COLUMNS = 4;

    function effectiveDashboardColumns(columns) {
        const n = Number(columns);
        if (!Number.isFinite(n) || n < 1) {
            return DEFAULT_DASHBOARD_COLUMNS;
        }
        return Math.max(1, Math.min(MAX_DASHBOARD_COLUMNS, Math.round(n)));
    }

    /** Editor width radios: cap an already-resolved column count at 4, defaulting omissions to 2. */
    function editorColumnCap(columns) {
        return effectiveDashboardColumns(columns);
    }

    function defaultMinSpan(type) {
        if (type === 'gate' || type === 'verdict' || type === 'kpis' || type === 'rollup') {
            return 3;
        }
        return 1;
    }

    function effectiveMinSpan(widget, columns) {
        const cols = Math.max(1, Number(columns) || DEFAULT_DASHBOARD_COLUMNS);
        const declared = widget && widget.minSpan != null ? Number(widget.minSpan) : NaN;
        if (Number.isFinite(declared) && declared >= 1) {
            return Math.min(cols, Math.max(1, Math.round(declared)));
        }
        return Math.min(cols, defaultMinSpan(widget && widget.type));
    }

    function clampRenderedSpan(span, minS, columns) {
        const cols = Math.max(1, Number(columns) || 1);
        const min = Math.max(1, Math.min(cols, Number(minS) || 1));
        const raw = Number(span);
        const base = Number.isFinite(raw) ? raw : min;
        return Math.min(cols, Math.max(min, Math.min(MAX_DASHBOARD_COLUMNS, Math.round(base))));
    }

    function setWidgetSpan(widget, span, columns) {
        const cols = effectiveDashboardColumns(columns);
        const minS = effectiveMinSpan(widget, cols);
        const n = clampRenderedSpan(span, minS, cols);
        return Object.assign({}, widget, { span: n });
    }

    function clampWidgetNode(widget, columns) {
        if (!widget || typeof widget !== 'object') {
            return widget;
        }
        const cols = effectiveDashboardColumns(columns);
        const copy = Object.assign({}, widget);
        if (copy.minSpan != null && Number.isFinite(Number(copy.minSpan))) {
            copy.minSpan = Math.min(cols, Math.max(1, Math.round(Number(copy.minSpan))));
        }
        if (copy.span != null && Number.isFinite(Number(copy.span))) {
            copy.span = clampRenderedSpan(copy.span, effectiveMinSpan(copy, cols), cols);
        }
        if (Array.isArray(copy.items)) {
            copy.items = copy.items.map(function (item) {
                return clampWidgetNode(item, cols);
            });
        }
        if (Array.isArray(copy.checks)) {
            copy.checks = copy.checks.map(function (item) {
                return clampWidgetNode(item, cols);
            });
        }
        return copy;
    }

    function clampWidgetSpans(widgets, columns) {
        const list = Array.isArray(widgets) ? widgets : [];
        return list.map(function (widget) {
            return clampWidgetNode(widget, columns);
        });
    }

    /** HTML Gate Card `.recipe-kicker` text for a JSON `gate`. */
    function gateKickerLabel(g) {
        const lim = g && g.limits;
        if (lim && typeof lim === 'object') {
            const hasMin = lim.min !== undefined && lim.min !== null;
            const hasMax = lim.max !== undefined && lim.max !== null;
            const hasWarn = (lim.warnMin !== undefined && lim.warnMin !== null) ||
                (lim.warnMax !== undefined && lim.warnMax !== null);
            if (g.sigmaBounds) {
                return 'Limits + sigma';
            }
            if (hasWarn) {
                return 'Warn band';
            }
            if (hasMin && hasMax) {
                return 'Min + max band';
            }
            if (hasMax) {
                return 'Max-only';
            }
            if (hasMin) {
                return 'Min-only';
            }
        }
        if (g && g.timing && Array.isArray(g.timing.sequence) && g.timing.sequence.length) {
            return 'State sequence';
        }
        if (g && g.timing) {
            return 'Timing';
        }
        if (g && g.when) {
            return 'When';
        }
        if (g && g.sigmaBounds) {
            return 'Limits + sigma';
        }
        if (g && g.value) {
            return 'Expression';
        }
        return 'Gate';
    }

    /** UI operators for Equals and Latest equals. == / != compile to === / !==. */
    const COMPARE_OP_CHOICES = ['==', '!=', '>', '<', '<=', '>='];
    const COMPARE_JS_OP = {
        '==': '===',
        '!=': '!==',
        '>': '>',
        '<': '<',
        '<=': '<=',
        '>=': '>='
    };

    function compareJsOp(op) {
        return COMPARE_JS_OP[op] || '===';
    }

    function compareOpLabel(op) {
        return Object.prototype.hasOwnProperty.call(COMPARE_JS_OP, op) ? op : '==';
    }

    /**
     * Equals / Latest equals expression.
     * `columnExpr` is a col('…') call. `literalJs` is a JS literal.
     * Every-sample checks pass only when every row matches and the table is non-empty.
     */
    function compareCheckValue(columnExpr, literalJs, op, latest) {
        const jsOp = compareJsOp(op);
        if (latest) {
            const sample = columnExpr + '[data.rowCount - 1]';
            return {
                value: sample + ' ' + jsOp + ' ' + literalJs,
                detail: sample
            };
        }
        const matched = 'countWhere(' + columnExpr + ', v => v ' + jsOp + ' ' + literalJs + ')';
        return {
            value: 'data.rowCount > 0 && ' + matched + ' === data.rowCount',
            detail: matched + " + '/' + data.rowCount"
        };
    }

    /**
     * Inspector Min / Max / Warn fields for a check.
     * Shown when the gate is limits, or when `limits` is already set.
     * Hidden for expression, timing, and when checks so a bound cannot replace the recipe.
     */
    function checkEditsLimits(widget) {
        if (!widget || widget.type !== 'check') {
            return false;
        }
        const limits = widget.limits;
        if (limits && typeof limits === 'object') {
            return true;
        }
        if (widget.when || widget.timing) {
            return false;
        }
        if (typeof widget.value === 'string' && widget.value.length > 0) {
            return false;
        }
        return true;
    }

    function widgetsJson(widgets) {
        return JSON.stringify(widgets || []);
    }

    /** True when the draft still differs from the widgets the host actually saved. */
    function layoutStillDirty(currentWidgets, savedWidgets) {
        return widgetsJson(currentWidgets) !== widgetsJson(savedWidgets);
    }

    return {
        DEFAULT_DASHBOARD_COLUMNS: DEFAULT_DASHBOARD_COLUMNS,
        MAX_DASHBOARD_COLUMNS: MAX_DASHBOARD_COLUMNS,
        effectiveDashboardColumns: effectiveDashboardColumns,
        editorColumnCap: editorColumnCap,
        defaultMinSpan: defaultMinSpan,
        effectiveMinSpan: effectiveMinSpan,
        clampRenderedSpan: clampRenderedSpan,
        setWidgetSpan: setWidgetSpan,
        clampWidgetSpans: clampWidgetSpans,
        gateKickerLabel: gateKickerLabel,
        checkEditsLimits: checkEditsLimits,
        COMPARE_OP_CHOICES: COMPARE_OP_CHOICES,
        compareOpLabel: compareOpLabel,
        compareCheckValue: compareCheckValue,
        layoutStillDirty: layoutStillDirty
    };
});
