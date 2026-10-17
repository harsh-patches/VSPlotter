import * as assert from 'assert';
import {
    isValidWidget,
    isValidDashboard,
    parseDashboards,
    hasDashboardsSection,
    buildTemplateVars,
    interpolateTemplate,
    VS_DASHBOARDS_CONFIG_KEY,
    VS_TEMPLATES_CONFIG_KEY,
    parseEmbeddedDashboardManifest,
    isValidEmbeddedDashboardConfig,
    isExportedDashboardHtml,
    dashboardHtmlPathsEqual,
    findDashboardDefsForHtmlPath,
    mergeDashboardDef,
    substituteExtensionPaths,
    shouldShowDashboardInFileExplorer,
    isSingleFileDashboard,
    listDashboardExplorerMatches,
    intersectDashboardGlobWithExplorer,
    resolveDashboardAssetPath,
    dashboardAssetSearchRoots,
    prepareManifestForWorkspace,
    defaultBundledTemplateFiles,
    buildAdHocDashboardDef,
    parseTemplates,
    isValidTemplate,
    hasTemplatesSection,
    slugifyTemplateName,
    EXTENSION_PATH_PLACEHOLDER,
    isValidLimitSpec,
    evalLimitGate,
    isValidTimingSpec,
    evalTimingGate,
    isValidWindowMeasureSpec,
    evalWhenGate,
    uniqueDashboardName,
    dashboardDefToConfigValue,
    duplicateDashboardDef,
    isValidReportMeta,
    isValidParamDefs,
    parseDashboardsWithErrors,
    expandDashboardIncludes,
    extractAndResolveHtmlIncludes,
    VSP_INCLUDE_ID_ATTR,
    parseHtmlTagAttributes,
    resolveBaselineFile,
    resolveMatchedSource,
    matchedSourcesAtBestTier,
    paramDefaults,
    interpolateParamsInLimit,
    buildExportedDashboardManifestScript,
    parseExportedDashboardManifest,
    tryParseLiveDashboardFromExport,
    assembleInteractiveExportHtml,
    formatExportByteSize,
    INTERACTIVE_EXPORT_SIZE_THRESHOLD_BYTES,
    DASHBOARD_PRINT_CSS_FILENAME,
    EXPORT_MANIFEST_MARKER,
    EXPORT_PAYLOAD_MARKER,
    sanitizeHtmlForUntrusted,
    isPathUnderRoot,
    resolveCheckDetailExpr,
    checkHasCustomDetail,
    buildShowSampleDashboardPicks,
    sampleDashboardAuthoringKind,
    formatDashboardParseStatusMessage,
    createDashboardParseProgressReporter,
    shouldUseDashboardParseProgress,
    DASHBOARD_PARSE_PROGRESS_MIN_BYTES
} from '../dashboard';
import {
    collectDashboardColumnsToInclude,
    extractColRefsFromExpr
} from '../dashboardParseColumns';
import { parseFile } from '../vsplotter';
import * as fs from 'fs';
import * as path from 'path';

suite('dashboard: widget validation', () => {
    test('accepts each widget type', () => {
        assert.ok(isValidWidget({ type: 'markdown', text: 'hi' }));
        assert.ok(isValidWidget({ type: 'stat', label: 'Peak', value: 'max(col("T"))' }));
        assert.ok(isValidWidget({ type: 'events', title: 'x', value: 'transitions(col("S"))' }));
        assert.ok(isValidWidget({ type: 'events', title: 'x', value: 'transitions(col("S"))', x: 'Time' }));
        assert.ok(isValidWidget({
            type: 'events',
            title: 'x',
            value: 'where(col("T"), v => v > 1)',
            columns: ['#', 'x', 'y']
        }));
        assert.ok(!isValidWidget({
            type: 'events',
            title: 'x',
            value: 'where(col("T"), v => v > 1)',
            columns: []
        }));
        assert.ok(!isValidWidget({ type: 'events', title: 'x', value: 'transitions(col("S"))', x: '' }));
        assert.ok(!isValidWidget({ type: 'events', title: 'x', value: 'transitions(col("S"))', x: 1 as unknown as string }));
        assert.ok(isValidWidget({ type: 'plot', x: 'T', y: ['A'] }));
        assert.ok(
            isValidWidget({
                type: 'plot',
                x: 'T',
                y: ['State'],
                enumMap: { State: { values: { '0': 'IDLE', '1': 'RUN' }, default: 'UNK' } }
            })
        );
        assert.ok(
            !isValidWidget({
                type: 'plot',
                y: ['State'],
                enumMap: { State: { values: {} } }
            })
        );
        assert.ok(isValidWidget({ type: 'grid', userOptions: {} }));
        assert.ok(isValidWidget({
            type: 'grid',
            gridOptions: { pagination: true, paginationPageSize: 10 },
            userOptions: { visibleColumns: ['A'] }
        }));
        assert.ok(isValidWidget({ type: 'check', label: 'Peak', value: 'max(col("T")) < 100' }));
        assert.ok(isValidWidget({ type: 'check', label: 'Peak', limits: { column: 'Temp', max: 125 } }));
        assert.ok(isValidWidget({
            type: 'check',
            label: 'Peak',
            value: 'true',
            detail: "'shared'",
            detailPass: "'ok'",
            detailFail: "'bad'",
            detailWarn: "'soft'"
        }));
        assert.ok(!isValidWidget({
            type: 'check',
            label: 'Peak',
            value: 'true',
            detailPass: 1 as unknown as string
        }));
        assert.ok(isValidWidget({
            type: 'check',
            label: 'Enter RUN',
            timing: { column: 'State', enter: 'RUN', within: 50 }
        }));
        assert.ok(isValidWidget({
            type: 'check',
            label: 'Temp during RUN',
            when: {
                window: { source: 'process.csv', column: 'State', equals: 'RUN' },
                measure: { source: 'telemetry.csv', column: 'Temp', agg: 'max', max: 125 }
            }
        }));
        assert.ok(isValidWidget({ type: 'check', label: 'Soft', value: 'false', severity: 'warn' }));
        assert.ok(isValidWidget({
            type: 'plot',
            x: 'T',
            y: ['Temp'],
            limits: { column: 'Temp', max: 125, label: 'spec max' }
        }));
    });

    test('resolveCheckDetailExpr prefers state-specific over shared detail', () => {
        const w = {
            detail: "'shared'",
            detailPass: "'pass detail'",
            detailFail: "'fail detail'",
            detailWarn: "'warn detail'"
        };
        assert.strictEqual(resolveCheckDetailExpr(w, 'pass'), "'pass detail'");
        assert.strictEqual(resolveCheckDetailExpr(w, 'fail'), "'fail detail'");
        assert.strictEqual(resolveCheckDetailExpr(w, 'warn'), "'warn detail'");
        assert.strictEqual(resolveCheckDetailExpr(w, 'err'), "'shared'");
        assert.strictEqual(
            resolveCheckDetailExpr({ detail: "'only shared'" }, 'fail'),
            "'only shared'"
        );
        assert.strictEqual(
            resolveCheckDetailExpr({ detailFail: "'fail only'" }, 'pass'),
            undefined
        );
        assert.ok(checkHasCustomDetail(w));
        assert.ok(!checkHasCustomDetail({}));
    });

    test('accepts optional source on widgets', () => {
        assert.ok(isValidWidget({ type: 'stat', label: 'Peak', value: 'max(col("T"))', source: 'telemetry.csv' }));
        assert.ok(isValidWidget({ type: 'plot', x: 'T', y: ['A'], source: 'telemetry.csv' }));
        assert.ok(isValidWidget({ type: 'grid', source: 'process.csv' }));
        assert.ok(isValidWidget({ type: 'events', title: 'x', value: 'transitions(col("S"))', source: 'process.csv' }));
        assert.ok(isValidWidget({ type: 'check', label: 'ok', value: 'true', source: 'telemetry.csv' }));
        assert.ok(isValidWidget({ type: 'markdown', text: 'hi', source: 'telemetry.csv' }));
    });

    test('rejects malformed widgets', () => {
        assert.ok(!isValidWidget({ type: 'unknown' }));
        assert.ok(!isValidWidget({ type: 'stat', label: 'x' }));
        assert.ok(!isValidWidget({ type: 'markdown' }));
        assert.ok(!isValidWidget({ type: 'plot', y: 'notArray' }));
        assert.ok(!isValidWidget({ type: 'check', label: 'x' }));
        assert.ok(!isValidWidget({ type: 'check', label: 'Peak', limits: { max: 125 } }));
        assert.ok(!isValidWidget({ type: 'check', label: 'Peak', limits: { column: 'Temp' } }));
        assert.ok(!isValidWidget({ type: 'plot', y: ['Temp'], limits: { column: 'Temp' } }));
        assert.ok(!isValidWidget({ type: 'stat', label: 'Peak', value: '1', source: 5 } as unknown));
        assert.ok(!isValidWidget(null));
    });
});

suite('dashboard: LimitSpec helpers', () => {
    test('isValidLimitSpec requires min and/or max', () => {
        assert.ok(isValidLimitSpec({ max: 125 }));
        assert.ok(isValidLimitSpec({ min: 0, max: 10 }));
        assert.ok(isValidLimitSpec({ column: 'Temp', max: 125 }, true));
        assert.ok(isValidLimitSpec({ max: 125, warnMax: 120 }));
        assert.ok(!isValidLimitSpec({ column: 'Temp' }));
        assert.ok(!isValidLimitSpec({ max: 125 }, true));
        assert.ok(!isValidLimitSpec({ min: 10, max: 5 }));
        assert.ok(!isValidLimitSpec({ max: 100, warnMax: 110 })); // warn outside hard
        assert.ok(!isValidLimitSpec({ max: Number.NaN }));
        assert.ok(!isValidLimitSpec(null));
    });

    test('isValidLimitSpec accepts {{params.*}} bound references', () => {
        assert.ok(isValidLimitSpec({ max: '{{params.tempLimit}}' }));
        assert.ok(isValidLimitSpec({ min: '{{params.lo}}', max: '{{params.hi}}' }));
        assert.ok(isValidLimitSpec({ column: 'Temp', max: '{{params.tempLimit}}', warnMax: 100 }, true));
        // Numeric ordering still enforced when both sides are numbers
        assert.ok(!isValidLimitSpec({ min: 10, max: 5 }));
        // Param refs skip numeric ordering vs numbers
        assert.ok(isValidLimitSpec({ min: '{{params.lo}}', max: 5 }));
        assert.ok(!isValidLimitSpec({ max: '{{params.}}' }));
        assert.ok(!isValidLimitSpec({ max: '{{foo.bar}}' }));
        assert.ok(
            isValidDashboard({
                widgets: [{ type: 'check', label: 'T', limits: { column: 'Temp', max: '{{params.tempLimit}}' } }],
                params: [{ name: 'tempLimit', type: 'number', default: 120 }]
            })
        );
    });

    test('evalLimitGate passes when series stays within bounds', () => {
        const pass = evalLimitGate({ column: 'Temp', max: 125 }, [100, 110, 120]);
        assert.strictEqual(pass.passed, true);
        assert.strictEqual(pass.status, 'pass');
        assert.strictEqual(pass.seriesMax, 120);
        assert.ok(pass.detail.includes('max=120'));

        const fail = evalLimitGate({ column: 'Temp', max: 125 }, [100, 130]);
        assert.strictEqual(fail.passed, false);
        assert.strictEqual(fail.status, 'fail');
        assert.strictEqual(fail.seriesMax, 130);

        const band = evalLimitGate({ min: 0.5, max: 3 }, [0.4, 1, 2]);
        assert.strictEqual(band.passed, false);
        assert.strictEqual(band.seriesMin, 0.4);

        const empty = evalLimitGate({ max: 10 }, [null, undefined, 'x'] as Array<number | null | undefined | string>);
        assert.strictEqual(empty.passed, false);
        assert.strictEqual(empty.status, 'fail');
    });

    test('evalLimitGate grades warn inside hard bounds', () => {
        const warn = evalLimitGate({ max: 125, warnMax: 115 }, [100, 120]);
        assert.strictEqual(warn.status, 'warn');
        assert.strictEqual(warn.passed, false);

        const hard = evalLimitGate({ max: 125, warnMax: 115 }, [100, 130]);
        assert.strictEqual(hard.status, 'fail');

        const ok = evalLimitGate({ min: 0, max: 100, warnMin: 10, warnMax: 90 }, [20, 80]);
        assert.strictEqual(ok.status, 'pass');
        assert.strictEqual(ok.passed, true);
    });
});

suite('dashboard: TimingSpec helpers', () => {
    const x = [0, 10, 40, 50, 90, 100];
    const y = ['IDLE', 'WARMUP', 'RUN', 'RUN', 'COOLDOWN', 'COOLDOWN'];

    test('isValidTimingSpec requires column and a constraint', () => {
        assert.ok(isValidTimingSpec({ column: 'State', enter: 'RUN', within: 50 }));
        assert.ok(isValidTimingSpec({ column: 'State', hold: 'RUN', holdMin: 10 }));
        assert.ok(isValidTimingSpec({ column: 'State', sequence: ['IDLE', 'RUN'] }));
        assert.ok(isValidTimingSpec({ column: 'State', from: 'RUN', to: 'COOLDOWN', gapMax: 5 }));
        assert.ok(!isValidTimingSpec({ column: 'State' }));
        assert.ok(!isValidTimingSpec({ column: 'State', enter: 'RUN' })); // needs within/warnWithin
        assert.ok(!isValidTimingSpec({ enter: 'RUN', within: 50 })); // needs column
        assert.ok(!isValidTimingSpec({ column: 'State', within: 10, warnWithin: 20 })); // soft outside hard
    });

    test('evalTimingGate enter/hold/sequence/gap', () => {
        const enter = evalTimingGate({ column: 'State', enter: 'RUN', within: 50 }, x, y);
        assert.strictEqual(enter.status, 'pass');
        assert.strictEqual(enter.metrics.enterElapsed, 40);

        const late = evalTimingGate({ column: 'State', enter: 'RUN', within: 30 }, x, y);
        assert.strictEqual(late.status, 'fail');

        const warnEnter = evalTimingGate(
            { column: 'State', enter: 'RUN', within: 50, warnWithin: 30 },
            x,
            y
        );
        assert.strictEqual(warnEnter.status, 'warn');

        const hold = evalTimingGate({ column: 'State', enter: 'RUN', holdMin: 10 }, x, y);
        assert.strictEqual(hold.status, 'pass');
        assert.strictEqual(hold.metrics.maxDwell, 50);

        const seq = evalTimingGate(
            { column: 'State', sequence: ['IDLE', 'WARMUP', 'RUN', 'COOLDOWN'] },
            x,
            y
        );
        assert.strictEqual(seq.status, 'pass');

        const gap = evalTimingGate(
            { column: 'State', from: 'RUN', to: 'COOLDOWN', gapMax: 0 },
            x,
            y
        );
        assert.strictEqual(gap.status, 'pass');
        assert.strictEqual(gap.metrics.gap, 0);
    });

    test('evalTimingGate falls back to index X when X series is missing', () => {
        // Host uses firstFiniteX → 0 and toNumericSeries index fill; must not hard-fail.
        const y = ['IDLE', 'RUN', 'RUN', 'COOLDOWN'];
        const enter = evalTimingGate(
            { column: 'State', enter: 'RUN', within: 10 },
            undefined,
            y
        );
        assert.strictEqual(enter.status, 'pass');
        assert.ok(enter.metrics.enterElapsed !== undefined);
        assert.strictEqual(enter.metrics.enterElapsed, 1);
    });
});

suite('dashboard: WindowMeasureSpec helpers', () => {
    test('isValidWindowMeasureSpec', () => {
        assert.ok(isValidWindowMeasureSpec({
            window: { source: 'process.csv', column: 'State', equals: 'RUN' },
            measure: { source: 'telemetry.csv', column: 'Temp', agg: 'max', max: 125 }
        }));
        assert.ok(!isValidWindowMeasureSpec({
            window: { source: 'process.csv', column: 'State', equals: 'RUN' },
            measure: { source: 'telemetry.csv', column: 'Temp', agg: 'max' }
        }));
    });

    test('evalWhenGate aggregates measure samples inside window regions', () => {
        const wX = [0, 1, 2, 3, 4, 5];
        const wY = ['IDLE', 'RUN', 'RUN', 'IDLE', 'RUN', 'IDLE'];
        const mX = [0, 1, 2, 3, 4, 5];
        const mY = [10, 100, 110, 50, 120, 40];
        const pass = evalWhenGate(
            {
                window: { source: 'p', column: 'State', equals: 'RUN' },
                measure: { source: 't', column: 'Temp', agg: 'max', max: 125 }
            },
            wX,
            wY,
            mX,
            mY
        );
        assert.strictEqual(pass.status, 'pass');
        assert.strictEqual(pass.value, 120);
        assert.strictEqual(pass.regionCount, 2);

        const fail = evalWhenGate(
            {
                window: { source: 'p', column: 'State', equals: 'RUN' },
                measure: { source: 't', column: 'Temp', agg: 'max', max: 105 }
            },
            wX,
            wY,
            mX,
            mY
        );
        assert.strictEqual(fail.status, 'fail');

        const warn = evalWhenGate(
            {
                window: { source: 'p', column: 'State', equals: 'RUN' },
                measure: { source: 't', column: 'Temp', agg: 'max', max: 125, warnMax: 115 }
            },
            wX,
            wY,
            mX,
            mY
        );
        assert.strictEqual(warn.status, 'warn');

        const empty = evalWhenGate(
            {
                window: { source: 'p', column: 'State', equals: 'MISSING' },
                measure: { source: 't', column: 'Temp', agg: 'max', max: 125 }
            },
            wX,
            wY,
            mX,
            mY
        );
        assert.strictEqual(empty.status, 'fail');
        assert.strictEqual(empty.regionCount, 0);
    });
});

suite('dashboard: definition validation', () => {
    test('accepts widgets/html/hook definitions', () => {
        assert.ok(isValidDashboard({ widgets: [{ type: 'markdown', text: 'x' }] }));
        assert.ok(isValidDashboard({ html: 'report.html' }));
        assert.ok(isValidDashboard({ hook: 'summary.vsplotter.js' }));
        assert.ok(isValidDashboard({ mode: 'aggregate', match: '.*\\.csv$', widgets: [] }));
        assert.ok(isValidDashboard({ mode: 'sections', widgets: [{ type: 'stat', label: 'n', value: 'data.rowCount' }] }));
        assert.ok(isValidDashboard({
            mode: 'composite',
            match: '.*split/.*\\.csv$',
            widgets: [
                { type: 'stat', source: 'telemetry.csv', label: 'Peak', value: 'max(col("Temp"))' },
                { type: 'events', source: 'process.csv', title: 'States', value: 'transitions(col("State"))' }
            ]
        }));
        assert.ok(isValidDashboard({ include: ['fragments/runs-kpis.json'] }));
        assert.ok(isValidDashboard({
            include: ['Other'],
            widgets: [{ type: 'markdown', text: 'local' }]
        }));
    });

    test('rejects empty or malformed definitions', () => {
        assert.ok(!isValidDashboard({}));
        assert.ok(!isValidDashboard({ mode: 'bogus', widgets: [] }));
        assert.ok(!isValidDashboard({ widgets: [{ type: 'stat', label: 'x' }] }));
        assert.ok(!isValidDashboard({ html: 5 }));
        assert.ok(!isValidDashboard({ html: 'a.html', title: 1 as any }));
        assert.ok(!isValidDashboard({ html: 'a.html', x: 3 as any }));
        assert.ok(!isValidDashboard({ html: 'a.html', columns: '3' as any }));
        assert.ok(isValidDashboard({ html: 'a.html', title: 'T', x: 'Time', columns: 2 }));
        assert.ok(!isValidDashboard({ include: [] }));
        assert.ok(!isValidDashboard({ include: [''], widgets: [{ type: 'markdown', text: 'x' }] }));
        assert.ok(!isValidDashboard({ html: 'a.html', include: ['frag.json'] }));
        assert.ok(!isValidDashboard({ hook: 'a.js', include: ['frag.json'] }));
    });
});

suite('dashboard: serialize and duplicate', () => {
    test('dashboardDefToConfigValue omits name and deep-clones widgets', () => {
        const widgets = [{ type: 'stat' as const, label: 'Peak', value: 'max(col("T"))' }];
        const def = {
            name: 'Runs',
            title: 'Run Report',
            match: '.*runs/.*\\.csv$',
            mode: 'per-file' as const,
            x: 'Time',
            widgets,
            html: '.vscode/dashboards/report.html'
        };
        const value = dashboardDefToConfigValue(def);
        assert.strictEqual('name' in value, false);
        assert.strictEqual(value.title, 'Run Report');
        assert.strictEqual(value.html, '.vscode/dashboards/report.html');
        assert.strictEqual(value.mode, 'per-file');
        assert.deepStrictEqual(value.widgets, widgets);
        assert.notStrictEqual(value.widgets, widgets);
        (value.widgets as typeof widgets)[0].label = 'mutated';
        assert.strictEqual(widgets[0].label, 'Peak');
    });

    test('uniqueDashboardName appends (n) when taken', () => {
        const existing = new Set(['Runs', 'Runs (2)']);
        assert.strictEqual(uniqueDashboardName('Runs', existing), 'Runs (3)');
        assert.strictEqual(uniqueDashboardName('Other', existing), 'Other');
    });

    test('duplicateDashboardDef preserves html path and uniquifies name/title', () => {
        const def = {
            name: 'Runs',
            title: 'Run Report',
            html: '.vscode/dashboards/report.html',
            match: '.*runs/.*\\.csv$',
            mode: 'per-file' as const
        };
        const { name, value } = duplicateDashboardDef(
            def,
            new Set(['Runs']),
            new Set(['Run Report'])
        );
        assert.strictEqual(name, 'Runs (2)');
        assert.strictEqual(value.title, 'Run Report (2)');
        assert.strictEqual(value.html, '.vscode/dashboards/report.html');
        assert.strictEqual(value.match, '.*runs/.*\\.csv$');
        assert.strictEqual('name' in value, false);
    });

    test('duplicateDashboardDef clones JSON widgets without inventing a title', () => {
        const def = {
            name: 'Signal',
            mode: 'aggregate' as const,
            widgets: [{ type: 'markdown' as const, text: 'hi' }]
        };
        const { name, value } = duplicateDashboardDef(def, new Set(['Signal']));
        assert.strictEqual(name, 'Signal (2)');
        assert.strictEqual(value.title, undefined);
        assert.deepStrictEqual(value.widgets, [{ type: 'markdown', text: 'hi' }]);
        assert.strictEqual(value.html, undefined);
    });
});

suite('dashboard: parse and detect', () => {
    test('parseDashboards fills name and skips invalid', () => {
        const raw = {
            Good: { widgets: [{ type: 'markdown', text: 'x' }] },
            Bad: { nope: true }
        };
        const parsed = parseDashboards(raw);
        assert.strictEqual(parsed.length, 1);
        assert.strictEqual(parsed[0].name, 'Good');
    });

    test('parseDashboards round-trips sections/composite and source', () => {
        const raw = {
            Sections: {
                mode: 'sections',
                widgets: [{ type: 'stat', label: 'Peak', value: 'max(col("Temp"))' }]
            },
            Composite: {
                mode: 'composite',
                widgets: [
                    { type: 'stat', source: 'telemetry.csv', label: 'Peak', value: 'max(col("Temp"))' },
                    { type: 'plot', source: 'telemetry.csv', y: ['Temp'] }
                ]
            }
        };
        const parsed = parseDashboards(raw);
        assert.strictEqual(parsed.length, 2);
        const byName = Object.fromEntries(parsed.map(d => [d.name, d]));
        assert.strictEqual(byName.Sections.mode, 'sections');
        assert.strictEqual(byName.Composite.mode, 'composite');
        const w0 = byName.Composite.widgets![0] as { source?: string };
        assert.strictEqual(w0.source, 'telemetry.csv');
    });

    test('hasDashboardsSection detects the reserved key', () => {
        assert.ok(hasDashboardsSection({ [VS_DASHBOARDS_CONFIG_KEY]: { A: { html: 'x' } } }));
        assert.ok(!hasDashboardsSection({ '': [] }));
        assert.ok(!hasDashboardsSection(null));
    });
});

suite('dashboard: include composition', () => {
    const dashRoot = path.join(__dirname, '..', '..', 'media', 'data', 'dashboards');
    const roots = dashboardAssetSearchRoots(undefined, path.join(__dirname, '..', '..'));

    test('named include concatenates widgets; local widgets append', () => {
        const { dashboards, errors } = parseDashboardsWithErrors(
            {
                Core: {
                    widgets: [
                        { type: 'stat', label: 'Peak', value: 'max(col("Temp"))' }
                    ]
                },
                Combined: {
                    include: ['Core'],
                    widgets: [{ type: 'markdown', text: '# Extra' }]
                }
            },
            undefined,
            { searchRoots: roots }
        );
        assert.deepStrictEqual(errors, []);
        const combined = dashboards.find(d => d.name === 'Combined')!;
        assert.ok(combined);
        assert.strictEqual(combined.widgets!.length, 2);
        assert.strictEqual((combined.widgets![0] as { label?: string }).label, 'Peak');
        assert.strictEqual((combined.widgets![1] as { text?: string }).text, '# Extra');
        assert.deepStrictEqual(combined.include, ['Core']);
        assert.strictEqual(combined.localWidgets!.length, 1);
    });

    test('file fragment include resolves under search roots', () => {
        const { dashboards, errors } = parseDashboardsWithErrors(
            {
                FromFrag: {
                    mode: 'per-file',
                    x: 'Time',
                    include: ['fragments/runs-kpis.json']
                }
            },
            undefined,
            { searchRoots: roots }
        );
        assert.deepStrictEqual(errors, []);
        const def = dashboards[0];
        assert.ok(def.widgets!.length >= 4);
        assert.ok(def.widgets!.some(w => (w as { label?: string }).label === 'Peak Temp'));
        assert.ok(fs.existsSync(path.join(dashRoot, 'fragments', 'runs-kpis.json')));
    });

    test('nested includes and cycle detection', () => {
        const ok = parseDashboardsWithErrors(
            {
                A: { include: ['B'], widgets: [{ type: 'markdown', text: 'a' }] },
                B: { widgets: [{ type: 'stat', label: 'b', value: '1' }] }
            },
            undefined,
            { searchRoots: roots }
        );
        assert.deepStrictEqual(ok.errors, []);
        assert.strictEqual(ok.dashboards.find(d => d.name === 'A')!.widgets!.length, 2);

        const cyclic = parseDashboardsWithErrors(
            {
                A: { include: ['B'] },
                B: { include: ['A'] }
            },
            undefined,
            { searchRoots: roots }
        );
        assert.ok(cyclic.errors.some(e => /cycle/i.test(e.reason)));
        assert.strictEqual(cyclic.dashboards.length, 0);
    });

    test('missing name/path and html/hook-only targets error', () => {
        const missing = parseDashboardsWithErrors(
            { X: { include: ['does-not-exist.json'] } },
            undefined,
            { searchRoots: roots }
        );
        assert.ok(missing.errors.some(e => /not found/i.test(e.reason)));

        const htmlOnly = parseDashboardsWithErrors(
            {
                HtmlOnly: { html: 'report.html' },
                Consumer: { include: ['HtmlOnly'] }
            },
            undefined,
            { searchRoots: roots }
        );
        assert.ok(htmlOnly.errors.some(e => /no widgets to compose/i.test(e.reason)));
    });

    test('dashboardDefToConfigValue round-trips include + local widgets only', () => {
        const { dashboards } = parseDashboardsWithErrors(
            {
                Core: { widgets: [{ type: 'stat', label: 'Peak', value: '1' }] },
                Pack: {
                    include: ['Core'],
                    widgets: [{ type: 'markdown', text: 'local' }]
                }
            },
            undefined,
            { searchRoots: roots }
        );
        const pack = dashboards.find(d => d.name === 'Pack')!;
        const value = dashboardDefToConfigValue(pack);
        assert.deepStrictEqual(value.include, ['Core']);
        assert.deepStrictEqual(value.widgets, [{ type: 'markdown', text: 'local' }]);
        assert.strictEqual(pack.widgets!.length, 2, 'runtime widgets stay expanded');
    });

    test('bundled Runs samples expand via include; include pack is present', () => {
        const samples = JSON.parse(
            fs.readFileSync(path.join(dashRoot, 'vsplotter.dashboards.example.json'), 'utf8')
        );
        const { dashboards, errors } = parseDashboardsWithErrors(
            samples.__dashboards__,
            undefined,
            { searchRoots: roots }
        );
        assert.deepStrictEqual(
            errors,
            [],
            errors.map(e => `${e.name}: ${e.reason}`).join('; ')
        );
        const byName = Object.fromEntries(dashboards.map(d => [d.name, d]));
        assert.ok(byName['Runs (per file)']?.include?.length);
        assert.ok(
            byName['Runs (per file)'].widgets!.some(
                w => (w as { label?: string }).label === 'Peak Temp'
            )
        );
        assert.ok(
            byName['Runs (both)'].widgets!.some(
                w => (w as { text?: string }).text?.includes('combined view')
            )
        );
        const pack = byName['Runs (include pack)'];
        assert.ok(pack, 'Runs (include pack) sample must exist');
        assert.ok(pack.include?.includes('Runs (charts pack)'));
        assert.ok(pack.include?.includes('fragments/runs-kpis.json'));
        assert.ok(pack.widgets!.some(w => (w as { label?: string }).label === 'Peak Temp'));
        assert.ok(
            pack.widgets!.some(w => (w as { title?: string }).title === 'Temp overlay')
        );
        assert.ok(
            pack.widgets!.some(
                w => (w as { title?: string }).title === 'Temp / Pressure vs Time'
            )
        );
    });
});

suite('dashboard: HTML vsp-include', () => {
    const dashRoot = path.join(__dirname, '..', '..', 'media', 'data', 'dashboards');
    const roots = dashboardAssetSearchRoots(undefined, path.join(__dirname, '..', '..'));

    test('extractAndResolveHtmlIncludes stamps ids and resolves src packs', () => {
        const html = `
<section>
  <h2>KPIs</h2>
  <vsp-include src="fragments/runs-kpis.json" layout="grid" columns="4"></vsp-include>
</section>`;
        const { body, htmlIncludes, errors } = extractAndResolveHtmlIncludes(
            html,
            new Map(),
            roots
        );
        assert.deepStrictEqual(errors, []);
        assert.ok(body.includes(`${VSP_INCLUDE_ID_ATTR}="inc-0"`));
        assert.ok(!body.includes('src="fragments/runs-kpis.json"'));
        assert.ok(body.includes('layout="grid"'));
        assert.ok(htmlIncludes['inc-0']?.some(w => (w as { label?: string }).label === 'Peak Temp'));
    });

    test('dashboard= resolves named catalog entry; html-only rejected', () => {
        const catalog = new Map([
            [
                'Charts',
                {
                    name: 'Charts',
                    widgets: [{ type: 'plot' as const, x: 'Time', y: ['Temp'] }]
                }
            ],
            ['HtmlOnly', { name: 'HtmlOnly', html: 'report.html' }]
        ]);
        const ok = extractAndResolveHtmlIncludes(
            '<vsp-include dashboard="Charts"></vsp-include>',
            catalog,
            roots
        );
        assert.deepStrictEqual(ok.errors, []);
        assert.strictEqual(ok.htmlIncludes['inc-0']?.length, 1);

        const bad = extractAndResolveHtmlIncludes(
            '<vsp-include dashboard="HtmlOnly"></vsp-include>',
            catalog,
            roots
        );
        assert.ok(bad.errors.some(e => /no widgets|html\/hook/i.test(e)));
    });

    test('rejects html/js src and missing refs; parseHtmlTagAttributes works', () => {
        assert.deepStrictEqual(parseHtmlTagAttributes(' src="a.json" layout="grid" '), {
            src: 'a.json',
            layout: 'grid'
        });
        const htmlJs = extractAndResolveHtmlIncludes(
            '<vsp-include src="frag.html"></vsp-include>',
            new Map(),
            roots
        );
        assert.ok(htmlJs.errors.some(e => /HTML\/JS/i.test(e)));

        const missing = extractAndResolveHtmlIncludes(
            '<vsp-include src="fragments/nope.json"></vsp-include>',
            new Map(),
            roots
        );
        assert.ok(missing.errors.some(e => /not found/i.test(e)));
    });

    test('bundled runs-include-shell resolves both src and dashboard packs', () => {
        const shell = fs.readFileSync(path.join(dashRoot, 'runs-include-shell.html'), 'utf8');
        const { config, body } = parseEmbeddedDashboardManifest(shell);
        assert.ok(config);
        assert.strictEqual(config!.title, 'Runs — HTML include shell');

        const samples = JSON.parse(
            fs.readFileSync(path.join(dashRoot, 'vsplotter.dashboards.example.json'), 'utf8')
        );
        const { dashboards } = parseDashboardsWithErrors(samples.__dashboards__, undefined, {
            searchRoots: roots
        });
        const catalog = new Map(dashboards.map(d => [d.name, d]));
        const { body: stamped, htmlIncludes, errors } = extractAndResolveHtmlIncludes(
            body,
            catalog,
            roots
        );
        assert.deepStrictEqual(
            errors,
            [],
            errors.join('; ')
        );
        assert.ok(stamped.includes(`${VSP_INCLUDE_ID_ATTR}="inc-0"`));
        assert.ok(stamped.includes(`${VSP_INCLUDE_ID_ATTR}="inc-1"`));
        assert.ok(
            htmlIncludes['inc-0']?.some(w => (w as { label?: string }).label === 'Peak Temp')
        );
        assert.ok(
            htmlIncludes['inc-1']?.some(
                w => (w as { title?: string }).title === 'Temp / Pressure vs Time'
            )
        );
    });
});

suite('dashboard: template interpolation', () => {
    test('buildTemplateVars derives basename and dir', () => {
        const vars = buildTemplateVars('/a/b/run_001.csv', 42, ['Time', 'Temp']);
        assert.strictEqual(vars['file.basename'], 'run_001.csv');
        assert.strictEqual(vars['file.dir'], '/a/b');
        assert.strictEqual(vars['data.rowCount'], 42);
        assert.strictEqual(vars['data.headers'], 'Time, Temp');
    });

    test('interpolateTemplate replaces known keys and keeps unknown', () => {
        const vars = buildTemplateVars('/a/b/run.csv', 10, ['X']);
        const out = interpolateTemplate('# {{file.basename}} rows={{ data.rowCount }} {{missing}}', vars);
        assert.strictEqual(out, '# run.csv rows=10 {{missing}}');
    });
});

suite('dashboard: embedded manifest', () => {
    const sampleHtml = `
<script type="application/vnd.vsplotter+json" id="vsp-dashboard">
{
  "title": "Runs — HTML template",
  "match": ".*runs/run_.*\\\\.csv$",
  "mode": "per-file",
  "x": "Time"
}
</script>
<style>.x{}</style>
<div>hello</div>`;

    test('parseEmbeddedDashboardManifest extracts config and strips body', () => {
        const { config, body } = parseEmbeddedDashboardManifest(sampleHtml);
        assert.ok(config);
        assert.strictEqual(config!.title, 'Runs — HTML template');
        assert.strictEqual(config!.mode, 'per-file');
        assert.strictEqual(config!.x, 'Time');
        assert.ok(config!.match!.includes('runs'));
        assert.ok(!body.includes('application/vnd.vsplotter+json'));
        assert.ok(body.includes('<div>hello</div>'));
    });

    test('malformed JSON yields no config but still strips script', () => {
        const html = `<script type="application/vnd.vsplotter+json">{bad}</script><p>ok</p>`;
        const { config, body } = parseEmbeddedDashboardManifest(html);
        assert.strictEqual(config, undefined);
        assert.ok(body.includes('<p>ok</p>'));
        assert.ok(!body.includes('vnd.vsplotter'));
    });

    test('isValidEmbeddedDashboardConfig rejects invalid mode', () => {
        assert.ok(isValidEmbeddedDashboardConfig({ mode: 'per-file', x: 'Time' }));
        assert.ok(!isValidEmbeddedDashboardConfig({ mode: 'bogus' }));
        assert.ok(!isValidEmbeddedDashboardConfig({ files: [] }));
        assert.ok(isValidEmbeddedDashboardConfig({ files: ['/a.csv'] }));
    });

    test('embedded manifest carries report/baseline/params', () => {
        const html = `<script type="application/vnd.vsplotter+json">
{
  "title": "Showcase",
  "mode": "composite",
  "report": { "runId": "r-1", "subtitle": "sub", "fields": { "Rig": "A" } },
  "baseline": "run_001.csv",
  "params": [
    { "name": "tempLimit", "type": "number", "default": 125, "min": 100, "max": 140 }
  ]
}
</script><div>body</div>`;
        const { config } = parseEmbeddedDashboardManifest(html);
        assert.ok(config);
        assert.strictEqual(config!.report!.runId, 'r-1');
        assert.strictEqual(config!.baseline, 'run_001.csv');
        assert.strictEqual(config!.params!.length, 1);
        assert.strictEqual(config!.params![0].name, 'tempLimit');

        // Invalid new fields reject the whole manifest.
        assert.ok(!isValidEmbeddedDashboardConfig({ report: { runId: 5 } }));
        assert.ok(!isValidEmbeddedDashboardConfig({ baseline: '' }));
        assert.ok(!isValidEmbeddedDashboardConfig({ params: [{ name: '1bad', type: 'number' }] }));

        // Merge: JSON wins, omitted fields fall through to the embedded manifest.
        const merged = mergeDashboardDef({ name: 'S', html: 's.html', baseline: 'run_002.csv' }, config);
        assert.strictEqual(merged.baseline, 'run_002.csv');
        assert.strictEqual(merged.report!.runId, 'r-1');
        assert.strictEqual(merged.params![0].name, 'tempLimit');
    });

    test('isExportedDashboardHtml detects snapshots', () => {
        assert.ok(isExportedDashboardHtml('<!DOCTYPE html>\n<html><body class="export-doc">'));
        assert.ok(isExportedDashboardHtml('<html><body class="export-doc"><header class="export-header">'));
        assert.ok(!isExportedDashboardHtml('<style></style><vsp-stat label="x" expr="1"></vsp-stat>'));
    });

    test('dashboardHtmlPathsEqual normalizes relative vs absolute', () => {
        assert.ok(dashboardHtmlPathsEqual(
            'report.html',
            '/ws/.vscode/dashboards/report.html',
            '/ws/.vscode/dashboards'
        ));
        assert.ok(dashboardHtmlPathsEqual(
            '.vscode/dashboards/report.html',
            '/ws/.vscode/dashboards/report.html',
            '/ws'
        ));
        assert.ok(!dashboardHtmlPathsEqual('a.html', 'b.html', '/ws'));
    });

    test('findDashboardDefsForHtmlPath matches registered html paths', () => {
        const defs = parseDashboards({
            A: { html: '.vscode/dashboards/report.html', title: 'A' },
            B: { html: 'other.html' },
            C: { widgets: [{ type: 'markdown', text: 'x' }] }
        });
        const found = findDashboardDefsForHtmlPath(
            defs,
            '/ws/.vscode/dashboards/report.html',
            '/ws'
        );
        assert.strictEqual(found.length, 1);
        assert.strictEqual(found[0].name, 'A');
    });

    test('mergeDashboardDef: JSON match overrides; omitted inherits embedded', () => {
        const json = { name: 'Runs', html: 'report.html', match: '.*run_001\\.csv$' };
        const embedded = {
            title: 'From HTML',
            match: '.*runs/run_.*\\.csv$',
            mode: 'per-file' as const,
            x: 'Time'
        };
        const merged = mergeDashboardDef(json, embedded);
        assert.strictEqual(merged.match, '.*run_001\\.csv$');
        assert.strictEqual(merged.title, 'From HTML');
        assert.strictEqual(merged.mode, 'per-file');
        assert.strictEqual(merged.x, 'Time');
        assert.strictEqual(merged.name, 'Runs');
        assert.strictEqual(merged.html, 'report.html');
    });

    test('mergeDashboardDef: omitted JSON match inherits embedded', () => {
        const json = { name: 'Runs', html: 'report.html', title: 'JSON title' };
        const embedded = { match: '.*runs/.*\\.csv$', mode: 'sections' as const };
        const merged = mergeDashboardDef(json, embedded);
        assert.strictEqual(merged.match, '.*runs/.*\\.csv$');
        assert.strictEqual(merged.title, 'JSON title');
        assert.strictEqual(merged.mode, 'sections');
    });

    test('substituteExtensionPaths expands placeholder', () => {
        const out = substituteExtensionPaths(
            [`${EXTENSION_PATH_PLACEHOLDER}/media/data/sampledata.csv`, '/abs/a.csv'],
            '/ext/root'
        );
        assert.strictEqual(out[0], '/ext/root/media/data/sampledata.csv');
        assert.strictEqual(out[1], '/abs/a.csv');
    });

    test('shouldShowDashboardInFileExplorer defaults true; false opts out', () => {
        assert.strictEqual(
            shouldShowDashboardInFileExplorer({ name: 'A', html: 'a.html' }),
            true
        );
        assert.strictEqual(
            shouldShowDashboardInFileExplorer({ name: 'A', html: 'a.html', fileExplorer: true }),
            true
        );
        assert.strictEqual(
            shouldShowDashboardInFileExplorer({ name: 'A', html: 'a.html', fileExplorer: false }),
            false
        );
    });

    test('isSingleFileDashboard: composite, source, when.source, baseline, HTML scan', () => {
        const md = { type: 'markdown' as const, text: 'x' };
        assert.strictEqual(isSingleFileDashboard({ name: 'A', widgets: [md] }), true);
        assert.strictEqual(
            isSingleFileDashboard({ name: 'A', mode: 'sections', widgets: [md] }),
            true
        );
        assert.strictEqual(
            isSingleFileDashboard({ name: 'A', mode: 'composite', widgets: [md] }),
            false
        );
        assert.strictEqual(
            isSingleFileDashboard({
                name: 'A',
                widgets: [{ type: 'stat', source: 'data.csv', label: 'Peak', value: '1' }]
            }),
            false
        );
        assert.strictEqual(
            isSingleFileDashboard({
                name: 'A',
                widgets: [{
                    type: 'check',
                    label: 'Gate',
                    when: {
                        window: { source: 'process.csv', column: 'State', equals: 'RUN' },
                        measure: { source: '', column: 'Temp', agg: 'max', max: 125 }
                    }
                }]
            }),
            false
        );
        assert.strictEqual(
            isSingleFileDashboard({
                name: 'A',
                widgets: [{
                    type: 'check',
                    label: 'Gate',
                    when: {
                        window: { source: '', column: 'State', equals: 'RUN' },
                        measure: { source: 'telemetry.csv', column: 'Temp', agg: 'max', max: 125 }
                    }
                }]
            }),
            false
        );
        assert.strictEqual(
            isSingleFileDashboard({ name: 'A', baseline: 'gold.csv', widgets: [md] }),
            false
        );
        assert.strictEqual(
            isSingleFileDashboard({ name: 'A', html: 'report.html' }, '<vsp-stat source="other.csv"></vsp-stat>'),
            false
        );
        assert.strictEqual(
            isSingleFileDashboard({ name: 'A', html: 'report.html' }, 'max(src("peer.csv").col("Temp"))'),
            false
        );
        assert.strictEqual(
            isSingleFileDashboard({ name: 'A', html: 'report.html' }, '<div>plain</div>'),
            true
        );
        // fileExplorer: true is an attach-time override, not part of the predicate
        assert.strictEqual(
            isSingleFileDashboard({ name: 'A', mode: 'composite', fileExplorer: true, widgets: [md] }),
            false
        );
    });

    test('toc validates, serializes, merges, and parses from embedded HTML', () => {
        assert.ok(isValidDashboard({ html: 'a.html', toc: false }));
        assert.ok(!isValidDashboard({ html: 'a.html', toc: 'no' as any }));
        assert.ok(isValidEmbeddedDashboardConfig({ toc: false }));
        assert.ok(!isValidEmbeddedDashboardConfig({ toc: 1 as any }));
        const value = dashboardDefToConfigValue({
            name: 'A',
            html: 'a.html',
            toc: false
        });
        assert.strictEqual(value.toc, false);
        const merged = mergeDashboardDef(
            { name: 'A', html: 'a.html' },
            { toc: false, match: '.*\\.csv$' }
        );
        assert.strictEqual(merged.toc, false);
        const jsonWins = mergeDashboardDef(
            { name: 'X', html: 'a.html', toc: true },
            { toc: false }
        );
        assert.strictEqual(jsonWins.toc, true);
        const { config } = parseEmbeddedDashboardManifest(
            `<script type="application/vnd.vsplotter+json">{"toc":false,"match":".*x.*"}</script><div></div>`
        );
        assert.strictEqual(config?.toc, false);
    });

    test('listDashboardExplorerMatches: files pin and match regex', () => {
        const explorer = [
            '/ws/media/data/run_001.csv',
            '/ws/media/data/run_002.csv',
            '/ws/other/noise.csv'
        ];
        const byFiles = listDashboardExplorerMatches(
            {
                name: 'Pinned',
                html: 'a.html',
                files: [`${EXTENSION_PATH_PLACEHOLDER}/media/data/run_001.csv`]
            },
            explorer,
            '/ws'
        );
        assert.deepStrictEqual(byFiles, ['/ws/media/data/run_001.csv']);

        const byMatch = listDashboardExplorerMatches(
            { name: 'Runs', html: 'a.html', match: '.*/run_.*\\.csv$' },
            explorer,
            '/ws'
        );
        assert.deepStrictEqual(byMatch, [
            '/ws/media/data/run_001.csv',
            '/ws/media/data/run_002.csv'
        ]);

        const unbound = listDashboardExplorerMatches(
            { name: 'Free', widgets: [{ type: 'markdown', text: 'x' }] },
            explorer,
            '/ws'
        );
        assert.deepStrictEqual(unbound, []);

        const bad = listDashboardExplorerMatches(
            { name: 'Bad', html: 'a.html', match: '(unclosed' },
            explorer,
            '/ws'
        );
        assert.deepStrictEqual(bad, []);
    });

    test('intersectDashboardGlobWithExplorer keeps explorer hits only', () => {
        const out = intersectDashboardGlobWithExplorer(
            ['/ws/a.csv', '/ws/missing.csv', '/ws/b.csv'],
            ['/ws/b.csv', '/ws/a.csv']
        );
        assert.deepStrictEqual(out, ['/ws/a.csv', '/ws/b.csv']);
    });

    test('resolveDashboardAssetPath finds sample html/hook under media/data/dashboards', () => {
        const extRoot = path.join(__dirname, '..', '..');
        const roots = dashboardAssetSearchRoots(extRoot, extRoot);
        const html = resolveDashboardAssetPath('report.html', roots);
        const hook = resolveDashboardAssetPath('summary.vsplotter.js', roots);
        assert.ok(html && html.endsWith(`${path.sep}report.html`), `html=${html}`);
        assert.ok(hook && hook.endsWith(`${path.sep}summary.vsplotter.js`), `hook=${hook}`);
        assert.ok(fs.existsSync(html!));
        assert.ok(fs.existsSync(hook!));
        assert.strictEqual(
            resolveDashboardAssetPath('does-not-exist-dashboard.html', roots),
            undefined
        );
    });

    test('fileExplorer validates, serializes, merges, and parses from embedded HTML', () => {
        assert.ok(isValidDashboard({ html: 'a.html', fileExplorer: false }));
        assert.ok(!isValidDashboard({ html: 'a.html', fileExplorer: 'no' as any }));
        assert.ok(isValidEmbeddedDashboardConfig({ fileExplorer: false }));
        assert.ok(!isValidEmbeddedDashboardConfig({ fileExplorer: 1 as any }));

        const value = dashboardDefToConfigValue({
            name: 'X',
            html: 'a.html',
            fileExplorer: false
        });
        assert.strictEqual(value.fileExplorer, false);
        assert.strictEqual(value.name, undefined);

        const merged = mergeDashboardDef(
            { name: 'X', html: 'a.html' },
            { fileExplorer: false, match: '.*\\.csv$' }
        );
        assert.strictEqual(merged.fileExplorer, false);
        assert.strictEqual(merged.match, '.*\\.csv$');

        const jsonWins = mergeDashboardDef(
            { name: 'X', html: 'a.html', fileExplorer: true },
            { fileExplorer: false }
        );
        assert.strictEqual(jsonWins.fileExplorer, true);

        const { config } = parseEmbeddedDashboardManifest(
            `<script type="application/vnd.vsplotter+json">{"fileExplorer":false,"match":".*x.*"}</script><div></div>`
        );
        assert.strictEqual(config?.fileExplorer, false);
        assert.strictEqual(config?.match, '.*x.*');
    });

    test('defaultBundledTemplateFiles covers non-blank starters only', () => {
        assert.strictEqual(defaultBundledTemplateFiles('blank'), undefined);
        assert.ok(defaultBundledTemplateFiles('run-report')?.some(f => f.includes('run_001.csv')));
        assert.ok(defaultBundledTemplateFiles('parameterized-rolling')?.some(f => f.includes('run_001.csv')));
        assert.ok(defaultBundledTemplateFiles('split-run')?.some(f => f.includes('telemetry.csv')));
        assert.ok(defaultBundledTemplateFiles('finance-dashboard')?.some(f => f.includes('GOOG.csv')));
        assert.ok(defaultBundledTemplateFiles('feature-showcase')?.some(f => f.includes('sampledata.csv')));
        // split-run must not be classified as run-report
        assert.ok(!defaultBundledTemplateFiles('split-run')?.some(f => f.includes('/runs/')));
    });

    test('prepareManifestForWorkspace keeps EXTENSION files for showcase', () => {
        const html = `<script type="application/vnd.vsplotter+json">
{"title":"Showcase","mode":"composite","x":"Time","files":[
  "{{EXTENSION}}/media/data/dashboards/split/telemetry.csv",
  "{{EXTENSION}}/media/data/dashboards/split/process.csv",
  "{{EXTENSION}}/media/data/sampledata.csv"
]}
</script><div>body</div>`;
        const out = prepareManifestForWorkspace(html, 'feature-showcase');
        const { config } = parseEmbeddedDashboardManifest(out);
        assert.ok(out.includes('application/vnd.vsplotter+json'));
        assert.ok(config?.files?.some(f => f.includes('{{EXTENSION}}') && f.includes('telemetry.csv')));
        assert.ok(config?.files?.some(f => f.includes('sampledata.csv')));
        assert.strictEqual(config?.mode, 'composite');
        assert.ok(out.includes('<div>body</div>'));
    });

    test('prepareManifestForWorkspace restores bundled files when stripped', () => {
        const html = `<script type="application/vnd.vsplotter+json">
{"title":"Run Report","mode":"per-file","x":"Time","files":["/abs/machine/a.csv"]}
</script><div>body</div>`;
        const out = prepareManifestForWorkspace(html, 'run-report');
        const { config } = parseEmbeddedDashboardManifest(out);
        assert.ok(!out.includes('/abs/machine'));
        assert.ok(config?.files?.length === 4);
        assert.ok(config?.files?.every(f => f.includes('{{EXTENSION}}') && f.includes('/runs/')));
        assert.strictEqual(config?.mode, 'per-file');
        assert.strictEqual(config?.x, 'Time');
    });

    test('prepareManifestForWorkspace blank keeps match, drops files, opts out of File Explorer', () => {
        const html = `<script type="application/vnd.vsplotter+json">
{"title":"Blank Dashboard","match":".*\\\\.(csv|tsv)$","mode":"per-file","files":["{{EXTENSION}}/media/data/sampledata.csv"]}
</script><div>body</div>`;
        const out = prepareManifestForWorkspace(html, 'blank');
        const { config } = parseEmbeddedDashboardManifest(out);
        assert.strictEqual(config?.title, 'Blank Dashboard');
        assert.strictEqual(config?.match, '.*\\.(csv|tsv)$');
        assert.strictEqual(config?.mode, 'per-file');
        assert.strictEqual(config?.fileExplorer, false);
        assert.ok(!config?.files);
        assert.ok(out.includes('<div>body</div>'));
    });

    test('bundled blank template opts out of File Explorer nesting', () => {
        const p = path.join(
            __dirname, '..', '..',
            'media', 'data', 'dashboards', 'templates', 'blank.html'
        );
        const { config } = parseEmbeddedDashboardManifest(fs.readFileSync(p, 'utf8'));
        assert.ok(config);
        assert.strictEqual(config!.fileExplorer, false);
        assert.strictEqual(shouldShowDashboardInFileExplorer({ name: 'Blank', html: 'blank.html', ...config! }), false);
    });

    test('bundled feature-showcase manifest is valid and declares new features', () => {
        const p = path.join(
            __dirname, '..', '..',
            'media', 'data', 'dashboards', 'templates', 'feature-showcase.html'
        );
        const { config, body } = parseEmbeddedDashboardManifest(fs.readFileSync(p, 'utf8'));
        assert.ok(config, 'showcase manifest must parse and validate');
        assert.strictEqual(config!.mode, 'composite');
        assert.strictEqual(config!.baseline, 'run_001.csv');
        assert.ok(config!.report && config!.report.runId);
        assert.ok(Array.isArray(config!.params) && config!.params!.length >= 1);
        assert.ok(config!.params!.some(pd => pd.name === 'tempLimit'));
        assert.ok(body.includes('{{params.tempLimit}}'), 'body demos param interpolation');
        assert.ok(/link="[^"]+"/.test(body), 'body demos check link drill-down');
        // Intentional default FAIL uses a tight Pressure gate — keep it distinct from
        // the parameterized Temp sensitivity demo (tempLimit) so the report narrative stays coherent.
        assert.ok(
            /limits-column="Pressure"[\s\S]*?limits-max="2\.4"/.test(body) ||
            /limits-column="Pressure"[^>]*limits-max="2\.4"/.test(body),
            'body must include intentional Pressure ≤ 2.4 out-of-spec recipe'
        );
        assert.ok(
            body.includes('Peak pressure ≤ 2.4') || body.includes('tight max=2.4'),
            'Pressure fail demo must be labeled as the intentional out-of-spec example'
        );
        assert.ok(
            body.includes('Primary run gates (expected FAIL)') &&
            body.includes("max(col('Pressure')) <= 2.4"),
            'hero Primary run gates must include the Pressure fail for verdict consistency'
        );
        assert.ok(
            !/limits-column="Temp"[\s\S]{0,80}limits-max="120"/.test(body.replace(/\s+/g, ' ')),
            'intentional fail must not reuse a hard-coded Temp ≤ 120 gate (conflicts with tempLimit)'
        );
    });

    test('bundled live-refresh dashboard and writable seed stay in sync', () => {
        const dashboardDir = path.join(
            __dirname, '..', '..', 'media', 'data', 'dashboards'
        );
        const template = fs.readFileSync(path.join(dashboardDir, 'live-refresh.html'), 'utf8');
        const { config, body } = parseEmbeddedDashboardManifest(template);
        assert.ok(config, 'live-refresh manifest must parse and validate');
        assert.strictEqual(config!.title, 'Live Refresh Dashboard');
        assert.strictEqual(config!.mode, 'per-file');
        assert.strictEqual(config!.x, 'timestamp');
        assert.ok(body.includes("col('temperature')"));
        assert.ok(body.includes('vsplotter-live-refresh-demo.csv'));
        assert.ok(
            body.includes('scripts/live-refresh-demo.py'),
            'body must document the streaming-script workflow'
        );

        // Seed schema must match scripts/live-refresh-demo.py HEADER so the
        // same dashboard works for manual edits and the streaming script.
        const seed = fs.readFileSync(path.join(dashboardDir, 'live-refresh-seed.csv'), 'utf8');
        const expectedHeader = 'timestamp,sine,signal,temperature,throughput,alert,phase';
        assert.strictEqual(seed.split(/\r?\n/, 1)[0], expectedHeader);
        const script = fs.readFileSync(
            path.join(__dirname, '..', '..', 'scripts', 'live-refresh-demo.py'), 'utf8'
        );
        assert.ok(script.includes(`"${expectedHeader}\\n"`), 'script HEADER must match seed header');

        const samples = JSON.parse(
            fs.readFileSync(path.join(dashboardDir, 'vsplotter.dashboards.example.json'), 'utf8')
        );
        assert.strictEqual(
            samples.__dashboards__['Live Refresh Dashboard'].html,
            'live-refresh.html'
        );
    });

    test('bundled parameterized-rolling manifest is valid and focused', () => {
        const p = path.join(
            __dirname, '..', '..',
            'media', 'data', 'dashboards', 'templates', 'parameterized-rolling.html'
        );
        const { config, body } = parseEmbeddedDashboardManifest(fs.readFileSync(p, 'utf8'));
        assert.ok(config, 'parameterized rolling manifest must parse and validate');
        assert.strictEqual(config!.mode, 'per-file');
        assert.ok(config!.params?.some(pd => pd.name === 'window'));
        assert.ok(config!.params?.some(pd => pd.name === 'maxTemp'));
        assert.ok(body.includes("rolling(col('Temp'), params.window, 'mean')"));
        assert.ok(body.includes('params.maxTemp'));
    });

    test('buildAdHocDashboardDef uses filename stem and embedded fields', () => {
        const def = buildAdHocDashboardDef('/ws/report.html', {
            title: 'Custom',
            match: '.*\\.csv$',
            x: 'Time'
        });
        assert.strictEqual(def.name, 'report');
        assert.strictEqual(def.title, 'Custom');
        assert.strictEqual(def.html, '/ws/report.html');
        assert.strictEqual(def.match, '.*\\.csv$');
        assert.strictEqual(def.mode, 'per-file');
    });
});

suite('dashboard: templates registry', () => {
    test('isValidTemplate and parseTemplates', () => {
        assert.ok(isValidTemplate({ html: '.vscode/dashboards/a.html' }));
        assert.ok(!isValidTemplate({ description: 'no html' }));
        const parsed = parseTemplates({
            Good: { html: 'a.html', description: 'desc' },
            Bad: { nope: true }
        });
        assert.strictEqual(parsed.length, 1);
        assert.strictEqual(parsed[0].name, 'Good');
        assert.strictEqual(parsed[0].description, 'desc');
    });

    test('hasTemplatesSection detects reserved key', () => {
        assert.ok(hasTemplatesSection({ [VS_TEMPLATES_CONFIG_KEY]: { A: { html: 'x' } } }));
        assert.ok(!hasTemplatesSection({ [VS_DASHBOARDS_CONFIG_KEY]: {} }));
    });

    test('slugifyTemplateName', () => {
        assert.strictEqual(slugifyTemplateName('Run Report'), 'run-report');
        assert.strictEqual(slugifyTemplateName('Finance Dashboard!'), 'finance-dashboard');
    });
});

suite('dashboard: Show Sample Dashboard picks', () => {
    test('sampleDashboardAuthoringKind prefers hook over html', () => {
        assert.strictEqual(sampleDashboardAuthoringKind({ name: 'J', widgets: [] }), 'json');
        assert.strictEqual(sampleDashboardAuthoringKind({ name: 'H', html: 'a.html' }), 'html');
        assert.strictEqual(sampleDashboardAuthoringKind({ name: 'K', hook: 'a.js' }), 'hook');
        assert.strictEqual(
            sampleDashboardAuthoringKind({ name: 'Both', html: 'a.html', hook: 'a.js' }),
            'hook'
        );
    });

    test('buildShowSampleDashboardPicks groups by layer and keeps late HTML last', () => {
        const defs = [
            { name: 'Signal Summary', mode: 'per-file' as const, widgets: [{ type: 'markdown' as const, text: 'x' }] },
            { name: 'Runs (HTML report)', html: 'report.html' },
            { name: 'Runs (JS hook)', hook: 'summary.vsplotter.js', mode: 'per-file' as const },
            { name: 'Live Refresh Dashboard', html: 'live-refresh.html' },
            { name: 'Feature Showcase', html: 'templates/feature-showcase.html' },
            { name: 'Split run (composite)', mode: 'composite' as const, widgets: [{ type: 'markdown' as const, text: 'x' }] }
        ];
        const catalog = [
            {
                id: 'blank',
                label: 'Blank',
                description: 'starter',
                file: 'blank.html',
                category: 'Starter'
            },
            {
                id: 'gate-card',
                label: 'Gate Card',
                description: 'recipe cards',
                file: 'gate-card.html',
                category: 'Starter'
            },
            {
                id: 'feature-showcase',
                label: 'Feature Showcase',
                description: 'gallery',
                file: 'feature-showcase.html',
                category: 'Reference'
            },
            {
                id: 'split-run',
                label: 'Split Run (composite)',
                description: 'shadowed by JSON name',
                file: 'split-run.html',
                category: 'Operations'
            }
        ];
        const picks = buildShowSampleDashboardPicks(defs, catalog);
        const labels = picks.map(p => (p.separator ? `[${p.label}]` : p.label));
        assert.deepStrictEqual(labels, [
            '[JSON samples]',
            'Signal Summary',
            'Split run (composite)',
            '[JS hooks]',
            'Runs (JS hook)',
            '[HTML samples]',
            'Runs (HTML report)',
            'Gate Card',
            'Live Refresh Dashboard',
            'Feature Showcase'
        ]);
        // Blank skipped; Feature Showcase catalog entry skipped (path); Split Run template skipped (name).
        assert.ok(!labels.includes('Blank'));
        assert.strictEqual(labels.filter(l => l === 'Feature Showcase').length, 1);
    });
});

suite('dashboard: report, params, baseline, compare', () => {
    test('isValidReportMeta', () => {
        assert.ok(isValidReportMeta({ runId: 'build-1', subtitle: 'nightly' }));
        assert.ok(isValidReportMeta({ fields: { Operator: 'Ada' }, logo: 'logo.png' }));
        assert.ok(!isValidReportMeta({ runId: 1 as any }));
        assert.ok(!isValidReportMeta({ fields: { a: 1 as any } }));
    });

    test('isValidParamDefs', () => {
        assert.ok(isValidParamDefs([
            { name: 'tempLimit', type: 'number', default: 100, min: 0, max: 200 },
            { name: 'col', type: 'column' },
            { name: 'mode', type: 'select', options: ['a', 'b'] }
        ]));
        assert.ok(!isValidParamDefs([{ name: '1bad', type: 'number' }]));
        assert.ok(!isValidParamDefs([{ name: 'x', type: 'bogus' as any }]));
    });

    test('dashboard accepts report/params/baseline and compare widget', () => {
        assert.ok(isValidDashboard({
            report: { runId: 'r1' },
            baseline: 'golden.csv',
            params: [{ name: 'limit', type: 'number', default: 10 }],
            widgets: [
                { type: 'check', label: 'T', limits: { column: 'Temp', max: 100 }, link: 'Temp plot' },
                { type: 'compare', title: 'Runs', columns: [{ label: 'Max T', expr: 'max(col("Temp"))' }] }
            ]
        }));
        assert.ok(!isValidDashboard({
            baseline: '',
            widgets: [{ type: 'markdown', text: 'x' }]
        }));
    });

    test('compare widget accepts column format and limits array', () => {
        assert.ok(isValidWidget({
            type: 'compare',
            title: 'Risk',
            columns: [
                { label: 'σ', expr: "std(col('Daily Return (%)').slice(1))", format: '2' },
                { label: 'Worst', expr: "min(col('Daily Return (%)').slice(1))", format: '2' }
            ],
            limits: [{ min: -0.5, max: 0.5 }, { min: -3, max: 0 }]
        }));
        assert.ok(isValidWidget({
            type: 'compare',
            columns: [{ label: 'Peak', expr: 'max(col("Temp"))', format: '1' }],
            limits: { max: 125 }
        }));
        assert.ok(!isValidWidget({
            type: 'compare',
            columns: [{ label: 'Peak', expr: 'max(col("Temp"))', format: 2 as unknown as string }]
        }));
        assert.ok(!isValidWidget({
            type: 'compare',
            columns: [{ label: 'Peak' }]
        }));
    });

    test('CompareWidget schema shape matches runtime format/limits contract', () => {
        const schemaPath = path.join(__dirname, '..', '..', 'schemas', 'vsplotter.json');
        const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
        const compare = schema.definitions.CompareWidget;
        const colProps = compare.properties.columns.items.properties;
        assert.ok(colProps.format, 'schema must allow columns[].format');
        assert.strictEqual(colProps.format.type, 'string');
        assert.ok(compare.properties.limits.oneOf, 'schema limits must accept LimitSpec | LimitSpec[]');
        assert.ok(!compare.properties.source, 'compare must not advertise unused source in schema');
    });

    test('bundled Market Comparison sample is valid and uses compare format', () => {
        const samples = JSON.parse(fs.readFileSync(
            path.join(__dirname, '..', '..', 'media', 'data', 'dashboards', 'vsplotter.dashboards.example.json'),
            'utf8'
        ));
        const market = samples.__dashboards__['Market Comparison (aggregate)'];
        assert.ok(market, 'Market Comparison sample must exist');
        assert.ok(isValidDashboard(market));
        assert.strictEqual(market.mode, 'aggregate');
        assert.strictEqual(market.baseline, 'STEADY.csv');
        assert.ok(new RegExp(market.match).test('/ws/media/data/finance/market/STEADY.csv'));
        assert.ok(!new RegExp(market.match).test('/ws/media/data/finance/GOOG.csv'));
        const compare = market.widgets.find((w: { type: string }) => w.type === 'compare');
        assert.ok(compare);
        assert.ok(compare.columns.every((c: { format?: string }) => typeof c.format === 'string'));
        const parsed = parseDashboards({ Market: market });
        assert.strictEqual(parsed.length, 1);
        assert.strictEqual(parsed[0].name, 'Market');
    });

    test('finance template match excludes market peers; market match includes them', () => {
        const financeHtml = fs.readFileSync(
            path.join(__dirname, '..', '..', 'media', 'data', 'dashboards', 'templates', 'finance-dashboard.html'),
            'utf8'
        );
        const { config } = parseEmbeddedDashboardManifest(financeHtml);
        assert.ok(config?.match, 'finance template must declare match');
        const financeRe = new RegExp(config!.match!);
        assert.ok(financeRe.test('/ws/media/data/finance/GOOG.csv'));
        assert.ok(financeRe.test('GOOG.csv'));
        assert.ok(!financeRe.test('/ws/media/data/finance/market/STEADY.csv'));
        assert.ok(!financeRe.test('/ws/media/data/finance/market/GROWTH.csv'));

        const marketRe = /.*finance\/market\/.*\.csv$/;
        assert.ok(marketRe.test('/ws/media/data/finance/market/STEADY.csv'));
        assert.ok(!marketRe.test('/ws/media/data/finance/GOOG.csv'));
    });

    test('parseDashboardsWithErrors reports invalid entries', () => {
        const { dashboards, errors } = parseDashboardsWithErrors({
            Good: { html: 'a.html' },
            Bad: { mode: 'nope' }
        });
        assert.strictEqual(dashboards.length, 1);
        assert.strictEqual(errors.length, 1);
        assert.strictEqual(errors[0].name, 'Bad');
        assert.ok(errors[0].reason.length > 0);
    });

    test('resolveBaselineFile matches basename and path fragment', () => {
        const files = ['/data/runs/run1.csv', '/data/runs/golden.csv', '/data/other/run2.csv'];
        assert.strictEqual(resolveBaselineFile('golden.csv', files), '/data/runs/golden.csv');
        assert.strictEqual(resolveBaselineFile('run1.csv', files), '/data/runs/run1.csv');
        assert.strictEqual(resolveBaselineFile('/data/runs/run1.csv', files), '/data/runs/run1.csv');
        assert.strictEqual(resolveBaselineFile('missing.csv', files), undefined);
    });

    test('resolveMatchedSource stem suffix binds partial tags like data_002', () => {
        const files = [
            '/runs/run_20260729_data_001.csv',
            '/runs/run_20260729_data_002.csv'
        ];
        assert.strictEqual(
            resolveMatchedSource('data_002', files),
            '/runs/run_20260729_data_002.csv'
        );
        assert.strictEqual(
            resolveMatchedSource('data_002.csv', files),
            '/runs/run_20260729_data_002.csv'
        );
        assert.strictEqual(
            resolveMatchedSource('run_20260729_data_001.csv', files),
            files[0]
        );
    });

    test('resolveMatchedSource prefers the section context file for duplicate basenames', () => {
        const files = [
            '/runs/run_001.csv',
            '/runs/run_003/data.csv',
            '/runs/run_004/data.csv'
        ];
        assert.strictEqual(
            resolveMatchedSource('data.csv', files),
            '/runs/run_003/data.csv',
            'without preferred, first basename hit wins'
        );
        assert.strictEqual(
            resolveMatchedSource('data.csv', files, '/runs/run_004/data.csv'),
            '/runs/run_004/data.csv'
        );
        assert.strictEqual(
            resolveMatchedSource('data.csv', files, '/runs/run_001.csv'),
            '/runs/run_003/data.csv',
            'preferred that does not match still falls back globally'
        );
        assert.strictEqual(
            resolveMatchedSource('run_001.csv', files, '/runs/run_004/data.csv'),
            '/runs/run_001.csv'
        );
    });

    test('matchedSourcesAtBestTier reports duplicate-basename ambiguity', () => {
        const files = ['/runs/run_003/data.csv', '/runs/run_004/data.csv', '/runs/run_001.csv'];
        assert.deepStrictEqual(matchedSourcesAtBestTier('data.csv', files), [
            '/runs/run_003/data.csv',
            '/runs/run_004/data.csv'
        ]);
        assert.deepStrictEqual(matchedSourcesAtBestTier('run_001.csv', files), ['/runs/run_001.csv']);
        assert.deepStrictEqual(matchedSourcesAtBestTier('missing.csv', files), []);
    });

    test('resolveBaselineFile matches market peer basenames', () => {
        const files = [
            '/ext/media/data/finance/market/STEADY.csv',
            '/ext/media/data/finance/market/GROWTH.csv',
            '/ext/media/data/finance/market/VOLATILE.csv',
            '/ext/media/data/finance/market/DRAWDOWN.csv'
        ];
        assert.strictEqual(resolveBaselineFile('STEADY.csv', files), files[0]);
        assert.strictEqual(resolveBaselineFile('finance/market/GROWTH.csv', files), files[1]);
        assert.strictEqual(resolveBaselineFile('missing.csv', files), undefined);
    });

    test('paramDefaults and interpolateParamsInLimit', () => {
        const params = [
            { name: 'tempLimit', type: 'number' as const, default: 120 },
            { name: 'lo', type: 'number' as const, default: 0 }
        ];
        assert.deepStrictEqual(paramDefaults(params), { tempLimit: 120, lo: 0 });
        const limit = interpolateParamsInLimit(
            { column: 'Temp', max: '{{params.tempLimit}}' as any, min: '{{params.lo}}' as any },
            { tempLimit: 125, lo: 5 }
        );
        assert.strictEqual(limit.max, 125);
        assert.strictEqual(limit.min, 5);
    });

    test('export manifest round-trip enables re-open live', () => {
        const def = {
            name: 'Gate',
            title: 'Gate Card',
            mode: 'per-file' as const,
            x: 'Time',
            widgets: [{ type: 'check' as const, label: 'Ok', value: 'true' }],
            report: { runId: '42' },
            baseline: 'golden.csv',
            params: [{ name: 'limit', type: 'number' as const, default: 10 }]
        };
        const files = ['/data/a.csv'];
        const manifest = {
            version: 2 as const,
            mode: 'interactive' as const,
            def: { ...dashboardDefToConfigValue(def), name: def.name } as any,
            files,
            params: { limit: 11 }
        };
        const html2 =
            '<!DOCTYPE html><html><body class="export-doc"><header class="export-header"></header>' +
            buildExportedDashboardManifestScript(manifest) +
            '</body></html>';
        assert.ok(isExportedDashboardHtml(html2));
        const parsed = parseExportedDashboardManifest(html2);
        assert.ok(parsed);
        assert.strictEqual(parsed!.version, 2);
        assert.strictEqual(parsed!.mode, 'interactive');
        assert.strictEqual(parsed!.def.name, 'Gate');
        const live = tryParseLiveDashboardFromExport(html2);
        assert.ok(live);
        assert.strictEqual(live!.def.name, 'Gate');
        assert.deepStrictEqual(live!.files, files);
        assert.strictEqual(live!.params!.limit, 11);
        assert.ok(html2.includes(EXPORT_MANIFEST_MARKER));
    });

    test('assembleInteractiveExportHtml embeds payload, runtime markers, and print control', () => {
        const def = {
            name: 'Gate',
            title: 'Gate Card',
            mode: 'per-file' as const,
            x: 'Time',
            widgets: [{ type: 'stat' as const, label: 'N', value: '1' }]
        };
        const printCssPath = path.join(__dirname, '..', '..', 'media', DASHBOARD_PRINT_CSS_FILENAME);
        const printCss = fs.readFileSync(printCssPath, 'utf8');
        assert.ok(printCss.includes('.export-doc'));
        assert.ok(printCss.includes('background: #fff'));
        const html = assembleInteractiveExportHtml({
            title: 'Gate Card',
            bodyHtml: '<div data-vsp-plot="0"></div><div data-vsp-grid="0"></div>',
            css: '.dash-widget{margin:0;}.export-doc{background:#1e1e1e;color:#ccc;}',
            payloadJson: JSON.stringify({
                plots: [{ id: 0, data: [[0, 1], [1, 2]], opts: { title: 'T' } }],
                grids: [{ id: 0, headers: ['A'], rows: [{ A: 1 }] }]
            }),
            manifest: {
                version: 2,
                mode: 'interactive',
                def: { ...dashboardDefToConfigValue(def), name: def.name } as any,
                files: ['/a.csv']
            },
            uPlotCss: '.uplot{}',
            uPlotJs: '/*uplot*/',
            runtimeJs: '/*runtime*/',
            decorJs: '/*decor*/',
            printCss,
            metaLine: 'Exported test'
        });
        assert.ok(html.includes('id="vsp-export-print"'));
        assert.ok(html.includes(EXPORT_PAYLOAD_MARKER));
        assert.ok(html.includes(EXPORT_MANIFEST_MARKER));
        assert.ok(html.includes('data-vsp-plot="0"'));
        assert.ok(html.includes('/*uplot*/'));
        assert.ok(html.includes('/*runtime*/'));
        // Decoration module must load before the runtime so exported plots keep overlays.
        assert.ok(html.includes('/*decor*/'));
        assert.ok(html.indexOf('/*decor*/') < html.indexOf('/*runtime*/'));
        // Light print theme must follow dark .export-doc chrome so Print→PDF stays legible.
        assert.ok(html.includes('@media print'));
        assert.ok(html.includes('background: #fff'));
        const printAt = html.lastIndexOf('@media print');
        const exportDocDarkAt = html.indexOf('.export-doc{margin:0');
        assert.ok(printAt > exportDocDarkAt, 'print CSS should come after dark export-doc chrome');
        assert.ok(html.includes('padding:20px 28px'), 'export chrome uses roomier page padding');
        assert.ok(
            html.includes('.export-doc .export-grid-root') || html.includes('export-grid-root'),
            'export chrome stretches grid roots to full width'
        );
        assert.ok(html.includes('padding:6px 16px'), 'export table cells use roomier padding');
        const parsed = parseExportedDashboardManifest(html);
        assert.ok(parsed);
        assert.strictEqual(parsed!.version, 2);
        assert.strictEqual(parsed!.mode, 'interactive');
        assert.ok(formatExportByteSize(INTERACTIVE_EXPORT_SIZE_THRESHOLD_BYTES).endsWith('MB'));
    });

    test('light print CSS keeps dark plot chrome for white canvas axes', () => {
        const printCssPath = path.join(__dirname, '..', '..', 'media', DASHBOARD_PRINT_CSS_FILENAME);
        const printCss = fs.readFileSync(printCssPath, 'utf8');
        // Page chrome is light…
        assert.ok(printCss.includes('background: #fff'));
        // …but uPlot tiles stay dark so #fff axis ink remains legible (HTML priority).
        assert.ok(/\.uplot[\s\S]*background:\s*#1e1e1e/i.test(printCss));
        assert.ok(printCss.includes('print-color-adjust: exact'));
        // White page fills must force print-color-adjust or Chromium drops them → dark ink on dark page.
        assert.ok(
            /background:\s*#fff\s*!important;\s*color:\s*#111\s*!important;\s*(?:\/\*[\s\S]*?\*\/\s*)?-webkit-print-color-adjust:\s*exact/i.test(
                printCss
            ),
            'light page chrome must pin print-color-adjust with white backgrounds'
        );
        // Must not force white plot backgrounds (that hid canvas axes).
        assert.ok(!/\.uplot,\s*\n\s*\.uplot \.uplot-legend\s*\{[^}]*background:\s*#fff/m.test(printCss));
        const fallbackNeedle = 'background:#1e1e1e!important;color:#d4d4d4!important';
        const dashJs = fs.readFileSync(path.join(__dirname, '..', '..', 'media', 'dashboard.js'), 'utf8');
        assert.ok(dashJs.includes(fallbackNeedle), 'EXPORT_PRINT_CSS_FALLBACK keeps dark plot tiles');
    });

    test('HTML dashboard manifest round-trip (interactive + static) preserves html/hook/htmlBody', () => {
        const def = {
            name: 'Showcase',
            title: 'Feature Showcase',
            mode: 'per-file' as const,
            x: 'Time',
            html: 'templates/feature-showcase.html',
            hook: 'hooks/optional.js',
            params: [{ name: 'limit', type: 'number' as const, default: 10 }],
            report: { runId: 'r1', logo: 'https://example.com/logo.png' }
        };
        const htmlBody = '<div class="body"><vsp-stat label="N" expr="1"></vsp-stat></div>';
        for (const mode of ['interactive', 'static'] as const) {
            const manifest = {
                version: 2 as const,
                mode,
                def: { ...dashboardDefToConfigValue(def), name: def.name } as any,
                files: ['/data/a.csv'],
                params: { limit: 12 },
                htmlBody
            };
            const html =
                '<!DOCTYPE html><html><body class="export-doc">' +
                buildExportedDashboardManifestScript(manifest) +
                '</body></html>';
            const parsed = parseExportedDashboardManifest(html);
            assert.ok(parsed, mode);
            assert.strictEqual(parsed!.mode, mode);
            assert.strictEqual(parsed!.def.html, 'templates/feature-showcase.html');
            assert.strictEqual(parsed!.def.hook, 'hooks/optional.js');
            assert.strictEqual(parsed!.htmlBody, htmlBody);
            assert.strictEqual(parsed!.params!.limit, 12);
            const live = tryParseLiveDashboardFromExport(html);
            assert.ok(live);
            assert.strictEqual(live!.htmlBody, htmlBody);
        }
    });

    test('hook dashboard manifest round-trip (interactive + static) preserves hookBody', () => {
        const def = {
            name: 'HookRuns',
            title: 'Runs (JS hook)',
            mode: 'per-file' as const,
            x: 'Time',
            hook: 'hooks/summary.vsplotter.js'
        };
        const hookBody =
            'export default async function ({ files, api, ui }) {\n  ui.markdown("# hi");\n}\n';
        for (const mode of ['interactive', 'static'] as const) {
            const manifest = {
                version: 2 as const,
                mode,
                def: { ...dashboardDefToConfigValue(def), name: def.name } as any,
                files: ['/data/a.csv'],
                hookBody
            };
            const html =
                '<!DOCTYPE html><html><body class="export-doc">' +
                buildExportedDashboardManifestScript(manifest) +
                '</body></html>';
            const parsed = parseExportedDashboardManifest(html);
            assert.ok(parsed, mode);
            assert.strictEqual(parsed!.mode, mode);
            assert.strictEqual(parsed!.def.hook, 'hooks/summary.vsplotter.js');
            assert.strictEqual(parsed!.hookBody, hookBody);
            assert.strictEqual(parsed!.htmlBody, undefined);
            const live = tryParseLiveDashboardFromExport(html);
            assert.ok(live);
            assert.strictEqual(live!.hookBody, hookBody);
        }
    });

    test('isPathUnderRoot rejects traversal outside allowed roots', () => {
        assert.ok(isPathUnderRoot('/workspace/proj/logo.png', '/workspace/proj'));
        assert.ok(isPathUnderRoot('/workspace/proj', '/workspace/proj'));
        assert.ok(!isPathUnderRoot('/etc/passwd', '/workspace/proj'));
        assert.ok(!isPathUnderRoot('/workspace/other/logo.png', '/workspace/proj'));
        // Caller collapses `..` and resolves symlinks (fs.realpath) before checking;
        // any real path outside the allowed roots must fail.
        assert.ok(!isPathUnderRoot('/workspace/secret.png', '/workspace/proj'));
        assert.ok(isPathUnderRoot('C:/Users/me/proj/a.png', 'C:/Users/me/proj'));
        assert.ok(!isPathUnderRoot('C:/Users/me/other/a.png', 'C:/Users/me/proj'));
    });

    test('sanitizeHtmlForUntrusted strips scripts and handlers', () => {
        const dirty =
            '<div onclick="alert(1)"><script>evil()</script><a href="javascript:alert(2)">x</a></div>';
        const clean = sanitizeHtmlForUntrusted(dirty);
        assert.ok(!/<script/i.test(clean));
        assert.ok(!/onclick/i.test(clean));
        assert.ok(!/javascript:/i.test(clean));
        assert.ok(clean.includes('<div'));
        assert.ok(clean.includes('>x</a>'));
    });

    test('sanitizeHtmlForUntrusted closes known obfuscation bypasses (S1)', () => {
        const vectors = [
            '<img src="x"/onerror="pwn()">',            // no whitespace before on-handler
            '<img src=x onerror=pwn()>',                 // unquoted handler
            '<img src=x ONERROR=pwn()>',                 // uppercase handler
            '<details open ontoggle=pwn()>',             // non-img handler
            '<svg><animate onbegin=pwn() dur=1s></svg>', // svg animation handler
            '<script>pwn()</script >',                   // trailing space in close tag
            '<scr<script></script>ipt>pwn()</script>',   // nested split that re-forms a tag
            '<a href="&#106;avascript:pwn()">x</a>',     // entity-encoded scheme
            '<a href="java\tscript:pwn()">y</a>',        // whitespace-obfuscated scheme
            '<form action="javascript:pwn()"><button>go</button></form>',
            '<meta http-equiv="refresh" content="0;url=javascript:pwn()">',
            '<object data="data:text/html,<script>pwn()</script>"></object>',
            '<iframe srcdoc="&lt;script&gt;pwn()&lt;/script&gt;"></iframe>'
        ];
        for (const v of vectors) {
            const clean = sanitizeHtmlForUntrusted(v);
            assert.ok(!/<script/i.test(clean), `script survived: ${v} -> ${clean}`);
            assert.ok(!/\bon[a-z0-9_-]+\s*=/i.test(clean), `handler survived: ${v} -> ${clean}`);
            assert.ok(!/javascript:/i.test(clean), `js scheme survived: ${v} -> ${clean}`);
            assert.ok(!/<(iframe|object|embed|meta|form)\b/i.test(clean), `risky tag survived: ${v} -> ${clean}`);
        }
        // Benign content is preserved.
        const ok = sanitizeHtmlForUntrusted('<div class="x"><b>bold</b> <a href="#top">link</a></div>');
        assert.ok(ok.includes('<b>bold</b>'));
        assert.ok(ok.includes('href="#top"'));
    });
});

suite('dashboard: parse status bar progress', () => {
    test('formatDashboardParseStatusMessage matches host wording', () => {
        assert.strictEqual(
            formatDashboardParseStatusMessage('run_001.csv', 42.5, 500),
            'Dashboard: parsing run_001.csv: 42.5% (500 rows)'
        );
        assert.strictEqual(
            formatDashboardParseStatusMessage('overlay (4 files)', 100, 121),
            'Dashboard: parsing overlay (4 files): 100.0% (121 rows)'
        );
    });

    test('shouldUseDashboardParseProgress gates incremental path at 5 MB', () => {
        assert.strictEqual(DASHBOARD_PARSE_PROGRESS_MIN_BYTES, 5 * 1024 * 1024);
        assert.ok(!shouldUseDashboardParseProgress(0));
        assert.ok(!shouldUseDashboardParseProgress(1024));
        assert.ok(!shouldUseDashboardParseProgress(DASHBOARD_PARSE_PROGRESS_MIN_BYTES - 1));
        assert.ok(shouldUseDashboardParseProgress(DASHBOARD_PARSE_PROGRESS_MIN_BYTES));
        assert.ok(shouldUseDashboardParseProgress(DASHBOARD_PARSE_PROGRESS_MIN_BYTES + 1));
    });

    test('createDashboardParseProgressReporter posts hideAfterMs 1000', () => {
        const calls: { message: string; hideAfterMs?: number }[] = [];
        const onProgress = createDashboardParseProgressReporter('telemetry.csv', (message, hideAfterMs) => {
            calls.push({ message, hideAfterMs });
        });
        onProgress({ percentage: 10, rowsParsed: 12 });
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].hideAfterMs, 1000);
        assert.strictEqual(
            calls[0].message,
            'Dashboard: parsing telemetry.csv: 10.0% (12 rows)'
        );
    });

    test('parseFile onProgress drives dashboard reporter for sampledata', async () => {
        const sample = path.join(__dirname, '..', '..', 'media', 'data', 'sampledata.csv');
        assert.ok(fs.existsSync(sample), 'sampledata.csv fixture');
        assert.ok(
            !shouldUseDashboardParseProgress(fs.statSync(sample).size),
            'fixture is small — host skips onProgress to keep the fast parse path'
        );
        const messages: string[] = [];
        const onProgress = createDashboardParseProgressReporter(
            path.basename(sample),
            (message) => { messages.push(message); }
        );
        // Explicit onProgress still exercises the reporter + incremental path (large-file UX).
        const data = await parseFile(sample, {
            convertNumericColumns: true,
            allowPrompt: false,
            onProgress
        });
        assert.ok(data.rowData.length > 0);
        assert.ok(
            messages.length > 0,
            'incremental parse should invoke onProgress at least once'
        );
        assert.ok(
            messages.every(m => m.startsWith('Dashboard: parsing sampledata.csv:')),
            `unexpected messages: ${messages.join(' | ')}`
        );
        assert.ok(
            messages.some(m => m.includes('%') && m.includes('rows')),
            'messages should include percentage and row count'
        );
    });
});

suite('dashboard: column parse projection', () => {
    const file = '/data/run.csv';
    const files = [file];

    test('extractColRefsFromExpr finds quoted col() names', () => {
        assert.deepStrictEqual(extractColRefsFromExpr('max(col("Temp"))'), ['Temp']);
        assert.deepStrictEqual(
            extractColRefsFromExpr("where(col('State'), col(\"Flag\") > 0)"),
            ['State', 'Flag']
        );
        assert.deepStrictEqual(extractColRefsFromExpr('42'), []);
    });

    test('plot projection includes x/y/limits columns', () => {
        const cols = collectDashboardColumnsToInclude(
            {
                name: 't',
                title: 't',
                x: 'Time',
                widgets: [
                    {
                        type: 'plot',
                        y: ['Temp'],
                        limits: { column: 'Temp', max: 100 }
                    }
                ]
            },
            file,
            files
        );
        assert.ok(cols);
        assert.ok(cols!.includes('Time'));
        assert.ok(cols!.includes('Temp'));
    });

    test('plot projection includes sigmaBounds and referenceLines columns', () => {
        const cols = collectDashboardColumnsToInclude(
            {
                name: 't',
                title: 't',
                x: 'Time',
                widgets: [
                    {
                        type: 'plot',
                        y: ['Temp'],
                        sigmaBounds: { column: 'Pressure', k: 2 },
                        referenceLines: [
                            { column: 'Setpoint', stat: 'mean' },
                            { value: 42, label: 'const' }
                        ]
                    }
                ]
            },
            file,
            files
        );
        assert.ok(cols);
        assert.ok(cols!.includes('Time'));
        assert.ok(cols!.includes('Temp'));
        assert.ok(cols!.includes('Pressure'), 'sigmaBounds.column');
        assert.ok(cols!.includes('Setpoint'), 'referenceLines.column');
    });

    test('plot projection includes annotation col() refs', () => {
        const cols = collectDashboardColumnsToInclude(
            {
                name: 't',
                title: 't',
                x: 'Time',
                widgets: [
                    {
                        type: 'plot',
                        y: ['Temp'],
                        annotations: 'transitions(col("State"))'
                    }
                ]
            },
            file,
            files
        );
        assert.ok(cols);
        assert.ok(cols!.includes('State'));
        assert.ok(cols!.includes('Temp'));
    });

    test('plot projection falls back to full parse for unscannable annotations', () => {
        const cols = collectDashboardColumnsToInclude(
            {
                name: 't',
                title: 't',
                x: 'Time',
                widgets: [
                    {
                        type: 'plot',
                        y: ['Temp'],
                        annotations: 'api.events("custom")'
                    }
                ]
            },
            file,
            files
        );
        assert.strictEqual(cols, undefined);
    });

    test('grid without visibleColumns forces full parse', () => {
        const cols = collectDashboardColumnsToInclude(
            {
                name: 't',
                title: 't',
                widgets: [{ type: 'grid', title: 'All' }]
            },
            file,
            files
        );
        assert.strictEqual(cols, undefined);
    });

    test('grid visibleColumns projects only those columns plus dashboard x', () => {
        const cols = collectDashboardColumnsToInclude(
            {
                name: 't',
                title: 't',
                x: 'Time',
                widgets: [
                    {
                        type: 'grid',
                        userOptions: { visibleColumns: ['Temp', 'State'] }
                    }
                ]
            },
            file,
            files
        );
        assert.ok(cols);
        assert.ok(cols!.includes('Time'));
        assert.ok(cols!.includes('Temp'));
        assert.ok(cols!.includes('State'));
    });
});
