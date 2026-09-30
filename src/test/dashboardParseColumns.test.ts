import * as assert from 'assert';
import {
    collectDashboardColumnsToInclude,
    extractColRefsFromExpr
} from '../dashboardParseColumns';
import type { DashboardDef } from '../dashboard';

suite('dashboardParseColumns', () => {
    test('extractColRefsFromExpr finds col() names', () => {
        assert.deepStrictEqual(
            extractColRefsFromExpr('max(col("Temp")) + mean(col(\'Pressure\'))'),
            ['Temp', 'Pressure']
        );
        assert.deepStrictEqual(extractColRefsFromExpr('42'), []);
    });

    test('plot-only dashboard projects x/y columns', () => {
        const def: DashboardDef = {
            name: 'PlotOnly',
            mode: 'per-file',
            x: 'Time',
            widgets: [
                { type: 'plot', x: 'Time', y: ['Temp', 'Pressure'] }
            ]
        };
        const files = ['/data/run.csv'];
        const cols = collectDashboardColumnsToInclude(def, files[0], files);
        assert.ok(cols);
        assert.ok(cols!.includes('Time'));
        assert.ok(cols!.includes('Temp'));
        assert.ok(cols!.includes('Pressure'));
        assert.strictEqual(cols!.includes('Unused'), false);
    });

    test('grid without visibleColumns forces full parse', () => {
        const def: DashboardDef = {
            name: 'WithGrid',
            mode: 'per-file',
            x: 'Time',
            widgets: [
                { type: 'plot', x: 'Time', y: ['Temp'] },
                { type: 'grid', title: 'All' }
            ]
        };
        const files = ['/data/run.csv'];
        assert.strictEqual(
            collectDashboardColumnsToInclude(def, files[0], files),
            undefined
        );
    });

    test('grid with visibleColumns unions with plot columns', () => {
        const def: DashboardDef = {
            name: 'SlimGrid',
            mode: 'per-file',
            x: 'Time',
            widgets: [
                { type: 'plot', x: 'Time', y: ['Temp'] },
                {
                    type: 'grid',
                    userOptions: { visibleColumns: ['Time', 'Status'] }
                }
            ]
        };
        const files = ['/data/run.csv'];
        const cols = collectDashboardColumnsToInclude(def, files[0], files);
        assert.ok(cols);
        assert.ok(cols!.includes('Temp'));
        assert.ok(cols!.includes('Status'));
        assert.ok(cols!.includes('Time'));
    });

    test('html dashboard skips projection', () => {
        const def: DashboardDef = {
            name: 'Html',
            html: 'report.html',
            widgets: [{ type: 'plot', x: 'Time', y: ['Temp'] }]
        };
        assert.strictEqual(
            collectDashboardColumnsToInclude(def, '/a.csv', ['/a.csv']),
            undefined
        );
    });

    test('gate widget projects y and limits columns', () => {
        const def: DashboardDef = {
            name: 'Gate',
            mode: 'per-file',
            x: 'Time',
            widgets: [
                {
                    type: 'gate',
                    title: 'Peak temp',
                    y: ['Temp'],
                    limits: { column: 'Temp', max: 125 }
                }
            ]
        };
        const cols = collectDashboardColumnsToInclude(def, '/data/run.csv', ['/data/run.csv']);
        assert.ok(cols);
        assert.ok(cols!.includes('Time'));
        assert.ok(cols!.includes('Temp'));
    });

    test('plot and gate rangeFrom columns are included in the parse plan', () => {
        const def: DashboardDef = {
            name: 'Window',
            mode: 'per-file',
            x: 'Time',
            widgets: [
                {
                    type: 'plot',
                    x: 'Time',
                    y: ['Temp'],
                    opts: {
                        scales: {
                            x: {
                                rangeFrom: {
                                    when: { column: 'State', op: 'eq', value: 'RUN' }
                                }
                            }
                        }
                    }
                },
                {
                    type: 'gate',
                    title: 'Peak',
                    y: ['Pressure'],
                    opts: {
                        scales: {
                            numeric: { rangeFrom: { column: 'Pressure' } }
                        }
                    }
                }
            ]
        };
        const cols = collectDashboardColumnsToInclude(def, '/data/run.csv', ['/data/run.csv']);
        assert.ok(cols);
        assert.ok(cols!.includes('State'));
        assert.ok(cols!.includes('Pressure'));
        assert.ok(cols!.includes('Time'));
    });
});
