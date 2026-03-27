import * as vscode from 'vscode';
import * as path from 'path';
import { PlotSettings, PlotInfo, GridInfo, createPlotInfo, createCustomPlot,
         PlotTreeItem, plotTreeDataProvider, showFileQuickPick,
         PlotFileData, UserSettings, parseFile, parseCSVHeadersOnly, ParseProgress,
         AutoPlotConfig, createAllSavedPlotsForFile, getWorkspaceFilenames, SubplotLayout, GridSettings,
         detectDelimiter, processFileData, computeColumnStatistics, buildGridStatisticsPresentation,
         disambiguateFilePaths, getActiveFile} from './vsplotter';
import * as fs from 'fs';
import uPlot from '../media/lib/uPlot';

export async function activate(context: vscode.ExtensionContext) {
    let activeGridPanel: vscode.WebviewPanel | undefined;

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.showSampleChart', async () => {
            const panel = vscode.window.createWebviewPanel(
                'uPlotChart',
                'Sample Plot',
                vscode.ViewColumn.One,
                {
                    enableScripts: true,
                    localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                    retainContextWhenHidden: new UserSettings().retainPlotContextWhenHidden
                }
            );

            panel.iconPath = {
                light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-light.svg')),
                dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-dark.svg'))
            };
            const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
                path.join(context.extensionPath, 'media'))).toString();

            // Handle messages sent from the webview
            panel.webview.onDidReceiveMessage(async message => {
                switch (message.command) {
                    case 'initComplete':
                        try {
                            const file: string = path.join(context.extensionPath, 'media', 'sampledata.csv');
                            const settings : PlotSettings  = new PlotSettings('X', ['Sin(x)', 'EnumTest']);
                            const info : PlotInfo = await createPlotInfo(file, settings, new UserSettings().enumerateStrings);
                            if (info && info.rowCount) {
                                info.rowCount = info.rowCount - 1; // Subtract 1 to exclude the header row
                            }
                            panel.webview.postMessage({ command: 'createPlot', data: info });
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error loading CSV: ${errorMessage}`);
                        }
                        break;
                    case 'saveChartAsPng':
                        try {
                            const saveUri = await vscode.window.showSaveDialog({
                                defaultUri: vscode.Uri.file('chart.png'),
                                filters: { 'PNG Image': ['png'] }
                            });
                            if (saveUri) {
                                const base64Data = message.data.dataUrl.replace(/^data:image\/png;base64,/, '');
                                await vscode.workspace.fs.writeFile(saveUri, Buffer.from(base64Data, 'base64'));
                                vscode.window.showInformationMessage(`Chart saved to ${path.basename(saveUri.fsPath)}`);
                            }
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error saving chart: ${errorMessage}`);
                        }
                        break;
                    case 'copyChartToClipboard':
                        try {
                            vscode.window.showInformationMessage('Chart copied to clipboard');
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error copying chart: ${errorMessage}`);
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
                    // Fallback: try active editor when invoked via keybinding
                    const activeUri = getActiveFile(vscode);
                    if (activeUri) {
                        filePath = activeUri.fsPath;
                    } else {
                        return;
                    }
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
                if (plotInfo) {
                    // Create panel with title and tooltip
                    const panelTitle = `${plotInfo.settings.title}`;
                    const panel = vscode.window.createWebviewPanel(
                            'uPlotChart',
                            panelTitle,
                            vscode.ViewColumn.One,
                            {
                                enableScripts: true,
                                localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                                retainContextWhenHidden: userSettings.retainPlotContextWhenHidden
                            }
                        );
                    
                    panel.iconPath = {
                        light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-light.svg')),
                        dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-dark.svg'))
                    };
                    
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
                                case 'saveChartAsPng':
                                    try {
                                        const saveUri = await vscode.window.showSaveDialog({
                                            defaultUri: vscode.Uri.file('chart.png'),
                                            filters: { 'PNG Image': ['png'] }
                                        });
                                        if (saveUri) {
                                            const base64Data = message.data.dataUrl.replace(/^data:image\/png;base64,/, '');
                                            await vscode.workspace.fs.writeFile(saveUri, Buffer.from(base64Data, 'base64'));
                                            vscode.window.showInformationMessage(`Chart saved to ${path.basename(saveUri.fsPath)}`);
                                        }
                                    } catch (error) {
                                        const errorMessage = error instanceof Error ? error.message : String(error);
                                        vscode.window.showErrorMessage(`Error saving chart: ${errorMessage}`);
                                    }
                                    break;
                                case 'copyChartToClipboard':
                                    try {
                                        vscode.window.showInformationMessage('Chart copied to clipboard');
                                    } catch (error) {
                                        const errorMessage = error instanceof Error ? error.message : String(error);
                                        vscode.window.showErrorMessage(`Error copying chart: ${errorMessage}`);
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

    async function createNewGrid(settings: GridSettings | undefined) {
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
            placeHolder: 'Select one or more files to create grids from',
            canPickMany: true,
            matchOnDescription: true
        });

        if (!selectedItems || selectedItems.length === 0) {
            return;
        }

        // Load user settings to merge with custom settings
        const userSettings = new UserSettings();
        
        // Merge custom settings with global defaults BEFORE parsing
        const gridUserOptions = settings?.userOptions || userSettings.gridUserOptions;

        // Process each selected file
        let successCount = 0;
        let errorCount = 0;
        const errors: string[] = [];

        for (const item of selectedItems) {
            try {
                const uri = vscode.Uri.file(item.filename);
                
                // Parse headers first to determine visible columns
                const headers = await parseCSVHeadersOnly(uri.fsPath);
                let columnsToInclude: string[] | undefined = undefined;
                
                // Create temporary GridSettings with merged options for column filtering
                const effectiveSettings = new GridSettings(undefined, gridUserOptions);
                columnsToInclude = effectiveSettings.getColumnsToInclude(headers);
                
                // Log optimization when enabled
                if (columnsToInclude) {
                    console.log(`✓ Grid optimization for ${path.basename(uri.fsPath)}: parsing ${columnsToInclude.length} of ${headers.length} columns`);
                } else if (gridUserOptions.visibleColumns && gridUserOptions.visibleColumns.length > 0) {
                    console.warn(`✗ Grid optimization disabled for ${path.basename(uri.fsPath)} - visibleColumns specified but none matched headers`);
                }
                
                // Parse the full file with progress reporting
                const fileData: PlotFileData = await parseFile(uri.fsPath, {
                    onProgress: (progress: ParseProgress) => {
                        vscode.window.setStatusBarMessage(
                            `Parsing ${path.basename(uri.fsPath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                            1000
                        );
                    },
                    convertNumericColumns: true,
                    columnsToInclude: columnsToInclude
                });
                
                createAGGrid(uri, settings, fileData);
                successCount++;
            } catch (error) {
                const errorMsg = `Error parsing ${path.basename(item.filename)}: ${error}`;
                errors.push(errorMsg);
                errorCount++;
            }
        }

        // Show summary message
        if (successCount > 0 && errorCount === 0) {
            vscode.window.setStatusBarMessage(`Successfully created grids for ${successCount} file(s).`, 3000);
        } else if (successCount > 0 && errorCount > 0) {
            vscode.window.showWarningMessage(`Created grids for ${successCount} file(s), but ${errorCount} file(s) had errors.`);
        } else {
            vscode.window.showErrorMessage(`Failed to create grids for all ${selectedItems.length} selected file(s).`);
        }

        // Show detailed errors if any
        if (errors.length > 0) {
            const errorDetails = errors.join('\n');
            vscode.window.showErrorMessage(`Errors encountered:\n${errorDetails}`);
        }
    }

    const GRID_CHUNK_SIZE = 10000;

    async function sendGridDataChunked(
        panel: vscode.WebviewPanel,
        gridInfo: { data: PlotFileData; gridOptions: any; userOptions: any; filename: string; rowCount: number; userSettings: any; statistics?: any }
    ) {
        const { data, ...metadata } = gridInfo;
        const totalRows = data.rowData.length;

        // Send init message with headers, column types, options — but no row data
        panel.webview.postMessage({
            command: 'createGridInit',
            data: {
                ...metadata,
                data: { headers: data.headers, rowData: [], columnTypes: data.columnTypes },
                totalRows
            }
        });

        // Send row chunks with small yields so the webview can render progressively
        for (let offset = 0; offset < totalRows; offset += GRID_CHUNK_SIZE) {
            const chunk = data.rowData.slice(offset, offset + GRID_CHUNK_SIZE);
            panel.webview.postMessage({
                command: 'createGridChunk',
                data: { rows: chunk, offset }
            });
            // Yield to event loop so webview can process and render the chunk
            await new Promise(resolve => setTimeout(resolve, 0));
        }

        // Signal completion
        panel.webview.postMessage({ command: 'createGridComplete' });
    }

    async function createAGGrid(arg: vscode.Uri | string | PlotTreeItem | undefined = undefined, 
                                gridSettings: GridSettings | undefined = undefined,
                                existingData: PlotFileData | undefined = undefined) {
        let filePath = getFilePath(arg);
        
        // Fallback: try active editor when invoked via keybinding
        if (filePath.length < 1 && !existingData) {
            const activeUri = getActiveFile(vscode);
            if (activeUri) {
                filePath = activeUri.fsPath;
            }
        }
        
        // Load user settings first to merge with custom settings
        const userSettings = new UserSettings();
        
        // Merge custom settings with global defaults BEFORE parsing
        const gridOptions = gridSettings?.gridOptions || userSettings.gridOptions;
        const gridUserOptions = gridSettings?.userOptions || userSettings.gridUserOptions;

        // Add grid settings to tree if provided
        if (gridSettings) {
            plotTreeDataProvider.addGridItem(filePath, gridSettings);
        }
        
        // Determine which columns to parse based on MERGED settings
        let columnsToInclude: string[] | undefined = undefined;
        if (!existingData && filePath.length > 1) {
            // Parse headers first to determine visible columns
            const headers = await parseCSVHeadersOnly(filePath);
            
            // Create temporary GridSettings with merged options for column filtering
            const effectiveSettings = new GridSettings(undefined, gridUserOptions);
            columnsToInclude = effectiveSettings.getColumnsToInclude(headers);
            
            // Log optimization when enabled
            if (columnsToInclude) {
                console.log(`✓ Grid optimization: parsing ${columnsToInclude.length} of ${headers.length} columns: ${columnsToInclude.join(', ')}`);
            } else {
                console.log(`✗ Grid optimization disabled - parsing all ${headers.length} columns`);
                if (gridUserOptions.visibleColumns && gridUserOptions.visibleColumns.length > 0) {
                    console.warn(`Warning: visibleColumns specified but none matched file headers. Check column names for typos or case sensitivity.`);
                    console.warn(`  Requested: ${gridUserOptions.visibleColumns.join(', ')}`);
                }
            }
        }
        
        const fileData = existingData ? existingData : (filePath.length > 1) ? await parseFile(filePath, {
            onProgress: (progress: ParseProgress) => {
                vscode.window.setStatusBarMessage(
                    `Parsing ${path.basename(filePath)}: ${progress.percentage.toFixed(1)}% (${progress.rowsParsed} rows)`,
                    1000
                );
            },
            convertNumericColumns: true,  // Grids display all columns, so convert during parsing
            columnsToInclude: columnsToInclude  // Only parse visible columns if specified
        }) : undefined;

        if (fileData) { 
            // Create a webview panel with the file data
            
            // Use custom title if provided in grid settings
            const customTitle = gridSettings?.title;
            const panelTitle = customTitle || ((filePath.length > 1) ? path.basename(filePath) : "New Grid Table");
            
            const panel = vscode.window.createWebviewPanel(
                'AGGrid',
                panelTitle,
                vscode.ViewColumn.One,
                {
                    enableScripts: true,
                    localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                    retainContextWhenHidden: userSettings.retainGridContextWhenHidden
                }
            );
            
            panel.iconPath = {
                light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-table-light.svg')),
                dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-table-dark.svg'))
            };

            activeGridPanel = panel;
            panel.onDidDispose(() => { if (activeGridPanel === panel) { activeGridPanel = undefined; } });
            panel.onDidChangeViewState(e => { if (e.webviewPanel.active) { activeGridPanel = panel; } });
            
            const statistics = userSettings.computeColumnStatistics
                ? buildGridStatisticsPresentation(fileData, computeColumnStatistics(fileData), gridOptions)
                : undefined;
            const gridInfo = {
                data : fileData,
                gridOptions : gridOptions,
                userOptions : gridUserOptions,
                filename : filePath,
                rowCount : fileData.rowData.length,
                userSettings : userSettings,
                statistics : statistics
            };

            panel.webview.onDidReceiveMessage(async message => {
                switch (message.command) {
                    case 'initComplete':
                        try {
                            if (fileData.rowData.length > 50000) {
                                await sendGridDataChunked(panel, gridInfo);
                            } else {
                                panel.webview.postMessage({ command: 'createGrid', data: gridInfo });
                            }
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error loading Grid: ${errorMessage}`);
                        }
                        break;
                    case 'plotFromGrid':
                        try {
                            // Build opts with custom labels if provided
                            let plotOpts: any = undefined;
                            if (message.data.xLabel || message.data.yLabels) {
                                plotOpts = {
                                    series: [
                                        { label: message.data.xLabel || message.data.x }
                                    ].concat((message.data.yLabels || message.data.y).map((label: string, index: number) => {
                                        const colorIndex = index % userSettings.seriesColors.length;
                                        return {
                                            label: label,
                                            stroke: userSettings.seriesColors[colorIndex][0],
                                            fill: userSettings.seriesColors[colorIndex][1]
                                        };
                                    }))
                                };
                            }
                            
                            const settings : PlotSettings  = new PlotSettings(message.data.x, message.data.y, plotOpts);
                            // Use filtered data if provided, otherwise use the full fileData
                            const dataToPlot = message.data.filteredData || fileData;
                            
                            if (message.data.filteredData) {
                                vscode.window.setStatusBarMessage(
                                    `Plotting ${message.data.filteredData.rowData.length} filtered rows`, 
                                    3000
                                );
                            }
                            
                            createChart(filePath, settings, dataToPlot);
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error create Plot from Grid: ${errorMessage}`);
                        }
                        break;
                    case 'loadGridSettings':
                        try {
                            const options: vscode.OpenDialogOptions = {
                                canSelectMany: false,
                                openLabel: 'Load Grid Settings',
                                filters: {
                                    'JSON': ['json']
                                }
                            };
                            
                            vscode.window.showOpenDialog(options).then(async fileUri => {
                                if (fileUri && fileUri[0]) {
                                    const fs = require('fs');
                                    const settingsContent = fs.readFileSync(fileUri[0].fsPath, 'utf8');
                                    const loadedSettings = JSON.parse(settingsContent);
                                    
                                    // Merge loaded settings with current data
                                    const gridOptions = loadedSettings.gridOptions || userSettings.gridOptions;
                                    const gridUserOptions = loadedSettings.userOptions || userSettings.gridUserOptions;
                                    const settingsTitle = loadedSettings.title || path.basename(fileUri[0].fsPath, '.json');
                                    
                                    // Create GridSettings object and add to tree
                                    const gridSettings = new GridSettings(gridOptions, gridUserOptions, settingsTitle);
                                    plotTreeDataProvider.addGridItem(filePath, gridSettings);
                                    
                                    const gridInfo = {
                                        data: fileData,
                                        gridOptions: gridOptions,
                                        userOptions: gridUserOptions,
                                        filename: filePath,
                                        rowCount: fileData.rowData.length,
                                        userSettings: userSettings,
                                        statistics: userSettings.computeColumnStatistics
                                            ? buildGridStatisticsPresentation(
                                                fileData,
                                                computeColumnStatistics(fileData),
                                                gridOptions
                                            )
                                            : undefined
                                    };
                                    
                                    if (fileData.rowData.length > 50000) {
                                        await sendGridDataChunked(panel, gridInfo);
                                    } else {
                                        panel.webview.postMessage({ command: 'createGrid', data: gridInfo });
                                    }
                                    vscode.window.showInformationMessage('Grid settings loaded and saved to tree');
                                }
                            });
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error loading grid settings: ${errorMessage}`);
                        }
                        break;
                    case 'saveGridSettings':
                        try {
                            const options: vscode.SaveDialogOptions = {
                                saveLabel: 'Save Grid Settings',
                                filters: {
                                    'JSON': ['json']
                                },
                                defaultUri: vscode.Uri.file('grid-settings.json')
                            };
                            
                            vscode.window.showSaveDialog(options).then(fileUri => {
                                if (fileUri) {
                                    const fs = require('fs');
                                    const json = JSON.stringify(message.data.settings, null, 2);
                                    fs.writeFileSync(fileUri.fsPath, json, 'utf8');
                                    vscode.window.showInformationMessage(`Grid settings saved to ${fileUri.fsPath}`);
                                }
                            });
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error saving grid settings: ${errorMessage}`);
                        }
                        break;
                    case 'copyToClipboard':
                        try {
                            vscode.env.clipboard.writeText(message.data.text);
                            vscode.window.showInformationMessage('Settings copied to clipboard');
                        } catch (error) {
                            const errorMessage = error instanceof Error ? error.message : String(error);
                            vscode.window.showErrorMessage(`Error copying to clipboard: ${errorMessage}`);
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

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.createNewGrid',  createNewGrid));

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
        vscode.commands.registerCommand('vsplotter.plotFromGrid', () => {
            if (activeGridPanel) {
                activeGridPanel.webview.postMessage({ command: 'triggerPlotSelectedColumns' });
            } else {
                vscode.window.showWarningMessage('No active grid table. Open a grid first.');
            }
        })
    );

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
                    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(configJson));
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

    // Helper function to create a plot panel
    async function createPlotPanel(plotInfo: PlotInfo, filePath: string, userSettings: UserSettings) {
        const panelTitle = `${plotInfo.settings.title}`;
        const panel = vscode.window.createWebviewPanel(
            'uPlotChart',
            panelTitle,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                retainContextWhenHidden: userSettings.retainPlotContextWhenHidden
            }
        );
        
        panel.iconPath = {
            light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-light.svg')),
            dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-dark.svg'))
        };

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
                case 'saveChartAsPng':
                    try {
                        const saveUri = await vscode.window.showSaveDialog({
                            defaultUri: vscode.Uri.file('chart.png'),
                            filters: { 'PNG Image': ['png'] }
                        });
                        if (saveUri) {
                            const base64Data = message.data.dataUrl.replace(/^data:image\/png;base64,/, '');
                            await vscode.workspace.fs.writeFile(saveUri, Buffer.from(base64Data, 'base64'));
                            vscode.window.showInformationMessage(`Chart saved to ${path.basename(saveUri.fsPath)}`);
                        }
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        vscode.window.showErrorMessage(`Error saving chart: ${errorMessage}`);
                    }
                    break;
                case 'copyChartToClipboard':
                    try {
                        vscode.window.showInformationMessage('Chart copied to clipboard');
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        vscode.window.showErrorMessage(`Error copying chart: ${errorMessage}`);
                    }
                    break;
            }
        });

        const htmlFilePath = path.join(context.extensionPath, 'media', 'chart.html');
        panel.webview.html = getWebviewContentFromFile(mediaUri, htmlFilePath);
    }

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

                const userSettings = new UserSettings();
                const savedPlots = plotTreeDataProvider.savedPlotsRoot.getSavedPlotsForFile(filePath);
                
                // Start parsing file in the background (don't await yet)
                const plotInfosPromise = createAllSavedPlotsForFile(filePath, userSettings.enumerateStrings, vscode);

                // If there are more plots than the max, show quick pick while parsing happens in background
                let selectedIndices: number[] | undefined;
                if (savedPlots.length > userSettings.defaultOpenAllPlotsMax) {
                    const plotItems = savedPlots.map((plot, index) => {
                        const isPlotSettings = plot.settings && 'x' in plot.settings && 'y' in plot.settings;
                        const plotSettings = isPlotSettings ? plot.settings as PlotSettings : null;
                        return {
                            label: plot.settings?.title || `Plot ${index + 1}`,
                            description: plotSettings ? `X: ${plotSettings.x}, Y: ${plotSettings.y.join(', ')}` : '',
                            index: index
                        };
                    });

                    const selected = await vscode.window.showQuickPick(plotItems, {
                        canPickMany: true,
                        placeHolder: `Select one or more plots to open (${savedPlots.length} total)`
                    });

                    if (!selected || selected.length === 0) {
                        return; // User cancelled or selected nothing
                    }

                    selectedIndices = selected.map(item => item.index);
                }

                // Now wait for the parsing to complete
                const plotInfos = await plotInfosPromise;
                
                if (plotInfos.length === 0) {
                    vscode.window.showWarningMessage(`No valid plots could be created for file: ${path.basename(filePath)}`);
                    return;
                }

                // Filter to only selected plots (or all if no selection was needed)
                const plotsToOpen = selectedIndices 
                    ? selectedIndices.map(i => plotInfos[i]).filter(p => p !== undefined)
                    : plotInfos;

                // Create a webview panel for each plot
                for (const plotInfo of plotsToOpen) {
                    await createPlotPanel(plotInfo, filePath, userSettings);
                }

                vscode.window.setStatusBarMessage(`Opened ${plotsToOpen.length} saved plot(s) for ${path.basename(filePath)}`, 3000);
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
                // This is a file node - copy all saved plots and grids for this file
                const savedPlots = plotTreeDataProvider.savedPlotsRoot.getSavedPlotsForFile(item.filename);
                const gridSettings = plotTreeDataProvider.getGridSettings(item.filename);
                
                if (savedPlots.length === 0 && !gridSettings) {
                    vscode.window.showWarningMessage(`No saved plots or grid settings found for file: ${path.basename(item.filename)}`);
                    return;
                }

                // Create the vsplotter.json format with combined settings
                const filePattern = generateFilePattern(item.filename);
                const settingsArray: any[] = [];
                
                // Add all plot settings
                savedPlots
                    .filter(plot => plot.settings)
                    .forEach(plot => settingsArray.push(plot.settings!.toJSON()));
                
                // Add grid settings if it exists
                if (gridSettings) {
                    settingsArray.push(gridSettings.toJSON());
                }
                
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

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.editPlotSettings', async (item: PlotTreeItem) => {
            if (!item || !item.settings) {
                vscode.window.showWarningMessage('No plot settings to edit.');
                return;
            }

            // Check if this is a PlotSettings (not GridSettings)
            if (!('x' in item.settings && 'y' in item.settings)) {
                vscode.window.showWarningMessage('This command only works with plot settings, not grid settings.');
                return;
            }

            const settings = item.settings as PlotSettings;
            let currentSettings = { ...settings.toJSON() } as { x: string; y: string[]; opts?: uPlot.Options; subplots?: SubplotLayout; subplotGroups?: string[][] };
            let hasChanges = false;

            try {
                // Main editing loop - continue until user saves or cancels
                while (true) {
                    // Create the main menu with current values
                    const currentWidth = currentSettings.opts?.width ?? '<Automatic resize>';
                    const currentHeight = currentSettings.opts?.height ?? '<Automatic resize>';
                    
                    const editOptions: Array<{label: string, value: string, description: string, detail: string}> = [
                        { 
                            label: '$(settings-editor-label-icon) X-Axis Column', 
                            value: 'x', 
                            description: `Current: ${currentSettings.x}`,
                            detail: 'Change the column used for the X-axis'
                        },
                        { 
                            label: '$(symbol-array) Y-Axis Column(s)', 
                            value: 'y', 
                            description: `Current: ${currentSettings.y.join(', ')}`,
                            detail: 'Change the columns used for the Y-axis'
                        },
                        { 
                            label: '$(tag) Plot Title', 
                            value: 'title', 
                            description: `Current: ${currentSettings.opts?.title || '<Auto-generated>'}`,
                            detail: 'Change the plot title'
                        },
                        { 
                            label: '$(arrow-both) Plot Width', 
                            value: 'width', 
                            description: `Current: ${currentWidth}`,
                            detail: 'Set plot width (number or empty for automatic resize)'
                        },
                        { 
                            label: '$(arrow-up) Plot Height', 
                            value: 'height', 
                            description: `Current: ${currentHeight}`,
                            detail: 'Set plot height (number or empty for automatic resize)'
                        },
                        { 
                            label: '$(split-vertical) Subplots Layout', 
                            value: 'subplots', 
                            description: `Current: ${currentSettings.subplots || '<Use default>'}`,
                            detail: 'Set subplot layout: horizontal, vertical, grid, or none'
                        },
                        { 
                            label: '$(list-tree) Subplot Groups', 
                            value: 'subplotGroups', 
                            description: currentSettings.subplotGroups ? `${currentSettings.subplotGroups.length} group(s)` : '<Not set>',
                            detail: 'Group Y columns into subplot panels (each group shares one subplot)'
                        },
                        { 
                            label: '$(symbol-object) Plot Options', 
                            value: 'opts', 
                            description: 'Advanced plot configuration',
                            detail: 'Edit advanced uPlot options (JSON)'
                        },
                        { 
                            label: hasChanges ? '$(check) Save Changes' : '$(save) Save Changes', 
                            value: 'save', 
                            description: hasChanges ? 'Save all changes made' : 'No changes to save',
                            detail: hasChanges ? 'Apply all changes and exit' : 'Exit without changes'
                        },
                        { 
                            label: '$(close) Cancel', 
                            value: 'cancel', 
                            description: 'Discard all changes and exit',
                            detail: 'Exit without saving any changes'
                        }
                    ];

                    const selectedOption: {value: string} | undefined = await vscode.window.showQuickPick(editOptions, {
                        placeHolder: '$(edit) What would you like to edit? (Changes are shown in real-time)',
                        matchOnDescription: true
                    });

                    if (!selectedOption) {
                        return; // User cancelled
                    }

                    // Handle the selected option
                    if (selectedOption.value === 'save') {
                        // Save changes and exit
                        const updatedSettings = new PlotSettings(
                            currentSettings.x,
                            currentSettings.y,
                            currentSettings.opts,
                            currentSettings.subplots,
                            currentSettings.subplotGroups
                        );

                        // Update the tree item by finding and replacing it in each root where it exists
                        if (item.filename) {
                            // Find and update in savedPlotsRoot
                            const savedPlotsFileNode = plotTreeDataProvider.savedPlotsRoot.getFileNode(item.filename);
                            if (savedPlotsFileNode) {
                                const savedPlotsPlotItem = savedPlotsFileNode.children.find(child => 
                                    child.settings?.json === item.settings?.json
                                );
                                if (savedPlotsPlotItem) {
                                    plotTreeDataProvider.savedPlotsRoot.updatePlotItem(savedPlotsPlotItem, updatedSettings);
                                }
                            }
                            
                            // Find and update in fileExplorerRoot
                            const fileExplorerFileNode = plotTreeDataProvider.fileExplorerRoot.findFileItem(item.filename);
                            if (fileExplorerFileNode) {
                                const fileExplorerPlotItem = fileExplorerFileNode.children.find(child => 
                                    child.settings?.json === item.settings?.json
                                );
                                if (fileExplorerPlotItem) {
                                    plotTreeDataProvider.fileExplorerRoot.updatePlotItem(fileExplorerPlotItem, updatedSettings);
                                }
                            }
                            
                            // Find and update in settingsRoot (only if it's a global settings item)
                            const settingsPlotItem = plotTreeDataProvider.settingsRoot.children.find(child => 
                                child.settings?.json === item.settings?.json
                            );
                            if (settingsPlotItem) {
                                plotTreeDataProvider.settingsRoot.updatePlotItem(settingsPlotItem, updatedSettings);
                            }
                            
                            // Refresh the tree
                            plotTreeDataProvider.refresh();
                        } else {
                            // This is a global settings item (no filename), only update in settingsRoot
                            const settingsPlotItem = plotTreeDataProvider.settingsRoot.children.find(child => 
                                child.settings?.json === item.settings?.json
                            );
                            if (settingsPlotItem) {
                                plotTreeDataProvider.settingsRoot.updatePlotItem(settingsPlotItem, updatedSettings);
                                plotTreeDataProvider.refresh();
                            }
                        }

                        vscode.window.setStatusBarMessage('Plot settings updated successfully', 3000);

                        // Auto-open plot with updated settings if enabled
                        const autoOpen = new UserSettings().autoOpenAfterEdit;
                        if (autoOpen && item.filename) {
                            createChart(vscode.Uri.file(item.filename), updatedSettings);
                        }

                        return; // Exit the loop
                    }

                    if (selectedOption.value === 'cancel') {
                        // Cancel without saving
                        return; // Exit the loop
                    }

                    // Edit the selected property
                    let newValue: any = null;
                    
                    switch (selectedOption.value) {
                        case 'x':
                            // Get available columns from the file
                            if (item.filename) {
                                try {
                                    const headers = await parseCSVHeadersOnly(item.filename);
                                const xColumn = await vscode.window.showQuickPick(headers, {
                                    placeHolder: '$(settings-editor-label-icon) Select new X-axis column',
                                    matchOnDescription: true
                                });
                                    if (xColumn) {
                                        newValue = xColumn;
                                    }
                                } catch (error) {
                                    vscode.window.showErrorMessage(`Error reading file headers: ${error}`);
                                    continue; // Continue the loop
                                }
                            } else {
                                const xColumn = await vscode.window.showInputBox({
                                    prompt: '$(settings-edit) Enter new X-axis column name',
                                    value: currentSettings.x,
                                    validateInput: (value) => value.trim() ? null : 'Column name cannot be empty'
                                });
                                if (xColumn) {
                                    newValue = xColumn;
                                }
                            }
                            break;

                        case 'y':
                            // Get available columns from the file
                            if (item.filename) {
                                try {
                                    const headers = await parseCSVHeadersOnly(item.filename);
                                    const yPickItems = headers.map(h => ({
                                        label: h,
                                        picked: currentSettings.y.includes(h)
                                    }));
                                    const yColumns = await vscode.window.showQuickPick(yPickItems, {
                                        placeHolder: '$(symbol-array) Select Y-axis column(s)',
                                        canPickMany: true,
                                        matchOnDescription: true
                                    });
                                    if (yColumns && yColumns.length > 0) {
                                        newValue = yColumns.map(c => c.label);
                                    }
                                } catch (error) {
                                    vscode.window.showErrorMessage(`Error reading file headers: ${error}`);
                                    continue; // Continue the loop
                                }
                            } else {
                                const yColumnsInput = await vscode.window.showInputBox({
                                    prompt: '$(settings-edit) Enter Y-axis column name(s) (comma-separated)',
                                    value: currentSettings.y.join(', '),
                                    validateInput: (value) => value.trim() ? null : 'At least one column name is required'
                                });
                                if (yColumnsInput) {
                                    newValue = yColumnsInput.split(',').map(col => col.trim()).filter(col => col);
                                }
                            }
                            break;

                        case 'title':
                            const newTitle = await vscode.window.showInputBox({
                                prompt: '$(settings-edit) Enter new plot title',
                                value: currentSettings.opts?.title || '',
                            });
                            if (newTitle) {
                                newValue = newTitle;
                            } else if (newTitle === '') {
                                newValue = undefined; // Use auto-generated title
                            }

                            break;

                        case 'width':
                            const newWidth = await vscode.window.showInputBox({
                                prompt: '$(arrow-both) Enter plot width (leave empty for automatic resize)',
                                value: currentSettings.opts?.width?.toString() || '',
                                placeHolder: 'An integer value, e.g., 800, 1250, ..., or leave empty for automatic resize',
                                validateInput: (value) => {
                                    if (value === '') {
                                        return null; // Empty is valid (automatic resize)
                                    }
                                    const num = parseInt(value);
                                    if (isNaN(num) || num <= 0) {
                                        return 'Width must be a positive number or empty';
                                    }
                                    return null;
                                }
                            });
                            if (newWidth !== undefined) {
                                newValue = newWidth === '' ? null : parseInt(newWidth);
                            }
                            break;

                        case 'height':
                            const newHeight = await vscode.window.showInputBox({
                                prompt: '$(arrow-up) Enter plot height (leave empty for automatic resize)',
                                value: currentSettings.opts?.height?.toString() || '',
                                placeHolder: 'An integer value, e.g., 400, 650, ..., or leave empty for automatic resize',
                                validateInput: (value) => {
                                    if (value === '') {
                                        return null; // Empty is valid (automatic resize)
                                    }
                                    const num = parseInt(value);
                                    if (isNaN(num) || num <= 0) {
                                        return 'Height must be a positive number or empty';
                                    }
                                    return null;
                                }
                            });
                            if (newHeight !== undefined) {
                                newValue = newHeight === '' ? null : parseInt(newHeight);
                            }
                            break;

                        case 'subplots':
                            const subplotsOptions = [
                                { label: '$(split-horizontal) Horizontal', value: 'horizontal', description: 'Arrange subplots side-by-side' },
                                { label: '$(split-vertical) Vertical', value: 'vertical', description: 'Stack subplots vertically' },
                                { label: '$(layout) Grid', value: 'grid', description: 'Arrange subplots in a grid' },
                                { label: '$(close) None', value: 'none', description: 'Use single plot with all Y-axes' },
                                { label: '$(settings-gear) Use Default', value: undefined, description: 'Use global setting' }
                            ];
                            const selectedSubplots = await vscode.window.showQuickPick(subplotsOptions, {
                                placeHolder: '$(split-vertical) Select subplot layout',
                                matchOnDescription: true
                            });
                            if (selectedSubplots) {
                                newValue = selectedSubplots.value;
                            }
                            break;

                        case 'subplotGroups':
                            if (currentSettings.y.length < 2) {
                                vscode.window.showWarningMessage('Need at least 2 Y columns to create subplot groups.');
                                continue;
                            }

                            // Ask how many groups
                            const maxGroups = currentSettings.y.length;
                            const groupCountOptions = Array.from({ length: maxGroups - 1 }, (_, i) => String(i + 2));
                            groupCountOptions.push('Clear groups');
                            const groupCountPick = await vscode.window.showQuickPick(groupCountOptions, {
                                placeHolder: 'How many subplot groups?'
                            });
                            if (!groupCountPick) { continue; }
                            if (groupCountPick === 'Clear groups') {
                                newValue = undefined;
                                break;
                            }

                            const numGroups = parseInt(groupCountPick);
                            const newGroups: string[][] = [];
                            const remaining = [...currentSettings.y];

                            for (let g = 0; g < numGroups; g++) {
                                if (remaining.length === 0) { break; }
                                const isLast = g === numGroups - 1;
                                const existingGroup = currentSettings.subplotGroups?.[g] || [];

                                const pickItems = remaining.map(col => ({
                                    label: col,
                                    picked: existingGroup.includes(col) || (isLast && true)
                                }));

                                const picked = await vscode.window.showQuickPick(pickItems, {
                                    placeHolder: `Select columns for group ${g + 1} of ${numGroups}${isLast ? ' (remaining columns auto-included)' : ''}`,
                                    canPickMany: true
                                });

                                if (!picked || picked.length === 0) {
                                    if (isLast && remaining.length > 0) {
                                        newGroups.push([...remaining]);
                                    }
                                    continue;
                                }

                                const groupCols = picked.map(p => p.label);
                                newGroups.push(groupCols);
                                groupCols.forEach(col => {
                                    const idx = remaining.indexOf(col);
                                    if (idx !== -1) { remaining.splice(idx, 1); }
                                });
                            }

                            if (remaining.length > 0) {
                                newGroups.push(remaining);
                            }

                            if (newGroups.length > 0) {
                                newValue = newGroups;
                            }
                            break;

                        case 'opts':
                            // For advanced options, show a JSON editor
                            const currentOpts = JSON.stringify(currentSettings.opts || {}, null, 2);
                        const newOptsJson = await vscode.window.showInputBox({
                            prompt: '$(symbol-object) Edit plot options (JSON format)',
                            value: currentOpts,
                            validateInput: (value) => {
                                try {
                                    JSON.parse(value);
                                    return null;
                                } catch {
                                    return 'Invalid JSON format';
                                }
                            }
                        });
                            if (newOptsJson) {
                                try {
                                    newValue = JSON.parse(newOptsJson);
                                } catch (error) {
                                    vscode.window.showErrorMessage(`Invalid JSON: ${error}`);
                                    continue; // Continue the loop
                                }
                            }
                            break;
                    }

                    // Update the current settings if a new value was provided
                    if (newValue !== null || newValue === undefined || selectedOption.value === 'title' || selectedOption.value === 'width' || selectedOption.value === 'height' || selectedOption.value === 'subplots' || selectedOption.value === 'subplotGroups') {
                        switch (selectedOption.value) {
                            case 'x':
                                currentSettings.x = newValue;
                                hasChanges = true;
                                break;
                            case 'y':
                                currentSettings.y = newValue;
                                hasChanges = true;
                                break;
                            case 'title':
                                currentSettings.opts = { ...currentSettings.opts, title: newValue } as uPlot.Options;
                                hasChanges = true;
                                break;
                            case 'width':
                                currentSettings.opts = { ...currentSettings.opts, width: newValue } as uPlot.Options;
                                hasChanges = true;
                                break;
                            case 'height':
                                currentSettings.opts = { ...currentSettings.opts, height: newValue } as uPlot.Options;
                                hasChanges = true;
                                break;
                            case 'subplots':
                                currentSettings.subplots = newValue;
                                hasChanges = true;
                                break;
                            case 'subplotGroups':
                                currentSettings.subplotGroups = newValue;
                                hasChanges = true;
                                break;
                            case 'opts':
                                currentSettings.opts = newValue;
                                hasChanges = true;
                                break;
                        }
                    }
                }

            } catch (error) {
                vscode.window.showErrorMessage(`Error editing plot settings: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.duplicatePlotSettings', async (item: PlotTreeItem) => {
            if (!item || !item.settings) {
                vscode.window.showWarningMessage('No plot settings to duplicate.');
                return;
            }

            // Check if this is a PlotSettings (not GridSettings)
            if (!('x' in item.settings && 'y' in item.settings)) {
                vscode.window.showWarningMessage('This command only works with plot settings, not grid settings.');
                return;
            }

            try {
                const settings = item.settings as PlotSettings;
                const originalTitle = settings.opts?.title || settings.title;
                
                // Helper function to generate a unique title
                const generateUniqueTitle = (baseTitle: string, existingTitles: string[]): string => {
                    let counter = 1;
                    let newTitle = `${baseTitle} (${counter})`;
                    
                    // Check if the title already exists
                    while (existingTitles.includes(newTitle)) {
                        counter++;
                        newTitle = `${baseTitle} (${counter})`;
                    }
                    
                    return newTitle;
                };

                // Get existing titles from the parent's children
                const existingTitles: string[] = [];
                
                if (item.filename) {
                    // For plots with a filename, check titles in savedPlotsRoot
                    const savedPlotsFileNode = plotTreeDataProvider.savedPlotsRoot.getFileNode(item.filename);
                    if (savedPlotsFileNode) {
                        existingTitles.push(...savedPlotsFileNode.children
                            .filter(child => child.settings && 'x' in child.settings)
                            .map(child => {
                                const plotSettings = child.settings as PlotSettings;
                                return plotSettings.opts?.title || plotSettings.title;
                            }));
                    }
                } else {
                    // For global settings, check titles in settingsRoot
                    existingTitles.push(...plotTreeDataProvider.settingsRoot.children
                        .filter(child => child.settings && 'x' in child.settings)
                        .map(child => {
                            const plotSettings = child.settings as PlotSettings;
                            return plotSettings.opts?.title || plotSettings.title;
                        }));
                }

                // Generate unique title
                const newTitle = generateUniqueTitle(originalTitle, existingTitles);

                // Create new settings with the duplicated values but new title
                const newOpts = settings.opts ? { ...settings.opts, title: newTitle } : { title: newTitle } as uPlot.Options;
                const duplicatedSettings = new PlotSettings(
                    settings.x,
                    settings.y,
                    newOpts,
                    settings.subplots
                );

                // Add the duplicated plot to the tree
                if (item.filename) {
                    plotTreeDataProvider.addItem(item.filename, duplicatedSettings);
                } else {
                    // For global settings (no filename)
                    plotTreeDataProvider.addItem('', duplicatedSettings);
                }

                vscode.window.setStatusBarMessage(`Plot Settings duplicated: ${newTitle}`, 3000);

            } catch (error) {
                vscode.window.showErrorMessage(`Error duplicating plot settings: ${error}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('vsplotter.overlayPlot', async () => {
            try {
                const filenames = await getWorkspaceFilenames(vscode);
                if (filenames.length === 0) {
                    vscode.window.showWarningMessage('No supported files found in workspace.');
                    return;
                }

                const fileItems = filenames.map(filename => ({
                    label: path.basename(filename),
                    description: filename,
                    filename: filename
                }));

                const selectedFiles = await vscode.window.showQuickPick(fileItems, {
                    placeHolder: 'Select 2 or more files to overlay',
                    canPickMany: true,
                    matchOnDescription: true
                });

                if (!selectedFiles || selectedFiles.length < 2) {
                    vscode.window.showWarningMessage('Please select at least 2 files for overlay.');
                    return;
                }

                // Parse headers from first file to let user pick columns
                const firstHeaders = await parseCSVHeadersOnly(selectedFiles[0].filename);
                
                const xColumn = await vscode.window.showQuickPick(firstHeaders, {
                    placeHolder: 'Select X-axis column (must exist in all files)'
                });
                if (!xColumn) { return; }

                const yColumns = await vscode.window.showQuickPick(
                    firstHeaders.filter(h => h !== xColumn),
                    { placeHolder: 'Select Y-axis column(s) to overlay', canPickMany: true }
                );
                if (!yColumns || yColumns.length === 0) { return; }

                // Parse all files and merge data
                const userSettings = new UserSettings();
                const allSeriesData: { name: string; x: (number | null)[]; y: Map<string, (number | null)[]> }[] = [];

                const displayNames = disambiguateFilePaths(selectedFiles.map(f => f.filename));

                for (let fileIdx = 0; fileIdx < selectedFiles.length; fileIdx++) {
                    const file = selectedFiles[fileIdx];
                    const fileData = await parseFile(file.filename, {
                        onProgress: (progress: ParseProgress) => {
                            vscode.window.setStatusBarMessage(
                                `Parsing ${path.basename(file.filename)}: ${progress.percentage.toFixed(1)}%`, 1000
                            );
                        }
                    });
                    
                    const basename = displayNames[fileIdx];
                    const settings = new PlotSettings(xColumn, yColumns);
                    const enumData = processFileData(fileData, settings, userSettings.enumerateStrings);
                    
                    const xData = enumData.data[xColumn] as (number | null)[];
                    const yMap = new Map<string, (number | null)[]>();
                    for (const yCol of yColumns) {
                        yMap.set(yCol, enumData.data[yCol] as (number | null)[]);
                    }
                    
                    allSeriesData.push({ name: basename, x: xData, y: yMap });
                }

                // Build merged aligned data: use first file's X values as reference
                const mergedX = allSeriesData[0].x;
                const mergedYSeries: { data: (number | null)[]; label: string }[] = [];
                
                for (const fileEntry of allSeriesData) {
                    for (const yCol of yColumns) {
                        const yData = fileEntry.y.get(yCol);
                        if (yData) {
                            const label = allSeriesData.length > 1 
                                ? `${fileEntry.name}: ${yCol}` 
                                : yCol;
                            mergedYSeries.push({ data: yData, label });
                        }
                    }
                }

                // Build uPlot options
                const series: uPlot.Series[] = [
                    { label: xColumn }
                ];
                mergedYSeries.forEach((s, index) => {
                    const colorIndex = index % userSettings.seriesColors.length;
                    series.push({
                        label: s.label,
                        stroke: userSettings.seriesColors[colorIndex][0],
                        fill: userSettings.seriesColors[colorIndex][1],
                        width: userSettings.seriesWidth,
                        scale: 'y'
                    });
                });

                const plotData: uPlot.AlignedData = [
                    mergedX as number[],
                    ...mergedYSeries.map(s => s.data as number[])
                ];

                const width = userSettings.plotWidth;
                const height = userSettings.plotHeight;

                const opts: uPlot.Options = {
                    id: 'chart',
                    width: width as number,
                    height: height as number,
                    scales: {
                        x: { time: false },
                        y: { auto: true } as uPlot.Scale
                    },
                    series: series,
                    axes: [
                        { label: xColumn, stroke: '#fff', ticks: { stroke: '#fff' }, side: 2 },
                        { label: yColumns.join(', '), stroke: '#fff', ticks: { stroke: '#fff', font: userSettings.tickFont } as any, grid: { stroke: userSettings.gridStroke }, side: 3 }
                    ] as uPlot.Axis[],
                    legend: { show: true }
                };

                const fileNames = selectedFiles.map(f => path.basename(f.filename)).join(', ');
                const plotTitle = `Overlay: ${yColumns.join(', ')} vs ${xColumn}`;

                const plotInfo: PlotInfo = {
                    data: plotData,
                    opts: opts,
                    settings: new PlotSettings(xColumn, yColumns, { ...opts, title: plotTitle } as uPlot.Options),
                    filenames: selectedFiles.map(f => f.filename),
                    rowCount: mergedX.length
                };

                // Create the webview panel
                const panel = vscode.window.createWebviewPanel(
                    'uPlotChart',
                    plotTitle,
                    vscode.ViewColumn.One,
                    {
                        enableScripts: true,
                        localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
                        retainContextWhenHidden: userSettings.retainPlotContextWhenHidden
                    }
                );

                panel.iconPath = {
                    light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-light.svg')),
                    dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'lib', 'icon-graph-dark.svg'))
                };

                const mediaUri = panel.webview.asWebviewUri(vscode.Uri.file(
                    path.join(context.extensionPath, 'media'))).toString();

                panel.webview.onDidReceiveMessage(async message => {
                    switch (message.command) {
                        case 'initComplete':
                            panel.webview.postMessage({ command: 'createPlot', data: plotInfo });
                            break;
                        case 'saveChartAsPng':
                            try {
                                const saveUri = await vscode.window.showSaveDialog({
                                    defaultUri: vscode.Uri.file('chart.png'),
                                    filters: { 'PNG Image': ['png'] }
                                });
                                if (saveUri) {
                                    const base64Data = message.data.dataUrl.replace(/^data:image\/png;base64,/, '');
                                    await vscode.workspace.fs.writeFile(saveUri, Buffer.from(base64Data, 'base64'));
                                    vscode.window.showInformationMessage(`Chart saved to ${path.basename(saveUri.fsPath)}`);
                                }
                            } catch (error) {
                                const errorMessage = error instanceof Error ? error.message : String(error);
                                vscode.window.showErrorMessage(`Error saving chart: ${errorMessage}`);
                            }
                            break;
                        case 'copyChartToClipboard':
                            vscode.window.showInformationMessage('Chart copied to clipboard');
                            break;
                    }
                });

                const htmlFilePath = path.join(context.extensionPath, 'media', 'chart.html');
                panel.webview.html = getWebviewContentFromFile(mediaUri, htmlFilePath);

                vscode.window.setStatusBarMessage(`Overlay plot created from ${selectedFiles.length} files`, 3000);
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`Error creating overlay plot: ${errorMessage}`);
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