/**
 * One forward pass over a CSV offset index that feeds several consumers.
 *
 * Streaming checks, aggregates, and plot envelopes are written as scanners
 * (columns + per-row visit). {@link scanIndexSync} serves the CLI;
 * {@link scanIndexAsync} yields between blocks so the VS Code extension host
 * stays responsive while a multi-gigabyte file is read.
 */
import { readCsvRowBlock, type CsvRowIndex } from './csvRowIndex';
import { ROW_NUM_NAME, type RowItems } from './vsplotter';

export const SCAN_BLOCK_ROWS = 8192;

export type RowScanner = {
    /** Physical columns this scanner reads (ROW_NUM_NAME is always present on rows). */
    columns: string[];
    visit(ordinal: number, row: RowItems): void;
};

export type ScanRange = { start: number; end: number };

export type ScanAsyncOptions = {
    range?: ScanRange;
    /** Called with 0..1 after each block. */
    onProgress?: (fraction: number) => void;
    /** Return true to stop early (the caller discards partial results). */
    isCancelled?: () => boolean;
};

function unionColumns(scanners: RowScanner[]): string[] | undefined {
    const set = new Set<string>();
    for (const s of scanners) {
        for (const c of s.columns) {
            if (c && c !== ROW_NUM_NAME) {
                set.add(c);
            }
        }
    }
    return set.size ? Array.from(set) : [];
}

function bounds(index: CsvRowIndex, range?: ScanRange): ScanRange {
    const start = Math.max(0, range?.start ?? 0);
    const end = Math.min(index.rowCount, Math.max(start, range?.end ?? index.rowCount));
    return { start, end };
}

function readBlock(index: CsvRowIndex, at: number, end: number, cols: string[] | undefined): RowItems[] {
    return readCsvRowBlock(index, at, Math.min(SCAN_BLOCK_ROWS, end - at), {
        convertNumericColumns: true,
        columnsToInclude: cols
    });
}

function feed(scanners: RowScanner[], at: number, rows: RowItems[]): void {
    for (let i = 0; i < rows.length; i++) {
        const ordinal = at + i;
        const row = rows[i];
        for (let s = 0; s < scanners.length; s++) {
            scanners[s].visit(ordinal, row);
        }
    }
}

/** Read `range` (default: every row) once and hand each row to every scanner. */
export function scanIndexSync(index: CsvRowIndex, scanners: RowScanner[], range?: ScanRange): void {
    if (!scanners.length) {
        return;
    }
    const cols = unionColumns(scanners);
    const { start, end } = bounds(index, range);
    for (let at = start; at < end; at += SCAN_BLOCK_ROWS) {
        feed(scanners, at, readBlock(index, at, end, cols));
    }
}

const yieldToEventLoop = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/** Same pass as {@link scanIndexSync}, yielding to the event loop after every block. */
export async function scanIndexAsync(
    index: CsvRowIndex,
    scanners: RowScanner[],
    opts: ScanAsyncOptions = {}
): Promise<boolean> {
    if (!scanners.length) {
        return true;
    }
    const cols = unionColumns(scanners);
    const { start, end } = bounds(index, opts.range);
    const total = Math.max(1, end - start);
    for (let at = start; at < end; at += SCAN_BLOCK_ROWS) {
        if (opts.isCancelled?.()) {
            return false;
        }
        feed(scanners, at, readBlock(index, at, end, cols));
        opts.onProgress?.(Math.min(1, (at + SCAN_BLOCK_ROWS - start) / total));
        await yieldToEventLoop();
    }
    return true;
}

/** Numeric value of a cell the way dashboard expressions see it: blanks and text are not numbers. */
export function numericCell(v: unknown): number | null {
    if (typeof v === 'number') {
        return Number.isFinite(v) ? v : null;
    }
    if (typeof v === 'string') {
        if (v.trim() === '') {
            return null;
        }
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

/**
 * Running count/min/max/sum/variance. Variance uses sums shifted by the first
 * value, which stays accurate when samples sit far from zero (timestamps,
 * offsets) where the naive E[x^2] - mean^2 cancels catastrophically.
 */
export type RunningStats = {
    count: number;
    min: number;
    max: number;
    sum: number;
    shift: number;
    shiftedSum: number;
    shiftedSumSq: number;
};

export function emptyRunningStats(): RunningStats {
    return { count: 0, min: Infinity, max: -Infinity, sum: 0, shift: 0, shiftedSum: 0, shiftedSumSq: 0 };
}

export function pushRunningStat(s: RunningStats, x: number): void {
    if (s.count === 0) {
        s.shift = x;
    }
    s.count++;
    if (x < s.min) {
        s.min = x;
    }
    if (x > s.max) {
        s.max = x;
    }
    s.sum += x;
    const d = x - s.shift;
    s.shiftedSum += d;
    s.shiftedSumSq += d * d;
}

/** Arithmetic mean summed in row order, so it equals `analysis.mean` bit for bit. */
export function runningMean(s: RunningStats): number {
    return s.count > 0 ? s.sum / s.count : NaN;
}

/** Population standard deviation (same as `analysis.std`). */
export function runningStd(s: RunningStats): number {
    if (s.count === 0) {
        return NaN;
    }
    const n = s.count;
    return Math.sqrt(Math.max(0, (s.shiftedSumSq - (s.shiftedSum * s.shiftedSum) / n) / n));
}
