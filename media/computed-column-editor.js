/**
 * Shared modal for defining a computed column (chart plotComputedColumns or grid valueGetter).
 * Requires computed-column-presets.js (VsplotterComputedPresets).
 */
(function (global) {
    'use strict';

    const PRE = global.VsplotterComputedPresets;
    if (!PRE) {
        console.error('computed-column-editor.js: load computed-column-presets.js first');
    }

    const SUFFIX_RE = /^[A-Za-z0-9_-]+$/;

    let modalEl = null;
    /** @type {object | null} */
    let activeOptions = null;

    let exprDebounceTimer = null;
    let analyzeNonce = 0;
    /** @type {number} */
    let lastPostedAnalyzeId = 0;

    /**
     * @param {{
     *   getTextarea: function(): HTMLTextAreaElement|null,
     *   getChoices: function(): { columnChoices?: string[], computedIdChoices?: string[], host?: string }|null,
     *   isEnabled?: function(): boolean,
     *   onChange?: function(): void,
     *   onAfterPick?: function(): void
     * }} hooks
     */
    function createFormulaAutocomplete(hooks) {
        /** @type {HTMLElement | null} */
        let acEl = null;
        /** @type {HTMLElement | null} */
        let acExprWrap = null;
        let acOpen = false;
        let acHighlight = -1;
        /** @type {{ label: string, insert: string, filter: string }[]} */
        let acItems = [];
        /** @type {{ label: string, insert: string, filter: string }[]} */
        let acItemsRendered = [];
        /** @type {'manual' | 'at' | null} */
        let acMode = null;
        /** @type {{ start: number, end: number } | null} */
        let acReplaceRange = null;

        function acDocumentClose(e) {
            if (!acOpen || !acEl) {
                return;
            }
            const ta = hooks.getTextarea();
            const t = e.target;
            if (acEl.contains(t) || (ta && ta.contains(t))) {
                return;
            }
            close();
        }

        function attachAcDocListener() {
            document.removeEventListener('click', acDocumentClose, true);
            setTimeout(function () {
                document.addEventListener('click', acDocumentClose, true);
            }, 0);
        }

        function buildAcSuggestions() {
            const opt = hooks.getChoices() || {};
            const items = [];
            function push(label, insert, filter) {
                items.push({
                    label: label,
                    insert: insert,
                    filter: (filter || label).toLowerCase()
                });
            }
            (opt.columnChoices || []).forEach(function (h) {
                push('Column: ' + h, 'params.data[' + JSON.stringify(h) + ']', h);
            });
            (opt.computedIdChoices || []).forEach(function (h) {
                if ((opt.columnChoices || []).indexOf(h) !== -1) {
                    return;
                }
                const insert =
                    opt.host === 'grid'
                        ? 'params.getValue(' + JSON.stringify(h) + ')'
                        : 'params.data[' + JSON.stringify(h) + ']';
                push('Computed: ' + h, insert, h);
            });
            push('rowIndex', 'params.rowIndex', 'rowindex');
            push('prev row (object)', 'params.prev', 'prev');
            push('getValue("…")', 'getValue("")', 'getvalue');
            push('params.getValue("…")', 'params.getValue("")', 'params.getvalue');
            push('Empty data bracket', 'params.data[""]', 'data');
            return items;
        }

        function close() {
            document.removeEventListener('click', acDocumentClose, true);
            acOpen = false;
            acMode = null;
            acReplaceRange = null;
            acHighlight = -1;
            if (acEl) {
                acEl.style.display = 'none';
                acEl.innerHTML = '';
            }
        }

        function positionAc() {
            if (!acExprWrap || !acEl) {
                return;
            }
            const ta = hooks.getTextarea();
            if (!ta) {
                return;
            }
            acEl.style.left = '0';
            acEl.style.top = Math.min(ta.offsetHeight + 4, acExprWrap.clientHeight - 8) + 'px';
        }

        function renderAcList(filterLower) {
            if (!acEl) {
                return;
            }
            const all = acItems;
            const filtered = !filterLower
                ? all.slice()
                : all.filter(function (x) {
                      return (
                          x.filter.indexOf(filterLower) !== -1 ||
                          x.label.toLowerCase().indexOf(filterLower) !== -1
                      );
                  });
            acItemsRendered = filtered;
            acHighlight = filtered.length > 0 ? 0 : -1;
            acEl.innerHTML = '';
            acEl.setAttribute('role', 'listbox');
            filtered.forEach(function (item, i) {
                const div = document.createElement('div');
                div.className = 'vsplotter-cc-ac-item' + (i === 0 ? ' active' : '');
                div.setAttribute('role', 'option');
                div.textContent = item.label;
                div.dataset.index = String(i);
                div.addEventListener('mousedown', function (e) {
                    e.preventDefault();
                    applyAcPick(item);
                });
                acEl.appendChild(div);
            });
            acEl.style.display = filtered.length > 0 ? 'block' : 'none';
            positionAc();
        }

        function applyAcPick(item) {
            const ta = hooks.getTextarea();
            if (!ta || !item) {
                close();
                return;
            }
            let start;
            let end;
            const v = ta.value;
            if (acMode === 'at' && acReplaceRange) {
                start = acReplaceRange.start;
                end = acReplaceRange.end;
            } else {
                start = end = typeof ta.selectionStart === 'number' ? ta.selectionStart : v.length;
            }
            const ins = item.insert;
            const newVal = v.slice(0, start) + ins + v.slice(end);
            ta.value = newVal;
            let caret = start + ins.length;
            if (ins === 'getValue("")') {
                caret = start + 'getValue("'.length;
            } else if (ins === 'params.getValue("")') {
                caret = start + 'params.getValue("'.length;
            } else if (ins === 'params.data[""]') {
                caret = start + 'params.data["'.length;
            }
            ta.focus();
            ta.setSelectionRange(caret, caret);
            close();
            if (typeof hooks.onAfterPick === 'function') {
                hooks.onAfterPick();
            }
        }

        function openAcManual() {
            acMode = 'manual';
            acReplaceRange = null;
            acItems = buildAcSuggestions();
            acOpen = true;
            renderAcList('');
            attachAcDocListener();
        }

        function updateAcAtFilter() {
            const ta = hooks.getTextarea();
            if (!ta || acMode !== 'at') {
                return;
            }
            const v = ta.value;
            const pos = typeof ta.selectionStart === 'number' ? ta.selectionStart : v.length;
            let i = pos - 1;
            while (i >= 0 && v[i] !== '@') {
                const c = v[i];
                if (c === ' ' || c === '\n' || c === '\t' || c === ']' || c === ')') {
                    close();
                    return;
                }
                i--;
            }
            if (i < 0 || v[i] !== '@') {
                close();
                return;
            }
            const frag = v.slice(i + 1, pos).toLowerCase();
            acReplaceRange = { start: i, end: pos };
            if (!acOpen) {
                acItems = buildAcSuggestions();
                acOpen = true;
            }
            renderAcList(frag);
        }

        function onKeydown(e) {
            if (hooks.isEnabled && !hooks.isEnabled()) {
                return;
            }
            const meta = e.metaKey || e.ctrlKey;
            if (meta && e.key === ' ') {
                e.preventDefault();
                openAcManual();
                return;
            }
            if (!acOpen) {
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                close();
                return;
            }
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (acItemsRendered.length === 0) {
                    return;
                }
                acHighlight = (acHighlight + 1) % acItemsRendered.length;
                updateAcHighlight();
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (acItemsRendered.length === 0) {
                    return;
                }
                acHighlight = (acHighlight - 1 + acItemsRendered.length) % acItemsRendered.length;
                updateAcHighlight();
                return;
            }
            if (e.key === 'Enter' && acOpen && acItemsRendered.length > 0) {
                e.preventDefault();
                const item = acItemsRendered[acHighlight >= 0 ? acHighlight : 0];
                if (item) {
                    applyAcPick(item);
                }
            }
        }

        function updateAcHighlight() {
            if (!acEl) {
                return;
            }
            const nodes = acEl.querySelectorAll('.vsplotter-cc-ac-item');
            nodes.forEach(function (n, j) {
                n.classList.toggle('active', j === acHighlight);
            });
        }

        function onInput() {
            if (hooks.isEnabled && !hooks.isEnabled()) {
                return;
            }
            if (typeof hooks.onChange === 'function') {
                hooks.onChange();
            }
            const ta = hooks.getTextarea();
            if (!ta) {
                return;
            }
            const v = ta.value;
            const pos = typeof ta.selectionStart === 'number' ? ta.selectionStart : v.length;
            if (acMode === 'manual') {
                return;
            }
            if (pos > 0 && v[pos - 1] === '@') {
                acMode = 'at';
                attachAcDocListener();
                updateAcAtFilter();
                return;
            }
            if (acMode === 'at' && acOpen) {
                updateAcAtFilter();
            }
        }

        return {
            onInput: onInput,
            onKeydown: onKeydown,
            close: close,
            setElements: function (wrap, ac) {
                acExprWrap = wrap;
                acEl = ac;
            }
        };
    }

    /** @type {{ onInput: Function, onKeydown: Function, close: Function, setElements: Function } | null} */
    let modalAc = null;
    const formulaAcByTextarea = typeof WeakMap !== 'undefined' ? new WeakMap() : null;

    function closeAc() {
        if (modalAc) {
            modalAc.close();
        }
    }

    function escapeAttr(s) {
        return String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;');
    }

    function canPostToExtension() {
        return typeof global.window !== 'undefined' && typeof window.__vsplotterPostMessage === 'function';
    }

    function localCompileExpr(expr, host) {
        const t = String(expr || '').trim();
        if (!t) {
            return { ok: false, error: 'Expression is empty' };
        }
        try {
            if (host === 'grid') {
                // eslint-disable-next-line no-new-func
                new Function('params', 'return ' + t);
            } else {
                // eslint-disable-next-line no-new-func
                new Function('params', 'return (' + t + ')');
            }
            return { ok: true };
        } catch (e) {
            return { ok: false, error: e && e.message ? e.message : String(e) };
        }
    }

    function knownRefSet() {
        const opt = activeOptions;
        if (!opt) {
            return new Set();
        }
        const s = new Set();
        (opt.columnChoices || []).forEach(function (h) {
            s.add(h);
        });
        (opt.computedIdChoices || []).forEach(function (h) {
            s.add(h);
        });
        return s;
    }

    function syncDepsFromRefs(references) {
        const opt = activeOptions;
        if (!opt || opt.showDependsOn === false) {
            return;
        }
        const exclude = opt.editingFullId || null;
        const colCh = opt.columnChoices || [];
        const compCh = opt.computedIdChoices || [];
        const refs = (references || []).filter(function (r) {
            return r && r !== exclude;
        });
        fillDepsSelect(document.getElementById('vsplotter-cc-deps'), colCh, compCh, refs, exclude);
    }

    function setExprMessages(errText, warnText) {
        const errEl = document.getElementById('vsplotter-cc-err');
        const warnEl = document.getElementById('vsplotter-cc-warn');
        if (errEl) {
            errEl.textContent = errText || '';
        }
        if (warnEl) {
            warnEl.textContent = warnText || '';
        }
    }

    function runExprAnalyzeImmediate() {
        const opt = activeOptions;
        if (!opt || !modalEl || modalEl.style.display === 'none') {
            return;
        }
        if (!document.getElementById('vsplotter-cc-mode-expr').checked) {
            return;
        }
        const expr = document.getElementById('vsplotter-cc-expr').value;
        if (!String(expr).trim()) {
            setExprMessages('', '');
            return;
        }
        const host = opt.host || 'chart';
        if (canPostToExtension()) {
            const id = ++analyzeNonce;
            lastPostedAnalyzeId = id;
            window.__vsplotterPostMessage({
                command: 'analyzePlotComputedExpr',
                expr: expr,
                host: host,
                requestId: id
            });
        } else {
            const loc = localCompileExpr(expr, host);
            if (!loc.ok) {
                setExprMessages(loc.error || 'Invalid expression', '');
                return;
            }
            setExprMessages('', '');
            const known = knownRefSet();
            const unknown = [];
            (extractRefsLocal(expr) || []).forEach(function (r) {
                if (r && r !== (opt.editingFullId || '') && !known.has(r)) {
                    unknown.push(r);
                }
            });
            setExprMessages(
                '',
                unknown.length
                    ? 'Unknown refs (not in column list): ' + unknown.join(', ')
                    : ''
            );
            syncDepsFromRefs(extractRefsLocal(expr));
        }
    }

    /**
     * Lightweight mirror of TS extract (bracket / getValue forms only).
     * @param {string} expr
     * @returns {string[]}
     */
    function extractRefsLocal(expr) {
        const out = [];
        const seen = new Set();
        function add(s) {
            if (!s || seen.has(s)) {
                return;
            }
            seen.add(s);
            out.push(s);
        }
        function pushDq(inner) {
            if (!inner) {
                return;
            }
            try {
                add(JSON.parse('"' + inner + '"'));
            } catch (_e) {
                add(inner);
            }
        }
        function pushSq(inner) {
            if (!inner) {
                return;
            }
            add(
                inner.replace(/\\(.)/g, function (_x, ch) {
                    if (ch === "'") {
                        return "'";
                    }
                    if (ch === 'n') {
                        return '\n';
                    }
                    return ch;
                })
            );
        }
        let m;
        const reDataDq = /params\.data\s*\[\s*"((?:[^"\\]|\\.)*)"\s*\]/g;
        while ((m = reDataDq.exec(expr)) !== null) {
            pushDq(m[1]);
        }
        const reDataSq = /params\.data\s*\[\s*'((?:[^'\\]|\\.)*)'\s*\]/g;
        while ((m = reDataSq.exec(expr)) !== null) {
            pushSq(m[1]);
        }
        const reDataTpl = /params\.data\s*\[\s*`([^`]*?)`\s*\]/g;
        while ((m = reDataTpl.exec(expr)) !== null) {
            if (m[1].indexOf('${') === -1) {
                add(m[1]);
            }
        }
        const reGetDq = /(?<!\.)getValue\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g;
        while ((m = reGetDq.exec(expr)) !== null) {
            pushDq(m[1]);
        }
        const reGetSq = /(?<!\.)getValue\s*\(\s*'((?:[^'\\]|\\.)*)'\s*\)/g;
        while ((m = reGetSq.exec(expr)) !== null) {
            pushSq(m[1]);
        }
        const rePGDq = /\bparams\.getValue\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g;
        while ((m = rePGDq.exec(expr)) !== null) {
            pushDq(m[1]);
        }
        const rePGSq = /\bparams\.getValue\s*\(\s*'((?:[^'\\]|\\.)*)'\s*\)/g;
        while ((m = rePGSq.exec(expr)) !== null) {
            pushSq(m[1]);
        }
        return out;
    }

    function scheduleExprAnalyze() {
        if (exprDebounceTimer) {
            clearTimeout(exprDebounceTimer);
        }
        exprDebounceTimer = setTimeout(function () {
            exprDebounceTimer = null;
            runExprAnalyzeImmediate();
        }, 280);
    }

    function flushExprAnalyze() {
        if (exprDebounceTimer) {
            clearTimeout(exprDebounceTimer);
            exprDebounceTimer = null;
        }
        runExprAnalyzeImmediate();
    }


    function ensureModal() {
        if (modalEl) {
            return;
        }
        const wrap = document.createElement('div');
        wrap.id = 'vsplotter-cc-editor-modal';
        wrap.className = 'modal vsplotter-cc-editor-modal';
        wrap.setAttribute('aria-hidden', 'true');
        wrap.style.display = 'none';
        wrap.innerHTML =
            '<div class="modal-content vsplotter-cc-editor-content">' +
            '<div class="modal-header">' +
            '<h3 id="vsplotter-cc-title">Computed column</h3>' +
            '<span class="codicon codicon-close" id="vsplotter-cc-close-x" style="cursor:pointer;font-size:16px;" title="Close"></span>' +
            '</div>' +
            '<div class="modal-body vsplotter-cc-editor-body">' +
            '<div id="vsplotter-cc-id-block" class="form-group">' +
            '<label>Synthetic id</label>' +
            '<div class="vsplotter-cc-id-line">' +
            '<span id="vsplotter-cc-prefix" class="vsplotter-cc-prefix"></span>' +
            '<input type="text" id="vsplotter-cc-suffix" class="input" placeholder="short name" spellcheck="false" style="flex:1;min-width:120px;" />' +
            '</div>' +
            '</div>' +
            '<div class="form-group">' +
            '<label>Definition</label>' +
            '<div class="vsplotter-cc-row">' +
            '<label style="margin:0;"><input type="radio" name="vsplotter-cc-mode" id="vsplotter-cc-mode-expr" value="expr" /> Expression</label>' +
            '<label style="margin:0;"><input type="radio" name="vsplotter-cc-mode" id="vsplotter-cc-mode-src" value="source" /> Source column</label>' +
            '</div>' +
            '</div>' +
            '<div class="form-group" id="vsplotter-cc-expr-wrap">' +
            '<label for="vsplotter-cc-expr">Expression (JavaScript, body of <code>return</code>) — <span class="vsplotter-cc-hint">Ctrl+Space or @ for suggestions</span></label>' +
            '<div class="vsplotter-cc-expr-field">' +
            '<textarea id="vsplotter-cc-expr" class="input vsplotter-cc-expr" spellcheck="false" placeholder="e.g. params.data[&quot;Time&quot;]"></textarea>' +
            '<div id="vsplotter-cc-ac" class="vsplotter-cc-ac" style="display:none;" role="listbox"></div>' +
            '</div>' +
            '</div>' +
            '<div class="form-group" id="vsplotter-cc-src-wrap" style="display:none;">' +
            '<label for="vsplotter-cc-source">Source column</label>' +
            '<select id="vsplotter-cc-source" class="input"></select>' +
            '</div>' +
            '<div class="form-group" id="vsplotter-cc-deps-wrap">' +
            '<label for="vsplotter-cc-deps">dependsOn (Ctrl/Cmd+click)</label>' +
            '<select id="vsplotter-cc-deps" class="input vsplotter-cc-deps" multiple></select>' +
            '</div>' +
            '<div class="form-group">' +
            '<label for="vsplotter-cc-transform">Built-in transform — <span class="vsplotter-cc-hint">applied after the value from expression or source</span></label>' +
            '<select id="vsplotter-cc-transform" class="input"></select>' +
            '</div>' +
            '<div id="vsplotter-cc-warn" class="vsplotter-cc-warn"></div>' +
            '<div id="vsplotter-cc-err" class="vsplotter-cc-err"></div>' +
            '</div>' +
            '<div class="modal-footer">' +
            '<button type="button" class="toolbar-btn" id="vsplotter-cc-cancel">Cancel</button>' +
            '<button type="button" class="toolbar-btn" id="vsplotter-cc-save" style="background:rgba(14,99,156,0.7);color:#4FC1FF;">Save</button>' +
            '</div>' +
            '</div>';

        document.body.appendChild(wrap);
        modalEl = wrap;
        modalAc = createFormulaAutocomplete({
            getTextarea: function () {
                return document.getElementById('vsplotter-cc-expr');
            },
            getChoices: function () {
                return activeOptions;
            },
            isEnabled: function () {
                const mode = document.getElementById('vsplotter-cc-mode-expr');
                return !!(mode && mode.checked);
            },
            onChange: function () {
                setExprMessages('', '');
                scheduleExprAnalyze();
            },
            onAfterPick: function () {
                scheduleExprAnalyze();
            }
        });
        modalAc.setElements(
            wrap.querySelector('.vsplotter-cc-expr-field'),
            document.getElementById('vsplotter-cc-ac')
        );

        document.getElementById('vsplotter-cc-close-x').addEventListener('click', function () {
            cancelEditor();
        });
        document.getElementById('vsplotter-cc-cancel').addEventListener('click', function () {
            cancelEditor();
        });
        document.getElementById('vsplotter-cc-save').addEventListener('click', function () {
            saveEditor();
        });
        document.getElementById('vsplotter-cc-mode-expr').addEventListener('change', syncModeUi);
        document.getElementById('vsplotter-cc-mode-src').addEventListener('change', syncModeUi);
        const exprTa = document.getElementById('vsplotter-cc-expr');
        exprTa.addEventListener('input', function (e) {
            modalAc.onInput(e);
        });
        exprTa.addEventListener('keydown', function (e) {
            modalAc.onKeydown(e);
        });
        document.getElementById('vsplotter-cc-source').addEventListener('change', function () {
            if (document.getElementById('vsplotter-cc-mode-src').checked) {
                document.getElementById('vsplotter-cc-err').textContent = '';
            }
        });

        wrap.addEventListener('click', function (e) {
            if (e.target === wrap) {
                cancelEditor();
            }
        });
    }

    function syncModeUi() {
        const exprMode = document.getElementById('vsplotter-cc-mode-expr').checked;
        document.getElementById('vsplotter-cc-expr-wrap').style.display = exprMode ? 'block' : 'none';
        document.getElementById('vsplotter-cc-src-wrap').style.display = exprMode ? 'none' : 'block';
        const depsWrap = document.getElementById('vsplotter-cc-deps-wrap');
        const showDeps =
            exprMode && activeOptions && activeOptions.showDependsOn !== false;
        depsWrap.style.display = showDeps ? 'block' : 'none';
        closeAc();
        if (exprDebounceTimer) {
            clearTimeout(exprDebounceTimer);
            exprDebounceTimer = null;
        }
        if (!exprMode) {
            setExprMessages('', '');
            return;
        }
        scheduleExprAnalyze();
    }

    function fillSourceSelect(selectEl, columnChoices, computedChoices, current) {
        selectEl.innerHTML = '';
        const o0 = document.createElement('option');
        o0.value = '';
        o0.textContent = '(pick a column)';
        selectEl.appendChild(o0);
        (columnChoices || []).forEach(function (h) {
            const o = document.createElement('option');
            o.value = h;
            o.textContent = h;
            selectEl.appendChild(o);
        });
        (computedChoices || []).forEach(function (h) {
            if ((columnChoices || []).indexOf(h) !== -1) {
                return;
            }
            const o = document.createElement('option');
            o.value = h;
            o.textContent = h + ' (computed)';
            selectEl.appendChild(o);
        });
        if (current && !Array.from(selectEl.options).some(function (x) {
            return x.value === current;
        })) {
            const o = document.createElement('option');
            o.value = current;
            o.textContent = current + ' (not in list)';
            selectEl.appendChild(o);
        }
        selectEl.value = current || '';
    }

    function fillDepsSelect(selectEl, columnChoices, computedChoices, selectedArr, excludeId) {
        const sel = new Set(selectedArr || []);
        selectEl.innerHTML = '';
        function addOpt(val, label) {
            if (excludeId && val === excludeId) {
                return;
            }
            const o = document.createElement('option');
            o.value = val;
            o.textContent = label;
            o.selected = sel.has(val);
            selectEl.appendChild(o);
        }
        (columnChoices || []).forEach(function (h) {
            addOpt(h, h);
        });
        (computedChoices || []).forEach(function (h) {
            if ((columnChoices || []).indexOf(h) !== -1) {
                return;
            }
            addOpt(h, h + ' (computed)');
        });
        sel.forEach(function (v) {
            if (!v) {
                return;
            }
            if (Array.from(selectEl.options).some(function (o) {
                return o.value === v;
            })) {
                return;
            }
            addOpt(v, v + ' (not in list)');
        });
    }

    function fillTransformSelect(selectEl) {
        if (!PRE) {
            return;
        }
        selectEl.innerHTML = PRE.chartTransformSelectOptionsHTML();
    }

    function cancelEditor() {
        if (!modalEl || modalEl.style.display === 'none') {
            return;
        }
        const oc = activeOptions && activeOptions.onCancel;
        closeAc();
        if (exprDebounceTimer) {
            clearTimeout(exprDebounceTimer);
            exprDebounceTimer = null;
        }
        modalEl.style.display = 'none';
        modalEl.setAttribute('aria-hidden', 'true');
        activeOptions = null;
        if (typeof oc === 'function') {
            oc();
        }
    }

    function saveEditor() {
        const errEl = document.getElementById('vsplotter-cc-err');
        errEl.textContent = '';
        const opt = activeOptions;
        if (!opt) {
            return;
        }

        const host = opt.host || 'chart';
        const suffixEl = document.getElementById('vsplotter-cc-suffix');
        const suffix = opt.showIdSuffix !== false ? suffixEl.value.trim() : '';

        if (opt.showIdSuffix !== false) {
            if (!suffix) {
                errEl.textContent = 'Enter a short name for the synthetic id.';
                return;
            }
            if (!SUFFIX_RE.test(suffix)) {
                errEl.textContent = 'Short name may only use letters, digits, underscore, and hyphen.';
                return;
            }
        }

        const exprMode = document.getElementById('vsplotter-cc-mode-expr').checked;
        const expr = document.getElementById('vsplotter-cc-expr').value.trim();
        const source = document.getElementById('vsplotter-cc-source').value.trim();
        const tfm = document.getElementById('vsplotter-cc-transform').value;
        const transform = PRE ? PRE.normalizeChartTransform(tfm) : 'none';

        const depSel = document.getElementById('vsplotter-cc-deps');
        const dependsOn =
            exprMode && opt.showDependsOn !== false && depSel
                ? Array.from(depSel.selectedOptions)
                      .map(function (o) {
                          return o.value;
                      })
                      .filter(Boolean)
                : [];

        if (exprMode) {
            if (!expr) {
                errEl.textContent = 'Enter an expression or switch to source column.';
                return;
            }
            if (source) {
                errEl.textContent = 'Clear source when using an expression.';
                return;
            }
            flushExprAnalyze();
            const loc = localCompileExpr(expr, host);
            if (!loc.ok) {
                errEl.textContent = loc.error || 'Invalid expression';
                return;
            }
        } else {
            if (!source) {
                errEl.textContent = 'Pick a source column or switch to expression.';
                return;
            }
            if (expr) {
                errEl.textContent = 'Clear the expression when using a source column.';
                return;
            }
        }

        const normalized = {
            idSuffix: suffix,
            mode: exprMode ? 'expr' : 'source',
            expr: exprMode ? expr : '',
            source: exprMode ? '' : source,
            dependsOn: dependsOn,
            transform: transform
        };

        const os = opt.onSave;
        closeAc();
        if (exprDebounceTimer) {
            clearTimeout(exprDebounceTimer);
            exprDebounceTimer = null;
        }
        modalEl.style.display = 'none';
        modalEl.setAttribute('aria-hidden', 'true');
        activeOptions = null;
        if (typeof os === 'function') {
            os(normalized);
        }
    }

    /**
     * @param {object} options
     * @param {'chart'|'grid'} options.host
     * @param {string} [options.title]
     * @param {string} [options.prefix] — chart synthetic prefix (read-only)
     * @param {boolean} [options.showIdSuffix=true]
     * @param {boolean} [options.showDependsOn=true]
     * @param {string[]} options.columnChoices
     * @param {string[]} [options.computedIdChoices]
     * @param {object} [options.initial]
     * @param {string|null} [options.editingFullId] — exclude from dependsOn list labels only
     * @param {function(object):void} options.onSave
     * @param {function():void} [options.onCancel]
     */
    function open(options) {
        ensureModal();
        if (!options || typeof options.onSave !== 'function') {
            console.error('VsplotterComputedColumnEditor.open: onSave required');
            return;
        }

        activeOptions = options;
        const titleEl = document.getElementById('vsplotter-cc-title');
        titleEl.textContent = options.title || 'Computed column';

        const showId = options.showIdSuffix !== false;
        document.getElementById('vsplotter-cc-id-block').style.display = showId ? 'block' : 'none';
        const prefixEl = document.getElementById('vsplotter-cc-prefix');
        prefixEl.textContent = options.prefix || '';
        prefixEl.title = options.prefix || '';

        const sufEl = document.getElementById('vsplotter-cc-suffix');
        const ini = options.initial || {};
        sufEl.value = ini.idSuffix != null ? String(ini.idSuffix) : '';

        const showDeps = options.showDependsOn !== false;

        const colCh = options.columnChoices || [];
        const compCh = options.computedIdChoices || [];
        const excludeDep = options.editingFullId || null;

        fillSourceSelect(
            document.getElementById('vsplotter-cc-source'),
            colCh,
            compCh,
            ini.source || ''
        );

        fillDepsSelect(
            document.getElementById('vsplotter-cc-deps'),
            colCh,
            compCh,
            ini.dependsOn || [],
            excludeDep
        );

        const depSel = document.getElementById('vsplotter-cc-deps');
        if (showDeps && colCh.length + compCh.length < 4) {
            depSel.size = Math.min(6, Math.max(3, colCh.length + compCh.length + 1));
        } else {
            depSel.size = Math.min(8, Math.max(4, Math.min(colCh.length + compCh.length, 10)));
        }

        fillTransformSelect(document.getElementById('vsplotter-cc-transform'));

        const hasExpr = !!(ini.expr && String(ini.expr).trim());
        const hasSrc = !!(ini.source && String(ini.source).trim());
        if (hasSrc && !hasExpr) {
            document.getElementById('vsplotter-cc-mode-src').checked = true;
        } else {
            document.getElementById('vsplotter-cc-mode-expr').checked = true;
        }
        document.getElementById('vsplotter-cc-expr').value = ini.expr || '';
        document.getElementById('vsplotter-cc-transform').value = PRE
            ? PRE.normalizeChartTransform(ini.transform)
            : 'none';

        syncModeUi();
        setExprMessages('', '');
        closeAc();

        modalEl.style.display = 'flex';
        modalEl.setAttribute('aria-hidden', 'false');
        scheduleExprAnalyze();
    }

    function close() {
        cancelEditor();
    }

    /**
     * @param {{ command?: string, requestId?: number, ok?: boolean, error?: string, references?: string[] }} msg
     */
    function handlePlotExprAnalyzed(msg) {
        if (!msg || msg.command !== 'plotExprAnalyzed') {
            return;
        }
        if (!activeOptions || !modalEl || modalEl.style.display === 'none') {
            return;
        }
        if (typeof msg.requestId !== 'number' || msg.requestId !== lastPostedAnalyzeId) {
            return;
        }
        if (!document.getElementById('vsplotter-cc-mode-expr').checked) {
            return;
        }
        const expr = document.getElementById('vsplotter-cc-expr').value;
        if (!msg.ok) {
            setExprMessages(msg.error || 'Invalid expression', '');
            return;
        }
        setExprMessages('', '');
        const known = knownRefSet();
        const unknown = [];
        (msg.references || []).forEach(function (r) {
            if (r && r !== (activeOptions.editingFullId || '') && !known.has(r)) {
                unknown.push(r);
            }
        });
        setExprMessages(
            '',
            unknown.length ? 'Unknown refs (not in column list): ' + unknown.join(', ') : ''
        );
        syncDepsFromRefs(msg.references || []);
    }

    /**
     * Bind Ctrl+Space / @ suggestions to any formula textarea (grid Value Formula, etc.).
     * @param {HTMLTextAreaElement} textarea
     * @param {{ host?: string, columnChoices?: string[], computedIdChoices?: string[] }} options
     */
    function attachFormulaAutocomplete(textarea, options) {
        if (!textarea) {
            return null;
        }
        let inst = formulaAcByTextarea && formulaAcByTextarea.get(textarea);
        if (inst) {
            inst.setChoices(options || {});
            return inst;
        }
        let wrap = textarea.parentElement;
        if (!wrap || !wrap.classList.contains('vsplotter-cc-expr-field')) {
            wrap = document.createElement('div');
            wrap.className = 'vsplotter-cc-expr-field';
            textarea.parentNode.insertBefore(wrap, textarea);
            wrap.appendChild(textarea);
        }
        let ac = wrap.querySelector('.vsplotter-cc-ac');
        if (!ac) {
            ac = document.createElement('div');
            ac.className = 'vsplotter-cc-ac';
            ac.style.display = 'none';
            ac.setAttribute('role', 'listbox');
            wrap.appendChild(ac);
        }
        const state = { choices: options || {} };
        inst = createFormulaAutocomplete({
            getTextarea: function () {
                return textarea;
            },
            getChoices: function () {
                return state.choices;
            }
        });
        inst.setElements(wrap, ac);
        textarea.addEventListener('input', inst.onInput);
        textarea.addEventListener('keydown', inst.onKeydown);
        const wrapped = {
            close: inst.close,
            setChoices: function (next) {
                state.choices = next || {};
            }
        };
        if (formulaAcByTextarea) {
            formulaAcByTextarea.set(textarea, wrapped);
        }
        return wrapped;
    }

    global.VsplotterComputedColumnEditor = {
        open: open,
        close: close,
        /** @returns {boolean} */
        isOpen: function () {
            return !!(modalEl && modalEl.style.display !== 'none');
        },
        handlePlotExprAnalyzed: handlePlotExprAnalyzed,
        attachFormulaAutocomplete: attachFormulaAutocomplete,
        closeFormulaAutocomplete: function (textarea) {
            const inst = textarea && formulaAcByTextarea && formulaAcByTextarea.get(textarea);
            if (inst) {
                inst.close();
            }
        }
    };
})(typeof window !== 'undefined' ? window : globalThis);
