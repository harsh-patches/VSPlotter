import * as assert from 'assert';
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as vsplotter from '../vsplotter';

suite('VSPlotter Test Suite', () => {
	vscode.window.showInformationMessage('Start all tests.');

	const testDataDir = path.join(__dirname, '..', '..', 'src', 'test', 'testData');
	const testCsvPath = path.join(testDataDir, 'test.csv');
	const testQuotedCsvPath = path.join(testDataDir, 'test_quoted.csv');
	const testEmptyCellsCsvPath = path.join(testDataDir, 'test_empty_cells.csv');
	const testLineBreaksCsvPath = path.join(testDataDir, 'test_line_breaks.csv');
	const testJsonPath = path.join(testDataDir, 'test.json');

	suiteSetup(() => {
		// Create test CSV file
		if (!fs.existsSync(testDataDir)) {
			fs.mkdirSync(testDataDir, { recursive: true });
		}
		const testCsvContent = 'Time,Temperature,Pressure\n1,20,1000\n2,22,1005\n3,21,1010\n';
		fs.writeFileSync(testCsvPath, testCsvContent);

		// Create test CSV file with quotes
		const testQuotedCsvContent = 'Name,Description,Value\n"Smith, John","Lead Developer",100000\n"Doe, Jane","Senior QA Engineer",90000\n';
		fs.writeFileSync(testQuotedCsvPath, testQuotedCsvContent);

		// Create test CSV file with empty cells
		const testEmptyCellsCsvContent = 'Product,Quantity,Price\nApple,10,1.5\nBanana,,2.0\nOrange,5,\n';
		fs.writeFileSync(testEmptyCellsCsvPath, testEmptyCellsCsvContent);

		// Create test CSV file with line breaks
		const testLineBreaksCsvContent = 'ID,Name,Address\n1,"John Doe","123 Main St\nApt 4B\nNew York, NY"\n2,"Jane Smith","456 Elm St\nSuite 7\nLos Angeles, CA"\n';
		fs.writeFileSync(testLineBreaksCsvPath, testLineBreaksCsvContent);

		// Create test JSON file
		const testJsonContent = JSON.stringify([
			{ "Time": 1, "Temperature": 20, "Pressure": 1000 },
			{ "Time": 2, "Temperature": 22, "Pressure": 1005 },
			{ "Time": 3, "Temperature": 21, "Pressure": 1010 }
		]);
		fs.writeFileSync(testJsonPath, testJsonContent);
	});

	suiteTeardown(() => {
		// Clean up test CSV file
		if (fs.existsSync(testCsvPath)) {
			fs.unlinkSync(testCsvPath);
		}
		if (fs.existsSync(testQuotedCsvPath)) {
			fs.unlinkSync(testQuotedCsvPath);
		}
		if (fs.existsSync(testEmptyCellsCsvPath)) {
			fs.unlinkSync(testEmptyCellsCsvPath);
		}
		if (fs.existsSync(testLineBreaksCsvPath)) {
			fs.unlinkSync(testLineBreaksCsvPath);
		}
		if (fs.existsSync(testJsonPath)) {
			fs.unlinkSync(testJsonPath);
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
	 * Tests the parseJSON function.
	 */
	test('parseJSON', async () => {
		const result = await vsplotter.parseJSON(testJsonPath);
		assert.deepStrictEqual(result, {
			Time: ['1', '2', '3'],
			Temperature: ['20', '22', '21'],
			Pressure: ['1000', '1005', '1010']
		});
	});

	/**
	 * Tests the parseJSON function with an empty array.
	 */
	test('parseJSON with empty array', async () => {
		const emptyJsonPath = path.join(testDataDir, 'empty.json');
		fs.writeFileSync(emptyJsonPath, '[]');

		try {
			await vsplotter.parseJSON(emptyJsonPath);
			assert.fail('Expected an error to be thrown');
		} catch (error) {
			assert.strictEqual((error as Error).message, 'Invalid JSON structure. Expected an array of objects.');
		} finally {
			fs.unlinkSync(emptyJsonPath);
		}
	});

	/**
	 * Tests the parseJSON function with invalid JSON.
	 */
	test('parseJSON with invalid JSON', async () => {
		const invalidJsonPath = path.join(testDataDir, 'invalid.json');
		fs.writeFileSync(invalidJsonPath, '{ "invalid": "json" }');

		try {
			await vsplotter.parseJSON(invalidJsonPath);
			assert.fail('Expected an error to be thrown');
		} catch (error) {
			assert.strictEqual((error as Error).message, 'Invalid JSON structure. Expected an array of objects.');
		} finally {
			fs.unlinkSync(invalidJsonPath);
		}
	});

	/**
	 * Tests the parseJSON function with mixed data types.
	 */
	test('parseJSON with mixed data types', async () => {
		const mixedJsonPath = path.join(testDataDir, 'mixed.json');
		const mixedJsonContent = JSON.stringify([
			{ "Time": 1, "Temperature": 20.5, "Category": "A" },
			{ "Time": 2, "Temperature": 22.1, "Category": "B" },
			{ "Time": 3, "Temperature": 21.8, "Category": "A" }
		]);
		fs.writeFileSync(mixedJsonPath, mixedJsonContent);

		const result = await vsplotter.parseJSON(mixedJsonPath);
		assert.deepStrictEqual(result, {
			Time: ['1', '2', '3'],
			Temperature: ['20.5', '22.1', '21.8'],
			Category: ['A', 'B', 'A']
		});

		fs.unlinkSync(mixedJsonPath);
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
	 * Tests the parseCSV function with quoted values.
	 */
	test('parseCSV with quoted values', async () => {
		const result = await vsplotter.parseCSV(testQuotedCsvPath);
		assert.deepStrictEqual(result, {
			Name: ['Smith, John', 'Doe, Jane'],
			Description: ['Lead Developer', 'Senior QA Engineer'],
			Value: ['100000', '90000']
		});
	});

	/**
	 * Tests the parseCSV function with empty cells.
	 */
	test('parseCSV with empty cells', async () => {
		const result = await vsplotter.parseCSV(testEmptyCellsCsvPath);
		assert.deepStrictEqual(result, {
			Product: ['Apple', 'Banana', 'Orange'],
			Quantity: ['10', '', '5'],
			Price: ['1.5', '2.0', '']
		});
	});

	/**
	 * Tests the parseCSV function with line breaks in cells.
	 */
	test('parseCSV with line breaks in cells', async () => {
		const result = await vsplotter.parseCSV(testLineBreaksCsvPath);
		assert.deepStrictEqual(result, {
			ID: ['1', '2'],
			Name: ['John Doe', 'Jane Smith'],
			Address: ['123 Main St\nApt 4B\nNew York, NY', '456 Elm St\nSuite 7\nLos Angeles, CA']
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
		const settings = new vsplotter.PlotSettings('Time', ['Temperature', 'Category']);
		const result = vsplotter.processFileData(csvData, settings);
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
	 * Tests the processFileData function with quoted values.
	 */
	test('processFileData with quoted values', () => {
		const csvData = {
			Name: ['Smith, John', 'Doe, Jane'],
			Description: ['Lead Developer', 'Senior QA Engineer'],
			Value: ['100000', '90000']
		};
		const settings = new vsplotter.PlotSettings('Name', ['Value']);
		const result = vsplotter.processFileData(csvData, settings);
		assert.deepStrictEqual(result.data.Name, [1, 0]);
		assert.deepStrictEqual(result.data.Value, [100000, 90000]);
		assert.deepStrictEqual(result.labels.Name, ['Doe, Jane', 'Smith, John']);
	});

	/**
	 * Tests the processFileData function with empty cells.
	 */
	test('processFileData with empty cells', () => {
		const csvData = {
			Product: ['Apple', 'Banana', 'Orange'],
			Quantity: ['10', '', '5'],
			Price: ['1.5', '2.0', '']
		};
		const settings = new vsplotter.PlotSettings('Product', ['Quantity', 'Price']);
		const result = vsplotter.processFileData(csvData, settings);
		assert.deepStrictEqual(result.data.Product, [0, 1, 2]);
		assert.deepStrictEqual(result.data.Quantity, [10, null, 5]);
		assert.deepStrictEqual(result.data.Price, [1.5, 2.0, null]);
		assert.deepStrictEqual(result.labels.Product, ['Apple', 'Banana', 'Orange']);
	});

	/**
	 * Tests the createPlotInfo function.
	 */
	test('createPlotInfo', async () => {
		const settings: vsplotter.PlotSettings = new vsplotter.PlotSettings('Time', ['Temperature', 'Pressure']);
		const plotInfo = await vsplotter.createPlotInfo(testCsvPath, settings);
		assert.deepStrictEqual(plotInfo.data[0], [1, 2, 3]);
		assert.deepStrictEqual(plotInfo.data[1], [20, 22, 21]);
		assert.deepStrictEqual(plotInfo.data[2], [1000, 1005, 1010]);
		assert.strictEqual(plotInfo.opts.title, 'Temperature, Pressure vs Time');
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
	 * Tests the getActiveFile function.
	 * Note: This test mocks the vscode.window.activeTextEditor.
	 */
	test('getActiveFile', () => {

		const mockVSCode = {
			...vscode,
			window: {
				...vscode.window,
				activeTextEditor: {
					document: {
						uri: { fsPath: testCsvPath }
					}
				}
			}
		};

		const fileUri = vsplotter.getActiveFile(mockVSCode);
		assert.notStrictEqual(fileUri, undefined);
		if (fileUri) {
			assert.strictEqual(fileUri, mockVSCode.window.activeTextEditor.document.uri);
		}
	});

	suite('PlotTreeDataProvider Tests', () => {
		let provider: vsplotter.PlotTreeDataProvider;

		setup(() => {
			provider = new vsplotter.PlotTreeDataProvider();
		});

		test('addItem should add a file node', async () => {
			const settings = new vsplotter.PlotSettings('Time', ['Temperature']);
			provider.addItem(testCsvPath, settings);

			const children = await provider.getChildren();
			assert.notStrictEqual(children, undefined);
			assert.strictEqual(children!.length, 1);
			assert.strictEqual(children![0].filename, testCsvPath);
			assert.strictEqual(children![0].label, path.basename(testCsvPath));
		});

		test('addItem should add a plot node to existing file node', async () => {
			const settings1 = new vsplotter.PlotSettings('Time', ['Temperature']);
			const settings2 = new vsplotter.PlotSettings('Time', ['Pressure']);
			
			provider.addItem(testCsvPath, settings1);
			provider.addItem(testCsvPath, settings2);

			const fileNodes = await provider.getChildren();
			assert.strictEqual(fileNodes!.length, 1);

			const plotNodes = await provider.getChildren(fileNodes![0]);
			assert.strictEqual(plotNodes!.length, 2);
			assert.strictEqual(plotNodes![0].label, 'Temperature vs Time');
			assert.strictEqual(plotNodes![1].label, 'Pressure vs Time');
		});

		test('getChildren should return root nodes when no argument is provided', async () => {
			const settings = new vsplotter.PlotSettings('Time', ['Temperature']);
			provider.addItem(testCsvPath, settings);

			const rootNodes = await provider.getChildren();
			assert.strictEqual(rootNodes!.length, 1);
			assert.strictEqual(rootNodes![0].filename, testCsvPath);
		});

		test('getChildren should return plot nodes when file node is provided', async () => {
			const settings = new vsplotter.PlotSettings('Time', ['Temperature']);
			provider.addItem(testCsvPath, settings);

			const rootNodes = await provider.getChildren();
			const plotNodes = await provider.getChildren(rootNodes![0]);
			
			assert.strictEqual(plotNodes!.length, 1);
			assert.strictEqual(plotNodes![0].label, 'Temperature vs Time');
		});

		test('deleteItem should remove a plot node', async () => {
			const settings1 = new vsplotter.PlotSettings('Time', ['Temperature']);
			const settings2 = new vsplotter.PlotSettings('Time', ['Pressure']);
			
			provider.addItem(testCsvPath, settings1);
			provider.addItem(testCsvPath, settings2);

			const fileNodes = await provider.getChildren();
			const plotNodes = await provider.getChildren(fileNodes![0]);
			
			provider.deleteItem(plotNodes![0]);

			const updatedPlotNodes = await provider.getChildren(fileNodes![0]);
			assert.strictEqual(updatedPlotNodes!.length, 1);
			assert.strictEqual(updatedPlotNodes![0].label, 'Pressure vs Time');
		});

		test('deleteItem should remove a file node and all its plots', async () => {
			const settings = new vsplotter.PlotSettings('Time', ['Temperature']);
			provider.addItem(testCsvPath, settings);

			const fileNodes = await provider.getChildren();
			provider.deleteItem(fileNodes![0]);

			const updatedFileNodes = await provider.getChildren();
			assert.strictEqual(updatedFileNodes!.length, 0);
		});
	});
});
