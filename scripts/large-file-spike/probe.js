#!/usr/bin/env node
/**
 * Drive the infinite-row-model spike headlessly and report the numbers that
 * matter: first paint, page JS heap, DOM rows, blocks fetched, and how many
 * rows ever entered the page while jumping to the end of a multi-million-row file.
 *
 * Start the server first:
 *   node scripts/large-file-spike/server.js /path/to/big.csv
 *   node scripts/large-file-spike/probe.js [--url http://127.0.0.1:7788/] [--shots <dir>]
 *
 * Uses Playwright when available (already used by scripts/cli-dash-screenshots.js),
 * else puppeteer-core against a discovered Chrome.
 *
 * Backing analysis: docs/large-files.md
 */
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
    const out = { url: 'http://127.0.0.1:7788/', shots: null };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--url') { out.url = argv[++i]; }
        else if (argv[i] === '--shots') { out.shots = argv[++i]; }
    }
    return out;
}

async function launch() {
    try {
        const { chromium } = require('playwright');
        const browser = await chromium.launch({ headless: true, args: ['--lang=en-US', '--no-sandbox'] });
        const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1600, height: 1000 } });
        return { browser, page: await context.newPage() };
    } catch {
        const puppeteer = require('puppeteer-core');
        const { resolveChromeExecutable } = require(path.resolve(__dirname, '..', '..', 'out', 'cli', 'printPdf.js'));
        const executablePath = resolveChromeExecutable();
        if (!executablePath) {
            throw new Error('No Playwright and no Chrome found — set CHROME_PATH or install playwright');
        }
        const browser = await puppeteer.launch({
            executablePath,
            headless: 'new',
            args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--lang=en-US'],
            defaultViewport: { width: 1600, height: 1000 }
        });
        return { browser, page: await browser.newPage() };
    }
}

/** Playwright and puppeteer expose page metrics differently. */
async function pageHeapMb(page) {
    if (typeof page.metrics === 'function') {
        const m = await page.metrics();
        return { heapMb: Math.round(m.JSHeapUsedSize / 1048576), domNodes: m.Nodes };
    }
    const heap = await page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0));
    const nodes = await page.evaluate(() => document.getElementsByTagName('*').length);
    return { heapMb: Math.round(heap / 1048576), domNodes: nodes };
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.shots) { fs.mkdirSync(opts.shots, { recursive: true }); }

    const { browser, page } = await launch();
    const report = { url: opts.url, steps: [], errors: [] };
    try {
        page.on('pageerror', e => report.errors.push(String(e.message || e).slice(0, 300)));

        const t0 = Date.now();
        await page.goto(opts.url, { waitUntil: 'load', timeout: 60000 });
        await page.waitForFunction(
            () => !!document.querySelector('.ag-center-cols-container .ag-row'),
            { timeout: 60000 }
        );
        report.firstPaintSec = Number(((Date.now() - t0) / 1000).toFixed(2));

        const snapshot = async label => {
            const { heapMb, domNodes } = await pageHeapMb(page);
            const state = await page.evaluate(() => {
                const api = window.__VSP_SPIKE_API__;
                const s = window.__VSP_SPIKE__;
                return {
                    rowModel: api ? api.getGridOption('rowModelType') : null,
                    totalRows: s.totalRows,
                    firstVisibleRowIndex: api ? api.getFirstDisplayedRowIndex() : null,
                    domRows: document.querySelectorAll('.ag-center-cols-container .ag-row').length,
                    blocks: s.blocks,
                    materialized: s.materialized,
                    error: s.error
                };
            });
            const step = Object.assign({ label, pageHeapMb: heapMb, domNodes }, state);
            report.steps.push(step);
            return step;
        };

        await snapshot('initial load');
        if (opts.shots) { await page.screenshot({ path: path.join(opts.shots, 'spike-01-top.png') }); }

        const total = report.steps[0].totalRows;
        for (const frac of [0.5, 1]) {
            const target = Math.max(0, Math.floor(total * frac) - 2);
            await page.evaluate(i => window.__VSP_SPIKE_API__.ensureIndexVisible(i, 'top'), target);
            await page.waitForTimeout ? await page.waitForTimeout(1500) : await new Promise(r => setTimeout(r, 1500));
            await snapshot(`jumped to row ${target.toLocaleString()}`);
        }
        if (opts.shots) { await page.screenshot({ path: path.join(opts.shots, 'spike-02-last-row.png') }); }

        // Random deep jumps exercise block eviction (maxBlocksInCache).
        for (let i = 0; i < 40; i++) {
            await page.evaluate(n => window.__VSP_SPIKE_API__.ensureIndexVisible(n, 'top'),
                Math.floor(Math.random() * total));
            await new Promise(r => setTimeout(r, 120));
        }
        await new Promise(r => setTimeout(r, 1500));
        await snapshot('after 40 random deep jumps');
        if (opts.shots) { await page.screenshot({ path: path.join(opts.shots, 'spike-03-after-scrolling.png') }); }
    } catch (err) {
        report.errors.push('FATAL: ' + String(err && err.message ? err.message : err).slice(0, 400));
    } finally {
        await browser.close().catch(() => undefined);
    }

    console.log(JSON.stringify(report, null, 2));
    return report.errors.length ? 1 : 0;
}

main().then(
    code => process.exit(code),
    err => { console.error(err && err.stack ? err.stack : String(err)); process.exit(2); }
);
