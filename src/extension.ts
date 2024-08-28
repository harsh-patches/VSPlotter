import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as uplot from 'uplot';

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

            vscode.window.showInformationMessage("VSCode: " + uplot.isVsCodeEnvironment());

            // Handle messages sent from the webview
            panel.webview.onDidReceiveMessage(message => {
                switch (message.command) {
                    case 'initComplete':
                        vscode.window.showInformationMessage("Loading sample data");
                        panel.webview.postMessage({ command : 'createPlot', data : sampleDataUri });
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
    <title>uPlot Chart</title>
    <link rel="stylesheet" href="${mediaUri}/uPlot.min.css">
    <link rel="stylesheet" href="${mediaUri}/uPlot.darktheme.css">
</head>
<body>
    <script src="${mediaUri}/uPlot.min.js"></script>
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
    <script src="${mediaUri}/uPlot.wrapper.js"></script>
    <script>setupDocument();</script>
</body>
</html>`;
};

export function deactivate() {}