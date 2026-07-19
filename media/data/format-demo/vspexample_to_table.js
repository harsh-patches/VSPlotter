/**
 * In-process JS converter for the shipped `.vspexample` sensor-log format.
 *
 * Format (v1):
 *   # VSPlotter Example Sensor Log v1
 *   # columns: time,temp,pressure
 *   # delimiter: |
 *   0.0|20.000|105.000
 *
 * Returns `{ headers, rows }` so VSPlotter serializes CSV/JSON to `${output}`.
 * Reports incremental progress via `ctx.reportProgress` when a UI host is attached.
 */
'use strict';

const fs = require('fs');

const MAGIC = '# VSPlotter Example Sensor Log v1';
const HEADERS = ['time', 'temp', 'pressure'];

export default async function convert(ctx) {
    ctx.log(`Reading ${ctx.sourcePath}`);
    const sourceLines = fs.readFileSync(ctx.sourcePath, 'utf8').split(/\r?\n/);
    const first = sourceLines.find(line => line.trim());
    if (first !== MAGIC) {
        throw new Error(`Expected "${MAGIC}" header`);
    }

    const dataLines = sourceLines
        .map((text, index) => ({ text: text.trim(), lineNumber: index + 1 }))
        .filter(line => line.text && !line.text.startsWith('#'));

    if (dataLines.length === 0) {
        throw new Error('No data rows found in .vspexample file');
    }

    const rows = [];
    for (let i = 0; i < dataLines.length; i++) {
        const { text, lineNumber } = dataLines[i];
        const parts = text.split('|');
        if (parts.length !== 3) {
            throw new Error(`Invalid sensor row at line ${lineNumber}: expected 3 pipe-delimited fields`);
        }
        const values = parts.map(Number);
        if (values.some(value => !Number.isFinite(value))) {
            throw new Error(`Invalid sensor row at line ${lineNumber}: non-numeric field`);
        }
        const [time, temp, pressure] = values;
        rows.push({ time, temp, pressure });
        ctx.reportProgress({
            message: `Parsed ${i + 1} of ${dataLines.length} rows`,
            increment: 100 / dataLines.length
        });
    }

    ctx.log(`Parsed ${rows.length} rows from ${ctx.sourcePath}`);
    return {
        headers: HEADERS,
        rows
    };
}
