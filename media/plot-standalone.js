// uplot-example.js

// =========================================
// Globals
// =========================================

let gridInstance = null;
let gridOptions = null;
let gridData = null;
/** When set, the grid uses AG Grid infinite row model + host block fetches. */
let lazyGridConfig = null;
let _lazyGetRowsSeq = 0;
let _lazyPendingQuickFilter = '';
/** requestId → { successCallback, failCallback } for in-flight lazy block fetches. */
const _lazyGetRowsPending = new Map();
const _lazyChunkCache = new Map();
/** Defer autofit until the first lazy block arrives (placeholders have no row data). */
let _lazyAutofitPending = false;

/**
 * AG Grid's RowNodeBlockLoader only decrements activeBlockLoadsCount on
 * `loadComplete`. Purging the infinite cache while getRows is in flight
 * destroys the block (and its listeners) first, so the slot never frees and
 * later blocks stay blank. Fail in-flight callbacks while the block is still
 * alive, then purge.
 */
function failPendingLazyGridGets() {
    _lazyGetRowsPending.forEach(function (pending) {
        try {
            pending.fail();
        } catch {
            /* block already destroyed */
        }
    });
    _lazyGetRowsPending.clear();
}

function isCliChunkLazyGrid() {
    return !!(lazyGridConfig && lazyGridConfig.chunkBase);
}

const CLI_SERVE_PLOT_TITLE = 'Serve this folder with `vsplotter serve` to plot';
/** Sidecar CLI grids need vsplotter serve; stay false until GET /vsp/meta says plot. */
let cliServePlotReady = false;
let cliServePlotProbed = false;

function cliServePlotBlocked() {
    return isCliChunkLazyGrid() && !cliServePlotReady;
}

function applyCliServePlotUi() {
    const plotButton = document.getElementById('plot-button');
    const blocked = cliServePlotBlocked();
    const noSel = selectedColumns.size === 0;
    if (plotButton) {
        plotButton.disabled = noSel || blocked;
        if (blocked) {
            plotButton.title = CLI_SERVE_PLOT_TITLE;
        } else if (plotButton.title === CLI_SERVE_PLOT_TITLE) {
            plotButton.title = '';
        }
    }
    const plotMenuItem = document.getElementById('context-plot-selected');
    if (plotMenuItem) {
        if (noSel || blocked) {
            plotMenuItem.classList.add('disabled');
            plotMenuItem.title = blocked ? CLI_SERVE_PLOT_TITLE : '';
        } else {
            plotMenuItem.classList.remove('disabled');
            plotMenuItem.title = '';
        }
    }
}

function probeCliServePlot() {
    if (!isCliChunkLazyGrid() || cliServePlotProbed) {
        return;
    }
    cliServePlotProbed = true;
    cliServePlotReady = false;
    applyCliServePlotUi();
    fetch('/vsp/meta')
        .then(function (res) {
            if (!res.ok) {
                throw new Error('meta ' + res.status);
            }
            return res.json();
        })
        .then(function (meta) {
            cliServePlotReady = !!(meta && meta.plot);
            applyCliServePlotUi();
        })
        .catch(function () {
            cliServePlotReady = false;
            applyCliServePlotUi();
        });
}

const PLOT_POPUP_BLOCKED_MSG =
    'The plot opens in a new window, but the browser blocked the popup.\n\n' +
    'Allow popups for this site, then click Plot again:\n' +
    '• Chrome / Edge: address bar → blocked-popup icon → Always allow popups from this site\n' +
    '• Firefox: address bar → blocked icon → Allow popups\n' +
    '• Safari: Settings → Websites → Pop-up Windows → Allow';

function notifyPlotPopupBlocked() {
    console.warn('Popup blocked — allow popups to view the plot.');
    alert(PLOT_POPUP_BLOCKED_MSG);
}

/** Open (or reuse) the plot tab in the click turn so a later async fetch does not trip the blocker. */
function openPlotPopupWindow(statusText) {
    let w = null;
    try {
        w = window.open('about:blank', 'vsplotter-plot');
    } catch {
        w = null;
    }
    if (!w || w.closed) {
        return null;
    }
    try {
        w.document.open();
        w.document.write(
            '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Plotting…</title></head>' +
                '<body style="margin:0;background:#1e1e1e;color:#ccc;font:14px system-ui,sans-serif;padding:16px">' +
                (statusText || 'Reading plot columns…') +
                '</body></html>'
        );
        w.document.close();
    } catch {
        /* still usable if document.write is denied */
    }
    return w;
}

function plotColumnsViaCliServe(xAxisField, yAxisFields, xAxisLabel, yAxisLabels) {
    if (!cliServePlotReady) {
        alert(CLI_SERVE_PLOT_TITLE);
        return;
    }
    const plotWin = openPlotPopupWindow('Reading plot columns…');
    if (!plotWin) {
        notifyPlotPopupBlocked();
        return;
    }
    setGridLoadingStatus('Reading plot columns…');
    fetch('/vsp/plot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            x: xAxisField,
            y: yAxisFields,
            xLabel: xAxisLabel,
            yLabels: yAxisLabels
        })
    })
        .then(function (res) {
            return res.text().then(function (text) {
                let body = null;
                try {
                    body = text ? JSON.parse(text) : {};
                } catch {
                    body = { error: text ? text.slice(0, 200) : ('HTTP ' + res.status) };
                }
                if (!res.ok) {
                    if (res.status === 404) {
                        throw new Error(CLI_SERVE_PLOT_TITLE);
                    }
                    throw new Error((body && body.error) || ('Plot failed (' + res.status + ')'));
                }
                return body;
            });
        })
        .then(function (body) {
            setGridLoadingStatus('');
            if (body.omitted && body.omitted.length) {
                alert(
                    'Skipped ' + body.omitted.join(', ') +
                    ' (computed columns are not available when plotting from a chunked CLI grid).'
                );
            }
            if (!body.filteredData || !Array.isArray(body.filteredData.rowData) || !body.filteredData.rowData.length) {
                throw new Error('Plot server returned no rows');
            }
            openPlotInNewTab(xAxisField, yAxisFields, xAxisLabel, yAxisLabels, body.filteredData, plotWin);
        })
        .catch(function (err) {
            setGridLoadingStatus('');
            try {
                plotWin.close();
            } catch {
                /* ignore */
            }
            alert(err && err.message ? err.message : String(err));
        });
}

function configureLazyRowSearchInput() {
    const input = document.getElementById('row-search');
    if (!input) {
        return;
    }
    if (isCliChunkLazyGrid()) {
        input.disabled = true;
        input.value = '';
        input.placeholder = 'Filter rows (unavailable)';
        input.title = 'Row filter is not available for chunked CLI grids (file-order slices only).';
        return;
    }
    input.disabled = false;
    input.placeholder = 'Filter rows...';
    input.title = lazyGridConfig
        ? 'Filter rows across the file (host-side scan)'
        : '';
}

function fetchLazyGridChunkRange(startRow, endRow) {
    const chunkSize = lazyGridConfig.chunkSize;
    const base = lazyGridConfig.chunkBase;
    const first = Math.floor(startRow / chunkSize);
    const last = Math.floor(Math.max(startRow, endRow - 1) / chunkSize);
    const jobs = [];
    for (let c = first; c <= last; c++) {
        if (_lazyChunkCache.has(c)) {
            jobs.push(Promise.resolve(_lazyChunkCache.get(c)));
        } else {
            const name = String(c).padStart(4, '0') + '.json';
            jobs.push(
                fetch(base + name)
                    .then(function (res) {
                        if (!res.ok) {
                            throw new Error('chunk ' + name);
                        }
                        return res.json();
                    })
                    .then(function (rows) {
                        _lazyChunkCache.set(c, rows);
                        return rows;
                    })
            );
        }
    }
    return Promise.all(jobs).then(function (chunks) {
        const out = [];
        for (let c = first; c <= last; c++) {
            const rows = chunks[c - first] || [];
            const chunkStart = c * chunkSize;
            const from = Math.max(0, startRow - chunkStart);
            const to = Math.min(rows.length, endRow - chunkStart);
            for (let i = from; i < to; i++) {
                out.push(rows[i]);
            }
        }
        return out;
    });
}
let selectedColumns = new Set();
let enableColumnQuickFilter = false;
let enableAutofitOnLoad = true;
let rowFilterText = '';
let columnFilterText = '';
let visibleColumns = null;
let includeHiddenColumns = false;
let columnFilters = null;
let contextMenuColumn = null; // Track which column was right-clicked
/** Last non-Shift column header click; used for Shift+click range selection. */
let columnSelectionAnchorColId = null;
/**
 * AG Grid's default header wires `click: () => dispatchColumnMouseEvent("columnHeaderClicked", column)`
 * without forwarding the MouseEvent, so `onColumnHeaderClicked` params never include `event` / shiftKey.
 * We record modifiers from a capture-phase listener on the grid container instead.
 */
let lastAgGridHeaderClickShiftKey = false;
let availableCellClasses = {}; // Cache of available cell classes with their styles
let _pendingGridInit = null; // Accumulator for chunked grid data loading

// Debounce timers for filter inputs
let _rowFilterTimer = null;
let _columnFilterTimer = null;
let _rulesPreviewTimer = null;
const FILTER_DEBOUNCE_MS = 200;
const RULES_PREVIEW_DEBOUNCE_MS = 300;

/**
 * Read a grid cell in a valueGetter expression. CSV fields use `params.data`
 * (cheaper); computed columns must use `params.getValue` because `params.data`
 * only holds the original row.
 */
function gridValueReadExpr(columnId, knownComputedFields) {
    if (knownComputedFields && knownComputedFields.has(columnId)) {
        return 'params.getValue(' + JSON.stringify(columnId) + ')';
    }
    return 'params.data[' + JSON.stringify(columnId) + ']';
}

/**
 * Read a cell on an arbitrary row node inside a valueGetter string.
 * AG Grid 33 removed `api.getValue(col, node)`; use `getCellValue({ rowNode, colKey })`.
 */
function gridCellValueOnNodeExpr(columnId, nodeExpr, knownComputedFields) {
    if (knownComputedFields && knownComputedFields.has(columnId)) {
        return (
            'params.api.getCellValue({ rowNode: ' +
            nodeExpr +
            ', colKey: ' +
            JSON.stringify(columnId) +
            ' })'
        );
    }
    return nodeExpr + '.data[' + JSON.stringify(columnId) + ']';
}

/**
 * Value-getter expression (for use as `return <expr>`) for delta vs previous displayed row.
 * Plot “delta” uses file order; grid uses AG Grid display order after sort/filter.
 * First displayed row returns 0 (synthetic anchor) so plot-from-grid matches plot Y delta and avoids a null leading point.
 * Computed sources use `getCellValue` / `params.getValue` because `node.data` has no derived values.
 */
function makeDisplayedRowDeltaValueGetterExpression(columnId, knownComputedFields) {
    const f = JSON.stringify(columnId);
    const computed = !!(knownComputedFields && knownComputedFields.has(columnId));
    const aExpr = gridCellValueOnNodeExpr(columnId, 'prevRow', knownComputedFields);
    const bExpr = computed ? 'params.getValue(' + f + ')' : 'params.data[' + f + ']';
    return (
        '(() => { const i = params.node.rowIndex; if (i == null) return null; if (i < 1) return 0; ' +
        'const prevRow = params.api.getDisplayedRowAtIndex(i - 1); if (!prevRow || !prevRow.data) return null; ' +
        'const a = ' +
        aExpr +
        ', b = ' +
        bExpr +
        '; ' +
        'if (a == null || b == null) return null; ' +
        'const na = Number(a), nb = Number(b); return (isNaN(na) || isNaN(nb)) ? null : nb - na; })()'
    );
}

/** Per-row unary on the source column (CSV: `params.data`; computed: `params.getValue`). */
function makeUnaryColumnValueGetterExpression(columnId, op, knownComputedFields) {
    const bodies = {
        log: 'return n > 0 ? Math.log(n) : null;',
        log10: 'return n > 0 ? Math.log10(n) : null;',
        log1p: 'return n > -1 ? Math.log1p(n) : null;',
        sqrt: 'return n >= 0 ? Math.sqrt(n) : null;',
        abs: 'return Math.abs(n);',
        exp: 'return Math.exp(n);',
        sin: 'return Math.sin(n);',
        cos: 'return Math.cos(n);',
        tan: 'return Math.tan(n);'
    };
    const body = bodies[op];
    if (!body) {
        return '';
    }
    return (
        '(() => { const v = ' +
        gridValueReadExpr(columnId, knownComputedFields) +
        '; if (v == null) return null; const n = Number(v); ' +
        'if (isNaN(n) || !isFinite(n)) return null; ' +
        body +
        ' })()'
    );
}

/**
 * Constant column from aggregate over filtered rows (matches sort/filter visibility via forEachNodeAfterFilter).
 */
function makeAggregateColumnValueGetterExpression(columnId, agg, knownComputedFields) {
    const f = JSON.stringify(columnId);
    const computed = knownComputedFields && knownComputedFields.has(columnId);
    const readV = computed
        ? 'api.getCellValue({ rowNode: node, colKey: field })'
        : 'node.data[field]';
    const collect =
        'const api = params.api; if (!api) return null; const field = ' +
        f +
        '; const vals = []; ' +
        'api.forEachNodeAfterFilter(function(node) { ' +
        'if (!node || node.data == null) return; const v = ' +
        readV +
        '; ' +
        'if (v == null) return; const n = Number(v); if (!isNaN(n) && isFinite(n)) vals.push(n); }); ' +
        'const k = vals.length; if (k === 0) return null; ';
    if (agg === 'min') {
        return '(() => { ' + collect + 'return Math.min.apply(null, vals); })()';
    }
    if (agg === 'max') {
        return '(() => { ' + collect + 'return Math.max.apply(null, vals); })()';
    }
    if (agg === 'mean') {
        return (
            '(() => { ' +
            collect +
            'let s = 0; for (let i = 0; i < k; i++) s += vals[i]; return s / k; })()'
        );
    }
    if (agg === 'std') {
        return (
            '(() => { ' +
            collect +
            'let s = 0; for (let i = 0; i < k; i++) s += vals[i]; const mu = s / k; let q = 0; ' +
            'for (let j = 0; j < k; j++) { const d = vals[j] - mu; q += d * d; } return Math.sqrt(q / k); })()'
        );
    }
    return '';
}

/** Preset ids (excluding none/custom) for column editor + context menu — from VsplotterComputedPresets when loaded. */
const GRID_FORMULA_PRESET_ORDER =
    typeof VsplotterComputedPresets !== 'undefined' &&
    Array.isArray(VsplotterComputedPresets.BUILTIN_TRANSFORM_ORDER)
        ? VsplotterComputedPresets.BUILTIN_TRANSFORM_ORDER.slice()
        : [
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

function getGridFormulaPresetExpression(presetId, columnId, knownComputedFields) {
    if (presetId === 'delta' || presetId === 'diff') {
        return makeDisplayedRowDeltaValueGetterExpression(columnId, knownComputedFields);
    }
    if (
        presetId === 'log' ||
        presetId === 'log10' ||
        presetId === 'log1p' ||
        presetId === 'sqrt' ||
        presetId === 'abs' ||
        presetId === 'exp' ||
        presetId === 'sin' ||
        presetId === 'cos' ||
        presetId === 'tan'
    ) {
        return makeUnaryColumnValueGetterExpression(columnId, presetId, knownComputedFields);
    }
    if (presetId === 'min' || presetId === 'max' || presetId === 'mean' || presetId === 'std') {
        return makeAggregateColumnValueGetterExpression(columnId, presetId, knownComputedFields);
    }
    return '';
}

function normalizeGetterExpr(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
}

function detectGridFormulaPreset(columnId, currentExpr) {
    const norm = normalizeGetterExpr(currentExpr);
    if (!norm) {
        return 'none';
    }
    const knownComputed = collectGridComputedFieldSet(
        gridOptions && gridOptions.columnDefs,
        columnId
    );
    for (let i = 0; i < GRID_FORMULA_PRESET_ORDER.length; i++) {
        const id = GRID_FORMULA_PRESET_ORDER[i];
        const asCsv = normalizeGetterExpr(getGridFormulaPresetExpression(id, columnId));
        const asComputed = normalizeGetterExpr(
            getGridFormulaPresetExpression(id, columnId, knownComputed)
        );
        if (norm === asCsv || norm === asComputed) {
            return id;
        }
    }
    return 'custom';
}

function onColumnFormulaPresetChange() {
    const preset = document.getElementById('col-formula-preset');
    const ta = document.getElementById('col-value-getter');
    if (!preset || !ta || !contextMenuColumn || !gridOptions || !gridOptions.columnDefs) {
        return;
    }
    const colDef = findGridColDefByMenuId(contextMenuColumn);
    const colId = colDef ? (colDef.colId || colDef.field) : contextMenuColumn;
    if (preset.value === 'none') {
        ta.value = '';
    } else if (preset.value === 'custom') {
        return;
    } else {
        // In-place preset on a copy must transform the source column's visible
        // values, not this column's own field (that would read empty / recurse).
        const exprSource = colDef && colDef._copySourceColId ? colDef._copySourceColId : colId;
        const knownComputed = collectGridComputedFieldSet(gridOptions.columnDefs, colId);
        if (colDef && colDef._copySourceColId) {
            knownComputed.add(colDef._copySourceColId);
        }
        const expr = getGridFormulaPresetExpression(preset.value, exprSource, knownComputed);
        if (expr) {
            ta.value = expr;
        }
    }
}

/**
 * Insert a new column immediately after the context column: `nameBase_presetId`
 * (e.g. `Temp_log`). Formulas read `params.data` for CSV sources and
 * `params.getValue` when the source column is itself computed.
 */
function applyGridTransformPresetAsNewColumn(presetId) {
    if (!contextMenuColumn || !gridOptions?.columnDefs || !gridInstance) {
        return;
    }
    const colDef = findGridColDefByMenuId(contextMenuColumn);
    if (!colDef) {
        return;
    }
    // Prefer colId so a copied column (Temp_view1) is not confused with its source field.
    const sourceDataKey = colDef.colId || colDef.field || contextMenuColumn;
    const nameBase = String(sourceDataKey);
    const knownComputed = collectGridComputedFieldSet(gridOptions.columnDefs);
    if (colDefValueGetterExpr(colDef) || (colDef.colId && colDef.field && colDef.colId !== colDef.field)) {
        knownComputed.add(sourceDataKey);
    }
    const expr = getGridFormulaPresetExpression(presetId, sourceDataKey, knownComputed);
    if (!expr) {
        return;
    }
    let newField = `${nameBase}_${presetId}`;
    let n = 2;
    const idTaken = (id) =>
        gridOptions.columnDefs.some((c) => c.field === id || (c.colId || c.field) === id);
    while (idTaken(newField)) {
        newField = `${nameBase}_${presetId}_${n}`;
        n++;
    }
    let valueGetter;
    try {
        valueGetter = compileGridValueGetterFn(expr);
    } catch (e) {
        console.error('Formula preset compile failed:', presetId, e);
        return;
    }
    const defaults = gridOptions.defaultColDef || {};
    const newColDef = {
        field: newField,
        colId: newField,
        headerName: newField,
        sortable: defaults.sortable !== undefined ? defaults.sortable : false,
        editable: defaults.editable !== undefined ? defaults.editable : false,
        resizable: defaults.resizable !== undefined ? defaults.resizable : true,
        _valueGetterString: expr,
        valueGetter
    };
    if (colDef.cellDataType !== null) {
        newColDef.cellDataType = colDef.cellDataType;
    }
    if (!insertGridColDefLeafAfterSibling(gridOptions.columnDefs, contextMenuColumn, newColDef)) {
        return;
    }
    gridInstance.setGridOption('columnDefs', gridOptions.columnDefs.slice());
    createSidebarControls(gridOptions.columnDefs);
    selectedColumns.add(newField);
    updateColumnSelectionUI();
    togglePlotButton();
}

function applyDeltaToContextColumn() {
    applyGridTransformPresetAsNewColumn('delta');
}

// =========================================
// Statistics Panel
// =========================================

function toggleStatsPanel() {
    const content = document.getElementById('stats-content');
    const icon = document.getElementById('stats-toggle-icon');
    if (content.style.display === 'none') {
        content.style.display = 'block';
        icon.textContent = '▼';
    } else {
        content.style.display = 'none';
        icon.textContent = '▶';
    }
}

function renderStatistics(statistics) {
    const panel = document.getElementById('stats-panel');
    const tbody = document.getElementById('stats-body');
    if (!panel || !tbody) { return; }

    const isEmpty =
        !statistics ||
        (Array.isArray(statistics) && statistics.length === 0) ||
        (typeof statistics === 'object' && !Array.isArray(statistics) && Object.keys(statistics).length === 0);
    if (isEmpty) {
        tbody.innerHTML = '';
        panel.style.display = 'none';
        return;
    }

    panel.style.display = 'block';
    tbody.innerHTML = '';

    const fmt = (v) => {
        if (v === undefined || v === null) { return '-'; }
        if (typeof v === 'number') {
            if (Number.isInteger(v)) {
                return v.toLocaleString();
            }
            return v.toFixed(4);
        }
        return String(v);
    };

    /** @type {{ label: string, field?: string, stats: object }[]} */
    let rows;
    if (Array.isArray(statistics)) {
        rows = statistics.map((r) => ({ label: r.label, field: r.field, stats: r.stats }));
    } else {
        rows = Object.entries(statistics).map(([field, stat]) => ({ label: field, field, stats: stat }));
    }

    const appendTd = (tr, text, alignRight, color) => {
        const td = document.createElement('td');
        td.style.padding = '2px 6px';
        if (alignRight) { td.style.textAlign = 'right'; }
        td.style.color = color || '#aaa';
        td.textContent = text;
        tr.appendChild(td);
    };

    for (const { label, field, stats: stat } of rows) {
        const row = document.createElement('tr');
        row.style.borderBottom = '1px solid rgba(255,255,255,0.05)';
        const td0 = document.createElement('td');
        td0.style.padding = '2px 6px';
        td0.style.color = '#ccc';
        td0.textContent = label;
        if (field && field !== label) {
            td0.title = field;
        }
        row.appendChild(td0);
        appendTd(row, fmt(stat.count), true, '#aaa');
        appendTd(row, fmt(stat.nullCount), true, stat.nullCount > 0 ? '#f48771' : '#aaa');
        appendTd(row, fmt(stat.min), true, '#aaa');
        appendTd(row, fmt(stat.max), true, '#aaa');
        appendTd(row, fmt(stat.mean), true, '#aaa');
        appendTd(row, fmt(stat.median), true, '#aaa');
        appendTd(row, fmt(stat.stdDev), true, '#aaa');
        tbody.appendChild(row);
    }
}

// =========================================
// Constants
// =========================================

// Default colors for series
const DEFAULT_COLORS = [
    ['Blue', 'rgba(0, 0, 255, 0.2)'],
    ['Red', 'rgba(255, 0, 0, 0.2)'],
    ['Green', 'rgba(0, 128, 0, 0.2)'],
    ['Purple', 'rgba(128, 0, 128, 0.2)'],
    ['Orange', 'rgba(255, 165, 0, 0.2)'],
    ['Maroon', 'rgba(128, 0, 0, 0.2)'],
    ['Aqua', 'rgba(0, 255, 255, 0.2)'],
    ['Lime', 'rgba(0, 255, 0, 0.2)'],
    ['White', 'rgba(255, 255, 255, 0.2)'],
    ['Olive', 'rgba(128, 128, 0, 0.2)'],
    ['Fuchsia', 'rgba(255, 0, 255, 0.2)'],
    ['Navy', 'rgba(0, 0, 128, 0.2)'],
    ['Silver', 'rgba(192, 192, 192, 0.2)'],
    ['Teal', 'rgba(0, 128, 128, 0.2)'],
    ['Yellow', 'rgba(255, 255, 0, 0.2)'],
    ['Cyan', 'rgba(0, 255, 255, 0.2)'],
    ['Magenta', 'rgba(255, 0, 255, 0.2)'],
    ['Indigo', 'rgba(75, 0, 130, 0.2)'],
    ['Turquoise', 'rgba(64, 224, 208, 0.2)'],
    ['Violet', 'rgba(238, 130, 238, 0.2)']
];

// Default styles for AG Grid cell classes
const DEFAULT_GRID_STYLES = {
    // Semantic class names
    'cell-pass': { 'backgroundColor': 'green', 'fontWeight': 'bold', 'color': 'white' },
    'cell-fail': { 'backgroundColor': 'darkred', 'fontWeight': 'bold', 'color': 'white' },
    'cell-ok': { 'backgroundColor': 'lightgreen', 'fontWeight': 'bold', 'color': 'black' },
    'cell-warning': { 'backgroundColor': 'yellow', 'fontWeight': 'bold', 'color': 'black', 'fontStyle': 'italic' },
    'cell-error': { 'backgroundColor': 'coral', 'fontWeight': 'bold', 'color': 'black' },
    'cell-info': { 'backgroundColor': 'blue', 'fontWeight': 'bold', 'color': 'white' },
    'cell-special': { 'backgroundColor': 'purple', 'fontWeight': 'bold', 'color': 'white' },
    
    // Color-based aliases and additional colors
    'cell-green': { 'backgroundColor': '#0e7d20', 'fontWeight': 'bold', 'color': 'white' },
    'cell-lightgreen': { 'backgroundColor': '#4ec9b0', 'color': '#1e1e1e', 'fontWeight': 'bold' },
    'cell-red': { 'backgroundColor': '#f14c4c', 'fontWeight': 'bold', 'color': 'white' },
    'cell-darkred': { 'backgroundColor': '#8B0000', 'fontWeight': 'bold', 'color': 'white' },
    'cell-blue': { 'backgroundColor': '#0e639c', 'fontWeight': 'bold', 'color': 'white' },
    'cell-lightblue': { 'backgroundColor': '#4FC1FF', 'color': '#1e1e1e', 'fontWeight': 'bold' },
    'cell-yellow': { 'backgroundColor': '#dcdcaa', 'fontWeight': 'bold', 'color': '#1e1e1e' },
    'cell-orange': { 'backgroundColor': '#ce9178', 'fontWeight': 'bold', 'color': '#1e1e1e' },
    'cell-purple': { 'backgroundColor': '#c586c0', 'fontWeight': 'bold', 'color': 'white' },
    'cell-pink': { 'backgroundColor': '#d16d9e', 'fontWeight': 'bold', 'color': 'white' },
    'cell-cyan': { 'backgroundColor': '#11a8cd', 'fontWeight': 'bold', 'color': 'white' },
    'cell-gray': { 'backgroundColor': '#6e6e6e', 'fontWeight': 'bold', 'color': 'white' },
    'cell-lightgray': { 'backgroundColor': '#9d9d9d', 'color': '#1e1e1e', 'fontWeight': 'bold' }
};

/**
 * Default AG Grid options.
 * 
 * Column types are automatically inferred from the first data row.
 * By default, numeric columns are converted to numbers during parsing for grids.
 * 
 * To override column types, use columnDefs in your settings:
 * 
 * Example:
 * {
 *   columnDefs: [
 *     { field: 'id', cellDataType: 'number' },      // Force numeric
 *     { field: 'code', cellDataType: 'text' }       // Force text
 *   ]
 * }
 */
const DEFAULT_USER_GRID_OPTIONS = {
    defaultColDef: {
        width: 125,
        sortable: false,
        resizable: true,
        filter: true,
        editable: false,
    },
    domLayout: 'normal',
    enableCellTextSelection: false,
    rowBuffer: 20,
    pagination: false,
    paginationPageSize: 100000,
    suppressAnimationFrame: true,
    suppressColumnMoveAnimation: true,
    suppressCellFocus: true,
    suppressColumnVirtualisation: false,
    suppressRowTransform: true,
    suppressRowVirtualisation: false
};

/**
 * Default Grid User Options (matches VS Code extension defaults)
 */
const DEFAULT_GRID_USER_OPTIONS = {
    enableColumnQuickFilter: false,
    enableAutofitOnLoad: true,
    rowFilterText: '',
    columnFilterText: '',
    columnFilterRegex: true,
    columnFilterCaseSensitive: false,
    columnFilterWholeWord: false,
    visibleColumns: undefined,
    includeHiddenColumns: false,
    columnFilters: undefined,
    styles: DEFAULT_GRID_STYLES
};

const ROW_NUM_NAME = '<Row>';

// =========================================
// Functions
// =========================================

function isVsCodeEnvironment() {
    return typeof acquireVsCodeApi === 'function';
}

// Helper to get value from a column (handles both data and computed columns)
function getColumnValue(columnId, node) {
    const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === columnId);
    if (colDef && colDef.valueGetter) {
        // Call valueGetter for computed columns. Supply getValue so chained
        // formulas (second delta, etc.) can resolve other computed columns.
        return colDef.valueGetter({
            data: node.data,
            node: node,
            colDef: colDef,
            api: gridInstance,
            columnApi: gridInstance,
            getValue: function (field) {
                return getColumnValue(field, node);
            }
        });
    }
    // For regular data columns, use the field name
    const field = colDef ? colDef.field : columnId;
    return node.data ? node.data[field] : undefined;
}

/** Resolve PlotSettings field/col id to AG Grid colId||field for valueGetter lookup. */
function resolveGridColumnPickerId(fieldOrId) {
    const flat = flattenGridColumnDefs(gridOptions?.columnDefs);
    const colDef = flat.find(
        c => c.field === fieldOrId || (c.colId || c.field) === fieldOrId
    );
    return colDef ? (colDef.colId || colDef.field) : fieldOrId;
}

function getFieldNameFromIdentifier(identifier) {
    const flat = flattenGridColumnDefs(gridOptions?.columnDefs);
    const colDef = flat.find(c => (c.colId || c.field) === identifier);
    return colDef ? colDef.field : identifier;
}

function getDisplayNameFromIdentifier(identifier) {
    const flat = flattenGridColumnDefs(gridOptions?.columnDefs);
    const colDef = flat.find(c => (c.colId || c.field) === identifier);
    return colDef ? headerNameOrFieldFromColDef(colDef, colDef.field != null ? String(colDef.field) : identifier) : identifier;
}

/**
 * Extract column names a computed `valueGetter` string references via
 * `data["X"]` / `params.data['X']` / `getValue("X")` / `params.getValue('X')`.
 * Only identifier-shaped names (letter/underscore, then letters/digits/underscore)
 * are kept so string-literal fragments like `+k+` are not treated as refs.
 * @param {string} expr
 * @returns {string[]}
 */
function extractValueGetterColumnRefs(expr) {
    if (typeof expr !== 'string' || !expr) {
        return [];
    }
    const refs = new Set();
    const ident = /^[A-Za-z_][A-Za-z0-9_]*$/;
    const patterns = [
        /data\s*\[\s*["']([^"']+)["']\s*\]/g,
        /getValue\s*\(\s*["']([^"']+)["']\s*\)/g,
        /colKey:\s*["']([^"']+)["']/g
    ];
    for (const re of patterns) {
        let m;
        while ((m = re.exec(expr)) !== null) {
            const name = m[1];
            if (name && ident.test(name)) {
                refs.add(name);
            }
        }
    }
    return Array.from(refs);
}

function colDefValueGetterExpr(colDef) {
    if (!colDef) {
        return undefined;
    }
    if (colDef._valueGetterString) {
        return colDef._valueGetterString;
    }
    if (typeof colDef.valueGetter === 'string' && colDef.valueGetter) {
        return colDef.valueGetter;
    }
    return undefined;
}

/**
 * Field names of computed columns (`_valueGetterString` or string `valueGetter`).
 * @param {object[]|undefined} defs
 * @param {string} [excludeField]
 * @returns {Set<string>}
 */
function collectGridComputedFieldSet(defs, excludeField) {
    const s = new Set();
    const flat = flattenGridColumnDefs(defs);
    for (let i = 0; i < flat.length; i++) {
        const c = flat[i];
        if (!c || !colDefValueGetterExpr(c)) {
            continue;
        }
        const field = c.field;
        const colId = c.colId || c.field;
        if (excludeField && (field === excludeField || colId === excludeField)) {
            continue;
        }
        if (field) {
            s.add(field);
        }
        if (colId) {
            s.add(colId);
        }
    }
    return s;
}

/**
 * Rewrite legacy `params.data["ComputedField"]` (and `data["…"]`) to
 * `params.getValue("ComputedField")` when that field is a computed column.
 * @param {string} expr
 * @param {Set<string>} computedFields
 * @returns {string}
 */
function rewriteLegacyComputedDataReads(expr, computedFields) {
    if (typeof expr !== 'string' || !expr || !computedFields || computedFields.size === 0) {
        return expr;
    }
    return expr.replace(
        /(?:params\.)?data\s*\[\s*(["'])([^"']+)\1\s*\]/g,
        function (match, _q, name) {
            if (computedFields.has(name)) {
                return 'params.getValue(' + JSON.stringify(name) + ')';
            }
            return match;
        }
    );
}

/**
 * AG Grid 33 removed `api.getValue(col, node)`. Rewrite saved getters that still
 * use it so a second delta (or min/max/mean/std of a computed column) keeps working.
 */
function rewriteRemovedGridApiGetValue(expr) {
    if (typeof expr !== 'string' || !expr || expr.indexOf('getValue') === -1) {
        return expr;
    }
    return expr.replace(
        /((?:params\.)?api)\.getValue\s*\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)/g,
        function (_, apiExpr, col, node) {
            return (
                apiExpr +
                '.getCellValue({ rowNode: ' +
                node.trim() +
                ', colKey: ' +
                col.trim() +
                ' })'
            );
        }
    );
}

/**
 * Compile a grid valueGetter body. Returns null when AG Grid has no row data yet
 * (infinite-model placeholders / pinned nodes) so `params.data["…"]` cannot throw.
 */
function compileGridValueGetterFn(expr) {
    const inner = new Function('params', 'return ' + expr);
    return function safeGridValueGetter(params) {
        if (!params || params.data == null) {
            return null;
        }
        return inner(params);
    };
}

function compileGridValueGetter(colDef, computedFields) {
    const getterStr = colDefValueGetterExpr(colDef);
    if (!getterStr) {
        return;
    }
    const rewritten = rewriteRemovedGridApiGetValue(
        rewriteLegacyComputedDataReads(getterStr, computedFields)
    );
    colDef._valueGetterString = rewritten;
    try {
        colDef.valueGetter = compileGridValueGetterFn(rewritten);
    } catch (e) {
        console.error('Invalid valueGetter for', colDef.field, ':', e);
    }
}

function warnGridComputedColumnCycles(computedRefMap) {
    if (!computedRefMap || computedRefMap.size === 0) {
        return;
    }
    const seenPairs = new Set();
    computedRefMap.forEach(function (refs, field) {
        if (!refs || !refs.length) {
            return;
        }
        for (let i = 0; i < refs.length; i++) {
            const r = refs[i];
            if (r === field) {
                continue;
            }
            const otherRefs = computedRefMap.get(r);
            if (!otherRefs || otherRefs.indexOf(field) === -1) {
                continue;
            }
            const pair = field < r ? field + '\0' + r : r + '\0' + field;
            if (seenPairs.has(pair)) {
                continue;
            }
            seenPairs.add(pair);
            console.warn(
                'VSPlotter: computed columns "' +
                    field +
                    '" and "' +
                    r +
                    '" form a cycle; keeping both.'
            );
        }
    });
}

/**
 * Whether a preset column def belongs to the file currently loaded in the grid.
 * A plain field must exist in the data headers (phantom data columns are dropped).
 * A computed (valueGetter) column is kept: unknown refs and simple cycles warn
 * rather than silently dropping the column (fail open). Known names are CSV
 * headers union other computed fields being merged, so chained formulas survive.
 * @param {object} colDef
 * @param {Set<string>} headerSet
 * @param {Set<string>} [computedFields]
 * @returns {boolean}
 */
function gridPresetColumnAppliesToFile(colDef, headerSet, computedFields) {
    if (!colDef || !colDef.field) {
        return false;
    }
    const getterExpr = colDefValueGetterExpr(colDef);
    if (headerSet.has(colDef.field)) {
        return true;
    }
    if (!getterExpr) {
        // Plain field not in headers and not computed: phantom data column.
        return false;
    }
    const known = new Set(headerSet);
    if (computedFields) {
        computedFields.forEach(function (name) {
            known.add(name);
        });
    }
    const refs = extractValueGetterColumnRefs(getterExpr);
    const unknown = [];
    for (let i = 0; i < refs.length; i++) {
        if (!known.has(refs[i])) {
            unknown.push(refs[i]);
        }
    }
    if (unknown.length) {
        console.warn(
            'VSPlotter: computed column "' +
                colDef.field +
                '" references unknown column(s) ' +
                unknown.map(function (n) { return '"' + n + '"'; }).join(', ') +
                '; keeping it.'
        );
    }
    if (refs.indexOf(colDef.field) !== -1) {
        console.warn(
            'VSPlotter: computed column "' + colDef.field + '" references itself (cycle); keeping it.'
        );
    }
    return true;
}

/**
 * Flatten columnDefs including nested column groups (AG Grid `children`).
 * @param {object[]|undefined} defs
 * @returns {object[]}
 */
function flattenGridColumnDefs(defs) {
    const out = [];
    if (!defs || !Array.isArray(defs)) {
        return out;
    }
    for (let i = 0; i < defs.length; i++) {
        const d = defs[i];
        if (!d) {
            continue;
        }
        out.push(d);
        if (d.children && Array.isArray(d.children)) {
            out.push.apply(out, flattenGridColumnDefs(d.children));
        }
    }
    return out;
}

/**
 * Find a leaf column def by AG Grid col-id (header/cell `col-id` or sidebar id).
 * @param {string|null|undefined} columnId
 * @returns {object|null}
 */
function findGridColDefByMenuId(columnId) {
    if (!columnId || !gridOptions?.columnDefs) {
        return null;
    }
    const flat = flattenGridColumnDefs(gridOptions.columnDefs);
    return flat.find((c) => (c.colId || c.field) === columnId) || null;
}

function isGridColumnDeletable(colDef) {
    return !!(colDef && (colDef.colId || colDef._valueGetterString));
}

/** Selected plot columns in left-to-right display order (visible columns only). */
function getSelectedColumnIdsInDisplayOrder() {
    if (!gridInstance || typeof gridInstance.getAllDisplayedColumns !== 'function') {
        return [];
    }
    const out = [];
    const displayed = gridInstance.getAllDisplayedColumns();
    for (let i = 0; i < displayed.length; i++) {
        const id = displayed[i].getColId();
        if (selectedColumns.has(id)) {
            out.push(id);
        }
    }
    return out;
}

function getDeletableSelectedColumnIdsInDisplayOrder() {
    return getSelectedColumnIdsInDisplayOrder().filter((id) =>
        isGridColumnDeletable(findGridColDefByMenuId(id))
    );
}

/**
 * Remove a leaf column from a columnDefs tree (supports nested `children` groups).
 * @param {object[]} defs
 * @param {string} key
 * @returns {boolean}
 */
function removeGridColDefLeafByKey(defs, key) {
    if (!defs || !Array.isArray(defs)) {
        return false;
    }
    for (let i = 0; i < defs.length; i++) {
        const c = defs[i];
        const hasChildren = c.children && Array.isArray(c.children) && c.children.length > 0;
        if (hasChildren) {
            if (removeGridColDefLeafByKey(c.children, key)) {
                return true;
            }
        } else if ((c.colId || c.field) === key) {
            defs.splice(i, 1);
            return true;
        }
    }
    return false;
}

/**
 * Insert a leaf col def immediately after the leaf whose colId/field matches sourceId (nested groups ok).
 * @returns {boolean}
 */
function insertGridColDefLeafAfterSibling(defs, sourceId, newColDef) {
    if (!defs || !Array.isArray(defs)) {
        return false;
    }
    for (let i = 0; i < defs.length; i++) {
        const c = defs[i];
        const hasChildren = c.children && Array.isArray(c.children) && c.children.length > 0;
        if (hasChildren) {
            if (insertGridColDefLeafAfterSibling(c.children, sourceId, newColDef)) {
                return true;
            }
        } else if ((c.colId || c.field) === sourceId) {
            defs.splice(i + 1, 0, newColDef);
            return true;
        }
    }
    return false;
}

/**
 * Prefer saved `headerName` from original grid columnDefs (getColDef() may omit it after merges).
 */
function findGridSourceColDef(colId, apiColDef) {
    const flat = flattenGridColumnDefs(gridOptions?.columnDefs);
    const byId = flat.find(c => (c.colId || c.field) === colId);
    if (byId) {
        return byId;
    }
    if (apiColDef && apiColDef.field != null && String(apiColDef.field).length > 0) {
        return flat.find(c => c.field === apiColDef.field) || null;
    }
    return null;
}

function headerNameOrFieldFromColDef(c, fallbackField) {
    if (!c) {
        return fallbackField;
    }
    const hn = c.headerName;
    if (hn !== undefined && hn !== null && typeof hn !== 'function') {
        const s = String(hn);
        if (s.trim().length > 0) {
            return s;
        }
    }
    const f =
        c.field !== undefined && c.field !== null && String(c.field).length > 0
            ? String(c.field)
            : fallbackField;
    return f;
}

/**
 * Displayed columns for chart Settings (field = row key in extracted plot data).
 * @returns {{ id: string, field: string, label: string }[]}
 */
function getGridChartContextColumns() {
    if (!gridInstance || !gridOptions?.columnDefs) {
        return [];
    }
    const displayed = gridInstance.getAllDisplayedColumns();
    const out = [];
    for (let i = 0; i < displayed.length; i++) {
        const col = displayed[i];
        const colId = col.getColId();
        const def = col.getColDef();
        const source = findGridSourceColDef(colId, def) || def;
        const field =
            source.field !== undefined && source.field !== null && String(source.field).length > 0
                ? String(source.field)
                : colId;
        const label = headerNameOrFieldFromColDef(source, field);
        out.push({ id: colId, field, label });
    }
    return out;
}

/** Sort + quick-filter state for host-side lazy plot-from-grid. */
function getLazyGridViewState() {
    let sortModel = [];
    if (gridInstance && typeof gridInstance.getColumnState === 'function') {
        sortModel = (gridInstance.getColumnState() || [])
            .filter(function (s) { return s && s.sort; })
            .map(function (s) { return { colId: s.colId, sort: s.sort }; });
    }
    return {
        sortModel: sortModel,
        quickFilterText: _lazyPendingQuickFilter || ''
    };
}

/** Row count that prefers columnar `cols` when `rowData` is an empty lazy shell. */
function gridPlotRowCount(data) {
    if (!data) {
        return 0;
    }
    if (data.rowData && data.rowData.length > 0) {
        return data.rowData.length;
    }
    if (data.cols) {
        const headers = data.headers && data.headers.length ? data.headers : Object.keys(data.cols);
        for (let i = 0; i < headers.length; i++) {
            const col = data.cols[headers[i]];
            if (col && col.length) {
                return col.length;
            }
        }
    }
    return 0;
}

function isInfiniteOrLazyGrid() {
    return !!(lazyGridConfig || (gridOptions && gridOptions.rowModelType === 'infinite'));
}

/**
 * Snapshot x + y columns after grid filters and sort (same shape as plotFromGrid filteredData).
 * @param {string} xKey - PlotSettings x
 * @param {string[]} yKeys - PlotSettings y
 * @returns {{ filteredData?: object, error?: string }}
 */
function buildFilteredPlotFileDataForFields(xKey, yKeys) {
    if (!gridInstance || !gridOptions?.columnDefs) {
        return { error: 'Grid not ready' };
    }
    if (!xKey || !Array.isArray(yKeys)) {
        return { error: 'Invalid x or y columns' };
    }
    const xAxisColumn = resolveGridColumnPickerId(xKey);
    const selectedColumnIds = yKeys.map(k => resolveGridColumnPickerId(k));
    const xAxisField = getFieldNameFromIdentifier(xAxisColumn);
    const yAxisFields = selectedColumnIds.map(id => getFieldNameFromIdentifier(id));
    const columnsToExtract = [xAxisField, ...yAxisFields];
    const filteredData = [];
    gridInstance.forEachNodeAfterFilterAndSort((node) => {
        if (node.data) {
            const rowData = {};
            rowData[xAxisField] = getColumnValue(xAxisColumn, node);
            selectedColumnIds.forEach((colId, index) => {
                rowData[yAxisFields[index]] = getColumnValue(colId, node);
            });
            filteredData.push(rowData);
        }
    });
    const columnTypes = {};
    if (gridData && gridData.columnTypes) {
        for (const col of columnsToExtract) {
            if (gridData.columnTypes[col]) {
                columnTypes[col] = gridData.columnTypes[col];
            }
        }
    }
    return {
        filteredData: {
            headers: columnsToExtract,
            rowData: filteredData,
            columnTypes: Object.keys(columnTypes).length > 0 ? columnTypes : undefined
        }
    };
}

function showElement(elementId) {
    const element = document.getElementById(elementId);
    if (element && (element.style.display === 'none' || element.classList.contains('hidden'))) {
        element.style.display = 'block';
        element.classList.remove('hidden');
    }
}

function hideElement(elementId) {
    const element = document.getElementById(elementId);
    if (element && !element.classList.contains('hidden')) {
            element.style.display = 'none';
            element.classList.add('hidden');
    }
}

// Toggle Column Visibility
function toggleColumnVisibility(event) {
    const columnId = event.target.dataset.column;
    const isVisible = event.target.checked;

    if (!gridInstance) {
        console.error("Grid is not initialized yet.");
        return;
    }

    const columnStates = gridInstance.getColumnDefs().map(col => {
        const colIdentifier = col.colId || col.field;
        return {
            ...col,
            hide: (colIdentifier === columnId) ? !isVisible : col.hide
        };
    });

    gridInstance.applyColumnState({ state: columnStates, applyOrder: false });
    prunePlotSelectionToVisibleColumns();
    updateColumnSelectionUI();
    togglePlotButton();
}

// Create Checkboxes for Sidebar
function createSidebarControls(columnDefs) {
    const container = document.getElementById("column-controls");
    container.innerHTML = "";

    // If visibleColumns comes from an unrelated preset (no overlap with this file's
    // columns), ignore it here so every column shows as checked instead of all-hidden.
    const columnFields = new Set((columnDefs || []).map(col => col.colId || col.field));
    const visibleColumnsRelevant =
        visibleColumns !== null &&
        Array.isArray(visibleColumns) &&
        visibleColumns.some(name => columnFields.has(name));

    // Create master toggle
    const masterDiv = document.createElement("div");
    masterDiv.className = "column-toggle";

    const masterCheckbox = document.createElement("input");
    masterCheckbox.type = "checkbox";
    masterCheckbox.id = "toggle-all-columns";
    masterCheckbox.checked = true;
    masterCheckbox.onchange = (event) => {
        const allChecked = event.target.checked;
        const visibleColumns = [];
        
        // Only toggle checkboxes for visible (not filtered) columns
        document.querySelectorAll("#column-controls .column-toggle").forEach(div => {
            if (div !== masterDiv && div.style.display !== "none") {
                const cb = div.querySelector("input[type='checkbox']");
                if (cb) {
                    cb.checked = allChecked;
                    visibleColumns.push(cb.dataset.column);
                }
            }
        });
        
        // Apply new column visibility state only to visible columns
        if (gridInstance) {
            const columnStates = gridInstance.getColumnDefs().map(col => {
                const colIdentifier = col.colId || col.field;
                // Only update hide state for columns that are currently visible in the filter
                if (visibleColumns.includes(colIdentifier)) {
                    return {
                        ...col,
                        hide: !allChecked
                    };
                }
                // Keep existing hide state for filtered columns
                return col;
            });
            gridInstance.applyColumnState({ state: columnStates, applyOrder: false });
            prunePlotSelectionToVisibleColumns();
            updateColumnSelectionUI();
            togglePlotButton();
        }

        // Apply column filter if applicable
        if (allChecked) {
            const columnFilter = document.getElementById("column-search").value;
            if (typeof columnFilter === 'string' && columnFilter.length > 0) {
                filterGridColumns(columnFilter);
            }
        }
    };

    const masterLabel = document.createElement("label");
    masterLabel.htmlFor = "toggle-all-columns";
    masterLabel.textContent = "Show / Hide All";

    masterDiv.appendChild(masterCheckbox);
    masterDiv.appendChild(masterLabel);
    container.appendChild(masterDiv);

    // Individual column checkboxes
    columnDefs.forEach(col => {
        const div = document.createElement("div");
        div.className = "column-toggle";
        // Use colId if present, otherwise use field
        const colIdentifier = col.colId || col.field;
        div.dataset.column = colIdentifier;

        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.id = `col-${colIdentifier}`;
        // Check if visibleColumns is set; if so, use it to determine checkbox state
        if (visibleColumnsRelevant) {
            checkbox.checked = visibleColumns.includes(colIdentifier);
        } else {
            checkbox.checked = true;
        }
        checkbox.dataset.column = colIdentifier;
        checkbox.onchange = toggleColumnVisibility;

        const label = document.createElement("label");
        label.classList.add("column-label");
        // Use headerName if defined, otherwise fall back to field name
        const labelText = col.headerName || col.field;
        label.textContent = labelText;
        label.title = labelText;
        label.addEventListener('click', (e) => {
            handleSidebarColumnLabelClick(e, colIdentifier);
        });

        div.appendChild(checkbox);
        div.appendChild(label);
        container.appendChild(div);
    });

    // Add X-Axis options to dropdown
    const xAxisSelect = document.getElementById("x-axis-select");
    xAxisSelect.innerHTML = "";  // Clear existing options

    columnDefs.forEach(col => {
        const option = document.createElement("option");
        option.value = col.field;
        // Use headerName if defined, otherwise fall back to field name
        option.textContent = col.headerName || col.field;
        xAxisSelect.appendChild(option);
    });

    // Set the default value to the first column
    xAxisColumn = columnDefs[0].field;
    xAxisSelect.value = xAxisColumn;
}

function toKebabCase(str) {
  return str.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
}

function applyUserOptions(userOptions) {
    if (!userOptions) {
        return;
    }

    if (userOptions.enableAutofitOnLoad !== undefined) {
        enableAutofitOnLoad = userOptions.enableAutofitOnLoad;
        // Update button state
        const autofitToggle = document.getElementById('autofit-onload-toggle');
        if (autofitToggle) {
            if (enableAutofitOnLoad) {
                autofitToggle.classList.add('active');
            } else {
                autofitToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.enableColumnQuickFilter !== undefined) {
        enableColumnQuickFilter = userOptions.enableColumnQuickFilter;
        // Update button state
        const quickFilterToggle = document.getElementById('quick-filter-toggle');
        if (quickFilterToggle) {
            if (enableColumnQuickFilter) {
                quickFilterToggle.classList.add('active');
            } else {
                quickFilterToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.rowFilterText !== undefined) {
        rowFilterText = userOptions.rowFilterText;
    }
    if (userOptions.columnFilterText !== undefined) {
        columnFilterText = userOptions.columnFilterText;
    }
    if (userOptions.columnFilterRegex !== undefined) {
        const regexToggle = document.getElementById('column-regex-toggle');
        if (regexToggle) {
            if (userOptions.columnFilterRegex) {
                regexToggle.classList.add('active');
            } else {
                regexToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.columnFilterCaseSensitive !== undefined) {
        const caseToggle = document.getElementById('column-case-toggle');
        if (caseToggle) {
            if (userOptions.columnFilterCaseSensitive) {
                caseToggle.classList.add('active');
            } else {
                caseToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.columnFilterWholeWord !== undefined) {
        const wholeWordToggle = document.getElementById('column-wholeword-toggle');
        if (wholeWordToggle) {
            if (userOptions.columnFilterWholeWord) {
                wholeWordToggle.classList.add('active');
            } else {
                wholeWordToggle.classList.remove('active');
            }
        }
    }
    if (userOptions.visibleColumns !== undefined) {
        visibleColumns = userOptions.visibleColumns;
    }
    if (userOptions.includeHiddenColumns !== undefined) {
        includeHiddenColumns = userOptions.includeHiddenColumns;
    }
    if (userOptions.columnFilters !== undefined) {
        columnFilters = userOptions.columnFilters;
    }
    if (userOptions.styles) {
        // Cache available cell classes with their styles
        availableCellClasses = {};
        Object.entries(userOptions.styles).forEach(([className, styleObj]) => {
            const styleKey = JSON.stringify(styleObj);
            if (!availableCellClasses[styleKey]) {
                availableCellClasses[styleKey] = {
                    names: [className],
                    style: styleObj
                };
            } else {
                availableCellClasses[styleKey].names.push(className);
            }
        });
        
        // Inject styles provided by user into CSS
        const cssText = Object.entries(userOptions.styles)
        .map(([className, styleObj]) => {
            const rules = Object.entries(styleObj)
            .map(([k, v]) => `${toKebabCase(k)}: ${v};`)
            .join(' ');
            return `.${className} { ${rules} }`;
        })
        .join('\n');
        const styleTag = document.createElement('style');
        styleTag.textContent = cssText;
        document.head.appendChild(styleTag);
    }
}

// Utility to safely evaluate simple expressions like "value === 'PASS' && X > 0"
function buildCellClassRules(rulesObj) {
  if (typeof(rulesObj) === "function")  {
    return rulesObj;
  }

  const result = {};
  for (const [className, expr] of Object.entries(rulesObj)) {
    // Pre-compile the function once per rule for performance
    let compiledFn;
    try {
      compiledFn = Function('params', 'value', `return ${expr}`);
    } catch {
      compiledFn = null;
    }
    result[className] = params => {
      if (!compiledFn) return false;
      try {
        return compiledFn(params, params.value);
      } catch {
        return false;
      }
    };
  }
  return result;
}

/**
 * Creates an AG Grid from parsed CSV data.
 * @param {Object} parsedData - The parsed CSV content with headers and rows.
 * @param {string} containerId - The ID of the HTML element to render the grid.
 */
function createGrid(parsedData, userOptions = DEFAULT_USER_GRID_OPTIONS, containerId = 'grid-container', lazyOpts = null) {
    const gridContainer = document.getElementById(containerId);
    if (!gridContainer) {
        console.error(`Container with ID '${containerId}' not found.`);
        return;
    }

    // Destroy existing grid if it exists
    if (gridInstance) {
        gridInstance.destroy();
        gridInstance = null;
    }

    lazyGridConfig = lazyOpts && lazyOpts.enabled
        ? {
            enabled: true,
            blockSize: Math.max(10, lazyOpts.blockSize || 100),
            totalRows: lazyOpts.totalRows || 0,
            chunkBase: lazyOpts.chunkBase || null,
            chunkSize: lazyOpts.chunkSize || 0
        }
        : null;
    cliServePlotProbed = false;
    cliServePlotReady = false;
    _lazyAutofitPending = false;

    // Save reference to grid data
    gridData = parsedData;

    // Define column definitions based on headers
    const columnDefs = parsedData.headers.map(header => {
        const colDef = {
            headerName: header,
            field: header
        };
        
        // If the header contains a dot, add a custom valueGetter
        // to ensure AG Grid uses bracket notation instead of treating it as a nested path
        if (header.includes('.')) {
            colDef.valueGetter = (params) => {
                return params.data ? params.data[header] : undefined;
            };
        }
        
        // Set cellDataType based on inferred type for efficient rendering
        if (parsedData.columnTypes && parsedData.columnTypes[header]) {
            const inferredType = parsedData.columnTypes[header];
            if (inferredType === 'number') {
                colDef.cellDataType = 'number';
                // Auto-convert string values to numbers
                colDef.valueParser = (params) => {
                    const value = params.newValue;
                    return value === '' || value === null ? null : Number(value);
                };
            } else {
                colDef.cellDataType = 'text';
            }
        }
        
        return colDef;
    });

    // Override default column definitions with user input
    if (!userOptions.columnDefs) {
        userOptions.columnDefs = columnDefs;
    } else {
        // Two-pass merge: collect computed fields first so chained formulas
        // (CSV headers ∪ other computed fields) are not dropped as phantoms.
        const headerSet = new Set(parsedData.headers);
        const computedFields = new Set();
        const rewriteComputedFields = new Set();
        const computedRefMap = new Map();
        const incomingFlat = flattenGridColumnDefs(userOptions.columnDefs);
        for (const userCol of incomingFlat) {
            if (!userCol || !userCol.field) {
                continue;
            }
            const getterExpr = colDefValueGetterExpr(userCol);
            if (!getterExpr) {
                continue;
            }
            computedFields.add(userCol.field);
            computedRefMap.set(userCol.field, extractValueGetterColumnRefs(getterExpr));
            // Only rewrite params.data["X"] when X is a derived column, not a CSV header
            // that happens to have a valueGetter overlay (data["X"] is still the raw cell).
            if (!headerSet.has(userCol.field)) {
                rewriteComputedFields.add(userCol.field);
            }
        }
        warnGridComputedColumnCycles(computedRefMap);

        // Merge existing columns with defaults, field by field
        const mergedColumns = columnDefs.map(defaultCol => {
            const userCol = userOptions.columnDefs.find(c => c.field === defaultCol.field);
            if (userCol) {
                const merged = deepMerge({ ...defaultCol }, userCol);
                // Preserve string versions of cellClassRules for serialization
                if (userCol.cellClassRules && typeof Object.values(userCol.cellClassRules)[0] === 'string') {
                    merged._cellClassRulesStrings = userCol.cellClassRules;
                }
                compileGridValueGetter(merged, rewriteComputedFields);
                return merged;
            }
            return defaultCol;
        });

        for (const userCol of userOptions.columnDefs) {
            if (!mergedColumns.some(c => c.field === userCol.field)) {
                if (!gridPresetColumnAppliesToFile(userCol, headerSet, computedFields)) {
                    continue;
                }
                const newCol = { ...userCol };
                // Preserve string versions
                if (userCol.cellClassRules && typeof Object.values(userCol.cellClassRules)[0] === 'string') {
                    newCol._cellClassRulesStrings = userCol.cellClassRules;
                }
                compileGridValueGetter(newCol, rewriteComputedFields);
                mergedColumns.push(newCol);
            }
        }

        userOptions.columnDefs = mergedColumns;
    }

    // Define column definitions based on headers
    if (!userOptions.columnDefs) {                
        userOptions.columnDefs = parsedData.headers.map(header => ({
            headerName: header,
            field: header
        }));
    }

    // Create sidebar based on final merged column definitions
    createSidebarControls(userOptions.columnDefs);

    // Grid options — client-side (default) or infinite row model (lazy / large files)
    if (lazyGridConfig) {
        // Column filters are not implemented on the infinite path. Sorting is:
        // honor defaultColDef / per-column sortable (product default is false).
        const lazyColDefs = (userOptions.columnDefs || []).map(col => Object.assign({}, col, {
            filter: false
        }));
        const blockSize = lazyGridConfig.blockSize;
        _lazyAutofitPending = !!enableAutofitOnLoad;
        gridOptions = Object.assign({}, userOptions, {
            columnDefs: lazyColDefs,
            defaultColDef: Object.assign({}, userOptions.defaultColDef || {}, {
                filter: false
            }),
            rowModelType: 'infinite',
            cacheBlockSize: blockSize,
            maxBlocksInCache: 20,
            // 0 / negative => unlimited. Guards against a leaked loader slot
            // blanking the grid if a purge races an in-flight getRows.
            maxConcurrentDatasourceRequests: -1,
            infiniteInitialRowCount: Math.min(blockSize, lazyGridConfig.totalRows || blockSize),
            pagination: false,
            rowData: undefined,
            datasource: {
                getRows: function (params) {
                    if (lazyGridConfig.chunkBase && lazyGridConfig.chunkSize) {
                        fetchLazyGridChunkRange(params.startRow, params.endRow)
                            .then(function (rows) {
                                params.successCallback(rows, lazyGridConfig.totalRows);
                                maybeAutofitLazyGridAfterFirstBlock();
                            })
                            .catch(function () {
                                params.failCallback();
                            });
                        return;
                    }
                    const seq = ++_lazyGetRowsSeq;
                    _lazyGetRowsPending.set(seq, {
                        success: params.successCallback,
                        fail: params.failCallback
                    });
                    vscode.postMessage({
                        command: 'vsplotterGridGetRows',
                        requestId: seq,
                        startRow: params.startRow,
                        endRow: params.endRow,
                        sortModel: params.sortModel || [],
                        quickFilterText: _lazyPendingQuickFilter || ''
                    });
                }
            },
            onGridReady: (params) => {
                if (visibleColumns !== null && Array.isArray(visibleColumns) && visibleColumns.length > 0) {
                    const fileFields = new Set(lazyColDefs.map(col => col.field));
                    const relevantVisible = visibleColumns.filter(name => fileFields.has(name));
                    if (relevantVisible.length > 0) {
                        params.api.applyColumnState({
                            state: lazyColDefs.map(col => ({
                                colId: col.field,
                                hide: !relevantVisible.includes(col.field)
                            })),
                            applyOrder: false
                        });
                    }
                }
                // Autofit runs after the first successful getRows block (see
                // maybeAutofitLazyGridAfterFirstBlock) — placeholders have no data.
                if (rowFilterText && rowFilterText.length > 0) {
                    const rowSearchInput = document.getElementById('row-search');
                    if (rowSearchInput && !rowSearchInput.disabled) {
                        rowSearchInput.value = rowFilterText;
                        filterGridRows(rowFilterText);
                    }
                }
            },
            onSortChanged: function () {
                failPendingLazyGridGets();
            },
            onColumnHeaderClicked: handleColumnHeaderClicked
        });
    } else {
        gridOptions = {
            rowData: parsedData.rowData,
            ...userOptions,
            onGridReady: (params) => {
                if (visibleColumns !== null && Array.isArray(visibleColumns) && visibleColumns.length > 0) {
                    const fileFields = new Set(userOptions.columnDefs.map(col => col.field));
                    const relevantVisible = visibleColumns.filter(name => fileFields.has(name));
                    if (relevantVisible.length > 0) {
                        const columnStates = userOptions.columnDefs.map(col => ({
                            colId: col.field,
                            hide: !relevantVisible.includes(col.field)
                        }));
                        params.api.applyColumnState({ state: columnStates, applyOrder: false });
                    }
                }
                if (columnFilters && typeof columnFilters === 'object' && Object.keys(columnFilters).length > 0) {
                    try {
                        params.api.setFilterModel(columnFilters);
                    } catch (error) {
                        console.error('Failed to apply column filters:', error);
                    }
                }
                if (enableAutofitOnLoad) {
                    autofitVisibleColumns(params.api);
                }
                if (rowFilterText && rowFilterText.length > 0) {
                    const rowSearchInput = document.getElementById('row-search');
                    if (rowSearchInput && !rowSearchInput.disabled) {
                        rowSearchInput.value = rowFilterText;
                        filterGridRows(rowFilterText);
                    }
                }
                if (columnFilterText && columnFilterText.length > 0) {
                    const columnSearchInput = document.getElementById('column-search');
                    if (columnSearchInput) {
                        columnSearchInput.value = columnFilterText;
                        filterColumnList(columnFilterText);
                    }
                }
            },
            onColumnHeaderClicked: handleColumnHeaderClicked
        };
    }

    // Pagination and paginationPageSize come only from VS Code settings, merged grid JSON,
    // and defaults — do not override based on row count (disabled pagination must stay off).

    // Initialize AG Grid
    gridInstance = agGrid.createGrid(gridContainer, gridOptions);
    configureLazyRowSearchInput();
    if (isCliChunkLazyGrid()) {
        probeCliServePlot();
    }

    return gridInstance;
}

function debouncedFilterGridRows(filterText) {
    clearTimeout(_rowFilterTimer);
    _rowFilterTimer = setTimeout(() => filterGridRows(filterText), FILTER_DEBOUNCE_MS);
}

function debouncedFilterColumnList(filterText) {
    clearTimeout(_columnFilterTimer);
    _columnFilterTimer = setTimeout(() => filterColumnList(filterText), FILTER_DEBOUNCE_MS);
}

// Function to apply the quick filter on the grid
function filterGridRows(filterText) {
    if (!gridInstance) {
        console.error("Grid instance is null");
        return;
    }
    if (lazyGridConfig) {
        if (isCliChunkLazyGrid()) {
            return;
        }
        // Infinite model: quick filter is applied host-side on the next getRows.
        _lazyPendingQuickFilter = filterText || '';
        setGridLoadingStatus(filterText ? 'Filtering rows…' : 'Loading rows…');
        failPendingLazyGridGets();
        gridInstance.purgeInfiniteCache();
        return;
    }
    gridInstance.setGridOption("quickFilterText", filterText);
}

function filterGridColumns(filterText) {
    if (!gridInstance) {
        console.error("Grid is not initialized yet.");
        return;
    }

    // Get the status of the checkboxes
    const checkboxes = document.querySelectorAll("#column-controls input[type='checkbox']");
    const columnChecked = {};
    checkboxes.forEach(checkbox => {
        columnChecked[checkbox.dataset.column] = checkbox.checked;
    });

    // Check if regex is enabled
    const regexToggle = document.getElementById('column-regex-toggle');
    const caseToggle = document.getElementById('column-case-toggle');
    const wholeWordToggle = document.getElementById('column-wholeword-toggle');
    const useRegexMode = regexToggle ? regexToggle.classList.contains('active') : true;
    const caseSensitive = caseToggle ? caseToggle.classList.contains('active') : false;
    const matchWholeWord = wholeWordToggle ? wholeWordToggle.classList.contains('active') : false;

    // Try to use filterText as regex if enabled, fall back to string contains if invalid
    let useRegex = false;
    let regex = null;
    
    if (filterText && matchWholeWord) {
        // Whole word matching always uses regex
        try {
            const flags = caseSensitive ? '' : 'i';
            let pattern = filterText;
            
            // If not in regex mode, escape special characters
            if (!useRegexMode) {
                pattern = filterText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            }
            
            // Add word boundaries
            pattern = `\\b${pattern}\\b`;
            regex = new RegExp(pattern, flags);
            useRegex = true;
        } catch (e) {
            // Invalid regex, will use string contains instead
            useRegex = false;
        }
    } else if (filterText && useRegexMode) {
        try {
            const flags = caseSensitive ? '' : 'i';
            regex = new RegExp(filterText, flags);
            useRegex = true;
        } catch (e) {
            // Invalid regex, will use string contains instead
            useRegex = false;
        }
    }

    const columnStates = gridInstance.getColumnDefs().map(col => {
        const headerName = col.headerName || col.field;
        
        // Check if column matches filter by visible header name
        let matchesFilter = true; // Default to true when filterText is empty
        
        if (filterText) {
            if (matchWholeWord && !useRegexMode) {
                // For non-regex whole word: exact match only
                if (caseSensitive) {
                    matchesFilter = headerName === filterText;
                } else {
                    matchesFilter = headerName.toLowerCase() === filterText.toLowerCase();
                }
            } else if (useRegex && regex) {
                matchesFilter = regex.test(headerName);
            } else {
                const searchText = caseSensitive ? filterText : filterText.toLowerCase();
                const columnText = caseSensitive ? headerName : headerName.toLowerCase();
                matchesFilter = columnText.includes(searchText);
            }
        }
        
        return {
            ...col,
            hide: !columnChecked[col.field] || !matchesFilter
        };
    });

    if (enableColumnQuickFilter) {
        gridInstance.applyColumnState({ state: columnStates, applyOrder: false });
        prunePlotSelectionToVisibleColumns();
        updateColumnSelectionUI();
        togglePlotButton();
    }
}

function toggleAutofitOnLoad() {
    const toggle = document.getElementById('autofit-onload-toggle');
    if (toggle) {
        toggle.classList.toggle('active');
        enableAutofitOnLoad = toggle.classList.contains('active');
        console.log('Autofit on load:', enableAutofitOnLoad);
    }
}

function toggleQuickFilter() {
    const toggle = document.getElementById('quick-filter-toggle');
    if (toggle) {
        toggle.classList.toggle('active');
        enableColumnQuickFilter = toggle.classList.contains('active');
        console.log('Column quick filter:', enableColumnQuickFilter);
        
        // Reapply column filter to show/hide columns based on new setting
        const columnSearch = document.getElementById('column-search');
        if (columnSearch) {
            filterColumnList(columnSearch.value);
        }
    }
}

function toggleRegexMode() {
    const regexToggle = document.getElementById('column-regex-toggle');
    const wholeWordToggle = document.getElementById('column-wholeword-toggle');
    
    if (regexToggle) {
        regexToggle.classList.toggle('active');
        const regexEnabled = regexToggle.classList.contains('active');
        
        // Disable whole word toggle when regex is enabled
        if (wholeWordToggle) {
            if (regexEnabled) {
                wholeWordToggle.classList.add('disabled');
                wholeWordToggle.classList.remove('active');
            } else {
                wholeWordToggle.classList.remove('disabled');
            }
        }
    }
    
    // Reapply filter
    const columnSearch = document.getElementById('column-search');
    if (columnSearch) {
        filterColumnList(columnSearch.value);
    }
}

/**
 * After applyUserOptions (or initial HTML) sets the regex toggle, sync dependent UI
 * (whole-word disabled when regex is on) and re-run the column search — without toggling regex.
 * Calling toggleRegexMode() here used to flip the saved setting (e.g. columnFilterRegex: true became off).
 */
function syncRegexModeUiFromToggle() {
    const regexToggle = document.getElementById('column-regex-toggle');
    const wholeWordToggle = document.getElementById('column-wholeword-toggle');
    const regexEnabled = regexToggle && regexToggle.classList.contains('active');
    if (wholeWordToggle) {
        if (regexEnabled) {
            wholeWordToggle.classList.add('disabled');
            wholeWordToggle.classList.remove('active');
        } else {
            wholeWordToggle.classList.remove('disabled');
        }
    }
    const columnSearch = document.getElementById('column-search');
    if (columnSearch) {
        filterColumnList(columnSearch.value);
    }
}

function toggleCaseSensitive() {
    const toggle = document.getElementById('column-case-toggle');
    if (toggle) {
        toggle.classList.toggle('active');
        
        // Reapply filter
        const columnSearch = document.getElementById('column-search');
        if (columnSearch) {
            filterColumnList(columnSearch.value);
        }
    }
}

function toggleWholeWord() {
    const toggle = document.getElementById('column-wholeword-toggle');
    const regexToggle = document.getElementById('column-regex-toggle');
    
    // Don't toggle if disabled (when regex is on)
    if (toggle && !toggle.classList.contains('disabled')) {
        toggle.classList.toggle('active');
        
        // Reapply filter
        const columnSearch = document.getElementById('column-search');
        if (columnSearch) {
            filterColumnList(columnSearch.value);
        }
    }
}

function getCurrentGridSettings() {
    if (!gridInstance) {
        console.error("Grid is not initialized yet.");
        return null;
    }

    // Collect current state
    const settings = {
        title: "Grid Settings",
        userOptions: {
            enableColumnQuickFilter: enableColumnQuickFilter,
            enableAutofitOnLoad: enableAutofitOnLoad,
            rowFilterText: document.getElementById('row-search')?.value || '',
            columnFilterText: document.getElementById('column-search')?.value || '',
            columnFilterRegex: document.getElementById('column-regex-toggle')?.classList.contains('active') || false,
            columnFilterCaseSensitive: document.getElementById('column-case-toggle')?.classList.contains('active') || false,
            columnFilterWholeWord: document.getElementById('column-wholeword-toggle')?.classList.contains('active') || false,
            visibleColumns: undefined,
            columnFilters: undefined
        }
    };

    // Add visible columns
    const visibleCols = [];
    const checkboxes = document.querySelectorAll("#column-controls input[type='checkbox']");
    checkboxes.forEach(checkbox => {
        if (checkbox.checked && checkbox.dataset.column) {
            visibleCols.push(checkbox.dataset.column);
        }
    });
    if (visibleCols.length > 0 && visibleCols.length < gridData.headers.length) {
        settings.userOptions.visibleColumns = visibleCols;
        // Save includeHiddenColumns setting (preserves user's preference)
        settings.userOptions.includeHiddenColumns = includeHiddenColumns;
    }

    // Add AG Grid column filters if any exist
    const filterModel = gridInstance.getFilterModel();
    if (filterModel && Object.keys(filterModel).length > 0) {
        settings.userOptions.columnFilters = filterModel;
    }

    // Add gridOptions if there are custom columnDefs
    if (gridOptions && gridOptions.columnDefs) {
        const hasCustomDefs = gridOptions.columnDefs.some(col => 
            !col.colId && (col.headerName !== col.field || col.sortable !== undefined || col.cellClassRules || 
            col.width || col.editable !== undefined || col.resizable !== undefined || col.cellDataType || col._valueGetterString)
        );
        if (hasCustomDefs) {
            settings.gridOptions = {
                columnDefs: gridOptions.columnDefs
                    .filter(col => !col.colId)  // Skip transient copied columns (they have colId)
                    .map(col => {
                        const def = { field: col.field };
                        if (col.headerName !== col.field) {
                            def.headerName = col.headerName;
                        }
                        if (col.width) {
                            def.width = col.width;
                        }
                        if (col.sortable !== undefined) {
                            def.sortable = col.sortable;
                        }
                        if (col.editable !== undefined) {
                            def.editable = col.editable;
                        }
                        if (col.resizable !== undefined) {
                            def.resizable = col.resizable;
                        }
                        if (col.cellDataType) {
                            def.cellDataType = col.cellDataType;
                        }
                        // Export valueGetter formula
                        if (col._valueGetterString) {
                            def.valueGetter = col._valueGetterString;
                        }
                        // Use string version if available, otherwise try to serialize the function version
                        if (col._cellClassRulesStrings) {
                            def.cellClassRules = col._cellClassRulesStrings;
                        } else if (col.cellClassRules && typeof col.cellClassRules === 'object') {
                            // If we only have functions, we can't serialize them, so skip
                            const firstValue = Object.values(col.cellClassRules)[0];
                            if (typeof firstValue === 'string') {
                                def.cellClassRules = col.cellClassRules;
                            }
                        }
                        return def;
                    })
            };
        }
    }

    return settings;
}

function loadSettingsFromFile() {
    if (isVsCodeEnvironment()) {
        // In VS Code, send message to extension to handle file picker
        vscode.postMessage({ command: 'loadGridSettings' });
    } else {
        // In standalone mode, use file input
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.onchange = (e) => {
            const file = e.target.files[0];
            if (file) {
                readFileContent(file, content => {
                    try {
                        const settings = JSON.parse(content);
                        
                        // Apply user options
                        if (settings.userOptions) {
                            applyUserOptions(settings.userOptions);
                        }
                        
                        // Merge grid options with defaults
                        const mergedGridOptions = settings.gridOptions 
                            ? deepMerge({ ...DEFAULT_USER_GRID_OPTIONS }, settings.gridOptions)
                            : DEFAULT_USER_GRID_OPTIONS;
                        
                        createGrid(gridData, mergedGridOptions);
                        
                        syncRegexModeUiFromToggle();
                        
                        console.log('Loaded settings from file:', settings);
                    } catch (error) {
                        console.error('Failed to parse settings file:', error);
                        alert('Failed to parse settings file: ' + error.message);
                    }
                });
            }
        };
        input.click();
    }
}

function copySettingsToClipboard() {
    const settings = getCurrentGridSettings();
    if (!settings) {
        return;
    }

    const json = JSON.stringify(settings, null, 2);

    if (isVsCodeEnvironment()) {
        // In VS Code, send message to extension to copy to clipboard
        vscode.postMessage({ 
            command: 'copyToClipboard', 
            data: { text: json, toast: 'Settings copied to clipboard' } 
        });
        console.log('Copied settings to clipboard');
    } else {
        // In standalone mode, use navigator.clipboard API
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(json).then(() => {
                console.log('Copied settings to clipboard');
                alert('Settings copied to clipboard!');
            }).catch(err => {
                console.error('Failed to copy to clipboard:', err);
                alert('Failed to copy to clipboard: ' + err.message);
            });
        } else {
            // Fallback for older browsers
            const textarea = document.createElement('textarea');
            textarea.value = json;
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            try {
                document.execCommand('copy');
                console.log('Copied settings to clipboard');
                alert('Settings copied to clipboard!');
            } catch (err) {
                console.error('Failed to copy to clipboard:', err);
                alert('Failed to copy to clipboard: ' + err.message);
            }
            document.body.removeChild(textarea);
        }
    }
}

function saveSettingsToFile() {
    const settings = getCurrentGridSettings();
    if (!settings) {
        return;
    }

    const json = JSON.stringify(settings, null, 2);

    if (isVsCodeEnvironment()) {
        // In VS Code, send message to extension to handle save dialog
        vscode.postMessage({ 
            command: 'saveGridSettings', 
            data: { settings: settings } 
        });
    } else {
        // In standalone mode, trigger download
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'grid-settings.json';
        a.click();
        URL.revokeObjectURL(url);
        console.log('Saved settings to file');
    }
}

/**
 * Save the current grid view into the workspace auto-plot config
 * (`.vscode/vsplotter.json`) under the current file's pattern.
 */
function saveSettingsToConfig() {
    const settings = getCurrentGridSettings();
    if (!settings) {
        return;
    }

    if (!isVsCodeEnvironment()) {
        // Standalone: same as Save to File (no workspace config)
        saveSettingsToFile();
        return;
    }

    // Always pin the current view state for auto-config merges. Omitting
    // visibleColumns when all columns are shown lets earlier global "" presets
    // keep their sampledata column lists when this file is opened later.
    const visibleCols = [];
    document.querySelectorAll("#column-controls input[type='checkbox']").forEach(checkbox => {
        if (checkbox.checked && checkbox.dataset.column) {
            visibleCols.push(checkbox.dataset.column);
        }
    });
    if (visibleCols.length > 0) {
        settings.userOptions.visibleColumns = visibleCols;
    }
    settings.userOptions.columnFilters =
        (gridInstance && gridInstance.getFilterModel()) || {};

    const btn = document.getElementById('save-to-config-btn');
    if (btn) {
        btn.classList.add('disabled');
        btn.style.pointerEvents = 'none';
        btn.style.opacity = '0.5';
    }
    const statusEl = document.getElementById('loading-status');
    if (statusEl) {
        statusEl.style.display = 'inline';
        statusEl.textContent = 'Saving to auto-plot config…';
    }

    vscode.postMessage({
        command: 'saveGridSettingsToConfig',
        data: { settings: settings }
    });
}

function handleGridSettingsSaveResult(message) {
    const btn = document.getElementById('save-to-config-btn');
    if (btn) {
        btn.classList.remove('disabled');
        btn.style.pointerEvents = '';
        btn.style.opacity = '';
    }
    const statusEl = document.getElementById('loading-status');
    if (message.ok) {
        if (statusEl) {
            statusEl.style.display = 'inline';
            statusEl.textContent = 'Saved to auto-plot config';
            setTimeout(() => {
                if (statusEl.textContent === 'Saved to auto-plot config') {
                    statusEl.textContent = '';
                    statusEl.style.display = 'none';
                }
            }, 2500);
        }
    } else {
        if (statusEl) {
            statusEl.style.display = 'none';
            statusEl.textContent = '';
        }
        const err = message.error || 'Unknown error';
        console.error('Failed to save grid view to auto-plot config:', err);
        if (err !== 'Save cancelled') {
            alert('Failed to save grid view to auto-plot config: ' + err);
        }
    }
}

/** Resolve AG Grid column id from a context-menu event target (header or body cell). */
function getGridContextMenuColumnId(startTarget, gridContainer) {
    let target = startTarget;
    while (target && target !== gridContainer) {
        if (target.classList?.contains('ag-header-cell')) {
            return target.getAttribute('col-id');
        }
        if (target.classList?.contains('ag-cell')) {
            return target.getAttribute('col-id');
        }
        target = target.parentElement;
    }
    return null;
}

const GRID_FORMULA_SUBMENU_FLIP_CLASS = 'context-menu-submenu-root--flip-left';

function resetGridFormulaSubmenuLayout() {
    const root = document.getElementById('context-grid-formula-submenu');
    const panel = root?.querySelector('.context-menu-submenu-panel');
    if (root) {
        root.classList.remove(GRID_FORMULA_SUBMENU_FLIP_CLASS);
    }
    if (panel) {
        panel.style.removeProperty('transform');
    }
}

/** After the derived-column submenu is shown, flip it left and/or nudge horizontally so it stays in the viewport. */
function adjustGridFormulaSubmenuPosition() {
    const root = document.getElementById('context-grid-formula-submenu');
    if (!root || root.classList.contains('disabled')) {
        return;
    }
    const panel = root.querySelector('.context-menu-submenu-panel');
    if (!panel) {
        return;
    }

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            panel.style.removeProperty('transform');
            root.classList.remove(GRID_FORMULA_SUBMENU_FLIP_CLASS);

            if (getComputedStyle(panel).display === 'none') {
                return;
            }

            const margin = 8;
            let rect = panel.getBoundingClientRect();
            if (rect.right > window.innerWidth - margin) {
                root.classList.add(GRID_FORMULA_SUBMENU_FLIP_CLASS);
            }
            rect = panel.getBoundingClientRect();
            let dx = 0;
            if (rect.left < margin) {
                dx = margin - rect.left;
            } else if (rect.right > window.innerWidth - margin) {
                dx = window.innerWidth - margin - rect.right;
            }
            if (dx !== 0) {
                panel.style.transform = `translateX(${dx}px)`;
            }
        });
    });
}

function toggleGridFormulaSubmenu(ev) {
    if (ev) {
        ev.stopPropagation();
    }
    const root = document.getElementById('context-grid-formula-submenu');
    if (!root || root.classList.contains('disabled')) {
        return;
    }
    root.classList.toggle('context-menu-submenu-open');
    if (root.classList.contains('context-menu-submenu-open')) {
        adjustGridFormulaSubmenuPosition();
    } else {
        resetGridFormulaSubmenuLayout();
    }
}

function showContextMenu(x, y, columnId = null) {
    const menu = document.getElementById('grid-context-menu');
    if (!menu) {
        return;
    }

    const formulaRoot = document.getElementById('context-grid-formula-submenu');
    if (formulaRoot) {
        formulaRoot.classList.remove('context-menu-submenu-open');
    }
    resetGridFormulaSubmenuLayout();

    // Store which column was clicked
    contextMenuColumn = columnId;

    // Update "Plot Selected" menu item state
    applyCliServePlotUi();

    // Update "Edit Column Settings" menu item state
    const editColumnItem = document.getElementById('context-edit-column');
    if (editColumnItem) {
        if (columnId) {
            editColumnItem.classList.remove('disabled');
        } else {
            editColumnItem.classList.add('disabled');
        }
    }
    const formulaSubmenu = document.getElementById('context-grid-formula-submenu');
    if (formulaSubmenu) {
        if (columnId) {
            formulaSubmenu.classList.remove('disabled');
        } else {
            formulaSubmenu.classList.add('disabled');
        }
    }

    const copyColumnItem = document.getElementById('context-copy-column');
    if (copyColumnItem) {
        if (selectedColumns.size > 0) {
            copyColumnItem.classList.remove('disabled');
        } else {
            copyColumnItem.classList.add('disabled');
        }
    }

    const hideColumnItem = document.getElementById('context-hide-column');
    if (hideColumnItem) {
        if (selectedColumns.size > 0) {
            hideColumnItem.classList.remove('disabled');
        } else {
            hideColumnItem.classList.add('disabled');
        }
    }

    const hideOtherColumnsItem = document.getElementById('context-hide-other-columns');
    if (hideOtherColumnsItem) {
        if (selectedColumns.size > 0) {
            hideOtherColumnsItem.classList.remove('disabled');
        } else {
            hideOtherColumnsItem.classList.add('disabled');
        }
    }

    // Update "Delete Column" menu item state (computed / copied columns in current selection)
    const deleteColumnItem = document.getElementById('context-delete-column');
    if (deleteColumnItem) {
        const deletableSelected = getDeletableSelectedColumnIdsInDisplayOrder();
        if (deletableSelected.length > 0) {
            deleteColumnItem.classList.remove('disabled');
        } else {
            deleteColumnItem.classList.add('disabled');
        }
    }

    // Position and show menu
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.style.display = 'block';
}

function hideContextMenu() {
    const menu = document.getElementById('grid-context-menu');
    if (menu) {
        menu.style.display = 'none';
    }
    const formulaRoot = document.getElementById('context-grid-formula-submenu');
    if (formulaRoot) {
        formulaRoot.classList.remove('context-menu-submenu-open');
    }
    resetGridFormulaSubmenuLayout();
}

function selectAllVisibleColumns() {
    if (!gridInstance) {
        console.error("Grid is not initialized yet.");
        return;
    }

    // Get all columns that are currently visible in the grid
    const visibleColumns = gridInstance.getAllDisplayedColumns();
    
    // Get all column checkboxes that are visible in the sidebar (not filtered)
    const visibleSidebarColumns = [];
    document.querySelectorAll("#column-controls .column-toggle").forEach(div => {
        if (div.style.display !== "none" && div.dataset.column) {
            const checkbox = div.querySelector("input[type='checkbox']");
            if (checkbox && checkbox.checked) {
                visibleSidebarColumns.push(div.dataset.column);
            }
        }
    });

    // Select only columns that are both visible in grid AND sidebar
    visibleColumns.forEach(col => {
        const colId = col.getColId();
        if (visibleSidebarColumns.includes(colId)) {
            selectedColumns.add(colId);
        }
    });

    // Update UI for all selected columns
    updateColumnSelectionUI();
    togglePlotButton();
}

function clearSelectedColumns() {
    selectedColumns.clear();
    columnSelectionAnchorColId = null;

    // Update UI to remove all highlights
    updateColumnSelectionUI();
    togglePlotButton();
}

/** Remove plot Y-selection (and Shift+click anchor) for columns not currently shown in the grid. */
function prunePlotSelectionToVisibleColumns() {
    if (!gridInstance || typeof gridInstance.getAllDisplayedColumns !== 'function') {
        return;
    }
    const visibleIds = new Set(
        gridInstance.getAllDisplayedColumns().map((c) => c.getColId())
    );
    for (const id of Array.from(selectedColumns)) {
        if (!visibleIds.has(id)) {
            selectedColumns.delete(id);
        }
    }
    if (columnSelectionAnchorColId != null && !visibleIds.has(columnSelectionAnchorColId)) {
        columnSelectionAnchorColId = null;
    }
}

function updateColumnSelectionUI() {
    // Update header cells
    const headerCells = document.querySelectorAll(".ag-header-cell");
    headerCells.forEach(cell => {
        const colId = cell.getAttribute("col-id");
        const isSelected = selectedColumns.has(colId);
        cell.classList.toggle("selected-header", isSelected);
    });

    // Update sidebar labels
    document.querySelectorAll("#column-controls input[type='checkbox']").forEach(checkbox => {
        const colId = checkbox.dataset.column;
        const label = checkbox.nextElementSibling;
        if (label && label.tagName === "LABEL") {
            label.classList.toggle("selected-label", selectedColumns.has(colId));
        }
    });
}

function openColumnSettingsEditor() {
    if (!contextMenuColumn) {
        console.error("No column selected for editing");
        return;
    }

    // Find the column definition (contextMenuColumn could be a field or colId)
    const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === contextMenuColumn);
    if (!colDef) {
        console.error("Column definition not found:", contextMenuColumn);
        return;
    }

    // Get column display name
    const columnName = colDef.headerName || colDef.field;
    
    // Set modal title
    document.getElementById('column-settings-title').textContent = `Edit Column: ${columnName}`;
    
    // Populate field dropdown with available data columns
    const fieldSelect = document.getElementById('col-field');
    fieldSelect.innerHTML = '';
    
    // Get all unique fields from the grid data
    const dataColumns = new Set();
    if (gridData && gridData.headers) {
        gridData.headers.forEach(header => dataColumns.add(header));
    } else if (gridData && gridData.data && gridData.data.length > 0) {
        Object.keys(gridData.data[0]).forEach(key => dataColumns.add(key));
    }
    
    // Add current field if it doesn't exist in data (computed column)
    if (colDef.field && !dataColumns.has(colDef.field)) {
        const option = document.createElement('option');
        option.value = colDef.field;
        option.textContent = `${colDef.field} (computed)`;
        fieldSelect.appendChild(option);
    }
    
    // Add all data columns (sorted alphabetically)
    Array.from(dataColumns).sort().forEach(field => {
        const option = document.createElement('option');
        option.value = field;
        option.textContent = field;
        if (field === colDef.field) {
            option.selected = true;
        }
        fieldSelect.appendChild(option);
    });

    // Offer other computed columns as formula inputs (exclude the one being edited).
    const seenFields = new Set(dataColumns);
    if (colDef.field) {
        seenFields.add(colDef.field);
    }
    flattenGridColumnDefs(gridOptions.columnDefs)
        .filter(c => c && c.field && c._valueGetterString && c.field !== colDef.field && !seenFields.has(c.field))
        .map(c => c.field)
        .sort()
        .forEach(field => {
            seenFields.add(field);
            const option = document.createElement('option');
            option.value = field;
            option.textContent = `${field} (computed)`;
            fieldSelect.appendChild(option);
        });
    
    // Populate Properties tab
    const headerNameInput = document.getElementById('col-header-name');
    headerNameInput.value = colDef.headerName || colDef.field;
    document.getElementById('col-width').value = colDef.width || '';
    
    // Get defaults from grid options
    const defaults = gridOptions.defaultColDef || {};
    const defaultSortable = defaults.sortable !== undefined ? defaults.sortable : false;
    const defaultEditable = defaults.editable !== undefined ? defaults.editable : false;
    const defaultResizable = defaults.resizable !== undefined ? defaults.resizable : true;
    
    // Use column-specific value if set, otherwise use grid default
    document.getElementById('col-sortable').checked = colDef.sortable !== undefined ? colDef.sortable : defaultSortable;
    document.getElementById('col-editable').checked = colDef.editable !== undefined ? colDef.editable : defaultEditable;
    document.getElementById('col-resizable').checked = colDef.resizable !== undefined ? colDef.resizable : defaultResizable;
    document.getElementById('col-data-type').value = colDef.cellDataType || '';
    
    // Track the current field value for auto-sync logic
    let currentFieldValue = fieldSelect.value;
    
    // Update header name when field dropdown changes
    fieldSelect.addEventListener('change', function() {
        // Only auto-update if the header name still matches the current field (hasn't been manually customized)
        if (headerNameInput.value === currentFieldValue) {
            headerNameInput.value = this.value;
        }
        currentFieldValue = this.value;
    });
    
    // Handle valueGetter (convert function back to string if needed)
    const valueGetterTextarea = document.getElementById('col-value-getter');
    if (colDef._valueGetterString) {
        valueGetterTextarea.value = colDef._valueGetterString;
    } else if (colDef.valueGetter && typeof colDef.valueGetter === 'string') {
        valueGetterTextarea.value = colDef.valueGetter;
    } else {
        valueGetterTextarea.value = '';
    }
    const presetSel = document.getElementById('col-formula-preset');
    if (presetSel) {
        const colId = colDef.colId || colDef.field;
        presetSel.value = detectGridFormulaPreset(colId, valueGetterTextarea.value);
    }
    bindGridFormulaAutocomplete(colDef);
    
    // Populate Class Rules tab
    const rulesList = document.getElementById('rules-list');
    rulesList.innerHTML = '';
    
    // Use string version if available, otherwise try to use the rules directly
    const currentRules = colDef._cellClassRulesStrings || colDef.cellClassRules || {};
    const rulesEntries = Object.entries(currentRules);
    
    // Only add existing rules (no default rules)
    rulesEntries.forEach(([className, expression]) => {
        // Only add if expression is a string (skip functions)
        if (typeof expression === 'string') {
            addRuleToEditor(className, expression);
        }
    });
    
    // Switch to properties tab by default
    switchTab('properties');
    
    // Show modal
    document.getElementById('column-settings-modal').style.display = 'flex';
    
    // Update preview
    debouncedUpdateRulesPreview();
}

function closeColumnSettingsEditor() {
    const ta = document.getElementById('col-value-getter');
    if (
        typeof VsplotterComputedColumnEditor !== 'undefined' &&
        VsplotterComputedColumnEditor.closeFormulaAutocomplete
    ) {
        VsplotterComputedColumnEditor.closeFormulaAutocomplete(ta);
    }
    document.getElementById('column-settings-modal').style.display = 'none';
    contextMenuColumn = null;
}

function gridFormulaColumnChoices(excludeField) {
    const headers =
        gridData && Array.isArray(gridData.headers)
            ? gridData.headers.slice()
            : gridData && gridData.data && gridData.data.length > 0
              ? Object.keys(gridData.data[0])
              : [];
    const computedIdChoices = flattenGridColumnDefs(gridOptions && gridOptions.columnDefs)
        .filter(function (c) {
            return c && c._valueGetterString && c.field && c.field !== excludeField;
        })
        .map(function (c) {
            return c.field;
        });
    return { headers: headers, computedIdChoices: computedIdChoices };
}

function bindGridFormulaAutocomplete(colDef) {
    const ta = document.getElementById('col-value-getter');
    if (
        !ta ||
        typeof VsplotterComputedColumnEditor === 'undefined' ||
        typeof VsplotterComputedColumnEditor.attachFormulaAutocomplete !== 'function'
    ) {
        return;
    }
    const exclude = colDef && colDef.field;
    const ch = gridFormulaColumnChoices(exclude);
    VsplotterComputedColumnEditor.attachFormulaAutocomplete(ta, {
        host: 'grid',
        columnChoices: ch.headers,
        computedIdChoices: ch.computedIdChoices
    });
}

function switchTab(tabName) {
    // Update tab buttons
    document.querySelectorAll('.modal-tab').forEach(tab => {
        if (tab.dataset.tab === tabName) {
            tab.classList.add('active');
        } else {
            tab.classList.remove('active');
        }
    });
    
    // Update tab content
    document.querySelectorAll('.tab-content').forEach(content => {
        if (content.id === `tab-${tabName}`) {
            content.classList.add('active');
        } else {
            content.classList.remove('active');
        }
    });
}

function addNewRule() {
    addRuleToEditor('', '');
    debouncedUpdateRulesPreview();
}

function addRuleToEditor(className, expression) {
    const rulesList = document.getElementById('rules-list');
    
    const ruleItem = document.createElement('div');
    ruleItem.className = 'rule-item';
    
    // Color preview
    const colorPreview = document.createElement('div');
    colorPreview.className = 'color-preview';
    colorPreview.dataset.className = className;
    updateColorPreview(colorPreview, className);
    
    // Class name dropdown
    const classSelect = document.createElement('select');
    classSelect.style.flex = '0 0 160px';
    classSelect.style.background = 'var(--vscode-input-background, #3c3c3c)';
    classSelect.style.color = 'var(--vscode-input-foreground, #cccccc)';
    classSelect.style.border = '1px solid var(--vscode-input-border, #454545)';
    classSelect.style.borderRadius = '3px';
    classSelect.style.padding = '4px 8px';
    classSelect.style.fontSize = '12px';
    
    // Group classes by unique styles and create options
    const uniqueStyles = Object.values(availableCellClasses);
    const sortedGroups = uniqueStyles.sort((a, b) => a.names[0].localeCompare(b.names[0]));
    
    sortedGroups.forEach(group => {
        const primaryName = group.names[0];
        const displayName = group.names.length > 1 
            ? `${primaryName} (${group.names.slice(1).join(', ')})`
            : primaryName;
        
        const option = document.createElement('option');
        option.value = primaryName;
        option.textContent = displayName;
        option.dataset.allNames = JSON.stringify(group.names);
        
        // Add visual indicator using background color
        const bgColor = group.style.backgroundColor || 'transparent';
        option.style.background = bgColor;
        option.style.color = group.style.color || '#cccccc';
        option.style.fontWeight = group.style.fontWeight || 'normal';
        
        if (group.names.includes(className)) {
            option.selected = true;
        }
        
        classSelect.appendChild(option);
    });
    
    // Add custom option
    const customOption = document.createElement('option');
    customOption.value = '__custom__';
    customOption.textContent = '-- Custom Class --';
    if (!className || !Object.values(availableCellClasses).some(g => g.names.includes(className))) {
        customOption.selected = true;
    }
    classSelect.appendChild(customOption);
    
    // Custom class input (hidden by default)
    const customInput = document.createElement('input');
    customInput.type = 'text';
    customInput.placeholder = 'custom-class-name';
    customInput.value = className && classSelect.value === '__custom__' ? className : '';
    customInput.style.flex = '0 0 140px';
    customInput.style.display = classSelect.value === '__custom__' ? 'block' : 'none';
    customInput.style.background = 'var(--vscode-input-background, #3c3c3c)';
    customInput.style.color = 'var(--vscode-input-foreground, #cccccc)';
    customInput.style.border = '1px solid var(--vscode-input-border, #454545)';
    customInput.style.borderRadius = '3px';
    customInput.style.padding = '4px 8px';
    customInput.style.fontSize = '12px';
    customInput.style.fontFamily = "'Consolas', 'Monaco', monospace";
    
    classSelect.onchange = () => {
        if (classSelect.value === '__custom__') {
            customInput.style.display = 'block';
            classSelect.style.display = 'none';
        } else {
            customInput.style.display = 'none';
            classSelect.style.display = 'block';
        }
        const selectedClass = classSelect.value === '__custom__' ? customInput.value : classSelect.value;
        colorPreview.dataset.className = selectedClass;
        updateColorPreview(colorPreview, selectedClass);
        debouncedUpdateRulesPreview();
    };
    
    customInput.oninput = () => {
        colorPreview.dataset.className = customInput.value;
        updateColorPreview(colorPreview, customInput.value);
        debouncedUpdateRulesPreview();
    };
    
    // Add "switch to custom" button next to dropdown
    const switchBtn = document.createElement('span');
    switchBtn.className = 'codicon codicon-edit';
    switchBtn.title = 'Use custom class name';
    switchBtn.style.cursor = 'pointer';
    switchBtn.style.padding = '4px';
    switchBtn.style.color = '#999';
    switchBtn.style.display = classSelect.value === '__custom__' ? 'none' : 'inline-block';
    switchBtn.onclick = () => {
        classSelect.value = '__custom__';
        classSelect.style.display = 'none';
        customInput.style.display = 'block';
        switchBtn.style.display = 'none';
        customInput.focus();
    };
    
    // Expression input
    const exprInput = document.createElement('input');
    exprInput.type = 'text';
    exprInput.placeholder = 'value > 100 && value < 200';
    exprInput.value = expression;
    exprInput.style.background = 'var(--vscode-input-background, #3c3c3c)';
    exprInput.style.color = 'var(--vscode-input-foreground, #cccccc)';
    exprInput.style.border = '1px solid var(--vscode-input-border, #454545)';
    exprInput.style.borderRadius = '3px';
    exprInput.style.padding = '4px 8px';
    exprInput.style.fontSize = '12px';
    exprInput.style.fontFamily = "'Consolas', 'Monaco', monospace";
    exprInput.oninput = () => debouncedUpdateRulesPreview();
    
    // Delete button
    const deleteBtn = document.createElement('span');
    deleteBtn.className = 'delete-btn codicon codicon-trash';
    deleteBtn.title = 'Delete rule';
    deleteBtn.onclick = () => {
        ruleItem.remove();
        debouncedUpdateRulesPreview();
    };
    
    ruleItem.appendChild(colorPreview);
    ruleItem.appendChild(classSelect);
    ruleItem.appendChild(customInput);
    ruleItem.appendChild(switchBtn);
    ruleItem.appendChild(exprInput);
    ruleItem.appendChild(deleteBtn);
    rulesList.appendChild(ruleItem);
}

function updateColorPreview(previewElement, className) {
    // Get computed style for this class
    const testDiv = document.createElement('div');
    testDiv.className = className;
    testDiv.style.display = 'none';
    document.body.appendChild(testDiv);
    const style = window.getComputedStyle(testDiv);
    previewElement.style.backgroundColor = style.backgroundColor || '#3c3c3c';
    previewElement.style.color = style.color || '#cccccc';
    document.body.removeChild(testDiv);
}

function updateRulesPreview() {
    if (!contextMenuColumn || !gridInstance) {
        return;
    }

    const preview = document.getElementById('rules-preview');
    const ruleItems = document.querySelectorAll('#rules-list .rule-item');
    
    // Collect all rules
    const rules = {};
    let hasValidRules = false;
    ruleItems.forEach(item => {
        const classSelect = item.querySelector('select');
        const customInput = item.querySelector('input[placeholder="custom-class-name"]');
        const exprInput = item.querySelector('input[placeholder*="value"]');
        
        let className = '';
        if (classSelect && classSelect.value === '__custom__') {
            className = customInput.value;
        } else if (classSelect) {
            className = classSelect.value;
        }
        
        if (className && exprInput.value) {
            rules[className] = exprInput.value;
            hasValidRules = true;
        }
    });
    
    if (!hasValidRules) {
        preview.textContent = 'No rules defined';
        return;
    }
    
    // Test rules against column data
    const matchingCounts = {};
    let totalCells = 0;
    
    // Pre-compile rule functions once for efficiency
    const compiledRules = {};
    for (const [className, expr] of Object.entries(rules)) {
        try {
            compiledRules[className] = Function('params', 'value', `return ${expr}`);
        } catch (e) {
            // Skip invalid expressions
        }
    }
    
    // Sample up to 10000 rows for preview performance
    const MAX_PREVIEW_ROWS = 10000;
    let sampled = false;
    
    gridInstance.forEachNode((node) => {
        if (totalCells >= MAX_PREVIEW_ROWS) {
            sampled = true;
            return;
        }
        if (node.data && node.data[contextMenuColumn] !== undefined) {
            totalCells++;
            const value = node.data[contextMenuColumn];
            
            for (const [className, fn] of Object.entries(compiledRules)) {
                try {
                    if (fn({ value, data: node.data }, value)) {
                        matchingCounts[className] = (matchingCounts[className] || 0) + 1;
                    }
                } catch (e) {
                    // Invalid expression
                }
            }
        }
    });
    
    // Display counts
    if (Object.keys(matchingCounts).length > 0) {
        const lines = Object.entries(matchingCounts).map(([className, count]) => 
            `${className}: ${count} / ${totalCells} cells`
        );
        if (sampled) {
            lines.push(`<em>(sampled first ${MAX_PREVIEW_ROWS.toLocaleString()} rows)</em>`);
        }
        preview.innerHTML = lines.join('<br>');
    } else {
        preview.textContent = sampled ? `No matches in first ${MAX_PREVIEW_ROWS.toLocaleString()} rows` : 'No cells match any rules';
    }
}

function debouncedUpdateRulesPreview() {
    clearTimeout(_rulesPreviewTimer);
    _rulesPreviewTimer = setTimeout(updateRulesPreview, RULES_PREVIEW_DEBOUNCE_MS);
}

function saveColumnSettings() {
    if (!contextMenuColumn || !gridInstance) {
        closeColumnSettingsEditor();
        return;
    }

    // Find the column definition (contextMenuColumn could be a field or colId)
    const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === contextMenuColumn);
    if (!colDef) {
        closeColumnSettingsEditor();
        return;
    }
    
    // Save properties from Properties tab
    const newField = document.getElementById('col-field').value;
    const headerName = document.getElementById('col-header-name').value.trim();
    const width = document.getElementById('col-width').value.trim();
    const valueGetterText = document.getElementById('col-value-getter').value.trim();
    const sortable = document.getElementById('col-sortable').checked;
    const editable = document.getElementById('col-editable').checked;
    const resizable = document.getElementById('col-resizable').checked;
    const dataType = document.getElementById('col-data-type').value;
    
    // Track if field changed for sidebar update later
    const oldField = colDef.field;
    const fieldChanged = newField && newField !== oldField;
    
    // Update field if changed
    if (fieldChanged) {
        // If changing field and no colId exists, set one to preserve identity
        if (!colDef.colId) {
            colDef.colId = contextMenuColumn;
        }
        colDef.field = newField;
    }
    
    // Update header name
    if (headerName && headerName !== colDef.field) {
        colDef.headerName = headerName;
    } else if (headerName === colDef.field) {
        delete colDef.headerName;
    }
    
    // Update width
    if (width) {
        colDef.width = parseInt(width, 10);
    } else {
        delete colDef.width;
    }
    
    // Update valueGetter
    if (valueGetterText) {
        colDef._valueGetterString = valueGetterText;
        // Create function from string
        try {
            colDef.valueGetter = compileGridValueGetterFn(valueGetterText);
        } catch (e) {
            console.error('Invalid valueGetter expression:', e);
            alert('Invalid formula syntax. Please check your JavaScript expression.');
            return;
        }
    } else {
        delete colDef.valueGetter;
        delete colDef._valueGetterString;
    }
    
    // Get defaults from grid options
    const defaults = gridOptions.defaultColDef || {};
    const defaultSortable = defaults.sortable !== undefined ? defaults.sortable : false;
    const defaultEditable = defaults.editable !== undefined ? defaults.editable : false;
    const defaultResizable = defaults.resizable !== undefined ? defaults.resizable : true;
    
    // Update sortable - only set if different from default
    if (sortable !== defaultSortable) {
        colDef.sortable = sortable;
    } else {
        delete colDef.sortable;
    }
    
    // Update editable - only set if different from default
    if (editable !== defaultEditable) {
        colDef.editable = editable;
    } else {
        delete colDef.editable;
    }
    
    // Update resizable - only set if different from default
    if (resizable !== defaultResizable) {
        colDef.resizable = resizable;
    } else {
        delete colDef.resizable;
    }
    
    // Update data type
    if (dataType) {
        colDef.cellDataType = dataType;
    } else {
        delete colDef.cellDataType;
    }
    
    // Collect all rules from Class Rules tab
    const ruleItems = document.querySelectorAll('#rules-list .rule-item');
    const rules = {};
    
    ruleItems.forEach(item => {
        const classSelect = item.querySelector('select');
        const customInput = item.querySelector('input[placeholder="custom-class-name"]');
        const exprInput = item.querySelector('input[placeholder*="value"]');
        
        let className = '';
        if (classSelect.value === '__custom__') {
            className = customInput.value;
        } else {
            className = classSelect.value;
        }
        
        if (className && exprInput.value) {
            rules[className] = exprInput.value;
        }
    });
    
    // Update cell class rules
    if (Object.keys(rules).length > 0) {
        // Store original string expressions for serialization
        colDef._cellClassRulesStrings = rules;
        // Convert string expressions to functions for AG Grid
        colDef.cellClassRules = buildCellClassRules(rules);
    } else {
        delete colDef.cellClassRules;
        delete colDef._cellClassRulesStrings;
    }
    
    // Update the grid with new column definitions
    gridInstance.setGridOption('columnDefs', gridOptions.columnDefs);
    
    // Force refresh to apply changes
    gridInstance.refreshCells({ force: true });
    
    // If field was changed, recreate sidebar to reflect new structure
    if (fieldChanged) {
        // Update xAxisColumn if it was pointing to this column (could be via oldField or colId)
        const colIdentifier = colDef.colId || oldField;
        if (xAxisColumn === oldField || xAxisColumn === colIdentifier) {
            xAxisColumn = newField;
        }
        createSidebarControls(gridOptions.columnDefs);
        // Set the X-axis dropdown to the correct value after recreation
        document.getElementById('x-axis-select').value = xAxisColumn;
    } else {
        // Update sidebar labels and X-axis dropdown if header name changed
        const colIdentifier = colDef.colId || colDef.field;
        const checkbox = document.getElementById(`col-${colIdentifier}`);
        if (checkbox) {
            const label = checkbox.nextElementSibling;
            if (label) {
                label.textContent = colDef.headerName || colDef.field;
            }
        }
        
        // Update X-axis dropdown option text
        const xAxisSelect = document.getElementById('x-axis-select');
        if (xAxisSelect) {
            const option = Array.from(xAxisSelect.options).find(opt => opt.value === colDef.field);
            if (option) {
                option.textContent = colDef.headerName || colDef.field;
            }
        }
    }
    
    console.log('Saved column settings for', contextMenuColumn, colDef);
    closeColumnSettingsEditor();
}

/** Displayed cell value of another column (used so copies are not aliases of the source field). */
function makeCopyVisibleValueGetterExpression(sourceColKey) {
    return (
        'params.api.getCellValue({ rowNode: params.node, colKey: ' +
        JSON.stringify(sourceColKey) +
        ' })'
    );
}

/**
 * Duplicate one column as its own field whose formula reads the source's visible values.
 * Mutates gridOptions.columnDefs; caller should applyGridOption + sidebar when batching.
 */
function copyColumnById(sourceId) {
    if (!sourceId || !gridOptions?.columnDefs) {
        return null;
    }

    const colDef = findGridColDefByMenuId(sourceId);
    if (!colDef) {
        console.error('Column definition not found:', sourceId);
        return null;
    }

    let copyNumber = 1;
    let newId = `${sourceId}_view${copyNumber}`;
    while (
        flattenGridColumnDefs(gridOptions.columnDefs).some(
            (c) => c.field === newId || (c.colId || c.field) === newId
        )
    ) {
        copyNumber++;
        newId = `${sourceId}_view${copyNumber}`;
    }

    const sourceColKey = colDef.colId || colDef.field;
    const expr = makeCopyVisibleValueGetterExpression(sourceColKey);
    let valueGetter;
    try {
        valueGetter = compileGridValueGetterFn(expr);
    } catch (e) {
        console.error('Column copy getter compile failed:', e);
        return null;
    }

    const newColDef = {
        colId: newId,
        field: newId,
        headerName: `${colDef.headerName || colDef.field} (Copy ${copyNumber})`,
        width: colDef.width,
        sortable: colDef.sortable,
        editable: colDef.editable,
        resizable: colDef.resizable,
        cellDataType: colDef.cellDataType,
        _copySourceColId: sourceColKey,
        _valueGetterString: expr,
        valueGetter
    };

    if (colDef._cellClassRulesStrings) {
        newColDef._cellClassRulesStrings = { ...colDef._cellClassRulesStrings };
        newColDef.cellClassRules = buildCellClassRules(newColDef._cellClassRulesStrings);
    }

    if (!insertGridColDefLeafAfterSibling(gridOptions.columnDefs, sourceId, newColDef)) {
        console.error('Could not insert column copy after', sourceId);
        return null;
    }

    return newId;
}

function copySelectedColumns() {
    if (selectedColumns.size === 0 || !gridInstance) {
        return;
    }
    const ordered = getSelectedColumnIdsInDisplayOrder();
    if (ordered.length === 0) {
        return;
    }

    const newIds = [];
    for (let i = 0; i < ordered.length; i++) {
        const nid = copyColumnById(ordered[i]);
        if (nid) {
            newIds.push(nid);
        }
    }
    if (newIds.length === 0) {
        return;
    }

    gridInstance.setGridOption('columnDefs', gridOptions.columnDefs.slice());
    createSidebarControls(gridOptions.columnDefs);
    for (let j = 0; j < newIds.length; j++) {
        selectedColumns.add(newIds[j]);
    }
    updateColumnSelectionUI();

    console.log('Copied columns:', ordered, '→', newIds);
}

function insertCustomColumn() {
    if (!gridInstance) {
        return;
    }
    if (typeof VsplotterComputedColumnEditor === 'undefined' || typeof VsplotterComputedPresets === 'undefined') {
        insertCustomColumnLegacy();
        return;
    }

    const headers =
        gridData && Array.isArray(gridData.headers)
            ? gridData.headers.slice()
            : gridData && gridData.data && gridData.data.length > 0
              ? Object.keys(gridData.data[0])
              : [];
    const computedIdChoices = flattenGridColumnDefs(gridOptions && gridOptions.columnDefs)
        .filter(c => c && c._valueGetterString && c.field)
        .map(c => c.field);
    const computedSet = new Set(computedIdChoices);

    VsplotterComputedColumnEditor.open({
        host: 'grid',
        title: 'New computed column',
        showIdSuffix: false,
        showDependsOn: false,
        prefix: '',
        columnChoices: headers,
        computedIdChoices: computedIdChoices,
        initial: {
            idSuffix: '',
            expr: '',
            source: '',
            dependsOn: [],
            transform: 'none'
        },
        editingFullId: null,
        onSave: function (norm) {
            let exprStr = '';
            if (norm.mode === 'source' && norm.source) {
                if (norm.transform && norm.transform !== 'none') {
                    exprStr = getGridFormulaPresetExpression(norm.transform, norm.source, computedSet);
                } else {
                    exprStr = gridValueReadExpr(norm.source, computedSet);
                }
            } else if (norm.mode === 'expr' && norm.expr) {
                exprStr = norm.expr;
            }
            if (!exprStr || !String(exprStr).trim()) {
                return;
            }
            let columnNumber = 1;
            let newField = 'CustomColumn';
            while (gridOptions.columnDefs?.some(c => c.field === newField)) {
                columnNumber++;
                newField = `CustomColumn${columnNumber}`;
            }
            const defaults = gridOptions.defaultColDef || {};
            const defaultSortable = defaults.sortable !== undefined ? defaults.sortable : false;
            const defaultEditable = defaults.editable !== undefined ? defaults.editable : false;
            const defaultResizable = defaults.resizable !== undefined ? defaults.resizable : true;
            let valueGetter;
            try {
                valueGetter = compileGridValueGetterFn(exprStr);
            } catch (e) {
                console.error('Computed column compile failed:', e);
                return;
            }
            const newColDef = {
                field: newField,
                headerName: newField,
                sortable: defaultSortable,
                editable: defaultEditable,
                resizable: defaultResizable,
                _valueGetterString: exprStr,
                valueGetter
            };
            if (contextMenuColumn) {
                const originalIndex = gridOptions.columnDefs.findIndex(
                    c => (c.colId || c.field) === contextMenuColumn
                );
                gridOptions.columnDefs.splice(originalIndex + 1, 0, newColDef);
            } else {
                gridOptions.columnDefs.push(newColDef);
            }
            gridInstance.setGridOption('columnDefs', gridOptions.columnDefs.slice());
            createSidebarControls(gridOptions.columnDefs);
            selectedColumns.add(newField);
            updateColumnSelectionUI();
            togglePlotButton();
            console.log('Inserted custom column:', newField);
        },
        onCancel: function () {}
    });
}

/** Fallback when shared editor scripts are not loaded. */
function insertCustomColumnLegacy() {
    if (!gridInstance) {
        return;
    }
    let columnNumber = 1;
    let newField = 'CustomColumn';
    while (gridOptions.columnDefs?.some(c => c.field === newField)) {
        columnNumber++;
        newField = `CustomColumn${columnNumber}`;
    }
    const defaults = gridOptions.defaultColDef || {};
    const defaultSortable = defaults.sortable !== undefined ? defaults.sortable : false;
    const defaultEditable = defaults.editable !== undefined ? defaults.editable : false;
    const defaultResizable = defaults.resizable !== undefined ? defaults.resizable : true;
    const newColDef = {
        field: newField,
        headerName: newField,
        sortable: defaultSortable,
        editable: defaultEditable,
        resizable: defaultResizable,
        _valueGetterString: '0',
        valueGetter: compileGridValueGetterFn('0')
    };
    if (contextMenuColumn) {
        const originalIndex = gridOptions.columnDefs.findIndex(c => (c.colId || c.field) === contextMenuColumn);
        gridOptions.columnDefs.splice(originalIndex + 1, 0, newColDef);
    } else {
        gridOptions.columnDefs.push(newColDef);
    }
    gridInstance.setGridOption('columnDefs', gridOptions.columnDefs.slice());
    createSidebarControls(gridOptions.columnDefs);
    selectedColumns.add(newField);
    updateColumnSelectionUI();
    togglePlotButton();
    contextMenuColumn = newField;
    openColumnSettingsEditor();
    console.log('Inserted custom column:', newField);
}

/** Set when the delete-column modal is open (webview sandbox disallows window.confirm). */
let pendingDeleteColumnKeys = [];

function closeDeleteColumnModal() {
    const el = document.getElementById('delete-column-modal');
    if (el) {
        el.style.display = 'none';
    }
    pendingDeleteColumnKeys = [];
}

function showDeleteColumnAlertModal(title, message) {
    const root = document.getElementById('delete-column-modal');
    const titleEl = document.getElementById('delete-column-modal-title');
    const msgEl = document.getElementById('delete-column-modal-message');
    const footConfirm = document.getElementById('delete-column-modal-footer-confirm');
    const footAlert = document.getElementById('delete-column-modal-footer-alert');
    if (!root || !titleEl || !msgEl || !footConfirm || !footAlert) {
        console.error(title, message);
        return;
    }
    titleEl.textContent = title;
    msgEl.textContent = message;
    footConfirm.style.display = 'none';
    footAlert.style.display = 'flex';
    root.style.display = 'flex';
}

/**
 * @param {{ name: string, key: string }[]} entries
 */
function openDeleteColumnConfirmModal(entries) {
    const root = document.getElementById('delete-column-modal');
    const titleEl = document.getElementById('delete-column-modal-title');
    const msgEl = document.getElementById('delete-column-modal-message');
    const footConfirm = document.getElementById('delete-column-modal-footer-confirm');
    const footAlert = document.getElementById('delete-column-modal-footer-alert');
    if (!root || !titleEl || !msgEl || !footConfirm || !footAlert) {
        return;
    }
    if (!entries || entries.length === 0) {
        return;
    }
    pendingDeleteColumnKeys = entries.map((e) => e.key);
    if (entries.length === 1) {
        titleEl.textContent = 'Delete column?';
        msgEl.textContent = `Delete column "${entries[0].name}"? This cannot be undone.`;
    } else {
        titleEl.textContent = `Delete ${entries.length} columns?`;
        msgEl.textContent =
            'This cannot be undone.\n\n' + entries.map((e) => `• ${e.name}`).join('\n');
    }
    footConfirm.style.display = 'flex';
    footAlert.style.display = 'none';
    root.style.display = 'flex';
}

function executePendingDeleteColumn() {
    const keys = pendingDeleteColumnKeys.slice();
    closeDeleteColumnModal();
    if (!keys.length || !gridInstance || !gridOptions?.columnDefs) {
        return;
    }
    let anyRemoved = false;
    for (let i = 0; i < keys.length; i++) {
        if (removeGridColDefLeafByKey(gridOptions.columnDefs, keys[i])) {
            anyRemoved = true;
            selectedColumns.delete(keys[i]);
        }
    }
    if (!anyRemoved) {
        showDeleteColumnAlertModal(
            'Cannot delete column',
            'Could not remove those columns from the layout.'
        );
        return;
    }
    if (keys.includes(xAxisColumn)) {
        if (gridOptions.columnDefs.length > 0) {
            const first = gridOptions.columnDefs[0];
            xAxisColumn =
                first.field !== undefined && first.field !== null && String(first.field).length > 0
                    ? first.field
                    : first.colId;
        }
    }
    gridInstance.setGridOption('columnDefs', gridOptions.columnDefs.slice());
    createSidebarControls(gridOptions.columnDefs);
    updateColumnSelectionUI();
    togglePlotButton();
    console.log('Deleted column(s):', keys);
}

function hideContextColumn() {
    if (selectedColumns.size === 0 || !gridInstance) {
        hideContextMenu();
        return;
    }
    const toHide = getSelectedColumnIdsInDisplayOrder();
    if (toHide.length === 0) {
        hideContextMenu();
        return;
    }
    const hideSet = new Set(toHide);
    if (typeof gridInstance.getColumnState === 'function') {
        const state = gridInstance.getColumnState();
        gridInstance.applyColumnState({
            state: state.map((s) => ({
                ...s,
                hide: hideSet.has(s.colId) ? true : s.hide
            })),
            applyOrder: true
        });
    } else {
        const columnStates = gridInstance.getColumnDefs().map((col) => {
            const colIdentifier = col.colId || col.field;
            return {
                ...col,
                hide: hideSet.has(colIdentifier) ? true : col.hide
            };
        });
        gridInstance.applyColumnState({ state: columnStates, applyOrder: false });
    }
    for (let i = 0; i < toHide.length; i++) {
        const id = toHide[i];
        const checkbox = document.getElementById(`col-${id}`);
        if (checkbox) {
            checkbox.checked = false;
        }
        selectedColumns.delete(id);
    }
    updateColumnSelectionUI();
    togglePlotButton();
    hideContextMenu();
}

/** Hide every leaf column not in the current plot selection; show and keep all selected columns visible. */
function hideOtherColumnsThanSelection() {
    if (selectedColumns.size === 0 || !gridInstance || !gridOptions?.columnDefs) {
        hideContextMenu();
        return;
    }
    const keepVisible = new Set(selectedColumns);
    const leafIds = new Set(
        flattenGridColumnDefs(gridOptions.columnDefs).map((c) => c.colId || c.field)
    );

    if (typeof gridInstance.getColumnState === 'function') {
        const state = gridInstance.getColumnState();
        gridInstance.applyColumnState({
            state: state.map((s) => {
                if (!leafIds.has(s.colId)) {
                    return s;
                }
                return {
                    ...s,
                    hide: !keepVisible.has(s.colId),
                };
            }),
            applyOrder: true,
        });
    } else {
        const columnStates = gridInstance.getColumnDefs().map((col) => {
            const colIdentifier = col.colId || col.field;
            if (!leafIds.has(colIdentifier)) {
                return col;
            }
            return {
                ...col,
                hide: !keepVisible.has(colIdentifier),
            };
        });
        gridInstance.applyColumnState({ state: columnStates, applyOrder: false });
    }

    document.querySelectorAll('#column-controls .column-toggle').forEach((div) => {
        const id = div.dataset.column;
        if (!id) {
            return;
        }
        const cb = div.querySelector("input[type='checkbox']");
        if (cb) {
            cb.checked = keepVisible.has(id);
        }
    });

    prunePlotSelectionToVisibleColumns();
    updateColumnSelectionUI();
    togglePlotButton();
    hideContextMenu();
}

function deleteColumn() {
    if (!gridInstance) {
        return;
    }
    const keys = getDeletableSelectedColumnIdsInDisplayOrder();
    if (keys.length === 0) {
        showDeleteColumnAlertModal(
            'Cannot delete column(s)',
            'Select one or more computed or copied columns to delete. Raw data columns cannot be removed.'
        );
        return;
    }
    const entries = keys.map((key) => {
        const colDef = findGridColDefByMenuId(key);
        const columnName = String(colDef?.headerName || colDef?.field || key);
        return { name: columnName, key };
    });
    hideContextMenu();
    openDeleteColumnConfirmModal(entries);
}

function filterColumnList(searchText) {
    // Check if regex is enabled
    const regexToggle = document.getElementById('column-regex-toggle');
    const caseToggle = document.getElementById('column-case-toggle');
    const wholeWordToggle = document.getElementById('column-wholeword-toggle');
    const useRegexMode = regexToggle ? regexToggle.classList.contains('active') : true;
    const caseSensitive = caseToggle ? caseToggle.classList.contains('active') : false;
    const matchWholeWord = wholeWordToggle ? wholeWordToggle.classList.contains('active') : false;

    // Try to use searchText as regex if enabled, fall back to string contains if invalid
    let useRegex = false;
    let regex = null;
    
    if (searchText && matchWholeWord) {
        // Whole word matching always uses regex
        try {
            const flags = caseSensitive ? '' : 'i';
            let pattern = searchText;
            
            // If not in regex mode, escape special characters
            if (!useRegexMode) {
                pattern = searchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            }
            
            // Add word boundaries
            pattern = `\\b${pattern}\\b`;
            regex = new RegExp(pattern, flags);
            useRegex = true;
        } catch (e) {
            // Invalid regex, will use string contains instead
            useRegex = false;
        }
    } else if (searchText && useRegexMode) {
        try {
            const flags = caseSensitive ? '' : 'i';
            regex = new RegExp(searchText, flags);
            useRegex = true;
        } catch (e) {
            // Invalid regex, will use string contains instead
            useRegex = false;
        }
    }

    document.querySelectorAll(".column-toggle").forEach(div => {
        if (div.dataset.column) {
            const label = div.querySelector("label");
            const columnLabel = label ? label.textContent : "";
            
            // Show if search matches the visible label text
            let matches = true; // Default to true when searchText is empty
            
            if (searchText) {
                if (matchWholeWord && !useRegexMode) {
                    // For non-regex whole word: exact match only
                    if (caseSensitive) {
                        matches = columnLabel === searchText;
                    } else {
                        matches = columnLabel.toLowerCase() === searchText.toLowerCase();
                    }
                } else if (useRegex && regex) {
                    matches = regex.test(columnLabel);
                } else {
                    const searchStr = caseSensitive ? searchText : searchText.toLowerCase();
                    const columnStr = caseSensitive ? columnLabel : columnLabel.toLowerCase();
                    matches = columnStr.includes(searchStr);
                }
            }
            div.style.display = matches ? "flex" : "none";
        }
    });
    filterGridColumns(searchText);
}

// Autofit visible columns
function autofitVisibleColumns(api = gridInstance) {
    if (api) {
        const allVisibleCols = api.getAllDisplayedColumns();
        api.autoSizeColumns(allVisibleCols.map(col => col.getColId()));
    }
}

/** Run deferred autofit once the first lazy block has real row data. */
function maybeAutofitLazyGridAfterFirstBlock() {
    if (!_lazyAutofitPending) {
        return;
    }
    _lazyAutofitPending = false;
    autofitVisibleColumns(gridInstance);
}

// Toggle Sidebar Collapse
let _lastSidebarWidth = null;

function toggleSidebar() {
    const sidebar = document.getElementById("sidebar");
    if (sidebar.classList.contains("collapsed")) {
        sidebar.classList.remove("collapsed");
        if (_lastSidebarWidth) {
            sidebar.style.width = _lastSidebarWidth;
        }
    } else {
        _lastSidebarWidth = sidebar.style.width || sidebar.offsetWidth + 'px';
        sidebar.style.width = '';
        sidebar.classList.add("collapsed");
    }
}

// Sidebar resize handle
(function initSidebarResize() {
    const handle = document.getElementById('sidebar-resize-handle');
    const sidebar = document.getElementById('sidebar');
    if (!handle || !sidebar) return;

    let startX, startWidth;

    handle.addEventListener('mousedown', (e) => {
        startX = e.clientX;
        startWidth = sidebar.offsetWidth;
        handle.classList.add('active');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';

        const onMouseMove = (e) => {
            const newWidth = startWidth + (e.clientX - startX);
            sidebar.style.width = newWidth + 'px';
        };

        const onMouseUp = () => {
            handle.classList.remove('active');
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
        };

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
    });
})();

// Show custom context menu
function showCustomContextMenu(x, y) {
    const columnContextMenu = document.getElementById('columnContextMenu');
    columnContextMenu.style.left = `${x}px`;
    columnContextMenu.style.top = `${y}px`;
    columnContextMenu.style.display = 'block';
}

function extendColumnSelectionFromAnchorTo(anchorId, endId) {
    if (!gridInstance || typeof gridInstance.getAllDisplayedColumns !== 'function') {
        return;
    }
    const displayed = gridInstance.getAllDisplayedColumns();
    const ids = displayed.map((c) => c.getColId());
    let ia = ids.indexOf(anchorId);
    const ib = ids.indexOf(endId);
    if (ib < 0) {
        return;
    }
    if (ia < 0) {
        ia = ib;
    }
    const lo = Math.min(ia, ib);
    const hi = Math.max(ia, ib);
    for (let i = lo; i <= hi; i++) {
        selectedColumns.add(ids[i]);
    }
    gridInstance.ensureColumnVisible(endId);
    updateColumnSelectionUI();
    togglePlotButton();
}

/**
 * Plot-column selection on sidebar name labels (visibility uses the checkbox).
 * Mirrors header behavior: Shift+click extends from columnSelectionAnchorColId along displayed grid order;
 * a normal click toggles membership and sets the anchor.
 */
function handleSidebarColumnLabelClick(event, colIdentifier) {
    if (!colIdentifier) {
        return;
    }
    if (event.shiftKey && columnSelectionAnchorColId != null && gridInstance) {
        extendColumnSelectionFromAnchorTo(columnSelectionAnchorColId, colIdentifier);
    } else {
        toggleColumnSelection(colIdentifier);
        columnSelectionAnchorColId = colIdentifier;
    }
}

function handleColumnHeaderClicked(params) {
    const shiftKey =
        lastAgGridHeaderClickShiftKey ||
        !!(params.event && params.event.shiftKey);
    lastAgGridHeaderClickShiftKey = false;

    const col = params.column;
    if (!col) {
        return;
    }
    const colId = typeof col.getColId === 'function' ? col.getColId() : col.colId;
    if (shiftKey && columnSelectionAnchorColId != null && gridInstance) {
        extendColumnSelectionFromAnchorTo(columnSelectionAnchorColId, colId);
    } else {
        toggleColumnSelection(params);
        columnSelectionAnchorColId = colId;
    }
}

// Function to enable/disable plot button based on selection
function togglePlotButton() {
    applyCliServePlotUi();
}

// Function to handle X-Axis change
function handleXAxisChange(event) {
    xAxisColumn = event.target.value;  // Update X-axis column selection
}

// Function to toggle column selection
function toggleColumnSelection(eventOrField) {
    let colId;
    
    // If triggered by AG Grid event
    if (eventOrField && typeof eventOrField === 'object' && eventOrField.column) {
        const col = eventOrField.column;
        colId = typeof col.getColId === 'function' ? col.getColId() : col.colId;
    }
    // If triggered manually (e.g., from sidebar label)
    else if (typeof eventOrField === 'string') {
        colId = eventOrField;
    } else {
        console.error("toggleColumnSelection: Unknown event or field", eventOrField);
        return;
    }
    
    if (!colId) {
        return;
    }

    if (selectedColumns.has(colId)) {
        selectedColumns.delete(colId);
    } else {
        selectedColumns.add(colId);
    }

    if (gridInstance) {
        gridInstance.ensureColumnVisible(colId);
    }

    updateColumnSelectionUI();
    togglePlotButton();
}

function isVsCodeEnvironment() {
    return typeof acquireVsCodeApi === 'function';
}

/** True for `vsplotter plot|grid|dash` offline HTML (stub acquireVsCodeApi, no extension host). */
function isCliOfflineMode() {
    return typeof window !== 'undefined' && !!window.__VSPLOTTER_CLI_KIND__;
}

let gridCsvDelimiter = ',';
const csvWaiter = (typeof VSPlotterCsvExport !== 'undefined' && VSPlotterCsvExport.createWaiter)
    ? VSPlotterCsvExport.createWaiter()
    : { dispatch: function () { return false; }, waitFor: function () { return Promise.resolve({}); } };

function syncCsvDelimiterFromPayload(raw) {
    if (!raw) {
        return;
    }
    const Csv = typeof VSPlotterCsvExport !== 'undefined' ? VSPlotterCsvExport : null;
    const resolve = Csv && Csv.resolveDelimiter
        ? Csv.resolveDelimiter
        : function (v) { return v && v !== 'auto' ? v : ','; };
    if (raw.csvDelimiter) {
        gridCsvDelimiter = resolve(raw.csvDelimiter);
    } else if (raw.userSettings && raw.userSettings.csvDelimiter) {
        gridCsvDelimiter = resolve(raw.userSettings.csvDelimiter);
    }
}

function gridCsvApi() {
    return typeof VSPlotterCsvExport !== 'undefined' ? VSPlotterCsvExport : null;
}

function gridExportBasename() {
    const Csv = gridCsvApi();
    const el = document.getElementById('file-path-text');
    return Csv ? Csv.exportBasename(el && el.textContent) : 'grid';
}

function isGridRowNumberColumn(col) {
    if (!col) {
        return false;
    }
    const id = typeof col.getColId === 'function' ? col.getColId() : '';
    return id === 'ag-Grid-RowNumbersColumn';
}

function assembleGridCsv() {
    if (!gridInstance || typeof gridInstance.getAllDisplayedColumns !== 'function') {
        return null;
    }
    const displayed = gridInstance.getAllDisplayedColumns() || [];
    const cols = displayed.filter(function (c) {
        return !isGridRowNumberColumn(c);
    });
    if (cols.length === 0) {
        return { headers: [], rows: [], delimiter: gridCsvDelimiter, basename: gridExportBasename() };
    }
    const headers = cols.map(function (c) {
        const def = c.getColDef ? c.getColDef() : {};
        return def.headerName || c.getColId();
    });
    const colIds = cols.map(function (c) { return c.getColId(); });
    const rows = [];
    gridInstance.forEachNodeAfterFilterAndSort(function (node) {
        if (!node || node.group || !node.data) {
            return;
        }
        rows.push(colIds.map(function (id) { return getColumnValue(id, node); }));
    });
    return {
        headers: headers,
        rows: rows,
        delimiter: gridCsvDelimiter,
        basename: gridExportBasename()
    };
}

function setGridLoadingStatus(msg) {
    const el = document.getElementById('loading-status');
    if (!el) {
        return;
    }
    el.style.display = msg ? 'inline' : 'none';
    el.textContent = msg || '';
}

function gridExportStatus(msg) {
    setGridLoadingStatus(msg);
    if (msg) {
        setTimeout(function () {
            const el = document.getElementById('loading-status');
            if (el && el.textContent === msg) {
                el.textContent = '';
                el.style.display = 'none';
            }
        }, 4000);
    }
}

async function confirmGridCsvCopyIfNeeded(rowCount) {
    const Csv = gridCsvApi();
    const max = (Csv && Csv.COPY_MAX_ROWS) || 200000;
    const confirmAt = (Csv && Csv.COPY_CONFIRM_ROWS) || 50000;
    if (rowCount > max) {
        if (isCliOfflineMode()) {
            alert(rowCount.toLocaleString() + ' rows is too large to copy. Use Export visible data as CSV instead.');
        } else if (vscode) {
            vscode.postMessage({ command: 'csvCopyTooLarge', rowCount: rowCount });
        }
        return false;
    }
    if (rowCount > confirmAt) {
        if (isCliOfflineMode()) {
            return window.confirm('Copy ' + rowCount.toLocaleString() + ' rows to the clipboard? Large copies can freeze the browser.');
        }
        if (!vscode) {
            return false;
        }
        vscode.postMessage({ command: 'confirmCsvCopy', rowCount: rowCount });
        const res = await csvWaiter.waitFor('csvCopyConfirmResult');
        return !!(res && res.ok);
    }
    return true;
}

function postLazyGridCsvExport(save) {
    if (!vscode || !lazyGridConfig) {
        return false;
    }
    const assembled = assembleGridCsv();
    const headers = assembled && assembled.headers ? assembled.headers : (gridData && gridData.headers) || [];
    const view = getLazyGridViewState();
    vscode.postMessage({
        command: 'vsplotterLazyGridExportCsv',
        save: !!save,
        headers: headers,
        delimiter: gridCsvDelimiter || ',',
        sortModel: view.sortModel,
        quickFilterText: view.quickFilterText
    });
    gridExportStatus(save ? 'Saving…' : 'Copying…');
    return true;
}

async function copyGridDataAsCsv() {
    if (lazyGridConfig) {
        postLazyGridCsvExport(false);
        return;
    }
    const Csv = gridCsvApi();
    if (!Csv) {
        gridExportStatus('CSV export unavailable');
        return;
    }
    const assembled = assembleGridCsv();
    if (!assembled) {
        gridExportStatus('No grid to export');
        return;
    }
    const n = assembled.rows.length;
    if (!(await confirmGridCsvCopyIfNeeded(n))) {
        gridExportStatus(n > ((Csv && Csv.COPY_MAX_ROWS) || 200000) ? 'Too many rows — use Save' : 'Copy cancelled');
        return;
    }
    const text = Csv.serializeCsvRows([assembled.headers].concat(assembled.rows), {
        delimiter: assembled.delimiter,
        bom: false
    });
    const toast = 'Copied ' + n.toLocaleString() + ' rows to clipboard';
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            gridExportStatus(toast);
            return;
        }
    } catch (err) {
        /* fall through */
    }
    if (isCliOfflineMode() || !vscode) {
        gridExportStatus('Copy failed');
        return;
    }
    vscode.postMessage({ command: 'copyToClipboard', data: { text: text, toast: toast } });
    gridExportStatus(toast);
}

async function saveGridDataAsCsv() {
    if (lazyGridConfig) {
        postLazyGridCsvExport(true);
        return;
    }
    const Csv = gridCsvApi();
    if (!Csv) {
        gridExportStatus('CSV export unavailable');
        return;
    }
    const assembled = assembleGridCsv();
    if (!assembled) {
        gridExportStatus('No grid to export');
        return;
    }
    const n = assembled.rows.length;
    if (isCliOfflineMode() || !vscode) {
        Csv.downloadCsvBlob(assembled.basename, assembled.headers, assembled.rows, {
            delimiter: assembled.delimiter,
            bom: true
        });
        gridExportStatus('Downloaded ' + n.toLocaleString() + ' rows');
        return;
    }
    gridExportStatus('Saving ' + n.toLocaleString() + ' rows…');
    const result = await Csv.pipeCsvToHost(
        function (msg) { vscode.postMessage(msg); },
        csvWaiter,
        assembled.basename,
        assembled.headers,
        assembled.rows,
        { delimiter: assembled.delimiter, bom: true },
        n
    );
    if (result && result.ok) {
        gridExportStatus('Saved ' + n.toLocaleString() + ' rows');
    } else if (result && result.cancelled) {
        gridExportStatus('Save cancelled');
    } else {
        gridExportStatus((result && result.error) || 'Save failed');
    }
}

let liveRefreshWorkspaceEnabled = false;
let liveRefreshPanelEnabled = undefined;

function syncLiveRefreshFromPayload(raw) {
    if (!raw) {
        return;
    }
    if (raw.liveRefreshEnabled === true) {
        liveRefreshWorkspaceEnabled = true;
    } else if (raw.liveRefreshEnabled === false) {
        liveRefreshWorkspaceEnabled = false;
    }
    if (raw.liveRefreshPanelEnabled === true || raw.liveRefreshPanelEnabled === false) {
        liveRefreshPanelEnabled = raw.liveRefreshPanelEnabled;
    }
}

function isGridLiveRefreshActive() {
    if (liveRefreshPanelEnabled === true) {
        return true;
    }
    if (liveRefreshPanelEnabled === false) {
        return false;
    }
    return liveRefreshWorkspaceEnabled === true;
}

function toggleGridLiveRefresh() {
    if (!isVsCodeEnvironment() || !vscode) {
        return;
    }
    const next = !isGridLiveRefreshActive();
    liveRefreshPanelEnabled = next;
    vscode.postMessage({ command: 'setLiveRefresh', enabled: next });
    updateGridLiveRefreshUi();
}

function requestRefreshGrid() {
    if (!isVsCodeEnvironment() || !vscode) {
        return;
    }
    vscode.postMessage({ command: 'refreshGrid' });
}

function formatGridLiveRefreshAgo(ms) {
    const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (sec < 5) {
        return 'just now';
    }
    if (sec < 60) {
        return sec + 's ago';
    }
    return Math.round(sec / 60) + 'm ago';
}

function updateGridLiveRefreshUi() {
    const btn = document.getElementById('btn-live-refresh');
    const label = document.getElementById('live-refresh-label');
    const status = document.getElementById('live-refresh-status');
    if (!btn || !label) {
        return;
    }
    const active = isGridLiveRefreshActive();
    btn.classList.toggle('active', active);
    label.textContent = active ? 'Live on' : 'Live off';
    if (status && !status.dataset.lastMsg) {
        status.textContent = active ? 'Watching file for changes' : '';
    }
}

function handleVSCodeMessage(message) {
    if (csvWaiter.dispatch(message)) {
        return;
    }

    if (isVsCodeEnvironment()) {
        if (message.command === 'vsplotterGridGetRowsResult') {
            const pending = _lazyGetRowsPending.get(message.requestId);
            if (pending) {
                _lazyGetRowsPending.delete(message.requestId);
                if (message.error) {
                    console.error('Lazy grid block fetch failed:', message.error);
                    pending.fail();
                } else {
                    if (lazyGridConfig && typeof message.totalRows === 'number') {
                        lazyGridConfig.totalRows = message.totalRows;
                        const el = document.getElementById('row-count-text');
                        if (el) {
                            el.textContent = message.totalRows.toLocaleString() + ' (lazy)';
                        }
                        const statusEl = document.getElementById('loading-status');
                        if (statusEl && /Filtering rows|Loading rows/.test(statusEl.textContent || '')) {
                            setGridLoadingStatus('');
                        }
                    }
                    pending.success(message.rows || [], message.lastRow);
                    maybeAutofitLazyGridAfterFirstBlock();
                }
            }
            return;
        }
        switch (message.command) {
            case 'createGrid':
                // Update file info display
                if (message.data.filename) {
                    const el = document.getElementById('file-path-text');
                    el.textContent = message.data.filename;
                    el.title = message.data.filename;
                }
                if (message.data.rowCount !== undefined) {
                    const suffix = message.data.truncatedPreview && message.data.totalRows
                        ? ` of ${Number(message.data.totalRows).toLocaleString()} (preview)`
                        : '';
                    document.getElementById('row-count-text').textContent =
                        message.data.rowCount.toLocaleString() + suffix;
                }
                if (message.data.userSettings) {
                    message.data.gridOptions = deepMerge(message.data.userSettings.gridOptions, message.data.gridOptions);
                    message.data.userOptions = deepMerge(message.data.userSettings.gridUserOptions, message.data.userOptions);
                }
                applyUserOptions(message.data.userOptions);
                syncCsvDelimiterFromPayload(message.data);
                createGrid(message.data.data, message.data.gridOptions);
                if (message.data.statistics) {
                    renderStatistics(message.data.statistics);
                }
                syncRegexModeUiFromToggle();
                syncLiveRefreshFromPayload(message.data);
                updateGridLiveRefreshUi();
                break;
            case 'createGridInfinite': {
                if (message.data.filename) {
                    const el = document.getElementById('file-path-text');
                    el.textContent = message.data.filename;
                    el.title = message.data.filename;
                }
                if (message.data.rowCount !== undefined) {
                    document.getElementById('row-count-text').textContent =
                        message.data.rowCount.toLocaleString() + ' (lazy)';
                }
                if (message.data.userSettings) {
                    message.data.gridOptions = deepMerge(message.data.userSettings.gridOptions, message.data.gridOptions);
                    message.data.userOptions = deepMerge(message.data.userSettings.gridUserOptions, message.data.userOptions);
                }
                applyUserOptions(message.data.userOptions);
                syncCsvDelimiterFromPayload(message.data);
                _lazyPendingQuickFilter = '';
                const lazyMeta = message.data.lazyGrid || {};
                createGrid(message.data.data, message.data.gridOptions, 'grid-container', {
                    enabled: true,
                    blockSize: lazyMeta.blockSize || message.data.lazyBlockSize || 100,
                    totalRows: lazyMeta.totalRows || message.data.rowCount || 0,
                    chunkBase: lazyMeta.chunkBase || null,
                    chunkSize: lazyMeta.chunkSize || 0
                });
                const loadingEl = document.getElementById('loading-status');
                if (loadingEl) {
                    loadingEl.style.display = 'inline';
                    loadingEl.textContent = 'Lazy mode — rows load as you scroll';
                    setTimeout(() => { loadingEl.textContent = ''; loadingEl.style.display = 'none'; }, 4000);
                }
                syncRegexModeUiFromToggle();
                syncLiveRefreshFromPayload(message.data);
                updateGridLiveRefreshUi();
                break;
            }
            case 'createGridInit': {
                // Progressive loading: create grid with metadata immediately
                _pendingGridInit = message.data;
                _pendingGridInit._loadedRows = 0;
                if (message.data.filename) {
                    const el = document.getElementById('file-path-text');
                    el.textContent = message.data.filename;
                    el.title = message.data.filename;
                }
                if (message.data.totalRows !== undefined) {
                    document.getElementById('row-count-text').textContent = message.data.totalRows.toLocaleString();
                }
                // Show loading indicator
                const loadingEl = document.getElementById('loading-status');
                if (loadingEl) {
                    loadingEl.style.display = 'inline';
                    loadingEl.textContent = `Loading 0 of ${message.data.totalRows.toLocaleString()} rows...`;
                }
                // Prepare grid options and create grid with empty data
                if (_pendingGridInit.userSettings) {
                    _pendingGridInit.gridOptions = deepMerge(_pendingGridInit.userSettings.gridOptions, _pendingGridInit.gridOptions);
                    _pendingGridInit.userOptions = deepMerge(_pendingGridInit.userSettings.gridUserOptions, _pendingGridInit.userOptions);
                }
                applyUserOptions(_pendingGridInit.userOptions);
                syncCsvDelimiterFromPayload(_pendingGridInit);
                createGrid(_pendingGridInit.data, _pendingGridInit.gridOptions);
                syncRegexModeUiFromToggle();
                break;
            }
            case 'createGridChunk': {
                // Progressive loading: append rows to existing grid
                if (_pendingGridInit && gridInstance) {
                    const rows = message.data.rows;
                    gridInstance.applyTransaction({ add: rows });
                    _pendingGridInit._loadedRows += rows.length;
                    const loadingEl = document.getElementById('loading-status');
                    if (loadingEl) {
                        loadingEl.textContent = `Loading ${_pendingGridInit._loadedRows.toLocaleString()} of ${_pendingGridInit.totalRows.toLocaleString()} rows...`;
                    }
                }
                break;
            }
            case 'createGridComplete': {
                // Progressive loading: finalize
                if (_pendingGridInit) {
                    const init = _pendingGridInit;
                    _pendingGridInit = null;
                    const loadingEl = document.getElementById('loading-status');
                    if (loadingEl) {
                        loadingEl.textContent = '';
                        loadingEl.style.display = 'none';
                    }
                    if (init.statistics) {
                        renderStatistics(init.statistics);
                    }
                }
                break;
            }
            case 'plotFromGridProgress': {
                if (typeof message.message === 'string' && message.message) {
                    setGridLoadingStatus(message.message);
                }
                break;
            }
            case 'plotFromGridDone': {
                if (message.error) {
                    gridExportStatus('Plot failed');
                    break;
                }
                const n = Number(message.rowCount);
                const doneMsg = Number.isFinite(n)
                    ? 'Opened plot (' + n.toLocaleString() + ' rows)'
                    : 'Opened plot';
                gridExportStatus(doneMsg);
                break;
            }
            case 'gridDataReplace': {
                const payload = message.data;
                if (!payload || !gridInstance) {
                    break;
                }
                if (payload.filename) {
                    const el = document.getElementById('file-path-text');
                    if (el) {
                        el.textContent = payload.filename;
                        el.title = payload.filename;
                    }
                }
                if (payload.rowCount !== undefined) {
                    const rc = document.getElementById('row-count-text');
                    if (rc) {
                        rc.textContent = payload.rowCount.toLocaleString();
                    }
                }
                if (payload.data && Array.isArray(payload.data.rowData)) {
                    gridInstance.setGridOption('rowData', payload.data.rowData);
                }
                if (payload.statistics) {
                    renderStatistics(payload.statistics);
                }
                syncCsvDelimiterFromPayload(payload);
                syncLiveRefreshFromPayload(payload);
                updateGridLiveRefreshUi();
                break;
            }
            case 'liveRefreshStatus': {
                const status = document.getElementById('live-refresh-status');
                if (!status) {
                    break;
                }
                if (message.ok && message.updatedAt) {
                    status.dataset.lastMsg = '1';
                    status.textContent = 'Updated ' + formatGridLiveRefreshAgo(message.updatedAt);
                } else if (message.error) {
                    status.dataset.lastMsg = '1';
                    status.textContent = 'Refresh failed';
                }
                break;
            }
            case 'liveRefreshConfig': {
                if (message.workspaceEnabled === true || message.workspaceEnabled === false) {
                    liveRefreshWorkspaceEnabled = message.workspaceEnabled;
                }
                if (message.panelEnabled === true || message.panelEnabled === false) {
                    liveRefreshPanelEnabled = message.panelEnabled;
                } else if (message.panelEnabled === undefined || message.panelEnabled === null) {
                    liveRefreshPanelEnabled = undefined;
                }
                updateGridLiveRefreshUi();
                break;
            }
            case 'triggerPlotSelectedColumns':
                plotSelectedColumns();
                break;
            case 'vsplotterGridChartContext': {
                try {
                    if (!gridInstance) {
                        vscode.postMessage({
                            command: 'vsplotterGridChartContextResult',
                            requestId: message.requestId,
                            error: 'Grid not ready'
                        });
                        break;
                    }
                    vscode.postMessage({
                        command: 'vsplotterGridChartContextResult',
                        requestId: message.requestId,
                        columns: getGridChartContextColumns()
                    });
                } catch (e) {
                    vscode.postMessage({
                        command: 'vsplotterGridChartContextResult',
                        requestId: message.requestId,
                        error: e && e.message ? e.message : String(e)
                    });
                }
                break;
            }
            case 'vsplotterGridExtractPlotData': {
                const rid = message.requestId;
                try {
                    const x = message.x;
                    const y = message.y;
                    if (!x || !Array.isArray(y)) {
                        vscode.postMessage({
                            command: 'vsplotterGridExtractPlotDataResult',
                            requestId: rid,
                            error: 'Invalid x or y'
                        });
                        break;
                    }
                    if (lazyGridConfig) {
                        const view = getLazyGridViewState();
                        vscode.postMessage({
                            command: 'vsplotterGridExtractPlotDataResult',
                            requestId: rid,
                            lazyExtract: true,
                            sortModel: view.sortModel,
                            quickFilterText: view.quickFilterText
                        });
                        break;
                    }
                    const built = buildFilteredPlotFileDataForFields(x, y);
                    if (built.error || !built.filteredData) {
                        vscode.postMessage({
                            command: 'vsplotterGridExtractPlotDataResult',
                            requestId: rid,
                            error: built.error || 'Extraction failed'
                        });
                        break;
                    }
                    vscode.postMessage({
                        command: 'vsplotterGridExtractPlotDataResult',
                        requestId: rid,
                        filteredData: built.filteredData
                    });
                } catch (e) {
                    vscode.postMessage({
                        command: 'vsplotterGridExtractPlotDataResult',
                        requestId: rid,
                        error: e && e.message ? e.message : String(e)
                    });
                }
                break;
            }
            case 'updateData':
                document.getElementById('data').innerText = message.data;
                break;
            case 'createPlot':
                createPlot(message.data.data, message.data.settings);
                break;
            case 'plotExprAnalyzed':
                if (
                    typeof VsplotterComputedColumnEditor !== 'undefined' &&
                    VsplotterComputedColumnEditor.handlePlotExprAnalyzed
                ) {
                    VsplotterComputedColumnEditor.handlePlotExprAnalyzed(message);
                }
                break;
            case 'gridSettingsSaveResult':
                handleGridSettingsSaveResult(message);
                break;
        }
    } else {
        console.error("Unable to handle VSCode messages in local environment");
    }
}

function plotColumns(xAxisColumn, selectedColumns) {

    // Map column identifiers to field names (for data extraction) and display names (for labels)
    const getFieldName = (identifier) => {
        const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === identifier);
        return colDef ? colDef.field : identifier;
    };
    
    const getDisplayName = (identifier) => {
        const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === identifier);
        return colDef ? (colDef.headerName || colDef.field) : identifier;
    };
    
    const xAxisField = getFieldName(xAxisColumn);
    const yAxisFields = selectedColumns.map(col => getFieldName(col));
    
    const xAxisLabel = getDisplayName(xAxisColumn);
    const yAxisLabels = selectedColumns.map(col => getDisplayName(col));
    
    console.log("Plotting columns - X-Axis:", xAxisColumn, "→", xAxisField, "(", xAxisLabel, ")", 
                "Y-Axes:", Array.from(selectedColumns), "→", yAxisFields, "(", yAxisLabels, ")");

    // IDE: open a chart webview via the extension host.
    // CLI offline HTML stubs acquireVsCodeApi for init only — plot in-browser like true standalone.
    if (isVsCodeEnvironment() && !isCliOfflineMode()) {
        // Lazy grids hold only a scroll cache (and an empty host fileData shell).
        // Ask the host to read selected source columns from the offset index.
        const postLazyPlotFromGrid = function () {
            const view = getLazyGridViewState();
            setGridLoadingStatus('Reading plot columns from grid…');
            const post = function () {
                vscode.postMessage({
                    command: 'plotFromGrid',
                    data: {
                        x: xAxisField,
                        y: yAxisFields,
                        xLabel: xAxisLabel,
                        yLabels: yAxisLabels,
                        lazy: true,
                        sortModel: view.sortModel,
                        quickFilterText: view.quickFilterText
                    }
                });
            };
            // Paint the status line before the host starts the (long) column read.
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(function () { setTimeout(post, 0); });
            } else {
                setTimeout(post, 0);
            }
        };
        if (isInfiniteOrLazyGrid()) {
            postLazyPlotFromGrid();
            return;
        }

        // Get row data from grid if any filters are active OR if any columns are computed
        let dataToPlot = null;
        
        if (gridInstance) {
            // Check if any filters are active
            const filterModel = gridInstance.getFilterModel();
            const hasActiveFilters = Object.keys(filterModel).length > 0;
            
            // Check if any selected columns are computed (custom formulas)
            const allColumnIds = [xAxisColumn, ...selectedColumns];
            const hasComputedColumns = allColumnIds.some(id => {
                const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === id);
                return colDef && colDef._valueGetterString;
            });
            
            if (hasActiveFilters || hasComputedColumns) {
                const built = buildFilteredPlotFileDataForFields(xAxisColumn, Array.from(selectedColumns));
                const extractedCount = built.filteredData ? gridPlotRowCount(built.filteredData) : 0;
                if (extractedCount > 0) {
                    dataToPlot = built.filteredData;
                    console.log(
                        `Plotting ${extractedCount} filtered rows with ${built.filteredData.headers.length} columns (out of ${gridPlotRowCount(gridData)} total rows)`
                    );
                } else if (gridPlotRowCount(gridData) === 0) {
                    // Empty client extract + empty embedded data: this is a lazy shell
                    // that missed infinite-row-model detection. Do not post 0 rows.
                    postLazyPlotFromGrid();
                    return;
                } else {
                    console.warn('Plot extraction failed or matched 0 rows:', built.error);
                    dataToPlot = built.filteredData || { headers: [], rowData: [] };
                }
            } else {
                console.log(`Using original file data (no filters or computed columns)`);
            }
        }

        vscode.postMessage({ 
            command: 'plotFromGrid', 
            data: {
                x: xAxisField,
                y: yAxisFields,
                xLabel: xAxisLabel,
                yLabels: yAxisLabels,
                filteredData: dataToPlot
            } 
        });
    }
    else {
        if (isCliChunkLazyGrid()) {
            plotColumnsViaCliServe(xAxisField, yAxisFields, xAxisLabel, yAxisLabels);
            return;
        }
        // Standalone / CLI: extract from grid if computed columns (or filters) are present
        const allColumnIds = [xAxisColumn, ...selectedColumns];
        const hasComputedColumns = allColumnIds.some(id => {
            const colDef = gridOptions.columnDefs?.find(c => (c.colId || c.field) === id);
            return colDef && colDef._valueGetterString;
        });
        const hasActiveFilters = !!(gridInstance && Object.keys(gridInstance.getFilterModel() || {}).length);
        
        let dataToPlot = null;
        if ((hasComputedColumns || hasActiveFilters) && gridInstance) {
            const built = buildFilteredPlotFileDataForFields(xAxisColumn, Array.from(selectedColumns));
            dataToPlot = built.filteredData || null;
        }
        
        openPlotInNewTab(xAxisField, yAxisFields, xAxisLabel, yAxisLabels, dataToPlot);
    }
}

// Function to plot the selected columns
function plotSelectedColumns() {
    if (selectedColumns.size === 0 || !xAxisColumn) {
        console.error("No columns selected or X-Axis not set.");
        return;
    }

    plotColumns(xAxisColumn, Array.from(selectedColumns));
}

// Create a default options object from the given settings
function toPlotOptions(settings, enumLabels) {
    const opts = settings.opts || {};
    const labelsMap = enumLabels || {};
    
    // Get labels from series if provided, otherwise use field names
    const xLabel = opts.series?.[0]?.label || settings.x;
    const yLabels = opts.series?.slice(1).map(s => s.label) || settings.y;
    
    const defaultTitle = (settings.x === ROW_NUM_NAME) ? yLabels.join(', ') : `${yLabels.join(', ')} vs ${xLabel}`;
    const title = opts.title || defaultTitle;

    const enumeratedY = settings.y.filter(name => Array.isArray(labelsMap[name]) && labelsMap[name].length > 0);
    const numericY = settings.y.filter(name => !enumeratedY.includes(name));
    const xIsEnum = Array.isArray(labelsMap[settings.x]) && labelsMap[settings.x].length > 0;

    // No enums: keep the classic single-Y-scale layout used by standalone for years.
    if (enumeratedY.length === 0 && !xIsEnum) {
        return {
            title: title,
            id: 'chart',
            width: opts.width || 800,
            height: opts.height || 400,
            scales: opts.scales || {
                x: { time: false },
                y: { auto: true }
            },
            series: opts.series || [{ label: settings.x }].concat(settings.y.map((name, index) => {
                const colorIndex = index % DEFAULT_COLORS.length;
                return {
                    label: yLabels[index] || name,
                    stroke: DEFAULT_COLORS[colorIndex][0],
                    fill: DEFAULT_COLORS[colorIndex][1]
                };
            })),
            axes: opts.axes || [
                {
                    stroke: '#fff',
                    grid: { stroke: '#333' },
                    ticks: { stroke: '#fff', font: '12px Arial' }
                },
                {
                    stroke: '#fff',
                    grid: { stroke: '#333' },
                    ticks: { stroke: '#fff', font: '12px Arial' },
                    label: yLabels.join(', ')
                }
            ],
            legend: opts.legend || {
                show: true,
                position: 'top',
                labels: {
                    color: '#fff'
                }
            }
        };
    }

    const scales = {
        x: { time: false },
        numeric: { auto: true }
    };
    if (xIsEnum) {
        scales.x.range = [0, Math.max(1, labelsMap[settings.x].length - 1)];
    }
    enumeratedY.forEach(name => {
        scales[name] = { range: [0, Math.max(1, labelsMap[name].length - 1)] };
    });

    const series = [{ label: xLabel }].concat(settings.y.map((name, index) => {
        const colorIndex = index % DEFAULT_COLORS.length;
        const fromOpts = opts.series && opts.series[index + 1];
        return {
            label: (fromOpts && fromOpts.label) || yLabels[index] || name,
            stroke: (fromOpts && fromOpts.stroke) || DEFAULT_COLORS[colorIndex][0],
            fill: (fromOpts && fromOpts.fill) || DEFAULT_COLORS[colorIndex][1],
            scale: enumeratedY.includes(name) ? name : 'numeric'
        };
    }));

    const axes = [
        {
            scale: 'x',
            label: xLabel,
            stroke: '#fff',
            grid: { stroke: '#333' },
            ticks: { stroke: '#fff', font: '12px Arial' }
        }
    ];
    if (numericY.length > 0) {
        axes.push({
            scale: 'numeric',
            label: numericY.map((n) => yLabels[settings.y.indexOf(n)] || n).join(', '),
            stroke: '#fff',
            grid: { stroke: '#333' },
            ticks: { stroke: '#fff', font: '12px Arial' }
        });
    }
    enumeratedY.forEach(name => {
        axes.push({
            scale: name,
            label: yLabels[settings.y.indexOf(name)] || name,
            stroke: '#fff',
            grid: { stroke: '#333' },
            ticks: { stroke: '#fff', font: '12px Arial' },
            side: 1
        });
    });
    
    return {
        title: title,
        id: 'chart',
        width: opts.width || 800,
        height: opts.height || 400,
        scales: scales,
        series: series,
        axes: axes,
        legend: opts.legend || {
            show: true,
            position: 'top',
            labels: {
                color: '#fff'
            }
        }
    };
}

/**
 * Mirror IDE processFileData enum path for one column: numeric → numbers,
 * non-numeric → sorted unique labels + index series (row-aligned; nulls stay null).
 */
function enumerateColumnValues(values) {
    const nonEmpty = values.find(v => v !== null && v !== undefined && v !== '');
    if (nonEmpty === undefined) {
        return { data: values.map(() => null), labels: null };
    }
    const looksNumeric =
        typeof nonEmpty === 'number' ||
        (typeof nonEmpty === 'string' && nonEmpty.trim() !== '' && !isNaN(Number(nonEmpty)));

    if (looksNumeric) {
        return {
            data: values.map(v => {
                if (v === null || v === undefined || v === '') {
                    return null;
                }
                const n = typeof v === 'number' ? v : Number(v);
                return Number.isFinite(n) ? n : null;
            }),
            labels: null
        };
    }

    const unique = [...new Set(values)].sort();
    const labels = unique.filter(label => typeof label === 'string').map(label => String(label));
    return {
        data: values.map(v => {
            if (v === null || v === undefined) {
                return null;
            }
            const idx = unique.indexOf(v);
            return idx >= 0 ? idx : null;
        }),
        labels: labels.length > 0 ? labels : unique.map(l => (l == null ? '' : String(l)))
    };
}

function buildEnumAxisConfigs(enumLabels) {
    if (!enumLabels) {
        return [];
    }
    return Object.keys(enumLabels).map(axisName => {
        const labels = enumLabels[axisName] || [];
        return {
            axisName: axisName,
            labels: labels,
            size: Math.max(40, ...labels.map(v => String(v).length * 10)),
            range: [0, Math.max(1, labels.length - 1)]
        };
    });
}

/** Attach uPlot axis/scale/legend value formatters (functions — not JSON-serializable). */
function enumTickLabelFromConfig(config, v) {
    if (v == null || v === undefined) {
        return '';
    }
    const num = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(num)) {
        return '';
    }
    if (config && config.valueLabels) {
        const key = String(Math.trunc(num));
        if (Object.prototype.hasOwnProperty.call(config.valueLabels, key)) {
            return config.valueLabels[key];
        }
        return config.defaultLabel != null ? config.defaultLabel : key;
    }
    const labels = config && config.labels;
    if (!labels) {
        return '';
    }
    const label = labels[Math.round(num)];
    return label != null ? String(label) : '';
}

function applyEnumAxisConfigs(opts, enumAxisConfigs, xName) {
    if (!opts || !enumAxisConfigs || enumAxisConfigs.length === 0) {
        return opts;
    }
    opts.scales = opts.scales || {};
    opts.axes = opts.axes || [];
    opts.series = opts.series || [];

    function knownCodes(config) {
        if (!config || !config.valueLabels) {
            return [];
        }
        const codes = [];
        for (const k of Object.keys(config.valueLabels)) {
            const n = Number(k);
            if (Number.isFinite(n)) {
                codes.push(Math.trunc(n));
            }
        }
        codes.sort(function (a, b) { return a - b; });
        return codes;
    }

    function denseSplits(config) {
        const labels = (config && config.labels) || [];
        const n = labels.length;
        return function (_u, _axisIdx, scaleMin, scaleMax) {
            const out = [];
            for (let i = 0; i < n; i++) {
                if (i >= scaleMin - 1e-9 && i <= scaleMax + 1e-9) {
                    out.push(i);
                }
            }
            return out;
        };
    }

    enumAxisConfigs.forEach(config => {
        const convertFunc = function (_u, vals) {
            return vals.map(v => enumTickLabelFromConfig(config, v));
        };
        const legendFmt = function (_u, v, _si, idx) {
            if (idx == null) {
                return '';
            }
            return enumTickLabelFromConfig(config, v);
        };

        let axisIndex = opts.axes.findIndex(axis => axis && axis.scale === config.axisName);
        let scaleKey = config.axisName;
        if (axisIndex === -1 && xName && config.axisName === xName) {
            axisIndex = 0;
            scaleKey = 'x';
        }
        if (axisIndex !== -1) {
            opts.axes[axisIndex].size = config.size;
            opts.axes[axisIndex].values = convertFunc;
            if (config.valueLabels) {
                const known = knownCodes(config);
                if (known.length > 0) {
                    opts.axes[axisIndex].splits = function (_u, _axisIdx, scaleMin, scaleMax) {
                        return known.filter(function (v) {
                            return v >= scaleMin - 1e-9 && v <= scaleMax + 1e-9;
                        });
                    };
                }
            } else if (config.labels && config.labels.length > 0) {
                opts.axes[axisIndex].splits = denseSplits(config);
            }
        }

        if (!opts.scales[scaleKey]) {
            opts.scales[scaleKey] = { range: config.range };
        } else {
            opts.scales[scaleKey].range = config.range;
        }
        opts.scales[scaleKey].values = convertFunc;

        for (let i = 1; i < opts.series.length; i++) {
            const s = opts.series[i];
            if (s && (s.scale === config.axisName || s.scale === scaleKey)) {
                s.value = legendFmt;
            }
        }
    });

    return opts;
}

function applyXEnumAxis(opts, xName, enumLabels, enumAxisConfigs) {
    const sparse = enumAxisConfigs && enumAxisConfigs.find(c => c.axisName === xName && c.valueLabels);
    if (sparse) {
        applyEnumAxisConfigs(opts, [sparse], xName);
        return;
    }
    if (!opts || !enumLabels || !enumLabels[xName]) {
        return;
    }
    const labels = enumLabels[xName];
    const convertFunc = function (_u, vals) {
        return vals.map(v => {
            if (v == null || !Number.isFinite(Number(v))) {
                return '';
            }
            return labels[Math.round(Number(v))] || '';
        });
    };
    if (opts.axes && opts.axes[0]) {
        opts.axes[0].values = convertFunc;
        opts.axes[0].size = Math.max(40, ...labels.map(v => String(v).length * 8));
        if (labels.length > 0) {
            opts.axes[0].splits = function (_u, _axisIdx, scaleMin, scaleMax) {
                const out = [];
                for (let i = 0; i < labels.length; i++) {
                    if (i >= scaleMin - 1e-9 && i <= scaleMax + 1e-9) {
                        out.push(i);
                    }
                }
                return out;
            };
        }
    }
    if (opts.scales && opts.scales.x) {
        opts.scales.x.values = convertFunc;
        opts.scales.x.range = [0, Math.max(1, labels.length - 1)];
    }
}

/**
 * Build uPlot-aligned data + opts + enumAxisConfigs (IDE-like enumeration for standalone/CLI).
 */
function buildStandalonePlotModel(fileData, settings) {
    const rows = fileData.rowData || [];
    const enumLabels = {};
    const data = [];
    const enumMap = settings.enumMap && typeof settings.enumMap === 'object' ? settings.enumMap : null;

    function denseRemapEnumMapColumn(col, colMap) {
        const known = Object.keys(colMap.values || {})
            .map(function (k) { return Number(k); })
            .filter(function (n) { return Number.isFinite(n); })
            .map(function (n) { return Math.trunc(n); })
            .sort(function (a, b) { return a - b; });
        const codeToIdx = new Map();
        const labels = [];
        for (let i = 0; i < known.length; i++) {
            codeToIdx.set(known[i], i);
            labels.push(colMap.values[String(known[i])]);
        }
        let defaultIdx;
        if (colMap.default !== undefined) {
            defaultIdx = labels.length;
            labels.push(colMap.default);
        }
        const series = rows.map(function (row) {
            const raw = row[col];
            if (raw === null || raw === undefined || raw === '') {
                return null;
            }
            const num = typeof raw === 'number' ? raw : Number(raw);
            if (!Number.isFinite(num)) {
                return null;
            }
            const code = Math.trunc(num);
            if (codeToIdx.has(code)) {
                return codeToIdx.get(code);
            }
            if (defaultIdx !== undefined) {
                return defaultIdx;
            }
            return null;
        });
        return { series: series, labels: labels };
    }

    function buildDenseEnumConfig(axisName, labels) {
        return {
            axisName: axisName,
            labels: labels,
            size: Math.max(40, ...labels.map(v => String(v).length * 10)),
            range: [0, Math.max(1, labels.length - 1)]
        };
    }

    if (settings.x === ROW_NUM_NAME) {
        data.push(rows.map((_, i) => i));
    } else if (enumMap && enumMap[settings.x] && enumMap[settings.x].values) {
        const built = denseRemapEnumMapColumn(settings.x, enumMap[settings.x]);
        data.push(built.series);
        enumLabels[settings.x] = built.labels;
    } else {
        const xVals = rows.map(row => row[settings.x]);
        const built = enumerateColumnValues(xVals);
        data.push(built.data);
        if (built.labels) {
            enumLabels[settings.x] = built.labels;
        }
    }

    (settings.y || []).forEach(name => {
        if (enumMap && enumMap[name] && enumMap[name].values) {
            const built = denseRemapEnumMapColumn(name, enumMap[name]);
            data.push(built.series);
            enumLabels[name] = built.labels;
        } else {
            const built = enumerateColumnValues(rows.map(row => row[name]));
            data.push(built.data);
            if (built.labels) {
                enumLabels[name] = built.labels;
            }
        }
    });

    const opts = toPlotOptions(settings, enumLabels);
    const enumAxisConfigs = [];
    const yNames = settings.y || [];
    yNames.forEach((name) => {
        if (enumLabels[name]) {
            enumAxisConfigs.push(buildDenseEnumConfig(name, enumLabels[name]));
        }
    });
    if (settings.x !== ROW_NUM_NAME && enumLabels[settings.x]) {
        enumAxisConfigs.push(buildDenseEnumConfig(settings.x, enumLabels[settings.x]));
    }

    applyEnumAxisConfigs(opts, enumAxisConfigs.filter(c => c.axisName !== settings.x), settings.x);
    applyXEnumAxis(opts, settings.x, enumLabels, enumAxisConfigs);

    return {
        data: data,
        opts: opts,
        enumLabels: Object.keys(enumLabels).length ? enumLabels : undefined,
        enumAxisConfigs: enumAxisConfigs,
        title: opts.title
    };
}

// Convert a single value to a point for plotting (numeric-only; prefer buildStandalonePlotModel)
function convertToPoint(strOrNumber) {
    const value = Number(strOrNumber);
    return isNaN(value) ? null : value;
}

// Convert local file data into series data (numeric-only legacy helper)
function createPlotData(fileData, settings) {
    return buildStandalonePlotModel(fileData, settings).data;
}

function readFileContent(filename, callback) {
    if (filename) {
        const reader = new FileReader();
        reader.onload = function(e) {
            callback(e.target.result);
        };
        reader.onerror = function(err) {
            console.error('Error reading file:', err);
        };
        reader.readAsText(filename);
    }
}

/**
 * Parses the content of a CSV string into headers and row objects.
 * Infers column types during parsing for maximum efficiency (single pass).
 * @param content - The CSV content as a string
 * @param convertNumericColumns - Whether to convert numeric columns to numbers during parsing (default: true for grids)
 * @returns An object containing headers, rows, and inferred column types
 */
function parseCSVContent(content, convertNumericColumns = true) {
    const headers = [];
    const rows = [];
    const columnTypes = {};
    let currentRow = [];
    let currentValue = '';
    let insideQuotes = false;
    let rowCount = 0;

    for (let i = 0; i < content.length; i++) {
        const char = content[i];

        if (char === '"') {
            if (insideQuotes && content[i + 1] === '"') {
                // Handle escaped quotes
                currentValue += '"';
                i++;
            } else {
                insideQuotes = !insideQuotes;
            }
        } else if (char === ',' && !insideQuotes) {
            // Handle automatic row number row
            if (currentRow.length === 0) {
                if (headers.length === 0) {
                    currentRow.push(ROW_NUM_NAME);
                } else {
                    currentRow.push(rows.length+1);
                }
            }
            currentRow.push(currentValue);
            currentValue = '';
        } else if (char === '\n' && !insideQuotes) {
            currentRow.push(currentValue);
            if (headers.length === 0) {
                headers.push(...currentRow);
                // Initialize all columns as potentially numeric
                headers.forEach(header => {
                    columnTypes[header] = 'number';
                });
            } else {
                // Infer column types from first data row only
                if (rowCount === 0) {
                    headers.forEach((header, index) => {
                        const value = currentRow[index];
                        
                        // Empty values default to text
                        if (value === null || value === undefined || value === '') {
                            columnTypes[header] = 'text';
                            return;
                        }
                        
                        // Check if value is numeric
                        const num = Number(value);
                        columnTypes[header] = isNaN(num) ? 'text' : 'number';
                    });
                }
                
                // Convert currentRow to an object with header keys
                const rowObject = Object.fromEntries(
                    headers.map((key, index) => {
                        const value = currentRow[index] ?? "";
                        
                        // Convert to number if flag is set and column type is numeric
                        if (convertNumericColumns && columnTypes[key] === 'number' && value !== '') {
                            const num = Number(value);
                            return [key, isNaN(num) ? value : num];
                        }
                        
                        return [key, value];
                    })
                );
                rows.push(rowObject);
                
                rowCount++;
            }
            currentRow = [];
            currentValue = '';
        } else {
            currentValue += char;
        }
    }

    // Handle the last row if it doesn't end with a newline
    if (currentValue !== '' || currentRow.length > 0) {
        currentRow.push(currentValue);
        
        // Infer column types from first data row only
        if (rowCount === 0 && headers.length > 0) {
            headers.forEach((header, index) => {
                const value = currentRow[index];
                
                // Empty values default to text
                if (value === null || value === undefined || value === '') {
                    columnTypes[header] = 'text';
                    return;
                }
                
                // Check if value is numeric
                const num = Number(value);
                columnTypes[header] = isNaN(num) ? 'text' : 'number';
            });
        }
        
        const rowObject = Object.fromEntries(
            headers.map((key, index) => {
                const value = currentRow[index] ?? "";
                
                // Convert to number if flag is set and column type is numeric
                if (convertNumericColumns && columnTypes[key] === 'number' && value !== '') {
                    const num = Number(value);
                    return [key, isNaN(num) ? value : num];
                }
                
                return [key, value];
            })
        );
        rows.push(rowObject);
    }

    return { 
        headers: headers, 
        rowData: rows,
        columnTypes: columnTypes
    };
}

function deepMerge(target, source) {
    if (!source) {
        return target;
    }

    for (const key of Object.keys(source)) {
        const val = source[key];

        if (
            val &&
            typeof val === 'object' &&
            !Array.isArray(val)
        ) {
            target[key] = deepMerge(target[key] || {}, val);
        } else {
            target[key] = val;
        }
    }

    // Turn string rules into functions
    if (target.columnDefs?.cellClassRules) {
        target.columnDefs.cellClassRules = buildCellClassRules(target.columnDefs.cellClassRules);
    }
    return target;
}

function readAndParseCSV(filename) {
    if (selectedColumns) {
        selectedColumns.clear();
    }
    readFileContent(filename, content => {
        const fileData = parseCSVContent(content);
        createDefaultPlot(fileData);
        createGrid(fileData);
    });
}

function readTableSettings(filename) {
    readFileContent(filename, content => {
        const settings = JSON.parse(content);
        
        // Apply user options (includes styles)
        if (settings.userOptions) {
            applyUserOptions(settings.userOptions);
        }
        
        // Merge grid options with defaults
        const mergedGridOptions = settings.gridOptions 
            ? deepMerge({ ...DEFAULT_USER_GRID_OPTIONS }, settings.gridOptions)
            : DEFAULT_USER_GRID_OPTIONS;
        
        createGrid(gridData, mergedGridOptions);
    });
}

// Helper function to create a uPlot object
function createPlot(fileData, settings) {
    const model = buildStandalonePlotModel(fileData, settings);
    if (typeof window !== 'undefined' && window.VSPlotterAxisFormat) {
        window.VSPlotterAxisFormat.applyNumericAxisFormatters(model.opts);
    }
    if (typeof window !== 'undefined' && window.VSPlotterScaleRange) {
        window.VSPlotterScaleRange.installZoomableHomeRanges(model.opts);
    }
    const host = document.getElementById(model.opts.id);
    let chart = null;
    if (host) {
        chart = new uPlot(model.opts, model.data, host);
    }

    // Log if data is valid
    validateData(model.data);

    // Delete the previous chart if it exists and store the new chart in a static variable
    if (typeof createPlot.currentChart !== 'undefined' && createPlot.currentChart.chart) {
        createPlot.currentChart.chart.destroy();
    }
    createPlot.currentChart = {
        chart: chart,
        data: model.data,
        fileData: fileData,
        opts: model.opts,
        title: model.title,
        enumLabels: model.enumLabels,
        enumAxisConfigs: model.enumAxisConfigs
    };

    return chart;
}

// Helper function to create a uPlot object with the first column selected
function createDefaultPlot(fileData) {
    return createPlot(fileData, { x: fileData.headers[0], y: [fileData.headers[0]] });
}

// ============================================
//              PRIVATE FUNCTIONS
// ============================================

function validateData(data) {
    if (!Array.isArray(data) || data.length === 0) {
      console.error("Data must be a non-empty array.");
      return false;
    }
  
    const xValues = data[0];
    if (!Array.isArray(xValues)) {
      console.error("First element of data must be an array of X values.");
      return false;
    }
  
    for (let i = 1; i < data.length; i++) {
      if (!Array.isArray(data[i])) {
        console.error(`Y series ${i} is not an array.`);
        return false;
      }
      if (data[i].length !== xValues.length) {
        console.error(`Y series ${i} length (${data[i].length}) does not match X length (${xValues.length}).`);
        return false;
      }
    }
    
    return true;
}


function openPlotInNewTab(xAxisColumn, columns, xLabel, yLabels, dataToPlot = null, existingWindow = null) {

    // Use provided data (for computed columns), otherwise use current grid data
    const fileData = dataToPlot || gridData || (createPlot.currentChart ? createPlot.currentChart.fileData : null);
    if (!fileData) {
        console.error('No data available for plotting');
        return;
    }

    // Create the new chart with display names for labels
    const settings = { 
        x: xAxisColumn, 
        y: [...columns]
    };
    
    // Add label overrides if provided
    if (xLabel || yLabels) {
        settings.opts = settings.opts || {};
        const xDisplayLabel = xLabel || xAxisColumn;
        const yDisplayLabels = yLabels || columns;
        
        settings.opts.series = [
            { label: xDisplayLabel }
        ].concat(yDisplayLabels.map((label, index) => {
            const colorIndex = index % DEFAULT_COLORS.length;
            return {
                label: label,
                stroke: DEFAULT_COLORS[colorIndex][0],
                fill: DEFAULT_COLORS[colorIndex][1]
            };
        }));
    }
    
    const model = buildStandalonePlotModel(fileData, settings);
    createPlot.currentChart = {
        chart: null,
        data: model.data,
        fileData: fileData,
        opts: model.opts,
        title: model.title,
        enumLabels: model.enumLabels,
        enumAxisConfigs: model.enumAxisConfigs
    };

    const title = model.title;
    // Functions cannot survive JSON — serialize plain opts + enumAxisConfigs and re-apply in the popup.
    const serializableOpts = JSON.parse(JSON.stringify(model.opts, (_k, v) => (typeof v === 'function' ? undefined : v)));
    const dataJson = JSON.stringify(model.data);
    const optsJson = JSON.stringify(serializableOpts);
    const enumConfigsJson = JSON.stringify(model.enumAxisConfigs || []);
    const xEnumLabelsJson = JSON.stringify(
        model.enumLabels && model.enumLabels[settings.x] ? model.enumLabels[settings.x] : null
    );
    const assetBase = new URL('./', window.location.href).href;

    const newWindow =
        existingWindow && !existingWindow.closed ? existingWindow : openPlotPopupWindow('Plotting…');
    if (newWindow) {
        try {
            newWindow.document.open();
        } catch {
            /* already writable */
        }
        newWindow.document.write(`
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="UTF-8">
                <title>${String(title).replace(/</g, '&lt;')}</title>
                <link rel="stylesheet" href="${assetBase}lib/uPlot.min.css">
                <link rel="stylesheet" href="${assetBase}darktheme.css">
                <style>html,body{margin:0;height:100%;background:#1e1e1e;color:#ccc;}#chart{width:100%;height:100%;}</style>
                <script src="${assetBase}lib/uPlot.iife.min.js"><\/script>
                <script src="${assetBase}plot-scale-range.js"><\/script>
            </head>
            <body><div id="chart"></div>
            <script>
            (function () {
                var opts = ${optsJson};
                var data = ${dataJson};
                var enumAxisConfigs = ${enumConfigsJson};
                var xEnumLabels = ${xEnumLabelsJson};
                function applyEnums(o, configs) {
                    if (!configs) return;
                    o.scales = o.scales || {};
                    o.axes = o.axes || [];
                    o.series = o.series || [];
                    function tickLabel(config, v) {
                        if (v == null || !isFinite(Number(v))) return '';
                        var num = Number(v);
                        if (config.valueLabels) {
                            var key = String(Math.trunc(num));
                            if (Object.prototype.hasOwnProperty.call(config.valueLabels, key)) {
                                return config.valueLabels[key];
                            }
                            return config.defaultLabel != null ? config.defaultLabel : key;
                        }
                        return config.labels[Math.round(num)] || '';
                    }
                    configs.forEach(function (config) {
                        var convertFunc = function (_u, vals) {
                            return vals.map(function (v) { return tickLabel(config, v); });
                        };
                        var legendFmt = function (_u, v, _si, idx) {
                            if (idx == null) return '';
                            return tickLabel(config, v);
                        };
                        var axisIndex = o.axes.findIndex(function (axis) { return axis && axis.scale === config.axisName; });
                        if (axisIndex !== -1) {
                            o.axes[axisIndex].size = config.size;
                            o.axes[axisIndex].values = convertFunc;
                        }
                        if (!o.scales[config.axisName]) {
                            o.scales[config.axisName] = { range: config.range };
                        } else {
                            o.scales[config.axisName].range = config.range;
                        }
                        o.scales[config.axisName].values = convertFunc;
                        for (var i = 1; i < o.series.length; i++) {
                            if (o.series[i] && o.series[i].scale === config.axisName) {
                                o.series[i].value = legendFmt;
                            }
                        }
                    });
                }
                applyEnums(opts, enumAxisConfigs);
                if (xEnumLabels && xEnumLabels.length && opts.axes && opts.axes[0]) {
                    var xConvert = function (_u, vals) {
                        return vals.map(function (v) {
                            if (v == null || !isFinite(Number(v))) return '';
                            return xEnumLabels[Math.round(Number(v))] || '';
                        });
                    };
                    opts.axes[0].values = xConvert;
                    opts.scales = opts.scales || {};
                    opts.scales.x = opts.scales.x || {};
                    opts.scales.x.values = xConvert;
                    opts.scales.x.range = [0, Math.max(1, xEnumLabels.length - 1)];
                }
                opts.width = Math.max(640, (window.innerWidth || 800) - 16);
                opts.height = Math.max(360, (window.innerHeight || 480) - 16);
                var AxisFmt = window.VSPlotterAxisFormat || (window.opener && window.opener.VSPlotterAxisFormat);
                if (AxisFmt) {
                    AxisFmt.applyNumericAxisFormatters(opts);
                }
                if (window.VSPlotterScaleRange) {
                    window.VSPlotterScaleRange.installZoomableHomeRanges(opts);
                }
                new uPlot(opts, data, document.getElementById('chart'));
            })();
            <\/script>
            </body>
            </html>
        `);
        newWindow.document.close();
    } else {
        notifyPlotPopupBlocked();
    }
}

function createSampleData(numPoints = 400) {
    const headers = ['X', 'Sin(x)', 'Cos(x)', 'Sin(x)+Cos(x)', 'Tan(x)', 'ATan(x)', 'X^2', 'X^3', 'EnumTest'];
    const rowData = [];

    for (let i = 0; i <= numPoints; i++) {
        const x = -8 * Math.PI + (16 * Math.PI * i / numPoints);
        const row = {
            'X': +x.toFixed(4),
            'Sin(x)': +Math.sin(x).toFixed(4),
            'Cos(x)': +Math.cos(x).toFixed(4),
            'Sin(x)+Cos(x)': +(Math.sin(x) + +Math.cos(x)).toFixed(4),
            'Tan(x)': +Math.tan(x).toFixed(4),
            'ATan(x)': +Math.atan(x).toFixed(4),
            'X^2': +(x * x).toFixed(4),
            'X^3': +(x * x * x).toFixed(4),
            'EnumTest': (Math.abs(x) < 0.5) ? 'NO_TEST' : ((x < 0) ? 'PASS' : 'FAIL')
        };
        rowData.push(row);
    }

    // Define column types for sample data
    const columnTypes = {
        'X': 'number',
        'Sin(x)': 'number',
        'Cos(x)': 'number',
        'Sin(x)+Cos(x)': 'number',
        'Tan(x)': 'number',
        'ATan(x)': 'number',
        'X^2': 'number',
        'X^3': 'number',
        'Enum': 'text'
    };

    return { headers, rowData, columnTypes };
}

function setupLocalDocument() {

    console.log("Running in a web environment (VSCode API not detected)");

    // Show the file browser
    showElement('browse');

    // Read the file from a file input
    document.getElementById('fileInput').addEventListener('change', function(event) {
        readAndParseCSV(event.target.files[0]);
    });

    sampleData = createSampleData();
    createDefaultPlot(sampleData);
    
    // Apply default user options in standalone mode
    applyUserOptions(DEFAULT_GRID_USER_OPTIONS);
    createGrid(sampleData);
    
    syncRegexModeUiFromToggle();

    // Prevent browser default behavior globally
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => e.preventDefault());

    const dropArea = document.getElementById('csv-drop-area');
    dropArea.addEventListener('dragover', e => {
        e.preventDefault();
        dropArea.classList.add('dragover');
    });

    dropArea.addEventListener('dragleave', () => {
        dropArea.classList.remove('dragover');
    });

    dropArea.addEventListener('drop', e => {
        e.preventDefault();
        dropArea.classList.remove('dragover');

        const file = e.dataTransfer.files[0];
        if (file && file.type === 'text/csv') {
            readAndParseCSV(file);
        } else {
            alert('Please drop a CSV file.');
        }
    });

    const settingsDropArea = document.getElementById('table-drop-area');
    settingsDropArea.addEventListener('dragover', e => {
        e.preventDefault();
        settingsDropArea.classList.add('dragover');
    });

    settingsDropArea.addEventListener('dragleave', () => {
        settingsDropArea.classList.remove('dragover');
    });

    settingsDropArea.addEventListener('drop', e => {
        e.preventDefault();
        settingsDropArea.classList.remove('dragover');

        const file = e.dataTransfer.files[0];
        if (file && file.type === 'application/json') {
            readTableSettings(file);
        } else {
            alert('Please drop a JSON file.');
        }
    });
}

// =========================================
// Top level script execution
// =========================================

// Close custom menu if clicked outside
const contextMenu = document.getElementById('columnContextMenu');
if (contextMenu) {
    document.addEventListener('click', function () {
        contextMenu.style.display = 'none';
    });
}

// Handle grid context menu
const gridContextMenu = document.getElementById('grid-context-menu');
if (gridContextMenu) {
    // Hide on click outside
    document.addEventListener('click', function (e) {
        if (!gridContextMenu.contains(e.target)) {
            hideContextMenu();
        }
    });

    const formulaSubmenuRoot = document.getElementById('context-grid-formula-submenu');
    if (formulaSubmenuRoot) {
        formulaSubmenuRoot.addEventListener('mouseenter', adjustGridFormulaSubmenuPosition);
        formulaSubmenuRoot.addEventListener('focusin', adjustGridFormulaSubmenuPosition);
    }
    window.addEventListener('resize', function () {
        if (gridContextMenu.style.display === 'block') {
            adjustGridFormulaSubmenuPosition();
        }
    });

    // Show on right-click on grid container
    const gridContainer = document.getElementById('grid-container');
    if (gridContainer) {
        if (!gridContainer.dataset.vsplotterHeaderModifierCapture) {
            gridContainer.dataset.vsplotterHeaderModifierCapture = '1';
            gridContainer.addEventListener(
                'click',
                function (e) {
                    const cell = e.target && e.target.closest && e.target.closest('.ag-header-cell');
                    if (!cell || !gridContainer.contains(cell)) {
                        return;
                    }
                    lastAgGridHeaderClickShiftKey = e.shiftKey;
                },
                true
            );
        }
        gridContainer.addEventListener('contextmenu', function (e) {
            e.preventDefault();

            const columnId = getGridContextMenuColumnId(e.target, gridContainer);

            showContextMenu(e.clientX, e.clientY, columnId);
        });
    }
}

// Handle modal close on Escape key
document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' || e.key === 'Esc') {
        const delModal = document.getElementById('delete-column-modal');
        if (delModal && delModal.style.display === 'flex') {
            closeDeleteColumnModal();
            return;
        }
        const modal = document.getElementById('column-settings-modal');
        if (modal && modal.style.display === 'flex') {
            closeColumnSettingsEditor();
        }
    }
});

window.addEventListener('message', event => {
    const message = event.data; // The JSON data
    handleVSCodeMessage(message);
});

let vscode = null;
if (isVsCodeEnvironment()) {
    console.log("Running in VSCode extension");
    vscode = acquireVsCodeApi();
    window.__vsplotterPostMessage = function (o) {
        vscode.postMessage(o);
    };
    vscode.postMessage({ command: 'initComplete' });
}
else {
    setupLocalDocument();
}