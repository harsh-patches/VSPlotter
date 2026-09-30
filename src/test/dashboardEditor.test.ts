import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    applyLayoutDraftToConfig,
    basenameAnchoredMatch,
    buildGenericDashboardDef,
    collectCheckWidgets,
    collectPlotWidgets,
    dashboardDefForSaveAs,
    dashboardEditorFlags,
    ensureWidgetIds,
    dashboardConfigEntryJson,
    dashboardEntryUnchanged,
    checkEditsLimits,
    compareCheckLabel,
    compareCheckLabelTracks,
    compareCheckValue,
    compareOpLabel,
    parseCompareCheck,
    gateKickerLabel,
    gateToCheckWidgets,
    gateToPlotWidget,
    inferColumnKinds,
    inferDashboardXColumn,
    insertDashboardConfigEntry,
    layoutSaveBlockedReason,
    markSampleJsonDashboardEphemeral,
    invalidMatchReason,
    isDashboardMode,
    layoutDraftFromMessage,
    pruneHostFilledLayoutFields,
    reorderWidgets,
    saveAsPreservesSelectors,
    setWidgetSpan,
    shouldSaveLayoutAs,
    slugifyWidgetId,
    workspaceHasDashboardEntry
} from '../dashboardEditor';
import {
    extractAndResolveHtmlIncludes,
    isValidWidget,
    parseDashboardsWithErrors,
    rollupIncludesCheck,
    rollupScopeError,
    VS_DASHBOARDS_CONFIG_KEY,
    type DashboardDef,
    type DashboardWidget,
    type RollupWidget
} from '../dashboard';

suite('dashboardEditor helpers', () => {
    test('isValidWidget accepts optional id', () => {
        assert.ok(isValidWidget({ type: 'markdown', text: 'hi', id: 'md-intro' }));
        assert.ok(!isValidWidget({ type: 'markdown', text: 'hi', id: 'bad id' }));
        assert.ok(!isValidWidget({ type: 'stat', label: 'x', value: '1', id: '' }));
    });

    test('ensureWidgetIds assigns unique slugs', () => {
        const out = ensureWidgetIds([
            { type: 'stat', label: 'Peak Temp', value: 'max(col("T"))' },
            { type: 'stat', label: 'Peak Temp', value: 'min(col("T"))' },
            { type: 'plot', title: 'Temp', y: ['Temp'], id: 'plot-temp' }
        ]);
        assert.strictEqual(out[2].id, 'plot-temp');
        assert.ok(out[0].id && out[0].id !== out[1].id);
        assert.ok(/^[a-zA-Z0-9._-]+$/.test(out[0].id!));
    });

    test('reorderWidgets and setWidgetSpan', () => {
        const widgets = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
        assert.deepStrictEqual(
            reorderWidgets(widgets, 0, 2).map(w => w.id),
            ['b', 'c', 'a']
        );
        assert.strictEqual(setWidgetSpan({ span: 1 }, 9, 4).span, 4);
        assert.strictEqual(setWidgetSpan({ span: 1 }, 9).span, 2);
        assert.strictEqual(setWidgetSpan({ span: 2.5 }, 2.5, 4).span, 3);
        assert.strictEqual(setWidgetSpan({ span: 4 }, 0, 2).span, 1);
        assert.strictEqual(setWidgetSpan({ type: 'gate', span: 4 }, 1, 4).span, 3);
        assert.strictEqual(setWidgetSpan({ type: 'gate', minSpan: 1, span: 4 }, 1, 4).span, 1);
        assert.strictEqual(setWidgetSpan({ type: 'plot', minSpan: 2, span: 4 }, 1, 4).span, 2);
    });

    test('applyLayoutDraftToConfig writes widgets; include is locked', () => {
        const config = {
            [VS_DASHBOARDS_CONFIG_KEY]: {
                Runs: {
                    widgets: [{ type: 'markdown', text: 'old' }]
                },
                Packed: {
                    include: ['pack'],
                    widgets: [{ type: 'stat', label: 'x', value: '1' }]
                }
            }
        };
        const ok = applyLayoutDraftToConfig(config, 'Runs', {
            widgets: [{ type: 'markdown', text: 'new', id: 'md-1' }]
        });
        assert.ok(ok.ok);
        if (ok.ok) {
            const entry = (ok.config[VS_DASHBOARDS_CONFIG_KEY] as Record<string, { widgets: Array<{ text: string }> }>).Runs;
            assert.strictEqual(entry.widgets[0].text, 'new');
        }
        const locked = applyLayoutDraftToConfig(config, 'Packed', {
            widgets: [{ type: 'markdown', text: 'nope' }]
        });
        assert.ok(!locked.ok);
        const missing = applyLayoutDraftToConfig({}, 'Nope', { widgets: [] });
        assert.ok(!missing.ok);
    });

    test('insertDashboardConfigEntry + basename match for Save as', () => {
        const def: DashboardDef = {
            name: 'tmp',
            ephemeral: true,
            files: ['/abs/run_001.csv'],
            widgets: [{ type: 'markdown', text: 'hi' }]
        };
        const persistable = dashboardDefForSaveAs(def, '/data/run_001.csv');
        assert.strictEqual(persistable.match, '(?:^|[\\\\/])run_001\\.csv$');
        assert.strictEqual(persistable.ephemeral, undefined);
        assert.ok(!persistable.files);
        const inserted = insertDashboardConfigEntry({}, 'Quick stats · run_001.csv', persistable);
        assert.ok(inserted.ok);
        assert.strictEqual(basenameAnchoredMatch('/x/foo.bar.csv'), '(?:^|[\\\\/])foo\\.bar\\.csv$');
        assert.ok(!new RegExp(basenameAnchoredMatch('/data/run_001.csv')).test('/data/myrun_001.csv'));
        assert.strictEqual(persistable.columns, 2);

        const multi = dashboardDefForSaveAs({
            name: 'Runs',
            mode: 'sections',
            match: '.*runs/run_.*\\.csv$',
            glob: 'runs/*.csv',
            files: ['/a/run_001.csv', '/a/run_002.csv'],
            baseline: 'run_001.csv',
            toc: true,
            widgets: [{ type: 'markdown', text: 'hi', span: 6 }]
        }, '/a/run_001.csv');
        assert.ok(saveAsPreservesSelectors(multi));
        assert.strictEqual(multi.match, '.*runs/run_.*\\.csv$');
        assert.strictEqual(multi.glob, 'runs/*.csv');
        assert.deepStrictEqual(multi.files, ['/a/run_001.csv', '/a/run_002.csv']);
        assert.strictEqual(multi.baseline, 'run_001.csv');
        assert.strictEqual(multi.toc, true);
        assert.strictEqual(multi.columns, 2);
        assert.ok(multi.widgets && multi.widgets[0].span === 2);

        const kept = pruneHostFilledLayoutFields(
            { name: 'Runs', widgets: [{ type: 'markdown', text: 'old' }] },
            {
                widgets: [{ type: 'markdown', text: 'new' }],
                layout: 'grid',
                title: 'Runs'
            }
        );
        assert.strictEqual(kept.layout, undefined);
        assert.strictEqual(kept.title, undefined);
        assert.strictEqual(kept.widgets[0] && kept.widgets[0].type === 'markdown' && kept.widgets[0].text, 'new');
        const config = {
            [VS_DASHBOARDS_CONFIG_KEY]: {
                Runs: { widgets: [{ type: 'markdown', text: 'old' }] }
            }
        };
        const before = dashboardConfigEntryJson(config, 'Runs');
        assert.ok(before);
        assert.ok(dashboardEntryUnchanged(before, config, 'Runs'));
        assert.ok(!dashboardEntryUnchanged(before, {
            [VS_DASHBOARDS_CONFIG_KEY]: {
                Runs: { widgets: [{ type: 'markdown', text: 'edited on disk' }] }
            }
        }, 'Runs'));
        const clamped = applyLayoutDraftToConfig(config, 'Runs', {
            widgets: [{ type: 'markdown', text: 'wide', span: 6 }]
        });
        assert.ok(clamped.ok);
        if (clamped.ok) {
            const entry = (clamped.config[VS_DASHBOARDS_CONFIG_KEY] as Record<string, { widgets: Array<{ span?: number }>; layout?: string }>).Runs;
            assert.strictEqual(entry.widgets[0].span, 2);
            assert.strictEqual(entry.layout, undefined);
        }
    });

    test('layout draft keeps title, match, and mode when the user edits them', () => {
        const bare: DashboardDef = { name: 'Runs', widgets: [{ type: 'markdown', text: 'old' }] };
        const filled = pruneHostFilledLayoutFields(bare, {
            widgets: bare.widgets || [],
            title: 'Runs',
            match: '',
            mode: 'per-file',
            layout: 'grid'
        });
        assert.strictEqual(filled.title, undefined);
        assert.strictEqual(filled.match, undefined);
        assert.strictEqual(filled.mode, undefined);

        const edited = pruneHostFilledLayoutFields(
            { name: 'Runs', title: 'Old', match: 'run_.*\\.csv$', mode: 'per-file', widgets: [] },
            {
                widgets: [],
                title: 'New title',
                match: '.*telemetry\\.csv$',
                mode: 'sections'
            }
        );
        assert.strictEqual(edited.title, 'New title');
        assert.strictEqual(edited.match, '.*telemetry\\.csv$');
        assert.strictEqual(edited.mode, 'sections');

        const cleared = pruneHostFilledLayoutFields(
            { name: 'Runs', title: 'Old', match: 'run_.*\\.csv$', mode: 'aggregate', widgets: [] },
            { widgets: [], title: '   ', match: '', mode: 'per-file' }
        );
        assert.strictEqual(cleared.title, '');
        assert.strictEqual(cleared.match, null);
        assert.strictEqual(cleared.mode, 'per-file');

        const omittedCols = pruneHostFilledLayoutFields(bare, { widgets: bare.widgets || [] });
        assert.strictEqual(omittedCols.columns, undefined);
        const setCols = pruneHostFilledLayoutFields(bare, { widgets: bare.widgets || [], columns: 3 });
        assert.strictEqual(setCols.columns, 3);
        const sameCols = pruneHostFilledLayoutFields(
            { name: 'Runs', columns: 4, widgets: [] },
            { widgets: [], columns: 4 }
        );
        assert.strictEqual(sameCols.columns, undefined);
        const changedCols = pruneHostFilledLayoutFields(
            { name: 'Runs', columns: 4, widgets: [] },
            { widgets: [], columns: 2 }
        );
        assert.strictEqual(changedCols.columns, 2);
        const wideConfig = {
            [VS_DASHBOARDS_CONFIG_KEY]: {
                Runs: { widgets: [{ type: 'markdown', text: 'old' }] }
            }
        };
        const widened = applyLayoutDraftToConfig(wideConfig, 'Runs', {
            widgets: [{ type: 'markdown', text: 'wide', span: 3 }],
            columns: 4
        });
        assert.ok(widened.ok);
        if (widened.ok) {
            const entry = (widened.config[VS_DASHBOARDS_CONFIG_KEY] as Record<string, {
                columns?: number;
                widgets: Array<{ span?: number }>;
            }>).Runs;
            assert.strictEqual(entry.columns, 4);
            assert.strictEqual(entry.widgets[0].span, 3);
        }

        const parsed = layoutDraftFromMessage({
            widgets: [{ type: 'markdown', text: 'hi' }],
            title: 'Gate',
            match: '  .*\\.csv$  ',
            mode: 'composite',
            columns: 3
        });
        assert.ok(parsed.draft);
        assert.strictEqual(parsed.draft && parsed.draft.match, '.*\\.csv$');
        assert.strictEqual(parsed.draft && parsed.draft.mode, 'composite');
        assert.strictEqual(parsed.draft && parsed.draft.columns, 3);
        assert.ok(isDashboardMode('both'));
        assert.ok(!isDashboardMode('overlay'));
        const bad = layoutDraftFromMessage({
            widgets: [{ type: 'markdown', text: 'hi' }],
            match: '(',
            mode: 'nope'
        });
        assert.ok(!bad.draft);
        assert.match(bad.error || '', /regular expression/);
        assert.match(invalidMatchReason('(') || '', /regular expression/);

        const config = {
            [VS_DASHBOARDS_CONFIG_KEY]: {
                Runs: {
                    title: 'Old',
                    match: 'run_.*\\.csv$',
                    mode: 'per-file',
                    widgets: [{ type: 'markdown', text: 'old' }]
                }
            }
        };
        const saved = applyLayoutDraftToConfig(config, 'Runs', {
            widgets: [{ type: 'markdown', text: 'old' }],
            title: 'New title',
            match: '.*telemetry\\.csv$',
            mode: 'aggregate'
        });
        assert.ok(saved.ok);
        if (saved.ok) {
            const entry = (saved.config[VS_DASHBOARDS_CONFIG_KEY] as Record<string, {
                title?: string;
                match?: string;
                mode?: string;
            }>).Runs;
            assert.strictEqual(entry.title, 'New title');
            assert.strictEqual(entry.match, '.*telemetry\\.csv$');
            assert.strictEqual(entry.mode, 'aggregate');
        }
        const removed = applyLayoutDraftToConfig(config, 'Runs', {
            widgets: [{ type: 'markdown', text: 'old' }],
            title: '',
            match: null
        });
        assert.ok(removed.ok);
        if (removed.ok) {
            const entry = (removed.config[VS_DASHBOARDS_CONFIG_KEY] as Record<string, Record<string, unknown>>).Runs;
            assert.strictEqual(entry.title, undefined);
            assert.strictEqual(entry.match, undefined);
            assert.strictEqual(entry.mode, 'per-file');
        }
        const invalid = applyLayoutDraftToConfig(config, 'Runs', {
            widgets: [{ type: 'markdown', text: 'old' }],
            match: '('
        });
        assert.ok(!invalid.ok);

        const starter = dashboardDefForSaveAs({
            name: 'Quick',
            ephemeral: true,
            mode: 'sections',
            files: ['/data/run_001.csv'],
            widgets: [{ type: 'markdown', text: 'hi' }]
        }, '/data/run_001.csv');
        assert.strictEqual(saveAsPreservesSelectors({
            name: 'Quick',
            mode: 'sections',
            files: ['/data/run_001.csv'],
            widgets: []
        }), false);
        assert.strictEqual(starter.mode, 'sections');
        assert.strictEqual(starter.match, basenameAnchoredMatch('/data/run_001.csv'));
        assert.strictEqual(starter.files, undefined);

        const custom = dashboardDefForSaveAs({
            name: 'Quick',
            mode: 'per-file',
            match: '.*telemetry\\.csv$',
            files: ['/tmp/telemetry.csv'],
            widgets: [{ type: 'markdown', text: 'hi' }]
        }, '/tmp/telemetry.csv');
        assert.strictEqual(custom.match, '.*telemetry\\.csv$');
        assert.strictEqual(custom.files, undefined);

        assert.strictEqual(saveAsPreservesSelectors({
            name: 'Runs',
            mode: 'sections',
            match: '.*runs/run_.*\\.csv$',
            widgets: []
        }), true);
    });

    test('dashboardEditorFlags: JSON on, include/html off', () => {
        assert.deepStrictEqual(
            dashboardEditorFlags({ name: 'A', widgets: [{ type: 'markdown', text: 'x' }] }),
            { enabled: true, includeLocked: false, ephemeral: false }
        );
        assert.deepStrictEqual(
            dashboardEditorFlags({
                name: 'B',
                include: ['pack'],
                widgets: [{ type: 'markdown', text: 'x' }]
            }),
            { enabled: false, includeLocked: true, ephemeral: false }
        );
        assert.strictEqual(
            dashboardEditorFlags({ name: 'H', html: 'a.html' }).enabled,
            false
        );
        assert.ok(dashboardEditorFlags({
            name: 'G',
            ephemeral: true,
            widgets: [{ type: 'markdown', text: 'x' }]
        }).ephemeral);
        assert.ok(!workspaceHasDashboardEntry({}, 'Signal Summary'));
        assert.ok(workspaceHasDashboardEntry({
            [VS_DASHBOARDS_CONFIG_KEY]: { 'Signal Summary': { widgets: [] } }
        }, 'Signal Summary'));
        assert.strictEqual(markSampleJsonDashboardEphemeral({
            name: 'Signal Summary',
            widgets: [{ type: 'markdown', text: 'x' }]
        }).ephemeral, true);
        assert.strictEqual(markSampleJsonDashboardEphemeral({
            name: 'HTML',
            html: 'a.html'
        }).ephemeral, undefined);
        assert.strictEqual(markSampleJsonDashboardEphemeral({
            name: 'Packed',
            include: ['pack'],
            widgets: [{ type: 'markdown', text: 'x' }]
        }).ephemeral, undefined);
        assert.strictEqual(markSampleJsonDashboardEphemeral({
            name: 'Hooked',
            hook: 'hooks/demo.js'
        }).ephemeral, undefined);
        assert.strictEqual(layoutSaveBlockedReason({
            name: 'Packed',
            include: ['pack'],
            widgets: [{ type: 'markdown', text: 'x' }]
        }), 'Included packs are read-only in this version.');
        assert.ok(layoutSaveBlockedReason({ name: 'HTML', html: 'a.html' }));
        assert.ok(layoutSaveBlockedReason({ name: 'Hooked', hook: 'a.js' }));
        assert.strictEqual(layoutSaveBlockedReason({
            name: 'JSON',
            widgets: [{ type: 'markdown', text: 'x' }]
        }), undefined);
        const bare: DashboardDef = { name: 'JSON', widgets: [{ type: 'markdown', text: 'x' }] };
        assert.strictEqual(shouldSaveLayoutAs({ ...bare, ephemeral: true }, {}), true);
        assert.strictEqual(shouldSaveLayoutAs(bare, {}), true);
        assert.strictEqual(shouldSaveLayoutAs(bare, {
            [VS_DASHBOARDS_CONFIG_KEY]: { JSON: { widgets: [] } }
        }), false);
    });

    test('inferDashboardXColumn and generic defs', () => {
        assert.strictEqual(inferDashboardXColumn(['<Row>', 'Temp', 'Time']), 'Time');
        assert.strictEqual(inferDashboardXColumn(['A', 'B']), undefined);
        const kinds = inferColumnKinds({
            headers: ['<Row>', 'Temp', 'State'],
            rows: [
                { Temp: 1, State: 'IDLE' },
                { Temp: 2, State: 'RUN' },
                { Temp: 3, State: 'RUN' }
            ]
        });
        assert.ok(kinds.numericColumns.includes('Temp'));
        assert.ok(kinds.categoricalColumns.includes('State'));

        const stats = buildGenericDashboardDef({
            kind: 'stats',
            filePath: '/ws/data/run_001.csv',
            headers: ['<Row>', 'Time', 'Temp', 'Pressure'],
            numericColumns: ['Temp', 'Pressure'],
            categoricalColumns: []
        });
        assert.strictEqual(stats.ephemeral, true);
        assert.strictEqual(stats.fileExplorer, false);
        assert.ok(stats.widgets && stats.widgets.some(w => w.type === 'kpis'));
        assert.ok(stats.widgets!.every(w => isValidWidget(w)));
        const many = buildGenericDashboardDef({
            kind: 'stats',
            filePath: '/ws/wide.csv',
            headers: ['Time', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'],
            numericColumns: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'],
            categoricalColumns: []
        });
        const band = many.widgets!.find(w => w.type === 'kpis');
        assert.ok(band && band.type === 'kpis');
        assert.ok(band.items.length <= 8);
        assert.ok(isValidWidget(band));

        const numeric = buildGenericDashboardDef({
            kind: 'numeric',
            filePath: '/ws/a.csv',
            headers: ['Time', 'Temp'],
            numericColumns: ['Temp'],
            categoricalColumns: []
        });
        assert.ok(numeric.widgets!.some(w => w.type === 'plot'));
        assert.ok(numeric.widgets!.some(w => w.type === 'verdict'));

        const cats = buildGenericDashboardDef({
            kind: 'categories',
            filePath: '/ws/a.csv',
            headers: ['Time', 'State', "O'Brien"],
            numericColumns: [],
            categoricalColumns: ['State', "O'Brien"]
        });
        const events = cats.widgets!.find(w => w.type === 'events');
        assert.ok(events && events.type === 'events');
        assert.ok(events.value.includes("col('State')"));
        assert.ok(!JSON.stringify(cats.widgets).includes("O'Brien"));
    });

    test('gate / verdict / kpis validation and flattening', () => {
        assert.ok(isValidWidget({
            type: 'gate',
            title: 'Peak temp',
            y: ['Temp'],
            limits: { column: 'Temp', max: 125, warnMax: 120 }
        }));
        assert.ok(!isValidWidget({ type: 'gate', title: 'x' }));
        assert.ok(isValidWidget({ type: 'verdict', span: 4, minSpan: 3, title: 'Overall' }));
        assert.ok(isValidWidget({ type: 'markdown', text: 'x', span: 6 }));
        assert.ok(isValidWidget({ type: 'markdown', text: 'x', span: 2.5 }));
        assert.ok(isValidWidget({ type: 'markdown', text: 'x', minSpan: 0 }));
        assert.ok(!isValidWidget({ type: 'markdown', text: 'x', span: Number.POSITIVE_INFINITY }));
        assert.ok(isValidWidget({
            type: 'kpis',
            items: [
                { type: 'stat', label: 'Peak', value: "max(col('Temp'))" },
                { type: 'check', label: 'ok', limits: { column: 'Temp', max: 125 } }
            ]
        }));
        assert.ok(!isValidWidget({ type: 'kpis', items: [] }));

        const gate = {
            type: 'gate' as const,
            id: 'gate-temp',
            y: ['Temp'],
            limits: { column: 'Temp', max: 125 },
            checks: [{ type: 'check' as const, label: 'extra', value: 'true' }]
        };
        assert.strictEqual(gateToPlotWidget(gate).type, 'plot');
        assert.strictEqual(gateToCheckWidgets(gate).length, 2);
        assert.strictEqual(gateKickerLabel({
            type: 'gate',
            limits: { column: 'Temp', max: 125, warnMax: 120 }
        }), 'Warn band');
        assert.strictEqual(gateKickerLabel({
            type: 'gate',
            limits: { column: 'Temp', max: 125 }
        }), 'Max-only');
        assert.strictEqual(gateKickerLabel({
            type: 'gate',
            limits: { column: 'Temp', min: 0 }
        }), 'Min-only');
        assert.strictEqual(gateKickerLabel({
            type: 'gate',
            limits: { column: 'Temp', min: 0, max: 125 }
        }), 'Min + max band');
        assert.strictEqual(gateKickerLabel({
            type: 'gate',
            limits: { column: 'Temp', max: 125 },
            sigmaBounds: { column: 'Temp', k: 2 }
        }), 'Limits + sigma');
        assert.strictEqual(gateKickerLabel({
            type: 'gate',
            timing: { column: 'State', sequence: ['WARMUP', 'RUN'] }
        }), 'State sequence');
        assert.strictEqual(gateKickerLabel({
            type: 'gate',
            timing: { column: 'State', hold: 'RUN', holdMin: 10 }
        }), 'Timing');
        assert.strictEqual(gateKickerLabel({
            type: 'gate',
            value: 'true'
        }), 'Expression');
        assert.strictEqual(gateKickerLabel({
            type: 'gate',
            checks: [{ type: 'check', label: 'extra', value: 'true' }]
        }), 'Gate');
        assert.strictEqual(checkEditsLimits({
            type: 'check', limits: { column: 'Temp', max: 125 }
        }), true);
        assert.strictEqual(checkEditsLimits({ type: 'check' }), true);
        assert.strictEqual(checkEditsLimits({
            type: 'check',
            value: "data.rowCount > 0 && countWhere(col('State'), v => v === 'PASS') === data.rowCount"
        }), false);
        assert.strictEqual(checkEditsLimits({
            type: 'check',
            value: "col('State')[data.rowCount - 1] === 'COOLDOWN'"
        }), false);
        assert.strictEqual(checkEditsLimits({
            type: 'check',
            value: "crossings(col('Temp'), 100).length <= 3"
        }), false);
        assert.strictEqual(checkEditsLimits({
            type: 'check',
            timing: { column: 'State', enter: 'RUN', within: 50 }
        }), false);
        assert.strictEqual(checkEditsLimits({
            type: 'check',
            when: { window: { column: 'State', equals: 'RUN' }, measure: { column: 'Temp', agg: 'max', max: 125 } }
        }), false);
        assert.strictEqual(checkEditsLimits({
            type: 'check', value: 'true', limits: { column: 'Temp', max: 1 }
        }), true);
        assert.strictEqual(checkEditsLimits({ type: 'plot' }), false);
        assert.strictEqual(compareOpLabel('>='), '>=');
        assert.strictEqual(compareOpLabel('nope'), '==');
        assert.deepStrictEqual(
            compareCheckValue("col('State')", "'PASS'", '==', false),
            {
                value: "data.rowCount > 0 && countWhere(col('State'), v => v === 'PASS') === data.rowCount",
                detail: "countWhere(col('State'), v => v === 'PASS') + '/' + data.rowCount"
            }
        );
        assert.deepStrictEqual(
            compareCheckValue("col('State')", "'FAIL'", '!=', false),
            {
                value: "data.rowCount > 0 && countWhere(col('State'), v => v !== 'FAIL') === data.rowCount",
                detail: "countWhere(col('State'), v => v !== 'FAIL') + '/' + data.rowCount"
            }
        );
        assert.deepStrictEqual(
            compareCheckValue("col('Temp')", '100', '>', true),
            {
                value: "col('Temp')[data.rowCount - 1] > 100",
                detail: "col('Temp')[data.rowCount - 1]"
            }
        );
        assert.deepStrictEqual(
            compareCheckValue("col('Temp')", '0', '<', false),
            {
                value: "data.rowCount > 0 && countWhere(col('Temp'), v => v < 0) === data.rowCount",
                detail: "countWhere(col('Temp'), v => v < 0) + '/' + data.rowCount"
            }
        );
        assert.deepStrictEqual(
            compareCheckValue("col('Temp')", '1', '<=', true),
            {
                value: "col('Temp')[data.rowCount - 1] <= 1",
                detail: "col('Temp')[data.rowCount - 1]"
            }
        );
        assert.deepStrictEqual(
            compareCheckValue("col('Temp')", '2', '>=', false),
            {
                value: "data.rowCount > 0 && countWhere(col('Temp'), v => v >= 2) === data.rowCount",
                detail: "countWhere(col('Temp'), v => v >= 2) + '/' + data.rowCount"
            }
        );
        assert.deepStrictEqual(
            compareCheckValue("col('State')", "'PASS'", "'); alert(1); //", false),
            compareCheckValue("col('State')", "'PASS'", '==', false)
        );
        assert.deepStrictEqual(
            parseCompareCheck(compareCheckValue("col('State')", "'PASS'", '!=', false).value),
            { column: 'State', op: '!=', literal: 'PASS', numericLiteral: false, latest: false }
        );
        assert.deepStrictEqual(
            parseCompareCheck(compareCheckValue("col('Temp')", '3', '>=', true).value),
            { column: 'Temp', op: '>=', literal: '3', numericLiteral: true, latest: true }
        );
        assert.deepStrictEqual(
            parseCompareCheck(compareCheckValue("col('a\\'b')", "'x'", '==', true).value),
            { column: "a'b", op: '==', literal: 'x', numericLiteral: false, latest: true }
        );
        assert.strictEqual(parseCompareCheck("max(col('Temp')) <= 1"), null);
        assert.strictEqual(compareCheckLabel('Temp', '>', 100, true), 'Temp latest > 100');
        assert.strictEqual(compareCheckLabelTracks('State all = PASS', 'State', '==', 'PASS', false), true);
        assert.strictEqual(compareCheckLabelTracks('State all == PASS', 'State', '==', 'PASS', false), true);
        assert.strictEqual(compareCheckLabelTracks('Custom', 'State', '==', 'PASS', false), false);
        const flat = collectCheckWidgets([
            gate,
            {
                type: 'kpis',
                items: [{ type: 'check', label: 'kpi', limits: { column: 'P', max: 3 } }]
            }
        ]);
        assert.strictEqual(flat.length, 3);
        assert.strictEqual(collectPlotWidgets([gate, { type: 'plot', y: ['A'] }]).length, 2);
        assert.ok(slugifyWidgetId('Peak Temp!!').startsWith('peak-temp'));
        assert.ok(path.basename('/x/y.csv') === 'y.csv');
    });

    test('rollup shape and id-list scope', () => {
        assert.ok(isValidWidget({ type: 'rollup', title: 'Thermal', widgets: ['gate-temp'] }));
        assert.ok(isValidWidget({ type: 'rollup', title: 'Section' }));
        assert.ok(!isValidWidget({ type: 'rollup', widgets: [] }));
        assert.ok(!isValidWidget({ type: 'rollup', widgets: ['gate-temp', 'gate-temp'] }));
        assert.ok(!isValidWidget({ type: 'rollup', widgets: ['bad id'] }));
        assert.ok(!isValidWidget({ type: 'rollup', source: 'run.csv', widgets: ['gate-temp'] }));

        const check = { type: 'check' as const, id: 'peak', label: 'Peak', value: '1' };
        const gate = {
            type: 'gate' as const,
            id: 'gate-temp',
            title: 'Temp',
            limits: { column: 'Temp', max: 125 }
        };
        const kpis = {
            type: 'kpis' as const,
            id: 'kpis-run',
            items: [{ type: 'check' as const, label: 'Peak', limits: { column: 'Temp', max: 125 } }]
        };
        const statsOnly = {
            type: 'kpis' as const,
            id: 'stats',
            items: [{ type: 'stat' as const, label: 'Peak', value: '1' }]
        };
        assert.strictEqual(rollupScopeError([
            check, gate, kpis,
            { type: 'rollup', title: 'Thermal', widgets: ['gate-temp', 'kpis-run'] }
        ]), null);
        assert.match(
            rollupScopeError([{ type: 'rollup', title: 'Nope' }]) || '',
            /bare rollup must live inside an include/
        );
        assert.match(
            rollupScopeError([check, { type: 'rollup', widgets: ['missing'] }]) || '',
            /unknown id "missing"/
        );
        assert.match(
            rollupScopeError([
                check,
                { type: 'check', id: 'peak', label: 'Other', value: '1' },
                { type: 'rollup', widgets: ['peak'] }
            ]) || '',
            /more than one widget/
        );
        assert.match(
            rollupScopeError([
                { type: 'plot', id: 'plot-temp', y: ['Temp'] },
                { type: 'rollup', widgets: ['plot-temp'] }
            ]) || '',
            /must be a check, gate, or kpis/
        );
        assert.match(
            rollupScopeError([
                { type: 'stat', id: 'stat-peak', label: 'Peak', value: '1' },
                { type: 'rollup', widgets: ['stat-peak'] }
            ]) || '',
            /must be a check, gate, or kpis/
        );
        assert.match(
            rollupScopeError([
                { type: 'verdict', id: 'verdict-run', title: 'Overall' },
                { type: 'rollup', widgets: ['verdict-run'] }
            ]) || '',
            /must be a check, gate, or kpis/
        );
        assert.match(
            rollupScopeError([statsOnly, { type: 'rollup', widgets: ['stats'] }]) || '',
            /must be a check, gate, or kpis/
        );
        const saved = applyLayoutDraftToConfig(
            { [VS_DASHBOARDS_CONFIG_KEY]: { Runs: { widgets: [] } } },
            'Runs',
            { widgets: [{ type: 'rollup', title: 'Nope' }] }
        );
        assert.strictEqual(saved.ok, false);
    });
});

suite('dashboard rollup include scope', () => {
    test('bare rollup counts its include and nested includes', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsplotter-rollup-'));
        fs.writeFileSync(path.join(dir, 'inner.json'), JSON.stringify({
            widgets: [{ type: 'check', id: 'inner-check', label: 'Inner', value: '1' }]
        }));
        fs.writeFileSync(path.join(dir, 'outer.json'), JSON.stringify({
            include: ['inner.json'],
            widgets: [
                { type: 'rollup', title: 'Outer' },
                { type: 'check', id: 'outer-check', label: 'Outer', value: '1' }
            ]
        }));
        const { dashboards, errors } = parseDashboardsWithErrors({
            Parent: {
                include: ['outer.json'],
                widgets: [{ type: 'check', id: 'parent-check', label: 'Parent', value: '1' }]
            }
        }, undefined, { searchRoots: [dir] });
        assert.deepStrictEqual(errors, []);
        const widgets = dashboards[0].widgets || [];
        const rollup = widgets.find(w => w.type === 'rollup') as RollupWidget;
        assert.ok(rollup);
        assert.strictEqual(rollup.includeScope && rollup.includeScope.origin, 'outer.json');
        const byId = (id: string) => widgets.find(w => w.id === id) as DashboardWidget & {
            includeScope?: { origin: string; ancestors: string[] };
        };
        const inner = byId('inner-check');
        const outer = byId('outer-check');
        const parent = byId('parent-check');
        assert.ok(rollupIncludesCheck(rollup, {
            ownerId: inner.id,
            includeOrigin: inner.includeScope && inner.includeScope.origin,
            includeAncestors: inner.includeScope && inner.includeScope.ancestors
        }));
        assert.ok(rollupIncludesCheck(rollup, {
            ownerId: outer.id,
            includeOrigin: outer.includeScope && outer.includeScope.origin,
            includeAncestors: outer.includeScope && outer.includeScope.ancestors
        }));
        assert.strictEqual(rollupIncludesCheck(rollup, {
            ownerId: parent.id,
            includeOrigin: parent.includeScope && parent.includeScope.origin,
            includeAncestors: parent.includeScope && parent.includeScope.ancestors
        }), false);
        const flat = parseDashboardsWithErrors({
            Flat: { widgets: [{ type: 'rollup', title: 'Nope' }] }
        });
        assert.ok(flat.errors.some(e => /bare rollup/.test(e.reason)));
    });

    test('vsp-include rollup prepends a section card and rejects a bare pack rollup', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsplotter-rollup-html-'));
        fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({
            widgets: [{ type: 'check', id: 'pack-check', label: 'Pack', value: '1' }]
        }));
        const ok = extractAndResolveHtmlIncludes(
            '<vsp-include src="pack.json" rollup="Thermal"></vsp-include>',
            new Map(),
            [dir]
        );
        assert.deepStrictEqual(ok.errors, []);
        const slot = Object.keys(ok.htmlIncludes)[0];
        const widgets = ok.htmlIncludes[slot];
        assert.strictEqual(widgets[0].type, 'rollup');
        assert.strictEqual((widgets[0] as RollupWidget).title, 'Thermal');
        assert.strictEqual((widgets[0] as RollupWidget).includeScope && (widgets[0] as RollupWidget).includeScope!.origin, 'pack.json');
        assert.strictEqual(widgets[1].id, 'pack-check');

        fs.writeFileSync(path.join(dir, 'bare.json'), JSON.stringify({
            widgets: [
                { type: 'rollup', title: 'Pack' },
                { type: 'check', id: 'bare-check', label: 'Bare', value: '1' }
            ]
        }));
        const conflict = extractAndResolveHtmlIncludes(
            '<vsp-include src="bare.json" rollup></vsp-include>',
            new Map(),
            [dir]
        );
        assert.ok(conflict.errors.some(e => /conflicts with a bare rollup/.test(e)));
    });
});
