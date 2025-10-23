import * as vscode from 'vscode';
import * as path from 'path';
import { PlotSettings, PlotInfo, GridInfo, createPlotInfo, createCustomPlot,
         PlotTreeItem, plotTreeDataProvider, showFileQuickPick,
         PlotFileData, UserSettings, parseFile, parseCSVHeadersOnly, ParseProgress,
         AutoPlotConfig, createAllSavedPlotsForFile, getWorkspaceFilenames} from './vsplotter';
import * as fs from 'fs';

export async function activate(context: vscode.ExtensionContext) {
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

            const htmlFilePath = path.join(context.extensionPath, 'media', 'chart.html');
            panel.webview.html = getWebviewContentFromFile(mediaUri, htmlFilePath);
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

    function generateFilePattern(filename: string): string {
        const ext = path.extname(filename).toLowerCase();
        
        // Create a pattern that matches files with the same extension
        // and similar naming patterns
        const basename = path.basename(filename, ext);
        
        // Escape special regex characters in the basename
        const escapedBasename = basename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        
        // Create a pattern that matches files with similar names and the same extension
        return `.*${escapedBasename}.*\\${ext}$`;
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
                
                // Define progress options for file parsing
                const progressOptions = {
                    onProgress: (progress: ParseProgress) => {
                        vscode.window.setStatusBarMessage(
                            `Parsing ${path.basename(filePath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                            1000
                        );
                    }
                };
                
                if (settings && settings.x && settings.y) {
                    plotInfo = await createPlotInfo(filePath, settings, userSettings.enumerateStrings, existingData, progressOptions);
                } else {
                    plotInfo = await createCustomPlot(filePath, userSettings.enumerateStrings, vscode, existingData, progressOptions);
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

                        const htmlFilePath = path.join(context.extensionPath, 'media', 'chart.html');
                        panel.webview.html = getWebviewContentFromFile(mediaUri, htmlFilePath);
                }
            } catch (error) {
                // Error is already shown to user in createChart
                console.error('Error in createChart:', error);
            }
        };

    async function createNewChart(settings: PlotSettings | undefined) {
        // Get all available files
        const filenames = await getWorkspaceFilenames(vscode);
        
        if (filenames.length === 0) {
            vscode.window.showWarningMessage('No supported files found in workspace.');
            return;
        }

        // Create file items for multi-select
        const fileItems = filenames.map(filename => ({
            label: path.basename(filename),
            description: filename,
            filename: filename
        }));

        // Show multi-select dialog
        const selectedItems = await vscode.window.showQuickPick(fileItems, {
            placeHolder: 'Select one or more files to create plots from',
            canPickMany: true,
            matchOnDescription: true
        });

        if (!selectedItems || selectedItems.length === 0) {
            return;
        }

        // Process each selected file
        let successCount = 0;
        let errorCount = 0;
        const errors: string[] = [];

        for (const item of selectedItems) {
            try {
                const uri = vscode.Uri.file(item.filename);
                
                // First, parse only the headers to validate settings
                const headers = await parseCSVHeadersOnly(uri.fsPath);
                const headerData: PlotFileData = { headers, rowData: [] };
                
                if (settings && PlotSettings.isValid(settings)) {
                    // Check if settings apply to the headers before parsing the full file
                    if (settings.appliesTo(headerData)) {
                        // Settings are valid, now parse the full file with progress reporting
                        const fileData: PlotFileData = await parseFile(uri.fsPath, {
                            onProgress: (progress: ParseProgress) => {
                                vscode.window.setStatusBarMessage(
                                    `Parsing ${path.basename(uri.fsPath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                                    1000
                                );
                            }
                        });
                        createChart(uri, settings, fileData);
                        successCount++;
                    } else {
                        const basename = path.basename(uri.fsPath);
                        const errorMsg = `Settings do not apply to ${basename}. Required columns: ${settings.x}, ${settings.y.join(', ')}`;
                        errors.push(errorMsg);
                        errorCount++;
                    }
                } else {
                    // No settings provided, parse full file and prompt for settings
                    const fileData: PlotFileData = await parseFile(uri.fsPath, {
                        onProgress: (progress: ParseProgress) => {
                            vscode.window.setStatusBarMessage(
                                `Parsing ${path.basename(uri.fsPath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                                1000
                            );
                        }
                    });
                    createChart(uri, undefined, fileData);
                    successCount++;
                }
            } catch (error) {
                const errorMsg = `Error parsing ${path.basename(item.filename)}: ${error}`;
                errors.push(errorMsg);
                errorCount++;
            }
        }

        // Show summary message
        if (successCount > 0 && errorCount === 0) {
            vscode.window.setStatusBarMessage(`Successfully created plots for ${successCount} file(s).`, 3000);
        } else if (successCount > 0 && errorCount > 0) {
            vscode.window.showWarningMessage(`Created plots for ${successCount} file(s), but ${errorCount} file(s) had errors.`);
        } else {
            vscode.window.showErrorMessage(`Failed to create plots for all ${selectedItems.length} selected file(s).`);
        }

        // Show detailed errors if any
        if (errors.length > 0) {
            const errorDetails = errors.join('\n');
            vscode.window.showErrorMessage(`Errors encountered:\n${errorDetails}`);
        }
    }

    async function createAGGrid(arg: vscode.Uri | string | PlotTreeItem | undefined = undefined, 
                                existingData: PlotFileData | undefined = undefined) {
        let filePath = getFilePath(arg);
        const fileData = (filePath.length > 1) ? await parseFile(filePath, {
            onProgress: (progress: ParseProgress) => {
                vscode.window.setStatusBarMessage(
                    `Parsing ${path.basename(filePath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                    1000
                );
            }
        }) : existingData;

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

    // Initialize the file explorer in the background (non-blocking)
    plotTreeDataProvider.initialize().catch(error => {
        console.error('Error initializing file explorer:', error);
    });

    // Register the plotTreeDataProvider
    const treeView = vscode.window.createTreeView('vsplotterPlots', {
        treeDataProvider: plotTreeDataProvider,
        showCollapseAll: true,
        manageCheckboxStateManually: false
    });

    // Add the treeView to subscriptions so it gets disposed automatically
    context.subscriptions.push(treeView);
    
    // Add plotTreeDataProvider to subscriptions for proper disposal
    context.subscriptions.push(plotTreeDataProvider);

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.deleteItem', (item: PlotTreeItem) => {
            plotTreeDataProvider.deleteItem(item);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.refreshExplorer', async () => {
            await plotTreeDataProvider.initialize();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createAGGrid',  createAGGrid));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showSampleGrid', async () => {
            createAGGrid(path.join(context.extensionPath, 'media', 'sampledata.csv'));
        }
    ));

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.saveConfigToFile', async () => {
            try {
                // Get current auto-plot configurations
                const currentConfigs = (plotTreeDataProvider as any)._autoPlotConfigs;
                
                if (!currentConfigs || currentConfigs.length === 0) {
                    vscode.window.showWarningMessage('No auto-plot configurations found to save.');
                    return;
                }

                // Merge all configurations into a single object and deduplicate settings
                const mergedConfig: AutoPlotConfig = {};
                for (const config of currentConfigs) {
                    for (const [pattern, settingsArray] of Object.entries(config)) {
                        if (!mergedConfig[pattern]) {
                            mergedConfig[pattern] = [];
                        }
                        
                        // Add settings that don't already exist (deduplicate by JSON string)
                        for (const settings of settingsArray as any[]) {
                            const settingsJson = JSON.stringify(settings);
                            const alreadyExists = mergedConfig[pattern].some(existing => 
                                JSON.stringify(existing) === settingsJson
                            );
                            
                            if (!alreadyExists) {
                                mergedConfig[pattern].push(settings);
                            }
                        }
                    }
                }

                // Show save dialog
                const uri = await vscode.window.showSaveDialog({
                    defaultUri: vscode.Uri.file('vsplotter.json'),
                    filters: {
                        'JSON Files': ['json'],
                        'All Files': ['*']
                    }
                });

                if (uri) {
                    const configJson = JSON.stringify(mergedConfig, null, 2);
                    await vscode.workspace.fs.writeFile(uri, Buffer.from(configJson, 'utf8'));
                    vscode.window.showInformationMessage(`Auto-plot configuration saved to ${path.basename(uri.fsPath)}`);
                }
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to save configuration: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.loadConfigFromFile', async () => {
            try {
                // Show open dialog
                const uri = await vscode.window.showOpenDialog({
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    filters: {
                        'JSON Files': ['json'],
                        'All Files': ['*']
                    }
                });

                if (uri && uri.length > 0) {
                    const fileUri = uri[0];
                    const fileData = await vscode.workspace.fs.readFile(fileUri);
                    const configText = Buffer.from(fileData).toString('utf8');
                    const config: AutoPlotConfig = JSON.parse(configText);

                    // Validate the configuration
                    const provider = plotTreeDataProvider as any;
                    if (provider.validateAutoPlotConfig && provider.validateAutoPlotConfig(config)) {
                        // Load the configuration
                        provider._autoPlotConfigs = [config];
                        
                        // Re-apply configurations to all files
                        provider.applyAutoPlotConfigsToAllFiles(require('vscode'));
                        
                        // Refresh the tree view
                        provider._onDidChangeTreeData.fire();
                        
                        vscode.window.setStatusBarMessage(`Auto-plot configuration loaded from ${path.basename(fileUri.fsPath)}`, 3000);
                    } else {
                        vscode.window.setStatusBarMessage('Invalid configuration file format. Please check the JSON structure.', 3000);
                    }
                }
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to load configuration: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.openSettings', async () => {
            try {
                // Open VS Code settings and filter to VSPlotter settings
                await vscode.commands.executeCommand('workbench.action.openSettings', 'vsplotter');
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to open settings: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.cancelRefresh', async () => {
            try {
                plotTreeDataProvider.fileExplorerRoot.cancelScan();
                vscode.window.setStatusBarMessage('File explorer refresh cancelled', 3000);
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to cancel refresh: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.openAllSavedPlots', async (arg: vscode.Uri | string | PlotTreeItem | undefined = undefined) => {
            try {
                let filePath = getFilePath(arg);
                
                // If no file path provided, show file picker
                if (filePath.length < 1) {
                    const uri = await showFileQuickPick();
                    if (uri) {
                        filePath = uri.fsPath;
                    } else {
                        return;
                    }
                }

                // Check if there are saved plots for this file
                if (!plotTreeDataProvider.savedPlotsRoot.hasSavedPlotsForFile(filePath)) {
                    vscode.window.showWarningMessage(`No saved plots found for file: ${path.basename(filePath)}`);
                    return;
                }

                // Get all saved plots for this file
                const plotInfos = await createAllSavedPlotsForFile(filePath, new UserSettings().enumerateStrings, vscode);
                
                if (plotInfos.length === 0) {
                    vscode.window.showWarningMessage(`No valid plots could be created for file: ${path.basename(filePath)}`);
                    return;
                }

                // Create a webview panel for each plot
                for (let i = 0; i < plotInfos.length; i++) {
                    const plotInfo = plotInfos[i];
                    const panel = vscode.window.createWebviewPanel(
                        'uPlotChart',
                        `${path.basename(filePath)}: ${plotInfo.settings.title}`,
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
                                    vscode.window.showErrorMessage(`Error loading plot: ${errorMessage}`);
                                }
                                break;
                        }
                    });

                    const htmlFilePath = path.join(context.extensionPath, 'media', 'chart.html');
                    panel.webview.html = getWebviewContentFromFile(mediaUri, htmlFilePath);
                }

                vscode.window.setStatusBarMessage(`Opened ${plotInfos.length} saved plot(s) for ${path.basename(filePath)}`);
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Error opening saved plots: ${errorMessage}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.copyFilePath', async (item: PlotTreeItem) => {
            // This command should only be called from tree view context menu with a file node
            if (!item || !item.filename) {
                vscode.window.showWarningMessage('No file selected to copy path from.');
                return;
            }

            const targetFilePath = item.filename;
            
            try {
                await vscode.env.clipboard.writeText(targetFilePath);
                vscode.window.setStatusBarMessage(`File path copied to clipboard: ${path.basename(targetFilePath)}`, 3000);
            } catch (error) {
                vscode.window.setStatusBarMessage(`Failed to copy file path to clipboard: ${error}`, 3000);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.copyJSONSettings', async (item: PlotTreeItem) => {
            if (!item) {
                vscode.window.showWarningMessage('No item selected to copy settings from.');
                return;
            }

            let jsonSettings: string;
            
            if (item.settings) {
                // This is a plot node - copy just this plot's settings
                jsonSettings = JSON.stringify(item.settings.toJSON(), null, 2);
            } else if (item.filename) {
                // This is a file node - copy all saved plots for this file
                const savedPlots = plotTreeDataProvider.savedPlotsRoot.getSavedPlotsForFile(item.filename);
                
                if (savedPlots.length === 0) {
                    vscode.window.showWarningMessage(`No saved plots found for file: ${path.basename(item.filename)}`);
                    return;
                }

                // Create the vsplotter.json format
                const filePattern = generateFilePattern(item.filename);
                const settingsArray = savedPlots
                    .filter(plot => plot.settings)
                    .map(plot => plot.settings!.toJSON());
                
                const config = {
                    [filePattern]: settingsArray
                };
                
                jsonSettings = JSON.stringify(config, null, 2);
            } else {
                vscode.window.showWarningMessage('Selected item has no settings to copy.');
                return;
            }
            
            try {
                await vscode.env.clipboard.writeText(jsonSettings);
                const itemType = item.settings ? 'plot settings' : 'file settings';
                vscode.window.setStatusBarMessage(`JSON ${itemType} copied to clipboard`, 3000);
            } catch (error) {
                vscode.window.setStatusBarMessage(`Failed to copy JSON settings: ${error}`, 3000);
            }
        })
    );
}

export function getWebviewContentFromFile(mediaUri: string, htmlFilePath: string) {
    const filePath = path.resolve(htmlFilePath);
    let html = fs.readFileSync(filePath, { encoding: 'utf-8' });

    // Replace the placeholder with the actual media URI
    html = html.replace(/{{MEDIA_URI}}/g, mediaUri);

    return html;
}