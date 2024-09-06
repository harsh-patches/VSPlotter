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
export class PlotSettings {

    public readonly title: string;
    public readonly tooltip: vscode.MarkdownString;
    public readonly json: string;

    constructor(
        public readonly x: string,
        public readonly y: Array<string>,
        public readonly opts?: uPlot.Options
    ) {
        this.x = x;
        this.y = Array.isArray(y) ? y : [y];
        this.opts = opts;
        this.title = opts?.title || `${this.y.join(', ')} vs ${this.x}`;
        this.tooltip = new vscode.MarkdownString(`**X-Axis:** ${this.x}  
                                                  **Y-Axis:** ${this.y.join(', ')}`);
        this.json = JSON.stringify(this);
    }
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

/**
 * Represents an item in the plot tree view.
 * Can represent either a file or an individual plot within a file.
 */
export class PlotTreeItem extends vscode.TreeItem {
    public children: PlotTreeItem[];

    /**
     * Creates a new PlotTreeItem.
     * @param filename - The full path of the file associated with this item.
     * @param settings - Optional PlotSettings (omit for the root node of each file).
     */
    constructor(
        public readonly filename: string,
        public readonly settings?: PlotSettings
    ) {
        super('New Chart', (settings) ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Expanded);
        if (settings) {
            this.label = settings.title;
            this.tooltip = settings.tooltip;
            this.iconPath = new vscode.ThemeIcon('graph');
            this.contextValue = 'plot';
            this.command = {
                command: 'vsplotter.createChart',
                title: 'Create Chart',
                arguments: [vscode.Uri.file(this.filename), this.settings]
            };
        } else {
            this.label = path.basename(filename);
            this.tooltip = filename;
            this.iconPath = new vscode.ThemeIcon('file-text');
            this.contextValue = 'file';
            this.command = {
                command: 'vsplotter.createChart',
                title: 'Create Chart',
                arguments: [vscode.Uri.file(this.filename), undefined]
            };
        }
        this.filename = filename;
        this.settings = settings;
        this.children = [];
    }

    /**
     * Adds a child item to this tree item.
     * @param child - The PlotTreeItem to add as a child.
     */
    addChild(child: PlotTreeItem) {
        this.children.push(child);
    }
};

/**
 * Provides data for the plot tree view.
 * Manages the hierarchy of files and their associated plots.
 */
export class PlotTreeDataProvider implements vscode.TreeDataProvider<PlotTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<PlotTreeItem | undefined | null | void> = new vscode.EventEmitter<PlotTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<PlotTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private plots: PlotTreeItem[] = [];

    /**
     * Gets the tree item for a given element.
     * @param element - The PlotTreeItem to get.
     * @returns The tree item or a promise that resolves to the tree item.
     */
    getTreeItem(element: PlotTreeItem): vscode.TreeItem | Thenable<vscode.TreeItem> {
        return element;
    }

    /**
     * Gets the children of a given element.
     * @param element - The parent PlotTreeItem. If undefined, returns root elements.
     * @returns An array of child PlotTreeItems or null.
     */
    getChildren(element?: PlotTreeItem): vscode.ProviderResult<PlotTreeItem[]> {
        if (element) {
            return element.children;
        }
        return this.plots;
    }

    /**
     * Adds a new plot item to the tree.
     * If a file node doesn't exist for the given filename, it creates one.
     * @param filename - The full path of the file associated with the plot.
     * @param settings - The PlotSettings for the new plot.
     */
    addItem(filename: string, settings: PlotSettings) {

        // Check if this is a file node or a child node
        let fileNode = this.plots.find(item => item.filename === filename);

        // Add a node for the file
        if (!fileNode) {
            fileNode = new PlotTreeItem(filename);
            this.plots.push(fileNode);
        } 
        
        // Add a child node for the plot settings
        if (fileNode && !fileNode.children.some(child => settings.json === child.settings?.json)) {
            fileNode.addChild(new PlotTreeItem(filename, settings));
            this._onDidChangeTreeData.fire();
        }
    }

    deleteItem(item: PlotTreeItem) {
        if (item.settings && item.settings.x && item.settings.y) {
            // This is a plot item
            const fileNode = this.plots.find(plot => plot.filename === item.filename);
            if (fileNode) {
                fileNode.children = fileNode.children.filter(child => child.settings?.json !== item.settings?.json);
                if (fileNode.children.length === 0) {
                    // If no more plots for this file, remove the file node
                    this.plots = this.plots.filter(plot => plot.filename !== item.filename);
                }
            }
        } else {
            // This is a file item
            this.plots = this.plots.filter(plot => plot.filename !== item.filename);
        }
        this._onDidChangeTreeData.fire();
    }
};

// Line color name, Fill rgba
export type SeriesColor = readonly [lineName: string, fillRgba: string];

// Default colors for series
/**
 * Generates default colors for plot series.
 * Each color is represented by a tuple of line color name and fill RGBA value.
 */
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

// Array of supported file extensions
export const SUPPORTED_FILE_TYPES = ['.csv', '.json'];

// Create an instance of PlotTreeDataProvider
export const plotTreeDataProvider = new PlotTreeDataProvider();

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
 * Parses a JSON file and returns its contents as a PlotFileData object.
 * @param filename - The path to the JSON file
 * @returns A Promise that resolves to a PlotFileData object
 */
export function parseJSON(filename: string): Promise<PlotFileData> {
    return new Promise((resolve, reject) => {
        fs.readFile(filename, 'utf8', (err, data) => {
            if (err) {
                reject(err);
                return;
            }

            try {
                const jsonData = JSON.parse(data);
                const result: PlotFileData = {};

                // Assume the JSON structure is an array of objects
                if (Array.isArray(jsonData) && jsonData.length > 0) {
                    const keys = Object.keys(jsonData[0]);
                    keys.forEach(key => {
                        result[key] = jsonData.map(item => String(item[key]));
                    });
                } else {
                    throw new Error('Invalid JSON structure. Expected an array of objects.');
                }

                resolve(result);
            } catch (parseError) {
                reject(parseError);
            }
        });
    });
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

            const result: PlotFileData = {};
            const { headers, rows } = parseCSVContent(data);

            headers.forEach(header => {
                result[header.trim()] = [];
            });

            rows.forEach(row => {
                if (row.length === headers.length) {
                    headers.forEach((header, index) => {
                        result[header.trim()].push(row[index].trim());
                    });
                }
            });

            resolve(result);
        });
    });
}

/**
 * Parses the content of a CSV string into headers and rows.
 * @param content - The CSV content as a string
 * @returns An object containing headers and rows parsed from the CSV content
 */
function parseCSVContent(content: string): { headers: string[], rows: string[][] } {
    const headers: string[] = [];
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let currentValue = '';
    let insideQuotes = false;

    for (let i = 0; i < content.length; i++) {
        const char = content[i];

        if (char === '"') {
            if (insideQuotes && content[i + 1] === '"') {
                // Handle escaped quotes
                currentValue += '"';
                i++;
            } else {
                insideQuotes = !insideQuotes;
            }
        } else if (char === ',' && !insideQuotes) {
            currentRow.push(currentValue);
            currentValue = '';
        } else if (char === '\n' && !insideQuotes) {
            currentRow.push(currentValue);
            if (headers.length === 0) {
                headers.push(...currentRow);
            } else {
                rows.push(currentRow);
            }
            currentRow = [];
            currentValue = '';
        } else {
            currentValue += char;
        }
    }

    // Handle the last row if it doesn't end with a newline
    if (currentValue !== '' || currentRow.length > 0) {
        currentRow.push(currentValue);
        rows.push(currentRow);
    }

    return { headers, rows };
}

/**
 * Parses a file based on its extension (JSON or CSV).
 * Defaults to CSV if the extension is not recognized.
 * @param filename - The path to the file
 * @returns A Promise that resolves to a PlotFileData object
 */
export function parseFile(filename: string): Promise<PlotFileData> {
    const ext = path.extname(filename).toLowerCase();
    if (ext === '.json') {
        return parseJSON(filename);
    }
    // Default to CSV for all other extensions
    return parseCSV(filename);
}

/**
 * Processes PlotFileData into EnumeratedData, handling both numeric and non-numeric values.
 * @param fileData - The input PlotFileData object
 * @param settings - The plot settings, including x-axis, y-axes, and optional plot options.
 * @param generateEnumLabels - Flag to control whether enum labels are generated (default: true)
 * @returns An EnumeratedData object with parsed and potentially enumerated data
 */
export function processFileData(fileData: PlotFileData, settings: PlotSettings,
    generateEnumLabels: boolean = true): EnumeratedData {
    const result: EnumeratedData = { data: {}, labels: {} };
    const keys = [settings.x, ...settings.y];

    keys.forEach((key, _) => {
        const values = fileData[key];
        if (values && values.length > 0) {
            if (!isNaN(Number(values[0]))) {
                result.data[key] = values.map(v => Number(v) || null);
            } else {
                if (generateEnumLabels) {
                    const enumLabels = [...new Set(values)].sort();
                    result.data[key] = values.map(v => enumLabels.indexOf(v));
                    result.labels[key] = enumLabels;
                } else {
                    result.data[key] = new Array(values.length).fill(0);
                    console.warn(`Skipping string data in column ${key}, enumerations not enabled`);
                }
            }
        }
    });

    return result;
}

/**
 * Creates a PlotInfo object based on the provided filename and settings.
 * 
 * @param filename - The path to the file to be plotted.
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
    generateEnumLabels: boolean = true,
    existingData?: PlotFileData,
): Promise<PlotInfo> {
    const fileData: PlotFileData = (existingData) ? existingData : await parseFile(filename);
    const enumData: EnumeratedData = processFileData(fileData, settings, generateEnumLabels);
    const options: uPlot.Options = settings.opts || defaultPlotOptions(
        settings.title,
        settings.x,
        settings.y
    );

    // Filter enumerations based on settings
    const columns = [settings.x, ...settings.y];
    const enumLabels : EnumMap = Object.fromEntries(
        Object.entries(enumData.labels).filter(([key]) => columns.includes(key)));

    // Convert the data to uPlot format
    const plotData: uPlot.AlignedData = [
        enumData.data[settings.x] as number[],
        ...settings.y.map(col => enumData.data[col] as number[])
    ];

    const plotInfo: PlotInfo = { 
        data: plotData,
        opts: options,
        settings: settings,
        enumLabels: (Object.keys(enumLabels).length > 0) ? enumLabels : undefined
    };

    // Add the new plot to the tree
    plotTreeDataProvider.addItem(filename, settings);

    return plotInfo;
}

/**
 * Creates a custom PlotInfo object based on user input for x and y columns using VS Code QuickPick.
 * 
 * This function prompts the user to select the x-axis column and one or more y-axis columns
 * from the available columns in the file using VS Code's QuickPick interface.
 * 
 * @param filename - The path to the file to be plotted.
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
    const fileData = await parseFile(filename);
    const columns = Object.keys(fileData);
    
    if (columns.length < 2) {
        throw new Error("File must have at least two columns");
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

    const settings: PlotSettings = new PlotSettings(xColumn, yColumns);

    return createPlotInfo(filename, settings, generateEnumLabels, fileData);
}

/**
 * Gets the URI of the currently active file in VS Code.
 * 
 * This function checks if there's an active text editor and verifies if the file
 * is supported.
 * 
 * @param vscode - Global VSCode import, optional parameter for unit test support
 * 
 * @returns a vscode.Uri of the active CSV file if successful, or undefined if no suitable file is open.
 * 
 * @example
 * const activeFileUri = getActiveFile();
 * if (activeFileUri) {
 *   // Use activeFileUri to process the CSV file
 * }
 */
export function getActiveFile(vscode: any = require('vscode')): vscode.Uri | undefined {
    const activeEditor = vscode.window.activeTextEditor;
    if (!activeEditor) {
        vscode.window.showInformationMessage(`No active file. Please open a supported file (${SUPPORTED_FILE_TYPES.join(', ')})`);
        return undefined;
    }

    const fileUri = activeEditor.document.uri;
    const fileExtension = path.extname(fileUri.fsPath).toLowerCase();

    if (!SUPPORTED_FILE_TYPES.includes(fileExtension)) {
        vscode.window.showErrorMessage(`The active file is not supported. Please open one of the following file types: ${SUPPORTED_FILE_TYPES.join(', ')}`);
        return undefined;
    }

    return fileUri;
}