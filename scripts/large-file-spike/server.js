#!/usr/bin/env node
/**
 * Serve the AG Grid infinite-row-model spike against a CSV of any size.
 *
 * `/meta` returns headers + row count from the offset index; `/rows?start&end`
 * serves one block by seeking. The HTTP hop stands in for the `postMessage`
 * seam that a real webview datasource would use — the host-side cost model is
 * identical either way.
 *
 * Usage:
 *   node scripts/large-file-spike/server.js <file.csv> [--port 7788]
 *
 * Then open the printed URL, or drive it headlessly:
 *   node scripts/large-file-spike/probe.js
 *
 * Backing analysis: docs/large-files.md
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { buildRowIndex, readRowBlock } = require('./rowIndex');

const MEDIA_LIB = path.resolve(__dirname, '..', '..', 'media', 'lib');
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' };

function parseArgs(argv) {
    const out = { file: null, port: 7788 };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--port') { out.port = Number(argv[++i]); }
        else if (!out.file) { out.file = argv[i]; }
    }
    return out;
}

function readBundledAgGridVersion() {
    try {
        const js = fs.readFileSync(path.join(MEDIA_LIB, 'ag-grid-community.min.js'), 'utf8');
        const m = js.match(/VERSION\s*=\s*["']([\d.]+)["']/);
        return m ? m[1] : 'unknown';
    } catch {
        return 'unknown';
    }
}

function main() {
    const { file, port } = parseArgs(process.argv.slice(2));
    if (!file || !fs.existsSync(file)) {
        console.error('usage: node scripts/large-file-spike/server.js <file.csv> [--port 7788]');
        process.exit(2);
    }
    const abs = path.resolve(file);
    const fileMb = Number((fs.statSync(abs).size / 1048576).toFixed(1));

    const t0 = Date.now();
    const index = buildRowIndex(abs);
    const indexSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    const indexMemMb = Number((index.indexBytes / 1048576).toFixed(1));
    const processRssMb = Math.round(process.memoryUsage().rss / 1048576);

    console.log(
        `indexed ${path.basename(abs)} (${fileMb} MB): ` +
        `${index.rowCount.toLocaleString()} rows in ${indexSec}s · ` +
        `index ${indexMemMb} MB · process RSS ${processRssMb} MB`
    );

    const meta = {
        file: path.basename(abs),
        fileMb,
        headers: index.headers,
        totalRows: index.rowCount,
        indexSec,
        indexMemMb,
        processRssMb,
        // v33 does not expose agGrid.VERSION on the global, so read the banner.
        agGridVersion: readBundledAgGridVersion()
    };

    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://localhost');
        const json = body => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(body));
        };

        if (url.pathname === '/meta') {
            json(meta);
            return;
        }
        if (url.pathname === '/rows') {
            const start = Math.max(0, Number(url.searchParams.get('start')) || 0);
            const end = Number(url.searchParams.get('end')) || start + 100;
            json({ rows: readRowBlock(index, start, end - start), totalRows: index.rowCount });
            return;
        }

        // Static: spike page from this folder, AG Grid from media/lib.
        const name = url.pathname === '/' ? 'index.html' : path.basename(url.pathname);
        const candidate = name === 'ag-grid-community.min.js'
            ? path.join(MEDIA_LIB, name)
            : path.join(__dirname, name);
        if (!fs.existsSync(candidate)) {
            res.writeHead(404);
            res.end('not found');
            return;
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(candidate)] || 'application/octet-stream' });
        fs.createReadStream(candidate).pipe(res);
    });

    server.listen(port, '127.0.0.1', () => {
        console.log(`spike server: http://127.0.0.1:${server.address().port}`);
        console.log('Ctrl-C to stop.');
    });
}

main();
