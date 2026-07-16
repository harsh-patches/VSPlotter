import * as assert from 'assert';
import {
    isValidWidget,
    isValidDashboard,
    parseDashboards,
    hasDashboardsSection,
    buildTemplateVars,
    interpolateTemplate,
    VS_DASHBOARDS_CONFIG_KEY
} from '../dashboard';

suite('dashboard: widget validation', () => {
    test('accepts each widget type', () => {
        assert.ok(isValidWidget({ type: 'markdown', text: 'hi' }));
        assert.ok(isValidWidget({ type: 'stat', label: 'Peak', value: 'max(col("T"))' }));
        assert.ok(isValidWidget({ type: 'events', title: 'x', value: 'transitions(col("S"))' }));
        assert.ok(isValidWidget({ type: 'plot', x: 'T', y: ['A'] }));
        assert.ok(isValidWidget({ type: 'grid', userOptions: {} }));
        assert.ok(isValidWidget({
            type: 'grid',
            gridOptions: { pagination: true, paginationPageSize: 10 },
            userOptions: { visibleColumns: ['A'] }
        }));
        assert.ok(isValidWidget({ type: 'check', label: 'Peak', value: 'max(col("T")) < 100' }));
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
        assert.ok(!isValidWidget({ type: 'stat', label: 'Peak', value: '1', source: 5 } as unknown));
        assert.ok(!isValidWidget(null));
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
    });

    test('rejects empty or malformed definitions', () => {
        assert.ok(!isValidDashboard({}));
        assert.ok(!isValidDashboard({ mode: 'bogus', widgets: [] }));
        assert.ok(!isValidDashboard({ widgets: [{ type: 'stat', label: 'x' }] }));
        assert.ok(!isValidDashboard({ html: 5 }));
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
