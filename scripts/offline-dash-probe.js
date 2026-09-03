#!/usr/bin/env node
/**
 * Inspect a CLI-emitted offline dashboard/grid page in headless Chrome and print
 * (or screenshot) what the real `media/dashboard.js` / `media/plot-standalone.js`
 * renderers produced. Complements `scripts/cli-dash-screenshots.js`, which needs
 * Playwright; this one speaks the DevTools protocol over Node built-ins only.
 *
 * Usage:
 *   node out/cli.js dash 'Runs (sections)' --out /tmp/probe
 *   node scripts/offline-dash-probe.js /tmp/probe/index.html [--eval probe.js] [--png shot.png] [--wait 8000]
 *
 * The `--eval` file must contain a single JS expression (an IIFE is fine); its
 * value is printed. Chrome comes from VSPLOTTER_CHROME / CHROME_PATH or PATH.
 */
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

function parseArgs(argv) {
    const out = { target: undefined, evalFile: undefined, png: undefined, waitMs: 8000 };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--eval') { out.evalFile = argv[++i]; }
        else if (a === '--png') { out.png = argv[++i]; }
        else if (a === '--wait') { out.waitMs = Number(argv[++i]); }
        else if (!out.target) { out.target = a; }
    }
    return out;
}

function resolveChrome() {
    const override = process.env.VSPLOTTER_CHROME || process.env.CHROME_PATH;
    if (override && fs.existsSync(override)) {
        return override;
    }
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
        const hit = spawnSync('which', [name], { encoding: 'utf8' });
        if (hit.status === 0 && hit.stdout.trim()) {
            return hit.stdout.trim();
        }
    }
    throw new Error('No Chrome/Chromium found (set VSPLOTTER_CHROME).');
}

function getJson(port, route) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: route }, res => {
            let body = '';
            res.on('data', d => (body += d));
            res.on('end', () => {
                try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
            });
        }).on('error', reject);
    });
}

/** Client-masked WebSocket text frame (RFC 6455 requires masking from clients). */
function encodeTextFrame(payload) {
    const data = Buffer.from(payload, 'utf8');
    const mask = crypto.randomBytes(4);
    let header;
    if (data.length < 126) {
        header = Buffer.from([0x81, 0x80 | data.length]);
    } else if (data.length < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0xfe;
        header.writeUInt16BE(data.length, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x81;
        header[1] = 0xff;
        header.writeUInt32BE(0, 2);
        header.writeUInt32BE(data.length, 6);
    }
    const masked = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i++) {
        masked[i] = data[i] ^ mask[i % 4];
    }
    return Buffer.concat([header, mask, masked]);
}

function connectCdp(wsUrl) {
    return new Promise((resolve, reject) => {
        const url = new URL(wsUrl);
        const key = crypto.randomBytes(16).toString('base64');
        const pending = new Map();
        let buf = Buffer.alloc(0);
        let upgraded = false;
        let nextId = 1;
        const sock = net.connect(Number(url.port), url.hostname, () => {
            sock.write(
                `GET ${url.pathname} HTTP/1.1\r\nHost: ${url.hostname}:${url.port}\r\n` +
                'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
                `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
            );
        });
        const client = {
            send(method, params) {
                const id = nextId++;
                sock.write(encodeTextFrame(JSON.stringify({ id, method, params: params || {} })));
                return new Promise((res, rej) => pending.set(id, { res, rej }));
            },
            close() { sock.destroy(); }
        };
        sock.on('error', reject);
        sock.on('data', chunk => {
            buf = Buffer.concat([buf, chunk]);
            if (!upgraded) {
                const end = buf.indexOf('\r\n\r\n');
                if (end < 0) { return; }
                buf = buf.slice(end + 4);
                upgraded = true;
                resolve(client);
            }
            while (buf.length >= 2) {
                const short = buf[1] & 0x7f;
                let offset = 2;
                let len = short;
                if (short === 126) {
                    if (buf.length < 4) { return; }
                    len = buf.readUInt16BE(2);
                    offset = 4;
                } else if (short === 127) {
                    if (buf.length < 10) { return; }
                    len = Number(buf.readBigUInt64BE(2));
                    offset = 10;
                }
                if (buf.length < offset + len) { return; }
                const text = buf.slice(offset, offset + len).toString('utf8');
                buf = buf.slice(offset + len);
                let msg;
                try { msg = JSON.parse(text); } catch (_) { continue; }
                const waiter = msg.id && pending.get(msg.id);
                if (waiter) {
                    pending.delete(msg.id);
                    if (msg.error) { waiter.rej(new Error(JSON.stringify(msg.error))); }
                    else { waiter.res(msg.result); }
                }
            }
        });
    });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (!opts.target) {
        console.error('Usage: node scripts/offline-dash-probe.js <index.html|url> [--eval file.js] [--png out.png] [--wait ms]');
        process.exit(2);
    }
    const url = /^[a-z]+:\/\//i.test(opts.target)
        ? opts.target
        : 'file://' + path.resolve(opts.target);

    const port = 9300 + Math.floor(Math.random() * 500);
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsplotter-probe-'));
    const chrome = spawn(resolveChrome(), [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--hide-scrollbars',
        '--lang=en-US',
        '--window-size=1400,2200',
        '--allow-file-access-from-files',
        '--remote-debugging-port=' + port,
        '--user-data-dir=' + userDataDir,
        'about:blank'
    ], { stdio: ['ignore', 'ignore', 'ignore'] });

    const shutdown = () => { try { chrome.kill('SIGKILL'); } catch (_) { /* already gone */ } };
    try {
        for (let i = 0; ; i++) {
            try { await getJson(port, '/json/version'); break; } catch (err) {
                if (i > 100) { throw new Error('Chrome debug port never opened'); }
                await sleep(200);
            }
        }
        const targets = await getJson(port, '/json/list');
        const page = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
        if (!page) { throw new Error('No page target'); }
        const client = await connectCdp(page.webSocketDebuggerUrl);
        await client.send('Page.enable');
        await client.send('Runtime.enable');
        await client.send('Page.navigate', { url });
        await sleep(opts.waitMs);

        if (opts.evalFile) {
            const result = await client.send('Runtime.evaluate', {
                expression: fs.readFileSync(opts.evalFile, 'utf8'),
                returnByValue: true,
                awaitPromise: true
            });
            if (result.exceptionDetails) {
                console.error('eval failed:', JSON.stringify(result.exceptionDetails).slice(0, 2000));
                process.exitCode = 1;
            } else {
                const value = result.result.value;
                console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
            }
        }
        if (opts.png) {
            const metrics = await client.send('Page.getLayoutMetrics');
            await client.send('Emulation.setDeviceMetricsOverride', {
                width: 1400,
                height: Math.min(Math.ceil(metrics.cssContentSize.height), 12000),
                deviceScaleFactor: 1,
                mobile: false
            });
            await sleep(1500);
            const shot = await client.send('Page.captureScreenshot', {
                format: 'png',
                captureBeyondViewport: true
            });
            fs.writeFileSync(opts.png, Buffer.from(shot.data, 'base64'));
            console.error('screenshot → ' + opts.png);
        }
        client.close();
    } finally {
        shutdown();
    }
}

main().catch(err => {
    console.error('offline-dash-probe failed:', err && err.message ? err.message : err);
    process.exit(1);
});
