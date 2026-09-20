import * as assert from 'assert';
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
    gateKickerLabel,
    gateToCheckWidgets,
    gateToPlotWidget,
    inferColumnKinds,
    inferDashboardXColumn,
    insertDashboardConfigEntry,
    markSampleJsonDashboardEphemeral,
    reorderWidgets,
    setWidgetSpan,
    slugifyWidgetId,
    workspaceHasDashboardEntry
} from '../dashboardEditor';
import { isValidWidget, VS_DASHBOARDS_CONFIG_KEY, type DashboardDef } from '../dashboard';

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
        assert.strictEqual(persistable.match, 'run_001\\.csv$');
        assert.strictEqual(persistable.ephemeral, undefined);
        assert.ok(!persistable.files);
        const inserted = insertDashboardConfigEntry({}, 'Quick stats · run_001.csv', persistable);
        assert.ok(inserted.ok);
        assert.strictEqual(basenameAnchoredMatch('/x/foo.bar.csv'), 'foo\\.bar\\.csv$');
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
        assert.ok(!isValidWidget({ type: 'markdown', text: 'x', minSpan: 0 }));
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
});
