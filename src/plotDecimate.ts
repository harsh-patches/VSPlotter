/**
 * Point-budget decimation for uPlot AlignedData (`[x, ...ys]`).
 *
 * Index selection is shared across every series so output columns stay equal
 * length. `minmax` keeps each bucket's extremes (spikes survive). `stride` is
 * the legacy every-n'th algorithm, frozen for comparisons / escape hatch.
 *
 * Gap boundaries can shift by up to one bucket when `spanGaps` is false; exact
 * gap-edge preservation is out of scope for v1.
 */

export type DecimationMode = 'minmax' | 'stride' | 'off';

export type DecimateResult = {
    data: (number | null)[][];
    downsampled: boolean;
    totalPoints: number;
    drawnPoints: number;
    /** Source indices kept when downsampled (for projecting extra aligned columns such as σ bands). */
    indices?: number[];
};

function isFiniteNum(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

function copyAligned(data: readonly (readonly (number | null)[])[]): (number | null)[][] {
    return data.map(s => s.slice() as (number | null)[]);
}

function project(data: readonly (readonly (number | null)[])[], indices: number[]): (number | null)[][] {
    return data.map(series => {
        const out: (number | null)[] = new Array(indices.length);
        for (let i = 0; i < indices.length; i++) {
            const v = series[indices[i]];
            out[i] = v === undefined ? null : v;
        }
        return out;
    });
}

/** Legacy stride: keep every n'th sample plus the last index (once, for all series). */
export function stridePlotData(
    data: readonly (readonly (number | null)[])[],
    maxPoints: number
): DecimateResult {
    const totalPoints = data.length ? data[0].length : 0;
    if (maxPoints <= 0 || totalPoints <= maxPoints) {
        return { data: copyAligned(data), downsampled: false, totalPoints, drawnPoints: totalPoints };
    }
    const stride = Math.ceil(totalPoints / maxPoints);
    const indices: number[] = [];
    for (let i = 0; i < totalPoints; i += stride) {
        indices.push(i);
    }
    const last = totalPoints - 1;
    if (indices.length === 0 || indices[indices.length - 1] !== last) {
        indices.push(last);
    }
    const out = project(data, indices);
    return { data: out, downsampled: true, totalPoints, drawnPoints: out[0]?.length ?? 0, indices };
}

/**
 * Reduce uPlot AlignedData to at most ~maxPoints samples while preserving each
 * series' extremes. All output columns have equal length.
 */
export function decimatePlotData(
    data: readonly (readonly (number | null)[])[],
    maxPoints: number,
    mode: DecimationMode = 'minmax'
): DecimateResult {
    const totalPoints = data.length ? (data[0]?.length ?? 0) : 0;
    if (mode === 'off' || maxPoints <= 0 || totalPoints <= maxPoints) {
        return { data: copyAligned(data), downsampled: false, totalPoints, drawnPoints: totalPoints };
    }
    if (mode === 'stride') {
        return stridePlotData(data, maxPoints);
    }

    const ySeries = Math.max(1, data.length - 1);
    const buckets = Math.max(1, Math.floor(maxPoints / Math.max(1, 2 * ySeries)));
    const picked = new Set<number>();
    picked.add(0);
    if (totalPoints > 1) {
        picked.add(totalPoints - 1);
    }

    const bucketSize = Math.max(1, Math.ceil(totalPoints / buckets));
    for (let b = 0; b < buckets; b++) {
        const start = b * bucketSize;
        const end = Math.min(totalPoints, start + bucketSize);
        if (start >= end) {
            break;
        }
        for (let s = 1; s < data.length; s++) {
            const series = data[s];
            let minI = -1;
            let maxI = -1;
            let minV = Infinity;
            let maxV = -Infinity;
            for (let i = start; i < end; i++) {
                const v = series[i];
                if (!isFiniteNum(v)) {
                    continue;
                }
                if (v < minV) {
                    minV = v;
                    minI = i;
                }
                if (v > maxV) {
                    maxV = v;
                    maxI = i;
                }
            }
            if (minI >= 0) {
                picked.add(minI);
            }
            if (maxI >= 0) {
                picked.add(maxI);
            }
        }
    }

    const indices = Array.from(picked).sort((a, b) => a - b);
    const out = project(data, indices);
    return { data: out, downsampled: true, totalPoints, drawnPoints: out[0]?.length ?? 0, indices };
}

export function parseDecimationMode(raw: unknown): DecimationMode {
    if (raw === 'stride' || raw === 'off' || raw === 'minmax') {
        return raw;
    }
    return 'minmax';
}

/** Finite min/max of the X column, or null when the series has no numeric X. */
export function alignedXExtent(
    data: readonly (readonly (number | null)[])[]
): { min: number; max: number } | null {
    const x = data[0];
    if (!x || !x.length) {
        return null;
    }
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < x.length; i++) {
        const v = x[i];
        if (isFiniteNum(v)) {
            if (v < min) {
                min = v;
            }
            if (v > max) {
                max = v;
            }
        }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return null;
    }
    return { min, max };
}

/** True when `[xmin, xmax]` includes every finite X sample. */
export function rangeCoversAlignedX(
    data: readonly (readonly (number | null)[])[],
    xmin: number,
    xmax: number
): boolean {
    const extent = alignedXExtent(data);
    if (!extent) {
        return false;
    }
    const lo = Math.min(xmin, xmax);
    const hi = Math.max(xmin, xmax);
    return lo <= extent.min && hi >= extent.max;
}

/** Inclusive x-range index span of aligned series (end is exclusive). */
export function alignedSliceRange(
    data: readonly (readonly (number | null)[])[],
    xmin: number,
    xmax: number
): { start: number; end: number } {
    const x = data[0];
    if (!x || !x.length) {
        return { start: 0, end: 0 };
    }
    const lo = Math.min(xmin, xmax);
    const hi = Math.max(xmin, xmax);
    let start = 0;
    while (start < x.length) {
        const v = x[start];
        if (isFiniteNum(v) && v >= lo) {
            break;
        }
        start++;
    }
    let end = x.length;
    while (end > start) {
        const v = x[end - 1];
        if (isFiniteNum(v) && v <= hi) {
            break;
        }
        end--;
    }
    return { start, end };
}

/** Inclusive x-range slice of aligned series (keeps equal lengths). */
export function sliceAlignedByX(
    data: readonly (readonly (number | null)[])[],
    xmin: number,
    xmax: number
): (number | null)[][] {
    if (!data.length) {
        return copyAligned(data);
    }
    const { start, end } = alignedSliceRange(data, xmin, xmax);
    if (start === 0 && end === (data[0]?.length ?? 0)) {
        return copyAligned(data);
    }
    return data.map(s => s.slice(start, end) as (number | null)[]);
}

function projectNullableSeries(arr: unknown, indices: number[]): unknown {
    if (!Array.isArray(arr)) {
        return arr;
    }
    const out: unknown[] = new Array(indices.length);
    for (let i = 0; i < indices.length; i++) {
        const idx = indices[i];
        out[i] = idx >= 0 && idx < arr.length ? arr[idx] : null;
    }
    return out;
}

function sliceNullableSeries(arr: unknown, start: number, end: number): unknown {
    if (!Array.isArray(arr)) {
        return arr;
    }
    return arr.slice(start, end);
}

type DecorBandLike = Record<string, unknown>;

function mapDecorBandArrays(
    band: DecorBandLike,
    mapArr: (arr: unknown) => unknown
): DecorBandLike {
    const next: DecorBandLike = { ...band };
    if (Array.isArray(band.values)) {
        next.values = mapArr(band.values);
    }
    if (Array.isArray(band.half)) {
        next.half = mapArr(band.half);
    }
    if (Array.isArray(band.center)) {
        next.center = mapArr(band.center);
    }
    if (Array.isArray(band.lower)) {
        next.lower = mapArr(band.lower);
    }
    if (Array.isArray(band.upper)) {
        next.upper = mapArr(band.upper);
    }
    return next;
}

/** Project per-point σ-band arrays onto decimation indices. Scalar bands unchanged. */
export function projectDecorBands<T>(decor: T, indices: number[] | undefined): T {
    if (!decor || !indices || !Array.isArray((decor as { bands?: unknown }).bands)) {
        return decor;
    }
    const d = decor as unknown as { bands: DecorBandLike[] };
    return {
        ...(d as object),
        bands: d.bands.map(b => (b && typeof b === 'object' ? mapDecorBandArrays(b, arr => projectNullableSeries(arr, indices)) : b))
    } as T;
}

/** Slice per-point σ-band arrays to `[start, end)` (same span as {@link sliceAlignedByX}). */
export function sliceDecorBands<T>(decor: T, start: number, end: number): T {
    if (!decor || !Array.isArray((decor as { bands?: unknown }).bands)) {
        return decor;
    }
    const d = decor as unknown as { bands: DecorBandLike[] };
    return {
        ...(d as object),
        bands: d.bands.map(b =>
            b && typeof b === 'object' ? mapDecorBandArrays(b, arr => sliceNullableSeries(arr, start, end)) : b
        )
    } as T;
}

export type PlotBudgetPayload = {
    data: (number | null)[][];
    subplots?: Array<{ data: (number | null)[][] } & Record<string, unknown>>;
    downsampled: boolean;
    totalPoints: number;
    drawnPoints: number;
    /** Source indices kept when downsampled (for projecting original cell values). */
    indices?: number[];
};

/** Apply a point budget to a plot payload (main series + each subplot). */
export function applyPlotPointBudget<
    T extends { data: unknown; subplots?: Array<{ data: unknown } & Record<string, unknown>>; decor?: unknown }
>(
    info: T,
    maxPoints: number,
    mode: DecimationMode = 'minmax'
): T & { downsampled: boolean; totalPoints: number; drawnPoints: number; indices?: number[] } {
    const ds = decimatePlotData(info.data as (number | null)[][], maxPoints, mode);
    const subplots = info.subplots?.map(sp => {
        const spd = decimatePlotData(sp.data as (number | null)[][], maxPoints, mode);
        return { ...sp, data: spd.data };
    });
    const decor = ds.indices ? projectDecorBands(info.decor, ds.indices) : info.decor;
    return {
        ...info,
        data: ds.data,
        subplots,
        decor,
        downsampled: ds.downsampled,
        totalPoints: ds.totalPoints,
        drawnPoints: ds.drawnPoints,
        indices: ds.indices
    };
}
