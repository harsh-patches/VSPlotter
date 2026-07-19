/**
 * Local dashboard RPC provider for CLI-emitted offline folders.
 * Expects window.__VSPLOTTER_CLI_TABLES__ keyed by absolute path and basename.
 * Plot builder is intentionally simpler than createPlotInfo (enums/datetime/computed
 * are best-effort); tables come from Node parseFile at emit time.
 */
(function () {
    'use strict';

    function lookupTable(file) {
        var tables = window.__VSPLOTTER_CLI_TABLES__ || {};
        if (!file) {
            return null;
        }
        if (tables[file]) {
            return tables[file];
        }
        var base = String(file).split(/[/\\]/).pop();
        return tables[base] || null;
    }

    function toPlotFileData(table) {
        return {
            headers: table.headers.slice(),
            rowData: table.rows,
            rowCount: table.rowCount != null ? table.rowCount : table.rows.length
        };
    }

    function colSeries(table, col) {
        var out = [];
        for (var i = 0; i < table.rows.length; i++) {
            var v = table.rows[i][col];
            if (v === null || v === undefined || v === '') {
                out.push(null);
            } else if (typeof v === 'number') {
                out.push(v);
            } else {
                var n = Number(v);
                out.push(Number.isFinite(n) ? n : null);
            }
        }
        return out;
    }

    function buildPlot(file, widget) {
        var table = lookupTable(file);
        if (!table) {
            throw new Error('No embedded table for ' + file);
        }
        var x = (widget && widget.x) || (window.__VSPLOTTER_CLI_PAYLOAD__ && window.__VSPLOTTER_CLI_PAYLOAD__.x) || table.headers[0];
        var y = (widget && widget.y) || [];
        if (!Array.isArray(y)) {
            y = [y];
        }
        if (!y.length && table.headers.length > 1) {
            y = [table.headers[1]];
        }
        var xArr = colSeries(table, x);
        var series = [{ label: x }];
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
        var opts = {
            title: (widget && widget.title) || y.join(', ') + ' vs ' + x,
            series: series,
            axes: [{}, { stroke: '#ccc' }],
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
        base.opts.title = (widget && widget.title) || 'Overlay (first file; open in VS Code for full overlay)';
        return base;
    }

    window.__vsplotterDashProvider = function (msg) {
        var kind = msg.kind;
        if (kind === 'table') {
            var t = lookupTable(msg.file);
            if (!t) {
                return Promise.reject(new Error('No embedded table for ' + msg.file));
            }
            // Match extension host readDashboardTable shape ({ headers, rows }), not PlotFileData.
            return Promise.resolve({
                headers: t.headers,
                rows: t.rows,
                totalRows: t.rowCount != null ? t.rowCount : t.rows.length,
                truncated: false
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
