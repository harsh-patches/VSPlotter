/**
 * Single source for built-in transform / formula preset ids shared by chart plot settings,
 * grid column editor, and computed-column-editor.js.
 * Loaded before computed-column-editor.js and plot-standalone.js (grid).
 */
(function (global) {
    'use strict';

    /** Preset ids excluding none/custom (grid unary/aggregate/delta). */
    const BUILTIN_TRANSFORM_ORDER = [
        'delta',
        'diff',
        'log',
        'log10',
        'log1p',
        'sqrt',
        'abs',
        'exp',
        'sin',
        'cos',
        'tan',
        'min',
        'max',
        'mean',
        'std'
    ];

    const CHART_TRANSFORM_ORDER = ['none'].concat(BUILTIN_TRANSFORM_ORDER);

    const CHART_TRANSFORM_LABELS = {
        none: 'none',
        delta: 'delta',
        diff: 'diff (=delta)',
        log: 'log',
        log10: 'log10',
        log1p: 'log1p',
        sqrt: 'sqrt',
        abs: 'abs',
        exp: 'exp',
        sin: 'sin (rad)',
        cos: 'cos (rad)',
        tan: 'tan (rad)',
        min: 'min (constant)',
        max: 'max (constant)',
        mean: 'mean (constant)',
        std: 'std pop. (constant)'
    };

    const CHART_TRANSFORM_SET = new Set(CHART_TRANSFORM_ORDER);

    global.VsplotterComputedPresets = {
        BUILTIN_TRANSFORM_ORDER,
        CHART_TRANSFORM_ORDER,
        CHART_TRANSFORM_LABELS,
        CHART_TRANSFORM_SET,
        chartTransformSelectOptionsHTML: function () {
            return CHART_TRANSFORM_ORDER.map(function (id) {
                const lab = CHART_TRANSFORM_LABELS[id] || id;
                return '<option value="' + id + '">' + lab + '</option>';
            }).join('');
        },
        normalizeChartTransform: function (t) {
            return t && CHART_TRANSFORM_SET.has(t) ? t : 'none';
        }
    };
})(typeof window !== 'undefined' ? window : globalThis);
