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
            const rect = host.getBoundingClientRect();
            if (!opts.width) {
                opts.width = Math.max(320, Math.floor(rect.width || host.clientWidth || 640));
            }
            if (!opts.height) {
                opts.height = Math.max(200, Math.floor(Number(host.getAttribute('data-height')) || 280));
            }
            // Rebuild limit corridors / annotations / sigma bands / reference lines
            // from the serialized decoration bundle (plugins cannot be serialized).
            const decorApi = typeof window !== 'undefined' ? window.VSPlotterPlotDecor : null;
            if (decorApi && p.decor) {
                opts.plugins = decorApi.buildDecorPlugins(p.decor);
            }
            try {
                // eslint-disable-next-line no-undef
                new uPlot(opts, p.data, host);
            } catch (e) {
                host.textContent = 'Plot failed to mount: ' + (e && e.message ? e.message : e);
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

    function mountGrid(grid) {
        const host = document.querySelector('[data-vsp-grid="' + grid.id + '"]');
        if (!host) {
            return;
        }
        const headers = grid.headers || [];
        const allRows = (grid.rows || []).slice();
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
                    const v = rows[r][headers[c]];
                    td.textContent = v == null ? '' : String(v);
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
