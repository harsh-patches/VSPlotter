/*
 * Offline runtime for interactive dashboard HTML exports.
 * Expects uPlot (global) and a JSON payload script#vsp-export-payload.
 */
(function () {
    'use strict';

    function parsePayload() {
        const el = document.getElementById('vsp-export-payload');
        if (!el || !el.textContent) {
            return { plots: [], grids: [] };
        }
        try {
            return JSON.parse(el.textContent);
        } catch (e) {
            console.error('VSPlotter export payload parse failed', e);
            return { plots: [], grids: [] };
        }
    }

    function mountPlots(plots) {
        if (typeof uPlot === 'undefined') {
            console.error('uPlot is not available in this export');
            return;
        }
        for (let i = 0; i < plots.length; i++) {
            const p = plots[i];
            const host = document.querySelector('[data-vsp-plot="' + p.id + '"]');
            if (!host) {
                continue;
            }
            const opts = Object.assign({}, p.opts || {});
            // Always size to the export page host — ignore any width captured from the IDE panel.
            delete opts.width;
            const measure = function () {
                const rect = host.getBoundingClientRect();
                return Math.max(320, Math.floor(rect.width || host.clientWidth || 640) - 2);
            };
            opts.width = measure();
            if (!opts.height) {
                opts.height = Math.max(200, Math.floor(Number(host.getAttribute('data-height')) || 280));
            }
            // Rebuild limit corridors / annotations / sigma bands / reference lines
            // from the serialized decoration bundle (plugins cannot be serialized).
            const decorApi = typeof window !== 'undefined' ? window.VSPlotterPlotDecor : null;
            if (decorApi && p.decor) {
                opts.plugins = decorApi.buildDecorPlugins(p.decor);
            }
            const axisApi = typeof window !== 'undefined' ? window.VSPlotterAxisFormat : null;
            if (axisApi && typeof axisApi.applyNumericAxisFormatters === 'function') {
                axisApi.applyNumericAxisFormatters(opts);
            }
            const scaleApi = typeof window !== 'undefined' ? window.VSPlotterScaleRange : null;
            if (scaleApi && typeof scaleApi.installZoomableHomeRanges === 'function') {
                scaleApi.installZoomableHomeRanges(opts);
            }
            let chart = null;
            try {
                // eslint-disable-next-line no-undef
                chart = new uPlot(opts, p.data, host);
            } catch (e) {
                host.textContent = 'Plot failed to mount: ' + (e && e.message ? e.message : e);
                continue;
            }
            if (typeof ResizeObserver !== 'undefined' && chart) {
                const ro = new ResizeObserver(function () {
                    const w = measure();
                    if (Math.abs(chart.width - w) > 1) {
                        chart.setSize({ width: w, height: chart.height });
                    }
                });
                ro.observe(host);
            }
        }
    }

    function compareValues(a, b) {
        const na = typeof a === 'number' ? a : parseFloat(a);
        const nb = typeof b === 'number' ? b : parseFloat(b);
        const aNum = !isNaN(na) && a !== '' && a != null;
        const bNum = !isNaN(nb) && b !== '' && b != null;
        if (aNum && bNum) {
            return na - nb;
        }
        const sa = a == null ? '' : String(a);
        const sb = b == null ? '' : String(b);
        return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
    }

    function toKebabCase(str) {
        return String(str).replace(/([a-z])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase();
    }

    function stylesObjectToCss(styles) {
        if (!styles || typeof styles !== 'object') {
            return '';
        }
        return Object.keys(styles)
            .map(function (className) {
                const styleObj = styles[className] || {};
                const rules = Object.keys(styleObj)
                    .map(function (k) {
                        return toKebabCase(k) + ': ' + styleObj[k] + ';';
                    })
                    .join(' ');
                return '.' + className + ' { ' + rules + ' }';
            })
            .join('\n');
    }

    function buildCellClassRules(rulesObj) {
        if (!rulesObj || typeof rulesObj === 'function') {
            return rulesObj;
        }
        const result = {};
        const entries = Object.entries(rulesObj);
        for (let i = 0; i < entries.length; i++) {
            const className = entries[i][0];
            const expr = entries[i][1];
            let compiledFn = null;
            if (typeof expr === 'string') {
                try {
                    // eslint-disable-next-line no-new-func
                    compiledFn = new Function('params', 'value', 'return ' + expr);
                } catch (e) {
                    compiledFn = null;
                }
            }
            result[className] = (function (fn) {
                return function (params) {
                    if (!fn) {
                        return false;
                    }
                    try {
                        return !!fn(params, params.value);
                    } catch (e) {
                        return false;
                    }
                };
            })(compiledFn);
        }
        return result;
    }

    function evalCellClassNames(value, row, field, columnClassRules, defaultClassRules) {
        const rules =
            (columnClassRules && field && columnClassRules[field]) ||
            defaultClassRules ||
            null;
        if (!rules) {
            return '';
        }
        const compiled = buildCellClassRules(rules);
        const params = { value: value, data: row, colDef: { field: field } };
        const classes = [];
        const entries = Object.entries(compiled);
        for (let i = 0; i < entries.length; i++) {
            const className = entries[i][0];
            const pred = entries[i][1];
            if (typeof pred === 'function') {
                try {
                    if (pred(params)) {
                        classes.push(className);
                    }
                } catch (e) { /* ignore */ }
            }
        }
        return classes.join(' ');
    }

    function injectExportGridStyles(styles) {
        const css = stylesObjectToCss(styles);
        if (!css) {
            return;
        }
        const id = 'vsplotter-export-grid-styles';
        let styleTag = document.getElementById(id);
        if (!styleTag) {
            styleTag = document.createElement('style');
            styleTag.id = id;
            document.head.appendChild(styleTag);
        }
        // Merge: last export grid wins on duplicate selectors (same as live dashboards).
        styleTag.textContent = (styleTag.textContent ? styleTag.textContent + '\n' : '') + css;
    }

    function mountGrid(grid) {
        const host = document.querySelector('[data-vsp-grid="' + grid.id + '"]');
        if (!host) {
            return;
        }
        const headers = grid.headers || [];
        const allRows = (grid.rows || []).slice();
        const columnClassRules = grid.columnClassRules || {};
        const defaultClassRules = grid.defaultClassRules;
        injectExportGridStyles(grid.styles);
        let sortCol = -1;
        let sortDir = 1;
        let filter = '';

        const filterInput = document.createElement('input');
        filterInput.type = 'search';
        filterInput.className = 'vsp-export-filter';
        filterInput.placeholder = 'Filter rows…';
        host.appendChild(filterInput);

        const table = document.createElement('table');
        table.className = 'vsp-export-table dash-table';
        const thead = document.createElement('thead');
        const headRow = document.createElement('tr');
        for (let c = 0; c < headers.length; c++) {
            const th = document.createElement('th');
            th.textContent = headers[c];
            th.setAttribute('data-col', String(c));
            th.addEventListener('click', function () {
                const col = Number(this.getAttribute('data-col'));
                if (sortCol === col) {
                    sortDir = -sortDir;
                } else {
                    sortCol = col;
                    sortDir = 1;
                }
                renderBody();
            });
            headRow.appendChild(th);
        }
        thead.appendChild(headRow);
        table.appendChild(thead);
        const tbody = document.createElement('tbody');
        table.appendChild(tbody);
        host.appendChild(table);

        function filteredRows() {
            const q = filter.trim().toLowerCase();
            let rows = allRows;
            if (q) {
                rows = rows.filter(function (row) {
                    for (let c = 0; c < headers.length; c++) {
                        const v = row[headers[c]];
                        if (v != null && String(v).toLowerCase().indexOf(q) >= 0) {
                            return true;
                        }
                    }
                    return false;
                });
            }
            if (sortCol >= 0) {
                const key = headers[sortCol];
                rows = rows.slice().sort(function (ra, rb) {
                    return compareValues(ra[key], rb[key]) * sortDir;
                });
            }
            return rows;
        }

        function renderBody() {
            tbody.textContent = '';
            const rows = filteredRows();
            for (let r = 0; r < rows.length; r++) {
                const tr = document.createElement('tr');
                for (let c = 0; c < headers.length; c++) {
                    const td = document.createElement('td');
                    const field = headers[c];
                    const v = rows[r][field];
                    td.textContent = v == null ? '' : String(v);
                    const cls = evalCellClassNames(
                        v,
                        rows[r],
                        field,
                        columnClassRules,
                        defaultClassRules
                    );
                    if (cls) {
                        td.className = cls;
                    }
                    tr.appendChild(td);
                }
                tbody.appendChild(tr);
            }
            const ths = headRow.querySelectorAll('th');
            for (let i = 0; i < ths.length; i++) {
                const label = headers[i] || '';
                ths[i].textContent =
                    sortCol === i ? label + (sortDir > 0 ? ' ▲' : ' ▼') : label;
            }
        }

        filterInput.addEventListener('input', function () {
            filter = filterInput.value || '';
            renderBody();
        });
        renderBody();
    }

    function mountGrids(grids) {
        for (let i = 0; i < grids.length; i++) {
            mountGrid(grids[i]);
        }
    }

    function wirePrint() {
        const btn = document.getElementById('vsp-export-print');
        if (btn) {
            btn.addEventListener('click', function () {
                window.print();
            });
        }
    }

    function boot() {
        const payload = parsePayload();
        mountPlots(payload.plots || []);
        mountGrids(payload.grids || []);
        wirePrint();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
