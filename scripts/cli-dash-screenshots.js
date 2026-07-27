#!/usr/bin/env node
/**
 * Capture CLI offline dashboard screenshots with Playwright.
 * Usage: node scripts/cli-dash-screenshots.js [outDir]
 */
const path = require('path');
const fs = require('fs');
const http = require('http');

async function main() {
    const { chromium } = require('playwright');
    const root = path.resolve(__dirname, '..');
    const emitDir = path.resolve(
        process.argv[2] || path.join(root, 'out', 'cli-include-html-direct')
    );
    const indexPath = path.join(emitDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
        throw new Error('Missing ' + indexPath + ' — emit the dashboard first');
    }

    const shotDir = path.join(root, 'media', 'gifs', 'cli-regression-shots');
    fs.mkdirSync(shotDir, { recursive: true });

    // Headless Chromium without a locale throws inside uPlot's Intl setup
    // ("Incorrect locale information provided"), leaving `uPlot` undefined.
    const browser = await chromium.launch({
        headless: true,
        args: ['--lang=en-US']
    });
    const context = await browser.newContext({
        locale: 'en-US',
        viewport: { width: 1280, height: 900 },
        deviceScaleFactor: 1
    });
    const page = await context.newPage();

    // Prefer HTTP over file:// so relative assets resolve like a real open.
    let server;
    let baseUrl;
    await new Promise((resolve, reject) => {
        server = http.createServer((req, res) => {
            const rel = decodeURIComponent((req.url || '/').split('?')[0]);
            const filePath = path.join(
                emitDir,
                rel === '/' ? 'index.html' : rel.replace(/^\//, '')
            );
            const root = path.resolve(emitDir);
            const resolved = path.resolve(filePath);
            const relToRoot = path.relative(root, resolved);
            const inside =
                relToRoot === '' || (!relToRoot.startsWith('..') && !path.isAbsolute(relToRoot));
            if (!inside || !fs.existsSync(resolved)) {
                res.writeHead(404);
                res.end('missing');
                return;
            }
            const ext = path.extname(resolved);
            const types = {
                '.html': 'text/html',
                '.js': 'text/javascript',
                '.css': 'text/css',
                '.json': 'application/json',
                '.png': 'image/png',
                '.csv': 'text/csv'
            };
            res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
            fs.createReadStream(resolved).pipe(res);
        });
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            baseUrl = `http://127.0.0.1:${addr.port}/index.html`;
            resolve();
        });
        server.on('error', reject);
    });

    try {
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

        // Wait for include islands / stats / plots to hydrate.
        try {
            await page.waitForFunction(
                () => {
                    const stats = document.querySelectorAll('.stat-value');
                    const plots = document.querySelectorAll('.dash-plot canvas, .u-wrap canvas');
                    const plotOk =
                        typeof uPlot === 'function' &&
                        (plots.length >= 1 ||
                            document.querySelectorAll('.dash-plot').length >= 1);
                    return (stats.length >= 2 && plotOk) || plots.length >= 1;
                },
                { timeout: 45000 }
            );
        } catch (_) {
            /* still capture whatever rendered */
        }
        await page.waitForTimeout(2500);

        const errors = await page.$$eval('.dash-error', els =>
            els.map(e => (e.textContent || '').trim()).filter(Boolean)
        );
        const statTexts = await page.$$eval('.stat-value', els =>
            els.slice(0, 8).map(e => (e.textContent || '').trim())
        );
        const includeCount = await page.$$eval(
            '[data-vsp-include-id], .vsp-include-island',
            els => els.length
        );
        const canvasCount = await page.$$eval(
            '.dash-plot canvas, .u-wrap canvas',
            els => els.length
        );

        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(200);
        const viewportPath = path.join(shotDir, '04-cli-html-include-shell-viewport.png');
        await page.screenshot({ path: viewportPath });

        const fullPath = path.join(shotDir, '01-cli-html-include-shell-full.png');
        await page.screenshot({ path: fullPath, fullPage: true });

        // KPI band via bounding box (avoid scrollIntoViewIfNeeded flakiness)
        const kpiBox = await page.evaluate(() => {
            const el = document.querySelector('#kpis');
            if (!el) {
                return null;
            }
            const r = el.getBoundingClientRect();
            return {
                x: Math.max(0, r.x + window.scrollX - 8),
                y: Math.max(0, r.y + window.scrollY - 8),
                width: Math.min(r.width + 16, document.documentElement.scrollWidth),
                height: Math.min(r.height + 16, 600)
            };
        });
        if (kpiBox && kpiBox.width > 10 && kpiBox.height > 10) {
            await page.screenshot({
                path: path.join(shotDir, '02-cli-html-include-shell-kpis.png'),
                clip: kpiBox
            });
        }

        await page.evaluate(() => {
            const el = document.querySelector('#charts');
            if (el) {
                el.scrollIntoView({ block: 'start' });
            }
        });
        await page.waitForTimeout(1200);
        const chartsBox = await page.evaluate(() => {
            const el = document.querySelector('#charts');
            if (!el) {
                return null;
            }
            const r = el.getBoundingClientRect();
            return {
                x: Math.max(0, r.x + window.scrollX - 8),
                y: Math.max(0, r.y + window.scrollY - 8),
                width: Math.min(r.width + 16, document.documentElement.scrollWidth),
                height: Math.min(Math.max(r.height + 16, 200), 900)
            };
        });
        if (chartsBox && chartsBox.width > 10 && chartsBox.height > 10) {
            await page.screenshot({
                path: path.join(shotDir, '03-cli-html-include-shell-charts.png'),
                clip: chartsBox
            });
        }

        console.log(
            JSON.stringify(
                {
                    shotDir,
                    fullPath,
                    viewportPath,
                    errors,
                    statTexts,
                    includeCount,
                    canvasCount
                },
                null,
                2
            )
        );
        if (errors.length || canvasCount < 1) {
            process.exitCode = 2;
        }
    } finally {
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
