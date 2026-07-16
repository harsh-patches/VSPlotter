/**
 * Event/feature detection over aligned (x, y) series.
 *
 * These are pure functions with no VS Code or DOM dependencies so they can run
 * in the extension host, in tests, and (bundled) inside the dashboard webview
 * sandbox. Numeric detectors ignore non-finite values (null/undefined/NaN);
 * categorical detectors (`transitions`, `dwell`) skip null/undefined only.
 *
 * When an `x` series is omitted or contains a non-finite value at a position,
 * the sample index is used as the x coordinate.
 */

/** A detected point or interval of interest. */
export interface EventPoint {
    /** Sample index where the event is anchored (start index for intervals). */
    index: number;
    /** X coordinate of the event (interpolated for crossings/pulse edges). */
    x: number;
    /** Y value at the event, when meaningful (e.g. peak height, outlier value). */
    y?: number;
    /** Discriminator: 'rising' | 'falling' | 'transition' | 'pulse' | 'peak' | 'plateau' | 'outlier'. */
    kind: string;
    /** Previous value for a transition. */
    from?: number | string | null;
    /** New value for a transition. */
    to?: number | string | null;
    /** End sample index for interval events (pulses, plateaus). */
    endIndex?: number;
    /** End X coordinate for interval events. */
    xEnd?: number;
    /** xEnd - x for interval events. */
    width?: number;
    /** Integral of (y - level) over a pulse. */
    area?: number;
}

export type NumericSeries = ReadonlyArray<number | null | undefined>;
export type AnySeries = ReadonlyArray<number | string | null | undefined>;
export type CrossDirection = 'rising' | 'falling' | 'both';

export interface PeakOptions {
    /** Minimum vertical drop to the higher neighbouring valley to keep a peak. */
    minProminence?: number;
    /** Minimum x-distance between kept peaks; taller peaks win. */
    minDistance?: number;
}

function isFiniteNum(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

/** X coordinate at index `i`, falling back to the index when x is missing/non-finite. */
function xAt(x: NumericSeries | undefined, i: number): number {
    if (x) {
        const xv = x[i];
        if (isFiniteNum(xv)) {
            return xv;
        }
    }
    return i;
}

interface CompactPoint {
    x: number;
    y: number;
    idx: number;
}

/** Collapse a series to its finite (x, y) samples, preserving original indices. */
function compact(x: NumericSeries | undefined, y: NumericSeries): CompactPoint[] {
    const pts: CompactPoint[] = [];
    for (let i = 0; i < y.length; i++) {
        const yi = y[i];
        if (isFiniteNum(yi)) {
            pts.push({ x: xAt(x, i), y: yi, idx: i });
        }
    }
    return pts;
}

/** Linear x where the segment (a -> b) reaches `level`. */
function interpX(a: CompactPoint, b: CompactPoint, level: number): number {
    if (b.y === a.y) {
        return b.x;
    }
    return a.x + ((level - a.y) * (b.x - a.x)) / (b.y - a.y);
}

/**
 * Threshold crossings. Emits one {@link EventPoint} per crossing with the
 * interpolated x and `y === level`. `dir` filters to rising/falling only.
 */
export function crossings(
    x: NumericSeries | undefined,
    y: NumericSeries,
    level: number,
    dir: CrossDirection = 'both'
): EventPoint[] {
    const out: EventPoint[] = [];
    if (!isFiniteNum(level)) {
        return out;
    }
    const pts = compact(x, y);
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        if (a.y < level && b.y >= level && (dir === 'rising' || dir === 'both')) {
            out.push({ index: b.idx, x: interpX(a, b, level), y: level, kind: 'rising' });
        } else if (a.y > level && b.y <= level && (dir === 'falling' || dir === 'both')) {
            out.push({ index: b.idx, x: interpX(a, b, level), y: level, kind: 'falling' });
        }
    }
    return out;
}

/** First threshold crossing, or null. */
export function firstCross(
    x: NumericSeries | undefined,
    y: NumericSeries,
    level: number,
    dir: CrossDirection = 'both'
): EventPoint | null {
    const c = crossings(x, y, level, dir);
    return c.length ? c[0] : null;
}

/** Last threshold crossing, or null. */
export function lastCross(
    x: NumericSeries | undefined,
    y: NumericSeries,
    level: number,
    dir: CrossDirection = 'both'
): EventPoint | null {
    const c = crossings(x, y, level, dir);
    return c.length ? c[c.length - 1] : null;
}

/**
 * Value transitions. Emits one event each time a non-null value differs from
 * the previous non-null value, carrying `from`/`to`. Works on numeric columns
 * and on enum-encoded categorical columns.
 */
export function transitions(x: NumericSeries | undefined, y: AnySeries): EventPoint[] {
    const out: EventPoint[] = [];
    let prev: number | string | null = null;
    let havePrev = false;
    for (let i = 0; i < y.length; i++) {
        const v = y[i];
        if (v === null || v === undefined) {
            continue;
        }
        if (havePrev && v !== prev) {
            out.push({
                index: i,
                x: xAt(x, i),
                from: prev,
                to: v,
                kind: 'transition',
                y: isFiniteNum(v) ? v : undefined
            });
        }
        prev = v;
        havePrev = true;
    }
    return out;
}

/** Trapezoidal integral of (y - level) over a densified point sequence. */
function trapzAbove(seq: Array<{ x: number; y: number }>, level: number): number {
    let s = 0;
    for (let k = 1; k < seq.length; k++) {
        const h0 = seq[k - 1].y - level;
        const h1 = seq[k].y - level;
        s += ((h0 + h1) / 2) * (seq[k].x - seq[k - 1].x);
    }
    return s;
}

/**
 * Above-threshold pulses. Each event spans from the rising crossing (or the
 * first sample when the series starts above `level`) to the falling crossing
 * (or the last sample), with `width`, `area`, and the peak `y` inside.
 */
export function pulses(x: NumericSeries | undefined, y: NumericSeries, level: number): EventPoint[] {
    const out: EventPoint[] = [];
    if (!isFiniteNum(level)) {
        return out;
    }
    const pts = compact(x, y);
    let i = 0;
    while (i < pts.length) {
        if (pts[i].y < level) {
            i++;
            continue;
        }
        const startBoundaryX = i > 0 && pts[i - 1].y < level ? interpX(pts[i - 1], pts[i], level) : pts[i].x;
        const startIdx = pts[i].idx;
        let j = i;
        let peakY = pts[i].y;
        while (j < pts.length && pts[j].y >= level) {
            if (pts[j].y > peakY) {
                peakY = pts[j].y;
            }
            j++;
        }
        const lastAbove = j - 1;
        const endBoundaryX = j < pts.length ? interpX(pts[lastAbove], pts[j], level) : pts[lastAbove].x;
        const seq: Array<{ x: number; y: number }> = [{ x: startBoundaryX, y: level }];
        for (let k = i; k <= lastAbove; k++) {
            seq.push({ x: pts[k].x, y: pts[k].y });
        }
        if (j < pts.length) {
            seq.push({ x: endBoundaryX, y: level });
        }
        out.push({
            index: startIdx,
            x: startBoundaryX,
            xEnd: endBoundaryX,
            endIndex: pts[lastAbove].idx,
            width: endBoundaryX - startBoundaryX,
            area: trapzAbove(seq, level),
            y: peakY,
            kind: 'pulse'
        });
        i = j;
    }
    return out;
}

/** Vertical prominence of a peak relative to the higher neighbouring valley. */
function prominenceAt(pts: CompactPoint[], i: number): number {
    const h = pts[i].y;
    let leftBase = h;
    for (let k = i - 1; k >= 0; k--) {
        if (pts[k].y > h) {
            break;
        }
        if (pts[k].y < leftBase) {
            leftBase = pts[k].y;
        }
    }
    let rightBase = h;
    for (let k = i + 1; k < pts.length; k++) {
        if (pts[k].y > h) {
            break;
        }
        if (pts[k].y < rightBase) {
            rightBase = pts[k].y;
        }
    }
    return h - Math.max(leftBase, rightBase);
}

/**
 * Local maxima. A sample is a candidate peak when strictly greater than both
 * neighbours; filtered by `minProminence` and then greedily thinned so no two
 * kept peaks are within `minDistance` (in x units) of each other.
 */
export function peaks(x: NumericSeries | undefined, y: NumericSeries, opts: PeakOptions = {}): EventPoint[] {
    const minProminence = opts.minProminence ?? 0;
    const minDistance = opts.minDistance ?? 0;
    const pts = compact(x, y);
    const candidates: EventPoint[] = [];
    for (let i = 1; i < pts.length - 1; i++) {
        if (pts[i].y > pts[i - 1].y && pts[i].y > pts[i + 1].y) {
            if (prominenceAt(pts, i) >= minProminence) {
                candidates.push({ index: pts[i].idx, x: pts[i].x, y: pts[i].y, kind: 'peak' });
            }
        }
    }
    if (minDistance <= 0 || candidates.length <= 1) {
        return candidates;
    }
    const byHeight = [...candidates].sort((a, b) => (b.y ?? 0) - (a.y ?? 0));
    const kept: EventPoint[] = [];
    for (const cand of byHeight) {
        if (kept.every(k => Math.abs(k.x - cand.x) >= minDistance)) {
            kept.push(cand);
        }
    }
    return kept.sort((a, b) => a.x - b.x);
}

/**
 * Flat regions: maximal runs of two or more samples that stay within `tol` of
 * the run's first value. Reports the mean value over the region.
 */
export function plateaus(x: NumericSeries | undefined, y: NumericSeries, tol: number): EventPoint[] {
    const out: EventPoint[] = [];
    const pts = compact(x, y);
    let i = 0;
    while (i < pts.length) {
        let j = i + 1;
        while (j < pts.length && Math.abs(pts[j].y - pts[i].y) <= tol) {
            j++;
        }
        if (j - i >= 2) {
            let sum = 0;
            for (let k = i; k < j; k++) {
                sum += pts[k].y;
            }
            out.push({
                index: pts[i].idx,
                x: pts[i].x,
                xEnd: pts[j - 1].x,
                endIndex: pts[j - 1].idx,
                width: pts[j - 1].x - pts[i].x,
                y: sum / (j - i),
                kind: 'plateau'
            });
            i = j;
        } else {
            i++;
        }
    }
    return out;
}

/** Points beyond `kSigma` population standard deviations from the mean. */
export function outliers(x: NumericSeries | undefined, y: NumericSeries, kSigma = 3): EventPoint[] {
    const out: EventPoint[] = [];
    const m = mean(y);
    const sd = std(y);
    if (!isFiniteNum(m) || !isFiniteNum(sd) || sd === 0) {
        return out;
    }
    for (let i = 0; i < y.length; i++) {
        const yi = y[i];
        if (!isFiniteNum(yi)) {
            continue;
        }
        if (Math.abs(yi - m) > kSigma * sd) {
            out.push({ index: i, x: xAt(x, i), y: yi, kind: 'outlier' });
        }
    }
    return out;
}

/**
 * Total x-duration the series holds `value`, summed over forward intervals
 * (x[i+1] - x[i]) wherever y[i] equals `value`.
 */
export function dwell(x: NumericSeries | undefined, y: AnySeries, value: number | string): number {
    let total = 0;
    for (let i = 0; i < y.length - 1; i++) {
        if (y[i] === value) {
            total += xAt(x, i + 1) - xAt(x, i);
        }
    }
    return total;
}

/** A predicate over a series value and its index. */
export type SeriesPredicate = (value: number | string | null | undefined, index: number) => unknown;

/**
 * Count how many samples satisfy an arbitrary condition, e.g.
 * `countWhere(y, v => v === 0)`, `countWhere(y, v => v < 5)`,
 * `countWhere(y, v => v > 10 && v < 15)`.
 */
export function countWhere(y: AnySeries, pred: SeriesPredicate): number {
    let n = 0;
    for (let i = 0; i < y.length; i++) {
        if (pred(y[i], i)) {
            n++;
        }
    }
    return n;
}

/**
 * Contiguous intervals where a condition holds (one {@link EventPoint} per episode).
 * The number of episodes is `regions(...).length`; each carries start/end x and width.
 */
export function regions(x: NumericSeries | undefined, y: AnySeries, pred: SeriesPredicate): EventPoint[] {
    const out: EventPoint[] = [];
    let start = -1;
    for (let i = 0; i <= y.length; i++) {
        const on = i < y.length ? !!pred(y[i], i) : false;
        if (on && start < 0) {
            start = i;
        } else if (!on && start >= 0) {
            const endIdx = i - 1;
            out.push({
                index: start,
                x: xAt(x, start),
                endIndex: endIdx,
                xEnd: xAt(x, endIdx),
                width: xAt(x, endIdx) - xAt(x, start),
                kind: 'region'
            });
            start = -1;
        }
    }
    return out;
}

/** Finite numeric values of a series, in order. */
export function numeric(y: NumericSeries): number[] {
    const out: number[] = [];
    for (const v of y) {
        if (isFiniteNum(v)) {
            out.push(v);
        }
    }
    return out;
}

export function count(y: NumericSeries): number {
    return numeric(y).length;
}

export function sum(y: NumericSeries): number {
    let s = 0;
    for (const v of numeric(y)) {
        s += v;
    }
    return s;
}

export function min(y: NumericSeries): number {
    const n = numeric(y);
    if (!n.length) {
        return NaN;
    }
    let m = n[0];
    for (let i = 1; i < n.length; i++) {
        if (n[i] < m) {
            m = n[i];
        }
    }
    return m;
}

export function max(y: NumericSeries): number {
    const n = numeric(y);
    if (!n.length) {
        return NaN;
    }
    let m = n[0];
    for (let i = 1; i < n.length; i++) {
        if (n[i] > m) {
            m = n[i];
        }
    }
    return m;
}

export function mean(y: NumericSeries): number {
    const n = numeric(y);
    if (!n.length) {
        return NaN;
    }
    let s = 0;
    for (const v of n) {
        s += v;
    }
    return s / n.length;
}

/** Population standard deviation (divides by N), matching the grid/plot transforms. */
export function std(y: NumericSeries): number {
    const n = numeric(y);
    if (!n.length) {
        return NaN;
    }
    const m = mean(n);
    let q = 0;
    for (const v of n) {
        const d = v - m;
        q += d * d;
    }
    return Math.sqrt(q / n.length);
}

export function median(y: NumericSeries): number {
    const n = numeric(y).slice().sort((a, b) => a - b);
    if (!n.length) {
        return NaN;
    }
    const mid = n.length >> 1;
    return n.length % 2 ? n[mid] : (n[mid - 1] + n[mid]) / 2;
}
