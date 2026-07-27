/**
 * Local dashboard RPC provider for CLI-emitted offline folders.
 * Expects window.__VSPLOTTER_CLI_TABLES__ as either:
 *   - new bundle: { payloads: { absPath: { headers, cols, rowCount, … } }, aliases: { key → absPath } }
 *   - legacy map: { path|basename: { headers, rows, rowCount } }
 * Plot builder is intentionally simpler than createPlotInfo (enums/datetime/computed
 * are best-effort); tables come from Node parseFile at emit time.
 */
(function () {
    'use strict';

    var rowCache = {};

    function colsToRows(headers, cols, rowCount) {
        var rows = new Array(rowCount);
        for (var i = 0; i < rowCount; i++) {
            var row = {};
            for (var h = 0; h < headers.length; h++) {
                var name = headers[h];
                var col = cols[name];
                row[name] = col ? col[i] : null;
            }
            rows[i] = row;
        }
        return rows;
    }

    function rowsToCols(headers, rows) {
        var cols = {};
        for (var h = 0; h < headers.length; h++) {
            var name = headers[h];
            var col = new Array(rows.length);
            for (var i = 0; i < rows.length; i++) {
                var v = rows[i][name];
                col[i] = v === undefined ? null : v;
            }
            cols[name] = col;
        }
        return cols;
    }

    function normalizeEntry(raw) {
        if (!raw) {
            return null;
        }
        var headers = raw.headers || [];
        var rowCount =
            raw.rowCount != null
                ? raw.rowCount
                : raw.rows
                  ? raw.rows.length
                  : headers[0] && raw.cols && raw.cols[headers[0]]
                    ? raw.cols[headers[0]].length
                    : 0;
        var cols = raw.cols;
        if (!cols && raw.rows) {
            cols = rowsToCols(headers, raw.rows);
        }
        return {
            headers: headers,
            cols: cols || {},
            rows: raw.rows || null,
            rowCount: rowCount,
            totalRows: raw.totalRows != null ? raw.totalRows : rowCount,
            truncated: !!raw.truncated
        };
    }

    function ensureRows(table, cacheKey) {
        if (table.rows) {
            return table.rows;
        }
        if (cacheKey && rowCache[cacheKey]) {
            table.rows = rowCache[cacheKey];
            return table.rows;
        }
        table.rows = colsToRows(table.headers, table.cols, table.rowCount);
        if (cacheKey) {
            rowCache[cacheKey] = table.rows;
        }
        return table.rows;
    }

    function lookupTable(file) {
        var root = window.__VSPLOTTER_CLI_TABLES__ || {};
        if (!file) {
            return null;
        }

        // New bundle shape
        if (root.payloads && root.aliases) {
            var id = root.aliases[file];
            if (!id) {
                var base = String(file).split(/[/\\]/).pop();
                id = root.aliases[base];
            }
            if (!id && root.payloads[file]) {
                id = file;
            }
            if (!id) {
                return null;
            }
            var entry = normalizeEntry(root.payloads[id]);
            if (entry) {
                entry._id = id;
            }
            return entry;
        }

        // Legacy flat map
        if (root[file]) {
            return normalizeEntry(root[file]);
        }
        var base2 = String(file).split(/[/\\]/).pop();
        return normalizeEntry(root[base2] || null);
    }

    function toPlotFileData(table) {
        var rows = ensureRows(table, table._id);
        return {
            headers: table.headers.slice(),
            rowData: rows,
            rowCount: table.rowCount != null ? table.rowCount : rows.length
        };
    }

    function colSeries(table, col) {
        var series = table.cols && table.cols[col];
        if (!series) {
            return [];
        }
        var out = new Array(series.length);
        for (var i = 0; i < series.length; i++) {
            var v = series[i];
            if (v === null || v === undefined || v === '') {
                out[i] = null;
            } else if (typeof v === 'number') {
                out[i] = v;
            } else {
                var n = Number(v);
                out[i] = Number.isFinite(n) ? n : null;
            }
        }
        return out;
    }

    function effectivePlotX(widget, table) {
        if (widget && widget.x && String(widget.x).length) {
            return widget.x;
        }
        var dashX =
            window.__VSPLOTTER_CLI_PAYLOAD__ && window.__VSPLOTTER_CLI_PAYLOAD__.x;
        // Composite-safe: never borrow dashboard x unless it exists on *this* table.
        if (dashX && table && table.cols && table.cols[dashX]) {
            return dashX;
        }
        return null;
    }

    function buildPlot(file, widget) {
        var table = lookupTable(file);
        if (!table) {
            throw new Error('No embedded table for ' + file);
        }
        var xCol = effectivePlotX(widget, table);
        var y = (widget && widget.y) || [];
        if (!Array.isArray(y)) {
            y = [y];
        }
        if (!y.length && table.headers.length > 1) {
            // Prefer first non-x header when using a real X column; else headers[0].
            y = [table.headers[xCol ? (table.headers[0] === xCol ? 1 : 0) : 0] || table.headers[0]];
        }
        var xLabel;
        var xArr;
        if (xCol) {
            xLabel = xCol;
            xArr = colSeries(table, xCol);
        } else {
            // Match IDE createPlotInfo / buildCtx: when dashboard x is absent on this
            // table, use sample index so plot series and annotation overlays share a scale.
            xLabel = '<Row>';
            var n = table.rowCount != null ? table.rowCount : 0;
            if (!n && table.cols && table.headers[0] && table.cols[table.headers[0]]) {
                n = table.cols[table.headers[0]].length;
            }
            xArr = new Array(n);
            for (var ri = 0; ri < n; ri++) {
                xArr[ri] = ri;
            }
        }
        var series = [{ label: xLabel }];
        var data = [xArr];
        var colors = ['#4FC1FF', '#CE9178', '#B5CEA8', '#DCDCAA', '#C586C0', '#9CDCFE'];
        for (var i = 0; i < y.length; i++) {
            data.push(colSeries(table, y[i]));
            series.push({
                label: y[i],
                stroke: colors[i % colors.length],
                width: 2
            });
        }
        // Match IDE dark-UI defaults (uPlot's empty-axis stroke is black — illegible on darktheme.css).
        var axisInk = '#fff';
        var opts = {
            title: (widget && widget.title) || y.join(', ') + ' vs ' + xLabel,
            series: series,
            axes: [
                { stroke: axisInk, ticks: { stroke: axisInk } },
                {
                    stroke: axisInk,
                    ticks: { stroke: axisInk },
                    grid: { stroke: '#333' }
                }
            ],
            scales: { x: {}, y: {} }
        };
        return {
            data: data,
            opts: opts,
            xIsDatetime: false,
            downsampled: false,
            totalPoints: xArr.length
        };
    }

    function buildGrid(file, widget) {
        var table = lookupTable(file);
        if (!table) {
            throw new Error('No embedded table for ' + file);
        }
        var fileData = toPlotFileData(table);
        return {
            data: fileData,
            gridOptions: (widget && widget.gridOptions) || {},
            userOptions: (widget && widget.userOptions) || {},
            filename: file,
            rowCount: fileData.rowCount
        };
    }

    function buildOverlay(files, widget) {
        var list = Array.isArray(files) ? files : [];
        if (list.length < 2) {
            return buildPlot(list[0], widget);
        }
        // Simple overlay: plot first file only (full overlay interpolate lives in Node createOverlayPlotInfo).
        var base = buildPlot(list[0], widget);
        base.opts = base.opts || {};
        base.opts.title =
            (widget && widget.title) || 'Overlay (first file; open in VS Code for full overlay)';
        return base;
    }

    window.__vsplotterDashProvider = function (msg) {
        var kind = msg.kind;
        if (kind === 'table') {
            var t = lookupTable(msg.file);
            if (!t) {
                return Promise.reject(new Error('No embedded table for ' + msg.file));
            }
            // Prefer columnar; include rows when already materialized for AG Grid consumers.
            var rows = t.rows || null;
            return Promise.resolve({
                headers: t.headers,
                cols: t.cols,
                rows: rows,
                rowCount: t.rowCount,
                totalRows: t.totalRows != null ? t.totalRows : t.rowCount,
                truncated: !!t.truncated
            });
        }
        if (kind === 'plot') {
            return Promise.resolve(buildPlot(msg.file, msg.widget));
        }
        if (kind === 'grid') {
            return Promise.resolve(buildGrid(msg.file, msg.widget));
        }
        if (kind === 'overlayPlot') {
            return Promise.resolve(buildOverlay(msg.files, msg.widget));
        }
        return Promise.reject(new Error('Unknown dashboard request: ' + kind));
    };
})();
