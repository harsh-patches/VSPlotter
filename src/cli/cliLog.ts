import * as fs from 'fs';
import * as path from 'path';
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

/**
 * Throttled 0…total counter (chunk writes, etc.).
 * TTY: overwrite one line; non-TTY: log every ~5%.
 * Call {@link CliCountProgress.finish} to clear the in-place line before the next log.
 */
export type CliCountProgress = {
    update: (done: number) => void;
    finish: () => void;
};

export function createCliCountProgressReporter(
    tag: string,
    format: (done: number, total: number, pct: number) => string,
    total: number
): CliCountProgress {
    let lastPct = -1;
    let lastLogMs = 0;
    const useCarriage = !!process.stdout.isTTY && !process.env.NO_COLOR;
    const n = Math.max(0, total);

    const write = (done: number, final: boolean) => {
        const pct = n > 0 ? Math.min(100, Math.floor((done / n) * 100)) : 100;
        const now = Date.now();
        if (!final && pct <= lastPct && now - lastLogMs < 250) {
            return;
        }
        lastPct = pct;
        lastLogMs = now;
        const line = `[${tag}] ${format(Math.min(done, n), n, pct)}`;
        if (useCarriage) {
            process.stdout.write(`\r\x1b[36m${line}\x1b[0m`);
            if (final) {
                process.stdout.write('\n');
            }
            return;
        }
        if (final || pct % 5 === 0 || pct === 0) {
            console.log(line);
        }
    };

    return {
        update: done => write(done, false),
        finish: () => {
            if (useCarriage) {
                process.stdout.write('\r\x1b[K');
            }
        }
    };
}

/** ` (401 MB)` when the file is at least 1 MB; otherwise empty. */
export function formatCliSizeSuffix(filePath: string): string {
    try {
        const mb = fs.statSync(filePath).size / (1024 * 1024);
        if (!(mb >= 1)) {
            return '';
        }
        return ` (${mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)} MB)`;
    } catch {
        return '';
    }
}

export function cliParseUsesProgress(filePath: string): boolean {
    try {
        return shouldUseDashboardParseProgress(fs.statSync(filePath).size);
    } catch {
        return false;
    }
}

/** Incremental CSV parse progress when the file is large enough; otherwise undefined. */
export function cliParseProgressForFile(
    tag: string,
    filePath: string,
    quiet?: boolean
): ParseProgressCallback | undefined {
    if (quiet || !cliParseUsesProgress(filePath)) {
        return undefined;
    }
    return createCliParseProgressReporter(path.basename(filePath), tag);
}
