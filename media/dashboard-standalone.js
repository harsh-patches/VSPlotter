/*
 * Browser boot for dashboard-standalone: FileReader for HTML templates + CSVs,
 * optional embedded packer payload, local data provider → createDashboard.
 */
(function () {
    'use strict';

    var Local = window.VSPlotterDashLocal;
    if (!Local) {
        console.error('VSPlotterDashLocal missing — load dashboard-data-local.js first');
        return;
    }

    var statusEl = document.getElementById('standalone-status');
    var templateInput = document.getElementById('template-input');
    var csvInput = document.getElementById('csv-input');
    var dropZone = document.getElementById('csv-drop');

    /** @type {{ htmlBody: string, def: object } | null} */
    var loadedTemplate = null;
    /** @type {Record<string, { headers: string[], rows: object[], columnTypes?: object }>} */
    var tables = {};
    var provider = Local.createLocalDashProvider({ tables: tables });
    window.__vsplotterDashProvider = provider;

    function setStatus(msg) {
        if (statusEl) {
            statusEl.textContent = msg;
        }
    }

    function readFileAsText(file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () {
                resolve(String(reader.result || ''));
            };
            reader.onerror = function () {
                reject(reader.error || new Error('Failed to read ' + file.name));
            };
            reader.readAsText(file);
        });
    }

    function parseEmbeddedManifest(html) {
        var doc = new DOMParser().parseFromString('<div id="vsp-wrap">' + html + '</div>', 'text/html');
        var scripts = doc.querySelectorAll('script');
        var def = null;
        var i;
        for (i = 0; i < scripts.length; i++) {
            var s = scripts[i];
            var type = (s.getAttribute('type') || '').toLowerCase();
            var id = s.getAttribute('id') || '';
            if (
                type === 'application/vnd.vsplotter+json' ||
                id === 'vsp-dashboard' ||
                type.indexOf('vsplotter') >= 0
            ) {
                try {
                    def = JSON.parse(s.textContent || '{}');
                } catch (e) {
                    throw new Error('Invalid dashboard manifest JSON: ' + e.message);
                }
                s.parentNode.removeChild(s);
                break;
            }
        }
        var wrap = doc.getElementById('vsp-wrap');
        var body = wrap ? wrap.innerHTML : html;
        return { def: def || {}, htmlBody: body };
    }

    function rewriteFilesToKeys(def, tableKeys) {
        var next = Object.assign({}, def);
        if (tableKeys.length) {
            next.files = tableKeys.slice();
        } else if (Array.isArray(next.files)) {
            next.files = next.files.map(function (f) {
                return Local.basename(String(f).replace(/\{\{EXTENSION\}\}/g, ''));
            });
        }
        return next;
    }

    function bootDashboard() {
        if (!loadedTemplate) {
            setStatus('Choose an HTML template (or open a packed page with an embedded template).');
            return;
        }
        var keys = Object.keys(tables);
        if (!keys.length) {
            setStatus('Template loaded — add one or more CSV files.');
            return;
        }
        provider.setTables(tables);
        var def = rewriteFilesToKeys(loadedTemplate.def || {}, keys);
        var title = def.title || def.name || 'Dashboard';
        var payload = {
            name: def.name || title,
            title: title,
            mode: def.mode || 'per-file',
            layout: def.layout || 'grid',
            columns: def.columns,
            x: def.x,
            files: def.files && def.files.length ? def.files : keys,
            widgets: def.widgets,
            html: loadedTemplate.htmlBody,
            htmlPath: def.html,
            report: def.report,
            baseline: def.baseline,
            params: def.params,
            paramValues: {},
            workspaceTrusted: true,
            maxPlotPoints: 50000,
            liveRefreshEnabled: false,
            enumLegendShowIndex: true
        };
        if (def.params && def.params.length) {
            def.params.forEach(function (p) {
                if (p && p.name != null && p.default !== undefined) {
                    payload.paramValues[p.name] = p.default;
                }
            });
        }
        setStatus(
            'Rendering “' + title + '” with ' + keys.length + ' file(s): ' + keys.join(', ')
        );
        window.postMessage({ command: 'createDashboard', data: payload }, '*');
    }

    function ingestCsvFile(file) {
        return readFileAsText(file).then(function (text) {
            var parsed = Local.parseCSVContent(text, true);
            var key = file.name || Local.basename(file.name);
            tables[key] = {
                headers: parsed.headers,
                rows: parsed.rows,
                columnTypes: parsed.columnTypes
            };
            provider.setTables(tables);
            return key;
        });
    }

    function onTemplateFile(file) {
        return readFileAsText(file).then(function (html) {
            loadedTemplate = parseEmbeddedManifest(html);
            setStatus('Template “' + file.name + '” loaded.');
            bootDashboard();
        });
    }

    function onCsvFiles(fileList) {
        var files = Array.prototype.slice.call(fileList || []);
        if (!files.length) {
            return Promise.resolve();
        }
        return Promise.all(files.map(ingestCsvFile)).then(function (keys) {
            setStatus('Loaded CSV: ' + keys.join(', '));
            bootDashboard();
        });
    }

    if (templateInput) {
        templateInput.addEventListener('change', function () {
            var f = templateInput.files && templateInput.files[0];
            if (f) {
                onTemplateFile(f).catch(function (e) {
                    setStatus(String(e && e.message ? e.message : e));
                });
            }
        });
    }
    if (csvInput) {
        csvInput.addEventListener('change', function () {
            onCsvFiles(csvInput.files).catch(function (e) {
                setStatus(String(e && e.message ? e.message : e));
            });
        });
    }

    function wireDrop(el) {
        if (!el) {
            return;
        }
        window.addEventListener('dragover', function (e) {
            e.preventDefault();
        });
        window.addEventListener('drop', function (e) {
            e.preventDefault();
        });
        el.addEventListener('dragover', function (e) {
            e.preventDefault();
            el.classList.add('dragover');
        });
        el.addEventListener('dragleave', function () {
            el.classList.remove('dragover');
        });
        el.addEventListener('drop', function (e) {
            e.preventDefault();
            el.classList.remove('dragover');
            var list = e.dataTransfer && e.dataTransfer.files;
            if (!list || !list.length) {
                return;
            }
            var csvs = [];
            var htmls = [];
            Array.prototype.forEach.call(list, function (f) {
                if (/\.html?$/i.test(f.name)) {
                    htmls.push(f);
                } else if (/\.csv$/i.test(f.name) || f.type === 'text/csv') {
                    csvs.push(f);
                }
            });
            var chain = Promise.resolve();
            if (htmls[0]) {
                chain = chain.then(function () {
                    return onTemplateFile(htmls[0]);
                });
            }
            if (csvs.length) {
                chain = chain.then(function () {
                    return onCsvFiles(csvs);
                });
            }
            chain.catch(function (err) {
                setStatus(String(err && err.message ? err.message : err));
            });
        });
    }
    wireDrop(dropZone);

    /** Boot from packer-embedded payload (#vsp-standalone-payload). */
    function tryEmbeddedPayload() {
        var el = document.getElementById('vsp-standalone-payload');
        if (!el || !el.textContent) {
            return false;
        }
        var raw = el.textContent.trim();
        if (!raw || raw === 'null') {
            return false;
        }
        var packed;
        try {
            packed = JSON.parse(raw);
        } catch (e) {
            setStatus('Invalid embedded standalone payload JSON');
            return true;
        }
        if (!packed || typeof packed !== 'object') {
            return false;
        }
        if (packed.htmlBody != null || packed.def) {
            loadedTemplate = {
                htmlBody: packed.htmlBody || '',
                def: packed.def || {}
            };
        }
        if (packed.tables && typeof packed.tables === 'object') {
            tables = packed.tables;
            provider.setTables(tables);
        }
        if (loadedTemplate && Object.keys(tables).length) {
            setStatus('Packed dashboard ready.');
            bootDashboard();
            return true;
        }
        if (loadedTemplate) {
            setStatus('Packed template ready — add CSV files or re-pack with --files.');
            return true;
        }
        return false;
    }

    if (!tryEmbeddedPayload()) {
        setStatus('Load a template and CSV to begin (or open a pack-dashboard output).');
    }
})();
