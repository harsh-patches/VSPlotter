import * as fs from 'fs';
import * as vscode from 'vscode';
import * as path from 'path';
import uPlot from '../media/lib/uPlot';

// Helper function to check if X axis is the built-in row number column
export const ROW_NUM_NAME = "<Row>";

// Intermediate data format (strings parsed to floats)
export type PlotPoint = (number | null | undefined);
export type PlotSeries = PlotPoint[] | uPlot.TypedArray;
export type PlotSeriesData = {
    [key: string] : PlotSeries;
};

/**
 * Represents the structure of data from a parsed file.
 * An object containing headers and rows parsed from the CSV content.
 */
export type RowItems = {
    [key: string] : string | number | null
};

export type PlotFileData = {
    headers : string[],
    rowData : RowItems[]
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
        if (this.x === ROW_NUM_NAME) {
            this.title = opts?.title || `${this.y.join(', ')}`;
        } else {
            this.title = opts?.title || `${this.y.join(', ')} vs ${this.x}`;
        }
        this.tooltip = new vscode.MarkdownString(`**X-Axis:** ${this.x}  
                                                  **Y-Axis:** ${this.y.join(', ')}`);
        this.json = JSON.stringify(this);
    }

    /**
     * Checks if the current PlotSettings are applicable to the given data.
     * @param data - The PlotFileData to check against
     * @returns true if the x-axis and all y-axis columns are present in the data, false otherwise
     */
    public appliesTo(data: PlotFileData): boolean { 
        const keys = data.headers;
        return keys.includes(this.x) && this.y.every(col => keys.includes(col));
    }
    
    /**
     * Validates if the given settings object is a valid PlotSettings instance.
     * @param settings - The settings object to validate
     * @returns true if settings is defined, has a string 'x' property, and an array 'y' property; false otherwise
     */
    static isValid(settings : PlotSettings | undefined): boolean {
        return Boolean(settings && typeof settings.x === 'string' && Array.isArray(settings.y));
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
        public readonly label: string,
        public readonly filename?: string,
        public readonly settings?: PlotSettings
    ) {
        super(label, (settings) ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Expanded);
        const uri = (filename) ? vscode.Uri.file(filename) : undefined;
        if (settings) {
            this.iconPath = new vscode.ThemeIcon('graph');
            this.contextValue = 'plot';
            if (uri) {
                this.tooltip = new vscode.MarkdownString(
                    `**Filename**: ${path.basename(uri.fsPath)}  
                     **X-Axis:** ${settings.x}  
                     **Y-Axis:** ${settings.y.join(', ')}`);
                this.command = {
                    command: 'vsplotter.createChart',
                    title: 'Open Saved Plot',
                    arguments: [uri, this.settings]
                };
            } else {
                this.tooltip = settings.tooltip;
                this.command = {
                    command: 'vsplotter.createNewChart',
                    title: 'Create new plot from saved settings',
                    arguments: [this.settings]
                };
            }
        } else if (uri) {
            this.tooltip = filename;
            this.iconPath = new vscode.ThemeIcon('file-text');
            this.contextValue = 'file';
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
 * Special tree item for root of the Saved Plot settings
 */
export class SettingsRootItem extends PlotTreeItem {
    constructor() {
        super("Saved Plot Settings");
        this.tooltip = "Common plot settings that can be shared between files";
        this.iconPath = new vscode.ThemeIcon('settings');
        this.contextValue = 'root';
    }
}

/**
 * Special tree item for root of the Saved Plots
 */
export class SavedPlotsRootItem extends PlotTreeItem {
    constructor() {
        super("Saved Plots");
        this.tooltip = "Saved plots for specific files";
        this.iconPath = new vscode.ThemeIcon('folder');
        this.contextValue = 'root';
    }
}

/**
 * Provides data for the plot tree view.
 * Manages the hierarchy of files and their associated plots.
 */
export class PlotTreeDataProvider implements vscode.TreeDataProvider<PlotTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<PlotTreeItem | undefined | null | void> = new vscode.EventEmitter<PlotTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<PlotTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

    public readonly settingsRoot: PlotTreeItem;
    public readonly plotsRoot: PlotTreeItem;

    constructor() {
        this.settingsRoot = new SettingsRootItem();
        this.plotsRoot = new SavedPlotsRootItem();
    }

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
        return [this.settingsRoot, this.plotsRoot];
    }

    /**
     * Adds a new plot item to the tree.
     * If a file node doesn't exist for the given filename, it creates one.
     * @param filename - The full path of the file associated with the plot.
     * @param settings - The PlotSettings for the new plot.
     */
    addItem(filename: string, settings : PlotSettings | null = null) {

        // Check if this is a file node or a child node
        let fileNode = this.plotsRoot.children.find(item => item.filename === filename);
        let settingsNode = this.settingsRoot.children.find(item => settings && item.settings?.json === settings.json);
        let changed = false;

        // Add a node for the settings
        if (settings && !settingsNode) {
            settingsNode = new PlotTreeItem(settings.title, undefined, settings);
            this.settingsRoot.addChild(settingsNode);
            changed = true;
        }

        // Add a node for the file
        if (!fileNode) {
            fileNode = new PlotTreeItem(path.basename(filename), filename);
            this.plotsRoot.addChild(fileNode);
            changed = true;
        } 
        
        // Add a child node for the plot settings
        if (settings && PlotSettings.isValid(settings)) {
            if (fileNode && !fileNode.children.some(child => settings.json === child.settings?.json)) {
                fileNode.addChild(new PlotTreeItem(settings.title, filename, settings));
                changed = true;
            }
        }

        if (changed) {
            this._onDidChangeTreeData.fire();
        }
    }

    deleteItem(item: PlotTreeItem) {

        if (item === this.settingsRoot || item === this.plotsRoot) {
            // Delete all child items under the root item
            item.children = [];
        }

        if (item.settings && item.settings.x && item.settings.y) {
            if (item.filename) {
                // This is a plot item
                const fileNode = this.plotsRoot.children.find(plot => plot.filename === item.filename);
                if (fileNode) {
                    fileNode.children = fileNode.children.filter(child => child.settings?.json !== item.settings?.json);
                    if (fileNode.children.length === 0) {
                        // If no more plots for this file, remove the file node
                        this.plotsRoot.children = this.plotsRoot.children.filter(plot => plot.filename !== item.filename);
                    }
                }
            } else {
                // This is a plot settings item
                this.settingsRoot.children = this.settingsRoot.children.filter(plot => plot.settings?.json !== item.settings?.json);
            }
        } else if (item.filename) {
            // This is a file item
            this.plotsRoot.children = this.plotsRoot.children.filter(plot => plot.filename !== item.filename);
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

/**
 * Validates the format of the color entries in a SeriesColor array.
 * Each entry should be a tuple of [lineName: string, fillRgba: string].
 * @param colors - The array of colors to validate.
 * @returns true if all entries are valid; false otherwise.
 */
function validateSeriesColors(colors: SeriesColor[]): boolean {
    return colors.every(color => 
        Array.isArray(color) && 
        color.length === 2 && 
        typeof color[0] === 'string' && 
        typeof color[1] === 'string' && 
        /^rgba\(\d{1,3}, \d{1,3}, \d{1,3}, (0(\.\d+)?|1(\.0+)?)\)$/.test(color[1])
    );
}

// Array of supported file extensions
export const SUPPORTED_FILE_TYPES = ['.csv', '.json'];

// Create an instance of PlotTreeDataProvider
export const plotTreeDataProvider = new PlotTreeDataProvider();

// Define the type for DefaultColumnDef
export interface DefaultColumnDef {
    width: number;        // Width of grid columns
    sortable: boolean;    // Enable sorting for grid columns
    resizable: boolean;   // Enable resizing of grid columns
    filter: boolean;      // Enable filtering for grid columns
    editable: boolean;    // Enable editing for grid columns
}

// Define the type for GridOptions
export interface GridOptions {
    defaultColDef: DefaultColumnDef; // Default column definitions
    domLayout: 'normal' | 'autoHeight' | 'print'; // Layout mode
    enableCellTextSelection: boolean; // Enable text selection in cells
    rowBuffer: number;                // Number of rows rendered outside of viewport
    pagination: boolean;              // Enable pagination for the grid
    paginationPageSize: number;      // Number of rows per page in the grid
    suppressAnimationFrame: boolean; // Disable animation frame batching
    suppressColumnMoveAnimation: boolean; // Disable column move animation
    suppressCellFocus: boolean;      // Prevent focus outline on cells
    suppressColumnVirtualisation: boolean; // Disable virtual columns
    suppressRowTransform: boolean;   // Avoid transform-based row movement
    suppressRowVirtualisation: boolean; // Disable virtual rows
}

export const DEFAULT_GRID_OPTIONS : GridOptions = {
    defaultColDef : {
        width: 125,
        sortable: false,
        resizable: true,
        filter: true,
        editable: false,
    },
    domLayout: 'normal',
    enableCellTextSelection: false,
    rowBuffer: 10,
    pagination: false,
    paginationPageSize: 100000,
    suppressAnimationFrame: true,
    suppressColumnMoveAnimation: true,
    suppressCellFocus: true,
    suppressColumnVirtualisation: false,
    suppressRowTransform: true,
    suppressRowVirtualisation: false
};

/**
 * Contains all information required to pass to AG Grid for rendering.
 */

// Define the type for GridUserOptions
export interface GridUserOptions {
    enableColumnQuickFilter: boolean; // Enable column quick filter
    enableAutofitOnLoad: boolean;     // Enable autofit on load
}

export type GridInfo = {
    data: PlotFileData;
    gridOptions: GridOptions;
    userOptions: GridUserOptions;
};

// Type to define the settings available by the user
export class UserSettings {
    public readonly tickFont: string;
    public readonly gridStroke: string;
    public readonly plotWidth: number;
    public readonly plotHeight: number;
    public readonly seriesWidth: number;
    public readonly seriesColors: SeriesColor[];
    public readonly fileExtensions: string[];
    public readonly enumerateStrings: boolean;
    public readonly gridOptions: GridOptions;
    public readonly gridUserOptions: GridUserOptions;

    /**
     * Constructs a UserSettings instance, retrieving configuration values from the VS Code workspace settings.
     * 
     * @param vscode - Global VSCode import, optional parameter for unit test support. Defaults to requiring 'vscode'.
     */
    constructor(vscode : any = require('vscode')) {
        this.tickFont = this.getConfigurationValue(vscode, 'tickFont', '12px Arial');
        this.gridStroke = this.getConfigurationValue(vscode, 'gridStroke', '#333');
        this.plotWidth = this.getConfigurationValue(vscode, 'plotWidth', 800);
        this.plotHeight = this.getConfigurationValue(vscode, 'plotHeight', 400);
        this.seriesWidth = this.getConfigurationValue(vscode, 'seriesWidth', 2);
        this.seriesColors = this.getConfigurationValue(vscode, 'seriesColors', DEFAULT_COLORS);
        this.fileExtensions = this.getConfigurationValue(vscode, 'fileExtensions', SUPPORTED_FILE_TYPES);
        this.enumerateStrings = this.getConfigurationValue(vscode, 'enumerateStrings', true);

        const d = DEFAULT_GRID_OPTIONS;
        this.gridOptions = {
            defaultColDef: {
                width: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.width', d.defaultColDef.width),
                sortable: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.sortable', d.defaultColDef.sortable),
                resizable: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.resizable', d.defaultColDef.sortable),
                filter: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.filter', d.defaultColDef.filter),
                editable: this.getConfigurationValue(vscode, 'gridOptions.defaultColDef.editable', d.defaultColDef.editable),
            },
            domLayout: this.getConfigurationValue(vscode, 'gridOptions.domLayout', d.domLayout),
            enableCellTextSelection: this.getConfigurationValue(vscode, 'gridOptions.enableCellTextSelection', d.enableCellTextSelection),
            rowBuffer: this.getConfigurationValue(vscode, 'gridOptions.rowBuffer', d.rowBuffer),
            pagination: this.getConfigurationValue(vscode, 'gridOptions.pagination', d.pagination),
            paginationPageSize: this.getConfigurationValue(vscode, 'gridOptions.paginationPageSize', d.paginationPageSize),
            suppressAnimationFrame: this.getConfigurationValue(vscode, 'gridOptions.suppressAnimationFrame', d.suppressAnimationFrame),
            suppressColumnMoveAnimation: this.getConfigurationValue(vscode, 'gridOptions.suppressColumnMoveAnimation', d.suppressColumnMoveAnimation),
            suppressCellFocus: this.getConfigurationValue(vscode, 'gridOptions.suppressCellFocus', d.suppressCellFocus),
            suppressColumnVirtualisation: this.getConfigurationValue(vscode, 'gridOptions.suppressColumnVirtualisation', d.suppressColumnVirtualisation),
            suppressRowTransform: this.getConfigurationValue(vscode, 'gridOptions.suppressRowTransform', d.suppressRowTransform),
            suppressRowVirtualisation: this.getConfigurationValue(vscode, 'gridOptions.suppressRowVirtualisation', d.suppressRowVirtualisation),
        };
        this.gridUserOptions = {
            enableColumnQuickFilter: this.getConfigurationValue(vscode, 'gridUserOptions.enableColumnQuickFilter', false),
            enableAutofitOnLoad: this.getConfigurationValue(vscode, 'gridUserOptions.enableAutofitOnLoad', true)
        };
    }

    /**
     * Retrieves a configuration value from the VS Code workspace settings.
     * 
     * This method checks for the specified key in the 'vsplotter' configuration.
     * If the value is not defined, is an empty string, or is an empty array,
     * it returns the provided default value. For the 'seriesColors' key, it also
     * checks that each color entry is a tuple of length 2.
     * 
     * @param vscode - Global VSCode import, optional parameter for unit test support
     * @param key - The configuration key to retrieve.
     * @param defaultValue - The value to return if the key is not found or is invalid.
     * @returns The configuration value if valid; otherwise, the default value.
     */
    getConfigurationValue(vscode : any, key : string, defaultValue : any) {
        const value = vscode.workspace.getConfiguration('vsplotter').get(key, defaultValue);
        if (!value                                           ||
            (typeof value === 'string' && value.length <= 0) ||
            (Array.isArray(value) && value.length <= 0) ||
            (key === 'gridOptions' && value.pagination === undefined) || 
            (key === 'seriesColors' && !validateSeriesColors(value)))
        {
            return defaultValue;
        }

        return value;
    }
};

/**
 * Generates default plot options for uPlot.
 * @param title - The title of the plot
 * @param x - The label for the x-axis
 * @param y - An array of labels for the y-axis series
 * @returns PlotOptions object for uPlot
 */
export function toPlotOptions(
    settings: PlotSettings
): uPlot.Options {

    const userSettings : UserSettings = new UserSettings();

    let axes : uPlot.Axis[] = [
        { 
            label: settings.x,
            stroke: '#fff',
            ticks: { stroke: '#fff' },
            side: uPlot.Axis.Side.Bottom
        },
        ...settings.y.map((name, index) => ({
            label: name,
            stroke: '#fff',
            ticks: { stroke: '#fff', font: userSettings.tickFont },
            grid: { stroke: userSettings.gridStroke },
            side: index % 2 === 0 ? uPlot.Axis.Side.Left : uPlot.Axis.Side.Right
        }))
    ];

    let scales: ScalesConfig = {
        x: { time: false },
    };

    let series: uPlot.Series[] = [
        { label: settings.x }, // X axis
        ...settings.y.map((name, index) => {
            const colorIndex = index % userSettings.seriesColors.length;
            return {
                label: name,
                stroke: userSettings.seriesColors[colorIndex][0],
                fill: userSettings.seriesColors[colorIndex][1],
                width: userSettings.seriesWidth
            };
        })
    ];

    const opts : uPlot.Options | undefined = settings.opts;

    return {
        title: settings.title,
        id: opts?.id || 'chart',
        width: userSettings.plotWidth,
        height: userSettings.plotHeight,
        scales: opts?.scales || scales,
        series: opts?.series || series,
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
                let result: PlotFileData = {
                    headers: [],
                    rowData: []
                };

                // Assume the JSON structure is an array of objects
                if (Array.isArray(jsonData) && jsonData.length > 0) {
                    result.headers = Object.keys(jsonData[0]);
                    result.rowData = jsonData;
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

            let result: PlotFileData = parseCSVContent(data);
            resolve(result);
        });
    });
}

/**
 * Parses the content of a CSV string into headers and rows.
 * @param content - The CSV content as a string
 * @returns An object containing headers and rows parsed from the CSV content
 */
export function parseCSVContent(content: string): PlotFileData {
    let result : PlotFileData = {
        headers : [],
        rowData :[]
    };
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
            // Handle automatic row number row
            if (currentRow.length === 0) {
                if (result.headers.length === 0) {
                    currentRow.push(ROW_NUM_NAME);
                } else {
                    currentRow.push(String(result.rowData.length+1));
                }
            }
            currentRow.push(currentValue);
            currentValue = '';
        } else if (char === '\n' && !insideQuotes) {
            currentRow.push(currentValue);
            if (result.headers.length === 0) {
                result.headers.push(...currentRow);
            } else {
                // Convert currentRow to an object with header keys
                const rowObject = Object.fromEntries(
                    result.headers.map((key, index) => [key, currentRow[index] ?? ""])
                );
                result.rowData.push(rowObject);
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
        const rowObject = Object.fromEntries(
            result.headers.map((key, index) => [key, currentRow[index] ?? ""])
        );
        result.rowData.push(rowObject);
    }

    return result;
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
        const values = fileData.rowData.map(row => row[key]);
        if (values && values.length > 0) {
            if (!isNaN(Number(values[0]))) {
                result.data[key] = values.map(v => {
                    const num = Number(v);
                    return (isNaN(num) || v === "" || v === null) ? null : num;
                });
            } else {
                if (generateEnumLabels) {
                    const enumLabels = [...new Set(values)].sort();
                    result.data[key] = values
                        .filter(v => v !== null) // Filter out null values
                        .map(v => enumLabels.indexOf(v as string)); // Cast to string
                    result.labels[key] = enumLabels.filter(label => typeof label === 'string'); // Ensure only strings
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
    const options: uPlot.Options = toPlotOptions(settings);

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

    // Log an error if the data is invalid, but still return the info structure
    validateData(filename, plotData);

    return plotInfo;
}

/**
 * Validates the structure and content of the plot data.
 * 
 * This function checks if the provided data is a non-empty array and ensures that
 * the first element contains an array of X values. It also verifies that the X values
 * are not null and that each Y series has the same length as the X values.
 * 
 * @param filename - The name of the file from which the data was read, used for logging purposes.
 * @param data - The plot data to validate, expected to be in uPlot.AlignedData format.
 * 
 * @returns true if the data is valid; false otherwise.
 */
export function validateData(filename : string, data : any) {
    
    console.log(`Validating Data in ${filename}...`);

    if (!Array.isArray(data) || data.length === 0) {
        console.error("Data must be a non-empty array.");
        return false;
    }
  
    const xValues = data[0];
    if (!Array.isArray(xValues)) {
        console.error("First element of data must be an array of X values.");
        return false;
    }

    if (xValues.some(v => v === null))
    {
        console.error("X values must not be null");
        return false;  
    }
  
    for (let i = 1; i < data.length; i++) {
      if (!Array.isArray(data[i])) {
          console.error(`Y series ${i} is not an array.`);
          return false;
      }
      if (data[i].length !== xValues.length) {
          console.error(`Y series ${i} length (${data[i].length}) does not match X length (${xValues.length}).`);
          return false;
      }
    }
    
    console.log(`Data in ${filename} is valid.`);

    return true;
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
    vscode: any = require('vscode'),
    existingData?: PlotFileData
): Promise<PlotInfo> {
    const fileData = (existingData) ? existingData : await parseFile(filename);
    const columns = fileData.headers;
    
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
    const yColumns = await vscode.window.showQuickPick(columns, {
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
 * Gets all filenames from the workspace matching supported file types
 *
 * @param vscode - Global VSCode import, optional parameter for unit test support
 *
 * @returns A Promise that resolves to an array of unique filenames
 */
export async function getWorkspaceFilenames(vscode: any = require('vscode')): Promise<string[]> {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders) {
        return [];
    }

    const fileExtensions = new UserSettings().fileExtensions;
    const globPattern = `**/*{${fileExtensions.join(',')}}`;
    const files = await vscode.workspace.findFiles(globPattern);
    return files.map((file : vscode.Uri) => file.fsPath);
}

/**
 * Shows a quick pick with all unique files from the workspace
 *
 * @param vscode - Global VSCode import, optional parameter for unit test support
 * 
 * @returns A Promise that resolves to the selected file path or undefined if no selection was made
 */
export async function showFileQuickPick(vscode: any = require('vscode')): Promise<vscode.Uri | undefined> {
    const filenames = await getWorkspaceFilenames(vscode);
    
    if (filenames.length === 0) {
        vscode.window.showWarningMessage('No files have been loaded.');
        return undefined;
    }

    const fileItems = filenames.map(filename => ({
        label: path.basename(filename),
        description: filename,
    }));

    const selectedItem = await vscode.window.showQuickPick(fileItems, {
        placeHolder: 'Select a file',
        matchOnDescription: true
    });

    return selectedItem ? vscode.Uri.file(selectedItem.description) : undefined;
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
    const fileExtensions = new UserSettings().fileExtensions;
    const activeEditor = vscode.window.activeTextEditor;
    if (!activeEditor) {
        vscode.window.showInformationMessage(`No active file. Please open a supported file (${fileExtensions.join(', ')})`);
        return undefined;
    }

    const fileUri = activeEditor.document.uri;
    const fileExtension = path.extname(fileUri.fsPath).toLowerCase();

    if (!fileExtensions.includes(fileExtension)) {
        vscode.window.showErrorMessage(`The active file is not supported. Please open one of the following file types: ${fileExtensions.join(', ')}`);
        return undefined;
    }

    return fileUri;
}