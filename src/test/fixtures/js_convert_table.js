'use strict';
const fs = require('fs');

export default async function convert(ctx) {
    ctx.log('table converter');
    const text = fs.readFileSync(ctx.sourcePath, 'utf8').trim();
    const n = Number(text) || 3;
    const rows = [];
    for (let i = 0; i < n; i++) {
        rows.push({ x: i + 1, y: (i + 1) * 10 });
        ctx.reportProgress({
            message: `row ${i + 1}`,
            increment: 100 / n
        });
    }
    return { headers: ['x', 'y'], rows };
}
