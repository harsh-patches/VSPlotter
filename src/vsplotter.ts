import * as fs from 'fs';
import * as vscode from 'vscode';
import * as path from 'path';
import uPlot from '../media/lib/uPlot';

// Local data storage format from parsed file
/**
 * Represents the structure of plot file data.
 * Each key is a column name, and its value is an array of string data.
 */
export type PlotFileData = {
    [key: string] : string[];
};

// Intermediate data format (strings parsed to floats)
export type PlotPoint = (number | null | undefined);
export type PlotSeries = PlotPoint[] | uPlot.TypedArray;
export type PlotSeriesData = {
    [key: string] : PlotSeries;
};

// 
/**
 * Enumeration labels for a single column
 */
export type EnumLabels = string[];

/**
 * Defines labels for enumerated axes in a file
 */
export type EnumMap = { 
    [key: string] : EnumLabels
};

/**
 * Defines the structure for enumerated plot data.
 * @property data - Parsed and potentially enumerated data for each column.
 * @property labels - Optional enumeration maps for non-numeric columns.
 */
export type EnumeratedData = {
    data : PlotSeriesData,
    labels : EnumMap
};

/**
 * Configuration for scales of the plot.
 */
export type ScalesConfig = {
    [key: string]: uPlot.Scale; // Each scale is identified by a key, e.g., "x", "y1", "y2"
};

/**
 * Represents the settings for creating a plot.
 */
export type PlotSettings = {
    x: string;
    y: string[];
    opts?: uPlot.Options;
};

/**
 * Contains all information required to pass to uPlot for rendering.
 */
export type PlotInfo = {
    data: uPlot.AlignedData;
    opts: uPlot.Options;
    settings: PlotSettings;
    enumLabels?: EnumMap;
};

// Line color name, Fill rgba
export type SeriesColor = readonly [lineName: string, fillRgba: string];

// Default colors for series
export const DEFAULT_COLORS : SeriesColor[] = [
    ['Blue', 'rgba(0, 0, 255, 0.025)'],
    ['Red', 'rgba(255, 0, 0, 0.025)'],
    ['Green', 'rgba(0, 128, 0, 0.025)'],
    ['Orange', 'rgba(255, 165, 0, 0.025)'],
    ['Maroon', 'rgba(128, 0, 0, 0.025)'],
    ['Cyan', 'rgba(0, 255, 255, 0.025)'],
    ['White', 'rgba(255, 255, 255, 0.025)'],
    ['Yellow', 'rgba(255, 255, 0, 0.025)'],
    ['Violet', 'rgba(238, 130, 238, 0.025)'],
    ['Purple', 'rgba(128, 0, 128, 0.025)'],
    ['Aqua', 'rgba(0, 255, 255, 0.025)'],
    ['Lime', 'rgba(0, 255, 0, 0.025)'],
    ['Olive', 'rgba(128, 128, 0, 0.025)'],
    ['Fuchsia', 'rgba(255, 0, 255, 0.025)'],
    ['Navy', 'rgba(0, 0, 128, 0.025)'],
    ['Silver', 'rgba(192, 192, 192, 0.025)'],
    ['Teal', 'rgba(0, 128, 128, 0.025)'],
    ['Magenta', 'rgba(255, 0, 255, 0.025)'],
    ['Indigo', 'rgba(75, 0, 130, 0.025)'],
    ['Turquoise', 'rgba(64, 224, 208, 0.025)']
];

/**
 * Generates default plot options for uPlot.
 * @param title - The title of the plot
 * @param x - The label for the x-axis
 * @param y - An array of labels for the y-axis series
 * @returns PlotOptions object for uPlot
 */
export function defaultPlotOptions(
    title: string, 
    x: string, 
    y: string[]
): uPlot.Options{

    let axes : uPlot.Axis[] = [
        { 
            label: x,
            stroke: '#fff',
            ticks: { stroke: '#fff' },
            side: uPlot.Axis.Side.Bottom
        },
        ...y.map((name, index) => ({
            label: name,
            stroke: '#fff',
            ticks: { stroke: '#fff', font: '12px Arial' },
            grid: { stroke: '#333' },
            side: index % 2 === 0 ? uPlot.Axis.Side.Left : uPlot.Axis.Side.Right
        }))
    ];

    let scales: ScalesConfig = {
        x: { time: false },
    };

    let series: uPlot.Series[] = [
        { label: x }, // X axis
        ...y.map((name, index) => {
            const colorIndex = index % DEFAULT_COLORS.length;
            return {
                label: name,
                stroke: DEFAULT_COLORS[colorIndex][0],
                fill: DEFAULT_COLORS[colorIndex][1],
            };
        })
    ];
    
    return {
        title: title,
        id: 'chart',
        width: 800,
        height: 400,
        scales: scales,
        series: series,
        axes: axes,
        legend: { show: true }
    };
}

/**
 * Parses a CSV file and returns its contents as a PlotFileData object.
 * @param filename - The path to the CSV file
 * @returns A Promise that resolves to a PlotFileData object
 */
export function parseCSV(filename: string): Promise<PlotFileData> {
    return new Promise((resolve, reject) => {
        fs.readFile(filename, 'utf8', (err, data) => {
            if (err) {
                reject(err);
                return;
            }

            const lines = data.split('\n');
            const headers = lines[0].split(',').map(header => header.trim());
            const result: PlotFileData = {};

            headers.forEach(header => {
                result[header] = [];
            });

            for (let i = 1; i < lines.length; i++) {
                const values = lines[i].split(',').map(value => value.trim());
                if (values.length === headers.length) {
                    headers.forEach((header, index) => {
                        result[header].push(values[index]);
                    });
                }
            }

            resolve(result);
        });
    });
}

/**
 * Processes PlotFileData into EnumeratedData, handling both numeric and non-numeric values.
 * @param csvData - The input PlotFileData object
 * @param generateEnumLabels - Flag to control whether enum labels are generated (default: true)
 * @returns An EnumeratedData object with parsed and potentially enumerated data
 */
export function processFileData(csvData: PlotFileData, generateEnumLabels: boolean = true): EnumeratedData {
    const result: EnumeratedData = { data: {}, labels: {} };

    for (const [key, values] of Object.entries(csvData)) {
        if (!isNaN(Number(values[0]))) {
            result.data[key] = values.map(v => Number(v) || null);
        } else {
            if (generateEnumLabels) {
                const enumLabels = [...new Set(values)].sort();
                result.data[key] = values.map(v => enumLabels.indexOf(v));
                result.labels[key] = enumLabels;
            } else {
                result.data[key] = new Array(values.length).fill(0);
            }
        }
    }

    return result;
}

/**
 * Creates a PlotInfo object based on the provided filename and settings.
 * 
 * @param filename - The path to the CSV file to be plotted.
 * @param settings - The plot settings, including x-axis, y-axes, and optional plot options.
 * @param generateEnumLabels - Flag to control whether enum labels are generated for non-numeric data. Default is true.
 * @returns A Promise that resolves to a PlotInfo object, containing the processed plot data and options.
 * 
 * @throws Will throw an error if the file cannot be read or parsed.
 * 
 * @example
 * const plotInfo = await createPlotInfo('data.csv', {
 *   x: 'Time',
 *   y: ['Temperature', 'Pressure']
 * });
 */
export async function createPlotInfo(
    filename: string, 
    settings: PlotSettings, 
    generateEnumLabels: boolean = true
): Promise<PlotInfo> {
    const csvData = await parseCSV(filename);
    const enumData: EnumeratedData = processFileData(csvData, generateEnumLabels);
    const options: uPlot.Options = settings.opts || defaultPlotOptions(
        settings.y.join(', '),
        settings.x,
        settings.y
    );

    // Convert the data to uPlot format
    const plotData: uPlot.AlignedData = [
        enumData.data[settings.x] as number[],
        ...settings.y.map(col => enumData.data[col] as number[])
    ];

    return { 
        data: plotData,
        opts: options,
        settings: settings,
        enumLabels: enumData.labels 
    };
}

/**
 * Creates a custom PlotInfo object based on user input for x and y columns using VS Code QuickPick.
 * 
 * This function prompts the user to select the x-axis column and one or more y-axis columns
 * from the available columns in the CSV file using VS Code's QuickPick interface.
 * 
 * @param filename - The path to the CSV file to be plotted.
 * @param generateEnumLabels - Flag to control whether enum labels are generated for non-numeric data. Default is true.
 * @param vscode - Global VSCode import, optional parameter for unit test support
 * @returns A Promise that resolves to a PlotInfo object, containing the processed plot data and options based on user input.
 * 
 * @throws Will throw an error if the file cannot be read or parsed, or if it contains fewer than two columns.
 * 
 * @example
 * const plotInfo = await createCustomPlot('data.csv');
 */
export async function createCustomPlot(
    filename: string,
    generateEnumLabels: boolean = true,
    vscode: any = require('vscode')
): Promise<PlotInfo> {
    const csvData = await parseCSV(filename);
    const columns = Object.keys(csvData);
    
    if (columns.length < 2) {
        throw new Error("CSV file must have at least two columns");
    }

    // Select x-axis column
    const xColumn = await vscode.window.showQuickPick(columns, {
        placeHolder: 'Select the column for the x-axis'
    });

    if (!xColumn) {
        throw new Error("X-axis column must be selected.");
    }

    // Select y-axis columns
    const yColumns = await vscode.window.showQuickPick(columns.filter(col => col !== xColumn), {
        placeHolder: 'Select columns for the y-axis',
        canPickMany: true
    });

    if (!yColumns || yColumns.length === 0) {
        throw new Error("At least one y-axis column must be selected.");
    }

    const settings: PlotSettings = {
        x: xColumn,
        y: yColumns
    };

    return createPlotInfo(filename, settings, generateEnumLabels);
}

/**
 * Creates a custom plot based on the currently active file in VS Code.
 * 
 * This function checks if there's an active text editor, verifies if the file
 * is a CSV, and then calls createCustomPlot on that file.
 * 
 * @param vscode - Global VSCode import, optional parameter for unit test support
 * 
 * @returns A Promise that resolves to a PlotInfo object if successful, or undefined if no suitable file is open.
 * 
 * @throws Will throw an error if the active file is not a CSV or if there are issues creating the plot.
 * 
 * @example
 * const plotInfo = await createPlotFromActiveFile();
 * if (plotInfo) {
 *   // Use plotInfo to render the plot
 * }
 */
export async function createPlotFromActiveFile(vscode: any = require('vscode')): Promise<PlotInfo | undefined> {
    const activeEditor = vscode.window.activeTextEditor;
    if (!activeEditor) {
        vscode.window.showInformationMessage('No active file. Please open a CSV file.');
        return undefined;
    }

    const filePath = activeEditor.document.uri.fsPath;
    const fileExtension = path.extname(filePath).toLowerCase();

    if (fileExtension !== '.csv') {
        vscode.window.showErrorMessage('The active file is not a CSV. Please open a CSV file.');
        return undefined;
    }

    try {
        const plotInfo = await createCustomPlot(filePath, true, vscode);
        vscode.window.showInformationMessage('Plot created successfully!');
        return plotInfo;
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Error creating plot: ${errorMessage}`);
    }
}