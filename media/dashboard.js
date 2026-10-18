/*
 * VSPlotter dashboard webview runtime.
 *
 * Renders dashboards from a small payload posted by the extension host and pulls plot/grid/table
 * data on demand over an RPC (dashRequest/dashResponse). Untrusted expressions (stat/events/
 * annotations) and JS hooks run here in a curated Function realm (see
 * dashboard-hook-realm.js): allowlisted fundamentals (Math, JSON, …) are bound,
 * host/DOM/network globals are shadowed. Only the host touches disk.
 */
(function () {
    'use strict';

    const A = window.VSPlotterAnalysis;
    const HookRealm = window.VSPlotterHookRealm;
    // IDE: acquireVsCodeApi(). CLI offline folders: cli-webview-boot.js stubs it and may
    // set window.__vsplotterDashProvider for local table/plot/grid RPC.
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;

    let payload = null;
    let reqSeq = 0;
    const pending = {};
    const tableCache = {};
    /**
     * Column count for the layout currently being filled (main grid or `<vsp-include>`
     * island). When set, widget `span` clamps to this instead of `payload.columns`
     * so include packs with `columns="4"` keep `span:4` full-bleed.
     */
    let activeLayoutColumns = null;

    function hostPost(msg) {
        if (
            msg &&
            msg.command === 'dashRequest' &&
            typeof window.__vsplotterDashProvider === 'function'
        ) {
            Promise.resolve(window.__vsplotterDashProvider(msg))
                .then(function (result) {
                    window.dispatchEvent(
                        new MessageEvent('message', {
                            data: {
                                command: 'dashResponse',
                                requestId: msg.requestId,
                                ok: true,
                                result: result
                            }
                        })
                    );
                })
                .catch(function (err) {
                    window.dispatchEvent(
                        new MessageEvent('message', {
                            data: {
                                command: 'dashResponse',
                                requestId: msg.requestId,
                                ok: false,
                                error: (err && err.message) || String(err)
                            }
                        })
                    );
                });
            return;
        }
        if (vscode) {
            vscode.postMessage(msg);
        }
    }

    const rootEl = document.getElementById('dashboard-root');
    const titleEl = document.getElementById('dash-title');
    const infoEl = document.getElementById('dash-info');
    const loadBannerEl = document.getElementById('dash-load-banner');
    const fileInfoTextEl = document.getElementById('file-path-text');
    const switcherWrap = document.getElementById('file-switcher-wrap');
    const switcherEl = document.getElementById('file-switcher');
    const openGridBtn = document.getElementById('open-grid-btn');
    const exportBtn = document.getElementById('export-btn');
    const refreshBtn = document.getElementById('refresh-btn');
    const liveBtn = document.getElementById('live-btn');
    const editLayoutBtn = document.getElementById('edit-layout-btn');
    const saveLayoutBtn = document.getElementById('save-layout-btn');
    const cancelLayoutBtn = document.getElementById('cancel-layout-btn');
    const editStatusEl = document.getElementById('dash-edit-status');
    const editorDockEl = document.getElementById('dash-editor-dock');
    const editorLeftEl = document.getElementById('dash-editor-left');
    const editorRightEl = document.getElementById('dash-editor-right');
    const outlineEl = document.getElementById('dash-outline');
    const paletteListEl = document.getElementById('dash-palette-list');
    const inspectorEl = document.getElementById('dash-inspector');
    const dashSettingsEl = document.getElementById('dash-settings');

    let layoutDraft = null;
    let layoutSnapshot = null;
    /** { title, match, mode } captured when Edit starts and after each successful save. */
    let layoutMetaSnapshot = null;
    let layoutDirty = false;
    let layoutSaveSeq = 0;
    let exitAfterSave = false;
    let editorRootClickBound = false;
    let selectedWidgetIndex = -1;
    /** Where the next new widget is spliced. Null appends. */
    let insertAtIndex = null;
    let dragFromIndex = -1;
    /** Index within the KPI band being reordered. -1 when the drag is a top-level card. */
    let dragKpiFrom = -1;
    let dragInProgress = false;
    let inspectorDebounce = null;
    let inspectorColumn = null;
    let inspectorPending = null;
    /** Deferred inspector rebuild so the selection ring paints first. */
    let inspectorPaintTimer = 0;
    /** Cards whose selection/insert chrome was applied, so the next click can clear them. */
    let highlightedNodes = [];
    /** Per-widget data/chrome signatures from the last full render. Null forces a full rebuild. */
    let editWidgetSnapshots = null;
    /** Add-widget form. Survives inspector redraws so half-typed limits are kept. */
    let recipeDraft = { kind: 'stat', variant: 'max', params: {} };

    let lastDashStatusText = '';
    /**
     * True while a re-render is double-buffered (live refresh / param change).
     * Progress chrome would insert and remove `#dash-load-banner` on every tick
     * and strobe the toolbar — skip it when the previous view is still on screen.
     */
    let quietDashStatus = false;

    /** Toolbar + banner status — first paint only; live refresh stays quiet. */
    function setDashStatus(text, generation) {
        if (generation !== undefined && generation !== renderGeneration) {
            return;
        }
        if (quietDashStatus) {
            return;
        }
        const next = text || '';
        if (next === lastDashStatusText) {
            return;
        }
        lastDashStatusText = next;
        if (infoEl) {
            infoEl.textContent = next;
        }
        if (loadBannerEl) {
            if (next) {
                loadBannerEl.textContent = next;
                loadBannerEl.hidden = false;
            } else {
                loadBannerEl.hidden = true;
            }
        }
    }

    function hideDashStatus() {
        lastDashStatusText = '';
        if (loadBannerEl) {
            loadBannerEl.hidden = true;
            loadBannerEl.textContent = '';
        }
    }

    /** Yield so status text / light widgets can paint before heavy plot/grid RPCs. */
    function yieldToUi() {
        return new Promise(function (resolve) {
            requestAnimationFrame(function () {
                setTimeout(resolve, 0);
            });
        });
    }

    /**
     * Prefetch tables in parallel with live progress (avoids sequential getTable storms).
     * Returns when all succeed; individual failures reject the whole Promise.all.
     */
    async function loadTablesParallel(files, generation) {
        const list = files || [];
        const total = list.length;
        if (total === 0) {
            return;
        }
        let done = 0;
        setDashStatus('Loading 0/' + total + ' files…', generation);
        await Promise.all(
            list.map(function (f) {
                return getTable(f, generation).then(function (t) {
                    done++;
                    setDashStatus('Loading ' + done + '/' + total + ' files…', generation);
                    return t;
                });
            })
        );
    }

    let currentFile = null;
    /** Rolling accumulation of check states for the verdict banner. */
    let checkRollup = [];
    let previewEvalActions = [];
    /** Current dashboard parameter values (name → number|string). */
    let paramValues = {};
    /** Whether live refresh is enabled for this panel (mirrors the toolbar toggle). */
    let liveEnabled = true;
    /** Set when the host requests a programmatic export to a specific path. */
    let exportOutputPath = null;
    /** @type {{ host: HTMLElement, chart: object, observer?: ResizeObserver }[]} */
    const plotCharts = [];
    /** Coalesce ResizeObserver callbacks so one layout pass does not setSize every chart separately. */
    let plotResizeFrame = 0;

    function getMountedUplotCharts() {
        const out = [];
        for (let i = 0; i < plotCharts.length; i++) {
            const c = plotCharts[i] && plotCharts[i].chart;
            if (c) {
                out.push(c);
            }
        }
        return out;
    }

    try {
        window.__vsplotterGetUplotCharts = getMountedUplotCharts;
    } catch (_) { /* ignore */ }

    /** @type {{ host: HTMLElement, api: object, timer?: ReturnType<typeof setTimeout> }[]} */
    const gridInstances = [];
    let dashSyncSeq = 0;
    /** Bumped on every top-level / file-section render to drop stale async work. */
    let renderGeneration = 0;
    /**
     * Where render helpers append content. Normally the live `#dashboard-root`;
     * during a full re-render it points at a detached staging tree so the old
     * content stays visible (no strobe/blink) until the new content is swapped in.
     */
    let renderTarget = rootEl;
    /** Live `#perfile-holder` element (kept as a reference: staged nodes move into the live DOM). */
    let perfileHolder = null;
    /** Serialize full renders: streams can post payloads faster than a render completes. */
    let renderInFlight = false;
    /** Pending re-render request; `false` keepCache wins so live refresh stays fresh. */
    let queuedRender = null;

    /**
     * Render now, or coalesce into one follow-up pass if a render is already running.
     * Without this, rapid live-refresh payloads cancel every render mid-flight and the
     * dashboard only settles when the stream stops.
     */
    function scheduleRenderDashboard(keepCache) {
        if (renderInFlight) {
            queuedRender = { keepCache: queuedRender ? (queuedRender.keepCache && !!keepCache) : !!keepCache };
            return;
        }
        renderInFlight = true;
        renderDashboard(keepCache)
            .catch(err => showFatal(err))
            .then(() => {
                renderInFlight = false;
                if (queuedRender) {
                    const next = queuedRender;
                    queuedRender = null;
                    scheduleRenderDashboard(next.keepCache);
                }
            });
    }

    function destroyPlotEntry(entry) {
        if (!entry) {
            return;
        }
        try {
            if (entry.observer) {
                entry.observer.disconnect();
            }
        } catch (_) { /* ignore */ }
        try {
            if (entry.chart && typeof entry.chart.destroy === 'function') {
                entry.chart.destroy();
            }
        } catch (_) { /* ignore */ }
    }

    function clearPlotCharts() {
        for (let i = 0; i < plotCharts.length; i++) {
            destroyPlotEntry(plotCharts[i]);
        }
        plotCharts.length = 0;
        clearGridInstances();
    }

    function clearPlotChartsIn(container) {
        if (!container) {
            clearPlotCharts();
            return;
        }
        for (let i = plotCharts.length - 1; i >= 0; i--) {
            if (container.contains(plotCharts[i].host)) {
                destroyPlotEntry(plotCharts[i]);
                plotCharts.splice(i, 1);
            }
        }
        clearGridInstancesIn(container);
    }

    function clearGridInstances() {
        for (let i = 0; i < gridInstances.length; i++) {
            const g = gridInstances[i];
            if (g.timer != null) {
                clearTimeout(g.timer);
            }
            try {
                if (g.api && typeof g.api.destroy === 'function') {
                    g.api.destroy();
                }
            } catch (_) { /* ignore */ }
        }
        gridInstances.length = 0;
    }

    function clearGridInstancesIn(container) {
        for (let i = gridInstances.length - 1; i >= 0; i--) {
            const g = gridInstances[i];
            if (container.contains(g.host)) {
                if (g.timer != null) {
                    clearTimeout(g.timer);
                }
                try {
                    if (g.api && typeof g.api.destroy === 'function') {
                        g.api.destroy();
                    }
                } catch (_) { /* ignore */ }
                gridInstances.splice(i, 1);
            }
        }
    }

    function cancelPendingRequests() {
        for (const id of Object.keys(pending)) {
            const p = pending[id];
            delete pending[id];
            try {
                p.reject(new Error('cancelled'));
            } catch (_) { /* ignore */ }
        }
    }

    /**
     * Mount plots/grids that were rendered into a detached (double-buffered) tree.
     * Their deferred rAF/timeout mounts no-op while disconnected; run them now that
     * the staged content has been swapped into the live DOM.
     */
    function flushDeferredMounts() {
        for (const e of plotCharts) {
            if (!e.chart && typeof e.build === 'function' && e.host.isConnected) {
                try {
                    e.build();
                } catch (_) { /* chart build reports its own errors */ }
            }
        }
        for (const g of gridInstances) {
            if (!g.api && g.host.isConnected) {
                if (g.timer != null) {
                    clearTimeout(g.timer);
                    g.timer = null;
                }
                initGridNow(g);
            }
        }
    }

    /** Create the AG Grid instance; the host must already be attached so it can size itself. */
    function initGridNow(tracked) {
        if (tracked.api) {
            return;
        }
        try {
            // eslint-disable-next-line no-undef
            tracked.api = agGrid.createGrid(tracked.host, tracked.options);
        } catch (e) {
            tracked.host.appendChild(el('div', 'dash-error', 'grid error: ' + e.message));
        }
    }

    /** Defer AG Grid creation until the host is attached so the grid can size itself. */
    function scheduleGridInit(tracked) {
        if (tracked.api || tracked.timer != null) {
            return;
        }
        tracked.timer = setTimeout(() => {
            tracked.timer = null;
            if (!tracked.host.isConnected) {
                // Remount may still be attaching; retry once on the next macrotask.
                tracked.timer = setTimeout(() => {
                    tracked.timer = null;
                    if (!tracked.api && tracked.host.isConnected) {
                        initGridNow(tracked);
                    }
                }, 0);
                return;
            }
            initGridNow(tracked);
        }, 0);
    }

    function setFileInfoText(text) {
        if (fileInfoTextEl) {
            fileInfoTextEl.textContent = text || '—';
            fileInfoTextEl.title = text || '';
        }
    }

    function setCurrentFile(f) {
        currentFile = f;
        if (f) {
            setFileInfoText(f);
        }
        syncFileSwitcherTooltip();
    }

    /** Full path on the closed select (option titles are unreliable in Chromium). */
    function syncFileSwitcherTooltip() {
        if (!switcherEl) {
            return;
        }
        const selected = switcherEl.value || currentFile || '';
        switcherEl.title = selected;
    }

    // Header "Open in Grid": open the current file directly, but for multi-file
    // modes with no single "current" file ask the host to show a multi-select picker.
    function handleOpenInGrid() {
        const files = (payload && payload.files) || [];
        const mode = (payload && payload.mode) || 'per-file';
        if ((mode === 'aggregate' || mode === 'sections' || mode === 'composite') && files.length > 1) {
            vscode.postMessage({ command: 'openInGrid', files: files });
        } else if (currentFile) {
            vscode.postMessage({ command: 'openInGrid', file: currentFile });
        } else if (files.length) {
            vscode.postMessage({ command: 'openInGrid', file: files[0] });
        }
    }

    if (openGridBtn) {
        openGridBtn.addEventListener('click', handleOpenInGrid);
    }

    if (exportBtn) {
        exportBtn.addEventListener('click', () => {
            if (blockExportWhileEditing()) {
                return;
            }
            vscode.postMessage({
                command: 'requestExportOptions',
                estimatedInteractiveBytes: estimateInteractiveExportBytes()
            });
        });
    }

    function syncLiveButton() {
        if (!liveBtn) {
            return;
        }
        liveBtn.classList.toggle('live-on', liveEnabled);
        liveBtn.classList.toggle('live-off', !liveEnabled);
        liveBtn.title = liveEnabled
            ? 'Live refresh is on — click to disable'
            : 'Live refresh is off — click to enable';
        liveBtn.innerHTML = '';
        const icon = el('span', 'codicon codicon-' + (liveEnabled ? 'sync' : 'sync-ignored'));
        liveBtn.appendChild(icon);
        liveBtn.appendChild(document.createTextNode(liveEnabled ? 'Live: On' : 'Live: Off'));
    }

    if (refreshBtn) {
        refreshBtn.addEventListener('click', () => {
            vscode.postMessage({ command: 'reloadDashboard', params: paramValues });
        });
    }

    if (liveBtn) {
        liveBtn.addEventListener('click', () => {
            liveEnabled = !liveEnabled;
            syncLiveButton();
            vscode.postMessage({ command: 'setDashboardLiveRefresh', enabled: liveEnabled });
        });
    }

    // ---- RPC ----------------------------------------------------------------
    function request(kind, args) {
        return new Promise((resolve, reject) => {
            const requestId = 'r' + ++reqSeq;
            pending[requestId] = { resolve, reject };
            hostPost(Object.assign({ command: 'dashRequest', requestId, kind }, args));
        });
    }

    window.addEventListener('message', event => {
        const m = event.data;
        if (!m) {
            return;
        }
        if (m.command === 'dashResponse') {
            const p = pending[m.requestId];
            if (p) {
                delete pending[m.requestId];
                if (m.ok) {
                    p.resolve(m.result);
                } else {
                    p.reject(new Error(m.error || 'request failed'));
                }
            }
            return;
        }
        if (m.command === 'createDashboard') {
            if (dragInProgress) {
                return;
            }
            const prevParams = paramValues;
            const keepDraft = !!(layoutDraft && Array.isArray(layoutDraft.widgets));
            payload = m.data;
            if (keepDraft && layoutDraft && layoutDraft.widgets) {
                payload.widgets = layoutDraft.widgets;
                if (layoutDraft.columns != null) {
                    payload.columns = layoutDraft.columns;
                }
                if (layoutDraft.layout) {
                    payload.layout = layoutDraft.layout;
                }
                if (layoutDraft.x !== undefined) {
                    payload.x = layoutDraft.x;
                }
                if (layoutDraft.title !== undefined) {
                    payload.title = layoutDraft.title || payload.name || '';
                }
                if (layoutDraft.match !== undefined) {
                    payload.match = layoutDraft.match || '';
                }
                if (layoutDraft.mode) {
                    payload.mode = layoutDraft.mode;
                }
            }
            paramValues = Object.assign({}, (payload && payload.paramValues) || {});
            // Keep in-session edits across Refresh / live reload unless the host
            // already supplied explicit paramValues (e.g. re-open live, Save params).
            if (m.preserveParams && prevParams && typeof prevParams === 'object') {
                Object.keys(prevParams).forEach(function (k) {
                    if (prevParams[k] !== undefined) {
                        paramValues[k] = prevParams[k];
                    }
                });
            }
            liveEnabled = !(payload && payload.liveRefreshEnabled === false);
            syncLiveButton();
            syncEditorChrome();
            checkRollup = [];
            previewEvalActions = [];
            // Immediate chrome feedback — do not wait for the first parse RPC.
            if (titleEl) {
                titleEl.textContent = (payload && (payload.title || payload.name)) || 'Dashboard';
            }
            const nFiles = payload && payload.files ? payload.files.length : 0;
            if (payload && payload.previewNote) {
                setDashStatus(payload.previewNote);
            } else if (!rootEl || !rootEl.childNodes.length) {
                setDashStatus(
                    nFiles > 1
                        ? 'Preparing ' + nFiles + ' files…'
                        : 'Preparing dashboard…'
                );
            }
            scheduleRenderDashboard(keepDraft);
            return;
        }
        if (m.command === 'dashboardLayoutSaved') {
            if (typeof m.saveSeq === 'number' && m.saveSeq !== layoutSaveSeq) {
                return;
            }
            if (m.ephemeral === false && payload && payload.editor) {
                payload.editor.ephemeral = false;
            }
            if (m.name && payload) {
                payload.name = m.name;
            }
            if (typeof m.title === 'string' && payload) {
                payload.title = m.title || payload.name || '';
                if (layoutDraft) {
                    layoutDraft.title = payload.title;
                }
                if (titleEl) {
                    titleEl.textContent = payload.title || payload.name || 'Dashboard';
                }
            }
            if (typeof m.match === 'string' && layoutDraft && payload) {
                layoutDraft.match = m.match;
                payload.match = m.match;
            }
            if (typeof m.mode === 'string' && layoutDraft && payload) {
                layoutDraft.mode = m.mode;
                payload.mode = m.mode;
            }
            const savedWidgets = Array.isArray(m.widgets)
                ? m.widgets
                : (layoutDraft ? layoutDraft.widgets : []);
            layoutSnapshot = cloneWidgets(savedWidgets);
            if (layoutDraft) {
                layoutMetaSnapshot = captureLayoutMeta(layoutDraft);
            }
            layoutDirty = layoutDraft
                ? layoutApi().layoutStillDirty(layoutDraft.widgets, layoutSnapshot)
                : false;
            if (vscode) {
                vscode.postMessage({ command: 'dashboardEditDirty', dirty: layoutDirty });
            }
            syncEditorChrome();
            if (exitAfterSave && !layoutDirty) {
                exitAfterSave = false;
                exitEdit({ discard: false });
            } else {
                exitAfterSave = false;
            }
            return;
        }
        if (m.command === 'confirmDiscardLayoutResult') {
            if (m.choice === 'save') {
                exitAfterSave = true;
                saveLayoutDraft();
            } else if (m.choice === 'discard') {
                exitEdit({ discard: true });
            }
            return;
        }
        if (m.command === 'dashboardEditorAction') {
            applyEditorAction(m.action, m.extra);
            return;
        }
        if (m.command === 'provideExportEstimate') {
            vscode.postMessage({
                command: 'exportEstimate',
                estimatedInteractiveBytes: estimateInteractiveExportBytes()
            });
            return;
        }
        if (m.command === 'exportDashboard') {
            if (blockExportWhileEditing()) {
                return;
            }
            exportOutputPath = m.outputPath != null ? m.outputPath : null;
            let format = m.format === 'interactive' || m.format === 'static' ? m.format : null;
            if (!format) {
                // Size-aware default when the host omits format (e.g. exportDashboardTo).
                const threshold =
                    (payload && payload.interactiveExportSizeThresholdBytes) ||
                    8 * 1024 * 1024;
                format =
                    estimateInteractiveExportBytes() > threshold
                        ? 'static'
                        : 'interactive';
            }
            handleExport(m.scope === 'all' ? 'all' : 'current', format).catch(err => {
                if (infoEl) {
                    infoEl.textContent = 'Export failed';
                }
                showFatal(err);
            });
        }
    });

    // ---- helpers ------------------------------------------------------------
    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) {
            e.className = cls;
        }
        if (text != null) {
            e.textContent = text;
        }
        return e;
    }

    function basenameOf(p) {
        const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
        return i >= 0 ? p.slice(i + 1) : p;
    }
    function dirOf(p) {
        const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
        return i >= 0 ? p.slice(0, i) : '';
    }

    /**
     * Shortest unique path suffixes for a set of absolute paths (keeps the filename
     * extension). Duplicate basenames grow parent segments until unique, e.g.
     *   ['/a/run1/data.csv', '/a/run2/data.csv'] → ['run1/data.csv', 'run2/data.csv']
     * Mirrors src/vsplotter.ts disambiguateFilePaths, but retains the extension for
     * File-column labels.
     */
    function disambiguateFilePaths(filePaths) {
        const segments = filePaths.map(fp => String(fp).replace(/\\/g, '/').split('/'));
        const labels = segments.map(s => s[s.length - 1] || '');
        let depth = 1;
        const maxDepth = segments.length ? Math.max.apply(null, segments.map(s => s.length)) : 0;

        while (depth < maxDepth) {
            const duplicateIndices = {};
            for (let i = 0; i < labels.length; i++) {
                for (let j = i + 1; j < labels.length; j++) {
                    if (labels[i] === labels[j]) {
                        duplicateIndices[i] = true;
                        duplicateIndices[j] = true;
                    }
                }
            }
            const keys = Object.keys(duplicateIndices);
            if (!keys.length) {
                break;
            }
            depth++;
            for (let k = 0; k < keys.length; k++) {
                const i = Number(keys[k]);
                const s = segments[i];
                const start = Math.max(0, s.length - depth);
                labels[i] = s.slice(start).join('/');
            }
        }
        return labels;
    }

    /**
     * Precedence tier for matching `source` against one file (mirrors
     * src/dashboard.ts sourceMatchTier). Lower is better: 0 exact → 1 path
     * suffix → 2 basename → 3 loose endsWith → 4 exact stem → 5 stem suffix.
     * `-1` = no match.
     */
    function sourceMatchTier(file, source) {
        if (!file || !source) {
            return -1;
        }
        if (file === source) {
            return 0;
        }
        if (file.endsWith('/' + source) || file.endsWith('\\' + source)) {
            return 1;
        }
        const srcBase = basenameOf(source);
        if (basenameOf(file) === srcBase) {
            return 2;
        }
        if (file.endsWith(source)) {
            return 3;
        }
        const srcDot = srcBase.lastIndexOf('.');
        const srcStem = srcDot > 0 ? srcBase.slice(0, srcDot) : srcBase;
        if (srcStem) {
            const fBase = basenameOf(file);
            const fDot = fBase.lastIndexOf('.');
            const fStem = fDot > 0 ? fBase.slice(0, fDot) : fBase;
            if (fStem === srcStem) {
                return 4;
            }
            if (fStem.length > srcStem.length && fStem.endsWith(srcStem)) {
                const before = fStem.charAt(fStem.length - srcStem.length - 1);
                if (!/[A-Za-z0-9]/.test(before)) {
                    return 5;
                }
            }
        }
        return -1;
    }

    function matchedFilesAtBestTier(source, files) {
        let best = Infinity;
        const hits = [];
        for (let i = 0; i < files.length; i++) {
            const tier = sourceMatchTier(files[i], source);
            if (tier < 0) {
                continue;
            }
            hits.push({ file: files[i], tier: tier });
            if (tier < best) {
                best = tier;
            }
        }
        if (!isFinite(best)) {
            return [];
        }
        const out = [];
        for (let i = 0; i < hits.length; i++) {
            if (hits[i].tier === best) {
                out.push(hits[i].file);
            }
        }
        return out;
    }

    /**
     * Map a widget/tag `source` string to a matched file path.
     * When `contextFile` matches `source` at any tier, it wins (sections /
     * per-file rendering bind `data.csv` to that section's own file).
     * Otherwise the first file at the best global tier is returned.
     * Set `meta.ambiguous` when the best global tier has more than one hit
     * and context did not disambiguate.
     */
    function resolveFile(source, contextFile, meta) {
        if (meta) {
            meta.ambiguous = false;
        }
        if (!source || !payload || !payload.files || !payload.files.length) {
            return null;
        }
        const files = payload.files;
        if (contextFile) {
            for (let i = 0; i < files.length; i++) {
                if (files[i] === contextFile && sourceMatchTier(contextFile, source) >= 0) {
                    return contextFile;
                }
            }
        }
        const hits = matchedFilesAtBestTier(source, files);
        if (hits.length > 1 && meta) {
            meta.ambiguous = true;
            meta.matches = hits;
        }
        return hits.length ? hits[0] : null;
    }

    /** Fill the file bar with disambiguated path suffixes; full paths go in the tooltip. */
    function renderSourceList() {
        const files = (payload && payload.files) || [];
        const names = files.length ? disambiguateFilePaths(files) : [];
        const summary = files.length
            ? files.length + ' file' + (files.length === 1 ? '' : 's') + ': ' + names.join(', ')
            : '—';
        setFileInfoText(summary);
        if (fileInfoTextEl) {
            fileInfoTextEl.title = files.join('\n');
        }
        const labelEl = document.querySelector('#dashboard-fileinfo .file-path-label');
        if (labelEl) {
            labelEl.textContent = files.length > 1 ? 'Files:' : 'File:';
        }
    }

    function sourceErrorWidget(widget, source, extra) {
        const node = widgetShell(widget, (widget && (widget.title || widget.label)) || 'Widget');
        node.appendChild(el('div', 'dash-error', extra || ('source not found: ' + source)));
        return node;
    }

    function disambiguatedLabelFor(file) {
        const files = (payload && payload.files) || [];
        const labels = disambiguateFilePaths(files);
        const idx = files.indexOf(file);
        return idx >= 0 ? labels[idx] : basenameOf(file);
    }

    /** Resolve widget.source against matched files; fall back to defaultTable. */
    async function tableForWidget(widget, defaultTable) {
        if (!widget || !widget.source) {
            return { table: defaultTable, error: null };
        }
        const contextFile = defaultTable && defaultTable.file;
        const meta = {};
        const resolved = resolveFile(widget.source, contextFile, meta);
        if (!resolved) {
            return { table: null, error: widget.source };
        }
        if (meta.ambiguous) {
            return {
                table: null,
                error: widget.source,
                ambiguous: meta.matches
            };
        }
        return { table: await getTable(resolved), error: null };
    }

    function toNum(v) {
        if (typeof v === 'number') {
            return v;
        }
        if (v == null || v === '') {
            return null;
        }
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }

    function showFatal(err) {
        hideDashStatus();
        restoreInfoText();
        clearPlotChartsIn(rootEl);
        rootEl.innerHTML = '';
        const box = el('div', 'dash-error', 'Dashboard error: ' + (err && err.message ? err.message : String(err)));
        rootEl.appendChild(box);
    }

    function rowsFromCols(headers, cols, rowCount) {
        const rows = new Array(rowCount);
        for (let i = 0; i < rowCount; i++) {
            const row = {};
            for (let h = 0; h < headers.length; h++) {
                const name = headers[h];
                const col = cols[name];
                row[name] = col ? col[i] : null;
            }
            rows[i] = row;
        }
        return rows;
    }

    function ensureTableRows(table) {
        if (table.rows) {
            return table.rows;
        }
        table.rows = rowsFromCols(table.headers, table.cols, table.rowCount);
        return table.rows;
    }

    /** Cached numeric view of a column (avoids repeated .map(toNum) in buildCtx). */
    function numericCol(table, name) {
        if (!name || !table.cols || !table.cols[name]) {
            return null;
        }
        if (!table.numCols) {
            table.numCols = {};
        }
        if (!table.numCols[name]) {
            table.numCols[name] = table.cols[name].map(toNum);
        }
        return table.numCols[name];
    }

    async function getTable(file, generation) {
        if (generation != null && generation !== renderGeneration) {
            throw new Error('cancelled');
        }
        if (tableCache[file]) {
            return tableCache[file];
        }
        const t = await request('table', { file });
        if (generation != null && generation !== renderGeneration) {
            throw new Error('cancelled');
        }
        // Host returns { headers, rows } and/or columnar { cols }; tolerate rowData aliases.
        const rowsIn = Array.isArray(t.rows) ? t.rows : (Array.isArray(t.rowData) ? t.rowData : null);
        let cols = t && t.cols && typeof t.cols === 'object' ? t.cols : null;
        if (!t || !Array.isArray(t.headers) || (!rowsIn && !cols)) {
            throw new Error('Invalid table payload for ' + file + ' (expected headers + rows|cols)');
        }
        if (!cols) {
            cols = {};
            for (const h of t.headers) {
                cols[h] = rowsIn.map(r => r[h]);
            }
        }
        const rowCount = t.rowCount != null
            ? t.rowCount
            : (rowsIn ? rowsIn.length : (t.headers[0] && cols[t.headers[0]] ? cols[t.headers[0]].length : 0));
        // Prefer columnar primary; keep rows only when the host already sent them (grids).
        // Materialize lazily via ensureTableRows when a consumer needs row objects.
        const cached = {
            file,
            headers: t.headers,
            rows: rowsIn || null,
            cols,
            rowCount,
            totalRows: t.totalRows != null ? t.totalRows : rowCount,
            truncated: !!t.truncated,
            numCols: {}
        };
        // Only cache if this render is still current (live refresh may have cleared the cache)
        if (generation == null || generation === renderGeneration) {
            tableCache[file] = cached;
        }
        return cached;
    }

    // ---- sandbox context ----------------------------------------------------
    function bindEvents(defaultX) {
        return {
            crossings: (y, level, dir) => A.crossings(defaultX, y, level, dir),
            firstCross: (y, level, dir) => A.firstCross(defaultX, y, level, dir),
            lastCross: (y, level, dir) => A.lastCross(defaultX, y, level, dir),
            transitions: y => A.transitions(defaultX, y),
            pulses: (y, level) => A.pulses(defaultX, y, level),
            peaks: (y, opts) => A.peaks(defaultX, y, opts),
            plateaus: (y, tol) => A.plateaus(defaultX, y, tol),
            outliers: (y, k) => A.outliers(defaultX, y, k),
            dwell: (y, value) => A.dwell(defaultX, y, value),
            countWhere: (y, pred) => A.countWhere(y, pred),
            regions: (y, pred) => A.regions(defaultX, y, pred),
            where: (y, pred) => A.where(defaultX, y, pred),
            firstWhere: (y, pred) => A.firstWhere(defaultX, y, pred),
            timeWhen: (y, pred) => A.timeWhen(defaultX, y, pred),
            maxDwell: (y, value) => A.maxDwell(defaultX, y, value),
            maxRegionWidth: (y, pred) => A.maxRegionWidth(defaultX, y, pred),
            timeUntil: (y, from, to) => A.timeUntil(defaultX, y, from, to),
            statePath: y => A.statePath(y),
            matchesSequence: (y, seq) => A.matchesSequence(y, seq),
            forwardDelta: A.forwardDelta,
            uniformStep: (y, step, opts) => A.uniformStep(y, step, opts),
            stepViolations: (y, step, opts) => A.stepViolations(defaultX, y, step, opts),
            isMonotonic: (y, opts) => A.isMonotonic(y, opts),
            monotonicViolations: (y, opts) => A.monotonicViolations(defaultX, y, opts),
            implies: (n, ante, cons) => A.implies(n, ante, cons),
            violationCount: (n, ante, cons) => A.violationCount(n, ante, cons),
            violations: (n, ante, cons) => A.violations(defaultX, n, ante, cons),
            withColor: A.withColor
        };
    }

    function buildSrcHandle(table) {
        const defaultXName = payload.x;
        const defaultX = numericCol(table, defaultXName);
        const col = name => (table.cols[name] ? table.cols[name] : []);
        const stats = makeStats();
        const events = bindEvents(defaultX);
        const rowCount = table.rowCount != null
            ? table.rowCount
            : (table.rows ? table.rows.length : 0);
        const handle = {
            col: col,
            file: { path: table.file, basename: basenameOf(table.file), dir: dirOf(table.file) },
            data: { rowCount: rowCount, headers: table.headers },
            stats: stats,
            events: events,
            params: paramValues
        };
        Object.assign(handle, stats, events);
        return handle;
    }

    function makeStats() {
        return {
            min: A.min, max: A.max, mean: A.mean, median: A.median, std: A.std, sum: A.sum, count: A.count,
            variance: A.variance, stdSample: A.stdSample, percentile: A.percentile, quantiles: A.quantiles,
            histogram: A.histogram, corr: A.corr, rolling: A.rolling, cumsum: A.cumsum, linfit: A.linfit,
            decimate: A.decimate, resample: A.resample, numeric: A.numeric, delta: A.delta, pct: A.pct
        };
    }

    /**
     * X column for a plot widget: explicit widget.x, else dashboard payload.x when that
     * column exists on *this* table (composite-safe — never borrow another file's series).
     */
    function effectivePlotX(widget, table) {
        if (widget && widget.x && String(widget.x).length) {
            return widget.x;
        }
        if (payload.x && table && table.cols[payload.x]) {
            return payload.x;
        }
        return undefined;
    }

    /**
     * Expression context for a table. Optional `xOverride` (column name) binds detectors
     * (events widgets and plot annotations); otherwise uses dashboard payload.x looked up
     * on this table only, then sample index.
     */
    function buildCtx(table, xOverride) {
        const defaultXName = (xOverride && String(xOverride)) || payload.x;
        const defaultX = numericCol(table, defaultXName);
        const col = name => (table.cols[name] ? table.cols[name] : []);
        const stats = makeStats();
        const events = bindEvents(defaultX);
        // Expression-style linfit: linfit(y) uses default X; linfit(x, y) when both series given.
        const linfitExpr = (a, b) => (b === undefined ? A.linfit(defaultX, a) : A.linfit(a, b));
        const rowCount = table.rowCount != null
            ? table.rowCount
            : (table.rows ? table.rows.length : 0);
        const ctx = {
            col: col,
            x: col,
            _table: table,
            file: { path: table.file, basename: basenameOf(table.file), dir: dirOf(table.file) },
            data: { rowCount: rowCount, headers: table.headers },
            stats: stats,
            events: events,
            Math: Math,
            src: name => {
                const file = resolveFile(name, table && table.file);
                if (!file) {
                    throw new Error(
                        "src('" + name + "'): unresolved file — include it in the dashboard files " +
                        'and prefer mode: "composite" so tables are prefetched'
                    );
                }
                const cached = tableCache[file];
                if (!cached) {
                    throw new Error(
                        "src('" + name + "'): table not loaded — use mode: \"composite\" to prefetch all files"
                    );
                }
                return buildSrcHandle(cached);
            }
        };
        Object.assign(ctx, stats, events, { linfit: linfitExpr });
        // Declarative toolbar parameters, available as `params.name` in expressions.
        ctx.params = paramValues;
        // Baseline run handle for comparison expressions (when a baseline is prefetched).
        if (payload.baselineFile && tableCache[payload.baselineFile]) {
            ctx.baseline = buildSrcHandle(tableCache[payload.baselineFile]);
        }
        return ctx;
    }

    function isTrusted() {
        return payload && payload.workspaceTrusted !== false;
    }

    function evalExpr(expr, ctx) {
        if (!isTrusted()) {
            throw new Error('Workspace is untrusted — expressions are restricted');
        }
        // eslint-disable-next-line no-new-func
        const fn = new Function('__ctx', 'with (__ctx) { return (' + expr + '); }');
        return fn(ctx);
    }

    async function evalExprMaybeHost(expr, ctx, table) {
        if (
            table &&
            table.truncated &&
            isTrusted() &&
            typeof request === 'function' &&
            !isCliOfflineMode()
        ) {
            return request('evalExpr', {
                file: table.file,
                expr: expr,
                params: paramValues,
                dashboardX: payload.x
            });
        }
        return evalExpr(expr, ctx);
    }

    function previewValueOf(raw) {
        if (raw && typeof raw === 'object' && raw.__vsplotterPreview) {
            return raw;
        }
        return null;
    }

    /** Same identity as `lazyCheckKey` in src/lazyDashChecks.ts. */
    function lazyCheckKey(widget) {
        return JSON.stringify({
            label: widget.label || '',
            value: widget.value || '',
            limits: widget.limits || null,
            timing: widget.timing || null,
            when: widget.when || null,
            severity: widget.severity || '',
            format: widget.format || ''
        });
    }

    function lookupPrecomputedCheck(file, widget) {
        const map = payload && payload.checkResults;
        if (!map || !file || !widget) {
            return null;
        }
        return map[file + '\0' + lazyCheckKey(widget)] || null;
    }

    function previewNoteText(previewRows, totalRows) {
        const n = Number(previewRows || 0).toLocaleString();
        const m = Number(totalRows || previewRows || 0).toLocaleString();
        return 'Preview of the first ' + n + ' of ' + m + ' rows.';
    }

    function isCliOfflineMode() {
        return typeof window !== 'undefined' && !!window.__VSPLOTTER_CLI_KIND__;
    }

    /**
     * Resolve a numeric bound that may be a literal number or a `{{params.name}}` reference.
     * Mirrors the host `resolveParamBound`.
     */
    function resolveParamBoundLocal(value, params) {
        if (typeof value === 'number' && Number.isFinite(value)) {
            return value;
        }
        if (typeof value === 'string') {
            const m = /^\s*\{\{\s*params\.([\w-]+)\s*\}\}\s*$/.exec(value);
            if (m) {
                const resolved = params ? params[m[1]] : undefined;
                const n = typeof resolved === 'number' ? resolved : Number(resolved);
                return Number.isFinite(n) ? n : undefined;
            }
            const n = Number(value);
            return Number.isFinite(n) ? n : undefined;
        }
        return undefined;
    }

    /** Clone a limit spec resolving `{{params.name}}` string bounds against current paramValues. */
    function interpolateLimitParams(limit) {
        if (!limit || typeof limit !== 'object' || Array.isArray(limit)) {
            return limit;
        }
        const out = Object.assign({}, limit);
        const keys = ['min', 'max', 'warnMin', 'warnMax'];
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const raw = limit[key];
            const resolved = resolveParamBoundLocal(raw, paramValues);
            if (resolved !== undefined) {
                out[key] = resolved;
            } else if (typeof raw === 'string') {
                delete out[key];
            }
        }
        return out;
    }

    /** Slugify a label/id into a stable widget id for linking/scroll targets. */
    function slugify(s) {
        return String(s == null ? '' : s)
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
    }

    function escapeHtml(s) {
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Strip scripts / inline handlers when the workspace is untrusted.
     * Mirrors host sanitizeHtmlForUntrusted.
     */
    // Behavior-compatible mirror of sanitizeHtmlForUntrusted in src/dashboard.ts.
    // Best-effort regex scrubber (not a parser): closes <img/onerror>, </script >,
    // nested <scr<script></script>ipt>, entity-encoded javascript:, <meta refresh>,
    // <iframe>/<object>/<embed>. Keep in sync with the host.
    function sanitizeHtmlForUntrustedLocal(html) {
        if (!html) {
            return html;
        }
        let out = String(html);
        let prev;
        do {
            prev = out;
            out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
            out = out.replace(/<script\b[^>]*\/?>/gi, '');
            out = out.replace(/<\/script\s*>/gi, '');
        } while (out !== prev);
        do {
            prev = out;
            out = out.replace(
                /<(iframe|object|embed|noscript|template|frame|frameset)\b[\s\S]*?<\/\1\s*>/gi,
                ''
            );
            out = out.replace(
                /<\/?(iframe|object|embed|noscript|template|frame|frameset|meta|base|link|form)\b[^>]*>/gi,
                ''
            );
        } while (out !== prev);
        out = out.replace(/[\s/"']on[a-z0-9_-]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ' ');
        out = out.replace(
            /\s(href|src|xlink:href|action|formaction|data|poster)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi,
            function (match, attr, _q, dq, sq, uq) {
                const raw = dq !== undefined ? dq : sq !== undefined ? sq : uq || '';
                const decoded = raw
                    .replace(/&#x([0-9a-f]+);?/gi, function (_m, h) {
                        return String.fromCharCode(parseInt(h, 16));
                    })
                    .replace(/&#(\d+);?/g, function (_m, d) {
                        return String.fromCharCode(parseInt(d, 10));
                    });
                const scheme = decoded.replace(/[\s\u0000-\u001f]/g, '').toLowerCase();
                return /^(?:javascript|vbscript|data):/.test(scheme) ? ' ' + attr + '="#"' : match;
            }
        );
        return out;
    }

    function templateVars(table) {
        const vars = {
            'file.path': table.file,
            'file.basename': basenameOf(table.file),
            'file.dir': dirOf(table.file),
            'data.rowCount': table.rowCount != null
                ? table.rowCount
                : (table.rows ? table.rows.length : 0),
            'data.headers': table.headers.join(', ')
        };
        // Toolbar parameter values, e.g. `{{params.tempLimit}}` in text or attributes.
        for (const k of Object.keys(paramValues || {})) {
            vars['params.' + k] = paramValues[k];
        }
        return vars;
    }

    /**
     * Replace `{{key}}` tokens. Values are HTML-escaped by default (body injected via
     * innerHTML); pass `raw` for text consumed by tinyMarkdown, which escapes itself.
     */
    function interpolate(text, vars, raw) {
        return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key) => {
            const v = vars[key];
            if (v === undefined || v === null) {
                return match;
            }
            return raw ? String(v) : escapeHtml(String(v));
        });
    }

    // ---- widget renderers ---------------------------------------------------
    function formatValue(v, format) {
        if (v == null) {
            return '—';
        }
        if (typeof v === 'object') {
            try {
                return JSON.stringify(v);
            } catch (e) {
                return String(v);
            }
        }
        if (typeof v === 'number') {
            if (!Number.isFinite(v)) {
                return String(v);
            }
            if (format != null && /^\d+$/.test(String(format))) {
                return v.toFixed(parseInt(format, 10));
            }
            if (Number.isInteger(v)) {
                return String(v);
            }
            return String(Math.round(v * 1e4) / 1e4);
        }
        return String(v);
    }

    function tinyMarkdown(text) {
        const wrap = el('div', 'markdown-body');
        const inline = s => escapeHtml(s).replace(/`([^`]+)`/g, '<code>$1</code>');
        const lines = text.split(/\r?\n/);
        for (const line of lines) {
            const t = line.trim();
            if (!t) {
                continue;
            }
            let node;
            if (t.startsWith('### ')) {
                node = el('h3');
                node.innerHTML = inline(t.slice(4));
            } else if (t.startsWith('## ')) {
                node = el('h2');
                node.innerHTML = inline(t.slice(3));
            } else if (t.startsWith('# ')) {
                node = el('h1');
                node.innerHTML = inline(t.slice(2));
            } else {
                node = el('p');
                node.innerHTML = inline(t);
            }
            wrap.appendChild(node);
        }
        return wrap;
    }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    }

    function layoutApi() {
        return globalThis.VsplotterLayout;
    }

    /** Active grid column count for span clamping (include island or payload). */
    function layoutColumnCount() {
        if (activeLayoutColumns != null && Number.isFinite(activeLayoutColumns) && activeLayoutColumns >= 1) {
            return Math.max(1, activeLayoutColumns);
        }
        return Math.max(1, (payload && payload.columns) || 2);
    }

    function activeWidgets() {
        if (layoutDraft && Array.isArray(layoutDraft.widgets)) {
            return layoutDraft.widgets;
        }
        return (payload && payload.widgets) || [];
    }

    function isEditorEnabled() {
        return !!(payload && payload.editor && payload.editor.enabled && vscode);
    }

    function isEditing() {
        return !!(layoutDraft && isEditorEnabled());
    }

    function cloneWidgets(list) {
        return JSON.parse(JSON.stringify(list || []));
    }

    function typeMinSpan(type) {
        return layoutApi().defaultMinSpan(type);
    }

    function effectiveMinSpan(widget, columns) {
        const cols = columns == null ? layoutColumnCount() : columns;
        return layoutApi().effectiveMinSpan(widget, cols);
    }

    function widgetShell(widget, titleText, flags) {
        flags = flags || {};
        const nested = !!flags.nested;
        const bare = !!flags.bare;
        const synthetic = !!flags.synthetic;
        const w = el('div', 'dash-widget');
        // Clamp span to the active layout column count. span:4 with columns:2 creates
        // implicit auto tracks that collapse full-bleed plot hosts (~90px). Include
        // islands set activeLayoutColumns from their own `columns` attr (not payload).
        const cols = layoutColumnCount();
        const minS = nested ? 1 : effectiveMinSpan(widget);
        const rawSpan = widget && widget.span != null ? Number(widget.span) : minS;
        const span = nested ? 1 : layoutApi().clampRenderedSpan(rawSpan, minS, cols);
        if (!nested && span > 1) {
            w.classList.add('span-' + span);
        }
        const idSource = (widget && widget.id) || titleText ||
            (widget && (widget.title || widget.label)) || '';
        const slug = slugify(idSource);
        if (slug) {
            w.setAttribute('data-widget-id', slug);
        }
        if (bare || nested) {
            return w;
        }
        if (titleText) {
            const titleRow = el('div', 'widget-title');
            if (isEditing() && !synthetic) {
                const handle = el('span', 'dash-edit-handle codicon codicon-gripper');
                handle.title = 'Drag to reorder';
                handle.setAttribute('draggable', 'true');
                titleRow.appendChild(handle);
            }
            titleRow.appendChild(document.createTextNode(titleText));
            w.appendChild(titleRow);
        } else if (isEditing() && !synthetic) {
            const handle = el('span', 'dash-edit-handle codicon codicon-gripper');
            handle.title = 'Drag to reorder';
            handle.setAttribute('draggable', 'true');
            w.insertBefore(handle, w.firstChild);
        }
        return w;
    }

    /**
     * Mark a rendered card with its outline index so Edit layout can draw the
     * selection ring. An array marks a synthetic card (the aggregate summary)
     * that stands in for several collapsed widgets.
     */
    function stampEditIndex(node, index) {
        if (!isEditing() || !node) {
            return node;
        }
        let text = '';
        if (Array.isArray(index)) {
            const parts = [];
            for (let i = 0; i < index.length; i++) {
                const n = Number(index[i]);
                if (Number.isInteger(n) && n >= 0) {
                    parts.push(String(n));
                }
            }
            text = parts.join(',');
            if (text) {
                node.setAttribute('data-edit-synthetic', '1');
            }
        } else if (index != null && index !== '') {
            const n = Number(index);
            if (Number.isInteger(n) && n >= 0) {
                text = String(n);
            }
        }
        if (text) {
            node.setAttribute('data-edit-index', text);
        }
        return node;
    }

    /** Smooth-scroll to a widget by its data-widget-id and briefly flash it. */
    function scrollToWidget(id) {
        if (!id) {
            return;
        }
        const escape = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape : null;
        const node = (escape ? rootEl.querySelector('[data-widget-id="' + escape(id) + '"]') : null) ||
            Array.prototype.slice.call(rootEl.querySelectorAll('[data-widget-id]'))
                .find(n => n.getAttribute('data-widget-id') === id);
        if (node) {
            node.scrollIntoView({ behavior: 'smooth', block: 'center' });
            node.classList.add('widget-flash');
            setTimeout(() => node.classList.remove('widget-flash'), 1200);
        }
    }

    /** Column a check gates on (limits/timing), used to auto-link to a matching plot. */
    function checkGateColumn(widget) {
        if (widget.limits) {
            const l = Array.isArray(widget.limits) ? widget.limits[0] : widget.limits;
            if (l && l.column) {
                return l.column;
            }
        }
        if (widget.timing && widget.timing.column) {
            return widget.timing.column;
        }
        return null;
    }

    /** Find the slug/id of a JSON plot widget whose Y series include `col`. */
    function findPlotWidgetIdForColumn(col) {
        if (!col || !payload) {
            return null;
        }
        for (const w of activeWidgets()) {
            if (!w) {
                continue;
            }
            let ys = [];
            if (w.type === 'plot') {
                ys = Array.isArray(w.y) ? w.y : (w.y ? [w.y] : []);
            } else if (w.type === 'gate') {
                ys = Array.isArray(w.y) ? w.y : (w.y ? [w.y] : []);
                if (!ys.length && w.limits && w.limits.column) {
                    ys = [w.limits.column];
                }
            } else {
                continue;
            }
            if (ys.indexOf(col) >= 0) {
                const slug = slugify(w.id || w.title || w.label || '');
                if (slug) {
                    return slug;
                }
            }
        }
        return null;
    }

    async function renderStat(widget, ctx, table) {
        const w = widgetShell(widget);
        const card = el('div', 'stat-card');
        card.appendChild(el('div', 'stat-label', widget.label));
        let valEl;
        try {
            const raw = await evalExprMaybeHost(widget.value, ctx, table);
            const preview = previewValueOf(raw);
            const v = preview ? preview.value : raw;
            valEl = el('div', 'stat-value', formatValue(v, widget.format));
            card.appendChild(valEl);
            if (preview) {
                card.appendChild(el('div', 'check-preview-note', previewNoteText(preview.previewRows, preview.totalRows)));
            }
        } catch (e) {
            valEl = el('div', 'stat-value error', 'err: ' + e.message);
            card.appendChild(valEl);
        }
        w.appendChild(card);
        return w;
    }

    function gateToPlotWidget(g) {
        const y = Array.isArray(g.y) && g.y.length
            ? g.y
            : (g.limits && g.limits.column ? [g.limits.column] : []);
        const plot = {
            type: 'plot',
            id: g.id,
            source: g.source,
            x: g.x,
            y: y,
            opts: g.opts,
            annotations: g.annotations,
            sigmaBounds: g.sigmaBounds,
            referenceLines: g.referenceLines
        };
        if (g.limits) {
            plot.limits = g.limits;
        }
        return plot;
    }

    function gateKickerLabel(g) {
        return layoutApi().gateKickerLabel(g);
    }

    function gateToCheckWidgets(g) {
        const out = [];
        const hasPrimary = (g.value && String(g.value).length) || g.limits || g.timing || g.when;
        if (hasPrimary) {
            out.push({
                type: 'check',
                id: g.id ? g.id + '-check' : undefined,
                label: g.label || g.title || 'Gate',
                source: g.source,
                limits: g.limits,
                timing: g.timing,
                when: g.when,
                value: g.value,
                format: g.format,
                severity: g.severity,
                detail: g.detail,
                detailPass: g.detailPass,
                detailFail: g.detailFail,
                detailWarn: g.detailWarn,
                link: g.id
            });
        }
        if (Array.isArray(g.checks)) {
            for (let i = 0; i < g.checks.length; i++) {
                const c = g.checks[i];
                if (c) {
                    out.push(Object.assign({}, c, {
                        type: 'check',
                        source: c.source || g.source,
                        link: c.link || g.id
                    }));
                }
            }
        }
        return out;
    }

    function worseCheckState(a, b) {
        const rank = { pass: 0, warn: 1, fail: 2, err: 3 };
        return (rank[b] || 0) > (rank[a] || 0) ? b : a;
    }

    async function renderGate(widget, ctx, table) {
        const outer = widgetShell(widget, null, { bare: true });
        outer.classList.add('dash-gate-card');
        const meta = el('div', 'dash-gate-meta');
        const kickerRow = el('div', 'dash-gate-kicker-row');
        if (isEditing()) {
            const handle = el('span', 'dash-edit-handle codicon codicon-gripper');
            handle.title = 'Drag to reorder';
            handle.setAttribute('draggable', 'true');
            kickerRow.appendChild(handle);
        }
        kickerRow.appendChild(el('div', 'dash-gate-kicker', gateKickerLabel(widget)));
        kickerRow.appendChild(el('span', 'dash-gate-status'));
        meta.appendChild(kickerRow);
        if (widget.note) {
            meta.appendChild(el('p', 'dash-gate-note', widget.note));
        }
        const checks = gateToCheckWidgets(widget);
        let worst = 'pass';
        const checksWrap = el('div', 'dash-gate-checks');
        for (let i = 0; i < checks.length; i++) {
            const node = await renderCheck(checks[i], ctx, table, true, {
                id: widget.id || '',
                includeScope: widget.includeScope
            });
            checksWrap.appendChild(node);
            const cls = ['check-pass', 'check-warn', 'check-fail', 'check-err']
                .find(c => node.classList.contains(c));
            if (cls) {
                worst = worseCheckState(worst, cls.replace('check-', ''));
            }
        }
        if (checks.length) {
            meta.appendChild(checksWrap);
            outer.classList.add('check-' + worst);
        } else {
            meta.appendChild(el('div', 'check-detail', 'No gate expression'));
        }
        const plotSlot = el('div', 'dash-gate-plot');
        const plotNode = await renderPlot(gateToPlotWidget(widget), ctx, [table.file], false, { nested: true });
        plotSlot.appendChild(plotNode);
        outer.appendChild(meta);
        outer.appendChild(plotSlot);
        return outer;
    }

    function tallyCheckEntries(entries) {
        let worst = 'pass';
        let pass = 0;
        let warn = 0;
        let fail = 0;
        for (let i = 0; i < entries.length; i++) {
            const st = entries[i].state === 'err' ? 'fail' : entries[i].state;
            worst = worseCheckState(worst, st);
            if (entries[i].state === 'pass') {
                pass++;
            } else if (entries[i].state === 'warn') {
                warn++;
            } else {
                fail++;
            }
        }
        const label = entries.length
            ? (worst === 'pass' ? 'PASS' : (worst === 'warn' ? 'WARN' : 'FAIL'))
            : 'SKIP';
        return { worst: worst, pass: pass, warn: warn, fail: fail, label: label, empty: !entries.length };
    }

    function paintVerdictInner(inner, title, tally) {
        inner.className = 'dash-verdict dash-verdict-' + (tally.empty ? 'pass' : tally.worst);
        inner.textContent = '';
        inner.appendChild(el('span', null, title + ': ' + tally.label));
        inner.appendChild(el('span', 'verdict-counts',
            tally.pass + ' pass · ' + tally.warn + ' warn · ' + tally.fail + ' fail'));
    }

    /** Same rules as rollupIncludesCheck in src/dashboard.ts. */
    function rollupEntryMatches(entry, card) {
        if (card.getAttribute('data-rollup-unconfigured') === '1') {
            return false;
        }
        const ids = card.getAttribute('data-rollup-ids');
        if (ids != null && ids !== '') {
            return ids.split(',').indexOf(entry.ownerId) >= 0;
        }
        const origin = card.getAttribute('data-rollup-include');
        if (origin) {
            if (entry.includeOrigin === origin) {
                return true;
            }
            const ancestors = entry.includeAncestors || [];
            return ancestors.indexOf(origin) >= 0;
        }
        return true;
    }

    function entriesForVerdictCard(card) {
        const out = [];
        for (let i = 0; i < checkRollup.length; i++) {
            if (rollupEntryMatches(checkRollup[i], card)) {
                out.push(checkRollup[i]);
            }
        }
        return out;
    }

    function stampVerdictCard(w, title, filter) {
        w.classList.add('dash-verdict-card');
        w.setAttribute('data-verdict-title', title);
        if (filter && filter.ids && filter.ids.length) {
            w.setAttribute('data-rollup-ids', filter.ids.join(','));
            w.removeAttribute('data-rollup-include');
            w.removeAttribute('data-rollup-unconfigured');
        } else if (filter && filter.include) {
            w.setAttribute('data-rollup-include', filter.include);
            w.removeAttribute('data-rollup-ids');
            w.removeAttribute('data-rollup-unconfigured');
        } else if (filter && filter.unconfigured) {
            w.setAttribute('data-rollup-unconfigured', '1');
            w.removeAttribute('data-rollup-ids');
            w.removeAttribute('data-rollup-include');
        }
        const banner = el('div', 'dash-verdict');
        if (filter && filter.unconfigured) {
            banner.className = 'dash-verdict dash-verdict-pass';
            banner.appendChild(el('span', null, title + ': SKIP'));
            banner.appendChild(el('span', 'verdict-counts',
                'Select at least one check, gate, or KPI band.'));
        } else {
            paintVerdictInner(banner, title, tallyCheckEntries(entriesForVerdictCard(w)));
        }
        w.appendChild(banner);
    }

    async function renderVerdict(widget) {
        const title = widget.title || 'Verdict';
        const w = widgetShell(widget, widget.title || 'Overall acceptance');
        stampVerdictCard(w, title, null);
        return w;
    }

    async function renderRollup(widget) {
        const title = widget.title || 'Rollup';
        const w = widgetShell(widget, title);
        w.classList.add('dash-rollup-card');
        const ids = Array.isArray(widget.widgets) ? widget.widgets.filter(Boolean) : [];
        const origin = widget.includeScope && widget.includeScope.origin;
        if (ids.length) {
            stampVerdictCard(w, title, { ids: ids });
        } else if (origin) {
            stampVerdictCard(w, title, { include: origin });
        } else {
            stampVerdictCard(w, title, { unconfigured: true });
        }
        return w;
    }

    function kpiDropIndex(from, target, after) {
        let to = after ? target + 1 : target;
        if (from < to) {
            to -= 1;
        }
        return to;
    }

    function reorderKpiItems(widget, from, target, after) {
        const items = widget && widget.items;
        if (!items || from < 0 || from >= items.length || target < 0 || target >= items.length) {
            return;
        }
        const to = kpiDropIndex(from, target, after);
        if (to === from) {
            return;
        }
        const moved = items.splice(from, 1)[0];
        items.splice(to, 0, moved);
        if (layoutDraft) {
            payload.widgets = layoutDraft.widgets;
        }
        markLayoutDirty();
        rerenderKeepingCache();
    }

    function bindKpiItemReorder(node, widget, index) {
        if (!node || !isEditing()) {
            return;
        }
        let handle = node.querySelector(':scope > .dash-edit-handle');
        if (!handle) {
            handle = el('span', 'dash-edit-handle codicon codicon-gripper');
            handle.setAttribute('draggable', 'true');
            node.insertBefore(handle, node.firstChild);
        }
        handle.title = 'Drag to reorder within the band';
        handle.setAttribute('data-kpi-drag', '1');
        node.setAttribute('data-kpi-index', String(index));
        handle.addEventListener('dragstart', function (ev) {
            dragKpiFrom = index;
            dragFromIndex = -1;
            dragInProgress = true;
            if (ev.dataTransfer) {
                ev.dataTransfer.setData('text/plain', 'kpi-item:' + index);
                ev.dataTransfer.effectAllowed = 'move';
            }
            ev.stopPropagation();
        });
        handle.addEventListener('dragend', function () {
            dragInProgress = false;
            dragKpiFrom = -1;
            clearDropMarks();
        });
        node.addEventListener('dragover', function (ev) {
            if (!isEditing() || dragKpiFrom < 0) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            const box = node.getBoundingClientRect();
            const before = ev.clientX < box.left + box.width / 2;
            node.classList.toggle('dash-drop-before', before);
            node.classList.toggle('dash-drop-after', !before);
        });
        node.addEventListener('drop', function (ev) {
            if (dragKpiFrom < 0) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            const from = dragKpiFrom;
            const box = node.getBoundingClientRect();
            const after = ev.clientX >= box.left + box.width / 2;
            dragInProgress = false;
            dragKpiFrom = -1;
            clearDropMarks();
            reorderKpiItems(widget, from, index, after);
        });
    }

    async function renderKpis(widget, ctx, table) {
        const w = widgetShell(widget, widget.title || null);
        w.classList.add('dash-kpis');
        const items = widget.items || [];
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (!item) {
                continue;
            }
            let node;
            if (item.type === 'check') {
                node = await renderCheck(item, ctx, table, false, {
                    id: widget.id || '',
                    includeScope: widget.includeScope
                });
            } else {
                node = await renderStat(item, ctx, table);
            }
            bindKpiItemReorder(node, widget, i);
            w.appendChild(node);
        }
        return w;
    }

    function isLimitLike(v) {
        return v && typeof v === 'object' && !Array.isArray(v) &&
            (typeof v.min === 'number' || typeof v.max === 'number');
    }

    function isTimingLike(v) {
        return v && typeof v === 'object' && !Array.isArray(v) && typeof v.column === 'string' && (
            v.enter !== undefined || v.holdMin != null || v.holdMax != null ||
            v.warnHoldMin != null || (Array.isArray(v.sequence) && v.sequence.length) ||
            v.from !== undefined
        );
    }

    function isWhenLike(v) {
        return v && typeof v === 'object' && !Array.isArray(v) &&
            v.window && typeof v.window === 'object' &&
            v.measure && typeof v.measure === 'object';
    }

    function formatLimitDetail(gate, limit, format) {
        const parts = [];
        const fmt = v => (Number.isFinite(v) ? formatValue(v, format) : 'n/a');
        if (limit.min != null || limit.warnMin != null) {
            parts.push('min=' + fmt(gate.seriesMin));
        }
        if (limit.max != null || limit.warnMax != null) {
            parts.push('max=' + fmt(gate.seriesMax));
        }
        return parts.length ? parts.join(', ') : gate.detail;
    }

    function evalLimitGateLocal(limit, series) {
        // Mirrors src/dashboard.ts evalLimitGate for the webview (no TS import).
        let seriesMin = Infinity;
        let seriesMax = -Infinity;
        let count = 0;
        for (let i = 0; i < series.length; i++) {
            const n = toNum(series[i]);
            if (!Number.isFinite(n)) {
                continue;
            }
            count++;
            if (n < seriesMin) {
                seriesMin = n;
            }
            if (n > seriesMax) {
                seriesMax = n;
            }
        }
        if (count === 0) {
            seriesMin = NaN;
            seriesMax = NaN;
        }
        const minOk = limit.min == null || (Number.isFinite(seriesMin) && seriesMin >= limit.min);
        const maxOk = limit.max == null || (Number.isFinite(seriesMax) && seriesMax <= limit.max);
        let status = minOk && maxOk ? 'pass' : 'fail';
        if (status === 'pass') {
            const warnMinOk = limit.warnMin == null ||
                (Number.isFinite(seriesMin) && seriesMin >= limit.warnMin);
            const warnMaxOk = limit.warnMax == null ||
                (Number.isFinite(seriesMax) && seriesMax <= limit.warnMax);
            if (!warnMinOk || !warnMaxOk) {
                status = 'warn';
            }
        }
        return {
            status: status,
            passed: status === 'pass',
            seriesMin: seriesMin,
            seriesMax: seriesMax,
            detail: formatLimitDetail(
                { seriesMin: seriesMin, seriesMax: seriesMax, detail: '' },
                limit,
                undefined
            )
        };
    }

    function firstFiniteXLocal(xSeries, len) {
        if (xSeries) {
            for (let i = 0; i < len; i++) {
                const n = toNum(xSeries[i]);
                if (Number.isFinite(n)) {
                    return n;
                }
            }
        }
        // Match host evalTimingGate: fall back to index origin (0) when X is missing.
        return 0;
    }

    /** Align with host toNumericSeries: missing X → row indices. */
    function xSeriesOrIndex(xSeries, len) {
        if (xSeries && xSeries.length) {
            return xSeries;
        }
        const out = [];
        for (let i = 0; i < len; i++) {
            out.push(i);
        }
        return out;
    }

    function worseStatus(a, b) {
        const rank = { pass: 0, warn: 1, fail: 2 };
        return (rank[b] || 0) > (rank[a] || 0) ? b : a;
    }

    function evalTimingGateLocal(spec, xSeries, ySeries) {
        // Mirrors src/dashboard.ts evalTimingGate; series math via VSPlotterAnalysis.
        const y = ySeries || [];
        const xEff = xSeriesOrIndex(xSeries, y.length);
        const x0 = firstFiniteXLocal(xEff, y.length);
        let status = 'pass';
        const parts = [];

        if (spec.enter !== undefined && (spec.within != null || spec.warnWithin != null)) {
            const t = A.timeWhen(xEff, y, v => v === spec.enter);
            if (t == null) {
                status = worseStatus(status, 'fail');
                parts.push('enter ' + String(spec.enter) + ': missing');
            } else {
                const elapsed = t - x0;
                parts.push('enter@' + elapsed);
                if (spec.within != null && elapsed > spec.within) {
                    status = worseStatus(status, 'fail');
                } else if (spec.warnWithin != null && elapsed > spec.warnWithin) {
                    status = worseStatus(status, 'warn');
                }
            }
        }

        const holdValue = spec.hold !== undefined ? spec.hold : spec.enter;
        if (holdValue !== undefined &&
            (spec.holdMin != null || spec.holdMax != null || spec.warnHoldMin != null)) {
            const dwell = A.maxDwell(xEff, y, holdValue);
            parts.push('hold(' + String(holdValue) + ')=' + dwell);
            if (spec.holdMin != null && dwell < spec.holdMin) {
                status = worseStatus(status, 'fail');
            } else if (spec.warnHoldMin != null && dwell < spec.warnHoldMin) {
                status = worseStatus(status, 'warn');
            }
            if (spec.holdMax != null && dwell > spec.holdMax) {
                status = worseStatus(status, 'fail');
            }
        }

        if (Array.isArray(spec.sequence) && spec.sequence.length) {
            const ok = A.matchesSequence(y, spec.sequence);
            parts.push(ok ? 'sequence ok' : 'sequence miss');
            if (!ok) {
                status = worseStatus(status, 'fail');
            }
        }

        if (spec.from !== undefined && spec.to !== undefined &&
            (spec.gapMax != null || spec.warnGapMax != null)) {
            const gap = A.timeUntil(xEff, y, spec.from, spec.to);
            if (gap == null) {
                status = worseStatus(status, 'fail');
                parts.push('gap ' + String(spec.from) + '→' + String(spec.to) + ': n/a');
            } else {
                parts.push('gap=' + gap);
                if (spec.gapMax != null && gap > spec.gapMax) {
                    status = worseStatus(status, 'fail');
                } else if (spec.warnGapMax != null && gap > spec.warnGapMax) {
                    status = worseStatus(status, 'warn');
                }
            }
        }

        return {
            status: status,
            passed: status === 'pass',
            detail: parts.length ? parts.join('; ') : (spec.label || 'timing')
        };
    }

    async function evalWhenGateLocal(spec, contextFile) {
        // Loads both sources via getTable; core mask/agg mirrors src/dashboard.ts.
        const winFile = resolveFile(spec.window.source, contextFile);
        const measFile = resolveFile(spec.measure.source, contextFile);
        if (!winFile) {
            throw new Error('when.window.source unresolved: ' + spec.window.source);
        }
        if (!measFile) {
            throw new Error('when.measure.source unresolved: ' + spec.measure.source);
        }
        const winTable = await getTable(winFile);
        const measTable = await getTable(measFile);
        const winXName = spec.window.x || payload.x;
        const measXName = spec.measure.x || payload.x;
        const winX = winXName && winTable.cols[winXName]
            ? winTable.cols[winXName].map(toNum)
            : null;
        const measX = measXName && measTable.cols[measXName]
            ? measTable.cols[measXName].map(toNum)
            : null;
        const winY = winTable.cols[spec.window.column] || [];
        const measY = measTable.cols[spec.measure.column] || [];
        const wins = A.regions(winX, winY, v => v === spec.window.equals);
        if (!wins.length) {
            return {
                status: 'fail',
                detail: 'no windows where ' + spec.window.column + '=' + String(spec.window.equals)
            };
        }
        const masked = [];
        for (let i = 0; i < measY.length; i++) {
            const xv = measX ? toNum(measX[i]) : i;
            if (!Number.isFinite(xv)) {
                continue;
            }
            let inWin = false;
            for (const r of wins) {
                const lo = r.x;
                const hi = r.xEnd != null ? r.xEnd : r.x;
                if (xv >= lo && xv <= hi) {
                    inWin = true;
                    break;
                }
            }
            if (!inWin) {
                continue;
            }
            const n = toNum(measY[i]);
            if (Number.isFinite(n)) {
                masked.push(n);
            }
        }
        if (!masked.length) {
            return {
                status: 'fail',
                detail: 'no measure samples in ' + wins.length + ' window(s)'
            };
        }
        let value;
        if (spec.measure.agg === 'min') {
            value = A.min(masked);
        } else if (spec.measure.agg === 'mean') {
            value = A.mean(masked);
        } else {
            value = A.max(masked);
        }
        let status = 'pass';
        if ((spec.measure.min != null && !(value >= spec.measure.min)) ||
            (spec.measure.max != null && !(value <= spec.measure.max))) {
            status = 'fail';
        } else if (
            (spec.measure.warnMin != null && !(value >= spec.measure.warnMin)) ||
            (spec.measure.warnMax != null && !(value <= spec.measure.warnMax))
        ) {
            status = 'warn';
        }
        return {
            status: status,
            detail: spec.measure.agg + '=' + value +
                ' (' + masked.length + ' samples, ' + wins.length + ' window(s))'
        };
    }

    async function evalCheckLocal(widget, ctx) {
        const out = { state: 'fail', detail: null };
        // Resolve `{{params.name}}` string bounds against the current parameter values.
        const resolvedLimits = widget.limits && !Array.isArray(widget.limits)
            ? interpolateLimitParams(widget.limits)
            : widget.limits;
        const hasCustomDetail = !!(
            (typeof widget.detail === 'string' && widget.detail)
            || (typeof widget.detailPass === 'string' && widget.detailPass)
            || (typeof widget.detailFail === 'string' && widget.detailFail)
            || (typeof widget.detailWarn === 'string' && widget.detailWarn)
        );
        try {
            if (widget.when && isWhenLike(widget.when)) {
                const gate = await evalWhenGateLocal(widget.when, ctx && ctx.file && ctx.file.path);
                out.state = gate.status;
                if (!hasCustomDetail) {
                    out.detail = gate.detail;
                }
            } else if (widget.timing && isTimingLike(widget.timing)) {
                const colName = widget.timing.column;
                if (!colName || !ctx) {
                    out.state = 'err';
                    out.detail = 'timing.column required';
                } else {
                    const defaultXName = payload.x;
                    const xSeries = defaultXName && ctx.col(defaultXName)
                        ? ctx.col(defaultXName).map(toNum)
                        : null;
                    const gate = evalTimingGateLocal(widget.timing, xSeries, ctx.col(colName));
                    out.state = gate.status;
                    if (!hasCustomDetail) {
                        out.detail = gate.detail;
                    }
                }
            } else if (resolvedLimits && isLimitLike(resolvedLimits)) {
                const colName = resolvedLimits.column;
                if (!colName || !ctx) {
                    out.state = 'err';
                    out.detail = 'limits.column required';
                } else {
                    const gate = evalLimitGateLocal(resolvedLimits, ctx.col(colName));
                    out.state = gate.status;
                    if (!hasCustomDetail) {
                        out.detail = formatLimitDetail(gate, resolvedLimits, widget.format);
                    }
                }
            } else {
                const raw = await evalExprMaybeHost(widget.value, ctx, ctx && ctx._table);
                const preview = previewValueOf(raw);
                const v = preview ? preview.value : raw;
                if (preview) {
                    out.preview = true;
                    out.previewRows = preview.previewRows;
                    out.totalRows = preview.totalRows;
                }
                if (v === 'pass' || v === 'warn' || v === 'fail') {
                    out.state = v;
                } else if (v) {
                    out.state = 'pass';
                } else {
                    out.state = widget.severity === 'warn' ? 'warn' : 'fail';
                }
            }
        } catch (e) {
            out.state = 'err';
            out.detail = 'err: ' + e.message;
        }
        // Prefer state-specific detail (opt-in); fall back to shared `detail` (legacy).
        let detailExpr = null;
        if (out.state === 'pass' && typeof widget.detailPass === 'string' && widget.detailPass) {
            detailExpr = widget.detailPass;
        } else if (out.state === 'fail' && typeof widget.detailFail === 'string' && widget.detailFail) {
            detailExpr = widget.detailFail;
        } else if (out.state === 'warn' && typeof widget.detailWarn === 'string' && widget.detailWarn) {
            detailExpr = widget.detailWarn;
        } else if (typeof widget.detail === 'string' && widget.detail) {
            detailExpr = widget.detail;
        }
        if (detailExpr) {
            try {
                out.detail = formatValue(evalExpr(detailExpr, ctx), widget.format);
            } catch (e) {
                out.detail = 'err: ' + e.message;
            }
        }
        return out;
    }

    async function evalCheck(widget, ctx, opts) {
        opts = opts || {};
        const table = ctx && ctx._table;
        const file = (ctx && ctx.file && ctx.file.path) || (table && table.file);
        const pre = !opts.full && lookupPrecomputedCheck(file, widget);
        if (pre && pre.fullFile) {
            return { state: pre.state, detail: pre.detail, fullFile: true };
        }
        if (
            table &&
            table.truncated &&
            typeof request === 'function' &&
            !isCliOfflineMode()
        ) {
            try {
                const host = await request('evalCheck', {
                    file: file,
                    widget: {
                        type: widget.type,
                        label: widget.label,
                        value: widget.value,
                        limits: widget.limits,
                        timing: widget.timing,
                        when: widget.when,
                        severity: widget.severity,
                        format: widget.format,
                        source: widget.source
                    },
                    dashboardX: payload.x,
                    params: paramValues,
                    full: !!opts.full
                });
                if (host && host.fullFile) {
                    return { state: host.state, detail: host.detail, fullFile: true };
                }
                if (opts.full) {
                    const local = await evalCheckLocal(widget, ctx);
                    return Object.assign(local, {
                        preview: true,
                        previewRows: table.rowCount,
                        totalRows: table.totalRows,
                        fullError: 'Full-file evaluation did not finish'
                    });
                }
                if (host && host.preview) {
                    const local = await evalCheckLocal(widget, ctx);
                    return Object.assign(local, {
                        preview: true,
                        previewRows: host.previewRows != null ? host.previewRows : table.rowCount,
                        totalRows: host.totalRows != null ? host.totalRows : table.totalRows
                    });
                }
            } catch (e) {
                if (opts.full) {
                    const local = await evalCheckLocal(widget, ctx);
                    return Object.assign(local, {
                        preview: true,
                        previewRows: table.rowCount,
                        totalRows: table.totalRows,
                        fullError: e.message
                    });
                }
            }
        }
        const local = await evalCheckLocal(widget, ctx);
        if (table && table.truncated && table.totalRows > table.rowCount && !local.fullFile) {
            return Object.assign(local, {
                preview: local.preview !== false,
                previewRows: local.previewRows != null ? local.previewRows : table.rowCount,
                totalRows: local.totalRows != null ? local.totalRows : table.totalRows,
                cliStatic: isCliOfflineMode()
            });
        }
        return local;
    }

    function attrNum(node, name) {
        const a = node.getAttribute(name);
        if (a == null || a === '') {
            return undefined;
        }
        const n = Number(a);
        return Number.isFinite(n) ? n : undefined;
    }

    function attrScalar(node, name) {
        const a = node.getAttribute(name);
        if (a == null || a === '') {
            return undefined;
        }
        const n = Number(a);
        if (Number.isFinite(n) && String(n) === a.trim()) {
            return n;
        }
        return a;
    }

    /** True when an attribute value is a `{{params.name}}` reference (resolved at eval time). */
    function isParamBoundRef(v) {
        return typeof v === 'string' && /^\s*\{\{\s*params\.[\w-]+\s*\}\}\s*$/.test(v);
    }

    function limitsFromNode(node) {
        const col = node.getAttribute('limits-column');
        const minAttr = node.getAttribute('limits-min');
        const maxAttr = node.getAttribute('limits-max');
        const warnMinAttr = node.getAttribute('limits-warn-min');
        const warnMaxAttr = node.getAttribute('limits-warn-max');
        const label = node.getAttribute('limits-label') || undefined;
        if ((minAttr == null || minAttr === '') && (maxAttr == null || maxAttr === '')) {
            return undefined;
        }
        const limits = {};
        if (col) {
            limits.column = col;
        }
        // Bounds accept literal numbers or `{{params.name}}` references
        // (kept as strings and resolved against paramValues at eval/draw time).
        const setBound = (key, raw) => {
            if (raw == null || raw === '') {
                return;
            }
            if (isParamBoundRef(raw)) {
                limits[key] = raw;
                return;
            }
            const n = Number(raw);
            if (Number.isFinite(n)) {
                limits[key] = n;
            }
        };
        setBound('min', minAttr);
        setBound('max', maxAttr);
        setBound('warnMin', warnMinAttr);
        setBound('warnMax', warnMaxAttr);
        if (label) {
            limits.label = label;
        }
        if (limits.min == null && limits.max == null) {
            return undefined;
        }
        return limits;
    }

    function timingFromNode(node) {
        const column = node.getAttribute('timing-column');
        if (!column) {
            return undefined;
        }
        const timing = { column: column };
        const enter = attrScalar(node, 'timing-enter');
        if (enter !== undefined) {
            timing.enter = enter;
        }
        const within = attrNum(node, 'timing-within');
        if (within !== undefined) {
            timing.within = within;
        }
        const warnWithin = attrNum(node, 'timing-warn-within');
        if (warnWithin !== undefined) {
            timing.warnWithin = warnWithin;
        }
        const hold = attrScalar(node, 'timing-hold');
        if (hold !== undefined) {
            timing.hold = hold;
        }
        const holdMin = attrNum(node, 'timing-hold-min');
        if (holdMin !== undefined) {
            timing.holdMin = holdMin;
        }
        const holdMax = attrNum(node, 'timing-hold-max');
        if (holdMax !== undefined) {
            timing.holdMax = holdMax;
        }
        const warnHoldMin = attrNum(node, 'timing-warn-hold-min');
        if (warnHoldMin !== undefined) {
            timing.warnHoldMin = warnHoldMin;
        }
        const seqAttr = node.getAttribute('timing-sequence');
        if (seqAttr != null && seqAttr !== '') {
            timing.sequence = seqAttr.split(',').map(s => {
                const t = s.trim();
                const n = Number(t);
                return Number.isFinite(n) && String(n) === t ? n : t;
            }).filter(s => s !== '');
        }
        const from = attrScalar(node, 'timing-from');
        if (from !== undefined) {
            timing.from = from;
        }
        const to = attrScalar(node, 'timing-to');
        if (to !== undefined) {
            timing.to = to;
        }
        const gapMax = attrNum(node, 'timing-gap-max');
        if (gapMax !== undefined) {
            timing.gapMax = gapMax;
        }
        const warnGapMax = attrNum(node, 'timing-warn-gap-max');
        if (warnGapMax !== undefined) {
            timing.warnGapMax = warnGapMax;
        }
        // Mirror host validation: need at least one constraint.
        const hasEnter = timing.enter !== undefined &&
            (timing.within != null || timing.warnWithin != null);
        const holdValue = timing.hold !== undefined ? timing.hold : timing.enter;
        const hasHold = holdValue !== undefined &&
            (timing.holdMin != null || timing.holdMax != null || timing.warnHoldMin != null);
        const hasSeq = Array.isArray(timing.sequence) && timing.sequence.length > 0;
        const hasGap = timing.from !== undefined && timing.to !== undefined &&
            (timing.gapMax != null || timing.warnGapMax != null);
        if (!hasEnter && !hasHold && !hasSeq && !hasGap) {
            return undefined;
        }
        return timing;
    }

    function whenFromNode(node) {
        const wSrc = node.getAttribute('when-window-source');
        const wCol = node.getAttribute('when-window-column');
        const wEq = node.getAttribute('when-window-equals');
        const mSrc = node.getAttribute('when-measure-source');
        const mCol = node.getAttribute('when-measure-column');
        const agg = node.getAttribute('when-measure-agg') || 'max';
        if (!wSrc || !wCol || wEq == null || wEq === '' || !mSrc || !mCol) {
            return undefined;
        }
        const measure = { source: mSrc, column: mCol, agg: agg };
        const min = attrNum(node, 'when-measure-min');
        if (min !== undefined) {
            measure.min = min;
        }
        const max = attrNum(node, 'when-measure-max');
        if (max !== undefined) {
            measure.max = max;
        }
        const warnMin = attrNum(node, 'when-measure-warn-min');
        if (warnMin !== undefined) {
            measure.warnMin = warnMin;
        }
        const warnMax = attrNum(node, 'when-measure-warn-max');
        if (warnMax !== undefined) {
            measure.warnMax = warnMax;
        }
        if (measure.min == null && measure.max == null) {
            return undefined;
        }
        const eqNum = Number(wEq);
        const equals = Number.isFinite(eqNum) && String(eqNum) === wEq.trim() ? eqNum : wEq;
        return {
            window: { source: wSrc, column: wCol, equals: equals },
            measure: measure
        };
    }

    function checkBadgeLabel(state) {
        if (state === 'pass') {
            return 'PASS';
        }
        if (state === 'warn') {
            return 'WARN';
        }
        if (state === 'err') {
            return 'ERROR';
        }
        return 'FAIL';
    }

    function paintCheckCard(w, card, badge, detailEl, rollupEntry, res) {
        w.classList.remove('check-pass', 'check-warn', 'check-fail', 'check-err');
        w.classList.add('check-' + res.state);
        badge.className = 'check-badge badge-' + res.state;
        badge.textContent = checkBadgeLabel(res.state);
        if (detailEl) {
            if (res.detail != null) {
                detailEl.textContent = res.detail;
                detailEl.style.display = '';
            } else {
                detailEl.style.display = 'none';
            }
        }
        if (rollupEntry) {
            rollupEntry.state = res.state;
        }
    }

    async function renderCheck(widget, ctx, table, nested, owner) {
        const w = widgetShell(widget, null, { nested: !!nested });
        const res = await evalCheck(widget, ctx);
        const scope = (owner && owner.includeScope) || widget.includeScope || null;
        const rollupEntry = {
            label: widget.label,
            state: res.state,
            ownerId: (owner && owner.id) || widget.id || '',
            includeOrigin: scope && scope.origin ? scope.origin : '',
            includeAncestors: scope && Array.isArray(scope.ancestors) ? scope.ancestors : []
        };
        checkRollup.push(rollupEntry);
        w.classList.add('check-' + res.state);

        // Optional link to a related plot: explicit widget.link, else auto-detect a plot
        // whose Y series include the check's gated column.
        let linkTarget = null;
        if (widget.link) {
            linkTarget = slugify(widget.link);
        } else {
            const gateCol = checkGateColumn(widget);
            if (gateCol) {
                linkTarget = findPlotWidgetIdForColumn(gateCol);
            }
        }
        if (linkTarget && !nested) {
            const actions = el('div', 'widget-actions');
            const btn = el('button', 'link-btn');
            btn.type = 'button';
            btn.title = 'Scroll to the related plot';
            btn.appendChild(el('span', 'codicon codicon-graph-line'));
            btn.appendChild(document.createTextNode('Show on plot'));
            btn.addEventListener('click', () => scrollToWidget(linkTarget));
            actions.appendChild(btn);
            w.appendChild(actions);
        }

        const card = el('div', 'check-card');
        const head = el('div', 'check-head');
        head.appendChild(el('div', 'check-label', widget.label));
        const badge = el('span', 'check-badge badge-' + res.state, checkBadgeLabel(res.state));
        head.appendChild(badge);
        card.appendChild(head);
        const detailEl = el('div', 'check-detail', res.detail != null ? res.detail : '');
        if (res.detail == null) {
            detailEl.style.display = 'none';
        }
        card.appendChild(detailEl);
        if (res.preview) {
            const note = el('div', 'check-preview-note');
            note.appendChild(document.createTextNode(previewNoteText(res.previewRows, res.totalRows) + ' '));
            if (res.cliStatic || isCliOfflineMode()) {
                note.appendChild(document.createTextNode('Full evaluation is available in VS Code.'));
            } else {
                let done = false;
                const runFull = async () => {
                    if (done) {
                        return;
                    }
                    const next = await evalCheck(widget, ctx, { full: true });
                    if (!next.fullFile) {
                        let err = note.querySelector('.dash-error');
                        if (!err) {
                            err = el('div', 'dash-error');
                            note.appendChild(err);
                        }
                        err.textContent = next.fullError || 'Full-file evaluation failed. The preview result is unchanged.';
                        return;
                    }
                    done = true;
                    paintCheckCard(w, card, badge, detailEl, rollupEntry, next);
                    if (note.parentNode) {
                        note.parentNode.removeChild(note);
                    }
                    updateVerdictBanner();
                };
                previewEvalActions.push(runFull);
                const btn = el('button', 'link-btn', 'Evaluate on full file');
                btn.type = 'button';
                btn.addEventListener('click', () => {
                    const label = widget.label || 'this check';
                    const ok = window.confirm(
                        'Evaluate “' + label + '” on the full file? This can exhaust memory in the extension host.'
                    );
                    if (!ok) {
                        return;
                    }
                    btn.disabled = true;
                    runFull().then(() => {
                        if (!done) {
                            btn.disabled = false;
                        }
                    });
                });
                note.appendChild(btn);
            }
            if (res.fullError) {
                note.appendChild(el('div', 'dash-error', res.fullError));
            }
            card.appendChild(note);
        }
        w.appendChild(card);
        return w;
    }

    function renderEventsTable(events, columnPrefs) {
        const scroll = el('div', 'events-scroll');
        const table = el('table', 'dash-table');
        const thead = el('thead');
        const isTransition = events.length > 0 && events[0] && events[0].kind === 'transition';
        let cols;
        if (Array.isArray(columnPrefs) && columnPrefs.length) {
            cols = columnPrefs.slice();
        } else if (isTransition) {
            cols = ['#', 'x', 'from', 'to'];
        } else {
            // Single-detector tables (where / pulses / peaks / …) repeat the same
            // kind on every row — omit it unless kinds actually differ.
            let uniformKind = true;
            const k0 = events[0] && events[0].kind;
            for (let i = 1; i < events.length; i++) {
                if ((events[i] && events[i].kind) !== k0) {
                    uniformKind = false;
                    break;
                }
            }
            cols = uniformKind ? ['#', 'x', 'y'] : ['#', 'x', 'kind', 'y'];
        }
        const htr = el('tr');
        for (const c of cols) {
            htr.appendChild(el('th', null, c));
        }
        thead.appendChild(htr);
        table.appendChild(thead);
        const tbody = el('tbody');
        events.forEach((ev, i) => {
            const tr = el('tr');
            for (const c of cols) {
                let cell = '';
                if (c === '#') {
                    cell = String(i + 1);
                } else if (c === 'x') {
                    cell = formatValue(ev.x);
                } else if (c === 'y') {
                    cell = formatValue(ev.y);
                } else if (c === 'kind') {
                    cell = ev.kind || '';
                } else if (c === 'from') {
                    cell = String(ev.from);
                } else if (c === 'to') {
                    cell = String(ev.to);
                } else if (ev && ev[c] != null) {
                    cell = formatValue(ev[c]);
                }
                tr.appendChild(el('td', null, cell));
            }
            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        scroll.appendChild(table);
        return scroll;
    }

    async function renderEvents(widget, ctx, table) {
        const w = widgetShell(widget, widget.title);
        try {
            const rawEvents = await evalExprMaybeHost(widget.value, ctx, table);
            const eventPreview = previewValueOf(rawEvents);
            const evs = (eventPreview ? eventPreview.value : rawEvents) || [];
            if (eventPreview) {
                w.appendChild(el('div', 'check-preview-note', previewNoteText(eventPreview.previewRows, eventPreview.totalRows)));
            }
            if (!Array.isArray(evs)) {
                w.appendChild(el('div', 'dash-error', 'events expression did not return an array'));
            } else if (evs.length === 0) {
                w.appendChild(el('div', 'stat-label', 'No events'));
            } else {
                w.appendChild(renderEventsTable(evs, widget.columns));
            }
        } catch (e) {
            w.appendChild(el('div', 'dash-error', 'err: ' + e.message));
        }
        return w;
    }

    // Decoration plugins (annotations / sigma bands / reference lines / limit corridors)
    // live in plot-decor.js so interactive HTML exports can rebuild them offline.
    const PlotDecor = window.VSPlotterPlotDecor;

    function computeLimitOverlays(widget, ctx, aggregate) {
        if (!widget.limits) {
            return { overlays: [], failEvents: [] };
        }
        const cfgs = Array.isArray(widget.limits) ? widget.limits : [widget.limits];
        const overlays = [];
        const failEvents = [];
        for (const rawCfg of cfgs) {
            // Resolve `{{params.name}}` string bounds so param-driven corridors track the toolbar.
            const cfg = interpolateLimitParams(rawCfg);
            if (!cfg || (cfg.min == null && cfg.max == null)) {
                continue;
            }
            const min = Number.isFinite(cfg.min) ? cfg.min : undefined;
            const max = Number.isFinite(cfg.max) ? cfg.max : undefined;
            const warnMin = Number.isFinite(cfg.warnMin) ? cfg.warnMin : undefined;
            const warnMax = Number.isFinite(cfg.warnMax) ? cfg.warnMax : undefined;
            if (min == null && max == null) {
                continue;
            }
            const colName = cfg.column || (Array.isArray(widget.y) ? widget.y[0] : widget.y);
            let status = 'pass';
            if (ctx && colName) {
                const gate = evalLimitGateLocal({
                    min: min, max: max, warnMin: warnMin, warnMax: warnMax
                }, ctx.col(colName));
                status = gate.status;
                // Fail-interval bands only on hard fail (not warn-only).
                if (!aggregate && status === 'fail') {
                    const vals = ctx.col(colName);
                    const outOfSpec = (v) => {
                        const n = toNum(v);
                        if (!Number.isFinite(n)) {
                            return false;
                        }
                        if (min != null && n < min) {
                            return true;
                        }
                        if (max != null && n > max) {
                            return true;
                        }
                        return false;
                    };
                    // ctx.regions binds the widget/dashboard X (same as annotations helpers).
                    const regions = (ctx.regions ? ctx.regions(vals, outOfSpec) : []) || [];
                    for (const ev of regions) {
                        failEvents.push({
                            index: ev.index,
                            x: ev.x,
                            endIndex: ev.endIndex,
                            xEnd: ev.xEnd,
                            width: ev.width,
                            kind: 'limit-fail',
                            color: 'rgba(241,76,76,0.16)'
                        });
                    }
                }
            }
            overlays.push({
                min: min,
                max: max,
                warnMin: warnMin,
                warnMax: warnMax,
                label: cfg.label || undefined,
                scale: cfg.scale || 'numeric',
                status: status,
                passed: status === 'pass'
            });
        }
        return { overlays: overlays, failEvents: failEvents };
    }

    function buildUplotOpts(resolved, width, annotations, bands, refLines, limitOverlays) {
        const opts = JSON.parse(JSON.stringify(resolved.opts || {}));
        opts.width = width;
        if (!opts.height) {
            opts.height = 280;
        }
        // The widget shell renders its own title, so drop uPlot's built-in title
        // to avoid a duplicated (and sometimes clipped) header above the chart.
        delete opts.title;
        if (isEditing()) {
            opts.cursor = Object.assign({}, opts.cursor || {}, {
                show: false,
                drag: { setScale: false, x: false, y: false }
            });
            opts.select = Object.assign({}, opts.select || {}, { show: false });
        }
        // CLI PDF capture: pin axis ink at mount time. Post-hoc stroke mutation +
        // uPlot.redraw() clears series paths in headless Chromium; set colors here.
        try {
            const pdfOpts = window.__VSPLOTTER_PDF_OPTS__;
            if (pdfOpts && pdfOpts.pdf && Array.isArray(opts.axes)) {
                const darkPdf = pdfOpts.theme === 'dark';
                const ink = darkPdf ? '#ffffff' : '#222222';
                const grid = darkPdf ? '#b0b0b0' : '#cccccc';
                // Bold + slightly larger ticks: thin 12px white anti-aliases to muddy gray in PDF.
                const font = darkPdf ? 'bold 15px Arial' : '12px Arial';
                for (let ai = 0; ai < opts.axes.length; ai++) {
                    const ax = opts.axes[ai];
                    if (!ax || typeof ax !== 'object') {
                        continue;
                    }
                    ax.stroke = ink;
                    ax.font = font;
                    if (!ax.ticks || typeof ax.ticks !== 'object') {
                        ax.ticks = {};
                    }
                    ax.ticks.stroke = ink;
                    ax.ticks.font = font;
                    if (!ax.grid || typeof ax.grid !== 'object') {
                        ax.grid = {};
                    }
                    ax.grid.stroke = grid;
                }
            }
        } catch (_) { /* ignore */ }
        if (resolved.enumAxisConfigs && Array.isArray(opts.axes)) {
            const enumTickLabel = (cfg, v) => {
                if (v == null || v === undefined) {
                    return '';
                }
                const num = typeof v === 'number' ? v : Number(v);
                if (!Number.isFinite(num)) {
                    return '';
                }
                if (cfg && cfg.valueLabels) {
                    const key = String(Math.trunc(num));
                    if (Object.prototype.hasOwnProperty.call(cfg.valueLabels, key)) {
                        return cfg.valueLabels[key];
                    }
                    return cfg.defaultLabel != null ? cfg.defaultLabel : key;
                }
                const labels = cfg && cfg.labels;
                if (!labels) {
                    return String(v);
                }
                const i = Math.round(num);
                return labels[i] != null ? labels[i] : v;
            };
            const enumMapKnownCodes = (cfg) => {
                if (!cfg || !cfg.valueLabels) {
                    return [];
                }
                const codes = [];
                for (const k of Object.keys(cfg.valueLabels)) {
                    const n = Number(k);
                    if (Number.isFinite(n)) {
                        codes.push(Math.trunc(n));
                    }
                }
                codes.sort((a, b) => a - b);
                return codes;
            };
            const denseEnumSplits = (cfg) => {
                const labels = (cfg && cfg.labels) || [];
                const n = labels.length;
                return function (_u, _axisIdx, scaleMin, scaleMax) {
                    const out = [];
                    for (let i = 0; i < n; i++) {
                        if (i >= scaleMin - 1e-9 && i <= scaleMax + 1e-9) {
                            out.push(i);
                        }
                    }
                    return out;
                };
            };
            for (const cfg of resolved.enumAxisConfigs) {
                for (const ax of opts.axes) {
                    if (ax && (ax.scale === cfg.axisName || (ax.scale === 'y' && opts.axes.length === 2))) {
                        if (ax.scale === cfg.axisName || (resolved.enumAxisConfigs.length === 1 && ax.scale === 'y')) {
                            ax.values = (u, splits) => splits.map(v => enumTickLabel(cfg, v));
                            if (cfg.valueLabels) {
                                const known = enumMapKnownCodes(cfg);
                                if (known.length > 0) {
                                    ax.splits = function (_u, _axisIdx, scaleMin, scaleMax) {
                                        return known.filter(function (v) {
                                            return v >= scaleMin - 1e-9 && v <= scaleMax + 1e-9;
                                        });
                                    };
                                }
                            } else if (cfg.labels && cfg.labels.length > 0) {
                                ax.splits = denseEnumSplits(cfg);
                            }
                            if (cfg.range && opts.scales) {
                                const sk = ax.scale || cfg.axisName;
                                if (!opts.scales[sk]) {
                                    opts.scales[sk] = {};
                                }
                                opts.scales[sk].range = cfg.range;
                            }
                        }
                    }
                }
                if (Array.isArray(opts.series) && (cfg.labels || cfg.valueLabels)) {
                    const showIndex = !payload || payload.enumLegendShowIndex !== false;
                    const valueFmt = (u, v, si, idx) => {
                        if (idx == null) {
                            return '--';
                        }
                        if (v == null || v === undefined) {
                            return '';
                        }
                        const label = enumTickLabel(cfg, v);
                        if (label == null || label === '') {
                            return String(v);
                        }
                        const i = Math.round(Number(v));
                        if (showIndex) {
                            return label + ' (' + i + ')';
                        }
                        return label;
                    };
                    for (let i = 1; i < opts.series.length; i++) {
                        const s = opts.series[i];
                        if (s && typeof s === 'object' && (s.scale === cfg.axisName || s.scale === 'y')) {
                            s.value = valueFmt;
                        }
                    }
                }
            }
        }
        if (PlotDecor && typeof PlotDecor.buildDecorPlugins === 'function') {
            opts.plugins = PlotDecor.buildDecorPlugins({
                overlays: limitOverlays,
                annotations: annotations,
                bands: bands,
                refLines: refLines
            });
        } else {
            opts.plugins = [];
        }
        if (window.VSPlotterAxisFormat && typeof window.VSPlotterAxisFormat.applyNumericAxisFormatters === 'function') {
            window.VSPlotterAxisFormat.applyNumericAxisFormatters(opts);
        }
        if (window.VSPlotterScaleRange && typeof window.VSPlotterScaleRange.installZoomableHomeRanges === 'function') {
            window.VSPlotterScaleRange.installZoomableHomeRanges(opts);
        }
        return opts;
    }

    function schedulePlotBuild(entry) {
        if (!entry) {
            return;
        }
        entry._resizePending = true;
        if (plotResizeFrame) {
            return;
        }
        plotResizeFrame = requestAnimationFrame(function () {
            plotResizeFrame = 0;
            for (let i = 0; i < plotCharts.length; i++) {
                const e = plotCharts[i];
                if (!e || !e._resizePending) {
                    continue;
                }
                e._resizePending = false;
                if (typeof e.build === 'function') {
                    try {
                        e.build();
                    } catch (_) { /* ignore */ }
                }
            }
        });
    }

    function mountUplot(host, resolvedLike, data, annotations, bands, refLines, limitOverlays, syncCtx) {
        let chart = null;
        let observer = null;
        // `opts` / `decor` are kept for interactive export: uPlot instances do not
        // expose their construction options, so they must be captured at mount time.
        const entry = {
            host: host,
            chart: null,
            observer: null,
            opts: null,
            decor: {
                overlays: limitOverlays || [],
                annotations: annotations || [],
                bands: bands || [],
                refLines: refLines || []
            }
        };
        const build = () => {
            if (!host.isConnected) {
                return;
            }
            const rect = host.getBoundingClientRect();
            // Prefer the laid-out host width (critical for horizontal/grid subplot panels).
            // Only fall back to 220 when the host has not been measured yet.
            const hostW = Math.floor(rect.width || host.clientWidth || 0);
            // Identical host width means this observation is noise (selection chrome,
            // scrollbar). Do not setSize — that redraws every series.
            if (chart && entry._lastHostW === hostW) {
                return;
            }
            entry._lastHostW = hostW;
            let measured = hostW;
            // Detached→live swaps can first layout a host at ~90px inside a wider card.
            // Expand to the card in that case. A card that is itself narrow (span 1 in
            // the editor) must keep that width — do not substitute the window.
            if (measured < 200) {
                const widget = host.closest('.dash-widget');
                const root = document.getElementById('dashboard-root');
                const widgetW = widget ? Math.floor(widget.getBoundingClientRect().width) : 0;
                const rootW = root ? Math.floor(root.getBoundingClientRect().width) : 0;
                const winW = Math.floor(
                    (typeof window !== 'undefined' && window.innerWidth) ||
                    (document.documentElement && document.documentElement.clientWidth) ||
                    0
                );
                let refW = 0;
                if (widgetW > measured + 24) {
                    refW = widgetW;
                } else if (widgetW < 80 && rootW < 80 && winW > 200) {
                    refW = winW - 24;
                }
                if (refW > measured + 20) {
                    const wrap = host.parentElement;
                    let peers = 1;
                    if (wrap && wrap.classList.contains('dash-subplots')) {
                        peers = Math.max(1, wrap.querySelectorAll(':scope > .dash-plot').length);
                        if (wrap.classList.contains('dash-subplots-grid')) {
                            peers = Math.ceil(Math.sqrt(peers));
                        }
                    }
                    measured = Math.max(measured, Math.floor(refW / peers) - 8);
                }
            }
            const width = Math.max(80, (measured > 0 ? measured : 220) - 2);
            if (chart) {
                if (Math.abs(chart.width - width) > 1) {
                    chart.setSize({ width: width, height: chart.height });
                }
                return;
            }
            const opts = buildUplotOpts(resolvedLike, width, annotations, bands, refLines, limitOverlays);
            entry.opts = opts;
            if (syncCtx && syncCtx.key) {
                opts.cursor = Object.assign({}, opts.cursor || {}, {
                    sync: {
                        key: syncCtx.key,
                        setSeries: true
                    }
                });
                const peers = syncCtx.peers;
                if (peers) {
                    const prevHooks = opts.hooks || {};
                    const prevSetScale = prevHooks.setScale
                        ? (Array.isArray(prevHooks.setScale) ? prevHooks.setScale.slice() : [prevHooks.setScale])
                        : [];
                    prevSetScale.push((u, key) => {
                        if (key !== 'x') {
                            return;
                        }
                        for (let i = 0; i < peers.length; i++) {
                            const other = peers[i];
                            if (other && other !== u && other.setScale) {
                                other.setScale('x', { min: u.scales.x.min, max: u.scales.x.max });
                            }
                        }
                    });
                    opts.hooks = Object.assign({}, prevHooks, { setScale: prevSetScale });
                }
            }
            if (resolvedLike && resolvedLike.hostViewportDecimate && resolvedLike.lazyFile && !resolvedLike._lazyVp) {
                resolvedLike._lazyVp = true;
                resolvedLike._lazyCharts = [];
                const prevHooks = opts.hooks || {};
                const hooks = prevHooks.setScale
                    ? (Array.isArray(prevHooks.setScale) ? prevHooks.setScale.slice() : [prevHooks.setScale])
                    : [];
                hooks.push(function (u, key) {
                    if (key !== 'x') {
                        return;
                    }
                    const xmin = u.scales.x.min;
                    const xmax = u.scales.x.max;
                    if (!Number.isFinite(xmin) || !Number.isFinite(xmax)) {
                        return;
                    }
                    if (resolvedLike._lazyTimer) {
                        clearTimeout(resolvedLike._lazyTimer);
                    }
                    resolvedLike._lazyTimer = setTimeout(function () {
                        const seq = (resolvedLike._lazySeq = (resolvedLike._lazySeq || 0) + 1);
                        request('plotViewport', {
                            file: resolvedLike.lazyFile,
                            widget: resolvedLike.lazyWidget,
                            xmin: xmin,
                            xmax: xmax,
                            seriesDir: resolvedLike.seriesDir
                        }).then(function (res) {
                            const charts = resolvedLike._lazyCharts || [];
                            // A slower answer for an older zoom must not overwrite a newer one.
                            if (!res || seq !== resolvedLike._lazySeq) {
                                return;
                            }
                            let parts = res.subplots;
                            if ((!parts || !parts.length) && charts.length > 1 && res.data
                                && Array.isArray(resolvedLike.subplots) && resolvedLike.lazyWidget) {
                                // `vsplotter serve` answers [x, ...y]; split it into the panels here.
                                const lw = resolvedLike.lazyWidget;
                                const ys = [].concat(lw.y || []).filter(function (y) { return y && y !== lw.x; });
                                const split = resolvedLike.subplots.map(function (sp) {
                                    const cols = (sp && sp.yColumns) || [];
                                    const series = cols.map(function (n) {
                                        const i = ys.indexOf(n);
                                        return i >= 0 ? res.data[i + 1] : undefined;
                                    });
                                    return series.every(Boolean) && cols.length ? { data: [res.data[0]].concat(series) } : null;
                                });
                                parts = split.every(Boolean) ? split : null;
                            }
                            if (parts && parts.length && charts.length === parts.length) {
                                res = Object.assign({}, res, { subplots: parts });
                                for (let i = 0; i < charts.length; i++) {
                                    if (charts[i] && res.subplots[i] && res.subplots[i].data) {
                                        charts[i].setData(res.subplots[i].data, false);
                                        if (typeof charts[i].redraw === 'function') {
                                            charts[i].redraw();
                                        }
                                    }
                                }
                            } else if (charts.length === 1 && res.data) {
                                charts[0].setData(res.data, false);
                                if (typeof charts[0].redraw === 'function') {
                                    charts[0].redraw();
                                }
                            }
                        }).catch(function () { /* static page keeps the envelope */ });
                    }, 150);
                });
                opts.hooks = Object.assign({}, prevHooks, { setScale: hooks });
            }
            try {
                // eslint-disable-next-line no-undef
                chart = new uPlot(opts, data, host);
                if (resolvedLike && resolvedLike.hostViewportDecimate && resolvedLike._lazyCharts) {
                    resolvedLike._lazyCharts.push(chart);
                }
                entry.chart = chart;
                try {
                    host._vsUPlot = chart;
                } catch (_) { /* ignore */ }
                if (syncCtx && syncCtx.peers) {
                    syncCtx.peers.push(chart);
                }
            } catch (e) {
                host.appendChild(el('div', 'dash-error', 'plot error: ' + e.message));
            }
        };
        // Build after layout so we measure the real (post-grid) width, then track resizes.
        // Staged (detached) hosts no-op here; flushDeferredMounts runs build post-swap.
        entry.build = build;
        requestAnimationFrame(build);
        if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(function () { schedulePlotBuild(entry); });
            observer.observe(host);
            entry.observer = observer;
        }
        plotCharts.push(entry);
    }

    /**
     * Resolve subplot arrangement for dashboard panels.
     * Prefer RPC `subplotLayout`; fall back to settings.subplots (IDE payloads).
     * Always normalize — unknown values must not produce a dead CSS class (which
     * stacks panels like vertical via `.dash-plot { width:100% }`).
     */
    function resolveDashSubplotLayout(resolved) {
        const raw =
            (resolved && resolved.subplotLayout) ||
            (resolved && resolved.settings && resolved.settings.subplots) ||
            'vertical';
        const layout = String(raw).toLowerCase().trim();
        if (layout === 'horizontal' || layout === 'grid' || layout === 'vertical' || layout === 'none') {
            return layout;
        }
        return 'vertical';
    }

    function renderPlotInto(w, resolved, annotations, bands, refLines, limitOverlays, fullX) {
        const subplots = resolved.subplots;
        if (subplots && subplots.length) {
            // Match chart.html createSubplots: honor subplotLayout (vertical | horizontal | grid).
            const layout = resolveDashSubplotLayout(resolved);
            const wrap = el('div', 'dash-subplots dash-subplots-' + layout);
            // Inline flex so horizontal/grid still arrange if stylesheet rules are missing
            // (without them, `.dash-plot { width:100% }` stacks every panel = always-vertical).
            if (layout === 'horizontal') {
                wrap.style.display = 'flex';
                wrap.style.flexDirection = 'row';
                wrap.style.flexWrap = 'nowrap';
                wrap.style.gap = '4px';
                wrap.style.width = '100%';
            } else if (layout === 'grid') {
                wrap.style.display = 'flex';
                wrap.style.flexDirection = 'row';
                wrap.style.flexWrap = 'wrap';
                wrap.style.gap = '4px';
                wrap.style.width = '100%';
                wrap.style.alignItems = 'flex-start';
            } else {
                wrap.style.display = 'flex';
                wrap.style.flexDirection = 'column';
                wrap.style.gap = '4px';
                wrap.style.width = '100%';
            }
            w.appendChild(wrap);

            // eslint-disable-next-line no-undef
            const sync = typeof uPlot !== 'undefined' && uPlot.sync
                ? uPlot.sync('dash-subplots-' + (++dashSyncSeq))
                : null;
            const syncCtx = sync ? { key: sync.key, peers: [] } : null;

            const n = subplots.length;
            let cols = 1;
            if (layout === 'horizontal') {
                cols = n;
            } else if (layout === 'grid') {
                cols = Math.ceil(Math.sqrt(n));
            }
            const baseH = (resolved.opts && resolved.opts.height) || 280;
            // Dashboards grow with content (unlike the fixed chart webview viewport), so keep
            // a readable per-panel height instead of dividing a shared fixed height by N.
            const panelHeight = layout === 'grid' ? Math.max(180, Math.floor(baseH * 0.9)) : baseH;
            const gapPx = 4;

            for (let i = 0; i < n; i++) {
                const sp = subplots[i];
                const host = el('div', 'dash-plot');
                if (layout === 'horizontal') {
                    // Grow into the widget width — do NOT use flex-basis % of an indefinite
                    // parent (detached mount / empty dashboard) or uPlot min-content locks
                    // panels at ~90px forever.
                    host.style.flex = '1 1 0';
                    host.style.minWidth = '0';
                    host.style.width = 'auto';
                    host.style.boxSizing = 'border-box';
                } else if (layout === 'grid') {
                    host.style.flex = '1 1 calc(' + (100 / cols) + '% - ' + gapPx + 'px)';
                    host.style.maxWidth = 'calc(' + (100 / cols) + '% - ' + gapPx + 'px)';
                    host.style.minWidth = '0';
                    host.style.boxSizing = 'border-box';
                } else {
                    host.style.width = '100%';
                }
                // Drop null width/height from CLI createPlotInfo stubs so measured size wins.
                const spOpts = Object.assign({}, sp.opts || {});
                if (spOpts.width == null) {
                    delete spOpts.width;
                }
                if (spOpts.height == null) {
                    delete spOpts.height;
                }
                const opts = Object.assign({}, spOpts, { height: panelHeight });
                wrap.appendChild(host);
                mountUplot(
                    host,
                    { opts: opts, enumAxisConfigs: sp.enumAxisConfigs },
                    sp.data,
                    annotations,
                    alignDecorBands(bands, sp.data && sp.data[0], fullX),
                    refLines,
                    limitOverlays,
                    syncCtx
                );
            }
        } else {
            const host = el('div', 'dash-plot');
            w.appendChild(host);
            mountUplot(host, resolved, resolved.data, annotations, alignDecorBands(bands, resolved.data && resolved.data[0], fullX), refLines, limitOverlays, null);
        }
    }

    async function renderPlot(widget, ctx, files, aggregate, opts) {
        const nested = !!(opts && opts.nested);
        const w = widgetShell(widget, nested ? null : (widget.title || null), { nested: nested });
        try {
            let resolved;
            const xTable = (!aggregate && ctx && ctx.file && tableCache[ctx.file.path])
                || (files && files[0] && tableCache[files[0]])
                || null;
            const plotWidget = sanitizePlotWidget(widget, xTable);
            if (aggregate) {
                resolved = await request('overlayPlot', { files: files, widget: plotWidget });
            } else {
                resolved = await request('plot', { file: ctx.file.path, widget: plotWidget });
            }
            // If the host omitted subplotLayout but the widget declared one, keep layout
            // (CLI caches / older RPC). Missing layout otherwise defaults to vertical.
            if (
                resolved &&
                resolved.subplots &&
                resolved.subplots.length &&
                !resolved.subplotLayout &&
                plotWidget.subplots &&
                plotWidget.subplots !== 'none'
            ) {
                resolved.subplotLayout = plotWidget.subplots;
            }
            if (resolved && resolved.hostViewportDecimate) {
                resolved.lazyWidget = plotWidget;
            }
            let annotations = [];
            let annotationError = null;
            if (widget.annotations) {
                if (typeof widget.annotations === 'string' && ctx) {
                    try {
                        annotations = evalExpr(widget.annotations, ctx) || [];
                    } catch (e) {
                        annotations = [];
                        annotationError = e && e.message ? e.message : String(e);
                    }
                } else if (Array.isArray(widget.annotations)) {
                    annotations = widget.annotations;
                }
            }
            if (!Array.isArray(annotations)) {
                annotations = [];
            }
            const bands = computeSigmaBands(widget, ctx, aggregate);
            const xName = effectivePlotX(widget, xTable);
            const fullX = (ctx && xName) ? ctx.col(xName).map(toNum) : null;
            const refLines = computeReferenceLines(widget, ctx, aggregate);
            const limitInfo = computeLimitOverlays(widget, ctx, aggregate);
            if (limitInfo.failEvents.length) {
                annotations = annotations.concat(limitInfo.failEvents);
            }
            renderPlotInto(w, resolved, annotations, bands, refLines, limitInfo.overlays, fullX);
            if (annotationError) {
                w.appendChild(el('div', 'dash-error', 'annotation error: ' + annotationError));
            }
            if (resolved && Array.isArray(resolved.rangeWarnings)) {
                for (let wi = 0; wi < resolved.rangeWarnings.length; wi++) {
                    w.appendChild(el('div', 'dash-error', resolved.rangeWarnings[wi]));
                }
            }
        } catch (e) {
            w.appendChild(el('div', 'dash-error', 'plot error: ' + e.message));
        }
        return w;
    }

    function computeSigmaBands(widget, ctx, aggregate) {
        if (!widget.sigmaBounds || !ctx || aggregate) {
            return [];
        }
        const cfgs = Array.isArray(widget.sigmaBounds) ? widget.sigmaBounds : [widget.sigmaBounds];
        const bands = [];
        for (const cfg of cfgs) {
            const colName = cfg.column || (Array.isArray(widget.y) ? widget.y[0] : widget.y);
            if (!colName) {
                continue;
            }
            const vals = ctx.col(colName).map(toNum);
            const stats = A.sigmaWindowStats ? A.sigmaWindowStats(vals, cfg.window) : { kind: 'global', mean: A.mean(vals), std: A.std(vals) };
            const k = cfg.k != null ? cfg.k : 2;
            const scale = cfg.scale || 'numeric';
            const mode = cfg.mode === 'series' ? 'series' : 'control';
            if (stats.kind === 'rolling') {
                let any = false;
                for (let i = 0; i < stats.std.length; i++) {
                    if (typeof stats.std[i] === 'number' && Number.isFinite(stats.std[i])) {
                        any = true;
                        break;
                    }
                }
                if (!any) {
                    continue;
                }
                if (mode === 'series') {
                    const half = stats.std.map(function (s) {
                        return typeof s === 'number' && Number.isFinite(s) ? k * s : null;
                    });
                    bands.push({ mode: 'series', values: vals, half: half, k: k, scale: scale });
                    continue;
                }
                const center = stats.mean;
                const lower = [];
                const upper = [];
                for (let i = 0; i < stats.mean.length; i++) {
                    const m = stats.mean[i];
                    const s = stats.std[i];
                    if (typeof m === 'number' && Number.isFinite(m) && typeof s === 'number' && Number.isFinite(s)) {
                        lower.push(m - k * s);
                        upper.push(m + k * s);
                    } else {
                        lower.push(null);
                        upper.push(null);
                    }
                }
                bands.push({ mode: 'control', center: center, lower: lower, upper: upper, k: k, scale: scale });
                continue;
            }
            const s = stats.std;
            if (!Number.isFinite(s)) {
                continue;
            }
            if (mode === 'series') {
                bands.push({ mode: 'series', values: vals, half: k * s, k: k, scale: scale });
                continue;
            }
            const m = stats.mean;
            if (!Number.isFinite(m)) {
                continue;
            }
            bands.push({
                mode: 'control',
                center: m,
                lower: m - k * s,
                upper: m + k * s,
                k: k,
                scale: scale
            });
        }
        return bands;
    }

    function mapDrawnXToFullIndex(fullX, drawnX) {
        const idx = [];
        let j = 0;
        for (let i = 0; i < drawnX.length; i++) {
            const t = drawnX[i];
            if (typeof t !== 'number' || !Number.isFinite(t)) {
                idx.push(-1);
                continue;
            }
            while (j < fullX.length) {
                const v = fullX[j];
                if (typeof v === 'number' && Number.isFinite(v) && v >= t) {
                    break;
                }
                j++;
            }
            if (j < fullX.length && fullX[j] === t) {
                idx.push(j);
                continue;
            }
            let best = -1;
            let bestD = Infinity;
            for (let k = 0; k < fullX.length; k++) {
                const v = fullX[k];
                if (typeof v !== 'number' || !Number.isFinite(v)) {
                    continue;
                }
                const d = Math.abs(v - t);
                if (d < bestD) {
                    bestD = d;
                    best = k;
                }
            }
            idx.push(best);
        }
        return idx;
    }

    function projectBandArrays(band, indices) {
        if (!band) {
            return band;
        }
        const next = Object.assign({}, band);
        const pick = function (arr) {
            if (!Array.isArray(arr)) {
                return arr;
            }
            return indices.map(function (i) {
                return i >= 0 && i < arr.length ? arr[i] : null;
            });
        };
        if (Array.isArray(band.values)) {
            next.values = pick(band.values);
        }
        if (Array.isArray(band.half)) {
            next.half = pick(band.half);
        }
        if (Array.isArray(band.center)) {
            next.center = pick(band.center);
        }
        if (Array.isArray(band.lower)) {
            next.lower = pick(band.lower);
        }
        if (Array.isArray(band.upper)) {
            next.upper = pick(band.upper);
        }
        return next;
    }

    function alignDecorBands(bands, drawnX, fullX) {
        if (!bands || !bands.length || !drawnX || !fullX) {
            return bands;
        }
        const n = drawnX.length;
        if (!n) {
            return bands;
        }
        const needs = bands.some(function (b) {
            if (!b) {
                return false;
            }
            if (b.mode === 'series' && b.values && b.values.length !== n) {
                return true;
            }
            if (Array.isArray(b.half) && b.half.length !== n) {
                return true;
            }
            if (Array.isArray(b.center) && b.center.length !== n) {
                return true;
            }
            return false;
        });
        if (!needs) {
            return bands;
        }
        const indices = mapDrawnXToFullIndex(fullX, drawnX);
        return bands.map(function (b) {
            return projectBandArrays(b, indices);
        });
    }

    const REFLINE_STATS = { min: A.min, max: A.max, mean: A.mean, median: A.median };

    function computeReferenceLines(widget, ctx, aggregate) {
        if (!widget.referenceLines || !ctx || aggregate) {
            return [];
        }
        const cfgs = Array.isArray(widget.referenceLines) ? widget.referenceLines : [widget.referenceLines];
        const lines = [];
        for (const cfg of cfgs) {
            if (!cfg) {
                continue;
            }
            let value = cfg.value;
            if (!Number.isFinite(value)) {
                const colName = cfg.column || (Array.isArray(widget.y) ? widget.y[0] : widget.y);
                if (!colName) {
                    continue;
                }
                const statName = cfg.stat && REFLINE_STATS[cfg.stat] ? cfg.stat : 'max';
                const reducer = REFLINE_STATS[statName];
                value = reducer(ctx.col(colName).map(toNum));
            }
            if (!Number.isFinite(value)) {
                continue;
            }
            lines.push({
                value: value,
                label: cfg.label || undefined,
                color: cfg.color || undefined,
                scale: cfg.scale || 'numeric'
            });
        }
        return lines;
    }

    function sanitizePlotWidget(widget, table) {
        return {
            // Prefer widget.x; else dashboard x only if present on this file (CLI parity).
            x: effectivePlotX(widget, table),
            y: widget.y,
            opts: widget.opts,
            subplots: widget.subplots,
            subplotGroups: widget.subplotGroups,
            plotComputedColumns: widget.plotComputedColumns,
            plotComputedColumnPrefix: widget.plotComputedColumnPrefix,
            overlayAlignMode: widget.overlayAlignMode,
            xColumnType: widget.xColumnType,
            datetimeTimezone: widget.datetimeTimezone
        };
    }

    function compileColumnDefs(gridInfo) {
        let defs = gridInfo.gridOptions && gridInfo.gridOptions.columnDefs;
        if (!defs || !defs.length) {
            defs = (gridInfo.data.headers || []).map(h => ({ field: h, headerName: h }));
        }
        const vis = gridInfo.userOptions && gridInfo.userOptions.visibleColumns;
        const visSet = vis && vis.length ? new Set(vis) : null;
        return defs.map(orig => {
            // Do not force sortable/filter/resizable — defaultColDef and per-column
            // settings from the host / widget win (same as standalone grids).
            const c = Object.assign({}, orig);
            if (typeof c.valueGetter === 'string') {
                const src = c.valueGetter;
                try {
                    // eslint-disable-next-line no-new-func
                    const inner = new Function('params', 'return ' + src);
                    c.valueGetter = function safeGridValueGetter(params) {
                        if (!params || params.data == null) {
                            return null;
                        }
                        return inner(params);
                    };
                } catch (e) {
                    delete c.valueGetter;
                }
            }
            if (c.cellClassRules) {
                c.cellClassRules = buildCellClassRules(c.cellClassRules);
            }
            if (visSet && c.field) {
                c.hide = !visSet.has(c.field);
            }
            return c;
        });
    }

    /**
     * Compile string cellClassRules (VSPlotter expr language: `value` + `params`)
     * into AG Grid predicate functions. Mirrors media/plot-standalone.js.
     */
    function buildCellClassRules(rulesObj) {
        if (!rulesObj || typeof rulesObj === 'function') {
            return rulesObj;
        }
        const result = {};
        const entries = Object.entries(rulesObj);
        for (let i = 0; i < entries.length; i++) {
            const className = entries[i][0];
            const expr = entries[i][1];
            if (typeof expr === 'function') {
                result[className] = expr;
                continue;
            }
            let compiledFn = null;
            if (typeof expr === 'string') {
                try {
                    // eslint-disable-next-line no-new-func
                    compiledFn = new Function('params', 'value', 'return ' + expr);
                } catch (e) {
                    compiledFn = null;
                }
            }
            result[className] = (function (fn) {
                return function (params) {
                    if (!fn) {
                        return false;
                    }
                    try {
                        return !!fn(params, params.value);
                    } catch (e) {
                        return false;
                    }
                };
            })(compiledFn);
        }
        return result;
    }

    /** True when every rule value is a string (JSON-serializable for HTML export). */
    function isStringCellClassRules(rules) {
        if (!rules || typeof rules !== 'object' || typeof rules === 'function') {
            return false;
        }
        const vals = Object.values(rules);
        if (!vals.length) {
            return false;
        }
        for (let i = 0; i < vals.length; i++) {
            if (typeof vals[i] !== 'string') {
                return false;
            }
        }
        return true;
    }

    /** Snapshot string cellClassRules per field (+ defaultColDef) for HTML export tables. */
    function extractExportCellClassRules(gridInfo) {
        const columnClassRules = {};
        const defs = gridInfo.gridOptions && gridInfo.gridOptions.columnDefs;
        if (defs && defs.length) {
            for (let i = 0; i < defs.length; i++) {
                const d = defs[i];
                if (d && d.field && isStringCellClassRules(d.cellClassRules)) {
                    columnClassRules[d.field] = Object.assign({}, d.cellClassRules);
                }
            }
        }
        const defRules =
            gridInfo.gridOptions &&
            gridInfo.gridOptions.defaultColDef &&
            gridInfo.gridOptions.defaultColDef.cellClassRules;
        const defaultClassRules = isStringCellClassRules(defRules)
            ? Object.assign({}, defRules)
            : undefined;
        return { columnClassRules: columnClassRules, defaultClassRules: defaultClassRules };
    }

    function stylesObjectToCss(styles) {
        if (!styles || typeof styles !== 'object') {
            return '';
        }
        return Object.keys(styles).map(function (className) {
            const styleObj = styles[className] || {};
            const rules = Object.keys(styleObj).map(function (k) {
                return toKebabCase(k) + ': ' + styleObj[k] + ';';
            }).join(' ');
            return '.' + className + ' { ' + rules + ' }';
        }).join('\n');
    }

    /** Class names that match cellClassRules for one cell (same language as AG Grid). */
    function evalCellClassNames(value, row, field, columnClassRules, defaultClassRules) {
        const rules =
            (columnClassRules && field && columnClassRules[field]) ||
            defaultClassRules ||
            null;
        if (!rules) {
            return '';
        }
        const compiled = buildCellClassRules(rules);
        const params = { value: value, data: row, colDef: { field: field } };
        const classes = [];
        const entries = Object.entries(compiled);
        for (let i = 0; i < entries.length; i++) {
            const className = entries[i][0];
            const pred = entries[i][1];
            if (typeof pred === 'function') {
                try {
                    if (pred(params)) {
                        classes.push(className);
                    }
                } catch (_) { /* ignore */ }
            }
        }
        return classes.join(' ');
    }

    function toKebabCase(str) {
        return String(str).replace(/([a-z])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase();
    }

    /** Inject userOptions.styles as CSS (same contract as plot-standalone grids). */
    function injectGridUserStyles(styles) {
        if (!styles || typeof styles !== 'object') {
            return;
        }
        const id = 'vsplotter-dash-grid-styles';
        let styleTag = document.getElementById(id);
        if (!styleTag) {
            styleTag = document.createElement('style');
            styleTag.id = id;
            document.head.appendChild(styleTag);
        }
        styleTag.textContent = stylesObjectToCss(styles);
    }

    // Match media/plot-standalone.js DEFAULT_USER_GRID_OPTIONS / src DEFAULT_GRID_OPTIONS.
    // Used only as a fallback when the host omits a key; host-resolved settings (and widget
    // gridOptions) always win via Object.assign below — do not treat these as dashboard overrides.
    const DASH_GRID_DEFAULTS = {
        defaultColDef: {
            width: 125,
            sortable: false,
            resizable: true,
            filter: true,
            editable: false
        },
        domLayout: 'normal',
        enableCellTextSelection: false,
        rowBuffer: 20,
        pagination: false,
        paginationPageSize: 100000,
        suppressAnimationFrame: true,
        suppressColumnMoveAnimation: true,
        suppressCellFocus: true,
        suppressColumnVirtualisation: false,
        suppressRowTransform: true,
        suppressRowVirtualisation: false
    };

    function fetchDashGridChunks(lazy, startRow, endRow) {
        const chunkSize = lazy.chunkSize || lazy.blockSize || 5000;
        const base = lazy.chunkBase;
        if (!lazy._cache) {
            lazy._cache = new Map();
        }
        const first = Math.floor(startRow / chunkSize);
        const last = Math.floor(Math.max(startRow, endRow - 1) / chunkSize);
        const jobs = [];
        for (let c = first; c <= last; c++) {
            if (lazy._cache.has(c)) {
                jobs.push(Promise.resolve(lazy._cache.get(c)));
            } else {
                const name = String(c).padStart(4, '0') + '.json';
                jobs.push(
                    fetch(base + name).then(function (res) {
                        if (!res.ok) {
                            throw new Error('chunk ' + name);
                        }
                        return res.json();
                    }).then(function (rows) {
                        lazy._cache.set(c, rows);
                        return rows;
                    })
                );
            }
        }
        return Promise.all(jobs).then(function (parts) {
            const out = [];
            for (let c = first; c <= last; c++) {
                const rows = parts[c - first] || [];
                const baseRow = c * chunkSize;
                for (let i = 0; i < rows.length; i++) {
                    const abs = baseRow + i;
                    if (abs >= startRow && abs < endRow) {
                        out.push(rows[i]);
                    }
                }
            }
            return out;
        });
    }

    function renderGrid(widget, gridInfo) {
        const title = widget.title || null;
        const w = widgetShell(widget, title);
        if (gridInfo && gridInfo.lazyGrid && gridInfo.lazyGrid.enabled && gridInfo.lazyGrid.totalRows != null) {
            const note = el('div', 'dash-truncate-note');
            note.textContent = Number(gridInfo.lazyGrid.totalRows).toLocaleString() +
                ' rows · scrolling loads blocks from the file';
            note.style.cssText =
                'font-size:12px;opacity:0.85;padding:4px 8px;margin:0 0 4px;' +
                'border-left:3px solid var(--vscode-editorInfo-foreground,#3794ff);';
            w.appendChild(note);
        } else if (gridInfo && gridInfo.truncated && gridInfo.totalRows != null) {
            const note = el('div', 'dash-truncate-note');
            note.textContent =
                `Showing first ${(gridInfo.rowCount != null ? gridInfo.rowCount : (gridInfo.data && gridInfo.data.rowData ? gridInfo.data.rowData.length : 0)).toLocaleString()} ` +
                `of ${Number(gridInfo.totalRows).toLocaleString()} rows ` +
                (gridInfo.staticChunksHint
                    ? '(open this folder with vsplotter serve to scroll every row)'
                    : '(vsplotter.dashboard.maxTableRows)');
            note.style.cssText =
                'font-size:12px;opacity:0.85;padding:4px 8px;margin:0 0 4px;' +
                'border-left:3px solid var(--vscode-editorWarning-foreground,#cca700);';
            w.appendChild(note);
        }
        const host = el('div', 'dash-grid-host ag-theme-alpine-dark');
        w.appendChild(host);
        const fromHost = gridInfo.gridOptions || {};
        const headers = (gridInfo.data && gridInfo.data.headers) || [];
        const rowData = (gridInfo.data && gridInfo.data.rowData) || [];
        const userOpts = gridInfo.userOptions || {};
        const vis = userOpts.visibleColumns;
        const exportHeaders = vis && vis.length ? vis.slice() : headers.slice();
        const ruleSnap = extractExportCellClassRules(gridInfo);
        const styles = userOpts.styles;
        const columnFilters =
            userOpts.columnFilters && typeof userOpts.columnFilters === 'object'
                ? userOpts.columnFilters
                : null;
        host._vsExportGrid = {
            headers: exportHeaders,
            rows: rowData,
            columnClassRules: ruleSnap.columnClassRules,
            defaultClassRules: ruleSnap.defaultClassRules,
            styles: styles && typeof styles === 'object' ? styles : undefined,
            columnFilters: columnFilters || undefined
        };
        injectGridUserStyles(styles);
        const defaultColDef = Object.assign(
            {},
            DASH_GRID_DEFAULTS.defaultColDef,
            fromHost.defaultColDef || {}
        );
        if (defaultColDef.cellClassRules) {
            defaultColDef.cellClassRules = buildCellClassRules(defaultColDef.cellClassRules);
        }
        // Ensure column filters can run when a filter model is configured.
        if (columnFilters && Object.keys(columnFilters).length > 0 && defaultColDef.filter === false) {
            defaultColDef.filter = true;
        }
        const prevOnGridReady = fromHost.onGridReady;
        const lazyGrid = gridInfo.lazyGrid && gridInfo.lazyGrid.enabled ? gridInfo.lazyGrid : null;
        const options = Object.assign({}, DASH_GRID_DEFAULTS, fromHost, {
            columnDefs: compileColumnDefs(gridInfo),
            rowData: lazyGrid ? undefined : rowData,
            defaultColDef: defaultColDef,
            onGridReady: function (params) {
                if (typeof prevOnGridReady === 'function') {
                    try {
                        prevOnGridReady(params);
                    } catch (_) { /* ignore author handler errors */ }
                }
                if (columnFilters && Object.keys(columnFilters).length > 0 && params && params.api) {
                    try {
                        params.api.setFilterModel(columnFilters);
                    } catch (e) {
                        console.warn('Dashboard grid columnFilters failed:', e);
                    }
                }
            }
        });
        if (lazyGrid) {
            const blockSize = Math.max(10, lazyGrid.blockSize || lazyGrid.chunkSize || 100);
            options.rowModelType = 'infinite';
            options.cacheBlockSize = blockSize;
            options.datasource = {
                getRows: function (params) {
                    const start = params.startRow || 0;
                    const end = params.endRow || start;
                    const done = function (rows) {
                        try {
                            params.successCallback(rows || [], lazyGrid.totalRows);
                        } catch (e) {
                            params.failCallback();
                        }
                    };
                    if (lazyGrid.chunkBase) {
                        fetchDashGridChunks(lazyGrid, start, end).then(done).catch(function () {
                            params.failCallback();
                        });
                        return;
                    }
                    request('gridRows', {
                        file: lazyGrid.file || gridInfo.filename,
                        startRow: start,
                        endRow: end
                    }).then(function (res) {
                        done(res && res.rows);
                    }).catch(function () {
                        params.failCallback();
                    });
                }
            };
            // The block datasource reads file order; it cannot sort or filter.
            if (options.defaultColDef) {
                options.defaultColDef.filter = false;
                options.defaultColDef.sortable = false;
            }
            (options.columnDefs || []).forEach(function (cd) {
                if (cd && typeof cd === 'object') {
                    cd.sortable = false;
                    cd.filter = false;
                }
            });
        }
        const tracked = { host: host, api: null, timer: null, options: options };
        gridInstances.push(tracked);
        scheduleGridInit(tracked);
        return w;
    }

    // ---- layout -------------------------------------------------------------
    function makeLayoutContainer() {
        const layout = payload.layout || 'grid';
        const container = el('div', 'dash-' + layout + '-layout');
        if (layout === 'grid') {
            container.style.setProperty('--dash-cols', String(payload.columns || 2));
        }
        return container;
    }

    async function renderWidgetsForFile(table, generation, progress) {
        const container = makeLayoutContainer();
        await appendWidgetsToContainer(container, activeWidgets(), table, {
            generation: generation,
            progress: progress,
            stampEditIndex: isEditing()
        });
        return container;
    }

    /**
     * Render a widget list into `container` (JSON path and `<vsp-include>` islands).
     * `compare` widgets are not supported inside HTML includes — show an error stub.
     * Preserves document order: light widgets mount immediately; plot/grid insert
     * placeholders in place and fill in parallel.
     */
    async function appendWidgetsToContainer(container, widgets, table, opts) {
        const rejectCompare = opts && opts.rejectCompare;
        const generation = opts && opts.generation;
        const progress = opts && opts.progress;
        const list = widgets || [];
        const prevLayoutCols = activeLayoutColumns;
        const fromOpt = opts && opts.layoutColumns;
        const fromCss =
            container && container.style && container.style.getPropertyValue('--dash-cols');
        const parsed = Number(fromOpt != null && fromOpt !== '' ? fromOpt : fromCss);
        if (Number.isFinite(parsed) && parsed >= 1) {
            activeLayoutColumns = parsed;
        }

        try {
        async function mountOne(widget, into, listIndex) {
            if (rejectCompare && widget.type === 'compare') {
                const stub = el('div', 'dash-error');
                stub.textContent =
                    'compare widgets are not supported inside <vsp-include>';
                into.appendChild(stub);
                return;
            }
            const resolved = await tableForWidget(widget, table);
            if (resolved.error) {
                const extra = resolved.ambiguous
                    ? 'source ambiguous: ' + widget.source + ' matches ' + resolved.ambiguous.map(disambiguatedLabelFor).join(', ')
                    : null;
                into.appendChild(sourceErrorWidget(widget, resolved.error, extra));
                return;
            }
            const tbl = resolved.table;
            // Plot + events may set widget.x; look it up on *this* source table only.
            const ctx = buildCtx(tbl, widget.x);
            let node;
            if (widget.type === 'markdown') {
                node = widgetShell(widget);
                node.appendChild(tinyMarkdown(interpolate(widget.text, templateVars(tbl), true)));
            } else if (widget.type === 'stat') {
                node = await renderStat(widget, ctx, tbl);
            } else if (widget.type === 'check') {
                node = await renderCheck(widget, ctx, tbl);
            } else if (widget.type === 'events') {
                node = await renderEvents(widget, ctx, tbl);
            } else if (widget.type === 'plot') {
                node = await renderPlot(widget, ctx, [tbl.file], false);
            } else if (widget.type === 'gate') {
                node = await renderGate(widget, ctx, tbl);
            } else if (widget.type === 'verdict') {
                node = await renderVerdict(widget);
            } else if (widget.type === 'rollup') {
                node = await renderRollup(widget);
            } else if (widget.type === 'kpis') {
                node = await renderKpis(widget, ctx, tbl);
            } else if (widget.type === 'grid') {
                try {
                    const gridInfo = await request('grid', {
                        file: tbl.file,
                        widget: {
                            gridOptions: widget.gridOptions,
                            userOptions: widget.userOptions,
                            title: widget.title
                        }
                    });
                    node = renderGrid(widget, gridInfo);
                } catch (e) {
                    node = widgetShell(widget, widget.title || 'Grid');
                    node.appendChild(el('div', 'dash-error', 'grid error: ' + e.message));
                }
            } else if (widget.type === 'compare') {
                // Drawn once on the aggregate path, or once above sections.
                // per-file / composite keep an editor card so the outline has a target.
                const dashMode = (payload && payload.mode) || 'per-file';
                if (dashMode === 'aggregate' || dashMode === 'both' || dashMode === 'sections') {
                    return;
                }
                if (!isEditing()) {
                    return;
                }
                node = widgetShell(widget, widget.title || 'Compare');
                node.appendChild(el('div', 'check-detail',
                    'Compare tables render when the dashboard mode is aggregate, both, or sections.'));
            }
            if (node) {
                if (opts && opts.stampEditIndex && listIndex != null) {
                    node.setAttribute('data-edit-index', String(listIndex));
                }
                into.appendChild(node);
            }
        }

        function isHeavy(w) {
            return !!(w && (w.type === 'plot' || w.type === 'grid' || w.type === 'gate'));
        }

        let heavyTotal = 0;
        for (let i = 0; i < list.length; i++) {
            if (isHeavy(list[i])) {
                heavyTotal++;
            }
        }

        function heavyStatusText() {
            if (progress && progress.total > 0) {
                const fileBit =
                    progress.fileCount > 1
                        ? ' (file ' + progress.fileIndex + '/' + progress.fileCount + ')'
                        : '';
                return 'Rendering ' + progress.done + '/' + progress.total + ' charts/grids' + fileBit + '…';
            }
            return heavyTotal > 0 ? 'Rendering ' + heavyTotal + ' chart(s)/grid(s)…' : '';
        }

        const heavyJobs = [];
        let yieldedForHeavy = false;
        for (let i = 0; i < list.length; i++) {
            const widget = list[i];
            if (isHeavy(widget)) {
                if (!yieldedForHeavy && heavyTotal > 0) {
                    if (progress && progress.done == null) {
                        progress.done = 0;
                    }
                    setDashStatus(heavyStatusText(), generation);
                    await yieldToUi();
                    yieldedForHeavy = true;
                }
                const placeholder = widgetShell(
                    widget,
                    widget.title || (widget.type === 'plot' || widget.type === 'gate' ? 'Plot' : 'Grid')
                );
                placeholder.appendChild(el('div', 'dash-widget-pending', 'Loading…'));
                if (opts && opts.stampEditIndex) {
                    placeholder.setAttribute('data-edit-index', String(i));
                }
                container.appendChild(placeholder);
                heavyJobs.push(
                    (function (ph, w, listIndex) {
                        return async function () {
                        try {
                            // Mount into a live in-grid shell so subplot hosts inherit a
                            // definite width (detached holders measure ~0 and collapse).
                            ph.innerHTML = '';
                            await mountOne(w, ph, listIndex);
                            if (generation !== undefined && generation !== renderGeneration) {
                                return;
                            }
                            const built = ph.firstElementChild;
                            if (built && built !== ph) {
                                // mountOne appends a new widget shell inside ph — promote it.
                                ph.replaceWith(built);
                            } else if (!ph.querySelector('.dash-plot, .dash-grid-host, .dash-error, .stat-card, .check-card, .markdown-body, .events-scroll, table, .dash-gate-card, .dash-kpis, .dash-verdict')) {
                                ph.appendChild(el('div', 'dash-error', 'widget failed to render'));
                            }
                            if (progress) {
                                progress.done = (progress.done || 0) + 1;
                                setDashStatus(heavyStatusText(), generation);
                            }
                            flushDeferredMounts();
                            requestAnimationFrame(function () {
                                if (generation !== undefined && generation !== renderGeneration) {
                                    return;
                                }
                                flushDeferredMounts();
                                for (let pi = 0; pi < plotCharts.length; pi++) {
                                    const e = plotCharts[pi];
                                    if (e && e.host && e.host.isConnected && typeof e.build === 'function') {
                                        try { e.build(); } catch (_) { /* ignore */ }
                                    }
                                }
                            });
                        } catch (e) {
                            if (generation !== undefined && generation !== renderGeneration) {
                                return;
                            }
                            ph.innerHTML = '';
                            ph.appendChild(
                                el('div', 'dash-error', (w.type || 'widget') + ' error: ' + (e && e.message ? e.message : String(e)))
                            );
                        }
                        };
                    })(placeholder, widget, i)
                );
            } else {
                await mountOne(widget, container, i);
            }
        }
        if (heavyJobs.length) {
            if (payload && payload.serializeHeavyWidgets) {
                for (let hi = 0; hi < heavyJobs.length; hi++) {
                    await heavyJobs[hi]();
                }
            } else {
                await Promise.all(heavyJobs.map(function (job) { return job(); }));
            }
        }
        } finally {
            activeLayoutColumns = prevLayoutCols;
        }
    }

    async function hydrateHtmlIncludes(container, table, generation, progress) {
        const includes = payload.htmlIncludes || {};
        const nodes = Array.prototype.slice.call(container.querySelectorAll('vsp-include'));
        for (const node of nodes) {
            const errAttr = node.getAttribute('data-vsp-include-error');
            if (errAttr) {
                node.innerHTML = '';
                node.appendChild(el('div', 'dash-error', 'vsp-include: ' + errAttr));
                continue;
            }
            const id = node.getAttribute('data-vsp-include-id');
            if (!id || !includes[id]) {
                node.innerHTML = '';
                node.appendChild(
                    el('div', 'dash-error', 'vsp-include: missing resolved pack' + (id ? ' "' + id + '"' : ''))
                );
                continue;
            }
            const layout = node.getAttribute('layout') || 'grid';
            const columns = node.getAttribute('columns');
            const islandCols = Number(columns || (payload && payload.columns) || 2);
            const inner = el('div', 'dash-' + layout + '-layout vsp-include-island');
            if (layout === 'grid') {
                inner.style.setProperty(
                    '--dash-cols',
                    String(Number.isFinite(islandCols) && islandCols >= 1 ? islandCols : 2)
                );
            }
            node.innerHTML = '';
            node.appendChild(inner);
            await appendWidgetsToContainer(inner, includes[id], table, {
                rejectCompare: true,
                generation: generation,
                progress: progress,
                layoutColumns: Number.isFinite(islandCols) && islandCols >= 1 ? islandCols : 2
            });
        }
    }

    async function renderAggregateSection(generation) {
        const section = el('div', 'dash-section');
        section.appendChild(el('div', 'section-heading', 'Aggregate — ' + payload.files.length + ' files'));
        const container = makeLayoutContainer();

        // Load all tables in parallel for per-file expression evaluation.
        const files = payload.files || [];
        await loadTablesParallel(files, generation);
        if (generation !== undefined && generation !== renderGeneration) {
            return section;
        }
        const tables = {};
        for (let i = 0; i < files.length; i++) {
            if (generation !== undefined && generation !== renderGeneration) {
                return section;
            }
            tables[files[i]] = await getTable(files[i], generation);
        }
        setDashStatus('Building aggregate summary…', generation);
        await yieldToUi();
        if (generation !== undefined && generation !== renderGeneration) {
            return section;
        }

        // Preserve widget order: markdown/compare/plot/grid placeholders in place;
        // stat/check/events still collapse into a trailing summary table.
        const heavyJobs = [];
        const statWidgets = [];
        const eventWidgets = [];
        const checkWidgets = [];
        const aggWidgets = activeWidgets();
        const summaryIndexes = [];
        let heavyTotal = 0;
        for (const w of aggWidgets) {
            if (w && (w.type === 'plot' || w.type === 'grid' || w.type === 'gate')) {
                if (w.type === 'grid' && payload.mode === 'both') {
                    continue;
                }
                heavyTotal++;
            }
        }
        let yieldedForHeavy = false;

        for (let wi = 0; wi < aggWidgets.length; wi++) {
            const widget = aggWidgets[wi];
            if (widget.type === 'markdown') {
                const bound = await tableForWidget(widget, tables[payload.files[0]]);
                const node = widgetShell(widget);
                if (bound.error) {
                    node.appendChild(el('div', 'dash-error',
                        bound.ambiguous
                            ? 'source ambiguous: ' + widget.source + ' matches ' + bound.ambiguous.map(disambiguatedLabelFor).join(', ')
                            : 'source not found: ' + bound.error));
                } else {
                    const mdTable = bound.table;
                    node.appendChild(tinyMarkdown(interpolate(widget.text, templateVars(mdTable), true)));
                    const capFile = mdTable && mdTable.file;
                    const cap = el('div', 'check-detail',
                        capFile
                            ? ('Showing ' + disambiguatedLabelFor(capFile) +
                                (widget.source ? '' : ' (first file)'))
                            : '');
                    if (cap.textContent) {
                        node.appendChild(cap);
                    }
                }
                stampEditIndex(node, wi);
                container.appendChild(node);
            } else if (widget.type === 'compare') {
                container.appendChild(stampEditIndex(renderCompareWidget(widget, tables), wi));
            } else if (widget.type === 'plot' || widget.type === 'grid' || widget.type === 'gate') {
                // In `both` mode, grids belong only in the per-file half (selected file).
                // Aggregate still shows first-file grids in pure `aggregate` mode.
                if (widget.type === 'grid' && payload.mode === 'both') {
                    continue;
                }
                if (widget.type === 'gate') {
                    const gChecks = gateToCheckWidgets(widget);
                    for (let gi = 0; gi < gChecks.length; gi++) {
                        checkWidgets.push(gChecks[gi]);
                    }
                }
                if (!yieldedForHeavy && heavyTotal > 0) {
                    setDashStatus('Rendering ' + heavyTotal + ' chart(s)/grid(s)…', generation);
                    await yieldToUi();
                    yieldedForHeavy = true;
                }
                const placeholder = widgetShell(
                    widget,
                    widget.title || (widget.type === 'plot' || widget.type === 'gate' ? 'Plot' : 'Grid')
                );
                placeholder.appendChild(el('div', 'dash-widget-pending', 'Loading…'));
                stampEditIndex(placeholder, wi);
                container.appendChild(placeholder);
                heavyJobs.push(
                    (function (ph, w, listIndex) {
                        return async function () {
                        try {
                            let node;
                            if (w.type === 'plot') {
                                node = await renderPlot(w, null, payload.files, true);
                            } else if (w.type === 'gate') {
                                node = await renderPlot(gateToPlotWidget(w), null, payload.files, true);
                            } else {
                                const bound = await tableForWidget(w, tables[payload.files[0]]);
                                if (bound.error) {
                                    node = sourceErrorWidget(w, bound.error,
                                        bound.ambiguous
                                            ? 'source ambiguous: ' + w.source + ' matches ' + bound.ambiguous.map(disambiguatedLabelFor).join(', ')
                                            : null);
                                } else {
                                    const gridFile = bound.table.file;
                                    try {
                                        const gridInfo = await request('grid', {
                                            file: gridFile,
                                            widget: {
                                                gridOptions: w.gridOptions,
                                                userOptions: w.userOptions,
                                                title: w.title
                                            }
                                        });
                                        node = renderGrid(w, gridInfo);
                                        node.appendChild(el('div', 'check-detail',
                                            'Showing ' + disambiguatedLabelFor(gridFile) +
                                            (w.source ? '' : ' (first file)')));
                                    } catch (e) {
                                        node = widgetShell(w, w.title || 'Grid');
                                        node.appendChild(el('div', 'dash-error', 'grid error: ' + e.message));
                                    }
                                }
                            }
                            if (generation !== undefined && generation !== renderGeneration) {
                                return;
                            }
                            if (node) {
                                stampEditIndex(node, listIndex);
                                ph.replaceWith(node);
                                flushDeferredMounts();
                                requestAnimationFrame(function () {
                                    flushDeferredMounts();
                                    for (let pi = 0; pi < plotCharts.length; pi++) {
                                        const e = plotCharts[pi];
                                        if (e && e.host && e.host.isConnected && typeof e.build === 'function') {
                                            try { e.build(); } catch (_) { /* ignore */ }
                                        }
                                    }
                                });
                            }
                        } catch (e) {
                            ph.innerHTML = '';
                            ph.appendChild(
                                el('div', 'dash-error', (w.type || 'widget') + ' error: ' + (e && e.message ? e.message : String(e)))
                            );
                        }
                        };
                    })(placeholder, widget, wi)
                );
            } else if (widget.type === 'stat') {
                summaryIndexes.push(wi);
                statWidgets.push(widget);
            } else if (widget.type === 'check') {
                summaryIndexes.push(wi);
                checkWidgets.push(widget);
            } else if (widget.type === 'events') {
                summaryIndexes.push(wi);
                eventWidgets.push(widget);
            } else if (widget.type === 'kpis') {
                summaryIndexes.push(wi);
                const items = widget.items || [];
                for (let ki = 0; ki < items.length; ki++) {
                    if (items[ki] && items[ki].type === 'check') {
                        checkWidgets.push(items[ki]);
                    } else if (items[ki]) {
                        statWidgets.push(items[ki]);
                    }
                }
            } else if (widget.type === 'verdict') {
                container.appendChild(stampEditIndex(await renderVerdict(widget), wi));
            } else if (widget.type === 'rollup') {
                container.appendChild(stampEditIndex(await renderRollup(widget), wi));
            }
        }

        if (statWidgets.length || eventWidgets.length || checkWidgets.length) {
            const summary = widgetShell({ span: payload.columns || 2 }, 'Per-file summary', { synthetic: true });
            summary.appendChild(await buildSummaryTable(tables, statWidgets, eventWidgets, checkWidgets));
            if (summaryIndexes.length) {
                stampEditIndex(summary, summaryIndexes);
            }
            container.appendChild(summary);
        }

        if (heavyJobs.length) {
            if (payload && payload.serializeHeavyWidgets) {
                for (let hi = 0; hi < heavyJobs.length; hi++) {
                    await heavyJobs[hi]();
                }
            } else {
                await Promise.all(heavyJobs.map(function (job) { return job(); }));
            }
        }
        section.appendChild(container);
        return section;
    }

    async function buildSummaryTable(tables, statWidgets, eventWidgets, checkWidgets) {
        checkWidgets = checkWidgets || [];
        const scroll = el('div', 'events-scroll');
        const table = el('table', 'dash-table');
        const thead = el('thead');
        const htr = el('tr');
        htr.appendChild(el('th', null, 'File'));
        for (const s of statWidgets) {
            htr.appendChild(el('th', null, s.label));
        }
        for (const c of checkWidgets) {
            htr.appendChild(el('th', null, c.label));
        }
        for (const ev of eventWidgets) {
            htr.appendChild(el('th', null, ev.title + ' (n)'));
        }
        thead.appendChild(htr);
        table.appendChild(thead);
        const tbody = el('tbody');
        const fileLabels = disambiguateFilePaths(payload.files || []);
        for (let fi = 0; fi < payload.files.length; fi++) {
            const f = payload.files[fi];
            const ctx = buildCtx(tables[f]);
            const tr = el('tr');
            const fileCell = el('td', null, fileLabels[fi]);
            fileCell.title = f;
            tr.appendChild(fileCell);
            for (const s of statWidgets) {
                let cell;
                try {
                    const rawStat = await evalExprMaybeHost(s.value, ctx, tables[f]);
                    const statPreview = previewValueOf(rawStat);
                    cell = formatValue(statPreview ? statPreview.value : rawStat, s.format);
                    if (statPreview) {
                        cell = cell + ' (preview)';
                    }
                } catch (e) {
                    cell = 'err';
                }
                tr.appendChild(el('td', null, cell));
            }
            let rowWorst = null;
            for (const c of checkWidgets) {
                const res = await evalCheck(c, ctx);
                const td = el('td');
                if (res.preview) {
                    td.title = previewNoteText(res.previewRows, res.totalRows);
                }
                td.appendChild(el('span', 'check-cell badge-' + res.state, checkBadgeLabel(res.state)));
                tr.appendChild(td);
                const st = res.state === 'err' ? 'fail' : res.state;
                rowWorst = rowWorst == null ? st : worseStatus(rowWorst, st);
            }
            if (rowWorst) {
                fileCell.className = 'summary-file badge-' + rowWorst;
                fileCell.title = f + ' — row ' + rowWorst.toUpperCase();
            }
            for (const ev of eventWidgets) {
                let cell;
                try {
                    const evCtx = buildCtx(tables[f], ev.x);
                    const arr = await evalExprMaybeHost(ev.value, evCtx, tables[f]);
                    cell = Array.isArray(arr) ? String(arr.length) : '—';
                } catch (e) {
                    cell = 'err';
                }
                tr.appendChild(el('td', null, cell));
            }
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        scroll.appendChild(table);
        return scroll;
    }

    /**
     * Multi-run comparison table. Rows are matched files; columns are
     * declared expressions. When a baseline file is known, each non-baseline cell also
     * shows the delta vs the baseline value. Cells are colored via optional limits.
     * Drawn in aggregate, the aggregate half of both, and once above sections.
     */
    function renderCompareWidget(widget, tables) {
        const w = widgetShell({ span: widget.span || (payload.columns || 2), id: widget.id, title: widget.title },
            widget.title || 'Comparison');
        const columns = Array.isArray(widget.columns) ? widget.columns : [];
        const limits = widget.limits
            ? (Array.isArray(widget.limits) ? widget.limits : [widget.limits])
            : null;
        const baselineFile = payload.baselineFile && tables[payload.baselineFile]
            ? payload.baselineFile
            : null;

        // Precompute baseline values per column.
        const baselineVals = [];
        if (baselineFile) {
            const bctx = buildCtx(tables[baselineFile]);
            for (let ci = 0; ci < columns.length; ci++) {
                try {
                    baselineVals.push(toNum(evalExpr(columns[ci].expr, bctx)));
                } catch (e) {
                    baselineVals.push(null);
                }
            }
        }

        const scroll = el('div', 'events-scroll');
        const table = el('table', 'dash-table');
        const thead = el('thead');
        const htr = el('tr');
        htr.appendChild(el('th', null, 'File'));
        for (const c of columns) {
            htr.appendChild(el('th', null, c.label));
        }
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = el('tbody');
        const fileLabels = disambiguateFilePaths(payload.files || []);
        for (let fi = 0; fi < payload.files.length; fi++) {
            const f = payload.files[fi];
            const tr = el('tr');
            const fileCell = el('td', null, fileLabels[fi]);
            fileCell.title = f;
            if (baselineFile && f === baselineFile) {
                fileCell.textContent = fileLabels[fi] + ' (baseline)';
            }
            tr.appendChild(fileCell);
            const ctx = buildCtx(tables[f]);
            columns.forEach((c, ci) => {
                const td = el('td');
                let value;
                try {
                    value = evalExpr(c.expr, ctx);
                } catch (e) {
                    td.textContent = 'err';
                    tr.appendChild(td);
                    return;
                }
                const num = toNum(value);
                let text = formatValue(value, c.format);
                let deltaVal = null;
                if (baselineFile && f !== baselineFile &&
                    baselineVals[ci] != null && num != null) {
                    deltaVal = A.delta(num, baselineVals[ci]);
                    if (Number.isFinite(deltaVal)) {
                        const sign = deltaVal > 0 ? '+' : '';
                        text += ' (' + sign + formatValue(deltaVal, c.format) + ')';
                    }
                }
                td.textContent = text;
                if (limits) {
                    const lim = limits[ci] || limits[0];
                    if (lim) {
                        const resolved = interpolateLimitParams(lim);
                        const sample = deltaVal != null && Number.isFinite(deltaVal)
                            ? [deltaVal]
                            : (num != null ? [num] : []);
                        if (sample.length) {
                            const gate = evalLimitGateLocal(resolved, sample);
                            td.classList.add('check-cell', 'badge-' + gate.status);
                        }
                    }
                }
                tr.appendChild(td);
            });
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        scroll.appendChild(table);
        w.appendChild(scroll);
        return w;
    }

    // ---- Layer 2: HTML template ---------------------------------------------
    async function tableForSourceAttr(node, defaultTable) {
        const src = node.getAttribute('source');
        if (!src) {
            return { table: defaultTable, error: null };
        }
        const contextFile = defaultTable && defaultTable.file;
        const meta = {};
        const resolved = resolveFile(src, contextFile, meta);
        if (!resolved) {
            return { table: null, error: src };
        }
        if (meta.ambiguous) {
            return { table: null, error: src, ambiguous: meta.matches };
        }
        return { table: await getTable(resolved), error: null };
    }

    function mountSourceError(node, source) {
        node.textContent = '';
        node.appendChild(el('div', 'dash-error', 'source not found: ' + source));
    }

    /** Parse a JSON object from an HTML attribute; returns null on missing/invalid. */
    function parseJsonAttr(node, name) {
        const raw = node.getAttribute(name);
        if (raw == null || raw === '') {
            return null;
        }
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
        } catch (e) {
            console.warn('Invalid JSON in ' + name + ' attribute:', e);
            return null;
        }
    }

    /**
     * Build grid widget options from a `<vsp-grid>` element.
     * Supports `grid-options` / `user-options` JSON attrs, plus convenience
     * `pagination`, `page-size`, and `visible` (visibleColumns).
     */
    function gridWidgetFromNode(node) {
        const gridOptions = Object.assign({}, parseJsonAttr(node, 'grid-options') || {});
        const userOptions = Object.assign({}, parseJsonAttr(node, 'user-options') || {});
        const vis = (node.getAttribute('visible') || '').split(',').map(s => s.trim()).filter(Boolean);
        if (vis.length) {
            userOptions.visibleColumns = vis;
        }
        if (node.hasAttribute('pagination')) {
            const p = (node.getAttribute('pagination') || '').trim().toLowerCase();
            gridOptions.pagination = !(p === 'false' || p === '0' || p === 'off' || p === 'no');
        }
        if (node.hasAttribute('page-size')) {
            const n = Number(node.getAttribute('page-size'));
            if (Number.isFinite(n) && n > 0) {
                gridOptions.paginationPageSize = n;
            }
        }
        const title = node.getAttribute('title') || undefined;
        const widget = { type: 'grid' };
        if (Object.keys(gridOptions).length) {
            widget.gridOptions = gridOptions;
        }
        if (Object.keys(userOptions).length) {
            widget.userOptions = userOptions;
        }
        if (title) {
            widget.title = title;
        }
        return widget;
    }

    /** Wire Expand all / Collapse all buttons in HTML templates (`data-folds="expand|collapse"`). */
    function wireFoldControls(root) {
        const buttons = root.querySelectorAll('[data-folds]');
        for (let i = 0; i < buttons.length; i++) {
            const btn = buttons[i];
            if (btn.__vspFoldsWired) {
                continue;
            }
            btn.__vspFoldsWired = true;
            btn.addEventListener('click', function (ev) {
                ev.preventDefault();
                const action = (btn.getAttribute('data-folds') || '').toLowerCase();
                const open = action === 'expand';
                const scopeRoot = btn.closest('[data-folds-root]') || root;
                const folds = scopeRoot.querySelectorAll('details.showcase-fold, details[data-fold]');
                for (let j = 0; j < folds.length; j++) {
                    folds[j].open = open;
                }
            });
        }
    }

    async function renderHtmlTemplate(table, generation, progress) {
        const container = el('div');
        let htmlSrc = payload.html || '';
        if (!isTrusted()) {
            htmlSrc = sanitizeHtmlForUntrustedLocal(htmlSrc);
        }
        container.innerHTML = interpolate(htmlSrc, templateVars(table));
        wireFoldControls(container);
        await hydrateHtmlIncludes(container, table, generation, progress);

        const stats = Array.prototype.slice.call(container.querySelectorAll('vsp-stat'));
        for (const node of stats) {
            const resolved = await tableForSourceAttr(node, table);
            if (resolved.error) {
                mountSourceError(node, resolved.error);
                continue;
            }
            const label = node.getAttribute('label') || '';
            const expr = node.getAttribute('expr') || node.getAttribute('value') || '';
            const format = node.getAttribute('format') || undefined;
            node.innerHTML = '';
            node.appendChild(await renderStat({ type: 'stat', label, value: expr, format }, buildCtx(resolved.table), resolved.table));
        }

        const mdNodes = Array.prototype.slice.call(container.querySelectorAll('vsp-markdown'));
        for (const node of mdNodes) {
            const resolved = await tableForSourceAttr(node, table);
            if (resolved.error) {
                mountSourceError(node, resolved.error);
                continue;
            }
            const text = node.getAttribute('text') || node.textContent || '';
            node.textContent = '';
            node.appendChild(tinyMarkdown(interpolate(text, templateVars(resolved.table), true)));
        }

        const eventNodes = Array.prototype.slice.call(container.querySelectorAll('vsp-events'));
        for (const node of eventNodes) {
            const resolved = await tableForSourceAttr(node, table);
            if (resolved.error) {
                mountSourceError(node, resolved.error);
                continue;
            }
            const title = node.getAttribute('title') || 'Events';
            const expr = node.getAttribute('expr') || node.getAttribute('value') || '';
            const xAttr = node.getAttribute('x') || undefined;
            const colsAttr = node.getAttribute('columns');
            const evWidget = { type: 'events', title, value: expr };
            if (xAttr) {
                evWidget.x = xAttr;
            }
            if (colsAttr) {
                evWidget.columns = colsAttr.split(',').map(s => s.trim()).filter(Boolean);
            }
            node.textContent = '';
            node.appendChild(await renderEvents(evWidget, buildCtx(resolved.table, xAttr), resolved.table));
        }

        const checkNodes = Array.prototype.slice.call(container.querySelectorAll('vsp-check'));
        for (const node of checkNodes) {
            if (node.closest && node.closest('vsp-gate')) {
                continue;
            }
            const resolved = await tableForSourceAttr(node, table);
            if (resolved.error) {
                mountSourceError(node, resolved.error);
                continue;
            }
            const label = node.getAttribute('label') || '';
            const expr = node.getAttribute('expr') || node.getAttribute('value') || '';
            const detail = node.getAttribute('detail') || undefined;
            const detailPass = node.getAttribute('detail-pass') || undefined;
            const detailFail = node.getAttribute('detail-fail') || undefined;
            const detailWarn = node.getAttribute('detail-warn') || undefined;
            const format = node.getAttribute('format') || undefined;
            const severity = node.getAttribute('severity') || undefined;
            const link = node.getAttribute('link') || undefined;
            const limits = limitsFromNode(node);
            const timing = timingFromNode(node);
            const when = whenFromNode(node);
            const checkWidget = { type: 'check', label, detail, format };
            if (detailPass) {
                checkWidget.detailPass = detailPass;
            }
            if (detailFail) {
                checkWidget.detailFail = detailFail;
            }
            if (detailWarn) {
                checkWidget.detailWarn = detailWarn;
            }
            if (limits) {
                checkWidget.limits = limits;
            }
            if (timing) {
                checkWidget.timing = timing;
            }
            if (when) {
                checkWidget.when = when;
            }
            if (expr) {
                checkWidget.value = expr;
            }
            if (severity === 'warn' || severity === 'error') {
                checkWidget.severity = severity;
            }
            if (link) {
                checkWidget.link = link;
            }
            node.textContent = '';
            node.appendChild(await renderCheck(checkWidget, buildCtx(resolved.table), resolved.table));
        }

        const gateNodes = Array.prototype.slice.call(container.querySelectorAll('vsp-gate'));
        for (const node of gateNodes) {
            const resolved = await tableForSourceAttr(node, table);
            if (resolved.error) {
                mountSourceError(node, resolved.error);
                continue;
            }
            const yAttr = node.getAttribute('y') || '';
            const gateWidget = {
                type: 'gate',
                title: node.getAttribute('title') || node.getAttribute('label') || 'Gate',
                note: node.getAttribute('note') || undefined,
                label: node.getAttribute('label') || undefined,
                x: node.getAttribute('x') || undefined,
                y: yAttr.split(',').map(s => s.trim()).filter(Boolean),
                annotations: node.getAttribute('annotations') || undefined,
                format: node.getAttribute('format') || undefined
            };
            const limits = limitsFromNode(node);
            const timing = timingFromNode(node);
            const when = whenFromNode(node);
            const expr = node.getAttribute('expr') || node.getAttribute('value') || '';
            if (limits) {
                gateWidget.limits = limits;
            }
            if (timing) {
                gateWidget.timing = timing;
            }
            if (when) {
                gateWidget.when = when;
            }
            if (expr) {
                gateWidget.value = expr;
            }
            node.textContent = '';
            node.appendChild(await renderGate(gateWidget, buildCtx(resolved.table, gateWidget.x), resolved.table));
        }

        const verdictNodes = Array.prototype.slice.call(container.querySelectorAll('vsp-verdict'));
        for (const node of verdictNodes) {
            node.textContent = '';
            node.appendChild(await renderVerdict({
                type: 'verdict',
                title: node.getAttribute('title') || 'Overall acceptance',
                span: Number(node.getAttribute('span')) || undefined
            }));
        }

        const rollupNodes = Array.prototype.slice.call(container.querySelectorAll('vsp-rollup'));
        for (const node of rollupNodes) {
            const raw = node.getAttribute('widgets') || '';
            const ids = raw.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
            const title = node.getAttribute('title') || 'Rollup';
            node.textContent = '';
            if (!ids.length) {
                node.appendChild(el('div', 'dash-error',
                    'vsp-rollup requires widgets="id,id", or use rollup on vsp-include'));
                continue;
            }
            node.appendChild(await renderRollup({
                type: 'rollup',
                title: title,
                widgets: ids,
                span: Number(node.getAttribute('span')) || undefined
            }));
        }

        const plotNodes = Array.prototype.slice.call(container.querySelectorAll('vsp-plot'));
        for (const node of plotNodes) {
            if (node.closest && node.closest('vsp-gate')) {
                continue;
            }
            const resolved = await tableForSourceAttr(node, table);
            if (resolved.error) {
                mountSourceError(node, resolved.error);
                continue;
            }
            const widget = {
                type: 'plot',
                x: node.getAttribute('x') || undefined,
                y: (node.getAttribute('y') || '').split(',').map(s => s.trim()).filter(Boolean),
                annotations: node.getAttribute('annotations') || undefined,
                title: node.getAttribute('title') || undefined
            };
            const subplotsAttr = node.getAttribute('subplots');
            if (subplotsAttr) {
                widget.subplots = subplotsAttr.trim();
            }
            const groupsAttr = node.getAttribute('subplot-groups');
            if (groupsAttr != null && groupsAttr !== '') {
                // "Temp|Pressure" or "Temp,Pressure|State" → [["Temp"],["Pressure"]] / [["Temp","Pressure"],["State"]]
                widget.subplotGroups = groupsAttr.split('|').map(g =>
                    g.split(',').map(s => s.trim()).filter(Boolean)
                ).filter(g => g.length);
            }
            const overlayAlign = node.getAttribute('overlay-align-mode') || node.getAttribute('overlay-align');
            if (overlayAlign) {
                widget.overlayAlignMode = overlayAlign.trim();
            }
            const xColumnType = node.getAttribute('x-column-type');
            if (xColumnType) {
                widget.xColumnType = xColumnType.trim();
            }
            const datetimeTimezone = node.getAttribute('datetime-timezone');
            if (datetimeTimezone) {
                widget.datetimeTimezone = datetimeTimezone.trim();
            }
            const sigma = node.getAttribute('sigma');
            if (sigma != null && sigma !== '') {
                const sigmaMode = node.getAttribute('sigma-mode');
                widget.sigmaBounds = {
                    k: Number(sigma) || 2,
                    column: node.getAttribute('sigma-column') || undefined,
                    mode: sigmaMode === 'series' ? 'series' : (sigmaMode === 'control' ? 'control' : undefined)
                };
                const sigmaWindow = node.getAttribute('sigma-window');
                if (sigmaWindow != null && sigmaWindow !== '') {
                    const w = Math.floor(Number(sigmaWindow));
                    if (Number.isFinite(w) && w >= 2) {
                        widget.sigmaBounds.window = w;
                    }
                }
            }
            const refline = node.getAttribute('refline');
            if (refline != null && refline !== '') {
                const column = node.getAttribute('refline-column') || undefined;
                const color = node.getAttribute('refline-color') || undefined;
                const label = node.getAttribute('refline-label') || undefined;
                const tokens = refline.split(',').map(s => s.trim()).filter(Boolean);
                const lines = [];
                for (const tok of tokens) {
                    if (REFLINE_STATS[tok]) {
                        lines.push({
                            stat: tok,
                            column,
                            color,
                            // Shared label applies only when a single token is present.
                            label: tokens.length === 1 ? label : undefined
                        });
                    } else {
                        const num = Number(tok);
                        if (Number.isFinite(num)) {
                            lines.push({
                                value: num,
                                column,
                                color,
                                label: tokens.length === 1 ? label : undefined
                            });
                        }
                    }
                }
                if (lines.length) {
                    widget.referenceLines = lines.length === 1 ? lines[0] : lines;
                }
            }
            const limits = limitsFromNode(node);
            if (limits) {
                widget.limits = limits;
            }
            const precisionRaw = node.getAttribute('precision');
            if (precisionRaw != null && precisionRaw !== '') {
                const n = parseInt(String(precisionRaw).trim(), 10);
                if (Number.isFinite(n) && n >= 1 && n <= 12) {
                    widget.opts = {
                        axes: [{}, { precision: n }]
                    };
                }
            }
            // overlay-sources="a.csv,b.csv" → multi-file overlay (same as JSON mode: aggregate)
            let plotFiles = [resolved.table.file];
            let aggregate = false;
            const overlaySources = node.getAttribute('overlay-sources');
            if (overlaySources != null && overlaySources !== '') {
                const names = overlaySources.split(',').map(s => s.trim()).filter(Boolean);
                const resolvedFiles = [];
                const missing = [];
                for (let i = 0; i < names.length; i++) {
                    const f = resolveFile(names[i]);
                    if (f) {
                        if (resolvedFiles.indexOf(f) < 0) {
                            resolvedFiles.push(f);
                        }
                    } else {
                        missing.push(names[i]);
                    }
                }
                if (missing.length) {
                    node.textContent = '';
                    node.appendChild(el('div', 'dash-error',
                        'overlay-sources not found: ' + missing.join(', ')));
                    continue;
                }
                if (resolvedFiles.length >= 2) {
                    plotFiles = resolvedFiles;
                    aggregate = true;
                } else if (resolvedFiles.length === 1) {
                    plotFiles = resolvedFiles;
                }
            }
            node.textContent = '';
            // Make the plot a drill-down target for check `link` attrs (the shell's
            // data-widget-id is dropped when children are re-parented into <vsp-plot>).
            const plotSlug = slugify(node.getAttribute('id') || widget.title || '');
            if (plotSlug && !node.hasAttribute('data-widget-id')) {
                node.setAttribute('data-widget-id', plotSlug);
            }
            const rendered = await renderPlot(
                widget,
                aggregate ? null : buildCtx(resolved.table, widget.x),
                plotFiles,
                aggregate
            );
            while (rendered.firstChild) {
                node.appendChild(rendered.firstChild);
            }
        }

        const gridNodes = Array.prototype.slice.call(container.querySelectorAll('vsp-grid'));
        for (const node of gridNodes) {
            const resolved = await tableForSourceAttr(node, table);
            if (resolved.error) {
                mountSourceError(node, resolved.error);
                continue;
            }
            const widget = gridWidgetFromNode(node);
            node.textContent = '';
            try {
                const gridInfo = await request('grid', {
                    file: resolved.table.file,
                    widget: {
                        gridOptions: widget.gridOptions,
                        userOptions: widget.userOptions,
                        title: widget.title
                    }
                });
                const rendered = renderGrid(widget, gridInfo);
                while (rendered.firstChild) {
                    node.appendChild(rendered.firstChild);
                }
            } catch (e) {
                node.appendChild(el('div', 'dash-error', 'grid error: ' + e.message));
            }
        }
        return container;
    }

    // ---- Layer 3: JS hook ---------------------------------------------------
    function makeHookUi(container) {
        const layout = makeLayoutContainer();
        container.appendChild(layout);
        return {
            markdown: text => layout.appendChild((() => { const w = widgetShell({}); w.appendChild(tinyMarkdown(text)); return w; })()),
            stat: (label, value, format) => {
                const w = widgetShell({});
                const card = el('div', 'stat-card');
                card.appendChild(el('div', 'stat-label', label));
                card.appendChild(el('div', 'stat-value', formatValue(value, format)));
                w.appendChild(card);
                layout.appendChild(w);
            },
            events: (title, evs) => {
                const w = widgetShell({ span: payload.columns || 2 }, title);
                w.appendChild(Array.isArray(evs) && evs.length ? renderEventsTable(evs) : el('div', 'stat-label', 'No events'));
                layout.appendChild(w);
            },
            check: (label, passOrSpec, detail) => {
                const mount = (state, detailText) => {
                    const w = widgetShell({});
                    w.classList.add('check-' + state);
                    const card = el('div', 'check-card');
                    const head = el('div', 'check-head');
                    head.appendChild(el('div', 'check-label', label));
                    head.appendChild(el('span', 'check-badge badge-' + state, checkBadgeLabel(state)));
                    card.appendChild(head);
                    if (detailText != null) {
                        card.appendChild(el('div', 'check-detail', formatValue(detailText)));
                    }
                    w.appendChild(card);
                    layout.appendChild(w);
                };
                if (isWhenLike(passOrSpec)) {
                    return (async () => {
                        try {
                            const res = await evalCheck(
                                { type: 'check', label: label, when: passOrSpec },
                                null
                            );
                            mount(res.state, detail != null ? detail : res.detail);
                        } catch (e) {
                            mount('err', 'err: ' + e.message);
                        }
                    })();
                }
                if (isTimingLike(passOrSpec) || isLimitLike(passOrSpec)) {
                    return (async () => {
                        const file = (passOrSpec && passOrSpec.file) || hookState.currentFile;
                        try {
                            const table = await getTable(file);
                            const widget = { type: 'check', label: label };
                            if (isTimingLike(passOrSpec)) {
                                widget.timing = passOrSpec;
                            } else {
                                widget.limits = passOrSpec;
                            }
                            const res = await evalCheck(widget, buildCtx(table));
                            mount(res.state, detail != null ? detail : res.detail);
                        } catch (e) {
                            mount('err', 'err: ' + e.message);
                        }
                    })();
                }
                if (passOrSpec === 'pass' || passOrSpec === 'warn' || passOrSpec === 'fail') {
                    mount(passOrSpec, detail);
                    return;
                }
                mount(passOrSpec ? 'pass' : 'fail', detail);
            },
            plot: async (widget) => {
                const file = (widget && widget.file) || hookState.currentFile;
                const table = await getTable(file);
                const node = await renderPlot(
                    widget || {},
                    buildCtx(table, widget && widget.x),
                    [file],
                    false
                );
                layout.appendChild(node);
            },
            grid: async (widget) => {
                const file = (widget && widget.file) || hookState.currentFile;
                // Accept JSON-style gridOptions/userOptions as well as hook-style options/columns.
                const columns = (widget && (widget.columns ||
                    (widget.userOptions && widget.userOptions.visibleColumns))) || undefined;
                const options = (widget && (widget.options || widget.gridOptions)) || undefined;
                const userOptions = Object.assign(
                    {},
                    (widget && widget.userOptions) || {},
                    columns ? { visibleColumns: columns } : {}
                );
                try {
                    const gridInfo = await request('grid', {
                        file: file,
                        widget: {
                            gridOptions: options,
                            userOptions: userOptions,
                            title: widget && widget.title
                        }
                    });
                    const node = renderGrid(widget || {}, gridInfo);
                    layout.appendChild(node);
                } catch (e) {
                    layout.appendChild(el('div', 'dash-error', 'grid error: ' + e.message));
                }
            }
        };
    }

    const hookState = { currentFile: null };

    async function runHook(container, selectedFile) {
        if (!isTrusted()) {
            container.appendChild(el('div', 'dash-error',
                'Workspace is untrusted — JS hooks are disabled. Trust this workspace to run dashboard hooks.'));
            return;
        }
        if (!HookRealm || typeof HookRealm.compileHookModule !== 'function') {
            container.appendChild(el('div', 'dash-error',
                'Hook runtime missing (dashboard-hook-realm.js). Reload the dashboard.'));
            return;
        }
        const files = payload.files.slice();
        hookState.currentFile = selectedFile || files[0];
        const defaultXName = payload.x;
        // Resolve default X from the current file once loaded; exprEvents rebinds per load via api.load.
        let exprDefaultX = null;

        const makeLoadedTable = (f, t) => ({
            path: f,
            headers: t.headers,
            rows: ensureTableRows(t),
            col: n => t.cols[n] || []
        });

        const api = {
            load: async f => {
                hookState.currentFile = f;
                const t = await getTable(f);
                exprDefaultX = numericCol(t, defaultXName);
                return makeLoadedTable(f, t);
            },
            files: files,
            /** Toolbar parameter map (same values as expression `params`). */
            params: paramValues,
            /** Dashboard default X column name (may be undefined). */
            x: defaultXName,
            mode: payload.mode || 'per-file',
            title: payload.title || payload.name || '',
            /** Absolute path of the designated baseline file, when set and matched. */
            baselineFile: payload.baselineFile || null,
            /**
             * Baseline handle (same shape as expression `baseline` / `src()`), when the
             * baseline table is available. Loads it on first access if needed.
             */
            get baseline() {
                const bf = payload.baselineFile;
                if (!bf) {
                    return null;
                }
                const cached = tableCache[bf];
                return cached ? buildSrcHandle(cached) : null;
            },
            /**
             * Resolve a matched file by basename/path and return a src()-style handle.
             * Loads the table if needed (unlike expression `src()`, which requires composite prefetch).
             */
            src: async name => {
                const file = resolveFile(name);
                if (!file) {
                    throw new Error(
                        "api.src('" + name + "'): unresolved file — include it in the dashboard files list"
                    );
                }
                const t = await getTable(file);
                hookState.currentFile = file;
                exprDefaultX = defaultXName && t.cols[defaultXName]
                    ? t.cols[defaultXName].map(toNum)
                    : null;
                return buildSrcHandle(t);
            },
            /**
             * Ensure baseline is loaded, then return the baseline handle (or null).
             */
            loadBaseline: async () => {
                const bf = payload.baselineFile;
                if (!bf) {
                    return null;
                }
                const t = await getTable(bf);
                return buildSrcHandle(t);
            },
            analysis: A,
            stats: makeStats(),
            events: {
                crossings: A.crossings, firstCross: A.firstCross, lastCross: A.lastCross,
                transitions: A.transitions, pulses: A.pulses, peaks: A.peaks,
                plateaus: A.plateaus, outliers: A.outliers, dwell: A.dwell,
                countWhere: A.countWhere, regions: A.regions, where: A.where,
                firstWhere: A.firstWhere, timeWhen: A.timeWhen,
                maxDwell: A.maxDwell, maxRegionWidth: A.maxRegionWidth,
                timeUntil: A.timeUntil, statePath: A.statePath,
                matchesSequence: A.matchesSequence,
                forwardDelta: A.forwardDelta, uniformStep: A.uniformStep,
                stepViolations: A.stepViolations,
                isMonotonic: A.isMonotonic, monotonicViolations: A.monotonicViolations,
                implies: A.implies, violationCount: A.violationCount, violations: A.violations,
                withColor: A.withColor
            },
            // Expression-arity detectors: X pre-bound from the dashboard `x` column of the last api.load.
            get exprEvents() {
                return bindEvents(exprDefaultX);
            }
        };
        const ui = makeHookUi(container);
        const fn = HookRealm.compileHookModule(payload.hook, HookRealm.createHookStdlib());
        await fn({
            files: files,
            api: api,
            ui: ui,
            params: paramValues
        });
    }

    // ---- top-level render ---------------------------------------------------
    function sectionHeading(text, opts) {
        const heading = el('div', 'section-heading');
        if (opts && opts.id) {
            heading.id = opts.id;
            heading.style.scrollMarginTop = '56px';
        }
        heading.appendChild(el('span', null, text));
        if (opts && opts.title) {
            heading.title = opts.title;
        }
        return heading;
    }

    /**
     * Render the per-file section. Standalone (file switcher, exports) it owns its
     * generation and finalizes the render. When `nested` is passed by a full
     * dashboard render it reuses that render's generation and staged holder, and
     * leaves finalization to the caller.
     */
    async function renderSelectedFileSection(nested) {
        let generation;
        let holder;
        if (nested) {
            generation = nested.generation;
            holder = nested.holder;
        } else {
            generation = ++renderGeneration;
            cancelPendingRequests();
            holder = (perfileHolder && perfileHolder.isConnected)
                ? perfileHolder
                : document.getElementById('perfile-holder');
        }
        if (!holder) {
            return;
        }
        clearPlotChartsIn(holder);
        const file = switcherEl.value || payload.files[0];
        setCurrentFile(file);
        const labelEl = document.querySelector('#dashboard-fileinfo .file-path-label');
        if (labelEl) {
            labelEl.textContent = 'File:';
        }
        holder.innerHTML = '';
        let table;
        try {
            table = await getTable(file, generation);
        } catch (e) {
            if (generation !== renderGeneration || (e && e.message === 'cancelled')) {
                return;
            }
            throw e;
        }
        if (generation !== renderGeneration) {
            return;
        }
        // Verdict reflects the currently displayed file only.
        checkRollup = [];
        previewEvalActions = [];
        const section = el('div', 'dash-section');
        section.appendChild(sectionHeading(disambiguatedLabelFor(file), { title: file }));
        if (payload.hook) {
            await runHook(section, file);
        } else if (payload.html) {
            section.appendChild(await renderHtmlTemplate(table, generation));
        } else {
            section.appendChild(await renderWidgetsForFile(table, generation));
        }
        if (generation !== renderGeneration) {
            return;
        }
        holder.appendChild(section);
        // File-switch remounts build into a detached section; grid init timeouts
        // no-op while disconnected. Flush now that the section is live (same as
        // renderDashboard staging swap). Plots often self-heal via ResizeObserver.
        flushDeferredMounts();
        if (!nested) {
            finishRender();
        }
    }

    /**
     * One cross-file compare table per widget, above the stacked file sections.
     * The same widget is not repeated inside each file.
     */
    function appendSectionCompare(tables) {
        const widgets = activeWidgets();
        let container = null;
        for (let wi = 0; wi < widgets.length; wi++) {
            const w = widgets[wi];
            if (!w || w.type !== 'compare') {
                continue;
            }
            if (!container) {
                container = makeLayoutContainer();
            }
            container.appendChild(stampEditIndex(renderCompareWidget(w, tables), wi));
        }
        if (!container) {
            return;
        }
        const section = el('div', 'dash-section');
        section.appendChild(container);
        renderTarget.appendChild(section);
    }

    async function renderSectionsMode(generation) {
        switcherWrap.style.display = 'none';
        renderSourceList();
        if (payload.hook) {
            const section = el('div', 'dash-section');
            section.appendChild(sectionHeading(payload.files.length + ' files'));
            await runHook(section, payload.files[0]);
            renderTarget.appendChild(section);
            return;
        }
        const files = payload.files || [];
        await loadTablesParallel(files, generation);
        const labels = disambiguateFilePaths(files);
        const showToc = files.length > 1 && payload.toc !== false;
        if (showToc) {
            const nav = el('nav', 'dash-sections-toc');
            nav.appendChild(el('div', 'dash-sections-toc-title', 'Contents'));
            const ol = document.createElement('ol');
            for (let i = 0; i < files.length; i++) {
                const li = document.createElement('li');
                const a = document.createElement('a');
                const sid = 'sec-' + slugify(labels[i]);
                a.href = '#' + sid;
                a.textContent = labels[i];
                a.addEventListener('click', function (ev) {
                    ev.preventDefault();
                    const node = document.getElementById(sid);
                    if (node) {
                        node.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        node.classList.add('widget-flash');
                        setTimeout(function () { node.classList.remove('widget-flash'); }, 1200);
                    }
                });
                li.appendChild(a);
                ol.appendChild(li);
            }
            nav.appendChild(ol);
            renderTarget.appendChild(nav);
        }
        if (!payload.html) {
            const tables = {};
            for (let ti = 0; ti < files.length; ti++) {
                if (generation !== undefined && generation !== renderGeneration) {
                    return;
                }
                tables[files[ti]] = await getTable(files[ti], generation);
            }
            appendSectionCompare(tables);
        }
        let heavyEach = 0;
        const widgets = activeWidgets();
        for (let wi = 0; wi < widgets.length; wi++) {
            const w = widgets[wi];
            if (w && (w.type === 'plot' || w.type === 'grid')) {
                heavyEach++;
            }
        }
        const progress = {
            done: 0,
            total: heavyEach * files.length,
            fileIndex: 0,
            fileCount: files.length
        };
        for (let i = 0; i < files.length; i++) {
            if (generation !== undefined && generation !== renderGeneration) {
                return;
            }
            const f = files[i];
            progress.fileIndex = i + 1;
            await yieldToUi();
            const table = await getTable(f, generation);
            const section = el('div', 'dash-section');
            section.appendChild(sectionHeading(labels[i], {
                id: 'sec-' + slugify(labels[i]),
                title: f
            }));
            if (payload.html) {
                section.appendChild(await renderHtmlTemplate(table, generation, progress));
            } else {
                section.appendChild(await renderWidgetsForFile(table, generation, progress));
            }
            renderTarget.appendChild(section);
        }
    }

    async function prefetchAllTables(generation) {
        await loadTablesParallel(payload.files || [], generation);
    }

    async function renderCompositeMode(generation) {
        switcherWrap.style.display = 'none';
        renderSourceList();
        // Prefetch every matched file so expr src('basename') can resolve synchronously.
        await prefetchAllTables(generation);
        setDashStatus('Rendering composite widgets…', generation);
        await yieldToUi();
        const defaultFile = payload.files[0];
        const table = await getTable(defaultFile, generation);
        const section = el('div', 'dash-section');
        if (payload.hook) {
            await runHook(section, defaultFile);
        } else if (payload.html) {
            section.appendChild(await renderHtmlTemplate(table, generation));
        } else {
            section.appendChild(await renderWidgetsForFile(table, generation));
        }
        renderTarget.appendChild(section);
    }

    // ---- report header / params bar / verdict banner ------------------------
    /** Prepend a report metadata block (runId / subtitle / fields) into `container`. */
    function renderReportHeader(container) {
        if (!payload || !payload.report) {
            return;
        }
        const r = payload.report;
        const box = el('div', 'dash-report-header');
        if (r.logo && typeof r.logo === 'string') {
            const img = el('img', 'report-logo');
            img.src = r.logo;
            img.alt = '';
            img.style.maxHeight = '48px';
            img.style.maxWidth = '200px';
            img.style.display = 'block';
            img.style.marginBottom = '8px';
            box.appendChild(img);
        }
        if (r.runId) {
            box.appendChild(el('div', 'report-runid', 'Run: ' + r.runId));
        }
        if (r.subtitle) {
            box.appendChild(el('div', 'report-subtitle', r.subtitle));
        }
        if (r.fields && typeof r.fields === 'object') {
            const keys = Object.keys(r.fields);
            if (keys.length) {
                const table = el('table', 'dash-table');
                const tbody = el('tbody');
                for (const k of keys) {
                    const tr = el('tr');
                    tr.appendChild(el('td', null, k));
                    tr.appendChild(el('td', null, String(r.fields[k])));
                    tbody.appendChild(tr);
                }
                table.appendChild(tbody);
                box.appendChild(table);
            }
        }
        if (box.childNodes.length) {
            container.insertBefore(box, container.firstChild);
        }
    }

    /** Coerce a control's raw string value to number for numeric param types. */
    function coerceParamValue(param, raw) {
        if (param.type === 'number' || param.type === 'range') {
            const n = Number(raw);
            return Number.isFinite(n) ? n : raw;
        }
        return raw;
    }

    function buildParamControl(param) {
        const current = paramValues[param.name];
        if (param.type === 'select' || param.type === 'column') {
            const sel = el('select');
            let opts = [];
            if (param.type === 'select') {
                opts = (param.options || []).map(o => (o && typeof o === 'object'
                    ? { value: o.value, label: o.label != null ? o.label : String(o.value) }
                    : { value: o, label: String(o) }));
            } else {
                const file = (param.source ? resolveFile(param.source) : null) ||
                    (payload.files && payload.files[0]);
                const cached = file && tableCache[file];
                const headers = cached ? cached.headers : [];
                opts = headers.map(h => ({ value: h, label: h }));
            }
            if (!opts.length && current != null) {
                opts = [{ value: current, label: String(current) }];
            }
            for (const o of opts) {
                const opt = el('option', null, o.label);
                opt.value = String(o.value);
                if (current != null && String(o.value) === String(current)) {
                    opt.selected = true;
                }
                sel.appendChild(opt);
            }
            sel.addEventListener('change', () => {
                paramValues[param.name] = coerceParamValue(param, sel.value);
                rerenderKeepingCache();
            });
            return sel;
        }
        if (param.type === 'range') {
            const wrap = el('span');
            const input = el('input');
            input.type = 'range';
            if (typeof param.min === 'number') {
                input.min = String(param.min);
            }
            if (typeof param.max === 'number') {
                input.max = String(param.max);
            }
            if (typeof param.step === 'number') {
                input.step = String(param.step);
            }
            if (current != null) {
                input.value = String(current);
            }
            const out = el('span', 'param-range-value', current != null ? String(current) : '');
            input.addEventListener('input', () => {
                out.textContent = input.value;
            });
            input.addEventListener('change', () => {
                paramValues[param.name] = coerceParamValue(param, input.value);
                rerenderKeepingCache();
            });
            wrap.appendChild(input);
            wrap.appendChild(out);
            return wrap;
        }
        const input = el('input');
        input.type = 'number';
        if (typeof param.min === 'number') {
            input.min = String(param.min);
        }
        if (typeof param.max === 'number') {
            input.max = String(param.max);
        }
        if (typeof param.step === 'number') {
            input.step = String(param.step);
        }
        if (current != null) {
            input.value = String(current);
        }
        input.addEventListener('change', () => {
            paramValues[param.name] = coerceParamValue(param, input.value);
            rerenderKeepingCache();
        });
        return input;
    }

    /** Create/update the parameter bar between the file info bar and the dashboard root. */
    function renderParamsBar() {
        const params = (payload && payload.params) || [];
        let bar = document.getElementById('params-bar');
        if (!params.length) {
            if (bar) {
                bar.parentNode.removeChild(bar);
            }
            return;
        }
        if (!bar) {
            bar = el('div', 'params-bar');
            bar.id = 'params-bar';
            if (rootEl.parentNode) {
                const stage = document.getElementById('dash-edit-stage');
                const anchor = stage || rootEl;
                anchor.parentNode.insertBefore(bar, anchor);
            }
        }
        bar.className = 'params-bar';
        bar.innerHTML = '';
        for (const p of params) {
            if (!p || !p.name) {
                continue;
            }
            const label = el('label');
            label.appendChild(document.createTextNode((p.label || p.name) + ':'));
            const control = buildParamControl(p);
            if (control) {
                label.appendChild(control);
            }
            bar.appendChild(label);
        }
        const saveBtn = el('button', 'toolbar-btn');
        saveBtn.type = 'button';
        saveBtn.title = 'Persist current parameter values to the dashboard config';
        saveBtn.appendChild(el('span', 'codicon codicon-save'));
        saveBtn.appendChild(document.createTextNode('Save params'));
        saveBtn.addEventListener('click', () => {
            vscode.postMessage({
                command: 'saveDashboardParams',
                name: payload.name,
                params: paramValues,
                values: paramValues
            });
        });
        bar.appendChild(saveBtn);
    }

    function widgetDataSig(w) {
        if (!w || typeof w !== 'object') {
            return '';
        }
        const copy = {};
        const keys = Object.keys(w).sort();
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (k === 'title' || k === 'label' || k === 'note' || k === 'span') {
                continue;
            }
            if (k === 'text' && w.type === 'markdown') {
                continue;
            }
            copy[k] = w[k];
        }
        return JSON.stringify(copy);
    }

    function widgetLightSig(w) {
        return JSON.stringify({
            title: (w && w.title) || '',
            label: (w && w.label) || '',
            note: (w && w.note) || '',
            span: !w || w.span == null ? null : Number(w.span),
            text: w && w.type === 'markdown' ? (w.text || '') : ''
        });
    }

    function rememberEditSnapshots() {
        if (!isEditing() || !layoutDraft) {
            editWidgetSnapshots = null;
            return;
        }
        const list = layoutDraft.widgets;
        const next = [];
        for (let i = 0; i < list.length; i++) {
            const w = list[i];
            next.push({
                id: (w && w.id) || '',
                data: widgetDataSig(w),
                light: widgetLightSig(w)
            });
        }
        editWidgetSnapshots = next;
    }

    function editingPatchModeOk() {
        const mode = (payload && payload.mode) || 'per-file';
        return mode === 'per-file' || mode === 'sections';
    }

    function renderedSpan(widget) {
        const cols = layoutColumnCount();
        const minS = effectiveMinSpan(widget, cols);
        const raw = widget && widget.span != null ? Number(widget.span) : minS;
        return layoutApi().clampRenderedSpan(raw, minS, cols);
    }

    function currentSpanChip(widget) {
        const cols = layoutColumnCap();
        const minS = effectiveMinSpan(widget, cols);
        return Math.min(cols, Math.max(minS, Number(widget.span) || minS));
    }

    function applySpanClass(node, widget) {
        const span = renderedSpan(widget);
        const classes = node.className ? node.className.split(/\s+/) : [];
        for (let i = 0; i < classes.length; i++) {
            if (/^span-\d+$/.test(classes[i])) {
                node.classList.remove(classes[i]);
            }
        }
        if (span > 1) {
            node.classList.add('span-' + span);
        }
    }

    function setWidgetTitleText(titleRow, text) {
        const handle = titleRow.querySelector('.dash-edit-handle');
        let textNode = null;
        for (let i = 0; i < titleRow.childNodes.length; i++) {
            if (titleRow.childNodes[i].nodeType === 3) {
                textNode = titleRow.childNodes[i];
                break;
            }
        }
        if (!text) {
            if (textNode) {
                textNode.nodeValue = '';
            }
            return;
        }
        if (textNode) {
            textNode.nodeValue = text;
        } else {
            titleRow.appendChild(document.createTextNode(text));
        }
        if (handle && titleRow.firstChild !== handle) {
            titleRow.insertBefore(handle, titleRow.firstChild);
        }
    }

    function applyLightChrome(node, widget, prevLight) {
        const title = widget.title || '';
        const label = widget.label || '';
        const note = widget.note || '';
        const spanChanged = !prevLight || Number(prevLight.span) !== Number(widget.span == null ? null : widget.span);
        if (spanChanged) {
            applySpanClass(node, widget);
        }
        if (!prevLight || prevLight.title !== title) {
            let titleRow = node.querySelector(':scope > .widget-title');
            const usesTitle = widget.type === 'plot' || widget.type === 'events' ||
                widget.type === 'grid' || widget.type === 'kpis' ||
                widget.type === 'verdict' || widget.type === 'rollup' || widget.type === 'compare';
            if (!titleRow && title && usesTitle) {
                titleRow = el('div', 'widget-title');
                const handle = node.querySelector(':scope > .dash-edit-handle');
                if (handle) {
                    titleRow.appendChild(handle);
                }
                node.insertBefore(titleRow, node.firstChild);
            }
            if (titleRow) {
                setWidgetTitleText(titleRow, title);
            }
            if (widget.type === 'verdict' || widget.type === 'rollup') {
                const heading = title || (widget.type === 'rollup' ? 'Rollup' : 'Verdict');
                node.setAttribute('data-verdict-title', heading);
                const span = node.querySelector(':scope > .dash-verdict > span');
                if (span) {
                    const m = String(span.textContent || '').match(/:\s*(PASS|WARN|FAIL|SKIP)\s*$/);
                    span.textContent = heading + ': ' + (m ? m[1] : 'SKIP');
                }
            }
        }
        if (!prevLight || prevLight.label !== label || (widget.type === 'gate' && prevLight.title !== title)) {
            if (widget.type === 'stat') {
                const lab = node.querySelector(':scope > .stat-card > .stat-label');
                if (lab) {
                    lab.textContent = label;
                }
            } else if (widget.type === 'check') {
                const lab = node.querySelector(':scope > .check-card .check-label');
                if (lab) {
                    lab.textContent = label;
                }
            } else if (widget.type === 'gate') {
                const lab = node.querySelector(':scope > .dash-gate-meta .dash-gate-checks > .dash-widget .check-label');
                if (lab) {
                    lab.textContent = label || title || 'Gate';
                }
            }
        }
        if (widget.type === 'gate' && (!prevLight || prevLight.note !== note)) {
            const meta = node.querySelector(':scope > .dash-gate-meta');
            if (meta) {
                let noteEl = meta.querySelector(':scope > .dash-gate-note');
                if (note) {
                    if (!noteEl) {
                        noteEl = el('p', 'dash-gate-note', note);
                        const before = meta.querySelector(':scope > .dash-gate-checks, :scope > .check-detail');
                        meta.insertBefore(noteEl, before);
                    } else {
                        noteEl.textContent = note;
                    }
                } else if (noteEl && noteEl.parentNode) {
                    noteEl.parentNode.removeChild(noteEl);
                }
            }
        }
        if (widget.type === 'markdown' && (!prevLight || prevLight.text !== (widget.text || ''))) {
            const body = node.querySelector(':scope > .markdown-body');
            if (body && body.parentNode) {
                body.parentNode.replaceChild(tinyMarkdown(widget.text || ''), body);
            }
        }
        return spanChanged;
    }

    function editNodesByIndex() {
        const nodes = editorWidgetNodes();
        const map = [];
        for (let i = 0; i < nodes.length; i++) {
            const idx = editIndexOf(nodes[i]);
            if (idx < 0) {
                continue;
            }
            if (!map[idx]) {
                map[idx] = [];
            }
            map[idx].push(nodes[i]);
        }
        return map;
    }

    function resizePlotsIn(node) {
        for (let i = 0; i < plotCharts.length; i++) {
            const e = plotCharts[i];
            if (e && e.host && node.contains(e.host) && typeof e.build === 'function') {
                try {
                    e.build();
                } catch (_) { /* ignore */ }
            }
        }
    }

    function syncWidthChips(span) {
        if (!inspectorEl) {
            return;
        }
        const chips = inspectorEl.querySelectorAll('.dash-width-chip');
        const cur = Number(span);
        for (let i = 0; i < chips.length; i++) {
            chips[i].classList.toggle('selected', Number(chips[i].textContent) === cur);
        }
    }

    /**
     * Title, label, note, span, and markdown text do not need a new plot/grid.
     * Any other widget change, or a mode that draws shared aggregate charts, falls through.
     */
    function tryPatchEditingCanvas() {
        if (!isEditing() || !layoutDraft || !editWidgetSnapshots || !rootEl) {
            return false;
        }
        if (!editingPatchModeOk()) {
            return false;
        }
        const list = layoutDraft.widgets;
        if (list.length !== editWidgetSnapshots.length) {
            return false;
        }
        const changed = [];
        for (let i = 0; i < list.length; i++) {
            const w = list[i];
            const prev = editWidgetSnapshots[i];
            if (!prev || prev.id !== ((w && w.id) || '') || prev.data !== widgetDataSig(w)) {
                return false;
            }
            if (prev.light !== widgetLightSig(w)) {
                changed.push(i);
            }
        }
        if (!changed.length) {
            return true;
        }
        const byIndex = editNodesByIndex();
        for (let c = 0; c < changed.length; c++) {
            if (!byIndex[changed[c]] || !byIndex[changed[c]].length) {
                return false;
            }
        }
        const spanNodes = [];
        for (let c = 0; c < changed.length; c++) {
            const idx = changed[c];
            const w = list[idx];
            let prevLight = null;
            try {
                prevLight = JSON.parse(editWidgetSnapshots[idx].light);
            } catch (_) {
                prevLight = null;
            }
            const nodes = byIndex[idx];
            for (let n = 0; n < nodes.length; n++) {
                if (applyLightChrome(nodes[n], w, prevLight)) {
                    spanNodes.push(nodes[n]);
                }
            }
            const li = outlineEl && outlineEl.children[idx];
            if (li && li.lastChild && li.lastChild.nodeType === 3) {
                li.lastChild.nodeValue = widgetLabel(w);
            }
            if (idx === selectedWidgetIndex) {
                syncWidthChips(currentSpanChip(w));
            }
        }
        rememberEditSnapshots();
        if (spanNodes.length) {
            // The span class is laid out on the next frame; measure on the one after that.
            requestAnimationFrame(function () {
                requestAnimationFrame(function () {
                    for (let i = 0; i < spanNodes.length; i++) {
                        resizePlotsIn(spanNodes[i]);
                    }
                });
            });
        }
        return true;
    }

    /** Re-render the dashboard from the current paramValues without dropping cached tables. */
    function rerenderKeepingCache() {
        try {
            if (tryPatchEditingCanvas()) {
                return;
            }
        } catch (_) { /* structural edit falls through to a full render */ }
        scheduleRenderDashboard(true);
    }

    /** Compute + insert the pass/warn/fail verdict banner from the accumulated check states. */
    function updateVerdictBanner() {
        const existing = document.getElementById('dash-verdict');
        if (existing) {
            existing.parentNode.removeChild(existing);
        }
        if (!checkRollup.length) {
            return;
        }
        let worst = 'pass';
        let pass = 0;
        let warn = 0;
        let fail = 0;
        for (const c of checkRollup) {
            const st = c.state === 'err' ? 'fail' : c.state;
            worst = worseStatus(worst, st);
            if (c.state === 'pass') {
                pass++;
            } else if (c.state === 'warn') {
                warn++;
            } else {
                fail++;
            }
        }
        const label = worst === 'pass' ? 'PASS' : (worst === 'warn' ? 'WARN' : 'FAIL');
        const banner = el('div', 'dash-verdict dash-verdict-' + worst);
        banner.id = 'dash-verdict';
        banner.appendChild(el('span', null, 'Verdict: ' + label));
        banner.appendChild(el('span', 'verdict-counts',
            pass + ' pass · ' + warn + ' warn · ' + fail + ' fail'));
        rootEl.insertBefore(banner, rootEl.firstChild);
    }

    /** Finalize a render pass: refresh the verdict banner and notify the host. */
    function finishRender() {
        hideDashStatus();
        restoreInfoText();
        const oldPreviewBar = document.getElementById('dash-preview-eval');
        if (oldPreviewBar && oldPreviewBar.parentNode) {
            oldPreviewBar.parentNode.removeChild(oldPreviewBar);
        }
        updateVerdictBanner();
        if (previewEvalActions.length >= 2 && !isCliOfflineMode()) {
            const bar = el('div', 'dash-preview-eval');
            bar.id = 'dash-preview-eval';
            const btn = el('button', 'link-btn', 'Evaluate all on the full file');
            btn.type = 'button';
            const actions = previewEvalActions.slice();
            btn.addEventListener('click', () => {
                const ok = window.confirm(
                    'Evaluate ' + actions.length +
                    ' preview checks on the full file? This can exhaust memory in the extension host.'
                );
                if (!ok) {
                    return;
                }
                btn.disabled = true;
                let chain = Promise.resolve();
                for (let i = 0; i < actions.length; i++) {
                    // One failed check must not skip the rest.
                    chain = chain.then(actions[i]).catch(function (e) {
                        console.error('Full-file evaluation failed:', e);
                    });
                }
                chain.catch(function (e) {
                    console.error('Evaluate all on the full file:', e);
                }).then(() => {
                    btn.disabled = false;
                    updateVerdictBanner();
                });
            });
            bar.appendChild(el('span', null, 'Some checks are using a preview of the file. '));
            bar.appendChild(btn);
            const verdict = document.getElementById('dash-verdict');
            if (verdict && verdict.parentNode) {
                verdict.parentNode.insertBefore(bar, verdict.nextSibling);
            } else {
                rootEl.insertBefore(bar, rootEl.firstChild);
            }
        }
        refreshVerdictCards();
        decorateEditorWidgets();
        rememberEditSnapshots();
        syncEditorChrome();
        // Resize plots to the webview width, then notify host (pending export / tests).
        settleLayout().then(function () {
            try {
                if (vscode) {
                    vscode.postMessage({ command: 'renderComplete' });
                }
            } catch (_) { /* ignore */ }
            try {
                if (window.__VSPLOTTER_PDF_OPTS__ && window.__VSPLOTTER_PDF_OPTS__.pdf) {
                    if (typeof window.acquireVsCodeApi !== 'function' || !window.__VSPLOTTER_CLI_KIND__) {
                        window.__VSPLOTTER_PDF_READY__ = true;
                    }
                }
            } catch (_) { /* ignore */ }
        });
    }

    function slugifyId(raw) {
        const s = String(raw || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
        return s || 'widget';
    }

    function ensureDraftIds(widgets) {
        const used = {};
        for (let i = 0; i < widgets.length; i++) {
            const w = widgets[i];
            let id = w && w.id && /^[a-zA-Z0-9._-]+$/.test(w.id) ? w.id : '';
            if (!id || used[id]) {
                const stem = slugifyId((w && w.type ? w.type : 'widget') + '-' + widgetLabel(w));
                id = stem;
                let n = 2;
                while (used[id]) {
                    id = stem + '-' + n++;
                }
            }
            used[id] = true;
            w.id = id;
        }
        return widgets;
    }

    function widgetLabel(w) {
        if (!w) {
            return 'widget';
        }
        if (w.title) {
            return w.title;
        }
        if (w.label) {
            return w.label;
        }
        if (w.type === 'markdown' && w.text) {
            return String(w.text).split('\n')[0].replace(/^#+\s*/, '').slice(0, 32) || 'markdown';
        }
        if (w.type === 'kpis') {
            return 'KPIs';
        }
        if (w.type === 'verdict') {
            return 'Verdict';
        }
        if (w.type === 'rollup') {
            return 'Rollup';
        }
        return w.type || 'widget';
    }

    function inspectorTextFocused() {
        const ae = document.activeElement;
        if (!ae || !inspectorEl || !inspectorEl.contains(ae)) {
            return false;
        }
        return ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA';
    }

    function updateEditorStatus() {
        const editing = isEditing();
        if (editStatusEl) {
            if (editing) {
                editStatusEl.style.display = '';
                editStatusEl.textContent = layoutDirty ? 'Editing · unsaved' : 'Editing';
            } else {
                editStatusEl.style.display = 'none';
            }
        }
    }

    function columnRaw(value) {
        if (value == null || value === '') {
            return null;
        }
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
    }

    function captureLayoutMeta(src) {
        return {
            title: ((src && src.title) || '').trim(),
            match: ((src && src.match) || '').trim(),
            mode: (src && src.mode) || 'per-file',
            columns: columnRaw(src && src.columns)
        };
    }

    function layoutMetaDirty() {
        if (!layoutDraft || !layoutMetaSnapshot) {
            return false;
        }
        return JSON.stringify(captureLayoutMeta(layoutDraft)) !== JSON.stringify(layoutMetaSnapshot);
    }

    function markLayoutDirty() {
        const wasDirty = layoutDirty;
        const widgetsDirty = !!(layoutDraft && layoutSnapshot &&
            layoutApi().layoutStillDirty(layoutDraft.widgets, layoutSnapshot));
        layoutDirty = widgetsDirty || layoutMetaDirty();
        if (wasDirty !== layoutDirty && vscode) {
            vscode.postMessage({ command: 'dashboardEditDirty', dirty: layoutDirty });
        }
        updateEditorStatus();
    }

    function layoutColumnCap() {
        return layoutApi().editorColumnCap(layoutColumnCount());
    }

    function blockExportWhileEditing() {
        if (!isEditing()) {
            return false;
        }
        if (infoEl) {
            infoEl.textContent = 'Exit Edit layout before exporting';
        }
        return true;
    }

    function syncEditorChrome() {
        const enabled = isEditorEnabled();
        const includeLocked = !!(payload && payload.editor && payload.editor.includeLocked);
        const ephemeral = !!(payload && payload.editor && payload.editor.ephemeral);
        const editing = isEditing();
        if (editLayoutBtn) {
            if (!vscode) {
                editLayoutBtn.style.display = 'none';
            } else if (enabled) {
                editLayoutBtn.style.display = '';
                editLayoutBtn.disabled = false;
                editLayoutBtn.classList.toggle('edit-on', editing);
                editLayoutBtn.title = editing ? 'Exit Edit to zoom charts.' : 'Edit JSON widget layout';
            } else if (includeLocked) {
                editLayoutBtn.style.display = '';
                editLayoutBtn.disabled = true;
                editLayoutBtn.title = 'Included packs are read-only in this version.';
            } else {
                editLayoutBtn.style.display = 'none';
            }
        }
        if (saveLayoutBtn) {
            saveLayoutBtn.style.display = editing ? '' : 'none';
            saveLayoutBtn.textContent = '';
            if (editing) {
                const ic = el('span', 'codicon codicon-save');
                saveLayoutBtn.appendChild(ic);
                saveLayoutBtn.appendChild(document.createTextNode(ephemeral ? 'Save as' : 'Save'));
            }
        }
        if (cancelLayoutBtn) {
            cancelLayoutBtn.style.display = editing ? '' : 'none';
            cancelLayoutBtn.disabled = false;
        }
        updateEditorStatus();
        document.body.classList.toggle('dash-editing', editing);
        if (editorDockEl) {
            editorDockEl.style.display = editing ? 'flex' : 'none';
        }
        if (editorLeftEl) {
            editorLeftEl.style.display = editing ? 'flex' : 'none';
        }
        if (editorRightEl) {
            editorRightEl.style.display = editing ? 'flex' : 'none';
        }
        if (editing) {
            renderOutline();
            renderPalette();
            renderDashboardSettings();
            if (!inspectorTextFocused()) {
                renderInspector();
            }
        } else if (dashSettingsEl) {
            dashSettingsEl.innerHTML = '';
        }
    }

    const DASHBOARD_MODE_HINTS = {
        'per-file': 'One file at a time, with a file switcher.',
        'aggregate': 'Overlay plots and a one-row-per-file summary.',
        'both': 'Aggregate section, then the per-file view.',
        'sections': 'Every matched file stacked on one pane.',
        'composite': 'One pane. Widgets bind to a file with source.'
    };

    function matchPatternError(pattern) {
        if (!pattern) {
            return '';
        }
        try {
            new RegExp(pattern);
            return '';
        } catch (err) {
            return (err && err.message) || 'Invalid regular expression';
        }
    }

    function matchFieldHint(patternError) {
        if (patternError) {
            return patternError;
        }
        if (payload && payload.matchIgnoredBecause === 'files') {
            return 'Explicit files are used instead of match.';
        }
        if (payload && payload.matchIgnoredBecause === 'glob') {
            return 'A glob is used instead of match.';
        }
        return 'Regular expression tested against workspace file paths (/ separators). Save reloads files when match is the selector.';
    }

    function renderDashboardSettings() {
        if (!dashSettingsEl) {
            return;
        }
        if (!layoutDraft) {
            dashSettingsEl.innerHTML = '';
            return;
        }
        if (dashSettingsEl.contains(document.activeElement)) {
            return;
        }
        dashSettingsEl.innerHTML = '';
        dashSettingsEl.appendChild(el('h3', null, 'Dashboard'));

        const titleInp = document.createElement('input');
        titleInp.type = 'text';
        titleInp.value = layoutDraft.title || '';
        titleInp.addEventListener('input', function () {
            layoutDraft.title = titleInp.value;
            payload.title = titleInp.value || payload.name || '';
            if (titleEl) {
                titleEl.textContent = payload.title || payload.name || 'Dashboard';
            }
            markLayoutDirty();
        });
        dashSettingsEl.appendChild(field('Title', titleInp));

        const maxCols = layoutApi().MAX_DASHBOARD_COLUMNS || 4;
        const shownCols = layoutApi().effectiveDashboardColumns(
            columnRaw(layoutDraft.columns) == null ? undefined : layoutDraft.columns
        );
        const colRow = el('div', 'dash-width-radios');
        for (let i = 1; i <= maxCols; i++) {
            const chip = el('button', 'dash-width-chip' + (i === shownCols ? ' selected' : ''));
            chip.type = 'button';
            chip.textContent = String(i);
            chip.addEventListener('click', (function (n, btn) {
                return function () {
                    const chips = colRow.querySelectorAll('.dash-width-chip');
                    for (let c = 0; c < chips.length; c++) {
                        chips[c].classList.toggle('selected', chips[c] === btn);
                    }
                    applyDashboardColumns(n);
                };
            })(i, chip));
            colRow.appendChild(chip);
        }
        dashSettingsEl.appendChild(field('Columns', colRow));
        dashSettingsEl.appendChild(el('div', 'dash-inspector-hint',
            'Card grid tracks. Widget width chips use the same count.'));

        const modeSel = document.createElement('select');
        Object.keys(DASHBOARD_MODE_HINTS).forEach(function (value) {
            const opt = document.createElement('option');
            opt.value = value;
            opt.textContent = value;
            modeSel.appendChild(opt);
        });
        modeSel.value = DASHBOARD_MODE_HINTS[layoutDraft.mode] ? layoutDraft.mode : 'per-file';
        const modeHint = el('div', 'dash-inspector-hint');
        modeSel.addEventListener('change', function () {
            layoutDraft.mode = modeSel.value;
            payload.mode = modeSel.value;
            modeHint.textContent = DASHBOARD_MODE_HINTS[modeSel.value] || '';
            markLayoutDirty();
            editWidgetSnapshots = null;
            scheduleRenderDashboard(true);
        });
        dashSettingsEl.appendChild(field('Mode', modeSel));
        modeHint.textContent = DASHBOARD_MODE_HINTS[modeSel.value] || '';
        dashSettingsEl.appendChild(modeHint);

        const matchInp = document.createElement('input');
        matchInp.type = 'text';
        matchInp.className = 'dash-match-input';
        matchInp.spellcheck = false;
        matchInp.placeholder = '.*run_.*\\.csv$';
        matchInp.value = layoutDraft.match || '';
        const matchHint = el('div', 'dash-inspector-hint');
        function syncMatchHint() {
            const err = matchPatternError(matchInp.value.trim());
            matchHint.textContent = matchFieldHint(err);
            matchHint.classList.toggle('dash-field-error', !!err);
            matchInp.setAttribute('aria-invalid', err ? 'true' : 'false');
        }
        matchInp.addEventListener('input', function () {
            layoutDraft.match = matchInp.value;
            payload.match = matchInp.value;
            syncMatchHint();
            markLayoutDirty();
        });
        dashSettingsEl.appendChild(field('Match', matchInp));
        dashSettingsEl.appendChild(matchHint);
        syncMatchHint();
    }

    function applyDashboardColumns(n) {
        if (!layoutDraft) {
            return;
        }
        const base = layoutMetaSnapshot ? columnRaw(layoutMetaSnapshot.columns) : null;
        const baseShown = layoutApi().effectiveDashboardColumns(base == null ? undefined : base);
        const next = n === baseShown ? base : n;
        const cur = columnRaw(layoutDraft.columns);
        if (cur === next) {
            return;
        }
        if (next == null) {
            delete layoutDraft.columns;
            delete payload.columns;
        } else {
            layoutDraft.columns = next;
            payload.columns = next;
        }
        markLayoutDirty();
        editWidgetSnapshots = null;
        scheduleRenderDashboard(true);
    }

    function enterEdit() {
        if (!isEditorEnabled() || isEditing()) {
            return;
        }
        layoutDraft = {
            widgets: ensureDraftIds(cloneWidgets(payload.widgets || [])),
            columns: payload.columns,
            layout: payload.layout,
            x: payload.x,
            title: payload.title || '',
            match: payload.match || '',
            mode: payload.mode || 'per-file'
        };
        layoutSnapshot = cloneWidgets(layoutDraft.widgets);
        layoutMetaSnapshot = captureLayoutMeta(layoutDraft);
        layoutDirty = false;
        selectedWidgetIndex = layoutDraft.widgets.length ? 0 : -1;
        editWidgetSnapshots = null;
        payload.widgets = layoutDraft.widgets;
        if (vscode) {
            vscode.postMessage({ command: 'dashboardEditDirty', dirty: false });
        }
        syncEditorChrome();
        rerenderKeepingCache();
    }

    function restoreLayoutSnapshot() {
        if (!payload) {
            return;
        }
        if (layoutSnapshot) {
            const widgets = cloneWidgets(layoutSnapshot);
            payload.widgets = widgets;
            if (layoutDraft) {
                layoutDraft.widgets = widgets;
            }
        }
        if (layoutMetaSnapshot && layoutDraft) {
            layoutDraft.title = layoutMetaSnapshot.title;
            layoutDraft.match = layoutMetaSnapshot.match;
            layoutDraft.mode = layoutMetaSnapshot.mode;
            if (layoutMetaSnapshot.columns == null) {
                delete layoutDraft.columns;
                delete payload.columns;
            } else {
                layoutDraft.columns = layoutMetaSnapshot.columns;
                payload.columns = layoutMetaSnapshot.columns;
            }
            payload.title = layoutMetaSnapshot.title || payload.name || '';
            payload.match = layoutMetaSnapshot.match;
            payload.mode = layoutMetaSnapshot.mode;
            if (titleEl) {
                titleEl.textContent = payload.title || payload.name || 'Dashboard';
            }
        }
    }

    function exitEdit(opts) {
        const discard = opts && opts.discard;
        if (layoutDirty && !discard) {
            return;
        }
        if (discard) {
            restoreLayoutSnapshot();
        }
        layoutDraft = null;
        layoutSnapshot = null;
        layoutMetaSnapshot = null;
        editWidgetSnapshots = null;
        layoutDirty = false;
        selectedWidgetIndex = -1;
        document.body.classList.remove('dash-editing');
        if (vscode) {
            vscode.postMessage({ command: 'dashboardEditDirty', dirty: false });
        }
        syncEditorChrome();
        rerenderKeepingCache();
    }

    function promptLeaveEdit() {
        if (!layoutDirty) {
            exitEdit({ discard: true });
            return;
        }
        if (!vscode) {
            exitEdit({ discard: true });
            return;
        }
        vscode.postMessage({ command: 'confirmDiscardLayout' });
    }

    function saveLayoutDraft() {
        if (!layoutDraft || !vscode) {
            return;
        }
        const ephemeral = !!(payload.editor && payload.editor.ephemeral);
        const matchNow = (layoutDraft.match || '').trim();
        const matchErr = matchPatternError(matchNow);
        if (matchErr) {
            if (infoEl) {
                infoEl.textContent = 'Match: ' + matchErr;
            }
            return;
        }
        layoutDraft.match = matchNow;
        payload.match = matchNow;
        const saveSeq = ++layoutSaveSeq;
        const cols = layoutApi().effectiveDashboardColumns(
            layoutDraft.columns != null ? layoutDraft.columns : (payload && payload.columns)
        );
        layoutDraft.widgets = layoutApi().clampWidgetSpans(layoutDraft.widgets, cols);
        payload.widgets = layoutDraft.widgets;
        const titleNow = (layoutDraft.title || '').trim();
        const titleEdited = titleNow !== '' && titleNow !== (payload.name || '');
        vscode.postMessage({
            command: ephemeral ? 'saveDashboardLayoutAs' : 'saveDashboardLayout',
            name: payload.name,
            suggestedName: payload.title || payload.name,
            widgets: layoutDraft.widgets,
            columns: layoutDraft.columns,
            layout: layoutDraft.layout,
            x: layoutDraft.x,
            title: layoutDraft.title,
            titleEdited: titleEdited,
            match: layoutDraft.match || '',
            mode: layoutDraft.mode || 'per-file',
            saveSeq: saveSeq
        });
    }

    function cancelLayoutDraft() {
        exitEdit({ discard: true });
    }

    function moveSelected(delta) {
        if (!layoutDraft) {
            return;
        }
        const from = selectedWidgetIndex;
        const to = from + delta;
        if (from < 0 || to < 0 || to >= layoutDraft.widgets.length) {
            return;
        }
        const list = layoutDraft.widgets;
        const item = list.splice(from, 1)[0];
        list.splice(to, 0, item);
        selectedWidgetIndex = to;
        payload.widgets = list;
        markLayoutDirty();
        rerenderKeepingCache();
    }

    function bumpSpan(delta) {
        if (!layoutDraft || selectedWidgetIndex < 0) {
            return;
        }
        const w = layoutDraft.widgets[selectedWidgetIndex];
        const cols = layoutColumnCap();
        const minS = effectiveMinSpan(w, cols);
        const cur = Math.min(cols, Math.max(minS, Number(w.span) || minS));
        const next = Math.min(cols, Math.max(minS, cur + delta));
        w.span = next;
        markLayoutDirty();
        rerenderKeepingCache();
    }

    function duplicateSelected() {
        if (!layoutDraft || selectedWidgetIndex < 0) {
            return;
        }
        const copy = cloneWidgets([layoutDraft.widgets[selectedWidgetIndex]])[0];
        delete copy.id;
        layoutDraft.widgets.splice(selectedWidgetIndex + 1, 0, copy);
        ensureDraftIds(layoutDraft.widgets);
        selectedWidgetIndex = selectedWidgetIndex + 1;
        payload.widgets = layoutDraft.widgets;
        markLayoutDirty();
        rerenderKeepingCache();
    }

    function deleteSelected() {
        if (!layoutDraft || selectedWidgetIndex < 0) {
            return;
        }
        layoutDraft.widgets.splice(selectedWidgetIndex, 1);
        if (selectedWidgetIndex >= layoutDraft.widgets.length) {
            selectedWidgetIndex = layoutDraft.widgets.length - 1;
        }
        payload.widgets = layoutDraft.widgets;
        markLayoutDirty();
        rerenderKeepingCache();
    }

    function firstTable() {
        const files = (payload && payload.files) || [];
        for (let i = 0; i < files.length; i++) {
            if (tableCache[files[i]]) {
                return tableCache[files[i]];
            }
        }
        const keys = Object.keys(tableCache);
        return keys.length ? tableCache[keys[0]] : null;
    }

    function numericHeaders(table) {
        const headers = (table && table.headers) || [];
        const types = (table && table.columnTypes) || {};
        const out = [];
        for (let i = 0; i < headers.length; i++) {
            const h = headers[i];
            if (!h || h === '<Row>' || String(h).indexOf("'") >= 0) {
                continue;
            }
            if (types[h] === 'number' || types[h] === undefined) {
                out.push(h);
            }
        }
        return out;
    }

    function renderOutline() {
        if (!outlineEl || !layoutDraft) {
            return;
        }
        outlineEl.innerHTML = '';
        for (let i = 0; i < layoutDraft.widgets.length; i++) {
            const w = layoutDraft.widgets[i];
            const li = el('li');
            li.setAttribute('draggable', 'true');
            if (i === selectedWidgetIndex) {
                li.classList.add('selected');
            }
            li.appendChild(el('span', 'ol-type', w.type || '?'));
            li.appendChild(document.createTextNode(widgetLabel(w)));
            li.addEventListener('click', (function (idx) {
                return function () { selectWidget(idx); };
            })(i));
            li.addEventListener('dragstart', (function (idx) {
                return function (ev) {
                    dragFromIndex = idx;
                    dragKpiFrom = -1;
                    dragInProgress = true;
                    if (ev.dataTransfer) {
                        ev.dataTransfer.setData('text/plain', String(idx));
                        ev.dataTransfer.effectAllowed = 'move';
                    }
                };
            })(i));
            li.addEventListener('dragend', function () {
                dragInProgress = false;
                dragFromIndex = -1;
            });
            li.addEventListener('dragover', function (ev) { ev.preventDefault(); });
            li.addEventListener('drop', (function (idx) {
                return function (ev) {
                    ev.preventDefault();
                    if (dragFromIndex < 0 || dragFromIndex === idx) {
                        return;
                    }
                    const item = layoutDraft.widgets.splice(dragFromIndex, 1)[0];
                    layoutDraft.widgets.splice(idx, 0, item);
                    selectedWidgetIndex = idx;
                    payload.widgets = layoutDraft.widgets;
                    markLayoutDirty();
                    rerenderKeepingCache();
                };
            })(i));
            outlineEl.appendChild(li);
        }
    }

    function colExprJs(name) {
        return "col('" + String(name).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "')";
    }

    function inspectableHeaders(table) {
        const headers = (table && table.headers) || [];
        const out = [];
        for (let i = 0; i < headers.length; i++) {
            const h = headers[i];
            if (!h || h === '<Row>' || String(h).indexOf("'") >= 0) {
                continue;
            }
            out.push(h);
        }
        return out;
    }

    const numericHeaderCache = new WeakMap();

    function isNumericHeader(table, name) {
        if (!table || !name) {
            return false;
        }
        let set = numericHeaderCache.get(table);
        if (!set) {
            set = new Set(numericHeaders(table));
            numericHeaderCache.set(table, set);
        }
        return set.has(name);
    }

    function selectedDraftWidget() {
        if (!layoutDraft || selectedWidgetIndex < 0) {
            return null;
        }
        return layoutDraft.widgets[selectedWidgetIndex] || null;
    }

    function normalizeNewWidget(w) {
        const cols = layoutColumnCap();
        if (w.minSpan == null && typeMinSpan(w.type) > 1) {
            w.minSpan = typeMinSpan(w.type);
        }
        const fullBleed = typeMinSpan(w.type) > 1 ||
            w.type === 'plot' || w.type === 'grid' || w.type === 'markdown' || w.type === 'events';
        const desired = w.span != null ? Number(w.span) : (fullBleed ? cols : 1);
        w.span = layoutApi().setWidgetSpan(w, desired, cols).span;
        return w;
    }

    function insertDraftWidget(w) {
        if (!layoutDraft) {
            return;
        }
        const at = nextInsertIndex();
        layoutDraft.widgets.splice(at, 0, normalizeNewWidget(w));
        ensureDraftIds(layoutDraft.widgets);
        selectedWidgetIndex = at;
        insertAtIndex = at + 1;
        inspectorPending = null;
        payload.widgets = layoutDraft.widgets;
        markLayoutDirty();
        rerenderKeepingCache();
    }

    function recipeStatReducer(value) {
        const m = String(value || '').match(/^(max|min|mean)\(col\('[^']*'\)\)$/);
        return m ? m[1] : '';
    }

    function replaceRecipeCol(expr, from, to) {
        if (!expr || !from || from === to) {
            return expr;
        }
        return String(expr).split(colExprJs(from)).join(colExprJs(to));
    }

    function replaceLabelPrefix(label, oldName, nextName) {
        if (!label || !oldName || String(label).indexOf(oldName) !== 0) {
            return label;
        }
        const after = String(label).charAt(oldName.length);
        if (after && /[A-Za-z0-9_]/.test(after)) {
            return label;
        }
        return nextName + String(label).slice(oldName.length);
    }

    function checkPrimaryColumn(w) {
        if (!w) {
            return '';
        }
        if (w.limits && w.limits.column) {
            return w.limits.column;
        }
        if (w.timing && w.timing.column) {
            return w.timing.column;
        }
        if (w.when && w.when.measure && w.when.measure.column) {
            return w.when.measure.column;
        }
        const m = String(w.value || '').match(/col\('([^']+)'\)/);
        return m ? m[1] : '';
    }

    function recipeEventsValue(value, col) {
        const v = String(value || '');
        if (/^transitions\(col\('[^']*'\)\)$/.test(v)) {
            return 'transitions(' + colExprJs(col) + ')';
        }
        const crossings = v.match(/^crossings\(col\('[^']*'\),\s*(-?\d+(?:\.\d+)?)\)$/);
        if (crossings) {
            return 'crossings(' + colExprJs(col) + ', ' + crossings[1] + ')';
        }
        return '';
    }

    function retargetWidgetColumn(w, col) {
        if (!w || !col) {
            return;
        }
        let changed = false;
        if (w.type === 'plot' || w.type === 'gate') {
            w.y = [col];
            if (w.limits && (w.limits.min != null || w.limits.max != null)) {
                w.limits.column = col;
            }
            if (w.type === 'gate' && !w.title) {
                w.title = 'Peak ' + col;
            }
            changed = true;
        } else if (w.type === 'check') {
            const old = checkPrimaryColumn(w);
            if (w.limits && (w.limits.min != null || w.limits.max != null || w.limits.column)) {
                w.limits.column = col;
                changed = true;
            }
            if (w.timing && w.timing.column) {
                w.timing.column = col;
                changed = true;
            }
            if (w.when && w.when.measure && w.when.measure.column) {
                w.when.measure.column = col;
                changed = true;
            }
            if (old && old !== col) {
                if (w.value) {
                    const next = replaceRecipeCol(w.value, old, col);
                    if (next !== w.value) {
                        w.value = next;
                        changed = true;
                    }
                }
                if (w.detail) {
                    const nextDetail = replaceRecipeCol(w.detail, old, col);
                    if (nextDetail !== w.detail) {
                        w.detail = nextDetail;
                        changed = true;
                    }
                }
                const nextLabel = replaceLabelPrefix(w.label, old, col);
                if (nextLabel !== w.label) {
                    w.label = nextLabel;
                    changed = true;
                }
            }
        } else if (w.type === 'stat') {
            const fn = recipeStatReducer(w.value);
            if (fn) {
                w.value = fn + '(' + colExprJs(col) + ')';
                if (!w.label || /^(Peak|Min|Mean) /.test(w.label)) {
                    w.label = (fn === 'max' ? 'Peak ' : fn === 'min' ? 'Min ' : 'Mean ') + col;
                }
                changed = true;
            }
        } else if (w.type === 'events') {
            const next = recipeEventsValue(w.value, col);
            if (next) {
                w.value = next;
                changed = true;
            }
        }
        if (changed) {
            scheduleInspectorApply();
        }
    }

    function togglePlotOrGridColumn(w, col, on) {
        if (w.type === 'plot' || w.type === 'gate') {
            const ys = Array.isArray(w.y) ? w.y.slice() : [];
            const ix = ys.indexOf(col);
            if (on && ix < 0) {
                ys.push(col);
            } else if (!on && ix >= 0) {
                ys.splice(ix, 1);
            }
            w.y = ys;
            if (w.type === 'gate' && ys[0]) {
                if (w.limits) {
                    w.limits.column = ys[0];
                }
                if (w.timing) {
                    w.timing.column = ys[0];
                }
            }
        } else if (w.type === 'grid') {
            if (!w.userOptions) {
                w.userOptions = {};
            }
            const vis = Array.isArray(w.userOptions.visibleColumns)
                ? w.userOptions.visibleColumns.slice()
                : gridColumnHeaders(firstTable());
            const ix = vis.indexOf(col);
            if (on && ix < 0) {
                vis.push(col);
            } else if (!on && ix >= 0) {
                vis.splice(ix, 1);
            }
            w.userOptions.visibleColumns = vis;
        }
        scheduleInspectorApply();
    }

    function gridColumnHeaders(table) {
        const headers = (table && table.headers) || [];
        const out = [];
        for (let i = 0; i < headers.length; i++) {
            const h = headers[i];
            if (!h || h === '<Row>') {
                continue;
            }
            out.push(h);
        }
        return out;
    }

    function widgetBoundColumns(w) {
        if (!w) {
            return [];
        }
        if (w.type === 'grid') {
            if (w.userOptions && Array.isArray(w.userOptions.visibleColumns)) {
                return w.userOptions.visibleColumns.slice();
            }
            return gridColumnHeaders(firstTable());
        }
        const out = [];
        if (Array.isArray(w.y)) {
            for (let i = 0; i < w.y.length; i++) {
                if (w.y[i]) {
                    out.push(w.y[i]);
                }
            }
        }
        if (w.limits && w.limits.column) {
            out.push(w.limits.column);
        }
        if (w.timing && w.timing.column) {
            out.push(w.timing.column);
        }
        if (w.when && w.when.measure && w.when.measure.column) {
            out.push(w.when.measure.column);
        }
        if (w.when && w.when.window && w.when.window.column) {
            out.push(w.when.window.column);
        }
        const val = String(w.value || '');
        const re = /col\('([^']+)'\)/g;
        let m;
        while ((m = re.exec(val))) {
            out.push(m[1]);
        }
        const uniq = [];
        for (let i = 0; i < out.length; i++) {
            if (uniq.indexOf(out[i]) < 0) {
                uniq.push(out[i]);
            }
        }
        return uniq;
    }

    function nextInsertIndex() {
        const n = layoutDraft && layoutDraft.widgets ? layoutDraft.widgets.length : 0;
        if (insertAtIndex == null) {
            return n;
        }
        return Math.max(0, Math.min(n, insertAtIndex));
    }

    /**
     * Document-order slot nearest a canvas click. A click below the last row
     * appends; a click above the first row inserts at the start; otherwise the
     * nearest card's near edge decides before vs after.
     */
    function insertIndexAtPoint(x, y) {
        const nodes = editorWidgetNodes();
        const items = [];
        for (let i = 0; i < nodes.length; i++) {
            const idx = editIndexOf(nodes[i]);
            if (idx < 0) {
                continue;
            }
            items.push({ idx: idx, rect: nodes[i].getBoundingClientRect() });
        }
        items.sort(function (a, b) { return a.idx - b.idx; });
        if (!items.length) {
            return 0;
        }
        let minTop = Infinity;
        let maxBottom = -Infinity;
        for (let i = 0; i < items.length; i++) {
            minTop = Math.min(minTop, items[i].rect.top);
            maxBottom = Math.max(maxBottom, items[i].rect.bottom);
        }
        if (y > maxBottom + 8) {
            return items[items.length - 1].idx + 1;
        }
        if (y < minTop - 8) {
            return items[0].idx;
        }
        let best = items[0];
        let bestDist = Infinity;
        for (let i = 0; i < items.length; i++) {
            const r = items[i].rect;
            const dx = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
            const dy = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
            const dist = dx * dx + dy * dy;
            if (dist < bestDist) {
                bestDist = dist;
                best = items[i];
            }
        }
        const midX = (best.rect.left + best.rect.right) / 2;
        const midY = (best.rect.top + best.rect.bottom) / 2;
        const sameRow = y >= best.rect.top - 12 && y <= best.rect.bottom + 12;
        const before = sameRow ? x < midX : y < midY;
        return before ? best.idx : best.idx + 1;
    }

    function deselectWidget(point) {
        if (point && layoutDraft) {
            insertAtIndex = insertIndexAtPoint(point.x, point.y);
        } else if (selectedWidgetIndex >= 0) {
            insertAtIndex = selectedWidgetIndex + 1;
        }
        selectedWidgetIndex = -1;
        inspectorPending = null;
        paintSelectionChrome();
        scheduleInspectorPaint();
    }

    function insertAnchorPhrase() {
        if (!layoutDraft || !layoutDraft.widgets) {
            return 'at the end';
        }
        const at = nextInsertIndex();
        const list = layoutDraft.widgets;
        if (at <= 0) {
            return 'at the start';
        }
        if (at >= list.length) {
            return 'at the end';
        }
        const prev = list[at - 1];
        const name = (prev && (prev.title || prev.label)) || (prev && prev.type) || 'the previous card';
        return 'after ' + name;
    }

    function renderPalette() {
        if (!paletteListEl) {
            return;
        }
        paletteListEl.innerHTML = '';
        const addBtn = function (label, factory) {
            const b = el('button', 'dash-palette-item');
            b.type = 'button';
            b.textContent = label;
            b.addEventListener('click', function () {
                insertDraftWidget(factory());
            });
            paletteListEl.appendChild(b);
        };
        addBtn('Markdown', function () {
            return { type: 'markdown', span: layoutColumnCap(), text: '### Note' };
        });
        addBtn('Grid', function () {
            return { type: 'grid', span: layoutColumnCap(), title: 'Data' };
        });
        addBtn('Verdict', function () {
            return { type: 'verdict', span: layoutColumnCap(), minSpan: 3, title: 'Overall acceptance' };
        });
        addBtn('Rollup', function () {
            if (layoutDraft && layoutDraft.widgets) {
                ensureDraftIds(layoutDraft.widgets);
            }
            const ids = [];
            const list = layoutDraft && layoutDraft.widgets ? layoutDraft.widgets : [];
            for (let i = 0; i < list.length; i++) {
                if (isRollupTarget(list[i]) && list[i].id) {
                    ids.push(list[i].id);
                }
            }
            const card = { type: 'rollup', span: layoutColumnCap(), minSpan: 3, title: 'Rollup' };
            if (ids.length) {
                card.widgets = ids;
            }
            return card;
        });
        addBtn('KPIs', function () {
            return { type: 'kpis', span: layoutColumnCap(), minSpan: 3, items: [
                { type: 'stat', label: 'Rows', value: 'data.rowCount' }
            ] };
        });
        const gateBtn = el('button', 'dash-palette-item');
        gateBtn.type = 'button';
        gateBtn.textContent = 'Gate card';
        gateBtn.title = 'Opens the Gate card recipe. Set the limit, then Add widget.';
        gateBtn.addEventListener('click', function () {
            if (!inspectorColumn) {
                inspectorColumn = preferredRecipeColumn() || null;
            }
            recipeDraft = { kind: 'gate', variant: 'max', params: {} };
            deselectWidget();
        });
        paletteListEl.appendChild(gateBtn);
        addBtn('Compare', function () {
            const col = preferredRecipeColumn();
            const expr = col ? ('max(' + colExprJs(col) + ')') : 'data.rowCount';
            return {
                type: 'compare',
                span: layoutColumnCap(),
                title: 'Compare',
                columns: [{ label: col ? ('Peak ' + col) : 'Rows', expr: expr, format: '2' }]
            };
        });
    }

    function field(label, input) {
        const wrap = el('div', 'dash-inspector-field');
        wrap.appendChild(el('label', null, label));
        wrap.appendChild(input);
        return wrap;
    }

    function recipeBlock(title) {
        const box = el('div', 'dash-recipe-block');
        box.appendChild(el('h4', null, title));
        return box;
    }

    function quoteJs(value) {
        return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
    }

    function compareOpParam() {
        return {
            key: 'op',
            label: 'Operator',
            select: layoutApi().COMPARE_OP_CHOICES,
            default: '=='
        };
    }

    function eqLit(raw, numeric) {
        const text = raw == null ? '' : String(raw).trim();
        if (numeric && text && Number.isFinite(Number(text))) {
            return String(Number(text));
        }
        return quoteJs(text);
    }

    function preferredRecipeColumn() {
        if (inspectorColumn) {
            return inspectorColumn;
        }
        const table = firstTable();
        const headers = inspectableHeaders(table);
        for (let i = 0; i < headers.length; i++) {
            if (isNumericHeader(table, headers[i])) {
                return headers[i];
            }
        }
        return headers[0] || '';
    }

    /** Number when the selected column is numeric and the text parses; otherwise the trimmed string. */
    function recipeScalar(raw, numeric) {
        const text = raw == null ? '' : String(raw).trim();
        if (!text) {
            return '';
        }
        if (numeric && Number.isFinite(Number(text))) {
            return Number(text);
        }
        return text;
    }

    /** Finite decimal text becomes a number; everything else stays a string (PASS, RUN, …). */
    function recipeToken(raw) {
        const text = raw == null ? '' : String(raw).trim();
        if (text && /^-?\d+(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text))) {
            return Number(text);
        }
        return text;
    }

    function recipeSequence(raw, numeric) {
        const parts = String(raw || '').split(',');
        const out = [];
        for (let i = 0; i < parts.length; i++) {
            const token = recipeScalar(parts[i], numeric);
            if (token !== '') {
                out.push(token);
            }
        }
        return out;
    }

    function assignFinite(obj, key, value) {
        if (Number.isFinite(value)) {
            obj[key] = value;
        }
    }

    function firstTablePath() {
        const files = (payload && payload.files) || [];
        for (let i = 0; i < files.length; i++) {
            if (tableCache[files[i]]) {
                return files[i];
            }
        }
        return files[0] || '';
    }

    function recipeFileChoices() {
        const files = (payload && payload.files) || [];
        const labels = disambiguateFilePaths(files);
        const out = [];
        for (let i = 0; i < files.length; i++) {
            if (labels[i]) {
                out.push({ value: labels[i], label: labels[i] });
            }
        }
        return out;
    }

    /** Source string for the table the column list is drawn from. */
    function recipeMeasureSource() {
        const path = firstTablePath();
        const files = (payload && payload.files) || [];
        const labels = disambiguateFilePaths(files);
        const ix = files.indexOf(path);
        if (ix >= 0 && labels[ix]) {
            return labels[ix];
        }
        return path ? basenameOf(path) : '';
    }

    /** Prefer a file other than the measure file so a cross-file window is the default. */
    function recipeWindowSourceDefault() {
        const choices = recipeFileChoices();
        if (!choices.length) {
            return '';
        }
        const measure = recipeMeasureSource();
        for (let i = 0; i < choices.length; i++) {
            if (choices[i].value !== measure) {
                return choices[i].value;
            }
        }
        return choices[0].value;
    }

    function limitsBandReady(v) {
        if (!(v.min <= v.max)) {
            return false;
        }
        if (Number.isFinite(v.warnMin) && v.warnMin < v.min) {
            return false;
        }
        if (Number.isFinite(v.warnMax) && v.warnMax > v.max) {
            return false;
        }
        if (Number.isFinite(v.warnMin) && Number.isFinite(v.warnMax) && v.warnMin > v.warnMax) {
            return false;
        }
        return true;
    }

    function enterReady(v) {
        return !Number.isFinite(v.warnWithin) || v.warnWithin <= v.within;
    }

    function holdReady(v) {
        if (Number.isFinite(v.holdMax) && v.holdMin > v.holdMax) {
            return false;
        }
        if (Number.isFinite(v.warnHoldMin) && v.warnHoldMin < v.holdMin) {
            return false;
        }
        return true;
    }

    function gapReady(v) {
        return !Number.isFinite(v.warnGapMax) || v.warnGapMax <= v.gapMax;
    }

    function whenReady(v) {
        if (!recipeMeasureSource()) {
            return false;
        }
        const hasMin = Number.isFinite(v.min);
        const hasMax = Number.isFinite(v.max);
        if (!hasMin && !hasMax) {
            return false;
        }
        if (hasMin && hasMax && v.min > v.max) {
            return false;
        }
        if (Number.isFinite(v.warnMin) && hasMin && v.warnMin < v.min) {
            return false;
        }
        if (Number.isFinite(v.warnMax) && hasMax && v.warnMax > v.max) {
            return false;
        }
        if (Number.isFinite(v.warnMin) && Number.isFinite(v.warnMax) && v.warnMin > v.warnMax) {
            return false;
        }
        return true;
    }

    /**
     * Column recipes. `numeric: true` is numeric columns only, `false` is
     * categorical only, omitted means both. `expr` builds a sandboxed expression
     * from col('…') text plus the form values.
     */
    function recipeCatalog(kind) {
        if (kind === 'stat') {
            return [
                { id: 'max', label: 'Peak (max)', numeric: true, format: '2',
                    title: function (col) { return 'Peak ' + col; },
                    expr: function (c) { return 'max(' + c + ')'; } },
                { id: 'min', label: 'Min', numeric: true,
                    title: function (col) { return 'Min ' + col; },
                    expr: function (c) { return 'min(' + c + ')'; } },
                { id: 'mean', label: 'Mean', numeric: true,
                    title: function (col) { return 'Mean ' + col; },
                    expr: function (c) { return 'mean(' + c + ')'; } },
                { id: 'median', label: 'Median', numeric: true,
                    title: function (col) { return 'Median ' + col; },
                    expr: function (c) { return 'median(' + c + ')'; } },
                { id: 'std', label: 'Std dev (population)', numeric: true,
                    title: function (col) { return 'Std ' + col; },
                    expr: function (c) { return 'std(' + c + ')'; } },
                { id: 'stdSample', label: 'Std dev (sample)', numeric: true,
                    title: function (col) { return 'Sample std ' + col; },
                    expr: function (c) { return 'stdSample(' + c + ')'; } },
                { id: 'variance', label: 'Variance', numeric: true,
                    title: function (col) { return 'Variance ' + col; },
                    expr: function (c) { return 'variance(' + c + ')'; } },
                { id: 'sum', label: 'Sum', numeric: true,
                    title: function (col) { return 'Sum ' + col; },
                    expr: function (c) { return 'sum(' + c + ')'; } },
                { id: 'count', label: 'Finite count', numeric: true, format: '0',
                    title: function (col) { return 'Count ' + col; },
                    expr: function (c) { return 'count(' + c + ')'; } },
                { id: 'percentile', label: 'Percentile', numeric: true,
                    params: [{ key: 'p', label: 'Percent (0–100)', placeholder: '95', default: '95' }],
                    title: function (col, v) { return 'P' + v.p + ' ' + col; },
                    expr: function (c, v) { return 'percentile(' + c + ', ' + v.p + ')'; },
                    ready: function (v) { return v.p >= 0 && v.p <= 100; } },
                { id: 'first', label: 'First value', numeric: true,
                    title: function (col) { return 'First ' + col; },
                    expr: function (c) { return c + '[0]'; } },
                { id: 'latest', label: 'Latest value', numeric: true,
                    title: function (col) { return 'Latest ' + col; },
                    expr: function (c) { return c + '[data.rowCount - 1]'; } },
                { id: 'range', label: 'Range (max − min)', numeric: true,
                    title: function (col) { return 'Range ' + col; },
                    expr: function (c) { return 'max(' + c + ') - min(' + c + ')'; } },
                { id: 'slope', label: 'Slope vs X', numeric: true,
                    title: function (col) { return 'Slope ' + col; },
                    expr: function (c) { return 'linfit(' + c + ').slope'; } },
                { id: 'r2', label: 'Fit R²', numeric: true,
                    title: function (col) { return 'R² ' + col; },
                    expr: function (c) { return 'linfit(' + c + ').r2'; } },
                { id: 'corr', label: 'Correlation', numeric: true,
                    params: [{ key: 'other', label: 'Against', columns: 'numeric' }],
                    title: function (col, v) { return col + ' vs ' + v.other; },
                    expr: function (c, v) { return 'corr(' + c + ', ' + colExprJs(v.other) + ')'; } },
                { id: 'crossCount', label: 'Crossing count', numeric: true, format: '0',
                    params: [{ key: 'level', label: 'Level' }],
                    title: function (col) { return col + ' crossings'; },
                    expr: function (c, v) { return 'crossings(' + c + ', ' + v.level + ').length'; } },
                { id: 'firstCross', label: 'First crossing (x)', numeric: true,
                    params: [{ key: 'level', label: 'Level' }],
                    title: function (col) { return 'First cross ' + col; },
                    expr: function (c, v) { return 'firstCross(' + c + ', ' + v.level + ')?.x'; } },
                { id: 'lastCross', label: 'Last crossing (x)', numeric: true,
                    params: [{ key: 'level', label: 'Level' }],
                    title: function (col) { return 'Last cross ' + col; },
                    expr: function (c, v) { return 'lastCross(' + c + ', ' + v.level + ')?.x'; } },
                { id: 'transitions', label: 'Transition count', format: '0',
                    title: function (col) { return col + ' transitions'; },
                    expr: function (c) { return 'transitions(' + c + ').length'; } },
                { id: 'states', label: 'States in path', format: '0',
                    title: function (col) { return col + ' states'; },
                    expr: function (c) { return 'statePath(' + c + ').length'; } },
                { id: 'dwell', label: 'Total dwell',
                    params: [{ key: 'value', label: 'Value', text: true }],
                    title: function (col, v) { return col + ' dwell ' + v.value; },
                    expr: function (c, v) { return 'dwell(' + c + ', ' + eqLit(v.value, v.numeric) + ')'; } },
                { id: 'maxDwell', label: 'Longest dwell',
                    params: [{ key: 'value', label: 'Value', text: true }],
                    title: function (col, v) { return col + ' longest ' + v.value; },
                    expr: function (c, v) { return 'maxDwell(' + c + ', ' + eqLit(v.value, v.numeric) + ')'; } },
                { id: 'timeUntil', label: 'Time from → to',
                    params: [
                        { key: 'from', label: 'From', text: true },
                        { key: 'to', label: 'To', text: true }
                    ],
                    title: function (col, v) { return col + ' ' + v.from + ' → ' + v.to; },
                    expr: function (c, v) {
                        return 'timeUntil(' + c + ', ' + eqLit(v.from, v.numeric) + ', ' +
                            eqLit(v.to, v.numeric) + ')';
                    } }
            ];
        }
        if (kind === 'check') {
            return [
                { id: 'max', label: '≤ max', numeric: true,
                    params: [
                        { key: 'max', label: 'Max' },
                        { key: 'warnMax', label: 'Warn max (optional)', optional: true }
                    ] },
                { id: 'min', label: '≥ min', numeric: true,
                    params: [
                        { key: 'min', label: 'Min' },
                        { key: 'warnMin', label: 'Warn min (optional)', optional: true }
                    ] },
                { id: 'band', label: 'In band', numeric: true,
                    params: [
                        { key: 'min', label: 'Min' },
                        { key: 'max', label: 'Max' },
                        { key: 'warnMin', label: 'Warn min (optional)', optional: true },
                        { key: 'warnMax', label: 'Warn max (optional)', optional: true }
                    ],
                    ready: limitsBandReady },
                { id: 'equals', label: 'Equals',
                    note: 'Every sample must match. == and != are exact. >, <, <=, and >= compare numbers, or text in dictionary order.',
                    params: [
                        compareOpParam(),
                        { key: 'value', label: 'Value', text: true, placeholder: 'PASS' }
                    ] },
                { id: 'latestEq', label: 'Latest equals',
                    note: 'The last sample must match. == and != are exact. >, <, <=, and >= compare numbers, or text in dictionary order.',
                    params: [
                        compareOpParam(),
                        { key: 'value', label: 'Value', text: true, placeholder: 'COOLDOWN' }
                    ] },
                { id: 'enter', label: 'Enter value within',
                    params: [
                        { key: 'enter', label: 'Enter value', text: true },
                        { key: 'within', label: 'Within' },
                        { key: 'warnWithin', label: 'Warn within (optional)', optional: true }
                    ],
                    ready: enterReady },
                { id: 'hold', label: 'Hold value',
                    params: [
                        { key: 'hold', label: 'Value', text: true },
                        { key: 'holdMin', label: 'Min duration' },
                        { key: 'holdMax', label: 'Max duration (optional)', optional: true },
                        { key: 'warnHoldMin', label: 'Warn min duration (optional)', optional: true }
                    ],
                    ready: holdReady },
                { id: 'sequence', label: 'Sequence',
                    params: [{ key: 'sequence', label: 'Path (comma-separated)', text: true,
                        placeholder: 'IDLE, WARMUP, RUN' }],
                    ready: function (v) {
                        return recipeSequence(v.sequence, v.numeric).length > 0;
                    } },
                { id: 'gap', label: 'Gap (from → to)',
                    params: [
                        { key: 'from', label: 'From', text: true },
                        { key: 'to', label: 'To', text: true },
                        { key: 'gapMax', label: 'Max gap' },
                        { key: 'warnGapMax', label: 'Warn gap (optional)', optional: true }
                    ],
                    ready: gapReady },
                { id: 'crossMax', label: 'Crossing count ≤ N', numeric: true,
                    params: [
                        { key: 'level', label: 'Level' },
                        { key: 'max', label: 'Max count' },
                        { key: 'dir', label: 'Direction', select: ['both', 'rising', 'falling'] }
                    ],
                    ready: function (v) { return v.max >= 0; } },
                { id: 'mono', label: 'Monotonic', numeric: true,
                    params: [{ key: 'dir', label: 'Direction',
                        select: ['nondecreasing', 'increasing', 'nonincreasing', 'decreasing'] }] },
                { id: 'step', label: 'Uniform step', numeric: true,
                    params: [
                        { key: 'dir', label: 'Direction', select: ['increasing', 'decreasing'] },
                        { key: 'step', label: 'Step', placeholder: '1', default: '1' },
                        { key: 'tol', label: 'Tolerance (optional)', optional: true },
                        { key: 'modulus', label: 'Wrap modulus (optional)', optional: true, placeholder: '65536' }
                    ],
                    ready: function (v) {
                        if (!(v.step > 0)) {
                            return false;
                        }
                        if (Number.isFinite(v.tol) && v.tol < 0) {
                            return false;
                        }
                        if (Number.isFinite(v.modulus) && v.modulus <= 0) {
                            return false;
                        }
                        return true;
                    } },
                { id: 'percentile', label: 'Percentile ≤ max', numeric: true,
                    params: [
                        { key: 'p', label: 'Percent (0–100)', placeholder: '95', default: '95' },
                        { key: 'max', label: 'Max' }
                    ],
                    ready: function (v) { return v.p >= 0 && v.p <= 100; } },
                { id: 'when', label: 'During window', numeric: true,
                    note: 'Measure is this column. Window file, column, and equals pick the intervals. Needs a min or a max. Composite mode when the window is another file.',
                    params: [
                        { key: 'windowSource', label: 'Window file', files: true, defaultFile: 'other' },
                        { key: 'windowColumn', label: 'Window column', text: true, placeholder: 'State' },
                        { key: 'equals', label: 'Equals', text: true, placeholder: 'RUN' },
                        { key: 'agg', label: 'Aggregate', select: ['max', 'min', 'mean'], default: 'max' },
                        { key: 'max', label: 'Max', optional: true, placeholder: '125' },
                        { key: 'min', label: 'Min', optional: true },
                        { key: 'warnMax', label: 'Warn max (optional)', optional: true },
                        { key: 'warnMin', label: 'Warn min (optional)', optional: true }
                    ],
                    ready: whenReady }
            ];
        }
        if (kind === 'events') {
            return [
                { id: 'crossings', label: 'Crossings', numeric: true,
                    params: [
                        { key: 'level', label: 'Level' },
                        { key: 'dir', label: 'Direction', select: ['both', 'rising', 'falling'] }
                    ],
                    title: function (col) { return col + ' crossings'; },
                    expr: function (c, v) {
                        return v.dir && v.dir !== 'both'
                            ? 'crossings(' + c + ', ' + v.level + ', ' + quoteJs(v.dir) + ')'
                            : 'crossings(' + c + ', ' + v.level + ')';
                    } },
                { id: 'transitions', label: 'Transitions',
                    title: function (col) { return col + ' transitions'; },
                    expr: function (c) { return 'transitions(' + c + ')'; } },
                { id: 'pulses', label: 'Pulses', numeric: true,
                    params: [{ key: 'level', label: 'Level' }],
                    title: function (col) { return col + ' pulses'; },
                    expr: function (c, v) { return 'pulses(' + c + ', ' + v.level + ')'; } },
                { id: 'peaks', label: 'Peaks', numeric: true,
                    title: function (col) { return col + ' peaks'; },
                    expr: function (c) { return 'peaks(' + c + ')'; } },
                { id: 'plateaus', label: 'Plateaus', numeric: true,
                    params: [{ key: 'tol', label: 'Tolerance', placeholder: '0', optional: true }],
                    title: function (col) { return col + ' plateaus'; },
                    expr: function (c, v) {
                        const tol = Number.isFinite(v.tol) ? v.tol : 0;
                        return 'plateaus(' + c + ', ' + tol + ')';
                    } },
                { id: 'outliers', label: 'Outliers', numeric: true,
                    params: [{ key: 'k', label: 'k·σ', placeholder: '3', optional: true }],
                    title: function (col) { return col + ' outliers'; },
                    expr: function (c, v) {
                        return Number.isFinite(v.k) ? 'outliers(' + c + ', ' + v.k + ')' : 'outliers(' + c + ')';
                    } },
                { id: 'whereAbove', label: 'Samples above', numeric: true,
                    params: [{ key: 'level', label: 'Level' }],
                    title: function (col) { return col + ' above'; },
                    expr: function (c, v) { return 'where(' + c + ', v => v > ' + v.level + ')'; } },
                { id: 'whereBelow', label: 'Samples below', numeric: true,
                    params: [{ key: 'level', label: 'Level' }],
                    title: function (col) { return col + ' below'; },
                    expr: function (c, v) { return 'where(' + c + ', v => v < ' + v.level + ')'; } },
                { id: 'whereEq', label: 'Samples equal to',
                    params: [{ key: 'value', label: 'Value', text: true }],
                    title: function (col, v) { return col + ' = ' + v.value; },
                    expr: function (c, v) {
                        return 'where(' + c + ', v => v === ' + eqLit(v.value, v.numeric) + ')';
                    } },
                { id: 'regions', label: 'Regions equal to',
                    params: [{ key: 'value', label: 'Value', text: true }],
                    title: function (col, v) { return col + ' regions ' + v.value; },
                    expr: function (c, v) {
                        return 'regions(' + c + ', v => v === ' + eqLit(v.value, v.numeric) + ')';
                    } },
                { id: 'step', label: 'Step violations', numeric: true,
                    params: [{ key: 'step', label: 'Expected step' }],
                    title: function (col) { return col + ' step violations'; },
                    expr: function (c, v) { return 'stepViolations(' + c + ', ' + v.step + ')'; } },
                { id: 'mono', label: 'Monotonic breaks', numeric: true,
                    params: [{ key: 'dir', label: 'Direction',
                        select: ['nondecreasing', 'increasing', 'nonincreasing', 'decreasing'] }],
                    title: function (col) { return col + ' monotonic breaks'; },
                    expr: function (c, v) {
                        return v.dir && v.dir !== 'nondecreasing'
                            ? 'monotonicViolations(' + c + ', { direction: ' + quoteJs(v.dir) + ' })'
                            : 'monotonicViolations(' + c + ')';
                    } }
            ];
        }
        if (kind === 'gate') {
            return [
                { id: 'max', label: 'Peak ≤ max + plot', numeric: true,
                    params: [
                        { key: 'max', label: 'Max' },
                        { key: 'warnMax', label: 'Warn max (optional)', optional: true }
                    ] },
                { id: 'min', label: 'Floor ≥ min + plot', numeric: true,
                    params: [
                        { key: 'min', label: 'Min' },
                        { key: 'warnMin', label: 'Warn min (optional)', optional: true }
                    ] },
                { id: 'band', label: 'Band + plot', numeric: true,
                    params: [
                        { key: 'min', label: 'Min' },
                        { key: 'max', label: 'Max' },
                        { key: 'warnMin', label: 'Warn min (optional)', optional: true },
                        { key: 'warnMax', label: 'Warn max (optional)', optional: true }
                    ],
                    ready: limitsBandReady },
                { id: 'enter', label: 'Enter value within + plot',
                    params: [
                        { key: 'enter', label: 'Enter value', text: true },
                        { key: 'within', label: 'Within' },
                        { key: 'warnWithin', label: 'Warn within (optional)', optional: true }
                    ],
                    ready: enterReady }
            ];
        }
        return [
            { id: 'vsx', label: 'vs X', expr: function () { return ''; }, title: function (col) { return col; } }
        ];
    }

    function recipeKinds(hostKind) {
        if (hostKind === 'compare') {
            return [{ id: 'stat', label: 'Stat' }];
        }
        const kinds = [
            { id: 'stat', label: 'Stat' },
            { id: 'check', label: 'Check' }
        ];
        if (hostKind !== 'kpis') {
            kinds.push(
                { id: 'plot', label: 'Plot' },
                { id: 'gate', label: 'Gate card' },
                { id: 'events', label: 'Events' }
            );
        }
        return kinds;
    }

    function recipeVariants(kind, numeric) {
        return recipeCatalog(kind).filter(function (v) {
            return v.numeric == null || v.numeric === numeric;
        });
    }

    function activeRecipeVariant(numeric) {
        const list = recipeVariants(recipeDraft.kind, numeric);
        for (let i = 0; i < list.length; i++) {
            if (list[i].id === recipeDraft.variant) {
                return list[i];
            }
        }
        return list[0] || null;
    }

    function ensureRecipeDraft(numeric, hostKind) {
        const kinds = recipeKinds(hostKind);
        if (!kinds.some(function (k) { return k.id === recipeDraft.kind; })) {
            recipeDraft.kind = 'stat';
            recipeDraft.variant = 'max';
            recipeDraft.params = {};
        }
        const list = recipeVariants(recipeDraft.kind, numeric);
        if (!list.length) {
            recipeDraft.kind = 'stat';
            recipeDraft.variant = recipeVariants('stat', numeric)[0].id;
            recipeDraft.params = {};
            return;
        }
        if (!list.some(function (v) { return v.id === recipeDraft.variant; })) {
            recipeDraft.variant = list[0].id;
            recipeDraft.params = {};
        }
    }

    function recipeParamValues(variant, numeric) {
        const out = { numeric: numeric };
        const params = (variant && variant.params) || [];
        for (let i = 0; i < params.length; i++) {
            const spec = params[i];
            const raw = recipeDraft.params[spec.key];
            const filled = raw == null || raw === '' ? spec.default : raw;
            if (spec.files) {
                const typed = filled == null || filled === '' ? '' : String(filled);
                const choices = recipeFileChoices();
                const fallback = spec.defaultFile === 'other'
                    ? recipeWindowSourceDefault()
                    : ((choices[0] && choices[0].value) || '');
                out[spec.key] = typed || fallback;
            } else if (spec.select) {
                out[spec.key] = filled || spec.select[0];
            } else if (spec.text || spec.columns) {
                out[spec.key] = filled == null ? '' : String(filled);
            } else {
                out[spec.key] = optionalRecipeNumber(filled);
            }
        }
        return out;
    }

    function recipeReady(variant, values) {
        if (!variant) {
            return false;
        }
        const params = variant.params || [];
        for (let i = 0; i < params.length; i++) {
            const spec = params[i];
            if (spec.optional) {
                continue;
            }
            const v = values[spec.key];
            if (spec.text || spec.columns || spec.select || spec.files) {
                if (!String(v || '').trim()) {
                    return false;
                }
            } else if (!Number.isFinite(v)) {
                return false;
            }
        }
        if (variant.ready && !variant.ready(values)) {
            return false;
        }
        return true;
    }

    function insertWidgetOrKpi(widget) {
        const host = selectedDraftWidget();
        if (host && host.type === 'kpis' && (widget.type === 'stat' || widget.type === 'check')) {
            if (!host.items) {
                host.items = [];
            }
            if (host.items.length >= 8) {
                return;
            }
            host.items.push(widget);
            scheduleInspectorApply();
            return;
        }
        if (host && host.type === 'compare' && widget && widget.type === 'stat') {
            if (!Array.isArray(host.columns)) {
                host.columns = [];
            }
            const column = {
                label: widget.label || 'Column',
                expr: widget.value || 'data.rowCount'
            };
            if (widget.format) {
                column.format = widget.format;
            }
            host.columns.push(column);
            renderInspector();
            scheduleInspectorApply();
            return;
        }
        insertDraftWidget(widget);
    }

    function buildRecipeWidget(col, numeric, variant, values) {
        const c = colExprJs(col);
        if (recipeDraft.kind === 'stat') {
            return {
                type: 'stat',
                label: variant.title(col, values),
                value: variant.expr(c, values),
                format: variant.format || '2'
            };
        }
        if (recipeDraft.kind === 'plot') {
            return {
                type: 'plot',
                span: layoutColumnCap(),
                title: col,
                x: payload && payload.x,
                y: [col]
            };
        }
        if (recipeDraft.kind === 'events') {
            return {
                type: 'events',
                span: layoutColumnCap(),
                title: variant.title(col, values),
                value: variant.expr(c, values),
                x: payload && payload.x
            };
        }
        if (recipeDraft.kind === 'check' || recipeDraft.kind === 'gate') {
            const asGate = recipeDraft.kind === 'gate';
            function timingWidget(timing, label) {
                if (!asGate) {
                    return { type: 'check', label: label, timing: timing, format: '1' };
                }
                return {
                    type: 'gate',
                    span: layoutColumnCap(),
                    minSpan: 3,
                    title: label,
                    label: label,
                    x: payload && payload.x,
                    y: [col],
                    timing: timing
                };
            }
            if (variant.id === 'equals' || variant.id === 'latestEq') {
                const token = recipeScalar(values.value, numeric);
                const lit = eqLit(values.value, numeric);
                const latest = variant.id === 'latestEq';
                const opLabel = layoutApi().compareOpLabel(values.op);
                const expr = layoutApi().compareCheckValue(c, lit, values.op, latest);
                return {
                    type: 'check',
                    label: col + (latest ? ' latest ' : ' all ') + opLabel + ' ' + token,
                    value: expr.value,
                    detail: expr.detail
                };
            }
            if (variant.id === 'sequence') {
                const seq = recipeSequence(values.sequence, numeric);
                return timingWidget(
                    { column: col, sequence: seq },
                    col + ' path ' + seq.join(' → ')
                );
            }
            if (variant.id === 'gap') {
                const from = recipeScalar(values.from, numeric);
                const to = recipeScalar(values.to, numeric);
                const timing = { column: col, from: from, to: to, gapMax: values.gapMax };
                assignFinite(timing, 'warnGapMax', values.warnGapMax);
                return timingWidget(timing, col + ' ' + from + ' → ' + to + ' ≤ ' + values.gapMax);
            }
            if (variant.id === 'crossMax') {
                const call = values.dir && values.dir !== 'both'
                    ? 'crossings(' + c + ', ' + values.level + ', ' + quoteJs(values.dir) + ')'
                    : 'crossings(' + c + ', ' + values.level + ')';
                const dirBit = values.dir && values.dir !== 'both' ? values.dir + ' ' : '';
                return {
                    type: 'check',
                    label: col + ' ' + dirBit + 'crossings of ' + values.level + ' ≤ ' + values.max,
                    value: call + '.length <= ' + values.max,
                    detail: call + ".length + ' crossings'"
                };
            }
            if (variant.id === 'mono') {
                const opt = values.dir && values.dir !== 'nondecreasing'
                    ? ', { direction: ' + quoteJs(values.dir) + ' }'
                    : '';
                return {
                    type: 'check',
                    label: col + ' is ' + values.dir,
                    value: 'isMonotonic(' + c + opt + ')',
                    detail: 'monotonicViolations(' + c + opt + ").length + ' breaks'"
                };
            }
            if (variant.id === 'step') {
                const signed = values.dir === 'decreasing' ? -values.step : values.step;
                const optParts = [];
                if (Number.isFinite(values.tol)) {
                    optParts.push('tol: ' + values.tol);
                }
                if (Number.isFinite(values.modulus)) {
                    optParts.push('modulus: ' + values.modulus);
                }
                const opt = optParts.length ? ', { ' + optParts.join(', ') + ' }' : '';
                return {
                    type: 'check',
                    label: col + ' ' + values.dir + ' by ' + values.step,
                    value: 'uniformStep(' + c + ', ' + signed + opt + ')',
                    detail: 'stepViolations(' + c + ', ' + signed + opt + ").length + ' bad steps'"
                };
            }
            if (variant.id === 'percentile') {
                return {
                    type: 'check',
                    label: col + ' p' + values.p + ' ≤ ' + values.max,
                    value: 'percentile(' + c + ', ' + values.p + ') <= ' + values.max,
                    detail: 'percentile(' + c + ', ' + values.p + ')',
                    format: '2'
                };
            }
            if (variant.id === 'when') {
                const measure = {
                    source: recipeMeasureSource(),
                    column: col,
                    agg: values.agg || 'max'
                };
                assignFinite(measure, 'min', values.min);
                assignFinite(measure, 'max', values.max);
                assignFinite(measure, 'warnMin', values.warnMin);
                assignFinite(measure, 'warnMax', values.warnMax);
                const equals = recipeToken(values.equals);
                const windowColumn = String(values.windowColumn || '').trim();
                let bound = '';
                if (Number.isFinite(values.min) && Number.isFinite(values.max)) {
                    bound = ' in [' + values.min + ', ' + values.max + ']';
                } else if (Number.isFinite(values.max)) {
                    bound = ' ≤ ' + values.max;
                } else if (Number.isFinite(values.min)) {
                    bound = ' ≥ ' + values.min;
                }
                return {
                    type: 'check',
                    label: col + ' ' + measure.agg + ' during ' + windowColumn +
                        '=' + equals + bound,
                    when: {
                        window: {
                            source: String(values.windowSource || '').trim(),
                            column: String(values.windowColumn || '').trim(),
                            equals: equals
                        },
                        measure: measure
                    },
                    format: '1'
                };
            }
            if (variant.id === 'enter' || variant.id === 'hold') {
                const timing = { column: col };
                let label = col;
                if (variant.id === 'enter') {
                    timing.enter = numeric && Number.isFinite(Number(values.enter))
                        ? Number(values.enter) : String(values.enter).trim();
                    timing.within = values.within;
                    assignFinite(timing, 'warnWithin', values.warnWithin);
                    label = col + ' enters ' + timing.enter + ' within ' + timing.within;
                } else {
                    timing.hold = numeric && Number.isFinite(Number(values.hold))
                        ? Number(values.hold) : String(values.hold).trim();
                    timing.holdMin = values.holdMin;
                    assignFinite(timing, 'holdMax', values.holdMax);
                    assignFinite(timing, 'warnHoldMin', values.warnHoldMin);
                    label = col + ' holds ' + timing.hold + ' ≥ ' + timing.holdMin;
                    if (Number.isFinite(values.holdMax)) {
                        label += ' ≤ ' + values.holdMax;
                    }
                }
                return timingWidget(timing, label);
            }
            const lim = { column: col };
            if (variant.id === 'max' || variant.id === 'band') {
                lim.max = values.max;
            }
            if (variant.id === 'min' || variant.id === 'band') {
                lim.min = values.min;
            }
            if (Number.isFinite(values.warnMax)) {
                lim.warnMax = values.warnMax;
            }
            if (Number.isFinite(values.warnMin)) {
                lim.warnMin = values.warnMin;
            }
            const label = variant.id === 'max'
                ? (col + ' ≤ ' + values.max)
                : variant.id === 'min'
                    ? (col + ' ≥ ' + values.min)
                    : (col + ' in band');
            if (recipeDraft.kind === 'check') {
                return { type: 'check', label: label, limits: lim, format: '1' };
            }
            lim.label = variant.id === 'min' ? 'min' : 'max';
            return {
                type: 'gate',
                span: layoutColumnCap(),
                minSpan: 3,
                title: variant.id === 'max' ? ('Peak ' + col) : label,
                label: label,
                x: payload && payload.x,
                y: [col],
                limits: lim
            };
        }
        return null;
    }

    function commitRecipe(col, numeric) {
        const variant = activeRecipeVariant(numeric);
        const values = recipeParamValues(variant, numeric);
        if (!recipeReady(variant, values)) {
            return;
        }
        const widget = buildRecipeWidget(col, numeric, variant, values);
        if (widget) {
            insertWidgetOrKpi(widget);
        }
    }

    function optionalRecipeNumber(value) {
        if (typeof value === 'number') {
            return Number.isFinite(value) ? value : NaN;
        }
        if (value == null) {
            return NaN;
        }
        const text = String(value).trim();
        if (!text) {
            return NaN;
        }
        const n = Number(text);
        return Number.isFinite(n) ? n : NaN;
    }

    function renderAddForm(col, table) {
        const numeric = isNumericHeader(table, col);
        const host = selectedDraftWidget();
        const hostKind = host && (host.type === 'kpis' || host.type === 'compare') ? host.type : '';
        ensureRecipeDraft(numeric, hostKind);
        const kinds = recipeKinds(hostKind);
        const variants = recipeVariants(recipeDraft.kind, numeric);
        const variant = activeRecipeVariant(numeric);
        const values = recipeParamValues(variant, numeric);

        const boxTitle = hostKind === 'compare'
            ? 'Add column'
            : (hostKind === 'kpis' ? 'Add to KPI band' : 'Add widget');
        const box = recipeBlock(boxTitle);
        const boxHint = hostKind === 'compare'
            ? 'Adds a column to this compare table, using '
            : (hostKind === 'kpis'
                ? 'Adds an item to this KPI band (max 8), using '
                : 'Adds a new card using ');
        box.appendChild(el('div', 'dash-inspector-hint', boxHint + col + '.'));

        const kindSel = document.createElement('select');
        for (let i = 0; i < kinds.length; i++) {
            const opt = document.createElement('option');
            opt.value = kinds[i].id;
            opt.textContent = kinds[i].label;
            opt.selected = kinds[i].id === recipeDraft.kind;
            kindSel.appendChild(opt);
        }
        kindSel.addEventListener('change', function () {
            recipeDraft.kind = kindSel.value;
            recipeDraft.variant = '';
            recipeDraft.params = {};
            renderInspector();
        });
        if (kinds.length > 1) {
            box.appendChild(field('Kind', kindSel));
        }

        const varSel = document.createElement('select');
        for (let i = 0; i < variants.length; i++) {
            const opt = document.createElement('option');
            opt.value = variants[i].id;
            opt.textContent = variants[i].label;
            opt.selected = variant && variants[i].id === variant.id;
            varSel.appendChild(opt);
        }
        varSel.addEventListener('change', function () {
            recipeDraft.variant = varSel.value;
            recipeDraft.params = {};
            renderInspector();
        });
        box.appendChild(field('Recipe', varSel));
        if (variant && variant.note) {
            box.appendChild(el('div', 'dash-inspector-hint', variant.note));
        }

        const params = (variant && variant.params) || [];
        for (let i = 0; i < params.length; i++) {
            const spec = params[i];
            let input;
            if (spec.files) {
                const choices = recipeFileChoices();
                if (!choices.length) {
                    input = document.createElement('input');
                    input.type = 'text';
                    input.placeholder = 'file.csv';
                    const raw = recipeDraft.params[spec.key];
                    input.value = raw == null || raw === '' ? '' : String(raw);
                } else {
                    input = document.createElement('select');
                    const cur = values[spec.key] || choices[0].value;
                    for (let s = 0; s < choices.length; s++) {
                        const opt = document.createElement('option');
                        opt.value = choices[s].value;
                        opt.textContent = choices[s].label;
                        opt.selected = opt.value === cur;
                        input.appendChild(opt);
                    }
                }
            } else if (spec.select) {
                input = document.createElement('select');
                const cur = values[spec.key] || spec.select[0];
                for (let s = 0; s < spec.select.length; s++) {
                    const opt = document.createElement('option');
                    opt.value = spec.select[s];
                    opt.textContent = spec.select[s];
                    opt.selected = opt.value === cur;
                    input.appendChild(opt);
                }
            } else if (spec.columns === 'numeric') {
                input = document.createElement('select');
                const headers = inspectableHeaders(table);
                const blank = document.createElement('option');
                blank.value = '';
                blank.textContent = 'Select column…';
                input.appendChild(blank);
                for (let h = 0; h < headers.length; h++) {
                    if (headers[h] === col || !isNumericHeader(table, headers[h])) {
                        continue;
                    }
                    const opt = document.createElement('option');
                    opt.value = headers[h];
                    opt.textContent = headers[h];
                    opt.selected = values[spec.key] === headers[h];
                    input.appendChild(opt);
                }
            } else {
                input = document.createElement('input');
                input.type = spec.text ? 'text' : 'number';
                if (spec.placeholder) {
                    input.placeholder = spec.placeholder;
                }
                const raw = recipeDraft.params[spec.key];
                input.value = raw == null || raw === ''
                    ? (spec.default != null ? String(spec.default) : '')
                    : String(raw);
            }
            input.addEventListener('input', (function (key, elInput) {
                return function () {
                    recipeDraft.params[key] = elInput.value;
                    refreshAddButton();
                };
            })(spec.key, input));
            input.addEventListener('change', (function (key, elInput) {
                return function () {
                    recipeDraft.params[key] = elInput.value;
                    refreshAddButton();
                };
            })(spec.key, input));
            box.appendChild(field(spec.label, input));
        }

        const add = el('button', 'dash-edit-mini');
        add.type = 'button';
        add.textContent = hostKind === 'compare' ? 'Add column' : (hostKind === 'kpis' ? 'Add item' : 'Add widget');
        function refreshAddButton() {
            add.disabled = !recipeReady(variant, recipeParamValues(variant, numeric));
        }
        refreshAddButton();
        add.addEventListener('click', function () { commitRecipe(col, numeric); });
        box.appendChild(add);
        inspectorEl.appendChild(box);
    }

    function renderColumnList(table) {
        const wrap = el('div', 'dash-inspector-field');
        wrap.appendChild(el('label', null, 'Columns'));
        const filter = document.createElement('input');
        filter.type = 'search';
        filter.placeholder = 'Filter columns…';
        wrap.appendChild(filter);
        const list = el('div', 'dash-col-list');
        wrap.appendChild(list);
        inspectorEl.appendChild(wrap);
        const host = selectedDraftWidget();
        const headers = host && host.type === 'grid'
            ? gridColumnHeaders(table)
            : inspectableHeaders(table);
        const bound = widgetBoundColumns(host);
        const multi = host && (host.type === 'plot' || host.type === 'gate' || host.type === 'grid');
        function paint(q) {
            list.innerHTML = '';
            const query = String(q || '').toLowerCase();
            for (let i = 0; i < headers.length; i++) {
                const name = headers[i];
                if (query && name.toLowerCase().indexOf(query) < 0) {
                    continue;
                }
                const row = el('div', 'dash-col-row');
                const checked = host && host.type === 'compare'
                    ? inspectorColumn === name
                    : (host ? bound.indexOf(name) >= 0 : inspectorColumn === name);
                if (checked) {
                    row.classList.add('selected');
                }
                if (multi) {
                    const cb = document.createElement('input');
                    cb.type = 'checkbox';
                    cb.checked = bound.indexOf(name) >= 0;
                    cb.addEventListener('click', function (ev) { ev.stopPropagation(); });
                    cb.addEventListener('change', function () {
                        inspectorColumn = name;
                        togglePlotOrGridColumn(host, name, cb.checked);
                    });
                    row.appendChild(cb);
                }
                row.appendChild(document.createTextNode(name));
                row.appendChild(el('span', 'dash-col-kind', isNumericHeader(table, name) ? 'num' : 'cat'));
                row.addEventListener('click', function () {
                    inspectorColumn = name;
                    inspectorPending = null;
                    if (host && (host.type === 'stat' || host.type === 'check' || host.type === 'events')) {
                        retargetWidgetColumn(host, name);
                        renderInspector();
                        return;
                    }
                    if (host && (host.type === 'plot' || host.type === 'gate' || host.type === 'grid' ||
                        host.type === 'kpis' || host.type === 'compare')) {
                        renderInspector();
                        return;
                    }
                    selectedWidgetIndex = -1;
                    paintSelectionChrome();
                    renderInspector();
                });
                list.appendChild(row);
            }
        }
        filter.addEventListener('input', function () { paint(filter.value); });
        paint('');
    }

    function renderWidthRadios(w) {
        const cols = layoutColumnCap();
        const minS = effectiveMinSpan(w, cols);
        const cur = Math.min(cols, Math.max(minS, Number(w.span) || minS));
        const row = el('div', 'dash-width-radios');
        for (let i = 1; i <= cols; i++) {
            const b = el('button', 'dash-width-chip' + (i === cur ? ' selected' : ''));
            b.type = 'button';
            b.textContent = String(i);
            b.disabled = i < minS;
            b.addEventListener('click', function () {
                w.span = i;
                markLayoutDirty();
                rerenderKeepingCache();
            });
            row.appendChild(b);
        }
        if (minS > 1) {
            row.appendChild(el('span', 'dash-width-hint', 'min ' + minS));
        }
        return field('Width', row);
    }

    function decorColumnName(w) {
        if (Array.isArray(w.y) && w.y[0]) {
            return w.y[0];
        }
        if (w.limits && w.limits.column) {
            return w.limits.column;
        }
        return inspectorColumn || '';
    }

    function readSigmaSpec(w) {
        const s = w.sigmaBounds;
        if (!s) {
            return null;
        }
        return Array.isArray(s) ? (s[0] || null) : s;
    }

    function writeSigmaSpec(w, spec) {
        if (!spec) {
            delete w.sigmaBounds;
            return;
        }
        if (Array.isArray(w.sigmaBounds) && w.sigmaBounds.length > 1) {
            w.sigmaBounds = [spec].concat(w.sigmaBounds.slice(1));
        } else {
            w.sigmaBounds = spec;
        }
    }

    /** Swatch preview of the default reference-line stroke (`rgba(255,180,80,0.9)`). */
    const DEFAULT_REFLINE_SWATCH = '#ffb450';
    let reflineColorProbe = null;

    function cssColorToHex(text) {
        const raw = String(text == null ? '' : text).trim();
        if (!raw || typeof document === 'undefined') {
            return '';
        }
        if (!reflineColorProbe) {
            reflineColorProbe = document.createElement('span');
            reflineColorProbe.setAttribute('aria-hidden', 'true');
            reflineColorProbe.style.cssText = 'position:absolute;left:-9999px;visibility:hidden;';
            document.body.appendChild(reflineColorProbe);
        }
        reflineColorProbe.style.color = '';
        reflineColorProbe.style.color = raw;
        if (!reflineColorProbe.style.color) {
            return '';
        }
        const computed = getComputedStyle(reflineColorProbe).color || '';
        const m = computed.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/);
        if (!m) {
            return '';
        }
        let hex = '#';
        for (let i = 1; i <= 3; i++) {
            const n = Math.max(0, Math.min(255, Math.round(Number(m[i]))));
            hex += ('0' + n.toString(16)).slice(-2);
        }
        return hex;
    }

    function syncReflineSwatch(text, swatch) {
        const hex = cssColorToHex(text);
        if (!String(text || '').trim()) {
            swatch.value = DEFAULT_REFLINE_SWATCH;
        } else if (hex) {
            swatch.value = hex;
        }
    }

    function readRefLines(w) {
        if (!w.referenceLines) {
            return [];
        }
        return Array.isArray(w.referenceLines) ? w.referenceLines.slice() : [w.referenceLines];
    }

    function writeRefLines(w, lines) {
        if (!lines.length) {
            delete w.referenceLines;
        } else if (lines.length === 1) {
            w.referenceLines = lines[0];
        } else {
            w.referenceLines = lines;
        }
    }

    function renderPlotDecor(w) {
        const col = decorColumnName(w);
        const c = col ? colExprJs(col) : '';
        const box = recipeBlock('Overlays');

        if (Array.isArray(w.annotations)) {
            box.appendChild(el('div', 'dash-inspector-hint',
                'Markers are a literal event list. Replace them to edit an expression.'));
            const replace = el('button', 'dash-edit-mini');
            replace.type = 'button';
            replace.textContent = 'Replace with expression';
            replace.addEventListener('click', function () {
                w.annotations = '';
                renderInspector();
                scheduleInspectorApply();
            });
            box.appendChild(replace);
        } else {
            const expr = document.createElement('textarea');
            expr.value = typeof w.annotations === 'string' ? w.annotations : '';
            expr.placeholder = c ? ('crossings(' + c + ', 0)') : 'crossings(col(\'Y\'), 0)';
            expr.addEventListener('input', function () {
                const text = expr.value.trim();
                if (!text) {
                    delete w.annotations;
                } else {
                    w.annotations = expr.value;
                }
                scheduleInspectorApply();
            });
            box.appendChild(field('Markers', expr));

            const events = recipeVariants('events', true);
            const pick = document.createElement('select');
            const none = document.createElement('option');
            none.value = '';
            none.textContent = 'Insert event recipe…';
            pick.appendChild(none);
            for (let i = 0; i < events.length; i++) {
                const opt = document.createElement('option');
                opt.value = events[i].id;
                opt.textContent = events[i].label;
                pick.appendChild(opt);
            }
            pick.addEventListener('change', function () {
                if (!pick.value || !c) {
                    pick.value = '';
                    return;
                }
                const variant = events.filter(function (v) { return v.id === pick.value; })[0];
                const values = { numeric: true, level: 0, tol: 0, k: 3, step: 1, dir: 'both', value: '' };
                if (variant && variant.expr) {
                    expr.value = variant.expr(c, values);
                    w.annotations = expr.value;
                    scheduleInspectorApply();
                }
                pick.value = '';
            });
            box.appendChild(field('From recipe', pick));
            if (!col) {
                box.appendChild(el('div', 'dash-inspector-hint',
                    'Check a Y column before inserting a recipe.'));
            }
        }

        const sigma = readSigmaSpec(w);
        const sigmaOn = document.createElement('input');
        sigmaOn.type = 'checkbox';
        sigmaOn.checked = !!sigma;
        sigmaOn.addEventListener('change', function () {
            if (!sigmaOn.checked) {
                writeSigmaSpec(w, null);
            } else {
                writeSigmaSpec(w, {
                    k: 2,
                    mode: 'control',
                    column: col || undefined
                });
            }
            renderInspector();
            scheduleInspectorApply();
        });
        box.appendChild(field('σ band', sigmaOn));
        if (sigma) {
            const kInp = document.createElement('input');
            kInp.type = 'number';
            kInp.value = sigma.k != null ? String(sigma.k) : '2';
            const modeSel = document.createElement('select');
            ['control', 'series'].forEach(function (mode) {
                const opt = document.createElement('option');
                opt.value = mode;
                opt.textContent = mode === 'control' ? 'Control (μ±kσ)' : 'Series (y±kσ)';
                opt.selected = (sigma.mode || 'control') === mode;
                modeSel.appendChild(opt);
            });
            const winInp = document.createElement('input');
            winInp.type = 'number';
            winInp.placeholder = 'all samples';
            winInp.value = sigma.window != null ? String(sigma.window) : '';
            function applySigma() {
                const next = Object.assign({}, readSigmaSpec(w) || {});
                const k = Number(kInp.value);
                next.k = Number.isFinite(k) ? k : 2;
                next.mode = modeSel.value === 'series' ? 'series' : 'control';
                if (col) {
                    next.column = col;
                }
                const win = String(winInp.value || '').trim();
                if (!win) {
                    delete next.window;
                } else {
                    const n = Number(win);
                if (Number.isFinite(n) && n >= 2) {
                    next.window = n;
                } else {
                    delete next.window;
                }
                }
                writeSigmaSpec(w, next);
                scheduleInspectorApply();
            }
            kInp.addEventListener('input', applySigma);
            modeSel.addEventListener('change', applySigma);
            winInp.addEventListener('input', applySigma);
            box.appendChild(field('k', kInp));
            box.appendChild(field('σ mode', modeSel));
            box.appendChild(field('σ window', winInp));
        }

        const lines = readRefLines(w);
        const refHead = el('div', 'dash-inspector-field');
        refHead.appendChild(el('label', null, 'Reference lines'));
        box.appendChild(refHead);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const row = el('div', 'dash-ref-line');
            const statSel = document.createElement('select');
            ['max', 'min', 'mean', 'median', 'value'].forEach(function (stat) {
                const opt = document.createElement('option');
                opt.value = stat;
                opt.textContent = stat === 'value' ? 'Constant' : stat;
                const current = line.value != null && line.stat == null ? 'value' : (line.stat || 'max');
                opt.selected = current === stat;
                statSel.appendChild(opt);
            });
            const valInp = document.createElement('input');
            valInp.type = 'number';
            valInp.placeholder = 'Y';
            valInp.value = line.value != null ? String(line.value) : '';
            valInp.style.display = (line.value != null && line.stat == null) || statSel.value === 'value'
                ? '' : 'none';
            const labInp = document.createElement('input');
            labInp.type = 'text';
            labInp.placeholder = 'Label';
            labInp.value = line.label || '';
            const colorWrap = el('div', 'dash-ref-color');
            const colorInp = document.createElement('input');
            colorInp.type = 'text';
            colorInp.placeholder = 'css color';
            colorInp.setAttribute('aria-label', 'CSS color');
            colorInp.title = 'CSS color. Empty keeps the default amber line.';
            colorInp.spellcheck = false;
            colorInp.value = line.color || '';
            const swatch = document.createElement('input');
            swatch.type = 'color';
            swatch.className = 'dash-ref-swatch';
            swatch.setAttribute('aria-label', 'Pick a color');
            swatch.title = 'Pick a color';
            swatch.value = DEFAULT_REFLINE_SWATCH;
            syncReflineSwatch(line.color || '', swatch);
            function applyLine() {
                const next = readRefLines(w);
                const item = Object.assign({}, next[i] || {});
                if (statSel.value === 'value') {
                    delete item.stat;
                    const n = Number(valInp.value);
                    if (Number.isFinite(n)) {
                        item.value = n;
                    } else {
                        delete item.value;
                    }
                } else {
                    delete item.value;
                    item.stat = statSel.value;
                }
                if (col) {
                    item.column = col;
                }
                const label = labInp.value.trim();
                if (label) {
                    item.label = label;
                } else {
                    delete item.label;
                }
                const color = colorInp.value.trim();
                if (color) {
                    item.color = color;
                } else {
                    delete item.color;
                }
                next[i] = item;
                writeRefLines(w, next);
                valInp.style.display = statSel.value === 'value' ? '' : 'none';
                scheduleInspectorApply();
            }
            statSel.addEventListener('change', applyLine);
            valInp.addEventListener('input', applyLine);
            labInp.addEventListener('input', applyLine);
            colorInp.addEventListener('input', function () {
                syncReflineSwatch(colorInp.value, swatch);
                applyLine();
            });
            swatch.addEventListener('input', function () {
                colorInp.value = swatch.value;
                applyLine();
            });
            const remove = el('button', 'dash-edit-mini');
            remove.type = 'button';
            remove.textContent = 'Remove';
            remove.addEventListener('click', (function (index) {
                return function () {
                    const next = readRefLines(w);
                    next.splice(index, 1);
                    writeRefLines(w, next);
                    renderInspector();
                    scheduleInspectorApply();
                };
            })(i));
            colorWrap.appendChild(colorInp);
            colorWrap.appendChild(swatch);
            row.appendChild(statSel);
            row.appendChild(valInp);
            row.appendChild(labInp);
            row.appendChild(colorWrap);
            row.appendChild(remove);
            box.appendChild(row);
        }
        const addLine = el('button', 'dash-edit-mini');
        addLine.type = 'button';
        addLine.textContent = 'Add reference line';
        addLine.addEventListener('click', function () {
            const next = readRefLines(w);
            const item = { stat: 'mean' };
            if (col) {
                item.column = col;
            }
            next.push(item);
            writeRefLines(w, next);
            renderInspector();
            scheduleInspectorApply();
        });
        box.appendChild(addLine);
        inspectorEl.appendChild(box);
    }

    function isRollupTarget(widget) {
        if (!widget) {
            return false;
        }
        if (widget.type === 'check') {
            return true;
        }
        if (widget.type === 'gate') {
            return !!(widget.value || widget.limits || widget.timing || widget.when ||
                (widget.checks && widget.checks.length));
        }
        if (widget.type === 'kpis') {
            return (widget.items || []).some(function (item) { return item && item.type === 'check'; });
        }
        return false;
    }

    function rollupTargetCaption(widget) {
        return (widget.title || widget.label || widget.id || widget.type);
    }

    function renderRollupTargetChecks(w) {
        if (layoutDraft && layoutDraft.widgets) {
            ensureDraftIds(layoutDraft.widgets);
        }
        const selected = {};
        const current = Array.isArray(w.widgets) ? w.widgets : [];
        for (let i = 0; i < current.length; i++) {
            selected[current[i]] = true;
        }
        const box = el('div', 'dash-inspector-field');
        box.appendChild(el('label', null, 'Checks'));
        const list = layoutDraft && layoutDraft.widgets ? layoutDraft.widgets : [];
        let any = false;
        for (let i = 0; i < list.length; i++) {
            const target = list[i];
            if (target === w || !isRollupTarget(target)) {
                continue;
            }
            any = true;
            const row = el('label', 'dash-rollup-target');
            const boxIn = document.createElement('input');
            boxIn.type = 'checkbox';
            boxIn.checked = !!(target.id && selected[target.id]);
            boxIn.addEventListener('change', function () {
                if (!target.id) {
                    ensureDraftIds(layoutDraft.widgets);
                }
                const next = [];
                const seen = {};
                const nodes = box.querySelectorAll('input[type="checkbox"]');
                for (let n = 0; n < nodes.length; n++) {
                    if (!nodes[n].checked) {
                        continue;
                    }
                    const id = nodes[n].getAttribute('data-target-id');
                    if (id && !seen[id]) {
                        seen[id] = true;
                        next.push(id);
                    }
                }
                if (next.length) {
                    w.widgets = next;
                } else {
                    delete w.widgets;
                }
                scheduleInspectorApply();
            });
            if (target.id) {
                boxIn.setAttribute('data-target-id', target.id);
            }
            row.appendChild(boxIn);
            row.appendChild(document.createTextNode(' ' + rollupTargetCaption(target)));
            box.appendChild(row);
        }
        if (!any) {
            box.appendChild(el('div', 'dash-inspector-hint',
                'Add a check, gate, or KPI band with a check, then select it here.'));
        }
        inspectorEl.appendChild(box);
    }

    function widgetYScaleKey(w) {
        if (w.subplots && w.subplots !== 'none' && !(w.subplotGroups && w.subplotGroups.length)) {
            return 'y';
        }
        return 'numeric';
    }

    function axisScaleBag(w) {
        if (!w.opts || typeof w.opts !== 'object' || Array.isArray(w.opts)) {
            w.opts = {};
        }
        if (!w.opts.scales || typeof w.opts.scales !== 'object' || Array.isArray(w.opts.scales)) {
            w.opts.scales = {};
        }
        return w.opts.scales;
    }

    function readAxisScale(w, key) {
        const scales = w.opts && w.opts.scales;
        const sc = scales && scales[key];
        if (!sc || typeof sc !== 'object' || Array.isArray(sc)) {
            return {};
        }
        return sc;
    }

    function displayAxisScale(w, key) {
        const primary = readAxisScale(w, key);
        if (primary.rangeFrom || primary.range || primary.auto === false) {
            return primary;
        }
        const altKey = key === 'numeric' ? 'y' : (key === 'y' ? 'numeric' : null);
        if (!altKey) {
            return primary;
        }
        const alt = readAxisScale(w, altKey);
        if (alt.rangeFrom || alt.range) {
            return alt;
        }
        return primary;
    }

    function parseAxisRangeValue(raw, op) {
        const text = String(raw == null ? '' : raw).trim();
        if (!text) {
            return '';
        }
        if ((op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') && Number.isFinite(Number(text))) {
            return Number(text);
        }
        if (Number.isFinite(Number(text)) && String(Number(text)) === text) {
            return Number(text);
        }
        return text;
    }

    function fillAxisColumnSelect(sel, headers, selected, blankLabel) {
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = blankLabel;
        sel.appendChild(blank);
        const seen = {};
        const list = headers.slice();
        if (selected && list.indexOf(selected) === -1) {
            list.unshift(selected);
        }
        for (let i = 0; i < list.length; i++) {
            const name = list[i];
            if (!name || seen[name]) {
                continue;
            }
            seen[name] = true;
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = name;
            opt.selected = name === selected;
            sel.appendChild(opt);
        }
    }

    /** Axis home window for plot and gate cards. Spec Min/Max stay separate. */
    function renderAxisWindow(w) {
        const yKey = widgetYScaleKey(w);
        inspectorEl.appendChild(el('div', 'dash-inspector-hint',
            'Axis window. Drag-zoom still works; double-click returns here. Not the spec limits below.'));
        renderOneAxisWindow(w, 'x', 'X window', true);
        renderOneAxisWindow(w, yKey, 'Y window', false);
    }

    function renderOneAxisWindow(w, scaleKey, title, isX) {
        const sc = displayAxisScale(w, scaleKey);
        const rf = sc.rangeFrom && typeof sc.rangeFrom === 'object' ? sc.rangeFrom : null;
        const when = rf && rf.when && typeof rf.when === 'object' ? rf.when : {};
        const rng = Array.isArray(sc.range) ? sc.range : [null, null];
        const headers = inspectableHeaders(firstTable());
        const box = el('div', 'dash-inspector-field');
        box.appendChild(el('label', null, title));

        const autoRow = el('label', 'dash-inspector-hint');
        const autoChk = document.createElement('input');
        autoChk.type = 'checkbox';
        const hasFixed = rng[0] != null && rng[1] != null && !rf;
        autoChk.checked = !rf && !hasFixed && sc.auto !== false;
        autoRow.appendChild(autoChk);
        autoRow.appendChild(document.createTextNode(' Auto'));
        box.appendChild(autoRow);

        const minInp = document.createElement('input');
        minInp.type = 'number';
        minInp.step = 'any';
        minInp.placeholder = 'Min';
        minInp.value = !rf && rng[0] != null ? String(rng[0]) : '';
        const maxInp = document.createElement('input');
        maxInp.type = 'number';
        maxInp.step = 'any';
        maxInp.placeholder = 'Max';
        maxInp.value = !rf && rng[1] != null ? String(rng[1]) : '';
        box.appendChild(minInp);
        box.appendChild(maxInp);

        const fromRow = el('label', 'dash-inspector-hint');
        const fromChk = document.createElement('input');
        fromChk.type = 'checkbox';
        fromChk.checked = !!rf;
        fromRow.appendChild(fromChk);
        fromRow.appendChild(document.createTextNode(' From data'));
        box.appendChild(fromRow);

        const fromBox = el('div', null);
        fromBox.style.display = rf ? '' : 'none';
        const colSel = document.createElement('select');
        fillAxisColumnSelect(colSel, headers, rf && rf.column ? rf.column : '', isX ? 'Default (X column)' : 'Column…');
        const whenSel = document.createElement('select');
        fillAxisColumnSelect(whenSel, headers, when.column || '', '(entire column)');
        const opSel = document.createElement('select');
        const ops = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'];
        for (let i = 0; i < ops.length; i++) {
            const opt = document.createElement('option');
            opt.value = ops[i];
            opt.textContent = ops[i];
            opt.selected = (when.op || 'eq') === ops[i];
            opSel.appendChild(opt);
        }
        const valInp = document.createElement('input');
        valInp.type = 'text';
        valInp.placeholder = 'Value';
        valInp.value = when.value != null ? String(when.value) : '';
        fromBox.appendChild(colSel);
        fromBox.appendChild(whenSel);
        fromBox.appendChild(opSel);
        fromBox.appendChild(valInp);
        box.appendChild(fromBox);

        function applyAxis() {
            const scales = axisScaleBag(w);
            const prev = readAxisScale(w, scaleKey);
            const next = Object.assign({}, prev);
            if (fromChk.checked) {
                const spec = {};
                if (colSel.value) {
                    spec.column = colSel.value;
                }
                if (whenSel.value) {
                    const op = opSel.value || 'eq';
                    spec.when = {
                        column: whenSel.value,
                        op: op,
                        value: parseAxisRangeValue(valInp.value, op)
                    };
                }
                next.rangeFrom = spec;
                delete next.range;
                delete next.auto;
            } else {
                delete next.rangeFrom;
                const minRaw = String(minInp.value == null ? '' : minInp.value).trim();
                const maxRaw = String(maxInp.value == null ? '' : maxInp.value).trim();
                const min = minRaw === '' ? null : Number(minRaw);
                const max = maxRaw === '' ? null : Number(maxRaw);
                const minOk = min != null && Number.isFinite(min);
                const maxOk = max != null && Number.isFinite(max);
                if (minOk || maxOk) {
                    next.range = [minOk ? min : null, maxOk ? max : null];
                } else {
                    delete next.range;
                }
                next.auto = autoChk.checked;
            }
            scales[scaleKey] = next;
            const alt = scaleKey === 'numeric' ? 'y' : (scaleKey === 'y' ? 'numeric' : null);
            if (alt && scales[alt] && typeof scales[alt] === 'object') {
                delete scales[alt].range;
                delete scales[alt].rangeFrom;
            }
            fromBox.style.display = fromChk.checked ? '' : 'none';
            scheduleInspectorApply();
        }
        autoChk.addEventListener('change', applyAxis);
        minInp.addEventListener('input', applyAxis);
        maxInp.addEventListener('input', applyAxis);
        fromChk.addEventListener('change', applyAxis);
        colSel.addEventListener('change', applyAxis);
        whenSel.addEventListener('change', applyAxis);
        opSel.addEventListener('change', applyAxis);
        valInp.addEventListener('input', applyAxis);
        inspectorEl.appendChild(box);
    }

    function kpiItemCaption(item) {
        if (!item || typeof item !== 'object') {
            return 'Item';
        }
        const kind = item.type === 'check' ? 'Check' : 'Stat';
        const label = item.label || item.title || '';
        return label ? (kind + ' · ' + label) : kind;
    }

    function renderKpiItems(w) {
        if (!Array.isArray(w.items)) {
            w.items = [];
        }
        const box = el('div', 'dash-inspector-field');
        box.appendChild(el('label', null, 'Items'));
        for (let i = 0; i < w.items.length; i++) {
            const row = el('div', 'dash-kpi-item-row');
            row.appendChild(el('span', 'dash-kpi-item-label', kpiItemCaption(w.items[i])));
            const remove = el('button', 'dash-edit-mini');
            remove.type = 'button';
            remove.textContent = 'Remove';
            if (w.items.length <= 1) {
                remove.disabled = true;
                remove.title = 'A KPI band needs at least one item';
            }
            remove.addEventListener('click', (function (index) {
                return function () {
                    if (!Array.isArray(w.items) || w.items.length <= 1) {
                        return;
                    }
                    w.items.splice(index, 1);
                    renderInspector();
                    scheduleInspectorApply();
                };
            })(i));
            row.appendChild(remove);
            box.appendChild(row);
        }
        box.appendChild(el('div', 'dash-inspector-hint',
            'Drag a gripper on the band to reorder. Remove drops that item. The last item stays.'));
        inspectorEl.appendChild(box);
    }

    function renderCompareColumns(w) {
        if (!Array.isArray(w.columns)) {
            w.columns = [];
        }
        const box = el('div', 'dash-inspector-field');
        box.appendChild(el('label', null, 'Table columns'));
        for (let i = 0; i < w.columns.length; i++) {
            const column = w.columns[i] && typeof w.columns[i] === 'object' ? w.columns[i] : { label: '', expr: '' };
            w.columns[i] = column;
            const row = el('div', 'dash-compare-col');
            const labelInp = document.createElement('input');
            labelInp.type = 'text';
            labelInp.placeholder = 'Label';
            labelInp.value = column.label || '';
            labelInp.addEventListener('input', function () {
                column.label = labelInp.value;
                scheduleInspectorApply();
            });
            const formatInp = document.createElement('input');
            formatInp.type = 'text';
            formatInp.className = 'dash-compare-format';
            formatInp.placeholder = 'Fmt';
            formatInp.title = 'Decimal places';
            formatInp.value = column.format || '';
            formatInp.addEventListener('input', function () {
                const raw = String(formatInp.value || '').trim();
                if (raw) {
                    column.format = raw;
                } else {
                    delete column.format;
                }
                scheduleInspectorApply();
            });
            const remove = el('button', 'dash-edit-mini');
            remove.type = 'button';
            remove.textContent = 'Remove';
            remove.disabled = w.columns.length <= 1;
            remove.addEventListener('click', (function (index) {
                return function () {
                    if (!Array.isArray(w.columns) || w.columns.length <= 1) {
                        return;
                    }
                    w.columns.splice(index, 1);
                    renderInspector();
                    scheduleInspectorApply();
                };
            })(i));
            row.appendChild(labelInp);
            row.appendChild(formatInp);
            row.appendChild(remove);
            box.appendChild(row);
            box.appendChild(el('div', 'check-detail dash-compare-expr', column.expr || ''));
        }
        inspectorEl.appendChild(box);
        if (inspectorColumn) {
            renderAddForm(inspectorColumn, firstTable());
        } else {
            inspectorEl.appendChild(el('div', 'dash-inspector-hint',
                'Pick a file column above. Stat recipes add a column, the same way a KPI band adds an item.'));
        }
    }

    function renderCompareLimits(w) {
        if (Array.isArray(w.limits)) {
            inspectorEl.appendChild(el('div', 'dash-inspector-hint',
                'Per-column limits are edited in Advanced JSON.'));
            return;
        }
        const lim = w.limits && typeof w.limits === 'object' ? w.limits : {};
        const minInp = document.createElement('input');
        minInp.type = 'number';
        minInp.value = lim.min != null ? String(lim.min) : '';
        const maxInp = document.createElement('input');
        maxInp.type = 'number';
        maxInp.value = lim.max != null ? String(lim.max) : '';
        const warnMinInp = document.createElement('input');
        warnMinInp.type = 'number';
        warnMinInp.value = lim.warnMin != null ? String(lim.warnMin) : '';
        const warnInp = document.createElement('input');
        warnInp.type = 'number';
        warnInp.value = lim.warnMax != null ? String(lim.warnMax) : '';
        function applyNum(next, key, inp) {
            const raw = String(inp.value == null ? '' : inp.value).trim();
            if (!raw) {
                delete next[key];
                return;
            }
            const n = Number(raw);
            if (Number.isFinite(n)) {
                next[key] = n;
            } else {
                delete next[key];
            }
        }
        function applyLimits() {
            const next = Object.assign({}, w.limits && !Array.isArray(w.limits) ? w.limits : {});
            applyNum(next, 'min', minInp);
            applyNum(next, 'max', maxInp);
            applyNum(next, 'warnMin', warnMinInp);
            applyNum(next, 'warnMax', warnInp);
            if (next.min == null && next.max == null && next.warnMin == null && next.warnMax == null) {
                delete w.limits;
            } else {
                w.limits = next;
            }
            scheduleInspectorApply();
        }
        minInp.addEventListener('input', applyLimits);
        maxInp.addEventListener('input', applyLimits);
        warnMinInp.addEventListener('input', applyLimits);
        warnInp.addEventListener('input', applyLimits);
        inspectorEl.appendChild(field('Min', minInp));
        inspectorEl.appendChild(field('Max', maxInp));
        inspectorEl.appendChild(field('Warn min', warnMinInp));
        inspectorEl.appendChild(field('Warn max', warnInp));
        inspectorEl.appendChild(el('div', 'dash-inspector-hint',
            'Colors the delta when a baseline is set, otherwise the value. One spec applies to every column. Clear a field to remove that bound.'));
    }

    function renderCompareCheckFields(w, labelInp) {
        const parsed = layoutApi().parseCompareCheck(w.value);
        if (!parsed) {
            return;
        }
        const opSel = document.createElement('select');
        const choices = layoutApi().COMPARE_OP_CHOICES;
        for (let i = 0; i < choices.length; i++) {
            const opt = document.createElement('option');
            opt.value = choices[i];
            opt.textContent = choices[i];
            opt.selected = choices[i] === parsed.op;
            opSel.appendChild(opt);
        }
        const valInp = document.createElement('input');
        valInp.type = 'text';
        valInp.spellcheck = false;
        valInp.value = parsed.literal;
        function applyCompare() {
            const op = layoutApi().compareOpLabel(opSel.value);
            const raw = valInp.value;
            const text = String(raw == null ? '' : raw).trim();
            const textIsNumber = text !== '' && Number.isFinite(Number(text));
            const asNumber = isNumericHeader(firstTable(), parsed.column) ||
                (parsed.numericLiteral && textIsNumber);
            const lit = eqLit(text, asNumber);
            const token = recipeScalar(text, asNumber);
            const expr = layoutApi().compareCheckValue(
                colExprJs(parsed.column), lit, op, parsed.latest
            );
            if (layoutApi().compareCheckLabelTracks(
                w.label, parsed.column, parsed.op, parsed.literal, parsed.latest
            )) {
                w.label = layoutApi().compareCheckLabel(parsed.column, op, token, parsed.latest);
                if (labelInp) {
                    labelInp.value = w.label;
                }
            }
            w.value = expr.value;
            w.detail = expr.detail;
            parsed.op = op;
            parsed.literal = token == null ? '' : String(token);
            parsed.numericLiteral = asNumber && textIsNumber;
            scheduleInspectorApply();
        }
        opSel.addEventListener('change', applyCompare);
        valInp.addEventListener('input', applyCompare);
        inspectorEl.appendChild(field('Operator', opSel));
        inspectorEl.appendChild(field('Value', valInp));
    }

    function renderEditProperties(w) {
        inspectorEl.appendChild(el('div', 'check-detail', w.type + (w.id ? ' · ' + w.id : '')));
        inspectorEl.appendChild(renderWidthRadios(w));

        if (w.type === 'plot' || w.type === 'gate' || w.type === 'events' || w.type === 'verdict' ||
            w.type === 'rollup' || w.type === 'grid' || w.type === 'kpis' || w.type === 'compare') {
            const titleInp = document.createElement('input');
            titleInp.value = w.title || '';
            titleInp.addEventListener('input', function () {
                const prevTitle = w.title || '';
                w.title = titleInp.value;
                if (w.type === 'gate' && (!w.label || w.label === prevTitle)) {
                    w.label = titleInp.value;
                }
                scheduleInspectorApply();
            });
            inspectorEl.appendChild(field('Title', titleInp));
        }

        if (w.type === 'rollup') {
            renderRollupTargetChecks(w);
        }

        let labelInp = null;
        if (w.type === 'stat' || w.type === 'check' || w.type === 'gate') {
            labelInp = document.createElement('input');
            labelInp.value = w.label || (w.type === 'gate' ? (w.title || '') : '');
            labelInp.addEventListener('input', function () {
                w.label = labelInp.value;
                scheduleInspectorApply();
            });
            inspectorEl.appendChild(field(w.type === 'gate' ? 'Check label' : 'Label', labelInp));
        }

        if (w.type === 'check') {
            renderCompareCheckFields(w, labelInp);
        }

        if (w.type === 'gate') {
            const noteInp = document.createElement('textarea');
            noteInp.value = w.note || '';
            noteInp.addEventListener('input', function () {
                w.note = noteInp.value;
                scheduleInspectorApply();
            });
            inspectorEl.appendChild(field('Note', noteInp));
        }

        if (w.type === 'markdown') {
            const ta = document.createElement('textarea');
            ta.value = w.text || '';
            ta.addEventListener('input', function () {
                w.text = ta.value;
                scheduleInspectorApply();
            });
            inspectorEl.appendChild(field('Markdown', ta));
        }

        if (w.type === 'plot' || w.type === 'gate' || w.type === 'events') {
            const xSel = document.createElement('select');
            const headers = inspectableHeaders(firstTable());
            const defaultOpt = document.createElement('option');
            defaultOpt.value = '';
            defaultOpt.textContent = (payload && payload.x)
                ? ('Default (' + payload.x + ')')
                : 'Row index';
            defaultOpt.selected = !w.x;
            xSel.appendChild(defaultOpt);
            for (let i = 0; i < headers.length; i++) {
                const opt = document.createElement('option');
                opt.value = headers[i];
                opt.textContent = headers[i];
                opt.selected = w.x === headers[i];
                xSel.appendChild(opt);
            }
            xSel.addEventListener('change', function () {
                if (!xSel.value) {
                    delete w.x;
                } else {
                    w.x = xSel.value;
                }
                scheduleInspectorApply();
            });
            inspectorEl.appendChild(field('X-axis', xSel));
        }

        if (w.type === 'plot' || w.type === 'gate') {
            renderAxisWindow(w);
        }

        if (w.type === 'gate' || w.type === 'plot' || layoutApi().checkEditsLimits(w)) {
            const lim = w.limits || {};
            const minInp = document.createElement('input');
            minInp.type = 'number';
            minInp.value = lim.min != null ? String(lim.min) : '';
            const maxInp = document.createElement('input');
            maxInp.type = 'number';
            maxInp.value = lim.max != null ? String(lim.max) : '';
            const warnMinInp = document.createElement('input');
            warnMinInp.type = 'number';
            warnMinInp.value = lim.warnMin != null ? String(lim.warnMin) : '';
            const warnInp = document.createElement('input');
            warnInp.type = 'number';
            warnInp.value = lim.warnMax != null ? String(lim.warnMax) : '';
            function applyNum(next, key, inp) {
                const raw = String(inp.value == null ? '' : inp.value).trim();
                if (!raw) {
                    delete next[key];
                    return;
                }
                const n = Number(raw);
                if (Number.isFinite(n)) {
                    next[key] = n;
                } else {
                    delete next[key];
                }
            }
            function applyLimits() {
                const next = Object.assign({}, w.limits || {});
                if (!next.column) {
                    next.column = (Array.isArray(w.y) ? w.y[0] : '') || inspectorColumn || '';
                }
                applyNum(next, 'min', minInp);
                applyNum(next, 'max', maxInp);
                applyNum(next, 'warnMin', warnMinInp);
                applyNum(next, 'warnMax', warnInp);
                if (next.min == null && next.max == null && next.warnMin == null && next.warnMax == null) {
                    delete w.limits;
                } else {
                    w.limits = next;
                }
                scheduleInspectorApply();
            }
            minInp.addEventListener('input', applyLimits);
            maxInp.addEventListener('input', applyLimits);
            warnMinInp.addEventListener('input', applyLimits);
            warnInp.addEventListener('input', applyLimits);
            inspectorEl.appendChild(field('Min', minInp));
            inspectorEl.appendChild(field('Max', maxInp));
            inspectorEl.appendChild(field('Warn min', warnMinInp));
            inspectorEl.appendChild(field('Warn max', warnInp));
            if (w.type === 'plot' || w.type === 'gate') {
                inspectorEl.appendChild(el('div', 'dash-inspector-hint',
                    'Spec corridor drawn on the chart, separate from the axis window.'));
            }
        }

        if (w.type === 'plot' || w.type === 'gate') {
            renderPlotDecor(w);
        }

        if (w.type === 'compare') {
            renderCompareColumns(w);
            renderCompareLimits(w);
        }

        if (w.type === 'kpis') {
            renderKpiItems(w);
        }

        const details = document.createElement('details');
        details.className = 'dash-advanced-json';
        const sum = document.createElement('summary');
        sum.textContent = 'Advanced JSON';
        details.appendChild(sum);
        const adv = document.createElement('textarea');
        adv.value = JSON.stringify(w, null, 2);
        adv.addEventListener('change', function () {
            try {
                const parsed = JSON.parse(adv.value);
                if (!parsed || typeof parsed !== 'object' || !parsed.type) {
                    return;
                }
                layoutDraft.widgets[selectedWidgetIndex] = parsed;
                payload.widgets = layoutDraft.widgets;
                markLayoutDirty();
                rerenderKeepingCache();
            } catch (_) { /* keep typing */ }
        });
        details.appendChild(adv);
        inspectorEl.appendChild(details);
    }

    function renderInspectorFooter() {
        const foot = el('div', 'dash-inspector-footer');
        const dup = el('button', 'dash-edit-mini');
        dup.type = 'button';
        dup.textContent = 'Duplicate';
        dup.addEventListener('click', function () { duplicateSelected(); });
        const del = el('button', 'dash-edit-mini');
        del.type = 'button';
        del.textContent = 'Delete';
        del.addEventListener('click', function () { deleteSelected(); });
        foot.appendChild(dup);
        foot.appendChild(del);
        inspectorEl.appendChild(foot);
    }

    function renderInspector() {
        if (inspectorPaintTimer) {
            clearTimeout(inspectorPaintTimer);
            inspectorPaintTimer = 0;
        }
        if (!inspectorEl) {
            return;
        }
        inspectorEl.innerHTML = '';
        if (!layoutDraft) {
            inspectorEl.appendChild(el('span', 'check-detail', 'Select a column to add a widget, or click a card.'));
            return;
        }
        renderSelectionHint();
        const table = firstTable();
        renderColumnList(table);
        const w = selectedDraftWidget();
        if (w) {
            renderEditProperties(w);
            if (w.type === 'kpis' && inspectorColumn) {
                renderAddForm(inspectorColumn, table);
            }
            renderInspectorFooter();
            return;
        }
        if (inspectorColumn) {
            renderAddForm(inspectorColumn, table);
            return;
        }
        inspectorEl.appendChild(el('div', 'dash-inspector-hint',
            'Select a column above, then a recipe, to add a widget.'));
    }

    function renderSelectionHint() {
        const w = selectedDraftWidget();
        const row = el('div', 'dash-inspector-hint-row');
        if (w) {
            const hint = w.type === 'kpis'
                ? 'This KPI band is selected. Drag an item gripper to reorder inside the band. The Items list removes one stat or check. Column recipes add items. Clear the selection to add the next card after this one, or click a gap to choose another slot.'
                : w.type === 'compare'
                    ? 'This compare table is selected. Column recipes add columns to it. Clear the selection to add the next card after this one, or click a gap to choose another slot.'
                    : 'A card is selected, so this panel edits that card. Clear the selection to add the next card after this one, or click a gap to choose another slot.';
            row.appendChild(el('div', 'dash-inspector-hint', hint));
            const btn = el('button', 'dash-edit-mini');
            btn.type = 'button';
            btn.textContent = 'Clear selection';
            btn.addEventListener('click', function () { deselectWidget(); });
            row.appendChild(btn);
        } else {
            row.appendChild(el('div', 'dash-inspector-hint',
                'Pick a column, then a recipe. The next widget inserts ' + insertAnchorPhrase() +
                '. Click a gap to move that spot. Markdown, Grid, Verdict, Rollup, KPIs, Gate card, and Compare are under Page widgets.'));
        }
        inspectorEl.appendChild(row);
    }

    function scheduleInspectorApply() {
        markLayoutDirty();
        if (inspectorDebounce) {
            clearTimeout(inspectorDebounce);
        }
        inspectorDebounce = setTimeout(function () {
            payload.widgets = layoutDraft.widgets;
            rerenderKeepingCache();
        }, 300);
    }

    function editIndexList(node) {
        if (!node || !node.getAttribute) {
            return [];
        }
        const raw = node.getAttribute('data-edit-index');
        if (raw == null || raw === '') {
            return [];
        }
        const parts = String(raw).split(',');
        const out = [];
        for (let i = 0; i < parts.length; i++) {
            const n = Number(parts[i]);
            if (Number.isInteger(n) && n >= 0) {
                out.push(n);
            }
        }
        return out;
    }

    function editIndexOf(node) {
        const list = editIndexList(node);
        return list.length === 1 ? list[0] : -1;
    }

    function nodeHasEditIndex(node, index) {
        const list = editIndexList(node);
        for (let i = 0; i < list.length; i++) {
            if (list[i] === index) {
                return true;
            }
        }
        return false;
    }

    function editorWidgetNodes() {
        const found = [];
        if (!rootEl) {
            return found;
        }
        const nodes = rootEl.querySelectorAll(
            '.dash-grid-layout > .dash-widget, .dash-rows-layout > .dash-widget, .dash-columns-layout > .dash-widget'
        );
        for (let i = 0; i < nodes.length; i++) {
            found.push(nodes[i]);
        }
        return found;
    }

    function paintSelectionChrome() {
        if (outlineEl && layoutDraft && outlineEl.children.length === layoutDraft.widgets.length) {
            const items = outlineEl.children;
            for (let i = 0; i < items.length; i++) {
                items[i].classList.toggle('selected', i === selectedWidgetIndex);
            }
        } else if (layoutDraft) {
            renderOutline();
        }
        highlightSelectedWidget();
    }

    function scheduleInspectorPaint() {
        if (inspectorPaintTimer) {
            clearTimeout(inspectorPaintTimer);
        }
        const index = selectedWidgetIndex;
        const col = inspectorColumn;
        inspectorPaintTimer = setTimeout(function () {
            inspectorPaintTimer = 0;
            if (selectedWidgetIndex !== index || inspectorColumn !== col) {
                return;
            }
            renderInspector();
        }, 0);
    }

    function selectWidget(index) {
        if (!layoutDraft || index < 0 || index >= layoutDraft.widgets.length) {
            return;
        }
        if (index === selectedWidgetIndex) {
            return;
        }
        selectedWidgetIndex = index;
        inspectorPending = null;
        paintSelectionChrome();
        scheduleInspectorPaint();
    }

    function highlightSelectedWidget() {
        for (let i = 0; i < highlightedNodes.length; i++) {
            const prev = highlightedNodes[i];
            if (prev && prev.classList) {
                prev.classList.remove('is-selected', 'dash-insert-before', 'dash-insert-after');
            }
        }
        highlightedNodes = [];
        if (!isEditing() || !layoutDraft || !rootEl) {
            return;
        }
        const nodes = editorWidgetNodes();
        if (selectedWidgetIndex >= 0) {
            for (let i = 0; i < nodes.length; i++) {
                if (nodeHasEditIndex(nodes[i], selectedWidgetIndex)) {
                    nodes[i].classList.add('is-selected');
                    highlightedNodes.push(nodes[i]);
                }
            }
            return;
        }
        if (!layoutDraft.widgets.length) {
            return;
        }
        const at = nextInsertIndex();
        const last = layoutDraft.widgets.length - 1;
        for (let i = 0; i < nodes.length; i++) {
            const idx = editIndexOf(nodes[i]);
            let mark = '';
            if (at <= 0 && idx === 0) {
                mark = 'dash-insert-before';
            } else if (at > last && idx === last) {
                mark = 'dash-insert-after';
            } else if (at > 0 && at <= last && idx === at) {
                mark = 'dash-insert-before';
            }
            if (mark) {
                nodes[i].classList.add(mark);
                highlightedNodes.push(nodes[i]);
            }
        }
    }

    /** Band / card gripper. Skips handles on widgets nested inside this card. */
    function editorDragHandle(node) {
        if (!node || !node.querySelector) {
            return null;
        }
        return node.querySelector(':scope > .dash-edit-handle') ||
            node.querySelector(':scope > .widget-title > .dash-edit-handle') ||
            node.querySelector(':scope > .dash-gate-meta .dash-edit-handle');
    }

    function decorateEditorWidgets() {
        if (!isEditing() || !rootEl) {
            highlightedNodes = [];
            return;
        }
        highlightedNodes = [];
        const nodes = editorWidgetNodes();
        for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            const indexes = editIndexList(node);
            if (!indexes.length) {
                continue;
            }
            node.classList.add('is-editing');
            const selected = indexes.indexOf(selectedWidgetIndex) >= 0;
            node.classList.toggle('is-selected', selected);
            if (selected) {
                highlightedNodes.push(node);
            }
            if (node.getAttribute('data-editor-bound') === '1') {
                continue;
            }
            node.setAttribute('data-editor-bound', '1');
            const synthetic = node.getAttribute('data-edit-synthetic') === '1';
            const chooseIndex = function () {
                if (indexes.indexOf(selectedWidgetIndex) >= 0) {
                    return selectedWidgetIndex;
                }
                return indexes[0];
            };
            node.addEventListener('pointerdown', function (ev) {
                if (!isEditing()) {
                    return;
                }
                const target = ev.target;
                if (target && target.closest && target.closest('button, a, input, textarea, select, .dash-edit-handle')) {
                    return;
                }
                const chartHit = target && target.closest &&
                    target.closest('.dash-plot, .dash-grid-host, .uplot, canvas');
                if (chartHit) {
                    ev.stopPropagation();
                }
                selectWidget(chooseIndex());
            }, true);
            node.addEventListener('click', function (ev) {
                if (!isEditing()) {
                    return;
                }
                const target = ev.target;
                if (target && target.closest && target.closest('.dash-edit-handle')) {
                    return;
                }
                const chartHit = target && target.closest &&
                    target.closest('.dash-plot, .dash-grid-host, .uplot, canvas');
                if (chartHit) {
                    ev.stopPropagation();
                }
                selectWidget(chooseIndex());
            }, true);
            if (synthetic) {
                continue;
            }
            const widgetIndex = indexes[0];
            const handle = editorDragHandle(node);
            if (handle) {
                handle.addEventListener('dragstart', function (ev) {
                    dragFromIndex = widgetIndex;
                    dragKpiFrom = -1;
                    dragInProgress = true;
                    if (ev.dataTransfer) {
                        ev.dataTransfer.setData('text/plain', String(widgetIndex));
                        ev.dataTransfer.effectAllowed = 'move';
                    }
                });
                handle.addEventListener('dragend', function () {
                    dragInProgress = false;
                    clearDropMarks();
                });
            }
            node.addEventListener('dragover', function (ev) {
                if (!isEditing() || dragFromIndex < 0) {
                    return;
                }
                ev.preventDefault();
                const mid = node.getBoundingClientRect();
                const before = ev.clientX < mid.left + mid.width / 2;
                node.classList.toggle('dash-drop-before', before);
                node.classList.toggle('dash-drop-after', !before);
            });
            node.addEventListener('drop', (function (widgetIndex) {
                return function (ev) {
                    ev.preventDefault();
                    if (dragFromIndex < 0) {
                        return;
                    }
                    const mid = node.getBoundingClientRect();
                    let to = widgetIndex;
                    if (ev.clientX >= mid.left + mid.width / 2) {
                        to = widgetIndex + (dragFromIndex < widgetIndex ? 0 : 1);
                    }
                    if (to !== dragFromIndex) {
                        const item = layoutDraft.widgets.splice(dragFromIndex, 1)[0];
                        if (to > dragFromIndex) {
                            to = to - 1;
                        }
                        layoutDraft.widgets.splice(Math.max(0, to), 0, item);
                        selectedWidgetIndex = Math.max(0, to);
                        payload.widgets = layoutDraft.widgets;
                        markLayoutDirty();
                        rerenderKeepingCache();
                    }
                    dragInProgress = false;
                    dragFromIndex = -1;
                    clearDropMarks();
                };
            })(widgetIndex));
        }
        const layouts = rootEl.querySelectorAll('.dash-grid-layout, .dash-rows-layout, .dash-columns-layout');
        for (let li = 0; li < layouts.length; li++) {
            const layout = layouts[li];
            if (layout.dataset.editorClickBound === '1') {
                continue;
            }
            layout.dataset.editorClickBound = '1';
            layout.addEventListener('click', function (ev) {
                if (!isEditing()) {
                    return;
                }
                if (ev.target === layout) {
                    deselectWidget({ x: ev.clientX, y: ev.clientY });
                }
            });
        }
        if (!editorRootClickBound) {
            editorRootClickBound = true;
            rootEl.addEventListener('click', function (ev) {
                if (!isEditing()) {
                    return;
                }
                if (ev.target === rootEl) {
                    deselectWidget({ x: ev.clientX, y: ev.clientY });
                }
            });
        }
    }

    function clearDropMarks() {
        if (!rootEl) {
            return;
        }
        const marked = rootEl.querySelectorAll('.dash-drop-before, .dash-drop-after');
        for (let i = 0; i < marked.length; i++) {
            marked[i].classList.remove('dash-drop-before', 'dash-drop-after');
        }
    }

    function refreshVerdictCards() {
        if (!rootEl) {
            return;
        }
        const cards = rootEl.querySelectorAll('.dash-verdict-card');
        for (let c = 0; c < cards.length; c++) {
            const card = cards[c];
            const inner = card.querySelector('.dash-verdict');
            if (!inner) {
                continue;
            }
            const title = card.getAttribute('data-verdict-title') || 'Verdict';
            if (card.getAttribute('data-rollup-unconfigured') === '1') {
                inner.className = 'dash-verdict dash-verdict-pass';
                inner.textContent = '';
                inner.appendChild(el('span', null, title + ': SKIP'));
                inner.appendChild(el('span', 'verdict-counts',
                    'Select at least one check, gate, or KPI band.'));
                continue;
            }
            paintVerdictInner(inner, title, tallyCheckEntries(entriesForVerdictCard(card)));
        }
    }

    function applyEditorAction(action, extra) {
        if (action === 'toggle') {
            if (isEditing()) {
                promptLeaveEdit();
            } else {
                enterEdit();
            }
            return;
        }
        if (action === 'enter') {
            enterEdit();
            return;
        }
        if (action === 'exit') {
            promptLeaveEdit();
            return;
        }
        if (!isEditing()) {
            enterEdit();
        }
        if (action === 'select' && typeof extra === 'number') {
            selectWidget(extra);
        } else if (action === 'deselect') {
            deselectWidget();
        } else if (action === 'inspectColumn' && typeof extra === 'string') {
            selectedWidgetIndex = -1;
            inspectorColumn = extra;
            inspectorPending = null;
            paintSelectionChrome();
            renderInspector();
        } else if (action === 'moveUp') {
            moveSelected(-1);
        } else if (action === 'moveDown') {
            moveSelected(1);
        } else if (action === 'spanPlus') {
            bumpSpan(1);
        } else if (action === 'spanMinus') {
            bumpSpan(-1);
        } else if (action === 'duplicate') {
            duplicateSelected();
        } else if (action === 'delete') {
            deleteSelected();
        } else if (action === 'palette') {
            if (paletteListEl && paletteListEl.querySelector('button')) {
                paletteListEl.querySelector('button').click();
            }
        } else if (action === 'probeInspector') {
            probeInspectorInputs();
        } else if (action === 'probeKpiItems') {
            probeKpiItems();
        }
    }

    function inspectorFieldControl(label) {
        if (!inspectorEl) {
            return null;
        }
        const fields = inspectorEl.querySelectorAll('.dash-inspector-field');
        for (let i = 0; i < fields.length; i++) {
            const lab = fields[i].querySelector('label');
            if (lab && lab.textContent === label) {
                return fields[i].querySelector('input, textarea, select');
            }
        }
        return null;
    }

    function typeInspectorControl(input, value) {
        if (!input) {
            return false;
        }
        input.focus();
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return document.activeElement === input;
    }

    function probeInspectorInputs() {
        try {
            if (!layoutDraft) {
                enterEdit();
            }
            if (!layoutDraft) {
                if (vscode) {
                    vscode.postMessage({
                        command: 'inspectorProbeResult',
                        error: 'Edit layout is not available for this dashboard'
                    });
                }
                return;
            }
            let idx = -1;
            for (let i = 0; i < layoutDraft.widgets.length; i++) {
                if (layoutDraft.widgets[i] && layoutDraft.widgets[i].type === 'gate') {
                    idx = i;
                    break;
                }
            }
            if (idx < 0) {
                idx = layoutDraft.widgets.length ? 0 : -1;
            }
            selectedWidgetIndex = idx;
            inspectorPending = null;
            renderInspector();
            const titleInp = inspectorFieldControl('Title');
            const maxInp = inspectorFieldControl('Max');
            const minInp = inspectorFieldControl('Min');
            const titleFocused = typeInspectorControl(
                titleInp,
                (titleInp && titleInp.value ? titleInp.value : '') + '!'
            );
            const maxFocused = typeInspectorControl(maxInp, '130');
            const minFocused = minInp ? typeInspectorControl(minInp, '') : true;
            const w = idx >= 0 ? layoutDraft.widgets[idx] : null;
            if (vscode) {
                vscode.postMessage({
                    command: 'inspectorProbeResult',
                    titleFocused: titleFocused,
                    maxFocused: maxFocused,
                    minFocused: minFocused,
                    title: w && w.title,
                    limits: w && w.limits ? JSON.parse(JSON.stringify(w.limits)) : null
                });
            }
        } catch (err) {
            if (vscode) {
                vscode.postMessage({
                    command: 'inspectorProbeResult',
                    error: err && err.message ? String(err.message) : String(err)
                });
            }
        }
    }

    function probeKpiItems() {
        try {
            if (!layoutDraft) {
                enterEdit();
            }
            if (!layoutDraft) {
                if (vscode) {
                    vscode.postMessage({
                        command: 'inspectorProbeResult',
                        error: 'Edit layout is not available for this dashboard'
                    });
                }
                return;
            }
            let idx = -1;
            for (let i = 0; i < layoutDraft.widgets.length; i++) {
                if (layoutDraft.widgets[i] && layoutDraft.widgets[i].type === 'kpis') {
                    idx = i;
                    break;
                }
            }
            if (idx < 0) {
                if (vscode) {
                    vscode.postMessage({
                        command: 'inspectorProbeResult',
                        error: 'No KPI band on this dashboard'
                    });
                }
                return;
            }
            selectedWidgetIndex = idx;
            inspectorPending = null;
            renderInspector();
            paintSelectionChrome();
            const band = rootEl ? rootEl.querySelector('.dash-kpis') : null;
            const handles = band
                ? band.querySelectorAll(':scope > .dash-widget > .dash-edit-handle[data-kpi-drag="1"]')
                : [];
            const removes = inspectorEl
                ? inspectorEl.querySelectorAll('.dash-kpi-item-row button')
                : [];
            const labels = [];
            const items = layoutDraft.widgets[idx].items || [];
            for (let i = 0; i < items.length; i++) {
                labels.push((items[i] && items[i].label) || '');
            }
            if (vscode) {
                vscode.postMessage({
                    command: 'inspectorProbeResult',
                    kpiHandles: handles.length,
                    kpiRemoves: removes.length,
                    kpiLabels: labels
                });
            }
        } catch (err) {
            if (vscode) {
                vscode.postMessage({
                    command: 'inspectorProbeResult',
                    error: err && err.message ? String(err.message) : String(err)
                });
            }
        }
    }

    if (editLayoutBtn) {
        editLayoutBtn.addEventListener('click', function () {
            if (isEditing()) {
                promptLeaveEdit();
            } else {
                enterEdit();
            }
        });
    }
    if (saveLayoutBtn) {
        saveLayoutBtn.addEventListener('click', saveLayoutDraft);
    }
    if (cancelLayoutBtn) {
        cancelLayoutBtn.addEventListener('click', cancelLayoutDraft);
    }
    const olUp = document.getElementById('ol-up');
    const olDown = document.getElementById('ol-down');
    const olDup = document.getElementById('ol-dup');
    const olDel = document.getElementById('ol-del');
    if (olUp) { olUp.addEventListener('click', function () { moveSelected(-1); }); }
    if (olDown) { olDown.addEventListener('click', function () { moveSelected(1); }); }
    if (olDup) { olDup.addEventListener('click', function () { duplicateSelected(); }); }
    if (olDel) { olDel.addEventListener('click', function () { deleteSelected(); }); }

    document.addEventListener('keydown', function (ev) {
        if (!isEditing()) {
            return;
        }
        if (ev.altKey && ev.key === 'ArrowUp') {
            ev.preventDefault();
            moveSelected(-1);
        } else if (ev.altKey && ev.key === 'ArrowDown') {
            ev.preventDefault();
            moveSelected(1);
        } else if (ev.key === 'Escape') {
            const tag = ev.target && ev.target.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
                return;
            }
            ev.preventDefault();
            deselectWidget();
        }
    });

    async function renderDashboard(keepCache) {
        const generation = ++renderGeneration;
        cancelPendingRequests();
        if (!keepCache) {
            // Fresh data on every (re)render, e.g. live refresh.
            for (const k of Object.keys(tableCache)) {
                delete tableCache[k];
            }
        }
        checkRollup = [];
        previewEvalActions = [];
        titleEl.textContent = payload.title || payload.name || 'Dashboard';
        const nFiles = payload.files ? payload.files.length : 0;
        // Cold start: paint into the live root so KPIs / section chrome appear as they
        // finish. Live refresh: double-buffer so the previous view stays visible.
        const useStaging = rootEl.childNodes.length > 0;
        quietDashStatus = useStaging;
        if (!useStaging) {
            setDashStatus(
                nFiles > 1
                    ? 'Loading dashboard (' + nFiles + ' files)…'
                    : 'Loading dashboard…',
                generation
            );
        }
        const staging = useStaging ? el('div') : null;
        const buildRoot = useStaging ? staging : rootEl;
        renderTarget = buildRoot;
        if (!useStaging) {
            clearPlotChartsIn(rootEl);
            rootEl.innerHTML = '';
            await yieldToUi();
        }
        try {
            await renderDashboardBody(generation, buildRoot);
        } catch (e) {
            clearPlotChartsIn(buildRoot);
            throw e;
        } finally {
            renderTarget = rootEl;
        }
        if (generation !== renderGeneration) {
            // Superseded mid-render — drop the staged tree and its unmounted widgets.
            if (useStaging) {
                clearPlotChartsIn(staging);
            }
            return;
        }
        if (useStaging) {
            const prevScrollTop = rootEl.scrollTop;
            const prevScrollLeft = rootEl.scrollLeft;
            clearPlotChartsIn(rootEl);
            rootEl.innerHTML = '';
            while (staging.firstChild) {
                rootEl.appendChild(staging.firstChild);
            }
            flushDeferredMounts();
            if (prevScrollTop || prevScrollLeft) {
                rootEl.scrollTop = prevScrollTop;
                rootEl.scrollLeft = prevScrollLeft;
                // Charts/grids may still be sizing; re-apply once layout settles.
                requestAnimationFrame(() => {
                    if (Math.abs(rootEl.scrollTop - prevScrollTop) > 1) {
                        rootEl.scrollTop = prevScrollTop;
                    }
                });
            }
        } else {
            flushDeferredMounts();
        }
        finishRender();
    }

    async function renderDashboardBody(generation, staging) {
        switcherWrap.style.display = 'none';

        const mode = payload.mode || 'per-file';

        // Default the toolbar "Open in Grid" target to the first file (per-file view overrides).
        setCurrentFile(payload.files[0]);

        // Prefetch the baseline (for ctx.baseline) and, when column params are declared,
        // the first file so column pickers can list real headers.
        if (payload.baselineFile) {
            try {
                await getTable(payload.baselineFile, generation);
            } catch (_) { /* ignore */ }
        }
        if ((payload.params || []).some(p => p && p.type === 'column')) {
            try {
                await getTable(payload.files[0], generation);
            } catch (_) { /* ignore */ }
        }
        if (generation !== renderGeneration) {
            return;
        }

        renderReportHeader(staging);
        renderParamsBar();

        if (mode === 'sections') {
            await renderSectionsMode(generation);
            return;
        }
        if (mode === 'composite') {
            await renderCompositeMode(generation);
            return;
        }

        // Aggregate / both: list all sources in the file bar.
        if ((mode === 'aggregate' || mode === 'both') && payload.files.length > 1) {
            renderSourceList();
        }

        if (mode === 'aggregate' || mode === 'both') {
            const agg = await renderAggregateSection(generation);
            staging.appendChild(agg);
        }

        const usesFileView = mode === 'per-file' || mode === 'both';
        if (usesFileView && mode !== 'aggregate') {
            if (payload.files.length > 1) {
                // Preserve the current selection across live-refresh and param rerenders.
                const prevFile = switcherEl ? switcherEl.value : null;
                switcherWrap.style.display = '';
                switcherEl.innerHTML = '';
                const switcherLabels = disambiguateFilePaths(payload.files || []);
                for (let i = 0; i < payload.files.length; i++) {
                    const f = payload.files[i];
                    const opt = el('option', null, switcherLabels[i]);
                    opt.value = f;
                    opt.title = f;
                    switcherEl.appendChild(opt);
                }
                if (prevFile && payload.files.indexOf(prevFile) >= 0) {
                    switcherEl.value = prevFile;
                }
                syncFileSwitcherTooltip();
                switcherEl.onchange = () => {
                    syncFileSwitcherTooltip();
                    renderSelectedFileSection().catch(showFatal);
                };
            }
            const holder = el('div');
            holder.id = 'perfile-holder';
            perfileHolder = holder;
            staging.appendChild(holder);
            await renderSelectedFileSection({ generation: generation, holder: holder });
        }
    }

    // ---- export (self-contained HTML / print-to-PDF) -------------------------
    function resizeAllPlots() {
        for (let i = 0; i < plotCharts.length; i++) {
            const e = plotCharts[i];
            if (e && e.host && e.host.isConnected && typeof e.build === 'function') {
                try {
                    e.build();
                } catch (_) { /* ignore */ }
            }
        }
    }

    /**
     * Resize plots after layout. Uses window.innerWidth as a floor so shrink-wrapped
     * roots still expand subplot canvases to the webview width.
     */
    function settleLayout() {
        return new Promise(resolve => {
            const run = () => {
                resizeAllPlots();
                requestAnimationFrame(() => {
                    resizeAllPlots();
                    setTimeout(resolve, 80);
                });
            };
            requestAnimationFrame(() => {
                requestAnimationFrame(run);
            });
        });
    }

    function restoreInfoText() {
        if (infoEl && payload) {
            infoEl.textContent =
                payload.files.length + ' file' + (payload.files.length === 1 ? '' : 's');
        }
    }

    /** Fallback if dashboard-print.css cannot be read from the live document (CORS). */
    var EXPORT_PRINT_CSS_FALLBACK =
        '@media print{' +
        '#dashboard-toolbar,#dashboard-fileinfo,#params-bar,.export-toolbar,.export-tip,' +
        '#dash-editor-left,#dash-editor-right,#dash-editor-dock,' +
        '.widget-actions,.report-toc,.back-top{display:none!important;}' +
        'html,body,.export-doc,#dashboard-root,.dash-widget,.report-hero,.export-header,' +
        '.markdown-body code,table.dash-table th,.vsp-export-table th{' +
        'background:#fff!important;color:#111!important;' +
        '-webkit-print-color-adjust:exact;print-color-adjust:exact;}' +
        '.recipe,.gate-page,.gate-hero,.gate-hint,.report-header,.report-section,.export-page{' +
        'background:#fff!important;color:#111!important;' +
        '-webkit-print-color-adjust:exact;print-color-adjust:exact;}' +
        '.uplot,.uplot .uplot-legend,.dash-plot,[data-vsp-plot],.export-plot-img{' +
        'background:#1e1e1e!important;color:#d4d4d4!important;' +
        '-webkit-print-color-adjust:exact;print-color-adjust:exact;}' +
        '.widget-title,.stat-label,.check-label,.check-detail,.dash-gate-note,.export-meta,.section-heading,' +
        '.dash-section>.section-heading,.lead,.hero-sub,.hero-eyebrow,.report-subtitle,' +
        '.report-runid{color:#333!important;}' +
        '.uplot .uplot-title,.uplot .uplot-legend,.uplot .uplot-legend th,' +
        '.uplot .uplot-legend td,.uplot .uplot-legend .series,.uplot .uplot-axis-label{' +
        'color:#ccc!important;}' +
        '.stat-value,.section-heading,.dash-section>.section-heading,.hero-eyebrow,' +
        '.report-runid,table.dash-table th,.vsp-export-table th{color:#0a5a8a!important;}' +
        '.stat-value.error,.dash-error{color:#a40000!important;}' +
        '.dash-widget,.report-hero,.export-header,table.dash-table th,table.dash-table td,' +
        '.vsp-export-table th,.vsp-export-table td{border-color:#ccc!important;}' +
        'table.dash-table th,table.dash-table td:not([class*="cell-"]),' +
        '.vsp-export-table th,.vsp-export-table td:not([class*="cell-"]){' +
        'background:#fff!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;}' +
        'table.dash-table td[class*="cell-"],.vsp-export-table td[class*="cell-"]{' +
        '-webkit-print-color-adjust:exact;print-color-adjust:exact;}' +
        '.vsp-export-filter{background:#fff!important;color:#111!important;border-color:#ccc!important;}' +
        '.export-header{border-bottom:1px solid #ccc;margin-bottom:16px;padding-bottom:8px;}' +
        '.events-scroll,.export-grid,.export-grid-root,[data-vsp-grid]{' +
        'max-height:none!important;height:auto!important;overflow:visible!important;}' +
        'table.dash-table.export-grid td,table.dash-table.export-grid th,' +
        '.vsp-export-table td,.vsp-export-table th{font-size:11px!important;}' +
        '.export-plot-img{width:100%;max-width:100%;height:auto;}' +
        '.badge-pass,.badge-warn,.badge-fail,.badge-err,.dash-verdict{' +
        '-webkit-print-color-adjust:exact;print-color-adjust:exact;}' +
        'html,body,#dashboard-root,.export-doc{height:auto!important;max-height:none!important;' +
        'overflow:visible!important;min-height:0!important;}' +
        'body{display:block!important;}' +
        '.export-page,.report-hero{page-break-inside:avoid;break-inside:avoid;}' +
        '.dash-section,.dash-widget,[data-vsp-plot],[data-vsp-grid]{' +
        'page-break-inside:auto;break-inside:auto;}' +
        '.export-page{page-break-after:always;break-after:page;}' +
        '.export-page:last-child{page-break-after:auto;break-after:auto;}' +
        '}';

    function collectExportCss() {
        let css = '';
        let printCss = '';
        document.querySelectorAll('style').forEach(s => {
            css += s.textContent || '';
        });
        try {
            for (let i = 0; i < document.styleSheets.length; i++) {
                const sheet = document.styleSheets[i];
                if (!sheet.href) {
                    continue;
                }
                // Light print sheet only — never inline dashboard-print-dark.css
                // (linked with media="not all") or static Export Print → PDF stays dark.
                const href = sheet.href;
                const isPrint =
                    href.indexOf('dashboard-print.css') >= 0 &&
                    href.indexOf('dashboard-print-dark') < 0;
                const isPlotTheme =
                    sheet.href.indexOf('uPlot') >= 0 || sheet.href.indexOf('darktheme') >= 0;
                if (!isPrint && !isPlotTheme) {
                    continue;
                }
                try {
                    const rules = sheet.cssRules || sheet.rules;
                    if (!rules) {
                        continue;
                    }
                    let block = '';
                    for (let j = 0; j < rules.length; j++) {
                        block += rules[j].cssText || '';
                    }
                    if (isPrint) {
                        printCss += block;
                    } else {
                        css += block;
                    }
                } catch (_) { /* CORS */ }
            }
        } catch (_) { /* ignore */ }
        // Screen chrome for exported docs (dark). Print overrides must come after.
        // Force full-width layout: replacing .dash-grid-host (width:100%) with
        // .export-grid-root otherwise shrink-wraps the table to column content.
        css +=
            'html,body.export-doc{width:100%;box-sizing:border-box;}' +
            '.export-doc{margin:0;padding:20px 28px;font-family:system-ui,Segoe UI,sans-serif;' +
            'background:#1e1e1e;color:#ccc;box-sizing:border-box;}' +
            '.export-doc #dashboard-root{width:100%;max-width:none;padding:0;box-sizing:border-box;}' +
            '.export-doc .dash-grid-layout,.export-doc .dash-rows-layout,' +
            '.export-doc .dash-columns-layout,.export-doc .dash-section,' +
            '.export-doc .dash-widget,.export-doc .export-grid-root,' +
            '.export-doc .events-scroll.export-grid,.export-doc .export-grid{' +
            'width:100%;max-width:none;box-sizing:border-box;}' +
            '.export-header{margin-bottom:16px;}' +
            '.export-header h1{font-size:18px;margin:0 0 6px 0;}' +
            '.export-meta{font-size:12px;color:#999;}' +
            '.export-page{margin-bottom:24px;}' +
            '.export-plot-img{display:block;width:100%;max-width:100%;height:auto;background:#1e1e1e;}' +
            '.export-grid{max-height:none!important;overflow:visible!important;}' +
            'table.dash-table.export-grid{width:100%;border-collapse:collapse;}' +
            'table.dash-table.export-grid td,table.dash-table.export-grid th{' +
            'font-size:12px;padding:6px 16px;}' +
            '.widget-actions{display:none!important;}';
        css += printCss || EXPORT_PRINT_CSS_FALLBACK;
        return css;
    }

    function buildStaticGridHtml(info) {
        const headers = (info && info.headers) || [];
        const rows = (info && info.rows) || [];
        const columnClassRules = (info && info.columnClassRules) || {};
        const defaultClassRules = info && info.defaultClassRules;
        const stylesCss = stylesObjectToCss(info && info.styles);
        // Single root so flattenAndSerialize can replaceChild(firstChild) without
        // dropping the table when a <style> precedes it.
        let html = '<div class="export-grid-root">';
        if (stylesCss) {
            html += '<style>' + stylesCss + '</style>';
        }
        html += '<div class="events-scroll export-grid"><table class="dash-table export-grid"><thead><tr>';
        for (let i = 0; i < headers.length; i++) {
            html += '<th>' + escapeHtml(headers[i]) + '</th>';
        }
        html += '</tr></thead><tbody>';
        for (let r = 0; r < rows.length; r++) {
            html += '<tr>';
            for (let c = 0; c < headers.length; c++) {
                const field = headers[c];
                const v = rows[r][field];
                const cls = evalCellClassNames(
                    v,
                    rows[r],
                    field,
                    columnClassRules,
                    defaultClassRules
                );
                html +=
                    '<td' +
                    (cls ? ' class="' + escapeHtml(cls) + '"' : '') +
                    '>' +
                    escapeHtml(v == null ? '' : v) +
                    '</td>';
            }
            html += '</tr>';
        }
        html += '</tbody></table></div></div>';
        return html;
    }

    /**
     * Snapshot live AG Grid export info (displayed columns + filtered/sorted rows),
     * falling back to the render-time `_vsExportGrid` snapshot.
     */
    function snapshotGridExportInfo(liveHost) {
        let info = null;
        const tracked = gridInstances.find(g => g.host === liveHost);
        if (tracked && tracked.api) {
            try {
                const api = tracked.api;
                const cols = api.getAllDisplayedColumns ? api.getAllDisplayedColumns() : [];
                const headers = cols
                    .map(c => c.getColDef().field || c.getColDef().headerName)
                    .filter(Boolean);
                const rows = [];
                api.forEachNodeAfterFilterAndSort(node => {
                    if (node.data) {
                        rows.push(node.data);
                    }
                });
                info = { headers: headers, rows: rows };
            } catch (_) {
                info = null;
            }
        }
        if (!info) {
            info = liveHost._vsExportGrid || null;
        } else if (liveHost._vsExportGrid) {
            info = Object.assign({}, liveHost._vsExportGrid, {
                headers: info.headers,
                rows: info.rows
            });
        }
        return info;
    }

    /**
     * Replace live AG Grid hosts with static HTML tables in the document (CLI PDF).
     * Virtualized AG Grid + `height:auto` print CSS collapses the row viewport to empty
     * bars with only pagination visible; static tables paginate correctly.
     */
    function flattenLiveGridsForPdf(root) {
        const scope = root || document;
        const liveGrids = scope.querySelectorAll
            ? scope.querySelectorAll('.dash-grid-host')
            : [];
        for (let i = 0; i < liveGrids.length; i++) {
            const liveHost = liveGrids[i];
            if (!liveHost || !liveHost.parentNode) {
                continue;
            }
            const info = snapshotGridExportInfo(liveHost);
            const wrapper = document.createElement('div');
            wrapper.innerHTML = info
                ? buildStaticGridHtml(info)
                : '<div class="dash-error">Grid data unavailable for PDF</div>';
            const replacement = wrapper.firstChild;
            if (replacement) {
                liveHost.parentNode.replaceChild(replacement, liveHost);
            }
        }
        return liveGrids.length;
    }

    try {
        window.__vsplotterFlattenGridsForPdf = flattenLiveGridsForPdf;
    } catch (_) { /* ignore */ }

    async function plotHostToImg(entry) {
        const Exp = window.VSPlotterExportUPlot;
        let canvas = null;
        if (Exp && typeof Exp.exportUPlotToCanvas === 'function') {
            try {
                canvas = await Exp.exportUPlotToCanvas(entry.chart);
            } catch (_) {
                canvas = null;
            }
        }
        if (!canvas && entry.chart && entry.chart.ctx && entry.chart.ctx.canvas) {
            canvas = entry.chart.ctx.canvas;
        }
        if (!canvas) {
            return null;
        }
        const img = document.createElement('img');
        img.className = 'export-plot-img';
        img.alt = 'plot';
        img.src = canvas.toDataURL('image/png');
        // Fill the exported widget — do not lock to the IDE webview pixel width
        // (that left a large empty gutter when the HTML is opened in a wide browser).
        img.style.width = '100%';
        img.style.height = 'auto';
        img.style.display = 'block';
        return img;
    }

    async function flattenAndSerialize(sourceRoot) {
        const clone = sourceRoot.cloneNode(true);
        clone.querySelectorAll('.widget-actions').forEach(n => n.remove());

        const livePlots = sourceRoot.querySelectorAll('.dash-plot');
        const clonePlots = clone.querySelectorAll('.dash-plot');
        for (let i = 0; i < livePlots.length; i++) {
            const liveHost = livePlots[i];
            const cloneHost = clonePlots[i];
            if (!cloneHost) {
                continue;
            }
            const entry = plotCharts.find(p => p.host === liveHost);
            if (!entry) {
                // Fallback: raw canvas snapshot
                const cv = liveHost.querySelector('canvas');
                if (cv) {
                    const img = document.createElement('img');
                    img.className = 'export-plot-img';
                    img.alt = 'plot';
                    img.src = cv.toDataURL('image/png');
                    cloneHost.innerHTML = '';
                    cloneHost.appendChild(img);
                }
                continue;
            }
            const img = await plotHostToImg(entry);
            cloneHost.innerHTML = '';
            if (img) {
                cloneHost.appendChild(img);
            }
        }

        const liveGrids = sourceRoot.querySelectorAll('.dash-grid-host');
        const cloneGrids = clone.querySelectorAll('.dash-grid-host');
        for (let i = 0; i < liveGrids.length; i++) {
            const liveHost = liveGrids[i];
            const cloneHost = cloneGrids[i];
            if (!cloneHost) {
                continue;
            }
            // Prefer live AG Grid state (respects current column order / filter / sort);
            // fall back to the raw export snapshot captured at render time.
            const info = snapshotGridExportInfo(liveHost);
            const wrapper = document.createElement('div');
            wrapper.innerHTML = info
                ? buildStaticGridHtml(info)
                : '<div class="dash-error">Grid data unavailable for export</div>';
            cloneHost.parentNode.replaceChild(wrapper.firstChild, cloneHost);
        }

        return sourceRoot === rootEl || (sourceRoot && sourceRoot.id === 'perfile-holder')
            ? clone.innerHTML
            : clone.outerHTML;
    }

    /** Report metadata block (runId / subtitle / fields / logo) for the export header. */
    function buildReportMetaHtml() {
        const report = payload && payload.report;
        if (!report) {
            return '';
        }
        let html = '';
        if (report.logo && typeof report.logo === 'string') {
            html +=
                '<div class="export-meta"><img class="report-logo" src="' +
                escapeHtml(report.logo) +
                '" alt="" style="max-height:48px;max-width:200px;display:block;margin-bottom:8px;"></div>\n';
        }
        if (report.runId) {
            html += '<div class="export-meta">Run: ' + escapeHtml(report.runId) + '</div>\n';
        }
        if (report.subtitle) {
            html += '<div class="export-meta">' + escapeHtml(report.subtitle) + '</div>\n';
        }
        if (report.fields && typeof report.fields === 'object') {
            const keys = Object.keys(report.fields);
            if (keys.length) {
                html += '<table class="dash-table" style="width:auto;margin-top:6px;"><tbody>';
                for (const k of keys) {
                    html += '<tr><td>' + escapeHtml(k) + '</td><td>' +
                        escapeHtml(String(report.fields[k])) + '</td></tr>';
                }
                html += '</tbody></table>\n';
            }
        }
        return html;
    }

    /** Verdict summary line derived from the accumulated check states (if any). */
    function buildVerdictHtml() {
        if (!checkRollup.length) {
            return '';
        }
        let worst = 'pass';
        let pass = 0;
        let warn = 0;
        let fail = 0;
        for (const c of checkRollup) {
            const st = c.state === 'err' ? 'fail' : c.state;
            worst = worseStatus(worst, st);
            if (c.state === 'pass') {
                pass++;
            } else if (c.state === 'warn') {
                warn++;
            } else {
                fail++;
            }
        }
        const label = worst === 'pass' ? 'PASS' : (worst === 'warn' ? 'WARN' : 'FAIL');
        return '<div class="dash-verdict dash-verdict-' + worst + '">' +
            '<span>Verdict: ' + label + '</span>' +
            '<span class="verdict-counts">' + pass + ' pass · ' + warn +
            ' warn · ' + fail + ' fail</span></div>\n';
    }

    /** Build the dashboard `def` slice for an export manifest (paths + widgets). */
    function buildExportManifestDef() {
        const def = {
            name: payload.name,
            title: payload.title,
            mode: payload.mode,
            x: payload.x,
            widgets: activeWidgets(),
            report: payload.report,
            baseline: payload.baseline,
            params: payload.params,
            files: payload.files
        };
        if (payload.htmlPath) {
            def.html = payload.htmlPath;
        } else if (payload.html) {
            // Ad-hoc HTML without a path still needs a declared html field for validation.
            def.html = 'embedded.html';
        }
        if (payload.hookPath) {
            def.hook = payload.hookPath;
        } else if (payload.hook) {
            def.hook = 'embedded.js';
        }
        return def;
    }

    /** Embeddable manifest so an exported HTML file can be re-opened live. */
    function buildManifestScript(exportMode) {
        const manifest = {
            version: 2,
            mode: exportMode === 'interactive' ? 'interactive' : 'static',
            def: buildExportManifestDef(),
            files: payload.files,
            params: paramValues
        };
        if (payload.html) {
            manifest.htmlBody = isTrusted()
                ? payload.html
                : sanitizeHtmlForUntrustedLocal(payload.html);
        }
        if (payload.hook) {
            // Hook source is only executed when the workspace is trusted on re-open.
            manifest.hookBody = payload.hook;
        }
        // Escape `<` so a `</script>` cannot appear inside the JSON payload.
        const json = JSON.stringify(manifest).replace(/</g, '\\u003c');
        return '<script type="application/vnd.vsplotter.dashboard+json" ' +
            'id="vsp-dashboard-manifest">\n' + json + '\n</script>';
    }

    function assembleDocument(bodyHtml, exportMode) {
        const title = (payload && (payload.title || payload.name)) || 'Dashboard';
        const files = (payload && payload.files) || [];
        const stamp = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
        const fileList = files.map(basenameOf).join(', ');
        const css = collectExportCss();
        const mode = exportMode === 'interactive' ? 'interactive' : 'static';
        return (
            '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n' +
            '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
            '<title>' +
            escapeHtml(title) +
            '</title>\n<style>\n' +
            css +
            '\n</style>\n</head>\n<body class="export-doc">\n' +
            '<header class="export-header">\n' +
            '<h1>' +
            escapeHtml(title) +
            '</h1>\n' +
            buildReportMetaHtml() +
            '<div class="export-meta">Exported ' +
            escapeHtml(stamp) +
            (fileList ? ' · Sources: ' + escapeHtml(fileList) : '') +
            '</div>\n' +
            '<div class="export-meta">Tip: use your browser&apos;s Print → Save as PDF for a PDF copy.</div>\n' +
            '</header>\n' +
            buildVerdictHtml() +
            '<main id="dashboard-root">\n' +
            bodyHtml +
            '\n</main>\n' +
            buildManifestScript(mode) +
            '\n</body>\n</html>\n'
        );
    }

    /** Rough size of an interactive export (assets + series + grid rows). */
    function estimateInteractiveExportBytes() {
        // uPlot IIFE + CSS + export-runtime + HTML chrome
        let bytes = 70000;
        for (let i = 0; i < plotCharts.length; i++) {
            const chart = plotCharts[i] && plotCharts[i].chart;
            const data = chart && chart.data;
            if (!data || !data.length) {
                continue;
            }
            const pts = (data[0] && data[0].length) || 0;
            bytes += pts * data.length * 12;
        }
        for (let i = 0; i < gridInstances.length; i++) {
            const tracked = gridInstances[i];
            let rows = 0;
            let cols = 1;
            if (tracked && tracked.api && typeof tracked.api.forEachNodeAfterFilterAndSort === 'function') {
                try {
                    const displayed = tracked.api.getAllDisplayedColumns
                        ? tracked.api.getAllDisplayedColumns()
                        : [];
                    cols = Math.max(1, displayed.length || 1);
                    tracked.api.forEachNodeAfterFilterAndSort(function () {
                        rows++;
                    });
                } catch (_) {
                    rows = 0;
                }
            } else if (tracked && tracked.host && tracked.host._vsExportGrid) {
                const info = tracked.host._vsExportGrid;
                rows = (info.rows && info.rows.length) || 0;
                cols = Math.max(1, (info.headers && info.headers.length) || 1);
            }
            bytes += rows * cols * 24;
        }
        // Multi-file "all" may multiply roughly by file count for per-file modes.
        const mode = (payload && payload.mode) || 'per-file';
        if (
            payload &&
            payload.files &&
            payload.files.length > 1 &&
            (mode === 'per-file' || mode === 'both')
        ) {
            bytes = Math.round(bytes * Math.min(payload.files.length, 8));
        }
        return bytes;
    }

    function jsonSafeClone(value) {
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (_) {
            return undefined;
        }
    }

    function sanitizeSeriesArr(series) {
        if (!Array.isArray(series)) {
            return [{}, {}];
        }
        return series.map(function (s) {
            if (!s || typeof s !== 'object') {
                return {};
            }
            const out = {};
            const keys = [
                'label',
                'stroke',
                'fill',
                'width',
                'spanGaps',
                'show',
                'scale',
                'dash',
                'points',
                'value'
            ];
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                if (s[k] !== undefined && typeof s[k] !== 'function') {
                    const cloned = jsonSafeClone(s[k]);
                    if (cloned !== undefined) {
                        out[k] = cloned;
                    }
                }
            }
            return out;
        });
    }

    function sanitizePlotOpts(entry) {
        const u = entry && entry.chart;
        // uPlot instances do not expose their construction options, so use the
        // opts captured at mount time (series strokes, axes, scales.x.time=false, …).
        const raw = (entry && entry.opts) || {};
        const out = {};
        const title = raw.title;
        if (typeof title === 'string') {
            out.title = title;
        }
        out.series = sanitizeSeriesArr(raw.series);
        if (raw.axes) {
            const axes = jsonSafeClone(raw.axes);
            if (axes) {
                out.axes = axes;
            }
        }
        if (raw.scales) {
            const scales = jsonSafeClone(raw.scales);
            if (scales) {
                out.scales = scales;
            }
        }
        if (raw.legend) {
            const legend = jsonSafeClone(raw.legend);
            if (legend) {
                out.legend = legend;
            }
        }
        if (raw.cursor) {
            const cursor = jsonSafeClone(raw.cursor);
            if (cursor) {
                // Drop function hooks inside cursor
                if (cursor.dataIdx && typeof cursor.dataIdx === 'function') {
                    delete cursor.dataIdx;
                }
                out.cursor = cursor;
            }
        }
        try {
            const rect = u.root && u.root.getBoundingClientRect ? u.root.getBoundingClientRect() : null;
            // Height is useful as a default; width must be remeasured in the browser
            // so interactive exports fill the page (IDE panel width is often narrower).
            if (rect && rect.height) {
                out.height = Math.round(rect.height);
            }
        } catch (_) { /* ignore */ }
        if (typeof u.height === 'number') {
            out.height = u.height;
        }
        // Intentionally omit opts.width — export-runtime sizes to the host.
        return out;
    }

    function readGridExportInfo(liveHost) {
        let info = null;
        const tracked = gridInstances.find(function (g) {
            return g.host === liveHost;
        });
        if (tracked && tracked.api) {
            try {
                const api = tracked.api;
                const cols = api.getAllDisplayedColumns ? api.getAllDisplayedColumns() : [];
                const headers = cols
                    .map(function (c) {
                        return c.getColDef().field || c.getColDef().headerName;
                    })
                    .filter(Boolean);
                const rows = [];
                api.forEachNodeAfterFilterAndSort(function (node) {
                    if (node.data) {
                        rows.push(node.data);
                    }
                });
                info = { headers: headers, rows: rows };
            } catch (_) {
                info = null;
            }
        }
        const snap = liveHost._vsExportGrid || null;
        if (!info) {
            info = snap;
        } else if (snap) {
            info = Object.assign({}, snap, {
                headers: info.headers,
                rows: info.rows
            });
        }
        return info;
    }

    /**
     * Clone dashboard DOM for interactive export: plots/grids become placeholders;
     * series/grid data accumulates into `acc`.
     */
    function serializeInteractive(sourceRoot, acc) {
        const clone = sourceRoot.cloneNode(true);
        clone.querySelectorAll('.widget-actions').forEach(function (n) {
            n.remove();
        });

        const livePlots = sourceRoot.querySelectorAll('.dash-plot');
        const clonePlots = clone.querySelectorAll('.dash-plot');
        for (let i = 0; i < livePlots.length; i++) {
            const liveHost = livePlots[i];
            const cloneHost = clonePlots[i];
            if (!cloneHost) {
                continue;
            }
            const entry = plotCharts.find(function (p) {
                return p.host === liveHost;
            });
            const id = acc.plots.length;
            cloneHost.setAttribute('data-vsp-plot', String(id));
            cloneHost.innerHTML = '';
            if (entry && entry.chart && entry.chart.data) {
                const opts = sanitizePlotOpts(entry);
                if (opts.height) {
                    cloneHost.setAttribute('data-height', String(opts.height));
                    cloneHost.style.minHeight = opts.height + 'px';
                }
                acc.plots.push({
                    id: id,
                    data: jsonSafeClone(entry.chart.data),
                    opts: opts,
                    decor: jsonSafeClone(entry.decor) || undefined
                });
            } else {
                // Non-uPlot canvas: fall back to a static PNG snapshot inside the placeholder.
                const cv = liveHost.querySelector('canvas');
                if (cv) {
                    try {
                        const img = document.createElement('img');
                        img.className = 'export-plot-img';
                        img.alt = 'plot';
                        img.src = cv.toDataURL('image/png');
                        cloneHost.removeAttribute('data-vsp-plot');
                        cloneHost.appendChild(img);
                    } catch (_) { /* ignore */ }
                }
            }
        }

        const liveGrids = sourceRoot.querySelectorAll('.dash-grid-host');
        const cloneGrids = clone.querySelectorAll('.dash-grid-host');
        for (let i = 0; i < liveGrids.length; i++) {
            const liveHost = liveGrids[i];
            const cloneHost = cloneGrids[i];
            if (!cloneHost) {
                continue;
            }
            const info = readGridExportInfo(liveHost);
            const id = acc.grids.length;
            const placeholder = document.createElement('div');
            placeholder.setAttribute('data-vsp-grid', String(id));
            if (info) {
                const gridPayload = {
                    id: id,
                    headers: info.headers || [],
                    rows: info.rows || []
                };
                if (info.columnClassRules && Object.keys(info.columnClassRules).length) {
                    gridPayload.columnClassRules = info.columnClassRules;
                }
                if (info.defaultClassRules) {
                    gridPayload.defaultClassRules = info.defaultClassRules;
                }
                if (info.styles) {
                    gridPayload.styles = info.styles;
                }
                acc.grids.push(gridPayload);
            } else {
                acc.grids.push({ id: id, headers: [], rows: [] });
            }
            cloneHost.parentNode.replaceChild(placeholder, cloneHost);
        }

        return sourceRoot === rootEl || (sourceRoot && sourceRoot.id === 'perfile-holder')
            ? clone.innerHTML
            : clone.outerHTML;
    }

    async function captureAllFileSectionsInteractive(acc) {
        const mode = (payload && payload.mode) || 'per-file';
        const original = switcherEl ? switcherEl.value : null;
        const parts = [];

        if (mode === 'both') {
            const holder = document.getElementById('perfile-holder');
            if (holder) {
                const collected = [];
                let sib = holder.previousElementSibling;
                while (sib) {
                    collected.unshift(sib);
                    sib = sib.previousElementSibling;
                }
                const chunks = [];
                for (let i = 0; i < collected.length; i++) {
                    chunks.push(serializeInteractive(collected[i], acc));
                }
                if (chunks.length) {
                    parts.push('<div class="export-page">' + chunks.join('') + '</div>');
                }
            }
        }

        for (let i = 0; i < payload.files.length; i++) {
            if (infoEl) {
                infoEl.textContent =
                    'Exporting ' + (i + 1) + '/' + payload.files.length + '…';
            }
            if (switcherEl) {
                switcherEl.value = payload.files[i];
            }
            await renderSelectedFileSection();
            await settleLayout();
            const holder = document.getElementById('perfile-holder') || rootEl;
            const sectionHtml = serializeInteractive(holder, acc);
            parts.push('<div class="export-page">' + sectionHtml + '</div>');
        }

        if (switcherEl && original != null) {
            switcherEl.value = original;
            await renderSelectedFileSection();
            await settleLayout();
        }
        return parts.join('\n');
    }

    async function captureAllFileSections() {
        const mode = (payload && payload.mode) || 'per-file';
        const original = switcherEl ? switcherEl.value : null;
        const parts = [];

        // When mode is "both", export the aggregate block once before per-file pages.
        if (mode === 'both') {
            const holder = document.getElementById('perfile-holder');
            if (holder) {
                const collected = [];
                let sib = holder.previousElementSibling;
                while (sib) {
                    collected.unshift(sib);
                    sib = sib.previousElementSibling;
                }
                const chunks = [];
                for (let i = 0; i < collected.length; i++) {
                    chunks.push(await flattenAndSerialize(collected[i]));
                }
                if (chunks.length) {
                    parts.push('<div class="export-page">' + chunks.join('') + '</div>');
                }
            }
        }

        for (let i = 0; i < payload.files.length; i++) {
            if (infoEl) {
                infoEl.textContent =
                    'Exporting ' + (i + 1) + '/' + payload.files.length + '…';
            }
            if (switcherEl) {
                switcherEl.value = payload.files[i];
            }
            await renderSelectedFileSection();
            await settleLayout();
            const holder = document.getElementById('perfile-holder') || rootEl;
            const sectionHtml = await flattenAndSerialize(holder);
            parts.push('<div class="export-page">' + sectionHtml + '</div>');
        }

        if (switcherEl && original != null) {
            switcherEl.value = original;
            await renderSelectedFileSection();
            await settleLayout();
        }
        return parts.join('\n');
    }

    async function handleExport(scope, format) {
        if (!payload || !rootEl) {
            throw new Error('Dashboard is not ready to export');
        }
        if (infoEl) {
            infoEl.textContent = 'Exporting…';
        }
        await settleLayout();

        const mode = payload.mode || 'per-file';
        const exportFormat = format === 'interactive' ? 'interactive' : 'static';
        const suggested =
            String(payload.title || payload.name || 'dashboard')
                .replace(/[^\w.\-]+/g, '_')
                .replace(/^_+|_+$/g, '') || 'dashboard';
        const stamp = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
        const fileList = ((payload && payload.files) || []).map(basenameOf).join(', ');
        const metaLine =
            'Exported ' +
            stamp +
            (fileList ? ' · Sources: ' + fileList : '');

        if (exportFormat === 'interactive') {
            const acc = { plots: [], grids: [] };
            let bodyHtml;
            if (
                scope === 'all' &&
                (mode === 'per-file' || mode === 'both') &&
                payload.files.length > 1
            ) {
                bodyHtml = await captureAllFileSectionsInteractive(acc);
            } else {
                bodyHtml = serializeInteractive(rootEl, acc);
            }
            const exportMsg = {
                command: 'exportDashboardInteractive',
                bodyHtml: bodyHtml,
                css: collectExportCss(),
                payloadJson: JSON.stringify(acc).replace(/</g, '\\u003c'),
                suggestedName: suggested + '.html',
                title: (payload && (payload.title || payload.name)) || 'Dashboard',
                metaLine: metaLine,
                reportMetaHtml: buildReportMetaHtml(),
                verdictHtml: buildVerdictHtml(),
                manifest: {
                    version: 2,
                    mode: 'interactive',
                    def: buildExportManifestDef(),
                    files: payload.files,
                    params: paramValues,
                    htmlBody: payload.html
                        ? (isTrusted() ? payload.html : sanitizeHtmlForUntrustedLocal(payload.html))
                        : undefined,
                    hookBody: payload.hook || undefined
                }
            };
            if (exportOutputPath) {
                exportMsg.outputPath = exportOutputPath;
            }
            exportOutputPath = null;
            vscode.postMessage(exportMsg);
            restoreInfoText();
            return;
        }

        let bodyHtml;
        if (
            scope === 'all' &&
            (mode === 'per-file' || mode === 'both') &&
            payload.files.length > 1
        ) {
            bodyHtml = await captureAllFileSections();
        } else {
            bodyHtml = await flattenAndSerialize(rootEl);
        }

        const exportMsg = {
            command: 'exportDashboardHtml',
            html: assembleDocument(bodyHtml, 'static'),
            suggestedName: suggested + '.html'
        };
        if (exportOutputPath) {
            exportMsg.outputPath = exportOutputPath;
        }
        exportOutputPath = null;
        vscode.postMessage(exportMsg);
        restoreInfoText();
    }

    vscode.postMessage({ command: 'initComplete' });
})();
