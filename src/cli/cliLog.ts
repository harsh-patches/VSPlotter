import * as fs from 'fs';
import { shouldUseDashboardParseProgress } from '../dashboard';
import type { ParseProgressCallback } from '../vsplotter';

/** Cyan progress/info on stdout — never stderr (terminals paint stderr red). */
export function cliInfoLog(tag: string, msg: string): void {
    const line = `[${tag}] ${msg}`;
    if (process.env.NO_COLOR || !process.stdout.isTTY) {
        console.log(line);
        return;
    }
    console.log(`\x1b[36m${line}\x1b[0m`);
}

function formatCliParseMessage(
    fileLabel: string,
    percentage: number,
    rowsParsed: number
): string {
    return `parsing ${fileLabel}: ${percentage.toFixed(1)}% (${rowsParsed} rows)`;
}

/**
 * Throttled parse progress for CLI dashboard/check loads.
 * TTY: overwrite one line; non-TTY: log every ~5%.
 */
export function createCliParseProgressReporter(
    fileLabel: string,
    tag = 'dash'
): ParseProgressCallback {
    let lastPct = -1;
    let lastLogMs = 0;
    const useCarriage = !!process.stdout.isTTY && !process.env.NO_COLOR;

    return (progress) => {
        if (progress.phase === 'complete') {
            if (useCarriage) {
                process.stdout.write('\r\x1b[K');
            }
            cliInfoLog(tag, `${fileLabel}: ${progress.rowsParsed} rows`);
            return;
        }

        const pct = Math.floor(progress.percentage);
        const now = Date.now();
        if (pct <= lastPct && now - lastLogMs < 250) {
            return;
        }
        lastPct = pct;
        lastLogMs = now;

        const line = `[${tag}] ${formatCliParseMessage(
            fileLabel,
            progress.percentage,
            progress.rowsParsed
        )}`;
        if (useCarriage) {
            process.stdout.write(`\r\x1b[36m${line}\x1b[0m`);
        } else if (pct % 5 === 0 || pct === 0) {
            console.log(line);
        }
    };
}

export function cliParseUsesProgress(filePath: string): boolean {
    try {
        return shouldUseDashboardParseProgress(fs.statSync(filePath).size);
    } catch {
        return false;
    }
}
