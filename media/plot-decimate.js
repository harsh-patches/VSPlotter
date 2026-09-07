/**
 * Webview / CLI mirror of src/plotDecimate.ts.
 * Keep in lockstep — src/test/plotDecimate.mirror.test.ts asserts parity.
 */
(function (root) {
    'use strict';

    function isFiniteNum(v) {
        return typeof v === 'number' && Number.isFinite(v);
    }

    function copyAligned(data) {
        return data.map(function (s) { return s.slice(); });
    }

    function project(data, indices) {
        return data.map(function (series) {
            const out = new Array(indices.length);
            for (let i = 0; i < indices.length; i++) {
                const v = series[indices[i]];
                out[i] = v === undefined ? null : v;
            }
            return out;
        });
    }

    function stridePlotData(data, maxPoints) {
        const totalPoints = data.length ? data[0].length : 0;
        if (maxPoints <= 0 || totalPoints <= maxPoints) {
            return { data: copyAligned(data), downsampled: false, totalPoints: totalPoints, drawnPoints: totalPoints };
        }
        const stride = Math.ceil(totalPoints / maxPoints);
        const indices = [];
        for (let i = 0; i < totalPoints; i += stride) {
            indices.push(i);
        }
        const last = totalPoints - 1;
        if (indices.length === 0 || indices[indices.length - 1] !== last) {
            indices.push(last);
        }
        const out = project(data, indices);
        return { data: out, downsampled: true, totalPoints: totalPoints, drawnPoints: out[0] ? out[0].length : 0, indices: indices };
    }

    function decimatePlotData(data, maxPoints, mode) {
        mode = mode || 'minmax';
        const totalPoints = data.length ? (data[0] ? data[0].length : 0) : 0;
        if (mode === 'off' || maxPoints <= 0 || totalPoints <= maxPoints) {
            return { data: copyAligned(data), downsampled: false, totalPoints: totalPoints, drawnPoints: totalPoints };
        }
        if (mode === 'stride') {
            return stridePlotData(data, maxPoints);
        }

        const ySeries = Math.max(1, data.length - 1);
        const buckets = Math.max(1, Math.floor(maxPoints / Math.max(1, 2 * ySeries)));
        const picked = {};
        picked[0] = true;
        if (totalPoints > 1) {
            picked[totalPoints - 1] = true;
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
                    picked[minI] = true;
                }
                if (maxI >= 0) {
                    picked[maxI] = true;
                }
            }
        }

        const indices = Object.keys(picked).map(Number).sort(function (a, b) { return a - b; });
        const out = project(data, indices);
        return { data: out, downsampled: true, totalPoints: totalPoints, drawnPoints: out[0] ? out[0].length : 0, indices: indices };
    }

    function alignedXExtent(data) {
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
        if (!isFiniteNum(min) || !isFiniteNum(max)) {
            return null;
        }
        return { min: min, max: max };
    }

    function rangeCoversAlignedX(data, xmin, xmax) {
        const extent = alignedXExtent(data);
        if (!extent) {
            return false;
        }
        const lo = Math.min(xmin, xmax);
        const hi = Math.max(xmin, xmax);
        return lo <= extent.min && hi >= extent.max;
    }

    function sliceAlignedByX(data, xmin, xmax) {
        const x = data[0];
        if (!x || !x.length) {
            return copyAligned(data);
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
        if (start === 0 && end === x.length) {
            return copyAligned(data);
        }
        return data.map(function (s) { return s.slice(start, end); });
    }

    root.VSPlotterPlotDecimate = {
        decimate: decimatePlotData,
        decimatePlotData: decimatePlotData,
        stridePlotData: stridePlotData,
        sliceAlignedByX: sliceAlignedByX,
        alignedXExtent: alignedXExtent,
        rangeCoversAlignedX: rangeCoversAlignedX
    };
}(typeof window !== 'undefined' ? window : globalThis));
