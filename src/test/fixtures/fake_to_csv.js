#!/usr/bin/env node
/**
 * Test fixture converter for VSPlotter format handlers.
 * Usage: node fake_to_csv.js <src> <dst>
 * Writes a tiny CSV to dst and increments <dst>.counter (sibling) each run.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const src = process.argv[2];
const dst = process.argv[3];
if (!src || !dst) {
    process.stderr.write('Usage: fake_to_csv.js SRC DST\n');
    process.exit(1);
}
if (process.env.FAKE_FAIL === '1') {
    process.stderr.write('forced failure\n');
    process.exit(3);
}
if (process.env.FAKE_HANG === '1') {
    setTimeout(() => {}, 60000);
    return;
}

fs.mkdirSync(path.dirname(dst) || '.', { recursive: true });
const counterPath = dst + '.counter';
let n = 0;
try {
    n = parseInt(fs.readFileSync(counterPath, 'utf8'), 10) || 0;
} catch {
    n = 0;
}
n += 1;
fs.writeFileSync(counterPath, String(n), 'utf8');

const content = 'x,y\n1,10\n2,20\n3,30\n';
const tmp = dst + '.tmp';
fs.writeFileSync(tmp, content, 'utf8');
fs.renameSync(tmp, dst);
