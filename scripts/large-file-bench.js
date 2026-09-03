#!/usr/bin/env node
/**
 * Reproduce and measure large-file behaviour of the VSPlotter CLI.
 *
 * Generates synthetic CSV fixtures, runs `vsplotter grid|plot|dash` against each,
 * and reports wall time, peak RSS, exit status, and the failure signature
 * (V8 string cap / heap OOM) for every case.
 *
 * Backing analysis: docs/large-files.md
 *
 * Usage:
 *   node scripts/large-file-bench.js                     # 50/150/300 MB, all commands
 *   node scripts/large-file-bench.js --sizes 50,600      # custom sizes in MB
 *   node scripts/large-file-bench.js --cases grid        # grid | plot | dash | all
 *   node scripts/large-file-bench.js --keep              # keep emitted output dirs
 *   node scripts/large-file-bench.js --json > bench.json # machine-readable
 *
 * Requires `npm run compile` first (drives out/cli.js).
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'out', 'cli.js');
const WORK = path.join(os.tmpdir(), 'vsplotter-large-file-bench');

const STATES = ['idle', 'ramp', 'hold', 'cooldown'];

function parseArgv(argv) {
    const opts = { sizes: [50, 150, 300], cases: 'all', keep: false, json: false, cols: 8 };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--sizes') { opts.sizes = argv[++i].split(',').map(Number); }
        else if (a === '--cases') { opts.cases = argv[++i]; }
        else if (a === '--cols') { opts.cols = Number(argv[++i]); }
        else if (a === '--keep') { opts.keep = true; }
        else if (a === '--json') { opts.json = true; }
        else if (a === '--help' || a === '-h') { opts.help = true; }
    }
    return opts;
}

/** Write a ~targetMb CSV of mixed numeric/text columns without buffering it. */
function generateCsv(outPath, targetMb, numCols) {
    return new Promise((resolve, reject) => {
        const targetBytes = targetMb * 1024 * 1024;
        const headers = ['Time'];
        for (let c = 1; c < numCols; c++) {
            headers.push(c % 3 === 2 ? `Label${c}` : `Signal${c}`);
        }
        const ws = fs.createWriteStream(outPath);
        ws.on('error', reject);
        ws.write(headers.join(',') + '\n');

        let written = 0;
        let row = 0;
        const pump = () => {
            let buf = '';
            while (buf.length < 4 * 1024 * 1024 && written + buf.length < targetBytes) {
                const cells = [(row * 0.001).toFixed(3)];
                for (let c = 1; c < numCols; c++) {
                    cells.push(
                        c % 3 === 2
                            ? STATES[(row + c) % STATES.length]
                            : (Math.sin(row / 1000 + c) * 100 + c).toFixed(4)
                    );
                }
                buf += cells.join(',') + '\n';
                row++;
            }
            written += buf.length;
            if (written >= targetBytes) {
                ws.end(buf, () => resolve({ rows: row, bytes: written, headers }));
                return;
            }
            if (ws.write(buf)) { setImmediate(pump); } else { ws.once('drain', pump); }
        };
        pump();
    });
}

const FAILURE_PATTERNS = [
    // The CLI's own message; matched first so it wins over the raw V8 wording.
    [/too large to serialize/i, 'string cap exceeded (reported, with remedy)'],
    [/Invalid string length/i, 'V8 max string length (512 MB) exceeded'],
    [/Cannot create a string longer than/i, 'V8 max string length (512 MB) exceeded'],
    [/ERR_STRING_TOO_LONG/i, 'V8 max string length (512 MB) exceeded'],
    [/JavaScript heap out of memory/i, 'V8 heap exhausted (OOM)'],
    [/Allocation failed/i, 'V8 heap exhausted (OOM)'],
    [/ENOMEM/i, 'OS refused allocation']
];

/** Sample RSS from /proc while the child runs (Linux); falls back to 0 elsewhere. */
function readRssKb(pid) {
    try {
        const m = fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+) kB/m);
        return m ? Number(m[1]) : 0;
    } catch {
        return 0;
    }
}

function runCase(label, args) {
    return new Promise(resolve => {
        const started = Date.now();
        const child = spawn(process.execPath, [CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
        let peakKb = 0;
        const timer = setInterval(() => {
            const kb = readRssKb(child.pid);
            if (kb > peakKb) { peakKb = kb; }
        }, 50);

        let out = '';
        let err = '';
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { err += d; });
        child.on('error', e => {
            clearInterval(timer);
            resolve({ label, args, exitCode: null, error: String(e.message) });
        });
        child.on('exit', (code, signal) => {
            clearInterval(timer);
            const all = out + '\n' + err;
            const matched = FAILURE_PATTERNS.find(([re]) => re.test(all));
            resolve({
                label,
                args,
                exitCode: code,
                signal,
                elapsedSec: Number(((Date.now() - started) / 1000).toFixed(1)),
                peakRssMb: Math.round(peakKb / 1024),
                failure: matched ? matched[1] : null,
                stderrTail: err.split('\n').filter(Boolean).slice(-3)
            });
        });
    });
}

function dirSizeMb(dir) {
    if (!fs.existsSync(dir)) { return null; }
    let total = 0;
    const walk = d => {
        for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, ent.name);
            if (ent.isDirectory()) { walk(p); } else { total += fs.statSync(p).size; }
        }
    };
    walk(dir);
    return Number((total / 1048576).toFixed(1));
}

function fileSizeMb(file) {
    return fs.existsSync(file) ? Number((fs.statSync(file).size / 1048576).toFixed(1)) : null;
}

const DASH_DEF = {
    __dashboards__: {
        'Bench Grid': {
            title: 'Bench — grid widget',
            mode: 'per-file',
            layout: 'grid',
            columns: 1,
            x: 'Time',
            widgets: [{ type: 'grid', title: 'All rows' }]
        }
    }
};

async function main() {
    const opts = parseArgv(process.argv.slice(2));
    if (opts.help) {
        process.stdout.write(fs.readFileSync(__filename, 'utf8').split('*/')[0] + '*/\n');
        return 0;
    }
    if (!fs.existsSync(CLI)) {
        throw new Error(`Missing ${CLI} — run \`npm run compile\` first`);
    }

    const log = opts.json ? () => {} : (...a) => console.log(...a);
    fs.mkdirSync(WORK, { recursive: true });

    const v8 = require('v8');
    const env = {
        node: process.version,
        platform: `${os.platform()}/${os.arch()}`,
        totalMemGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
        heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / 1048576),
        maxStringLengthMb: Math.round(require('buffer').constants.MAX_STRING_LENGTH / 1048576)
    };
    log(`node ${env.node} ${env.platform} · RAM ${env.totalMemGb} GB · ` +
        `V8 heap limit ${env.heapLimitMb} MB · max string ${env.maxStringLengthMb} MB`);
    log(`work dir ${WORK}\n`);

    const dashPath = path.join(WORK, 'bench-dashboards.json');
    fs.writeFileSync(dashPath, JSON.stringify(DASH_DEF, null, 2));

    const wanted = opts.cases === 'all' ? ['grid', 'plot', 'dash'] : opts.cases.split(',');
    const results = [];

    for (const mb of opts.sizes) {
        const csv = path.join(WORK, `bench-${mb}mb.csv`);
        if (!fs.existsSync(csv) || fs.statSync(csv).size < mb * 1024 * 1024 * 0.98) {
            log(`generating ${path.basename(csv)} (~${mb} MB, ${opts.cols} cols)…`);
            const info = await generateCsv(csv, mb, opts.cols);
            log(`  ${info.rows.toLocaleString()} rows`);
        }

        for (const kind of wanted) {
            const outDir = path.join(WORK, `out-${kind}-${mb}mb`);
            fs.rmSync(outDir, { recursive: true, force: true });
            let args;
            if (kind === 'grid') {
                args = ['grid', csv, '--out', outDir];
            } else if (kind === 'plot') {
                args = ['plot', csv, '--x', 'Time', '--y', 'Signal1,Signal3,Signal4', '--out', outDir];
            } else {
                args = ['dash', 'Bench Grid', '--settings', dashPath, '--files', csv, '--out', outDir];
            }

            const label = `${kind} ${mb}MB`;
            log(`running ${label}…`);
            const res = await runCase(label, args);
            res.inputMb = mb;
            res.command = kind;
            res.outputDirMb = dirSizeMb(outDir);
            res.indexHtmlMb = fileSizeMb(path.join(outDir, 'index.html'));
            results.push(res);

            const verdict = res.exitCode === 0 ? 'ok' : `FAIL (${res.failure || 'exit ' + res.exitCode})`;
            log(`  ${verdict} · ${res.elapsedSec}s · peak RSS ${res.peakRssMb} MB` +
                (res.indexHtmlMb !== null ? ` · index.html ${res.indexHtmlMb} MB` : ''));
            if (res.exitCode !== 0 && res.stderrTail.length) {
                log(`  stderr: ${res.stderrTail.join(' | ')}`);
            }
            if (!opts.keep) { fs.rmSync(outDir, { recursive: true, force: true }); }
        }
        log('');
    }

    if (opts.json) {
        process.stdout.write(JSON.stringify({ env, results }, null, 2) + '\n');
        return 0;
    }

    log('summary');
    log('  input | command | result                                  | peak RSS | index.html');
    log('  ------+---------+-----------------------------------------+----------+-----------');
    for (const r of results) {
        const result = r.exitCode === 0 ? 'ok' : (r.failure || `exit ${r.exitCode}`);
        log(`  ${String(r.inputMb + ' MB').padEnd(6)}| ${r.command.padEnd(8)}| ` +
            `${result.padEnd(40)}| ${String(r.peakRssMb + ' MB').padEnd(9)}| ` +
            `${r.indexHtmlMb === null ? '—' : r.indexHtmlMb + ' MB'}`);
    }
    const failures = results.filter(r => r.exitCode !== 0).length;
    log(`\n${results.length - failures}/${results.length} cases succeeded.`);
    log(`Fixtures kept in ${WORK} (delete to reclaim disk).`);
    return failures ? 1 : 0;
}

main().then(
    code => process.exit(code),
    err => {
        console.error(err && err.stack ? err.stack : String(err));
        process.exit(2);
    }
);
