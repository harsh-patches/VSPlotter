import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

function parseCSV(filename: string): Promise<{ [key: string]: number[] }> {
    return new Promise((resolve, reject) => {
        fs.readFile(filename, 'utf8', (err, data) => {
            if (err) {
                reject(err);
                return;
            }

            const lines = data.split('\n');
            const headers = lines[0].split(',').map(header => header.trim());
            const result: { [key: string]: number[] } = {};

            headers.forEach(header => {
                result[header] = [];
            });

            for (let i = 1; i < lines.length; i++) {
                const values = lines[i].split(',');
                if (values.length === headers.length) {
                    headers.forEach((header, index) => {
                        result[header].push(Number(values[index]));
                    });
                }
            }

            resolve(result);
        });
    });
}

export function activate(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showChart', async () => {
            const panel = vscode.window.createWebviewPanel(
                'uPlotChart',
                'uPlot Chart',
                vscode.ViewColumn.One,
                {
                    enableScripts: true,
                    localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))]
                }
            );

            const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
                path.join(context.extensionPath, 'media'))).toString();

            const sampleDataUri = panel.webview.asWebviewUri(vscode.Uri.file(
                path.join(mediaUri, 'sampledata.csv'))).toString();

            // Handle messages sent from the webview
            panel.webview.onDidReceiveMessage(async message => {
                switch (message.command) {
                    case 'initComplete':
                        vscode.window.showInformationMessage("Loading sample data");
                        try {
                            const csvData = await parseCSV(path.join(context.extensionPath, 'media', 'sampledata.csv'));
                            const plotData = {
                                data: csvData,
                                settings: { x: 'X', y: ['Sin(x)'] }
                            };
                            panel.webview.postMessage({ command: 'createPlot', data: plotData });
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error loading CSV: ${errorMessage}`);
                        }
                        break;
                }
            });

            panel.webview.html = getWebviewContent(mediaUri);
        })
    );
}

function getWebviewContent(mediaUri: string) { return `
<!DOCTYPE html>
<html lang="en">
    <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Chart</title>
    <link rel="stylesheet" href="${mediaUri}/lib/uplot.min.css">
    <link rel="stylesheet" href="${mediaUri}/darktheme.css">
</head>
<body>
    <script src="${mediaUri}/lib/uplot.min.js"></script>
    <div id="browse" class="hidden">
        <p>Select a CSV file to create a chart</p>
        <input type="file" id="fileInput">
    </div>
    <form id="chartOptions" class="hidden">
        <label for="xselect">X-Axis:</label>
        <select name="xselect", id="xselect"></select><br>
        <label for="yselect">Y-Axis:</label>
        <select name="yselect" id="yselect"></select><br>
        <button type="submit">Update</button>
    </form>
    <div id="chart"></div>
    <script src="${mediaUri}/uplot.wrapper.js"></script>
    <script>setupDocument();</script>
</body>
</html>`;
};

export function deactivate() {}