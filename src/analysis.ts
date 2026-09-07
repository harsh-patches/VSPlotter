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
    /** Discriminator: rising|falling|transition|pulse|peak|plateau|outlier|region|where|step|mono|violation|… */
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
    /** Optional canvas CSS color for plot annotations (stroke / band fill). */
    color?: string;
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
        // Skip NaN / ±Infinity — NaN !== NaN would otherwise emit a spurious transition each sample
        if (typeof v === 'number' && !Number.isFinite(v)) {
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
 *
 * `width` uses the same forward-interval semantics as {@link dwell}: from the first
 * matching sample to the first sample after the episode (or to the last sample when
 * the episode runs to the end of the series).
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
            // Align with dwell: include the step out of the region when a next sample exists
            const xEndExclusive = endIdx + 1 < y.length ? xAt(x, endIdx + 1) : xAt(x, endIdx);
            out.push({
                index: start,
                x: xAt(x, start),
                endIndex: endIdx,
                xEnd: xAt(x, endIdx),
                width: xEndExclusive - xAt(x, start),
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

/** Population variance (divides by N). */
export function variance(y: NumericSeries): number {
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
    return q / n.length;
}

/** Sample standard deviation (divides by N−1). Requires at least 2 finite values. */
export function stdSample(y: NumericSeries): number {
    const n = numeric(y);
    if (n.length < 2) {
        return NaN;
    }
    const m = mean(n);
    let q = 0;
    for (const v of n) {
        const d = v - m;
        q += d * d;
    }
    return Math.sqrt(q / (n.length - 1));
}

/**
 * Linear-interpolated percentile. `p` is in [0, 100]. Returns NaN for empty
 * series or non-finite `p`.
 */
export function percentile(y: NumericSeries, p: number): number {
    if (!isFiniteNum(p) || p < 0 || p > 100) {
        return NaN;
    }
    const n = numeric(y).slice().sort((a, b) => a - b);
    if (!n.length) {
        return NaN;
    }
    if (n.length === 1) {
        return n[0];
    }
    const rank = (p / 100) * (n.length - 1);
    const lo = Math.floor(rank);
    const hi = Math.ceil(rank);
    if (lo === hi) {
        return n[lo];
    }
    const t = rank - lo;
    return n[lo] * (1 - t) + n[hi] * t;
}

/** Map of named percentiles, e.g. `quantiles(y, [25, 50, 75])` → `{ p25, p50, p75 }`. */
export function quantiles(
    y: NumericSeries,
    ps: ReadonlyArray<number> = [0, 25, 50, 75, 100]
): Record<string, number> {
    const out: Record<string, number> = {};
    for (const p of ps) {
        out['p' + p] = percentile(y, p);
    }
    return out;
}

export interface HistogramBin {
    /** Inclusive lower edge. */
    x0: number;
    /** Exclusive upper edge (inclusive on the last bin). */
    x1: number;
    count: number;
}

/**
 * Equal-width histogram over finite values. `bins` defaults to Sturges' rule
 * (`ceil(log2(n))+1`, clamped to [1, 50]).
 */
export function histogram(y: NumericSeries, bins?: number): HistogramBin[] {
    const n = numeric(y);
    if (!n.length) {
        return [];
    }
    let lo = n[0];
    let hi = n[0];
    for (let i = 1; i < n.length; i++) {
        if (n[i] < lo) {
            lo = n[i];
        }
        if (n[i] > hi) {
            hi = n[i];
        }
    }
    let k: number;
    if (typeof bins === 'number' && Number.isFinite(bins) && bins >= 1) {
        k = Math.max(1, Math.floor(bins));
    } else {
        k = Math.min(50, Math.max(1, Math.ceil(Math.log2(n.length)) + 1));
    }
    if (lo === hi) {
        return [{ x0: lo, x1: hi, count: n.length }];
    }
    const width = (hi - lo) / k;
    const out: HistogramBin[] = [];
    for (let i = 0; i < k; i++) {
        out.push({ x0: lo + i * width, x1: lo + (i + 1) * width, count: 0 });
    }
    for (const v of n) {
        let idx = Math.floor((v - lo) / width);
        if (idx >= k) {
            idx = k - 1;
        }
        if (idx < 0) {
            idx = 0;
        }
        out[idx].count++;
    }
    return out;
}

/** Pearson correlation of paired finite samples. NaN when fewer than 2 pairs or zero variance. */
export function corr(a: NumericSeries, b: NumericSeries): number {
    const len = Math.min(a.length, b.length);
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < len; i++) {
        const av = a[i];
        const bv = b[i];
        if (isFiniteNum(av) && isFiniteNum(bv)) {
            xs.push(av);
            ys.push(bv);
        }
    }
    if (xs.length < 2) {
        return NaN;
    }
    const mx = mean(xs);
    const my = mean(ys);
    let num = 0;
    let dx2 = 0;
    let dy2 = 0;
    for (let i = 0; i < xs.length; i++) {
        const dx = xs[i] - mx;
        const dy = ys[i] - my;
        num += dx * dy;
        dx2 += dx * dx;
        dy2 += dy * dy;
    }
    if (dx2 === 0 || dy2 === 0) {
        return NaN;
    }
    return num / Math.sqrt(dx2 * dy2);
}

export type RollingStat = 'mean' | 'min' | 'max' | 'sum' | 'std' | 'median';

/**
 * Trailing window over finite values only. Output length matches `y`; leading
 * samples before a full window (and non-finite inputs) are `null`.
 */
export function rolling(
    y: NumericSeries,
    window: number,
    stat: RollingStat = 'mean'
): Array<number | null> {
    const out: Array<number | null> = new Array(y.length).fill(null);
    const w = Math.floor(window);
    if (!Number.isFinite(w) || w < 1) {
        return out;
    }
    const buf: number[] = [];
    for (let i = 0; i < y.length; i++) {
        const yi = y[i];
        if (!isFiniteNum(yi)) {
            buf.length = 0;
            continue;
        }
        buf.push(yi);
        if (buf.length > w) {
            buf.shift();
        }
        if (buf.length === w) {
            out[i] = rollingReduce(buf, stat);
        }
    }
    return out;
}

/** Trailing-window size for σ bands: integer ≥ 2, else omitted (global μ/σ). */
export function resolveSigmaWindow(window: unknown): number | undefined {
    if (window === undefined || window === null || window === '') {
        return undefined;
    }
    const w = Math.floor(Number(window));
    if (!Number.isFinite(w) || w < 2) {
        return undefined;
    }
    return w;
}

export type SigmaWindowStats =
    | { kind: 'global'; mean: number; std: number }
    | { kind: 'rolling'; mean: Array<number | null>; std: Array<number | null> };

/**
 * Mean and population std for sigma bands. Omit / invalid `window` → one global
 * pair; `window ≥ 2` → trailing {@link rolling} mean and std (null until full).
 */
export function sigmaWindowStats(y: NumericSeries, window?: unknown): SigmaWindowStats {
    const w = resolveSigmaWindow(window);
    if (w === undefined) {
        return { kind: 'global', mean: mean(y), std: std(y) };
    }
    return {
        kind: 'rolling',
        mean: rolling(y, w, 'mean'),
        std: rolling(y, w, 'std')
    };
}

function rollingReduce(buf: number[], stat: RollingStat): number {
    switch (stat) {
        case 'min':
            return min(buf);
        case 'max':
            return max(buf);
        case 'sum':
            return sum(buf);
        case 'std':
            return std(buf);
        case 'median':
            return median(buf);
        case 'mean':
        default:
            return mean(buf);
    }
}

/** Running sum of finite values; non-finite inputs become `null` and do not advance the sum. */
export function cumsum(y: NumericSeries): Array<number | null> {
    const out: Array<number | null> = new Array(y.length);
    let s = 0;
    for (let i = 0; i < y.length; i++) {
        const yi = y[i];
        if (!isFiniteNum(yi)) {
            out[i] = null;
        } else {
            s += yi;
            out[i] = s;
        }
    }
    return out;
}

export interface LinFitResult {
    slope: number;
    intercept: number;
    r2: number;
}

/**
 * Ordinary least-squares fit of y vs x (or vs sample index when `x` omitted).
 * Uses paired finite samples only.
 */
export function linfit(x: NumericSeries | undefined, y: NumericSeries): LinFitResult {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < y.length; i++) {
        const yi = y[i];
        if (!isFiniteNum(yi)) {
            continue;
        }
        const xi = x !== undefined ? x[i] : i;
        if (!isFiniteNum(xi)) {
            continue;
        }
        xs.push(xi);
        ys.push(yi);
    }
    if (xs.length < 2) {
        return { slope: NaN, intercept: NaN, r2: NaN };
    }
    const mx = mean(xs);
    const my = mean(ys);
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    for (let i = 0; i < xs.length; i++) {
        const dx = xs[i] - mx;
        const dy = ys[i] - my;
        sxx += dx * dx;
        sxy += dx * dy;
        syy += dy * dy;
    }
    if (sxx === 0) {
        return { slope: NaN, intercept: NaN, r2: NaN };
    }
    const slope = sxy / sxx;
    const intercept = my - slope * mx;
    const r2 = syy === 0 ? 1 : (sxy * sxy) / (sxx * syy);
    return { slope, intercept, r2 };
}

/**
 * Keep every `n`-th finite sample (plus the first), preserving original index
 * alignment by emitting `null` for dropped positions when `align` is true
 * (default). When `align` is false, returns a compacted finite series.
 */
export function decimate(
    y: NumericSeries,
    n: number,
    align = true
): Array<number | null> {
    const step = Math.max(1, Math.floor(n));
    if (align) {
        const out: Array<number | null> = new Array(y.length).fill(null);
        let kept = 0;
        for (let i = 0; i < y.length; i++) {
            const yi = y[i];
            if (!isFiniteNum(yi)) {
                continue;
            }
            if (kept % step === 0) {
                out[i] = yi;
            }
            kept++;
        }
        return out;
    }
    const out: Array<number | null> = [];
    let kept = 0;
    for (let i = 0; i < y.length; i++) {
        const yi = y[i];
        if (!isFiniteNum(yi)) {
            continue;
        }
        if (kept % step === 0) {
            out.push(yi);
        }
        kept++;
    }
    return out;
}

/** Alias of {@link decimate}. */
export function resample(
    y: NumericSeries,
    n: number,
    align = true
): Array<number | null> {
    return decimate(y, n, align);
}

/** `a - b` with NaN propagation when either operand is non-finite. */
export function delta(a: number, b: number): number {
    if (!isFiniteNum(a) || !isFiniteNum(b)) {
        return NaN;
    }
    return a - b;
}

/** Percent change `(a - b) / b * 100`. NaN when `b` is 0 or either is non-finite. */
export function pct(a: number, b: number): number {
    if (!isFiniteNum(a) || !isFiniteNum(b) || b === 0) {
        return NaN;
    }
    return ((a - b) / b) * 100;
}

// ---- temporal / state helpers -----------------------------------------------

/**
 * Every sample where `pred(y[i], i)` is truthy (one {@link EventPoint} per match).
 * Use for events tables: `where(col('Temp'), v => v > 110)`, or a different
 * column via the index: `where(col('Temp'), (v, i) => col('State')[i] === 'RUN')`.
 * Numeric `y` values are stored on each point; categoricals leave `y` undefined.
 */
export function where(
    x: NumericSeries | undefined,
    y: AnySeries,
    pred: SeriesPredicate
): EventPoint[] {
    const out: EventPoint[] = [];
    for (let i = 0; i < y.length; i++) {
        if (pred(y[i], i)) {
            const yi = y[i];
            out.push({
                index: i,
                x: xAt(x, i),
                y: isFiniteNum(yi) ? yi : undefined,
                kind: 'where'
            });
        }
    }
    return out;
}

/** First sample where `pred(y[i], i)` is truthy, or null. */
export function firstWhere(
    x: NumericSeries | undefined,
    y: AnySeries,
    pred: SeriesPredicate
): EventPoint | null {
    const n = y.length;
    for (let i = 0; i < n; i++) {
        if (pred(y[i], i)) {
            const yi = y[i];
            return {
                index: i,
                x: xAt(x, i),
                y: isFiniteNum(yi) ? yi : undefined,
                kind: 'where'
            };
        }
    }
    return null;
}

/** X of {@link firstWhere}, or null. */
export function timeWhen(
    x: NumericSeries | undefined,
    y: AnySeries,
    pred: SeriesPredicate
): number | null {
    return firstWhere(x, y, pred)?.x ?? null;
}

/**
 * Longest contiguous episode width where `y === value` (via {@link regions}).
 * Returns 0 when the value never appears.
 */
export function maxDwell(
    x: NumericSeries | undefined,
    y: AnySeries,
    value: number | string
): number {
    return maxRegionWidth(x, y, v => v === value);
}

/** `Math.max(0, …regions(…).map(r => r.width))`. */
export function maxRegionWidth(
    x: NumericSeries | undefined,
    y: AnySeries,
    pred: SeriesPredicate
): number {
    const rs = regions(x, y, pred);
    let best = 0;
    for (const r of rs) {
        const w = r.width ?? 0;
        if (w > best) {
            best = w;
        }
    }
    return best;
}

/**
 * Elapsed x from leaving `from` to entering `to`: first index that is no longer
 * `from` (after having been `from`), then the first index at/after that equal to
 * `to`. Handles indirect paths (e.g. RUN → X → COOLDOWN). Null if never entered,
 * never left, or never reached `to`.
 */
export function timeUntil(
    x: NumericSeries | undefined,
    y: AnySeries,
    from: number | string,
    to: number | string
): number | null {
    let beenFrom = false;
    let leaveIdx = -1;
    for (let i = 0; i < y.length; i++) {
        const v = y[i];
        if (v === null || v === undefined) {
            continue;
        }
        if (v === from) {
            beenFrom = true;
        } else if (beenFrom) {
            leaveIdx = i;
            break;
        }
    }
    if (leaveIdx < 0) {
        return null;
    }
    for (let i = leaveIdx; i < y.length; i++) {
        if (y[i] === to) {
            return xAt(x, i) - xAt(x, leaveIdx);
        }
    }
    return null;
}

/**
 * Initial non-null value followed by each {@link transitions} `to`
 * (the state path through the series).
 */
export function statePath(y: AnySeries): Array<string | number> {
    let initial: string | number | null = null;
    for (let i = 0; i < y.length; i++) {
        const v = y[i];
        if (v !== null && v !== undefined) {
            initial = v;
            break;
        }
    }
    if (initial === null) {
        return [];
    }
    const path: Array<string | number> = [initial];
    for (const t of transitions(undefined, y)) {
        if (t.to !== null && t.to !== undefined) {
            path.push(t.to);
        }
    }
    return path;
}

/**
 * True when `sequence` appears as a contiguous subsequence of {@link statePath}.
 * Extra states before/after are OK; gaps inside the expected sequence fail.
 */
export function matchesSequence(y: AnySeries, sequence: ReadonlyArray<string | number>): boolean {
    if (!sequence.length) {
        return true;
    }
    const path = statePath(y);
    if (sequence.length > path.length) {
        return false;
    }
    for (let i = 0; i <= path.length - sequence.length; i++) {
        let ok = true;
        for (let j = 0; j < sequence.length; j++) {
            if (path[i + j] !== sequence[j]) {
                ok = false;
                break;
            }
        }
        if (ok) {
            return true;
        }
    }
    return false;
}

// ---- series-shape helpers ---------------------------------------------------

export interface StepOptions {
    /** Unsigned wrap modulus (e.g. 65536 for uint16). */
    modulus?: number;
    /** Absolute tolerance on the forward delta vs `step` (default 0). */
    tol?: number;
}

export type MonoDirection = 'increasing' | 'nondecreasing' | 'decreasing' | 'nonincreasing';

export interface MonoOptions {
    direction?: MonoDirection;
    /** Unsigned wrap modulus; forward gaps compared modularly. */
    modulus?: number;
    /** Float noise tolerance on the non-modular path (default 0). */
    tol?: number;
}

/** `next - prev`, or `(next - prev + modulus) % modulus` when modulus is finite and > 0. */
export function forwardDelta(prev: number, next: number, modulus?: number): number {
    if (typeof modulus === 'number' && Number.isFinite(modulus) && modulus > 0) {
        return ((next - prev) % modulus + modulus) % modulus;
    }
    return next - prev;
}

/**
 * Every consecutive finite pair has {@link forwardDelta} equal to `step`
 * (within `tol`). Empty / single-point series → true. Skips pairs involving
 * non-finite values.
 */
export function uniformStep(y: NumericSeries, step: number, opts: StepOptions = {}): boolean {
    return stepViolations(undefined, y, step, opts).length === 0;
}

/**
 * One event per bad step (`kind: 'step'`, `index` = next sample, `y` = actual
 * forward delta).
 */
export function stepViolations(
    x: NumericSeries | undefined,
    y: NumericSeries,
    step: number,
    opts: StepOptions = {}
): EventPoint[] {
    const out: EventPoint[] = [];
    if (!isFiniteNum(step)) {
        return out;
    }
    const tol = opts.tol ?? 0;
    const modulus = opts.modulus;
    let prev: number | null = null;
    for (let i = 0; i < y.length; i++) {
        const yi = y[i];
        if (!isFiniteNum(yi)) {
            continue;
        }
        if (prev !== null) {
            const d = forwardDelta(prev, yi, modulus);
            if (Math.abs(d - step) > tol) {
                out.push({
                    index: i,
                    x: xAt(x, i),
                    y: d,
                    kind: 'step',
                    from: prev,
                    to: yi
                });
            }
        }
        prev = yi;
    }
    return out;
}

function monoOk(delta: number, direction: MonoDirection, modulus: number | undefined, tol: number): boolean {
    if (typeof modulus === 'number' && Number.isFinite(modulus) && modulus > 0) {
        // Modular: forward delta in [0, modulus/2] is forward; larger is backwards.
        const half = modulus / 2;
        switch (direction) {
            case 'increasing':
                return delta > 0 && delta <= half;
            case 'nondecreasing':
                return delta >= 0 && delta <= half;
            case 'decreasing':
                // Backwards modular step: delta > half (or treat as modulus - forward).
                return delta > half;
            case 'nonincreasing':
                return delta === 0 || delta > half;
            default:
                return false;
        }
    }
    switch (direction) {
        case 'increasing':
            return delta > tol;
        case 'nondecreasing':
            return delta >= -tol;
        case 'decreasing':
            return delta < -tol;
        case 'nonincreasing':
            return delta <= tol;
        default:
            return false;
    }
}

/** Whether consecutive finite samples obey a monotonicity direction (optional wrap). */
export function isMonotonic(y: NumericSeries, opts: MonoOptions = {}): boolean {
    return monotonicViolations(undefined, y, opts).length === 0;
}

/** One event per violating pair (`kind: 'mono'`). */
export function monotonicViolations(
    x: NumericSeries | undefined,
    y: NumericSeries,
    opts: MonoOptions = {}
): EventPoint[] {
    const out: EventPoint[] = [];
    const direction: MonoDirection = opts.direction ?? 'nondecreasing';
    const tol = opts.tol ?? 0;
    const modulus = opts.modulus;
    let prev: number | null = null;
    for (let i = 0; i < y.length; i++) {
        const yi = y[i];
        if (!isFiniteNum(yi)) {
            continue;
        }
        if (prev !== null) {
            const d = forwardDelta(prev, yi, modulus);
            if (!monoOk(d, direction, modulus, tol)) {
                out.push({
                    index: i,
                    x: xAt(x, i),
                    y: d,
                    kind: 'mono',
                    from: prev,
                    to: yi
                });
            }
        }
        prev = yi;
    }
    return out;
}

// ---- implication helpers ----------------------------------------------------

export type IndexPredicate = (index: number) => unknown;

/**
 * Sample-wise implication: for every `i ∈ [0, n)`, `!ante(i) || cons(i)`.
 * Vacuously true when the antecedent never holds.
 */
export function implies(n: number, ante: IndexPredicate, cons: IndexPredicate): boolean {
    return violationCount(n, ante, cons) === 0;
}

/** Count of indices where antecedent holds and consequent does not. */
export function violationCount(n: number, ante: IndexPredicate, cons: IndexPredicate): number {
    let c = 0;
    const lim = Math.max(0, Math.floor(n));
    for (let i = 0; i < lim; i++) {
        if (ante(i) && !cons(i)) {
            c++;
        }
    }
    return c;
}

/** One {@link EventPoint} per implication violation (`kind: 'violation'`). */
export function violations(
    x: NumericSeries | undefined,
    n: number,
    ante: IndexPredicate,
    cons: IndexPredicate
): EventPoint[] {
    const out: EventPoint[] = [];
    const lim = Math.max(0, Math.floor(n));
    for (let i = 0; i < lim; i++) {
        if (ante(i) && !cons(i)) {
            out.push({ index: i, x: xAt(x, i), kind: 'violation' });
        }
    }
    return out;
}

/**
 * Shallow-copy event points with a canvas CSS `color` for plot annotations.
 * Does not mutate the input. Non-array `events` → `[]`. Non-string / empty
 * `color` → shallow copy of the array with items unchanged. Non-object entries
 * are passed through unchanged.
 */
export function withColor(events: unknown, color: string): EventPoint[] {
    if (!Array.isArray(events)) {
        return [];
    }
    const apply = typeof color === 'string' && color.length > 0;
    return events.map(ev => {
        if (!ev || typeof ev !== 'object') {
            return ev;
        }
        if (!apply) {
            return { ...(ev as EventPoint) };
        }
        return { ...(ev as EventPoint), color };
    }) as EventPoint[];
}
