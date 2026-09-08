/*
 * Shared uPlot decoration plugins (annotations, sigma bands, reference lines,
 * limit corridors). Used by the dashboard webview (dashboard.js) and by
 * interactive HTML exports (export-runtime.js) so exported plots keep the
 * same overlays as the live dashboard.
 *
 * Decoration inputs are plain JSON-safe objects, so the live webview can
 * serialize them into the export payload and this module can rebuild the
 * plugins offline.
 */
(function (global) {
    'use strict';

    function annotationPlugin(events) {
        return {
            hooks: {
                draw: u => {
                    if (!events || !events.length) {
                        return;
                    }
                    const c = u.ctx;
                    c.save();
                    for (const ev of events) {
                        if (!ev || typeof ev.x !== 'number') {
                            continue;
                        }
                        const left = u.valToPos(ev.x, 'x', true);
                        if (typeof ev.xEnd === 'number') {
                            const right = u.valToPos(ev.xEnd, 'x', true);
                            const fail = ev.kind === 'limit-fail' || ev.color;
                            c.fillStyle = ev.color || (fail ? 'rgba(241,76,76,0.16)' : 'rgba(79,193,255,0.12)');
                            c.fillRect(Math.min(left, right), u.bbox.top, Math.abs(right - left), u.bbox.height);
                        } else {
                            c.strokeStyle = ev.color ||
                                (ev.kind === 'falling' ? 'rgba(241,76,76,0.85)' : 'rgba(79,193,255,0.85)');
                            c.lineWidth = Math.round(devicePixelRatio || 1);
                            c.beginPath();
                            c.moveTo(left, u.bbox.top);
                            c.lineTo(left, u.bbox.top + u.bbox.height);
                            c.stroke();
                        }
                    }
                    c.restore();
                }
            }
        };
    }

    function resolveSigmaScaleKey(u, preferred) {
        // Single-chart / grouped layouts use shared scale "numeric"; overlays/subplots use "y".
        const candidates = [preferred, 'numeric', 'y'];
        for (let i = 0; i < candidates.length; i++) {
            const key = candidates[i];
            if (key && u.scales[key]) {
                return key;
            }
        }
        return null;
    }

    function drawControlSigmaBand(u, band, scaleKey) {
        if (Array.isArray(band.center) && Array.isArray(band.lower) && Array.isArray(band.upper)) {
            drawVaryingCorridor(u, band.center, band.lower, band.upper, scaleKey, true);
            return;
        }
        if (!Number.isFinite(band.upper) || !Number.isFinite(band.lower) || !Number.isFinite(band.center)) {
            return;
        }
        const c = u.ctx;
        const yUpper = u.valToPos(band.upper, scaleKey, true);
        const yLower = u.valToPos(band.lower, scaleKey, true);
        const yMid = u.valToPos(band.center, scaleKey, true);
        const left = u.bbox.left;
        const w = u.bbox.width;
        c.save();
        c.fillStyle = 'rgba(79,193,255,0.10)';
        c.fillRect(left, Math.min(yUpper, yLower), w, Math.abs(yLower - yUpper));
        c.lineWidth = Math.round(devicePixelRatio || 1);
        c.strokeStyle = 'rgba(79,193,255,0.55)';
        c.setLineDash([4, 3]);
        for (const yy of [yUpper, yLower]) {
            c.beginPath();
            c.moveTo(left, yy);
            c.lineTo(left + w, yy);
            c.stroke();
        }
        c.setLineDash([]);
        c.strokeStyle = 'rgba(79,193,255,0.85)';
        c.beginPath();
        c.moveTo(left, yMid);
        c.lineTo(left + w, yMid);
        c.stroke();
        c.restore();
    }

    function halfAt(half, i) {
        if (Array.isArray(half)) {
            const h = half[i];
            return typeof h === 'number' && Number.isFinite(h) ? h : null;
        }
        return typeof half === 'number' && Number.isFinite(half) ? half : null;
    }

    function finiteCoord(v) {
        return typeof v === 'number' && Number.isFinite(v);
    }

    function drawVaryingCorridor(u, center, lower, upper, scaleKey, drawCenter) {
        const xs = u.data[0];
        if (!xs || !lower || !upper) {
            return;
        }
        const n = Math.min(xs.length, lower.length, upper.length, center && center.length ? center.length : lower.length);
        const c = u.ctx;
        const lineW = Math.round(devicePixelRatio || 1);
        c.save();
        c.fillStyle = 'rgba(79,193,255,0.10)';
        c.strokeStyle = 'rgba(79,193,255,0.55)';
        c.lineWidth = lineW;
        c.setLineDash([4, 3]);

        let segStart = -1;
        const flushSeg = endExcl => {
            if (segStart < 0 || endExcl - segStart < 1) {
                return;
            }
            c.beginPath();
            for (let i = segStart; i < endExcl; i++) {
                const px = u.valToPos(xs[i], 'x', true);
                const py = u.valToPos(upper[i], scaleKey, true);
                if (i === segStart) {
                    c.moveTo(px, py);
                } else {
                    c.lineTo(px, py);
                }
            }
            for (let i = endExcl - 1; i >= segStart; i--) {
                const px = u.valToPos(xs[i], 'x', true);
                const py = u.valToPos(lower[i], scaleKey, true);
                c.lineTo(px, py);
            }
            c.closePath();
            c.fill();
            for (const edge of [upper, lower]) {
                c.beginPath();
                for (let i = segStart; i < endExcl; i++) {
                    const px = u.valToPos(xs[i], 'x', true);
                    const py = u.valToPos(edge[i], scaleKey, true);
                    if (i === segStart) {
                        c.moveTo(px, py);
                    } else {
                        c.lineTo(px, py);
                    }
                }
                c.stroke();
            }
            if (drawCenter && center) {
                c.setLineDash([]);
                c.strokeStyle = 'rgba(79,193,255,0.85)';
                c.beginPath();
                for (let i = segStart; i < endExcl; i++) {
                    const px = u.valToPos(xs[i], 'x', true);
                    const py = u.valToPos(center[i], scaleKey, true);
                    if (i === segStart) {
                        c.moveTo(px, py);
                    } else {
                        c.lineTo(px, py);
                    }
                }
                c.stroke();
                c.setLineDash([4, 3]);
                c.strokeStyle = 'rgba(79,193,255,0.55)';
            }
        };

        for (let i = 0; i < n; i++) {
            const x = xs[i];
            const lo = lower[i];
            const hi = upper[i];
            const mid = center ? center[i] : 0;
            const ok = finiteCoord(x) && finiteCoord(lo) && finiteCoord(hi) && (!drawCenter || finiteCoord(mid));
            if (ok) {
                if (segStart < 0) {
                    segStart = i;
                }
            } else if (segStart >= 0) {
                flushSeg(i);
                segStart = -1;
            }
        }
        if (segStart >= 0) {
            flushSeg(n);
        }

        c.setLineDash([]);
        c.restore();
    }

    function drawSeriesSigmaBand(u, band, scaleKey) {
        const vals = band.values;
        const half = band.half;
        const xs = u.data[0];
        if (!vals || !xs || (half == null && half !== 0)) {
            return;
        }
        if (!Array.isArray(half) && !Number.isFinite(half)) {
            return;
        }
        const n = Math.min(vals.length, xs.length, Array.isArray(half) ? half.length : vals.length);
        const lower = new Array(n);
        const upper = new Array(n);
        for (let i = 0; i < n; i++) {
            const y = vals[i];
            const h = halfAt(half, i);
            if (finiteCoord(y) && h != null) {
                lower[i] = y - h;
                upper[i] = y + h;
            } else {
                lower[i] = null;
                upper[i] = null;
            }
        }
        drawVaryingCorridor(u, vals, lower, upper, scaleKey, false);
    }

    function sigmaBandPlugin(band) {
        return {
            hooks: {
                draw: u => {
                    const scaleKey = resolveSigmaScaleKey(u, band.scale);
                    if (!scaleKey) {
                        return;
                    }
                    if (band.mode === 'series') {
                        drawSeriesSigmaBand(u, band, scaleKey);
                    } else {
                        drawControlSigmaBand(u, band, scaleKey);
                    }
                }
            }
        };
    }

    function drawReferenceLine(u, line, scaleKey) {
        if (!line || !Number.isFinite(line.value)) {
            return;
        }
        const c = u.ctx;
        const yy = u.valToPos(line.value, scaleKey, true);
        const left = u.bbox.left;
        const w = u.bbox.width;
        c.save();
        c.lineWidth = Math.round(devicePixelRatio || 1);
        c.strokeStyle = line.color || 'rgba(255,180,80,0.9)';
        c.setLineDash([5, 4]);
        c.beginPath();
        c.moveTo(left, yy);
        c.lineTo(left + w, yy);
        c.stroke();
        c.setLineDash([]);
        if (line.label) {
            const dpr = devicePixelRatio || 1;
            c.fillStyle = line.color || 'rgba(255,180,80,0.95)';
            c.font = Math.round(11 * dpr) + 'px sans-serif';
            c.textBaseline = 'bottom';
            c.fillText(String(line.label), left + 4 * dpr, yy - 2 * dpr);
        }
        c.restore();
    }

    function referenceLinePlugin(line) {
        return {
            hooks: {
                draw: u => {
                    const scaleKey = resolveSigmaScaleKey(u, line.scale);
                    if (!scaleKey) {
                        return;
                    }
                    drawReferenceLine(u, line, scaleKey);
                }
            }
        };
    }

    const LIMIT_PASS_STROKE = 'rgba(73,180,106,0.95)';
    const LIMIT_WARN_STROKE = 'rgba(226,192,141,0.95)';
    const LIMIT_FAIL_STROKE = 'rgba(241,76,76,0.95)';
    const LIMIT_IN_FILL = 'rgba(73,180,106,0.10)';
    const LIMIT_WARN_FILL = 'rgba(226,192,141,0.10)';
    const LIMIT_OUT_FILL = 'rgba(241,76,76,0.10)';

    function drawLimitOverlay(u, overlay, scaleKey) {
        if (!overlay) {
            return;
        }
        const scale = u.scales[scaleKey];
        if (!scale || !Number.isFinite(scale.min) || !Number.isFinite(scale.max)) {
            return;
        }
        const c = u.ctx;
        const left = u.bbox.left;
        const width = u.bbox.width;
        const status = overlay.status || (overlay.passed ? 'pass' : 'fail');
        const stroke = status === 'fail'
            ? LIMIT_FAIL_STROKE
            : (status === 'warn' ? LIMIT_WARN_STROKE : LIMIT_PASS_STROKE);
        const yAt = v => u.valToPos(v, scaleKey, true);

        c.save();

        // Hard out-of-spec bands only on fail; warn uses amber corridor without fail bands.
        if (status === 'fail') {
            if (Number.isFinite(overlay.max) && overlay.max < scale.max) {
                const y0 = yAt(overlay.max);
                const y1 = yAt(scale.max);
                c.fillStyle = LIMIT_OUT_FILL;
                c.fillRect(left, Math.min(y0, y1), width, Math.abs(y1 - y0));
            }
            if (Number.isFinite(overlay.min) && overlay.min > scale.min) {
                const y0 = yAt(overlay.min);
                const y1 = yAt(scale.min);
                c.fillStyle = LIMIT_OUT_FILL;
                c.fillRect(left, Math.min(y0, y1), width, Math.abs(y1 - y0));
            }
        }
        // In-spec / warn corridor
        {
            const lo = Number.isFinite(overlay.min) ? Math.max(overlay.min, scale.min) : scale.min;
            const hi = Number.isFinite(overlay.max) ? Math.min(overlay.max, scale.max) : scale.max;
            if (hi > lo) {
                const y0 = yAt(lo);
                const y1 = yAt(hi);
                c.fillStyle = status === 'warn' ? LIMIT_WARN_FILL : LIMIT_IN_FILL;
                c.fillRect(left, Math.min(y0, y1), width, Math.abs(y1 - y0));
            }
        }

        c.lineWidth = Math.round(devicePixelRatio || 1);
        c.strokeStyle = stroke;
        c.setLineDash([5, 4]);
        const hardBounds = [overlay.min, overlay.max];
        for (const bound of hardBounds) {
            if (!Number.isFinite(bound)) {
                continue;
            }
            const yy = yAt(bound);
            c.beginPath();
            c.moveTo(left, yy);
            c.lineTo(left + width, yy);
            c.stroke();
        }
        // Soft warn lines (amber) when present and not already drawn as hard.
        if (status !== 'fail') {
            c.strokeStyle = LIMIT_WARN_STROKE;
            for (const bound of [overlay.warnMin, overlay.warnMax]) {
                if (!Number.isFinite(bound)) {
                    continue;
                }
                if (bound === overlay.min || bound === overlay.max) {
                    continue;
                }
                const yy = yAt(bound);
                c.beginPath();
                c.moveTo(left, yy);
                c.lineTo(left + width, yy);
                c.stroke();
            }
        }
        c.setLineDash([]);
        if (overlay.label) {
            const dpr = devicePixelRatio || 1;
            const labelY = Number.isFinite(overlay.max) ? yAt(overlay.max) : yAt(overlay.min);
            c.fillStyle = stroke;
            c.font = Math.round(11 * dpr) + 'px sans-serif';
            c.textBaseline = 'bottom';
            c.fillText(String(overlay.label), left + 4 * dpr, labelY - 2 * dpr);
        }
        c.restore();
    }

    function limitBandPlugin(overlay) {
        return {
            hooks: {
                draw: u => {
                    const scaleKey = resolveSigmaScaleKey(u, overlay.scale);
                    if (!scaleKey) {
                        return;
                    }
                    drawLimitOverlay(u, overlay, scaleKey);
                }
            }
        };
    }

    /**
     * Build the uPlot plugin list for a decoration bundle
     * `{ overlays, annotations, bands, refLines }` (all optional).
     * Order matters: limit corridors first (under the series), then
     * annotations, sigma bands, and reference lines.
     */
    function buildDecorPlugins(decor) {
        const plugins = [];
        if (!decor) {
            return plugins;
        }
        for (const lo of decor.overlays || []) {
            plugins.push(limitBandPlugin(lo));
        }
        if (decor.annotations && decor.annotations.length) {
            plugins.push(annotationPlugin(decor.annotations));
        }
        for (const b of decor.bands || []) {
            plugins.push(sigmaBandPlugin(b));
        }
        for (const line of decor.refLines || []) {
            plugins.push(referenceLinePlugin(line));
        }
        return plugins;
    }

    global.VSPlotterPlotDecor = {
        annotationPlugin: annotationPlugin,
        resolveSigmaScaleKey: resolveSigmaScaleKey,
        sigmaBandPlugin: sigmaBandPlugin,
        referenceLinePlugin: referenceLinePlugin,
        limitBandPlugin: limitBandPlugin,
        drawLimitOverlay: drawLimitOverlay,
        buildDecorPlugins: buildDecorPlugins
    };
})(typeof window !== 'undefined' ? window : this);
