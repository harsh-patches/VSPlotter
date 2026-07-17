/*
 * Plain-JS mirror of src/analysis.ts for the dashboard webview sandbox.
 * Keep in sync with src/analysis.ts (that TS module is the tested source of truth).
 * Exposes window.VSPlotterAnalysis.
 */
(function () {
    'use strict';

    function isFiniteNum(v) {
        return typeof v === 'number' && Number.isFinite(v);
    }

    function xAt(x, i) {
        if (x) {
            const xv = x[i];
            if (isFiniteNum(xv)) {
                return xv;
            }
        }
        return i;
    }

    function compact(x, y) {
        const pts = [];
        for (let i = 0; i < y.length; i++) {
            const yi = y[i];
            if (isFiniteNum(yi)) {
                pts.push({ x: xAt(x, i), y: yi, idx: i });
            }
        }
        return pts;
    }

    function interpX(a, b, level) {
        if (b.y === a.y) {
            return b.x;
        }
        return a.x + ((level - a.y) * (b.x - a.x)) / (b.y - a.y);
    }

    function crossings(x, y, level, dir) {
        dir = dir || 'both';
        const out = [];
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

    function firstCross(x, y, level, dir) {
        const c = crossings(x, y, level, dir);
        return c.length ? c[0] : null;
    }

    function lastCross(x, y, level, dir) {
        const c = crossings(x, y, level, dir);
        return c.length ? c[c.length - 1] : null;
    }

    function transitions(x, y) {
        const out = [];
        let prev = null;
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

    function trapzAbove(seq, level) {
        let s = 0;
        for (let k = 1; k < seq.length; k++) {
            const h0 = seq[k - 1].y - level;
            const h1 = seq[k].y - level;
            s += ((h0 + h1) / 2) * (seq[k].x - seq[k - 1].x);
        }
        return s;
    }

    function pulses(x, y, level) {
        const out = [];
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
            const seq = [{ x: startBoundaryX, y: level }];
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

    function prominenceAt(pts, i) {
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

    function peaks(x, y, opts) {
        opts = opts || {};
        const minProminence = opts.minProminence != null ? opts.minProminence : 0;
        const minDistance = opts.minDistance != null ? opts.minDistance : 0;
        const pts = compact(x, y);
        const candidates = [];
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
        const byHeight = candidates.slice().sort((a, b) => (b.y || 0) - (a.y || 0));
        const kept = [];
        for (const cand of byHeight) {
            if (kept.every(k => Math.abs(k.x - cand.x) >= minDistance)) {
                kept.push(cand);
            }
        }
        return kept.sort((a, b) => a.x - b.x);
    }

    function plateaus(x, y, tol) {
        const out = [];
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

    function countWhere(y, pred) {
        let n = 0;
        for (let i = 0; i < y.length; i++) {
            if (pred(y[i], i)) {
                n++;
            }
        }
        return n;
    }

    function regions(x, y, pred) {
        const out = [];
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

    function numeric(y) {
        const out = [];
        for (const v of y) {
            if (isFiniteNum(v)) {
                out.push(v);
            }
        }
        return out;
    }

    function count(y) {
        return numeric(y).length;
    }

    function sum(y) {
        let s = 0;
        for (const v of numeric(y)) {
            s += v;
        }
        return s;
    }

    function min(y) {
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

    function max(y) {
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

    function mean(y) {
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

    function std(y) {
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

    function median(y) {
        const n = numeric(y).slice().sort((a, b) => a - b);
        if (!n.length) {
            return NaN;
        }
        const mid = n.length >> 1;
        return n.length % 2 ? n[mid] : (n[mid - 1] + n[mid]) / 2;
    }

    function outliers(x, y, kSigma) {
        kSigma = kSigma == null ? 3 : kSigma;
        const out = [];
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

    function dwell(x, y, value) {
        let total = 0;
        for (let i = 0; i < y.length - 1; i++) {
            if (y[i] === value) {
                total += xAt(x, i + 1) - xAt(x, i);
            }
        }
        return total;
    }

    function firstWhere(x, y, pred) {
        for (let i = 0; i < y.length; i++) {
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

    function timeWhen(x, y, pred) {
        const ev = firstWhere(x, y, pred);
        return ev ? ev.x : null;
    }

    function maxRegionWidth(x, y, pred) {
        const rs = regions(x, y, pred);
        let best = 0;
        for (const r of rs) {
            const w = r.width != null ? r.width : 0;
            if (w > best) {
                best = w;
            }
        }
        return best;
    }

    function maxDwell(x, y, value) {
        return maxRegionWidth(x, y, v => v === value);
    }

    function timeUntil(x, y, from, to) {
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

    function statePath(y) {
        let initial = null;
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
        const path = [initial];
        const ts = transitions(undefined, y);
        for (const t of ts) {
            if (t.to !== null && t.to !== undefined) {
                path.push(t.to);
            }
        }
        return path;
    }

    function matchesSequence(y, sequence) {
        if (!sequence || !sequence.length) {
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

    function forwardDelta(prev, next, modulus) {
        if (typeof modulus === 'number' && Number.isFinite(modulus) && modulus > 0) {
            return ((next - prev) % modulus + modulus) % modulus;
        }
        return next - prev;
    }

    function stepViolations(x, y, step, opts) {
        opts = opts || {};
        const out = [];
        if (!isFiniteNum(step)) {
            return out;
        }
        const tol = opts.tol != null ? opts.tol : 0;
        const modulus = opts.modulus;
        let prev = null;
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

    function uniformStep(y, step, opts) {
        return stepViolations(undefined, y, step, opts).length === 0;
    }

    function monoOk(delta, direction, modulus, tol) {
        if (typeof modulus === 'number' && Number.isFinite(modulus) && modulus > 0) {
            const half = modulus / 2;
            if (direction === 'increasing') {
                return delta > 0 && delta <= half;
            }
            if (direction === 'nondecreasing') {
                return delta >= 0 && delta <= half;
            }
            if (direction === 'decreasing') {
                return delta > half;
            }
            if (direction === 'nonincreasing') {
                return delta === 0 || delta > half;
            }
            return false;
        }
        if (direction === 'increasing') {
            return delta > tol;
        }
        if (direction === 'nondecreasing') {
            return delta >= -tol;
        }
        if (direction === 'decreasing') {
            return delta < -tol;
        }
        if (direction === 'nonincreasing') {
            return delta <= tol;
        }
        return false;
    }

    function monotonicViolations(x, y, opts) {
        opts = opts || {};
        const out = [];
        const direction = opts.direction || 'nondecreasing';
        const tol = opts.tol != null ? opts.tol : 0;
        const modulus = opts.modulus;
        let prev = null;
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

    function isMonotonic(y, opts) {
        return monotonicViolations(undefined, y, opts).length === 0;
    }

    function implies(n, ante, cons) {
        return violationCount(n, ante, cons) === 0;
    }

    function violationCount(n, ante, cons) {
        let c = 0;
        const lim = Math.max(0, Math.floor(n));
        for (let i = 0; i < lim; i++) {
            if (ante(i) && !cons(i)) {
                c++;
            }
        }
        return c;
    }

    function violations(x, n, ante, cons) {
        const out = [];
        const lim = Math.max(0, Math.floor(n));
        for (let i = 0; i < lim; i++) {
            if (ante(i) && !cons(i)) {
                out.push({ index: i, x: xAt(x, i), kind: 'violation' });
            }
        }
        return out;
    }

    window.VSPlotterAnalysis = {
        crossings,
        firstCross,
        lastCross,
        transitions,
        pulses,
        peaks,
        plateaus,
        outliers,
        dwell,
        countWhere,
        regions,
        firstWhere,
        timeWhen,
        maxDwell,
        maxRegionWidth,
        timeUntil,
        statePath,
        matchesSequence,
        forwardDelta,
        uniformStep,
        stepViolations,
        isMonotonic,
        monotonicViolations,
        implies,
        violationCount,
        violations,
        numeric,
        count,
        sum,
        min,
        max,
        mean,
        std,
        median
    };
})();
