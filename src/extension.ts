import * as vscode from 'vscode';
import * as path from 'path';
import { PlotSettings, PlotInfo, createPlotInfo, getActiveFile, 
        createCustomPlot, PlotTreeItem, plotTreeDataProvider } from './vsplotter';

export function activate(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showSampleChart', async () => {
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
                            const file: string = path.join(context.extensionPath, 'media', 'sampledata.csv');
                            const settings : PlotSettings  = new PlotSettings('X', ['Sin(x)', 'EnumTest']);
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
    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createChart', async (uri: vscode.Uri | undefined = undefined, 
                                                                        settings: PlotSettings | undefined = undefined) => {
            try {
                const filePath = (uri) ? uri.fsPath : getActiveFile()?.fsPath || '';
                if (filePath.length < 1) { return; }

                const plotInfo = (settings && settings.x && settings.y) ? await createPlotInfo(filePath, settings) : await createCustomPlot(filePath);
                const filename = path.basename(filePath);
                if (plotInfo) {
                    const panel = vscode.window.createWebviewPanel(
                            'uPlotChart',
                            `${filename}: ${plotInfo.settings.title}`,
                            vscode.ViewColumn.One,
                            {
                                enableScripts: true,
                                localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))]
                            }
                        );

                        const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
                            path.join(context.extensionPath, 'media'))).toString();

                        panel.webview.onDidReceiveMessage(async message => {
                            switch (message.command) {
                                case 'initComplete':
                                    try {
                                        panel.webview.postMessage({ command: 'createPlot', data: plotInfo });
                                    } catch (error) {
                                        const errorMessage = error instanceof Error ? error.message : String(error);
                                        vscode.window.showErrorMessage(`Error loading CSV: ${errorMessage}`);
                                    }
                                    break;
                            }
                        });

                        panel.webview.html = getWebviewContent(mediaUri);
                }
            } catch (error) {
                // Error is already shown to user in createChart
                console.error('Error in createChart:', error);
            }
        })
    );

    // Register the plotTreeDataProvider
    const treeView = vscode.window.createTreeView('vsplotterPlots', {
        treeDataProvider: plotTreeDataProvider
    });

    // Add the treeView to subscriptions so it gets disposed automatically
    context.subscriptions.push(treeView);

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.deleteItem', (item: PlotTreeItem) => {
            plotTreeDataProvider.deleteItem(item);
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
    <link rel="stylesheet" href="${mediaUri}/lib/uPlot.min.css">
    <link rel="stylesheet" href="${mediaUri}/darktheme.css">
</head>
<body>
    <div id="chart"></div>
    <script src="${mediaUri}/lib/uPlot.iife.min.js"></script>
    <script>
        let chart = null;
        const vscode = acquireVsCodeApi();

        function configureEnums(info) {
            if (info.enumLabels) {
                info.settings.y.forEach((name, index) => {
                    info.opts.axes[index + 1].scale = name;
                    info.opts.series[index + 1].scale = name;
                    info.opts.scales[name] = { values: (u, vals) => vals };

                    const enumLabels = info.enumLabels ? info.enumLabels[name] : null;
                    if (enumLabels) {
                        const size = Math.max(...enumLabels.map(v => v.length * 10));
                        const convertFunc = (u, vals) => vals.map(v => enumLabels[v] || "");
                        info.opts.axes[index + 1].size = size;
                        info.opts.axes[index + 1].values = convertFunc;
                        info.opts.scales[name] = {
                            range: [0, enumLabels.length - 1],
                            values: convertFunc
                        };
                    } else {
                        const yData = info.data[index + 1].map(v => Number(v));
                        info.opts.scales[name] = { range: [Math.min(...yData), Math.max(...yData)] };
                    }
                });
            }
        }

        function createPlot(info) {
            if (chart) {
                chart.destroy();
            }
            configureEnums(info);
            chart = new uPlot(info.opts, info.data, document.getElementById(info.opts.id));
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