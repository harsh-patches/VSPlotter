/**
 * Local dashboard RPC provider for CLI-emitted offline folders.
 * Expects window.__VSPLOTTER_CLI_TABLES__ as either:
 *   - new bundle: { payloads: { absPath: { headers, cols, rowCount, … } }, aliases: { key → absPath } }
 *   - legacy map: { path|basename: { headers, rows, rowCount } }
 * Plot responses prefer window.__VSPLOTTER_CLI_PLOT_CACHE__ (prebuilt via createPlotInfo
 * at emit time — subplots, datetime X, enums). Fallback buildPlot is best-effort only.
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
            truncated: !!raw.truncated,
            lazyGrid: raw.lazyGrid && raw.lazyGrid.enabled ? raw.lazyGrid : null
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

    /** Best-effort ISO / Date.parse → Unix seconds (fallback path only). */
    function colSeriesDatetime(table, col) {
        var series = table.cols && table.cols[col];
        if (!series) {
            return [];
        }
        var out = new Array(series.length);
        for (var i = 0; i < series.length; i++) {
            var v = series[i];
            if (v === null || v === undefined || v === '') {
                out[i] = null;
                continue;
            }
            if (typeof v === 'number' && Number.isFinite(v)) {
                // Epoch ms vs seconds heuristic (same idea as src/datetime.ts).
                out[i] = Math.abs(v) > 1e11 ? v / 1000 : v;
                continue;
            }
            var s = String(v).trim();
            var ms = Date.parse(s);
            out[i] = Number.isFinite(ms) ? ms / 1000 : null;
        }
        return out;
    }

    function looksLikeDatetimeHeader(h) {
        return /^(date|time|timestamp|datetime|ts|dt)$|_(at|time|ts|date)$/i.test(
            String(h || '').trim()
        );
    }

    function inferDatetimeX(samples, header, xColumnType) {
        if (xColumnType === 'number' || xColumnType === 'text') {
            return false;
        }
        if (xColumnType === 'datetime') {
            return true;
        }
        var nonEmpty = [];
        for (var i = 0; i < samples.length && nonEmpty.length < 100; i++) {
            var v = samples[i];
            if (v !== null && v !== undefined && v !== '') {
                nonEmpty.push(v);
            }
        }
        if (!nonEmpty.length) {
            return false;
        }
        var first = nonEmpty[0];
        if (typeof first === 'number' && Number.isFinite(first)) {
            var allEpoch = nonEmpty.every(function (n) {
                return typeof n === 'number' && Math.abs(n) >= 1e9 && Math.abs(n) < 1e14;
            });
            return allEpoch;
        }
        var parseable = 0;
        for (var j = 0; j < nonEmpty.length; j++) {
            var s = String(nonEmpty[j]).trim();
            if (/^\d{4}-\d{2}-\d{2}/.test(s) || !isNaN(Date.parse(s))) {
                // Reject bare small integers treated as years by Date.parse.
                if (/^-?\d+(\.\d+)?$/.test(s) && Math.abs(Number(s)) < 1e9) {
                    continue;
                }
                parseable++;
            }
        }
        var ratio = parseable / nonEmpty.length;
        return ratio >= 0.9 || (ratio >= 0.7 && looksLikeDatetimeHeader(header));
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

    function asYList(y) {
        if (!y) {
            return [];
        }
        return Array.isArray(y) ? y.slice() : [y];
    }

    /** Must match src/cli/buildDashPlot.ts cliDashPlotFingerprint. */
    function plotFingerprint(kind, files, widget) {
        var w = widget || {};
        var norm = {
            k: kind,
            f: (files || []).slice(),
            w: {
                x: w.x && String(w.x).length ? String(w.x) : null,
                y: asYList(w.y),
                opts: w.opts != null ? w.opts : null,
                subplots: w.subplots != null ? w.subplots : null,
                subplotGroups: w.subplotGroups != null ? w.subplotGroups : null,
                plotComputedColumns: w.plotComputedColumns != null ? w.plotComputedColumns : null,
                plotComputedColumnPrefix:
                    w.plotComputedColumnPrefix != null ? w.plotComputedColumnPrefix : null,
                overlayAlignMode: w.overlayAlignMode != null ? w.overlayAlignMode : null,
                xColumnType: w.xColumnType != null ? w.xColumnType : null,
                datetimeTimezone: w.datetimeTimezone != null ? w.datetimeTimezone : null
            }
        };
        return JSON.stringify(norm);
    }

    function lookupPlotCache(kind, files, widget) {
        var cache = window.__VSPLOTTER_CLI_PLOT_CACHE__;
        if (!cache || typeof cache !== 'object') {
            return null;
        }
        var key = plotFingerprint(kind, files, widget);
        return cache[key] || null;
    }

    function splitSubplots(data, y, layout, opts, axisInk) {
        if (!layout || layout === 'none' || !y || y.length < 2) {
            return null;
        }
        var colors = ['#4FC1FF', '#CE9178', '#B5CEA8', '#DCDCAA', '#C586C0', '#9CDCFE'];
        var xArr = data[0];
        var panels = [];
        for (var i = 0; i < y.length; i++) {
            panels.push({
                yAxisName: y[i],
                data: [xArr, data[i + 1]],
                opts: {
                    series: [
                        (opts.series && opts.series[0]) || { label: 'x' },
                        {
                            label: y[i],
                            stroke: colors[i % colors.length],
                            width: 2,
                            scale: 'y'
                        }
                    ],
                    axes: [
                        (opts.axes && opts.axes[0]) || {
                            stroke: axisInk,
                            ticks: { stroke: axisInk }
                        },
                        {
                            label: y[i],
                            stroke: axisInk,
                            ticks: { stroke: axisInk },
                            grid: { stroke: '#333' },
                            scale: 'y'
                        }
                    ],
                    scales: {
                        x: (opts.scales && opts.scales.x) || {},
                        y: {}
                    }
                }
            });
        }
        return panels;
    }

    function buildPlot(file, widget) {
        var table = lookupTable(file);
        if (!table) {
            throw new Error('No embedded table for ' + file);
        }
        var xCol = effectivePlotX(widget, table);
        var y = asYList(widget && widget.y);
        if (!y.length && table.headers.length > 1) {
            // Prefer first non-x header when using a real X column; else headers[0].
            y = [
                table.headers[xCol ? (table.headers[0] === xCol ? 1 : 0) : 0] ||
                    table.headers[0]
            ];
        }
        var xLabel;
        var xArr;
        var xIsDatetime = false;
        if (xCol) {
            xLabel = xCol;
            var rawX = table.cols && table.cols[xCol] ? table.cols[xCol] : [];
            xIsDatetime = inferDatetimeX(
                rawX,
                xCol,
                widget && widget.xColumnType
            );
            xArr = xIsDatetime ? colSeriesDatetime(table, xCol) : colSeries(table, xCol);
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
        var userOpts = (widget && widget.opts) || {};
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
            scales: {
                x: { time: xIsDatetime },
                y: {}
            }
        };
        if (userOpts.height) {
            opts.height = userOpts.height;
        }
        if (userOpts.width) {
            opts.width = userOpts.width;
        }
        var layout =
            (widget && widget.subplots) ||
            (y.length > 1 ? 'none' : undefined);
        var subplotConfigs = splitSubplots(data, y, layout, opts, axisInk);
        var result = {
            data: data,
            opts: opts,
            xIsDatetime: xIsDatetime || false,
            downsampled: false,
            totalPoints: xArr.length
        };
        if (subplotConfigs && subplotConfigs.length) {
            result.subplots = subplotConfigs;
            result.subplotLayout = layout;
        }
        return result;
    }

    function buildGrid(file, widget) {
        var table = lookupTable(file);
        if (!table) {
            throw new Error('No embedded table for ' + file);
        }
        var fileData = toPlotFileData(table);
        var grid = {
            data: fileData,
            gridOptions: (widget && widget.gridOptions) || {},
            userOptions: (widget && widget.userOptions) || {},
            filename: file,
            rowCount: fileData.rowCount,
            totalRows: table.totalRows != null ? table.totalRows : fileData.rowCount,
            truncated: !!table.truncated
        };
        // Chunk sidecars load with fetch(), which browsers refuse on file://.
        // A static open keeps the embedded preview (and its "first N of M" note).
        var canFetch = typeof location === 'undefined' || location.protocol !== 'file:';
        if (table.lazyGrid && canFetch) {
            grid.lazyGrid = table.lazyGrid;
            grid.data = {
                headers: fileData.headers,
                rowData: [],
                columnTypes: fileData.columnTypes
            };
            grid.rowCount = 0;
            grid.totalRows = table.lazyGrid.totalRows;
            grid.truncated = false;
        } else if (table.lazyGrid) {
            grid.truncated = true;
            grid.totalRows = table.lazyGrid.totalRows;
            grid.staticChunksHint = true;
        }
        return grid;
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

    function resolvePlot(kind, files, widget) {
        var cached = lookupPlotCache(kind, files, widget);
        if (cached) {
            // Older caches / partial payloads may omit subplotLayout while still
            // shipping panel arrays — defaulting that to vertical in dashboard.js
            // made horizontal/grid widgets look stacked. Recover from the widget.
            if (
                cached.subplots &&
                cached.subplots.length &&
                !cached.subplotLayout &&
                widget &&
                widget.subplots &&
                widget.subplots !== 'none'
            ) {
                cached.subplotLayout = widget.subplots;
            }
            return cached;
        }
        if (kind === 'overlayPlot') {
            return buildOverlay(files, widget);
        }
        return buildPlot(files[0], widget);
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
            return Promise.resolve(resolvePlot('plot', [msg.file], msg.widget));
        }
        if (kind === 'grid') {
            return Promise.resolve(buildGrid(msg.file, msg.widget));
        }
        if (kind === 'gridRows') {
            return Promise.reject(new Error('gridRows is served from chunk files in the page'));
        }
        if (kind === 'plotViewport') {
            return fetch('/vsp/viewport', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    xmin: msg.xmin,
                    xmax: msg.xmax,
                    seriesDir: msg.seriesDir || 'plot-series'
                })
            }).then(function (res) {
                return res.json().then(function (body) {
                    if (!res.ok || (body && body.error)) {
                        throw new Error((body && body.error) || ('viewport ' + res.status));
                    }
                    return body;
                });
            });
        }
        if (kind === 'overlayPlot') {
            return Promise.resolve(resolvePlot('overlayPlot', msg.files || [], msg.widget));
        }
        return Promise.reject(new Error('Unknown dashboard request: ' + kind));
    };
})();
