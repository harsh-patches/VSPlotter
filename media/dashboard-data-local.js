/*
 * Local (browser) data provider for dashboard-standalone.
 * Implements the same request kinds as the IDE dashRequest RPC: table, plot, grid, overlayPlot.
 */
(function (global) {
    'use strict';

    var ROW_NUM_NAME = '<Row>';
    var DEFAULT_COLORS = [
        ['#4EC9B0', 'rgba(78,201,176,0.15)'],
        ['#569CD6', 'rgba(86,156,214,0.15)'],
        ['#CE9178', 'rgba(206,145,120,0.15)'],
        ['#DCDCAA', 'rgba(220,220,170,0.15)'],
        ['#C586C0', 'rgba(197,134,192,0.15)'],
        ['#9CDCFE', 'rgba(156,220,254,0.15)']
    ];

    /**
     * Minimal CSV parser (comma, quotes) → { headers, rows, columnTypes }.
     * Mirrors the plot-standalone / extension shape closely enough for dashboards.
     */
    function parseCSVContent(content, convertNumericColumns) {
        if (convertNumericColumns === undefined) {
            convertNumericColumns = true;
        }
        var headers = [];
        var rows = [];
        var columnTypes = {};
        var currentRow = [];
        var currentValue = '';
        var insideQuotes = false;
        var rowCount = 0;
        var i;
        var char;

        function pushCell() {
            currentRow.push(currentValue);
            currentValue = '';
        }

        function finishRow() {
            if (!currentRow.length && currentValue === '') {
                return;
            }
            pushCell();
            if (!headers.length) {
                headers = currentRow.slice();
                headers.forEach(function (h) {
                    columnTypes[h] = 'number';
                });
            } else {
                if (rowCount === 0) {
                    headers.forEach(function (header, index) {
                        var value = currentRow[index];
                        if (value === null || value === undefined || value === '') {
                            columnTypes[header] = 'text';
                            return;
                        }
                        columnTypes[header] = isNaN(Number(value)) ? 'text' : 'number';
                    });
                }
                var rowObject = {};
                headers.forEach(function (key, index) {
                    var value = currentRow[index] !== undefined ? currentRow[index] : '';
                    if (convertNumericColumns && columnTypes[key] === 'number' && value !== '') {
                        var num = Number(value);
                        rowObject[key] = isNaN(num) ? value : num;
                    } else {
                        rowObject[key] = value;
                    }
                });
                rows.push(rowObject);
                rowCount++;
            }
            currentRow = [];
            currentValue = '';
        }

        for (i = 0; i < content.length; i++) {
            char = content[i];
            if (char === '"') {
                if (insideQuotes && content[i + 1] === '"') {
                    currentValue += '"';
                    i++;
                } else {
                    insideQuotes = !insideQuotes;
                }
            } else if (char === ',' && !insideQuotes) {
                pushCell();
            } else if ((char === '\n' || char === '\r') && !insideQuotes) {
                if (char === '\r' && content[i + 1] === '\n') {
                    i++;
                }
                finishRow();
            } else {
                currentValue += char;
            }
        }
        if (currentValue !== '' || currentRow.length > 0) {
            finishRow();
        }
        return { headers: headers, rows: rows, columnTypes: columnTypes };
    }

    function basename(p) {
        if (!p) {
            return '';
        }
        var s = String(p).replace(/\\/g, '/');
        var parts = s.split('/');
        return parts[parts.length - 1] || s;
    }

    function toPoint(v) {
        if (v === null || v === undefined || v === '') {
            return null;
        }
        var n = Number(v);
        return isNaN(n) ? null : n;
    }

    function normalizeY(y) {
        if (Array.isArray(y)) {
            return y.filter(Boolean);
        }
        if (y == null || y === '') {
            return [];
        }
        return String(y)
            .split(',')
            .map(function (s) {
                return s.trim();
            })
            .filter(Boolean);
    }

    function buildPlotFromTable(table, widget) {
        var xName = widget.x && String(widget.x).length ? widget.x : ROW_NUM_NAME;
        var yNames = normalizeY(widget.y);
        var rows = table.rows || [];
        var data = [];
        var i;
        var yi;

        if (xName === ROW_NUM_NAME) {
            data.push(
                rows.map(function (_r, idx) {
                    return idx + 1;
                })
            );
        } else {
            data.push(
                rows.map(function (r) {
                    return toPoint(r[xName]);
                })
            );
        }
        for (yi = 0; yi < yNames.length; yi++) {
            (function (name) {
                data.push(
                    rows.map(function (r) {
                        return toPoint(r[name]);
                    })
                );
            })(yNames[yi]);
        }

        var series = [{ label: xName }];
        for (i = 0; i < yNames.length; i++) {
            var color = DEFAULT_COLORS[i % DEFAULT_COLORS.length];
            series.push({ label: yNames[i], stroke: color[0], fill: color[1] });
        }

        var title =
            (widget.opts && widget.opts.title) ||
            (xName === ROW_NUM_NAME ? yNames.join(', ') : yNames.join(', ') + ' vs ' + xName);

        var opts = Object.assign(
            {
                title: title,
                width: 640,
                height: 280,
                scales: { x: { time: false }, y: { auto: true } },
                series: series,
                axes: [
                    { stroke: '#ccc', grid: { stroke: '#333' }, ticks: { stroke: '#ccc', font: '12px sans-serif' } },
                    {
                        stroke: '#ccc',
                        grid: { stroke: '#333' },
                        ticks: { stroke: '#ccc', font: '12px sans-serif' },
                        label: yNames.join(', ')
                    }
                ],
                legend: { show: true }
            },
            widget.opts || {}
        );
        // Prefer our series/title when widget.opts omitted them.
        if (!(widget.opts && widget.opts.series)) {
            opts.series = series;
        }
        if (!(widget.opts && widget.opts.title)) {
            opts.title = title;
        }

        return {
            data: data,
            opts: opts,
            downsampled: false,
            totalPoints: rows.length
        };
    }

    /**
     * @param {{ tables: Record<string, { headers: string[], rows: object[] }> }} state
     */
    function createLocalDashProvider(state) {
        var tables = state.tables || {};

        function resolveTable(file) {
            if (!file) {
                throw new Error('table: missing file');
            }
            if (tables[file]) {
                return tables[file];
            }
            var base = basename(file);
            if (tables[base]) {
                return tables[base];
            }
            var keys = Object.keys(tables);
            for (var i = 0; i < keys.length; i++) {
                if (basename(keys[i]) === base || keys[i].endsWith('/' + base) || keys[i].endsWith('\\' + base)) {
                    return tables[keys[i]];
                }
            }
            throw new Error('No local table for "' + file + '" (loaded: ' + keys.join(', ') + ')');
        }

        function request(kind, args) {
            args = args || {};
            if (kind === 'table') {
                var t = resolveTable(args.file);
                return {
                    headers: t.headers.slice(),
                    rows: t.rows,
                    totalRows: t.rows.length,
                    truncated: !!t.truncated
                };
            }
            if (kind === 'plot') {
                return buildPlotFromTable(resolveTable(args.file), args.widget || {});
            }
            if (kind === 'overlayPlot') {
                var files = args.files || [];
                if (!files.length) {
                    throw new Error('overlayPlot: no files');
                }
                if (files.length === 1) {
                    return buildPlotFromTable(resolveTable(files[0]), args.widget || {});
                }
                // Simple multi-file: shared X from first file; each file contributes its Y series.
                var widget = args.widget || {};
                var yNames = normalizeY(widget.y);
                var first = resolveTable(files[0]);
                var xName = widget.x && String(widget.x).length ? widget.x : ROW_NUM_NAME;
                var data = [];
                var series = [{ label: xName }];
                var rows0 = first.rows || [];
                if (xName === ROW_NUM_NAME) {
                    data.push(
                        rows0.map(function (_r, idx) {
                            return idx + 1;
                        })
                    );
                } else {
                    data.push(
                        rows0.map(function (r) {
                            return toPoint(r[xName]);
                        })
                    );
                }
                var colorIdx = 0;
                files.forEach(function (fp) {
                    var table = resolveTable(fp);
                    var labelPrefix = basename(fp).replace(/\.csv$/i, '');
                    yNames.forEach(function (yName) {
                        var color = DEFAULT_COLORS[colorIdx++ % DEFAULT_COLORS.length];
                        series.push({
                            label: labelPrefix + ':' + yName,
                            stroke: color[0],
                            fill: color[1]
                        });
                        var rows = table.rows || [];
                        var seriesData = [];
                        var n = Math.max(rows0.length, rows.length);
                        for (var i = 0; i < n; i++) {
                            seriesData.push(rows[i] != null ? toPoint(rows[i][yName]) : null);
                        }
                        // Align to first file length for index overlay
                        if (seriesData.length > rows0.length) {
                            seriesData = seriesData.slice(0, rows0.length);
                        }
                        while (seriesData.length < rows0.length) {
                            seriesData.push(null);
                        }
                        data.push(seriesData);
                    });
                });
                return {
                    data: data,
                    opts: {
                        title: (widget.opts && widget.opts.title) || 'Overlay',
                        width: 640,
                        height: 280,
                        scales: { x: { time: false }, y: { auto: true } },
                        series: series,
                        axes: [
                            { stroke: '#ccc', grid: { stroke: '#333' } },
                            { stroke: '#ccc', grid: { stroke: '#333' } }
                        ],
                        legend: { show: true }
                    },
                    downsampled: false,
                    totalPoints: rows0.length
                };
            }
            if (kind === 'grid') {
                var gt = resolveTable(args.file);
                var widgetG = args.widget || {};
                return {
                    data: {
                        headers: gt.headers.slice(),
                        rowData: gt.rows,
                        columnTypes: gt.columnTypes || {}
                    },
                    gridOptions: widgetG.gridOptions || {},
                    userOptions: widgetG.userOptions || {},
                    filename: basename(args.file),
                    rowCount: gt.rows.length
                };
            }
            throw new Error('Unknown local dash request kind: ' + kind);
        }

        return {
            request: request,
            parseCSVContent: parseCSVContent,
            basename: basename,
            setTables: function (next) {
                tables = next || {};
            },
            getTables: function () {
                return tables;
            }
        };
    }

    global.VSPlotterDashLocal = {
        parseCSVContent: parseCSVContent,
        createLocalDashProvider: createLocalDashProvider,
        basename: basename,
        ROW_NUM_NAME: ROW_NUM_NAME
    };
})(typeof window !== 'undefined' ? window : globalThis);
