/*
 * Shared RFC 4180 CSV serializer for chart and grid webviews.
 * Attach to window (no build step, no imports) — same pattern as plot-decor.js.
 *
 * Chunks are built from row batches so a large export never materializes as one
 * string on either side of postMessage (see 1.10.5 Invalid string length).
 */
(function (global) {
    'use strict';

    var CHUNK_ROWS = 5000;
    var COPY_CONFIRM_ROWS = 50000;
    var COPY_MAX_ROWS = 200000;
    var CRLF = '\r\n';
    var BOM = '\uFEFF';

    function isEmptyCell(value) {
        if (value === null || value === undefined) {
            return true;
        }
        if (typeof value === 'number' && Number.isNaN(value)) {
            return true;
        }
        return false;
    }

    /**
     * RFC 4180 quoting. null / undefined / NaN → empty field.
     * Quote when the value contains the delimiter, ", newline, or leading/trailing whitespace.
     */
    function escapeCsvValue(value, delimiter) {
        var delim = delimiter == null || delimiter === '' ? ',' : String(delimiter);
        if (isEmptyCell(value)) {
            return '';
        }
        var s = String(value);
        var needsQuote =
            s.indexOf(delim) !== -1 ||
            s.indexOf('"') !== -1 ||
            s.indexOf('\n') !== -1 ||
            s.indexOf('\r') !== -1 ||
            s !== s.trim();
        if (!needsQuote) {
            return s;
        }
        return '"' + s.replace(/"/g, '""') + '"';
    }

    function serializeCsvRows(rows, options) {
        var opts = options || {};
        var delimiter = opts.delimiter == null || opts.delimiter === '' ? ',' : String(opts.delimiter);
        var bom = !!opts.bom;
        if (!rows || !rows.length) {
            return bom ? BOM : '';
        }
        var lines = [];
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i] || [];
            var cells = [];
            for (var j = 0; j < row.length; j++) {
                cells.push(escapeCsvValue(row[j], delimiter));
            }
            lines.push(cells.join(delimiter));
        }
        return (bom ? BOM : '') + lines.join(CRLF) + CRLF;
    }

    /**
     * Yield ~chunkRows data-row strings. Headers appear in the first chunk only.
     * A zero-row table still yields a header line.
     */
    function csvChunks(headers, rowIterable, options) {
        var opts = options || {};
        var delimiter = opts.delimiter == null || opts.delimiter === '' ? ',' : String(opts.delimiter);
        var bom = opts.bom !== undefined ? !!opts.bom : true;
        var chunkRows = opts.chunkRows > 0 ? opts.chunkRows : CHUNK_ROWS;
        var headerRow = Array.isArray(headers) ? headers : [];
        var iter = rowIterable;
        if (!iter || typeof iter[Symbol.iterator] !== 'function') {
            iter = [];
        }

        return (function* () {
            var batch = [];
            var first = true;
            function flush() {
                var rows = first ? [headerRow].concat(batch) : batch;
                var text = serializeCsvRows(rows, { delimiter: delimiter, bom: first && bom });
                first = false;
                batch = [];
                return text;
            }
            for (var row of iter) {
                batch.push(row);
                if (batch.length >= chunkRows) {
                    yield flush();
                }
            }
            if (first || batch.length > 0) {
                yield flush();
            }
        })();
    }

    /**
     * Unix seconds → ISO 8601. `timezone` is `'utc'` (default) or `'local'` (offset).
     */
    function formatDatetimeIso(seconds, timezone) {
        if (seconds == null || seconds === undefined || typeof seconds !== 'number' || !Number.isFinite(seconds)) {
            return '';
        }
        var d = new Date(seconds * 1000);
        if (isNaN(d.getTime())) {
            return '';
        }
        if (timezone !== 'local') {
            return d.toISOString();
        }
        function pad(n, w) {
            var s = String(n);
            while (s.length < (w || 2)) {
                s = '0' + s;
            }
            return s;
        }
        var tzMin = -d.getTimezoneOffset();
        var sign = tzMin >= 0 ? '+' : '-';
        var abs = Math.abs(tzMin);
        var off = sign + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60);
        return (
            d.getFullYear() +
            '-' +
            pad(d.getMonth() + 1) +
            '-' +
            pad(d.getDate()) +
            'T' +
            pad(d.getHours()) +
            ':' +
            pad(d.getMinutes()) +
            ':' +
            pad(d.getSeconds()) +
            '.' +
            pad(d.getMilliseconds(), 3) +
            off
        );
    }

    function exportBasename(filePath) {
        if (!filePath || typeof filePath !== 'string') {
            return 'export';
        }
        var s = filePath.replace(/\\/g, '/').trim();
        if (!s || s === 'Loading...') {
            return 'export';
        }
        var slash = s.lastIndexOf('/');
        var name = slash >= 0 ? s.slice(slash + 1) : s;
        name = name.replace(/\.[^.]+$/, '');
        return name || 'export';
    }

    /** Honor an explicit dialect from the host; `'auto'` / missing → comma. */
    function resolveDelimiter(value) {
        if (typeof value === 'string' && value.length > 0 && value !== 'auto') {
            return value;
        }
        return ',';
    }

    function createWaiter() {
        var pending = [];
        return {
            dispatch: function (message) {
                if (!message || !message.command) {
                    return false;
                }
                for (var i = 0; i < pending.length; i++) {
                    var p = pending[i];
                    if (p.commands.indexOf(message.command) !== -1) {
                        pending.splice(i, 1);
                        p.resolve(message);
                        return true;
                    }
                }
                return false;
            },
            waitFor: function () {
                var commands = Array.prototype.slice.call(arguments);
                return new Promise(function (resolve) {
                    pending.push({ commands: commands, resolve: resolve });
                });
            }
        };
    }

    function downloadCsvBlob(basename, headers, rowIterable, options) {
        var parts = [];
        var chunks = csvChunks(headers, rowIterable, options);
        for (var chunk of chunks) {
            parts.push(chunk);
        }
        var blob = new Blob(parts, { type: 'text/csv;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (basename || 'export') + '-export.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(a.href);
    }

    async function pipeCsvToHost(postMessage, waiter, suggestedName, headers, rowIterable, options, totalRows) {
        postMessage({
            command: 'beginCsvExport',
            suggestedName: suggestedName,
            totalRows: totalRows
        });
        var ready = await waiter.waitFor('csvExportReady', 'csvExportResult');
        if (ready.command === 'csvExportResult') {
            return ready;
        }
        var seq = 0;
        var chunks = csvChunks(headers, rowIterable, options);
        for (var text of chunks) {
            postMessage({ command: 'csvChunk', text: text, seq: seq });
            var ack = await waiter.waitFor('csvChunkAck', 'csvExportResult');
            if (ack.command === 'csvExportResult') {
                return ack;
            }
            seq++;
        }
        postMessage({ command: 'endCsvExport' });
        return waiter.waitFor('csvExportResult');
    }

    global.VSPlotterCsvExport = {
        CHUNK_ROWS: CHUNK_ROWS,
        COPY_CONFIRM_ROWS: COPY_CONFIRM_ROWS,
        COPY_MAX_ROWS: COPY_MAX_ROWS,
        escapeCsvValue: escapeCsvValue,
        serializeCsvRows: serializeCsvRows,
        csvChunks: csvChunks,
        formatDatetimeIso: formatDatetimeIso,
        exportBasename: exportBasename,
        resolveDelimiter: resolveDelimiter,
        createWaiter: createWaiter,
        downloadCsvBlob: downloadCsvBlob,
        pipeCsvToHost: pipeCsvToHost
    };
})(typeof window !== 'undefined' ? window : this);
