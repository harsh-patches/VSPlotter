import * as assert from 'assert';
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as vsplotter from '../vsplotter';

suite('VSPlotter Test Suite', () => {
	vscode.window.showInformationMessage('Start all tests.');

	const testDataDir = path.join(__dirname, '..', '..', 'src', 'test', 'testData');
	const testCsvPath = path.join(testDataDir, 'test.csv');

	suiteSetup(() => {
		// Create test CSV file
		if (!fs.existsSync(testDataDir)) {
			fs.mkdirSync(testDataDir, { recursive: true });
		}
		const testCsvContent = 'Time,Temperature,Pressure\n1,20,1000\n2,22,1005\n3,21,1010\n';
		fs.writeFileSync(testCsvPath, testCsvContent);
	});

	suiteTeardown(() => {
		// Clean up test CSV file
		if (fs.existsSync(testCsvPath)) {
			fs.unlinkSync(testCsvPath);
		}
	});

	/**
	 * Tests the defaultPlotOptions function.
	 */
	test('defaultPlotOptions', () => {
		const options = vsplotter.defaultPlotOptions('Test Plot', 'X', ['Y1', 'Y2']);
		assert.strictEqual(options.title, 'Test Plot');
		assert.strictEqual(options.width, 800);
		assert.strictEqual(options.height, 400);
		assert.strictEqual(options.axes?.length, 3);
		assert.strictEqual(options.series?.length, 3);

		// Check X-axis options
		assert.strictEqual(options.axes?.[0].label, 'X');
		assert.strictEqual(options.axes?.[0].scale, undefined);

		// Check Y-axes options
		assert.strictEqual(options.axes?.[1].label, 'Y1');
		assert.strictEqual(options.axes?.[1].scale, undefined);
		assert.strictEqual(options.axes?.[2].label, 'Y2');
		assert.strictEqual(options.axes?.[2].scale, undefined);

		// Check series options
		assert.strictEqual(options.series?.[0].label, 'X');
		assert.strictEqual(options.series?.[0].scale, undefined);
		assert.strictEqual(options.series?.[1].label, 'Y1');
		assert.strictEqual(options.series?.[1].scale, undefined);
		assert.strictEqual(options.series?.[2].label, 'Y2');
		assert.strictEqual(options.series?.[2].scale, undefined);
	});

	/**
	 * Tests the parseCSV function.
	 */
	test('parseCSV', async () => {
		const result = await vsplotter.parseCSV(testCsvPath);
		assert.deepStrictEqual(result, {
			Time: ['1', '2', '3'],
			Temperature: ['20', '22', '21'],
			Pressure: ['1000', '1005', '1010']
		});
	});

	/**
	 * Tests the processFileData function.
	 */
	test('processFileData', () => {
		const csvData = {
			Time: ['1', '2', '3'],
			Temperature: ['20', '22', '21'],
			Category: ['A', 'B', 'A']
		};
		const result = vsplotter.processFileData(csvData);
		assert.deepStrictEqual(result.data.Time, [1, 2, 3]);
		assert.deepStrictEqual(result.data.Temperature, [20, 22, 21]);
		assert.deepStrictEqual(result.data.Category, [0, 1, 0]);
		assert.deepStrictEqual(result.labels.Category, ['A', 'B']);
		
		// New assertions for enumLabels processing
		assert.ok(result.labels, 'enum labels should be defined');
		assert.deepStrictEqual(result.labels.Category, ['A', 'B'], 'enumLabels should contain Category labels');
		assert.strictEqual(Object.keys(result.labels).length, 1, 'enumLabels should only contain Category');
		assert.ok(!result.labels.Time, 'Time should not be in enumLabels');
		assert.ok(!result.labels.Temperature, 'Temperature should not be in enumLabels');
	});

	/**
	 * Tests the configureEnums function.
	 */
	// test('configureEnums', () => {
	// 	const plotInfo: vsplotter.PlotInfo = {
	// 		data: [[1, 2, 3], [0, 1, 0]],
	// 		opts: {
	// 			height: 400,
	// 			width: 800,
	// 			axes: [{}, {}],
	// 			scales: {},
	// 			series: []
	// 		},
	// 		settings: { x: 'Time', y: ['Category'] },
	// 		enumLabels: { Category: ['A', 'B'] }
	// 	};
	// 	vsplotter.configureEnums(plotInfo);
	// 	assert.strictEqual(plotInfo.opts.axes?.[1].size, 10);
	// 	assert.deepStrictEqual(plotInfo.opts.scales?.Category.range, [0, 1]);

	// 	// Check if axes.values function is set correctly
	// 	assert.ok(plotInfo.opts.axes?.[1].values, 'axes.values should be defined');
	// 	const valuesFunc = (u: uPlot, vals: any[]) => vals.map(v => ['A', 'B'][v] || "")
	// 	// assert.deepStrictEqual(plotInfo.opts.axes.values, valuesFunc)
	// 	// assert.deepStrictEqual(plotInfo.opts.series.values, valuesFunc)
	// });

	/**
	 * Tests the createPlotInfo function.
	 */
	test('createPlotInfo', async () => {
		const settings: vsplotter.PlotSettings = {
			x: 'Time',
			y: ['Temperature', 'Pressure']
		};
		const plotInfo = await vsplotter.createPlotInfo(testCsvPath, settings);
		assert.deepStrictEqual(plotInfo.data[0], [1, 2, 3]);
		assert.deepStrictEqual(plotInfo.data[1], [20, 22, 21]);
		assert.deepStrictEqual(plotInfo.data[2], [1000, 1005, 1010]);
		assert.strictEqual(plotInfo.opts.title, 'Temperature, Pressure');
	});

	/**
	 * Tests the createCustomPlot function.
	 * Note: This test mocks the vscode.window.showQuickPick function.
	 */
	test('createCustomPlot', async () => {
		const mockShowQuickPick = async (items: string[], options: any) => {
			if (options.canPickMany) {
				return ['Temperature', 'Pressure'];
			}
			return 'Time';
		};
		const originalShowQuickPick = vscode.window.showQuickPick;
		vscode.window.showQuickPick = mockShowQuickPick as any;

		try {
			const plotInfo = await vsplotter.createCustomPlot(testCsvPath);
			assert.strictEqual(plotInfo.settings.x, 'Time');
			assert.deepStrictEqual(plotInfo.settings.y, ['Temperature', 'Pressure']);
		} finally {
			vscode.window.showQuickPick = originalShowQuickPick;
		}
	});

	/**
	 * Tests the createPlotFromActiveFile function.
	 * Note: This test mocks the vscode.window.activeTextEditor.
	 */
	test('createPlotFromActiveFile', async () => {

		const mockVSCode = {
			...vscode,
			window: {
				...vscode.window,
				activeTextEditor: {
					document: {
						uri: { fsPath: testCsvPath }
					}
				},
				showQuickPick: async (items: string[], options: any) => {
					if (options.canPickMany) {
						return ['Temperature', 'Pressure'];
					}
					return 'Time';
				}
			}
		};

		const plotInfo = await vsplotter.createPlotFromActiveFile(mockVSCode);
		assert.notStrictEqual(plotInfo, undefined);
		if (plotInfo) {
			assert.strictEqual(plotInfo.settings.x, 'Time');
			assert.deepStrictEqual(plotInfo.settings.y, ['Temperature', 'Pressure']);
		}
	});
});
