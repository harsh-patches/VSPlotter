#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const src = process.argv[2], dst = process.argv[3];
if (!src || !dst) { process.stderr.write('Usage: fake_to_csv.js SRC DST\n'); process.exit(1); }
fs.mkdirSync(path.dirname(dst) || '.', { recursive: true });
const n = 40;
const lines = ['time,temp,pressure'];
for (let i = 0; i < n; i++) {
  const t = i * 0.5;
  lines.push(`${t},${20 + 10*Math.sin(t/3)},${100 + 5*Math.cos(t/2)}`);
}
const tmp = dst + '.tmp';
fs.writeFileSync(tmp, lines.join('\n') + '\n');
fs.renameSync(tmp, dst);
process.stderr.write(`converted ${src} -> ${dst} (${n} rows)\n`);
