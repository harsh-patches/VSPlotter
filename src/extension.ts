import * as vscode from 'vscode';
import * as path from 'path';
import { PlotSettings, PlotInfo, GridInfo, createPlotInfo, createCustomPlot,
         PlotTreeItem, plotTreeDataProvider, showFileQuickPick,
         PlotFileData, UserSettings, parseFile} from './vsplotter';
import * as fs from 'fs';

export function activate(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showSampleChart', async () => {
            const panel = vscode.window.createWebviewPanel(
                'uPlotChart',
                'Sample Plot',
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
                            const info : PlotInfo = await createPlotInfo(file, settings, new UserSettings().enumerateStrings);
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

    // Get a file path from an optional argument
    function getFilePath(arg: vscode.Uri | string | PlotTreeItem | undefined) {
        let filePath = '';
        if (arg) {
            if (typeof arg === 'string') {
                filePath = arg;
            } else if (typeof (arg as vscode.Uri).fsPath === 'string') {
                filePath = (arg as vscode.Uri).fsPath;
            } else if (typeof (arg as PlotTreeItem).filename === 'string') {
                filePath = (arg as PlotTreeItem).filename ?? '';
            }
        }
        return filePath;   
    }
    
    // Create a chart with different possible arguments
    async function createChart(arg: vscode.Uri | string | PlotTreeItem | undefined = undefined, 
                               settings: PlotSettings | undefined = undefined,
                               existingData: PlotFileData | undefined = undefined) {
            try {
                let filePath = getFilePath(arg);
                if (filePath.length < 1 && !existingData) { 
                    return; 
                }

                let plotInfo: PlotInfo | null = null;
                const userSettings = new UserSettings();
                if (settings && settings.x && settings.y) {
                    plotInfo = await createPlotInfo(filePath, settings, userSettings.enumerateStrings, existingData);
                } else {
                    plotInfo = await createCustomPlot(filePath, userSettings.enumerateStrings, vscode, existingData);
                }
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
        };

    async function createNewChart(settings: PlotSettings | undefined) {
        const uri: vscode.Uri | undefined = await showFileQuickPick();
        if (uri) {
            const fileData: PlotFileData = await parseFile(uri.fsPath);
            if (fileData) { 
                if (settings && PlotSettings.isValid(settings)) {
                    if (settings.appliesTo(fileData)) {
                        createChart(uri, settings, fileData);
                    } else {
                        const basename = path.basename(uri.fsPath);
                        vscode.window.showErrorMessage(`The selected settings do not apply to ${basename}`);
                    }
                } else {
                    // Prompt the user to select the settings
                    createChart(uri, undefined, fileData);
                }
            }
        }
    }

    async function createAGGrid(arg: vscode.Uri | string | PlotTreeItem | undefined = undefined, 
                                existingData: PlotFileData | undefined = undefined) {
        let filePath = getFilePath(arg);
        const fileData = (filePath.length > 1) ? await parseFile(filePath) : existingData;

        if (fileData) { 
            // Create a webview panel with the file data
            const panel = vscode.window.createWebviewPanel(
                'AGGrid',
                (filePath.length > 1) ? path.basename(filePath) : "New Grid Table",
                vscode.ViewColumn.One,
                {
                    enableScripts: true,
                    localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))]
                }
            );

            const userSettings = new UserSettings();
            const gridInfo : GridInfo = {
                data : fileData,
                gridOptions : userSettings.gridOptions,
                userOptions : userSettings.gridUserOptions
            };

            panel.webview.onDidReceiveMessage(async message => {
                switch (message.command) {
                    case 'initComplete':
                        try {
                            panel.webview.postMessage({ command: 'createGrid', data: gridInfo });
                            plotTreeDataProvider.addItem(filePath);
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error loading Grid: ${errorMessage}`);
                        }
                        break;
                    case 'plotFromGrid':
                        try {
                            const settings : PlotSettings  = new PlotSettings(message.data.x, message.data.y);
                            createChart(filePath, settings, fileData);
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error create Plot from Grid: ${errorMessage}`);
                        }
                        break;
                }
            });

            const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
                path.join(context.extensionPath, 'media'))).toString();

            // Read the HTML content from grid.html
            const htmlFilePath = path.join(context.extensionPath, 'media', 'grid.html');
            fs.readFile(htmlFilePath, 'utf8', (err, htmlContent) => {
                if (err) {
                    vscode.window.showErrorMessage(`Error loading HTML file: ${err.message}`);
                    return;
                }
                // Replace the media URI in the HTML content
                let updatedHtmlContent = htmlContent.replace(/.\/lib\//g, mediaUri + '/lib/');
                updatedHtmlContent = updatedHtmlContent.replace(/.\/darktheme.css/g, mediaUri + '/darktheme.css');
                updatedHtmlContent = updatedHtmlContent.replace(/.\/plot-standalone.js/g, mediaUri + '/plot-standalone.js');
                panel.webview.html = updatedHtmlContent;
            });
        }
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createChart',  createChart));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createNewChart',  createNewChart));

    // Register the plotTreeDataProvider
    const treeView = vscode.window.createTreeView('vsplotterPlots', {
        treeDataProvider: plotTreeDataProvider,
        showCollapseAll: true
    });

    // Add the treeView to subscriptions so it gets disposed automatically
    context.subscriptions.push(treeView);

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.deleteItem', (item: PlotTreeItem) => {
            plotTreeDataProvider.deleteItem(item);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createAGGrid',  createAGGrid));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showSampleGrid', async () => {
            createAGGrid(path.join(context.extensionPath, 'media', 'sampledata.csv'));
        }
    ));    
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