/**
 * Byte-offset index over a CSV: random access to any row range without holding
 * the table in memory. Used by threshold-switched AG Grid infinite row model.
 *
 * See docs/large-files.md Phase 2.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
    detectDelimiter,
    parseCSVHeaders,
    ROW_NUM_NAME,
    type RowItems
} from './vsplotter';

const QUOTE = 0x22;
const LF = 0x0a;
const CR = 0x0d;

export type CsvColumnTypes = { [key: string]: 'number' | 'text' | 'datetime' };

export type CsvRowIndex = {
    file: string;
    size: number;
    delimiter: string;
    /** Headers including synthetic {@link ROW_NUM_NAME}. */
    headers: string[];
    /** Headers as they appear on disk (no {@link ROW_NUM_NAME}). */
    fileHeaders: string[];
    rowCount: number;
    /** File modification time when the index was built (ms since epoch). */
    mtimeMs: number;
    /** Absolute byte offset of each data record start. */
    offsets: Float64Array;
    indexBytes: number;
    columnTypes?: CsvColumnTypes;
    /** @internal retained open descriptor — use {@link CsvRowIndex.close}. */
    _fd: number;
    close(): void;
};

export type BuildCsvRowIndexOptions = {
    chunkSize?: number;
    delimiter?: string;
    /** Infer number/text from the first data row (same as parseCSVRows). */
    inferColumnTypes?: boolean;
};

export type ReadCsvRowBlockOptions = {
    convertNumericColumns?: boolean;
    columnTypes?: CsvColumnTypes;
    /** Physical file columns to keep (ROW_NUM_NAME always included). */
    columnsToInclude?: string[];
};

const CSV_LIKE = new Set(['.csv', '.tsv', '.txt']);

/** The file was truncated or rewritten after it was indexed; offsets no longer match its bytes. */
export class CsvIndexStaleError extends Error {
    constructor(file: string) {
        super(`${path.basename(file)} changed on disk after it was indexed. Reload to read it again.`);
        this.name = 'CsvIndexStaleError';
    }
}

/** Read exactly `len` bytes at `position`, or throw when the file is now shorter. */
function readExactly(fd: number, file: string, len: number, position: number): Buffer {
    const buf = Buffer.alloc(len);
    let done = 0;
    while (done < len) {
        const n = fs.readSync(fd, buf, done, len - done, position + done);
        if (n <= 0) {
            throw new CsvIndexStaleError(file);
        }
        done += n;
    }
    return buf;
}

/**
 * True when the file on disk no longer matches the index: it shrank, was
 * replaced, or was modified after the index was built. Appends that keep the
 * indexed prefix intact still report true (mtime moves); callers decide whether
 * to rebuild.
 */
export function csvIndexChanged(index: Pick<CsvRowIndex, 'file' | 'size' | 'mtimeMs'>): boolean {
    try {
        const st = fs.statSync(index.file);
        return st.size !== index.size || st.mtimeMs !== index.mtimeMs;
    } catch {
        return true;
    }
}

/** True when `file` is a CSV-like path we can offset-index (not JSON). */
export function isCsvLikePath(file: string): boolean {
    return CSV_LIKE.has(path.extname(file).toLowerCase());
}

/**
 * Quote-aware scan: record the byte offset of every data record start.
 * Newlines inside quoted fields do not begin a record.
 */
export function buildCsvRowIndex(
    file: string,
    opts: BuildCsvRowIndexOptions = {}
): CsvRowIndex {
    const abs = path.resolve(file);
    const chunkSize = opts.chunkSize && opts.chunkSize > 0 ? opts.chunkSize : 1 << 20;
    const fd = fs.openSync(abs, 'r');
    const st = fs.fstatSync(fd);
    const size = st.size;
    const buf = Buffer.allocUnsafe(chunkSize);

    let offsets = new Float64Array(Math.max(1024, Math.min(1 << 20, Math.ceil(size / 32))));
    let count = 0;
    const push = (off: number) => {
        if (count === offsets.length) {
            const grown = new Float64Array(offsets.length * 2);
            grown.set(offsets);
            offsets = grown;
        }
        offsets[count++] = off;
    };

    let pos = 0;
    let inQuotes = false;
    let headerEnd = -1;
    let recordStart = 0;
    // Carried across bytes and chunk reads: the previous terminator was a lone CR,
    // so a following LF is the second half of a CRLF and must not open a new record.
    let prevCR = false;

    const boundary = (absOff: number) => {
        if (headerEnd < 0) {
            headerEnd = absOff;
        } else if (absOff > recordStart) {
            // Skip blank lines (consecutive newlines / CR-only gaps).
            push(recordStart);
        }
        recordStart = absOff + 1;
    };

    while (pos < size) {
        const n = fs.readSync(fd, buf, 0, chunkSize, pos);
        if (n <= 0) {
            break;
        }
        for (let i = 0; i < n; i++) {
            const c = buf[i];
            const absOff = pos + i;
            if (c === QUOTE) {
                inQuotes = !inQuotes;
                prevCR = false;
                continue;
            }
            if (inQuotes) {
                prevCR = false;
                continue;
            }
            if (c === LF) {
                if (prevCR) {
                    // LF half of a CRLF: the CR already ended the record.
                    recordStart = absOff + 1;
                    prevCR = false;
                    continue;
                }
                boundary(absOff);
                continue;
            }
            if (c === CR) {
                // CR terminates a record (classic-Mac CR-only, or the CR of a CRLF).
                boundary(absOff);
                prevCR = true;
                continue;
            }
            prevCR = false;
        }
        pos += n;
    }
    if (headerEnd >= 0 && recordStart < size) {
        push(recordStart);
    }

    const headerBytes = Buffer.allocUnsafe(Math.max(headerEnd, 0));
    if (headerEnd > 0) {
        fs.readSync(fd, headerBytes, 0, headerEnd, 0);
    }
    const headerLine = headerBytes.toString('utf8').replace(/\r$/, '');
    let delimiter = opts.delimiter;
    if (!delimiter || delimiter === 'auto') {
        delimiter = detectDelimiter(headerLine || ',');
    }
    const headers = headerLine ? parseCSVHeaders(headerLine, delimiter) : [ROW_NUM_NAME];
    const fileHeaders = headers.filter(h => h !== ROW_NUM_NAME);

    let columnTypes: CsvColumnTypes | undefined;
    if (opts.inferColumnTypes !== false && count > 0) {
        const first = readRawRecord(fd, offsets[0], count > 1 ? offsets[1] : size);
        const cells = splitRecord(first, delimiter);
        columnTypes = {};
        for (let hi = 0; hi < headers.length; hi++) {
            const key = headers[hi];
            if (key === ROW_NUM_NAME) {
                columnTypes[key] = 'number';
                continue;
            }
            const value = cells[hi - 1] ?? '';
            if (value === '') {
                columnTypes[key] = 'text';
            } else {
                const num = Number(value);
                columnTypes[key] = !isNaN(num) && isFinite(num) ? 'number' : 'text';
            }
        }
    }

    const trimmed = offsets.subarray(0, count);
    let closed = false;
    return {
        file: abs,
        size,
        delimiter,
        headers,
        fileHeaders,
        rowCount: count,
        mtimeMs: st.mtimeMs,
        offsets: trimmed,
        indexBytes: count * 8,
        columnTypes,
        _fd: fd,
        close() {
            if (closed) {
                return;
            }
            closed = true;
            try {
                fs.closeSync(fd);
            } catch {
                /* already closed */
            }
        }
    };
}

function readRawRecord(fd: number, from: number, to: number): string {
    const len = Math.max(0, to - from);
    if (len === 0) {
        return '';
    }
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, from);
    // Drop trailing CR/LF that belong to the record terminator of the *previous*
    // boundary (we start at the first byte of the record).
    let end = len;
    while (end > 0 && (buf[end - 1] === LF || buf[end - 1] === CR)) {
        end--;
    }
    return buf.toString('utf8', 0, end);
}

/** RFC4180-ish field split (delimiter-aware; handles "" escapes). */
export function splitRecord(line: string, delimiter = ','): string[] {
    const out: string[] = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quoted) {
            if (ch === '"') {
                if (line[i + 1] === '"') {
                    field += '"';
                    i++;
                } else {
                    quoted = false;
                }
            } else {
                field += ch;
            }
            continue;
        }
        if (ch === '"') {
            quoted = true;
        } else if (ch === delimiter) {
            out.push(field);
            field = '';
        } else {
            field += ch;
        }
    }
    out.push(field);
    return out;
}

function openIndexFd(index: CsvRowIndex): number {
    return fs.openSync(index.file, 'r');
}

/**
 * Read rows `[start, start + limit)` as objects keyed by header.
 * Injects 1-based {@link ROW_NUM_NAME} from the file ordinal (parse order).
 */
export function readCsvRowBlock(
    index: CsvRowIndex,
    start: number,
    limit: number,
    opts: ReadCsvRowBlockOptions = {}
): RowItems[] {
    if (start < 0 || start >= index.rowCount || limit <= 0) {
        return [];
    }
    const end = Math.min(start + limit, index.rowCount);
    const from = index.offsets[start];
    const to = end < index.rowCount ? index.offsets[end] : index.size;
    // Short reads mean the file shrank under the index: refuse rather than parse
    // whatever bytes happen to sit in an uninitialized buffer.
    if (fs.fstatSync(index._fd).size < to) {
        throw new CsvIndexStaleError(index.file);
    }
    const text = readExactly(index._fd, index.file, to - from, from).toString('utf8');

    const convert = !!opts.convertNumericColumns;
    const types = opts.columnTypes || index.columnTypes || {};
    const include = opts.columnsToInclude
        ? new Set([ROW_NUM_NAME, ...opts.columnsToInclude])
        : null;

    const rows: RowItems[] = [];
    let rowOrd = start;
    let i = 0;
    while (i < text.length && rowOrd < end) {
        let lineEnd = i;
        let inQuotes = false;
        while (lineEnd < text.length) {
            const ch = text[lineEnd];
            if (ch === '"') {
                inQuotes = !inQuotes;
                lineEnd++;
                continue;
            }
            if ((ch === '\n' || ch === '\r') && !inQuotes) {
                break;
            }
            lineEnd++;
        }
        let line = text.slice(i, lineEnd);
        if (line.endsWith('\r')) {
            line = line.slice(0, -1);
        }
        i = lineEnd;
        if (text[i] === '\r') {
            i++;
        }
        if (text[i] === '\n') {
            i++;
        }
        if (line.length === 0) {
            continue;
        }

        const cells = splitRecord(line, index.delimiter);
        const row: RowItems = {};
        for (let hi = 0; hi < index.headers.length; hi++) {
            const key = index.headers[hi];
            if (include && !include.has(key)) {
                continue;
            }
            if (key === ROW_NUM_NAME) {
                row[key] = rowOrd + 1;
                continue;
            }
            const raw = cells[hi - 1] ?? '';
            if (convert && types[key] === 'number' && raw !== '') {
                const num = Number(raw);
                row[key] = isNaN(num) ? raw : num;
            } else {
                row[key] = raw;
            }
        }
        rows.push(row);
        rowOrd++;
    }
    return rows;
}

/**
 * Read a single physical column (no ROW_NUM) for sort/filter index builds.
 * Returns parallel arrays of length `index.rowCount`.
 */
export function readCsvColumn(
    index: CsvRowIndex,
    header: string
): (string | number | null)[] {
    if (header === ROW_NUM_NAME) {
        const out: number[] = new Array(index.rowCount);
        for (let i = 0; i < index.rowCount; i++) {
            out[i] = i + 1;
        }
        return out;
    }
    const colIdx = index.fileHeaders.indexOf(header);
    if (colIdx < 0) {
        return new Array(index.rowCount).fill(null);
    }
    const types = index.columnTypes || {};
    const asNumber = types[header] === 'number';
    const values: (string | number | null)[] = new Array(index.rowCount);
    const block = 4096;
    for (let start = 0; start < index.rowCount; start += block) {
        const rows = readCsvRowBlock(index, start, block, {
            convertNumericColumns: asNumber,
            columnsToInclude: [header]
        });
        for (let i = 0; i < rows.length; i++) {
            values[start + i] = rows[i][header] ?? null;
        }
    }
    return values;
}

/**
 * Build a permutation of file row indices under an optional single-column sort
 * and/or a case-insensitive quick-filter substring across all columns.
 *
 * Scans in blocks so peak memory stays O(block × columns) plus the permutation.
 */
export function buildRowPermutation(
    index: CsvRowIndex,
    opts: {
        sortCol?: string;
        sortDir?: 'asc' | 'desc';
        quickFilter?: string;
        columnsToInclude?: string[];
        onProgress?: (fraction: number) => void;
    } = {}
): Uint32Array {
    const n = index.rowCount;
    const q = (opts.quickFilter || '').trim().toLowerCase();
    const needFilter = q.length > 0;
    const needSort = !!(opts.sortCol && opts.sortCol.length);

    if (!needFilter && !needSort) {
        const identity = new Uint32Array(n);
        for (let i = 0; i < n; i++) {
            identity[i] = i;
        }
        return identity;
    }

    const matched: number[] = [];
    const sortVals: (string | number | null)[] | null = needSort ? new Array(n) : null;
    const block = 2048;
    const cols = opts.columnsToInclude;

    for (let start = 0; start < n; start += block) {
        const rows = readCsvRowBlock(index, start, block, {
            convertNumericColumns: true,
            columnsToInclude: cols
        });
        for (let i = 0; i < rows.length; i++) {
            const ord = start + i;
            const row = rows[i];
            if (needFilter) {
                let hit = false;
                for (const key of index.headers) {
                    if (cols && key !== ROW_NUM_NAME && !cols.includes(key)) {
                        continue;
                    }
                    const v = row[key];
                    if (v !== null && v !== undefined && String(v).toLowerCase().includes(q)) {
                        hit = true;
                        break;
                    }
                }
                if (!hit) {
                    if (sortVals) {
                        sortVals[ord] = null;
                    }
                    continue;
                }
            }
            matched.push(ord);
            if (sortVals && opts.sortCol) {
                sortVals[ord] = row[opts.sortCol] ?? null;
            }
        }
        if (opts.onProgress) {
            opts.onProgress(Math.min(1, (start + block) / n));
        }
    }

    if (needSort && sortVals && opts.sortCol) {
        const dir = opts.sortDir === 'desc' ? -1 : 1;
        matched.sort((a, b) => {
            const va = sortVals[a];
            const vb = sortVals[b];
            if (va === vb) {
                return a - b;
            }
            if (va === null || va === undefined || va === '') {
                return 1;
            }
            if (vb === null || vb === undefined || vb === '') {
                return -1;
            }
            if (typeof va === 'number' && typeof vb === 'number') {
                return (va - vb) * dir;
            }
            return String(va).localeCompare(String(vb)) * dir;
        });
    }

    return Uint32Array.from(matched);
}

/**
 * Read rows by file-ordinal permutation (sorted / filtered view).
 * `permutation[i]` is the file row index for display row `i`.
 */
export function readCsvRowsByPermutation(
    index: CsvRowIndex,
    permutation: Uint32Array,
    start: number,
    limit: number,
    opts: ReadCsvRowBlockOptions = {}
): RowItems[] {
    if (start < 0 || start >= permutation.length || limit <= 0) {
        return [];
    }
    const end = Math.min(start + limit, permutation.length);
    const out: RowItems[] = [];
    let runStart = start;
    while (runStart < end) {
        let runEnd = runStart + 1;
        while (
            runEnd < end &&
            permutation[runEnd] === permutation[runEnd - 1] + 1
        ) {
            runEnd++;
        }
        const fileStart = permutation[runStart];
        const rows = readCsvRowBlock(index, fileStart, runEnd - runStart, opts);
        for (const row of rows) {
            out.push(row);
        }
        runStart = runEnd;
    }
    return out;
}
