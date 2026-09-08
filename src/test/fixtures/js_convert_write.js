'use strict';
const fs = require('fs');
const path = require('path');

export default async function convert(ctx) {
    fs.mkdirSync(path.dirname(ctx.outputPath), { recursive: true });
    fs.writeFileSync(ctx.outputPath, 'p,q\n9,8\n', 'utf8');
}
