#!/usr/bin/env node
/**
 * Offset-index prototype: random access into an arbitrarily large CSV without
 * ever holding its rows in memory.
 *
 * One quote-aware scan records the byte offset of every record start into a
 * Float64Array (8 bytes/row). Any row range is then served by seeking to the
 * recorded offsets and parsing only that slice.
 *
 * This is the host-side half of the design in docs/large-files.md; the
 * webview-side half is AG Grid's infinite row model (see index.html).
 *
 * Usage: node scripts/large-file-spike/rowIndex.js <file.csv>   # self-measure
 */
const fs = require('fs');
const path = require('path');

const QUOTE = 0x22;
const LF = 0x0a;

/**
 * Scan `file` once and record where every data record starts.
 * Newlines inside quoted fields do not begin a record.
 */
function buildRowIndex(file, opts = {}) {
    const chunkSize = opts.chunkSize || 1 << 20;
    const fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.allocUnsafe(chunkSize);

    let offsets = new Float64Array(1024);
    let count = 0;
    const push = off => {
        if (count === offsets.length) {
            const grown = new Float64Array(offsets.length * 2);
            grown.set(offsets);
            offsets = grown;
        }
        offsets[count++] = off;
    };

    let pos = 0;
    let inQuotes = false;
    let headerEnd = -1;
    let recordStart = 0;

    while (pos < size) {
        const read = fs.readSync(fd, buf, 0, chunkSize, pos);
        if (read <= 0) { break; }
        for (let i = 0; i < read; i++) {
            const c = buf[i];
            if (c === QUOTE) { inQuotes = !inQuotes; continue; }
            if (c !== LF || inQuotes) { continue; }
            const abs = pos + i;
            if (headerEnd < 0) { headerEnd = abs; } else { push(recordStart); }
            recordStart = abs + 1;
        }
        pos += read;
    }
    // Trailing record with no final newline.
    if (headerEnd >= 0 && recordStart < size) { push(recordStart); }

    const headerBytes = Buffer.allocUnsafe(Math.max(headerEnd, 0));
    if (headerEnd > 0) { fs.readSync(fd, headerBytes, 0, headerEnd, 0); }
    const headerLine = headerBytes.toString('utf8').replace(/\r$/, '');

    return {
        fd,
        file,
        size,
        headers: headerLine ? splitRecord(headerLine) : [],
        rowCount: count,
        offsets: offsets.subarray(0, count),
        /** Index footprint: 8 bytes per row regardless of row width. */
        indexBytes: count * 8,
        close() { fs.closeSync(fd); }
    };
}

/** Minimal RFC4180 field split (delimiter detection lives in vsplotter.ts). */
function splitRecord(line, delimiter = ',') {
    const out = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quoted) {
            if (ch === '"') {
                if (line[i + 1] === '"') { field += '"'; i++; } else { quoted = false; }
            } else { field += ch; }
            continue;
        }
        if (ch === '"') { quoted = true; }
        else if (ch === delimiter) { out.push(field); field = ''; }
        else { field += ch; }
    }
    out.push(field);
    return out;
}

/**
 * Read rows `[start, start + limit)` as objects keyed by header.
 * Cost is proportional to the block, not the file.
 */
function readRowBlock(index, start, limit) {
    if (start < 0 || start >= index.rowCount) { return []; }
    const end = Math.min(start + limit, index.rowCount);
    const from = index.offsets[start];
    const to = end < index.rowCount ? index.offsets[end] : index.size;
    const buf = Buffer.allocUnsafe(to - from);
    fs.readSync(index.fd, buf, 0, to - from, from);

    const rows = [];
    for (const line of buf.toString('utf8').split('\n')) {
        if (line === '' || line === '\r') { continue; }
        const cells = splitRecord(line.replace(/\r$/, ''));
        const row = {};
        for (let c = 0; c < index.headers.length; c++) {
            const raw = cells[c] ?? '';
            const num = Number(raw);
            row[index.headers[c]] = raw !== '' && !Number.isNaN(num) ? num : raw;
        }
        rows.push(row);
    }
    return rows;
}

module.exports = { buildRowIndex, readRowBlock, splitRecord };

if (require.main === module) {
    const file = process.argv[2];
    if (!file) {
        console.error('usage: node scripts/large-file-spike/rowIndex.js <file.csv>');
        process.exit(2);
    }
    const mb = n => Number((n / 1048576).toFixed(1));
    const fileBytes = fs.statSync(file).size;

    const t0 = Date.now();
    const index = buildRowIndex(file);
    const buildSec = (Date.now() - t0) / 1000;

    const BLOCK = 100;
    const SAMPLES = 500;
    const t1 = Date.now();
    for (let i = 0; i < SAMPLES; i++) {
        readRowBlock(index, Math.floor(Math.random() * Math.max(index.rowCount - BLOCK, 1)), BLOCK);
    }
    const perBlockMs = (Date.now() - t1) / SAMPLES;

    console.log(JSON.stringify({
        file: path.basename(file),
        fileMb: mb(fileBytes),
        rowCount: index.rowCount,
        columns: index.headers.length,
        indexBuildSec: Number(buildSec.toFixed(2)),
        indexMemMb: mb(index.indexBytes),
        processRssMb: Math.round(process.memoryUsage().rss / 1048576),
        blockFetchMs: Number(perBlockMs.toFixed(3)),
        firstRow: readRowBlock(index, 0, 1)[0],
        lastRow: readRowBlock(index, index.rowCount - 1, 1)[0]
    }, null, 2));
    index.close();
}
