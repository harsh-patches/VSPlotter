import * as fs from 'fs';

// Local data storage format from parsed file
/**
 * Represents the structure of plot file data.
 * Each key is a column name, and its value is an array of string data.
 */
export type PlotFileData = {
    [key: string] : string[];
};

// Intermediate data format (strings parsed to floats)
export type PlotPoint = number | null;
export type PlotSeries = PlotPoint[];
export type PlotSeriesData = {
    [key: string] : PlotPoint[];
};

// 
/**
 * Enumeration labels for a single column
 * Represents a mapping of enumeration indices to their string values.
 */
export type EnumMap = { 
    [key: number] : string 
};

/**
 * Defines labels for enumerated axes in a file
 */
export type EnumLabels = { 
    [key: string] : EnumMap
};

/**
 * Defines the structure for enumerated plot data.
 * @property data - Parsed and potentially enumerated data for each column.
 * @property labels - Optional enumeration maps for non-numeric columns.
 */
export type EnumeratedData = {
    data : PlotSeriesData,
    labels : EnumLabels
};

export type PlotOptions = {
    title: string;
    id: string;
    width: number;
    height: number;
    scales: {
        x: { time: boolean };
        y: { auto: boolean };
    };
    series: Array<{
        label: string;
        stroke?: string;
        fill?: string;
    }>;
    axes: Array<{
        stroke: string;
        grid: { stroke: string };
        ticks: { stroke: string; font: string };
    }>;
    legend: {
        show: boolean;
        position: string;
        labels: { color: string };
    };
};

export type PlotSettings = {
    x: string;
    y: string[];
    opts?: PlotOptions;
};

// Expected uPlot Format (nested arrays)
export type PlotData = PlotSeriesData[];

// Information required to pass to uPlot
export type PlotInfo = {
    data : PlotData;
    opts : PlotOptions;
};

// Line color name, Fill rgba
export type SeriesColor = [ string, string ]; 

// Default colors for series
export const DEFAULT_COLORS : SeriesColor[] = [
    ['Blue', 'rgba(0, 0, 255, 0.2)'],
    ['Red', 'rgba(255, 0, 0, 0.2)'],
    ['Green', 'rgba(0, 128, 0, 0.2)'],
    ['Purple', 'rgba(128, 0, 128, 0.2)'],
    ['Orange', 'rgba(255, 165, 0, 0.2)'],
    ['Maroon', 'rgba(128, 0, 0, 0.2)'],
    ['Aqua', 'rgba(0, 255, 255, 0.2)'],
    ['Lime', 'rgba(0, 255, 0, 0.2)'],
    ['White', 'rgba(255, 255, 255, 0.2)'],
    ['Olive', 'rgba(128, 128, 0, 0.2)'],
    ['Fuchsia', 'rgba(255, 0, 255, 0.2)'],
    ['Navy', 'rgba(0, 0, 128, 0.2)'],
    ['Silver', 'rgba(192, 192, 192, 0.2)'],
    ['Teal', 'rgba(0, 128, 128, 0.2)'],
    ['Yellow', 'rgba(255, 255, 0, 0.2)'],
    ['Cyan', 'rgba(0, 255, 255, 0.2)'],
    ['Magenta', 'rgba(255, 0, 255, 0.2)'],
    ['Indigo', 'rgba(75, 0, 130, 0.2)'],
    ['Turquoise', 'rgba(64, 224, 208, 0.2)'],
    ['Violet', 'rgba(238, 130, 238, 0.2)']
];

export type AxisConfig = {
    stroke: string;
    grid: { stroke: string };
    ticks: { stroke: string; font: string };
    values?: (u: any, vals: number[], space: number) => number[];
    labels?: (u: any, vals: number[], space: number) => string[];
};

/**
 * Generates default plot options for uPlot.
 * @param title - The title of the plot
 * @param x - The label for the x-axis
 * @param y - An array of labels for the y-axis series
 * @param enumLabels - Optional enumeration labels for axes
 * @returns PlotOptions object for uPlot
 */
export function defaultPlotOptions(
    title: string, 
    x: string, 
    y: string[], 
    enumLabels?: EnumLabels
): PlotOptions {
    const axesConfig: AxisConfig = {
        stroke: '#fff',
        grid: { stroke: '#333' },
        ticks: { stroke: '#fff', font: '12px Arial' }
    };
    let axes : Array< AxisConfig > = new Array(y.length + 1).fill(axesConfig);

    if (enumLabels) {
        y.forEach((column, index) => {
            if (enumLabels[column]) {
                const enumKeys = Object.keys(enumLabels[column]).map(Number);
                axes[index + 1].values = (u: any, vals: number[], space: number) => enumKeys;
                axes[index + 1].labels = (u: any, vals: number[], space: number) => 
                    vals.map(v => enumLabels[column][v] || v.toString());
            }
        });
    }

    return {
        title: title,
        id: 'chart',
        width: 800,
        height: 400,
        scales: {
            x: { time: false },
            y: { auto: true }
        },
        series: [{ label: x }].concat(y.map((name, index) => {
            const colorIndex = index % DEFAULT_COLORS.length;
            return {
                label: name,
                stroke: DEFAULT_COLORS[colorIndex][0],
                fill: DEFAULT_COLORS[colorIndex][1]
            };
        })),
        axes: axes,
        legend: {
            show: true,
            position: 'top',
            labels: {
                color: '#fff'
            }
        }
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
 * Converts PlotFileData into EnumeratedData, handling both numeric and non-numeric values.
 * @param csvData - The input PlotFileData object
 * @returns An EnumeratedData object with parsed and enumerated data
 */
export function enumerateData(csvData: PlotFileData): EnumeratedData {
    const result: EnumeratedData = { data: {}, labels: {} };

    for (const [key, values] of Object.entries(csvData)) {
        if (!isNaN(Number(values[0]))) {
            result.data[key] = values.map(v => Number(v) || null);
        } else {
            const uniqueValues = [...new Set(values)].sort();
            const enumMap: EnumMap = Object.fromEntries(uniqueValues.map((v, i) => [i, v]));
            result.data[key] = values.map(v => uniqueValues.indexOf(v));
            result.labels[key] = enumMap;
        }
    }

    return result;
}

