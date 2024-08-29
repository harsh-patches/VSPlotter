import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { PlotSettings, PlotInfo, createPlotInfo } from './vsplotter';

export function activate(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showChart', async () => {
            const panel = vscode.window.createWebviewPanel(
                'uPlotChart',
                'Sample Chart',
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
                        try {
                            vscode.window.showInformationMessage("Loading sample data");
                            const file: string = path.join(context.extensionPath, 'media', 'sampledata.csv');
                            const settings : PlotSettings  = { x: 'X', y : ['Sin(x)', 'Cos(x)'] };
                            const info : PlotInfo = await createPlotInfo(file, settings);
                            panel.webview.postMessage({ command: 'createPlot', data: info });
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
    <title>Sample Chart</title>
    <link rel="stylesheet" href="${mediaUri}/lib/uplot.min.css">
    <link rel="stylesheet" href="${mediaUri}/darktheme.css">
</head>
<body>
    <div id="chart"></div>
    <script src="${mediaUri}/lib/uplot.min.js"></script>
    <script>
        let chart = null;
        const vscode = acquireVsCodeApi();
        function createPlot(plotInfo) {
            const { data, opts } = plotInfo;
            if (chart) {
                chart.destroy();
            }
            chart = new uPlot(opts, data, document.getElementById(opts.id));
        }
        window.addEventListener('message', event => {
            const message = event.data;
            switch (message.command) {
                case 'createPlot':
                    createPlot(message.data);
                    break;
            }
        });
        vscode.postMessage({ command: 'initComplete' });
    </script>
</body>
</html>`;
};

export function deactivate() {}