import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

const uPlot = require('../lib/uPlot.min.js');

// Local data storage format
type PlotFileData = {
    [key: string] : (string | number)[];
};

// Expected uPlot Format
type PlotPoint = number | null;
type PlotSeriesData = PlotPoint[];
type PlotData = PlotSeriesData[];

type PlotOptions = {
    title: string,
    id: string,
    width: number,
    height: number,
    scales: {
        x: { time: boolean },
        y: { auto: boolean }
    },
    series: {
            label: string,
            stroke?: string, /* Line color */
            fill?: string /* Area fill color */
    }[],
    axes: {
            stroke: string, /* Axis line color */
            grid: { stroke: string }, /* Grid color */
            ticks: { stroke: string, font: string } /* Tick marks and labels color */
    }[],
    legend?: {
        show: boolean,
        position: string, // top, bottom, left, right
        labels: { color: string }
    },
};

type PlotSettings = {
    x: string;
    y: string[];
    opts?: PlotOptions;
};

type PlotInfo = {
    id : string,
    data : PlotData;
    opts : PlotOptions;
};

type SeriesColor = [ string, string ]; // Line color name, Fill rgba

const DEFAULT_COLORS: SeriesColor[] = [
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

// Create a default options object from the given settings
function defaultPlotOptions(title : string, x : string, y : string[]) : PlotOptions { return  {
    title: title,
    id: 'chart',
    width: 800,
    height: 400,
    scales: {
        x: { time: false },
        y: { auto: true },
    },
    series: [{label: x}].concat(y.map((name, index) => {
        const colorIndex = index % DEFAULT_COLORS.length;
        return {
            label: name,
            stroke: DEFAULT_COLORS[colorIndex][0],
            fill: DEFAULT_COLORS[colorIndex][1]
        };
    })),
    axes: new Array(y.length + 1).fill({
        stroke: '#fff',
        grid: { stroke: '#333' },
        ticks: { stroke: '#fff', font: '12px Arial' },
    }),
    legend: {
        show: true,
        position: 'top',
        labels: {
            color: '#fff'
        }
    }
    };
}

// Convert a single value to a point for plotting
function convertToPoint(strOrNumber : string | number) : PlotPoint {
    let value = Number(strOrNumber) || null;
    return value;
}

// Convert local file data into series data
function createPlotData(fileData : PlotFileData, settings : PlotSettings) : PlotData {
    let data : PlotData = [];
    const keys : string[] = Object.keys(fileData);
    
    if (keys.includes(settings.x)) {
        data.push(fileData[settings.x].map(str => convertToPoint(str)));
        settings.y.forEach(name => {
            if (keys.includes(name)) {
                data.push(fileData[name].map(str => convertToPoint(str)));
            }
            else {
                console.error(`Invalid Plot Settings, "${name}" not found in data`);
            }
        });
    }
    else {
        console.error(`Invalid Plot Settings, "${settings.x}" not found in data`);
    }
    return data;
} 

// Read a file asynchronously
function readFile(filePath : string) : string {
    let fileData : string = "";
    fs.readFile(filePath, 'utf8', (err, data) => {
        if (err) {
            console.error("Error reading file:", err);
        }
        fileData = data;
        return;
    });
    return fileData;
} 

// Parse CSV Content into local file data
function parseCSV(filePath: string): PlotFileData {
  
  // Read the file content
  const result: PlotFileData = {};
  const csvContent: string = fs.readFileSync(filePath, "utf8");
  const lines: string[] = csvContent.split("\n");
  
  // Return early if no data is available
  if (lines.length < 2) {
    return result;
  }

  // Extract headers from the first line
  const headers = lines[0].split(",").map((header) => header.trim());
  headers.forEach((header) => {
    result[header] = [];
  });

  // Iterate through each line after the header
  for (let i = 1; i < lines.length; i++) {
    const columns: string[] = lines[i].split(",").map((value) => value.trim());

    // Add each value to the corresponding column array
    if (columns.length === headers.length) {
        headers.forEach((header, index) => {
            result[header].push(columns[index]);
        });
    }
    else {
        console.error(`Skipping invalid row ${i}`);
    }
  }

  return result;
}

// Helper function to create a uPlot object
function createPlot( filenameOrData : string | PlotFileData, settings : PlotSettings) : PlotInfo {
    const fileData : PlotFileData = (typeof filenameOrData === 'string') ? 
        parseCSV(filenameOrData) : filenameOrData;
    const options = defaultPlotOptions(settings.y.join(', '), settings.x, settings.y);
    const data : PlotData = createPlotData(fileData, settings);
    return { 
        id : 'chart',
        data : data,
        opts : options
    };
}

export function activate(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showChart', async () => {
            const panel = vscode.window.createWebviewPanel(
                'uPlotChart',
                'uPlot Chart',
                vscode.ViewColumn.One,
                {
                    enableScripts: true
                }
            );

            // Handle messages sent from the webview
            panel.webview.onDidReceiveMessage(message => {
                switch (message.command) {
                    case 'readData':
                        vscode.window.showInformationMessage("READING DATA NOW");
                        // Read the data from the file and create the plot
                        const plot = createPlot(path.join(context.extensionPath, 'media', 'sampledata.csv'), {
                            x: 'X',
                            y: ['Sin(x)']
                        });

                        // Send processed data back to webview
                        panel.webview.postMessage({ command : 'showPlot', data : plot });
                    break;
                }
            });

            const extensionRoot = panel.webview.asWebviewUri(
                vscode.Uri.file(context.extensionPath));
            panel.webview.html = getWebviewContent(extensionRoot);
        })
    );
}

function getWebviewContent(extensionRoot: vscode.Uri) {
    return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Chart Webview</title>
        <link rel="stylesheet" href="${extensionRoot}/lib/uPlot.min.css">
    <style>
       #chart {
            width: 800px;
            height: 400px;
        }
        body {
            background-color: #000; /* Dark background for high contrast */
            color: #fff; /* Light text color for contrast */
            margin: 0;
            padding: 0;
            font-family: Arial, sans-serif;
        }
    </style>
    </head>
    <body>
        <div id="chart"></div>
        <h1>Hello from Webview</h1>
        <script>
            const vscode = acquireVsCodeApi();
            window.addEventListener('load', () => {
                vscode.postMessage({ command: 'readData', data: 'sampledata.csv' });
            });
            window.addEventListener('message', event => {
                const message = event.data;
                if (message.command === 'showPlot') {
                    const opts = event.data.opts;
                    const data = event.data.data;
                    console.log(opts);
                    console.log(data);
                    const plot = new uPlot(opts, data, document.getElementById(data.id));
                }
            });
        </script>
        <script src="${extensionRoot}/lib/uPlot.min.js"></script>
        <script src="${extensionRoot}/media/uPlot.wrapper.js"></script>
    </body>
    </html>
    `;
}

export function deactivate() {}