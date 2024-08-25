import * as vscode from 'vscode';
import * as path from 'path';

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

            const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
                path.join(context.extensionPath, 'media')));

            panel.webview.html = getWebviewContent(mediaUri);
        })
    );
}

function getWebviewContent(mediaUri: vscode.Uri) {
    return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Chart Webview</title>
        <link rel="stylesheet" href="${mediaUri}/uPlot.min.css">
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
        <script src="${mediaUri}/uPlot.min.js"></script>
        <script src="${mediaUri}/uPlot.wrapper.js"></script>
    </body>
    </html>
    `;
}

export function deactivate() {}