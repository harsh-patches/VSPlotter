import * as assert from 'assert';
import {
    OpenPanelRegistry,
    normalizePanelFilePath,
    type RegisteredChart,
    type ChartPanelState
} from '../panelRegistry';
import { PlotSettings, UserSettings } from '../vsplotter';
import * as vscode from 'vscode';

suite('OpenPanelRegistry', () => {
    test('normalizePanelFilePath resolves consistently', () => {
        const a = normalizePanelFilePath('/tmp/foo.csv');
        const b = normalizePanelFilePath('/tmp/foo.csv');
        assert.strictEqual(a, b);
    });

    test('chartSourceFiles for overlay includes all paths', () => {
        const registry = new OpenPanelRegistry();
        const panel = { active: false } as vscode.WebviewPanel;
        const settings = PlotSettings.fromJSON({
            x: 'Date',
            y: ['Close'],
            overlayFiles: ['/a/data.csv', '/b/data.csv']
        });
        const state: ChartPanelState = {
            plotInfo: {
                data: [[0], [1]],
                opts: { width: 100, height: 100, series: [{}] },
                settings
            },
            filePath: '/a/data.csv',
            dataSource: 'file'
        };
        const entry: RegisteredChart = { panel, state, userSettings: new UserSettings() };
        const files = registry.chartSourceFiles(entry);
        assert.strictEqual(files.length, 2);
    });

    test('isChartLiveRefreshEnabled respects workspace and per-panel override', () => {
        const registry = new OpenPanelRegistry();
        const panel = { active: false } as vscode.WebviewPanel;
        const settings = new PlotSettings('Date', ['Close']);
        const state: ChartPanelState = {
            plotInfo: {
                data: [[0], [1]],
                opts: { width: 100, height: 100, series: [{}] },
                settings
            },
            filePath: '/tmp/test.csv',
            dataSource: 'file'
        };
        const entry: RegisteredChart = { panel, state, userSettings: new UserSettings() };
        assert.strictEqual(registry.isChartLiveRefreshEnabled(entry, false), false);
        assert.strictEqual(
            registry.isChartLiveRefreshEnabled({ ...entry, state: { ...state, liveRefreshEnabled: true } }, false),
            true
        );
        assert.strictEqual(
            registry.isChartLiveRefreshEnabled({ ...entry, state: { ...state, liveRefreshEnabled: false } }, true),
            false
        );
        assert.strictEqual(registry.isChartLiveRefreshEnabled(entry, true), true);
    });

    test('isChartLiveRefreshEnabled is false for grid-linked charts (they refresh via grid reload)', () => {
        const registry = new OpenPanelRegistry();
        const panel = { active: false } as vscode.WebviewPanel;
        const settings = new PlotSettings('Date', ['Close']);
        const state: ChartPanelState = {
            plotInfo: {
                data: [[0], [1]],
                opts: { width: 100, height: 100, series: [{}] },
                settings
            },
            filePath: '/tmp/test.csv',
            dataSource: 'grid',
            linkedGridPanel: { active: false } as vscode.WebviewPanel
        };
        const entry: RegisteredChart = { panel, state, userSettings: new UserSettings() };
        assert.strictEqual(registry.isChartLiveRefreshEnabled(entry, true), false);
        assert.strictEqual(
            registry.isChartLiveRefreshEnabled({ ...entry, state: { ...state, liveRefreshEnabled: true } }, true),
            false
        );
        assert.strictEqual(
            registry.isChartLiveRefreshEnabled({ ...entry, state: { ...state, liveRefreshEnabled: true } }, false),
            true
        );
    });

    test('isGridLinkedChartLiveRefreshEnabled follows workspace and per-panel override', () => {
        const registry = new OpenPanelRegistry();
        const panel = { active: false } as vscode.WebviewPanel;
        const settings = new PlotSettings('Date', ['Close']);
        const state: ChartPanelState = {
            plotInfo: {
                data: [[0], [1]],
                opts: { width: 100, height: 100, series: [{}] },
                settings
            },
            filePath: '/tmp/test.csv',
            dataSource: 'grid',
            linkedGridPanel: { active: false } as vscode.WebviewPanel
        };
        const entry: RegisteredChart = { panel, state, userSettings: new UserSettings() };
        assert.strictEqual(registry.isGridLinkedChartLiveRefreshEnabled(entry, true), true);
        assert.strictEqual(registry.isGridLinkedChartLiveRefreshEnabled(entry, false), false);
        assert.strictEqual(
            registry.isGridLinkedChartLiveRefreshEnabled(
                { ...entry, state: { ...state, liveRefreshEnabled: true } },
                false
            ),
            true
        );
        assert.strictEqual(
            registry.isGridLinkedChartLiveRefreshEnabled(
                { ...entry, state: { ...state, liveRefreshEnabled: false } },
                true
            ),
            false
        );
        assert.strictEqual(
            registry.isGridLinkedChartLiveRefreshEnabled(
                { ...entry, state: { ...state, dataSource: 'file' } },
                true
            ),
            false
        );
    });

    test('isGridLiveRefreshEnabled follows workspace, refreshGrids, and per-panel override', () => {
        const registry = new OpenPanelRegistry();
        const panel = { active: false } as vscode.WebviewPanel;
        const entry = { panel, filePath: '/tmp/test.csv', rowCount: 10 };
        assert.strictEqual(registry.isGridLiveRefreshEnabled(entry, true, true), true);
        assert.strictEqual(registry.isGridLiveRefreshEnabled(entry, true, false), false);
        assert.strictEqual(registry.isGridLiveRefreshEnabled(entry, false, true), false);
        assert.strictEqual(
            registry.isGridLiveRefreshEnabled({ ...entry, liveRefreshEnabled: true }, false, false),
            true
        );
        assert.strictEqual(
            registry.isGridLiveRefreshEnabled({ ...entry, liveRefreshEnabled: false }, true, true),
            false
        );
    });
});
