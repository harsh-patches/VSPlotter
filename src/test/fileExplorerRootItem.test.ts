import * as assert from 'assert';
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as vsplotter from '../vsplotter';

suite('FileExplorerRootItem Test Suite', () => {
    let testWorkspaceDir: string;
    let fileExplorerRoot: vsplotter.FileExplorerRootItem;
    let mockVSCode: any;
    let mockOnTreeUpdate: () => void;
    let treeUpdateCallCount: number;

    suiteSetup(() => {
        // Create a temporary test workspace directory
        testWorkspaceDir = path.join(__dirname, '..', '..', 'src', 'test', 'testWorkspace');
        if (!fs.existsSync(testWorkspaceDir)) {
            fs.mkdirSync(testWorkspaceDir, { recursive: true });
        }
    });

    suiteTeardown(() => {
        // Clean up test workspace directory
        if (fs.existsSync(testWorkspaceDir)) {
            fs.rmSync(testWorkspaceDir, { recursive: true, force: true });
        }
    });

    setup(() => {
        treeUpdateCallCount = 0;
        mockOnTreeUpdate = () => {
            treeUpdateCallCount++;
        };
        fileExplorerRoot = new vsplotter.FileExplorerRootItem(mockOnTreeUpdate);

        // Create mock VSCode API
        mockVSCode = {
            workspace: {
                workspaceFolders: [
                    { name: 'testWorkspace', uri: { fsPath: testWorkspaceDir } }
                ],
                fs: {
                    readDirectory: async (uri: vscode.Uri) => {
                        const dirPath = uri.fsPath;
                        if (!fs.existsSync(dirPath)) {
                            throw new Error('Directory does not exist');
                        }
                        
                        const entries: [string, vscode.FileType][] = [];
                        const items = fs.readdirSync(dirPath, { withFileTypes: true });
                        
                        for (const item of items) {
                            const fileType = item.isDirectory() ? vscode.FileType.Directory : vscode.FileType.File;
                            entries.push([item.name, fileType]);
                        }
                        
                        return entries;
                    }
                },
                getConfiguration: (section?: string) => ({
                    get: (key: string, defaultValue?: any) => {
                        // Return default values for UserSettings
                        if (key === 'fileExtensions') {
                            return ['.csv', '.json'];
                        }
                        return defaultValue;
                    }
                }),
                createFileSystemWatcher: (pattern: any) => ({
                    onDidChange: () => {},
                    onDidCreate: () => {},
                    onDidDelete: () => {},
                    dispose: () => {}
                })
            },
            window: {
                createStatusBarItem: (alignment: vscode.StatusBarAlignment, priority: number) => ({
                    show: () => {},
                    text: '',
                    dispose: () => {}
                })
            },
            FileType: vscode.FileType,
            Uri: {
                file: (fsPath: string) => ({ fsPath }),
                joinPath: (uri: vscode.Uri, ...pathSegments: string[]) => ({
                    fsPath: path.join(uri.fsPath, ...pathSegments)
                })
            },
            StatusBarAlignment: vscode.StatusBarAlignment,
            ThemeIcon: vscode.ThemeIcon,
            TreeItemCollapsibleState: vscode.TreeItemCollapsibleState,
            CancellationTokenSource: class MockCancellationTokenSource {
                private _token: vscode.CancellationToken;
                
                constructor() {
                    this._token = {
                        isCancellationRequested: false,
                        onCancellationRequested: () => ({ dispose: () => {} })
                    };
                }
                
                get token(): vscode.CancellationToken {
                    return this._token;
                }
                
                cancel(): void {
                    (this._token as any).isCancellationRequested = true;
                }
                
                dispose(): void {
                    // Mock dispose
                }
            },
            createFileSystemWatcher: (pattern: any) => ({
                onDidChange: () => {},
                onDidCreate: () => {},
                onDidDelete: () => {},
                dispose: () => {}
            }),
            RelativePattern: class {
                constructor(public base: any, public pattern: string) {}
            }
        };
    });

    teardown(() => {
        fileExplorerRoot.dispose();
    });

    test('constructor should initialize correctly', () => {
        assert.strictEqual(fileExplorerRoot.label, 'File Explorer');
        assert.strictEqual(fileExplorerRoot.tooltip, 'Workspace files with saved plots');
        assert.strictEqual(fileExplorerRoot.contextValue, 'root');
        assert.strictEqual(fileExplorerRoot.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
        assert.strictEqual(fileExplorerRoot.workspaceFolders.size, 0);
    });

    test('hasSupportedFiles should return true for directory with supported files', async () => {
        // Create test directory with supported files
        const testDir = path.join(testWorkspaceDir, 'hasSupportedFiles');
        fs.mkdirSync(testDir, { recursive: true });
        
        // Create supported files
        fs.writeFileSync(path.join(testDir, 'data.csv'), 'x,y\n1,2\n3,4');
        fs.writeFileSync(path.join(testDir, 'data.json'), '[]');
        
        const dirUri = mockVSCode.Uri.file(testDir);
        const result = await (fileExplorerRoot as any).hasSupportedFiles(
            dirUri, 
            ['.csv', '.json'], 
            mockVSCode
        );
        
        assert.strictEqual(result, true);
    });

    test('hasSupportedFiles should return false for directory without supported files', async () => {
        // Create test directory with unsupported files
        const testDir = path.join(testWorkspaceDir, 'noSupportedFiles');
        fs.mkdirSync(testDir, { recursive: true });
        
        // Create unsupported files
        fs.writeFileSync(path.join(testDir, 'readme.txt'), 'Some text');
        fs.writeFileSync(path.join(testDir, 'script.js'), 'console.log("hello");');
        
        const dirUri = mockVSCode.Uri.file(testDir);
        const result = await (fileExplorerRoot as any).hasSupportedFiles(
            dirUri, 
            ['.csv', '.json'], 
            mockVSCode
        );
        
        assert.strictEqual(result, false);
    });

    test('hasSupportedFiles should return true for directory with supported files in subdirectories', async () => {
        // Create test directory structure
        const testDir = path.join(testWorkspaceDir, 'nestedSupportedFiles');
        fs.mkdirSync(testDir, { recursive: true });
        
        // Create subdirectory with supported files
        const subDir = path.join(testDir, 'data');
        fs.mkdirSync(subDir, { recursive: true });
        fs.writeFileSync(path.join(subDir, 'data.csv'), 'x,y\n1,2\n3,4');
        
        // Create unsupported files in root
        fs.writeFileSync(path.join(testDir, 'readme.txt'), 'Some text');
        
        const dirUri = mockVSCode.Uri.file(testDir);
        const result = await (fileExplorerRoot as any).hasSupportedFiles(
            dirUri, 
            ['.csv', '.json'], 
            mockVSCode
        );
        
        assert.strictEqual(result, true);
    });

    test('hasSupportedFiles should handle cancellation', async () => {
        const testDir = path.join(testWorkspaceDir, 'cancellationTest');
        fs.mkdirSync(testDir, { recursive: true });
        
        // Create a large number of files to test cancellation
        for (let i = 0; i < 10; i++) {
            fs.writeFileSync(path.join(testDir, `file${i}.txt`), 'content');
        }
        
        const dirUri = mockVSCode.Uri.file(testDir);
        const cancellationToken = {
            isCancellationRequested: true
        };
        
        const result = await (fileExplorerRoot as any).hasSupportedFiles(
            dirUri, 
            ['.csv', '.json'], 
            mockVSCode,
            cancellationToken
        );
        
        assert.strictEqual(result, false);
    });

    test('hasSupportedFiles should handle directory read errors', async () => {
        const nonExistentDir = path.join(testWorkspaceDir, 'nonExistent');
        const dirUri = mockVSCode.Uri.file(nonExistentDir);
        
        const result = await (fileExplorerRoot as any).hasSupportedFiles(
            dirUri, 
            ['.csv', '.json'], 
            mockVSCode
        );
        
        assert.strictEqual(result, false);
    });

    test('initializeExplorer should populate workspace folders', async () => {
        // Create test workspace structure
        const workspaceDir = path.join(testWorkspaceDir, 'workspace1');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        // Create supported files
        fs.writeFileSync(path.join(workspaceDir, 'data1.csv'), 'x,y\n1,2\n3,4');
        fs.writeFileSync(path.join(workspaceDir, 'data2.json'), '[]');
        
        // Create subdirectory with supported files
        const subDir = path.join(workspaceDir, 'subdir');
        fs.mkdirSync(subDir, { recursive: true });
        fs.writeFileSync(path.join(subDir, 'data3.csv'), 'a,b\n1,2\n3,4');
        
        // Create subdirectory without supported files (should be excluded)
        const emptySubDir = path.join(workspaceDir, 'emptySubdir');
        fs.mkdirSync(emptySubDir, { recursive: true });
        fs.writeFileSync(path.join(emptySubDir, 'readme.txt'), 'No supported files here');
        
        // Update mock workspace folders
        mockVSCode.workspace.workspaceFolders = [
            { name: 'workspace1', uri: { fsPath: workspaceDir } }
        ];
        
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        // Verify workspace folders were added
        assert.strictEqual(fileExplorerRoot.workspaceFolders.size, 1);
        assert.ok(fileExplorerRoot.workspaceFolders.has(workspaceDir));
        
        // Verify tree structure
        const children = fileExplorerRoot.children;
        assert.strictEqual(children.length, 1);
        
        const workspaceFolder = children[0];
        assert.strictEqual(workspaceFolder.label, 'workspace1');
        assert.strictEqual(workspaceFolder.contextValue, 'workspace-folder');
        
        // Verify files were added
        const fileChildren = workspaceFolder.children;
        assert.strictEqual(fileChildren.length, 3); // data1.csv, data2.json, subdir
        
        // Check that files are present
        const fileNames = fileChildren.map(child => child.label);
        assert.ok(fileNames.includes('data1.csv'));
        assert.ok(fileNames.includes('data2.json'));
        assert.ok(fileNames.includes('subdir'));
        
        // Check that emptySubdir was excluded
        assert.ok(!fileNames.includes('emptySubdir'));
        
        // Verify subdirectory structure
        const subdirItem = fileChildren.find(child => child.label === 'subdir');
        assert.ok(subdirItem);
        assert.strictEqual(subdirItem!.children.length, 1);
        assert.strictEqual(subdirItem!.children[0].label, 'data3.csv');
    });

    test('initializeExplorer should handle empty workspace', async () => {
        mockVSCode.workspace.workspaceFolders = [];
        
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        assert.strictEqual(fileExplorerRoot.workspaceFolders.size, 0);
        assert.strictEqual(fileExplorerRoot.children.length, 0);
    });

    test('initializeExplorer should handle workspace with no supported files', async () => {
        // Create workspace with only unsupported files
        const workspaceDir = path.join(testWorkspaceDir, 'noSupportedFiles');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        fs.writeFileSync(path.join(workspaceDir, 'readme.txt'), 'Some text');
        fs.writeFileSync(path.join(workspaceDir, 'script.js'), 'console.log("hello");');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'noSupportedFiles', uri: { fsPath: workspaceDir } }
        ];
        
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        // Workspace folder should still be added (root level)
        assert.strictEqual(fileExplorerRoot.workspaceFolders.size, 1);
        assert.strictEqual(fileExplorerRoot.children.length, 1);
        
        // But it should have no children (no supported files)
        const workspaceFolder = fileExplorerRoot.children[0];
        assert.strictEqual(workspaceFolder.children.length, 0);
    });

    test('initializeExplorer should handle cancellation', async () => {
        // Create a large workspace to test cancellation
        const workspaceDir = path.join(testWorkspaceDir, 'largeWorkspace');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        // Create many subdirectories with files
        for (let i = 0; i < 5; i++) {
            const subDir = path.join(workspaceDir, `subdir${i}`);
            fs.mkdirSync(subDir, { recursive: true });
            fs.writeFileSync(path.join(subDir, `data${i}.csv`), 'x,y\n1,2\n3,4');
        }
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'largeWorkspace', uri: { fsPath: workspaceDir } }
        ];
        
        // Start initialization
        const initPromise = fileExplorerRoot.initializeExplorer(mockVSCode);
        
        // Cancel immediately
        fileExplorerRoot.cancelScan();
        
        await initPromise;
        
        // Should have been cancelled (workspace folder might still be added)
        // The exact state depends on timing, but it should not crash
        assert.ok(true); // Test passes if no exception is thrown
    });

    test('initializeExplorer should call onTreeUpdate callback', async () => {
        const workspaceDir = path.join(testWorkspaceDir, 'callbackTest');
        fs.mkdirSync(workspaceDir, { recursive: true });
        fs.writeFileSync(path.join(workspaceDir, 'data.csv'), 'x,y\n1,2\n3,4');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'callbackTest', uri: { fsPath: workspaceDir } }
        ];
        
        const initialCallCount = treeUpdateCallCount;
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        // Should have called the callback at least once
        assert.ok(treeUpdateCallCount > initialCallCount);
    });

    test('findFileItem should find files in tree structure', async () => {
        const workspaceDir = path.join(testWorkspaceDir, 'findFileTest');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        const filePath = path.join(workspaceDir, 'data.csv');
        fs.writeFileSync(filePath, 'x,y\n1,2\n3,4');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'findFileTest', uri: { fsPath: workspaceDir } }
        ];
        
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        const foundItem = fileExplorerRoot.findFileItem(filePath);
        assert.ok(foundItem);
        assert.strictEqual(foundItem!.filename, filePath);
        assert.strictEqual(foundItem!.label, 'data.csv');
    });

    test('findFileItem should return undefined for non-existent file', () => {
        const nonExistentPath = path.join(testWorkspaceDir, 'nonExistent.csv');
        const foundItem = fileExplorerRoot.findFileItem(nonExistentPath);
        assert.strictEqual(foundItem, undefined);
    });

    test('addSavedPlot should add plot to file item', async () => {
        const workspaceDir = path.join(testWorkspaceDir, 'addSavedPlotTest');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        const filePath = path.join(workspaceDir, 'data.csv');
        fs.writeFileSync(filePath, 'x,y\n1,2\n3,4');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'addSavedPlotTest', uri: { fsPath: workspaceDir } }
        ];
        
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        const settings = new vsplotter.PlotSettings('x', ['y']);
        fileExplorerRoot.addSavedPlot(filePath, settings);
        
        const fileItem = fileExplorerRoot.findFileItem(filePath);
        assert.ok(fileItem);
        assert.strictEqual(fileItem!.children.length, 1);
        assert.strictEqual(fileItem!.children[0].label, settings.title);
        assert.deepStrictEqual(fileItem!.children[0].settings, settings);
    });

    test('addSavedPlot should not add duplicate plots', async () => {
        const workspaceDir = path.join(testWorkspaceDir, 'duplicatePlotTest');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        const filePath = path.join(workspaceDir, 'data.csv');
        fs.writeFileSync(filePath, 'x,y\n1,2\n3,4');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'duplicatePlotTest', uri: { fsPath: workspaceDir } }
        ];
        
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        const settings = new vsplotter.PlotSettings('x', ['y']);
        fileExplorerRoot.addSavedPlot(filePath, settings);
        fileExplorerRoot.addSavedPlot(filePath, settings); // Add same settings again
        
        const fileItem = fileExplorerRoot.findFileItem(filePath);
        assert.ok(fileItem);
        assert.strictEqual(fileItem!.children.length, 1); // Should still be 1, not 2
    });

    test('removeSavedPlot should remove plot from file item', async () => {
        const workspaceDir = path.join(testWorkspaceDir, 'removeSavedPlotTest');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        const filePath = path.join(workspaceDir, 'data.csv');
        fs.writeFileSync(filePath, 'x,y\n1,2\n3,4');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'removeSavedPlotTest', uri: { fsPath: workspaceDir } }
        ];
        
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        const settings = new vsplotter.PlotSettings('x', ['y']);
        fileExplorerRoot.addSavedPlot(filePath, settings);
        
        let fileItem = fileExplorerRoot.findFileItem(filePath);
        assert.strictEqual(fileItem!.children.length, 1);
        
        fileExplorerRoot.removeSavedPlot(filePath, settings);
        
        // Scanned workspace files stay in the explorer (and map) after the last plot is removed.
        // Only orphan root file nodes created by addSavedPlot are torn down when empty.
        fileItem = fileExplorerRoot.findFileItem(filePath);
        assert.notStrictEqual(fileItem, undefined);
        assert.strictEqual(fileItem!.children.length, 0);
    });

    test('removeSavedPlot should handle non-existent file', () => {
        const nonExistentPath = path.join(testWorkspaceDir, 'nonExistent.csv');
        const settings = new vsplotter.PlotSettings('x', ['y']);
        
        // Should not throw an error
        assert.doesNotThrow(() => {
            fileExplorerRoot.removeSavedPlot(nonExistentPath, settings);
        });
    });

    test('cancelScan should cancel ongoing scan', () => {
        // Should not throw an error when no scan is running
        assert.doesNotThrow(() => {
            fileExplorerRoot.cancelScan();
        });
        
        // Should not throw an error when scan is running
        const workspaceDir = path.join(testWorkspaceDir, 'cancelTest');
        fs.mkdirSync(workspaceDir, { recursive: true });
        fs.writeFileSync(path.join(workspaceDir, 'data.csv'), 'x,y\n1,2\n3,4');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'cancelTest', uri: { fsPath: workspaceDir } }
        ];
        
        // Start scan and immediately cancel
        const initPromise = fileExplorerRoot.initializeExplorer(mockVSCode);
        fileExplorerRoot.cancelScan();
        
        return initPromise.then(() => {
            // Should complete without error
            assert.ok(true);
        });
    });

    test('dispose should clean up resources', () => {
        // Should not throw an error
        assert.doesNotThrow(() => {
            fileExplorerRoot.dispose();
        });
        
        // Should be able to dispose multiple times
        assert.doesNotThrow(() => {
            fileExplorerRoot.dispose();
        });
    });

    test('should handle deeply nested directory structure', async () => {
        // Create deeply nested structure
        const workspaceDir = path.join(testWorkspaceDir, 'deepNested');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        // Create 3 levels of nesting
        const level1 = path.join(workspaceDir, 'level1');
        const level2 = path.join(level1, 'level2');
        const level3 = path.join(level2, 'level3');
        
        fs.mkdirSync(level3, { recursive: true });
        
        // Add supported files at different levels
        fs.writeFileSync(path.join(level1, 'data1.csv'), 'x,y\n1,2\n3,4');
        fs.writeFileSync(path.join(level2, 'data2.json'), '[]');
        fs.writeFileSync(path.join(level3, 'data3.csv'), 'a,b\n1,2\n3,4');
        
        // Add unsupported files that should be ignored
        fs.writeFileSync(path.join(level2, 'readme.txt'), 'Some text');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'deepNested', uri: { fsPath: workspaceDir } }
        ];
        
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        // Verify all levels are included
        const workspaceFolder = fileExplorerRoot.children[0];
        assert.strictEqual(workspaceFolder.children.length, 1); // level1
        
        const level1Item = workspaceFolder.children[0];
        assert.strictEqual(level1Item.children.length, 2); // data1.csv, level2
        
        const level2Item = level1Item.children.find(child => child.label === 'level2');
        assert.ok(level2Item);
        assert.strictEqual(level2Item!.children.length, 2); // data2.json, level3
        
        const level3Item = level2Item!.children.find(child => child.label === 'level3');
        assert.ok(level3Item);
        assert.strictEqual(level3Item!.children.length, 1); // data3.csv
    });

    test('should handle mixed file types in same directory', async () => {
        const workspaceDir = path.join(testWorkspaceDir, 'mixedFiles');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        // Create mix of supported and unsupported files
        fs.writeFileSync(path.join(workspaceDir, 'data.csv'), 'x,y\n1,2\n3,4');
        fs.writeFileSync(path.join(workspaceDir, 'config.json'), '{}');
        fs.writeFileSync(path.join(workspaceDir, 'readme.txt'), 'Some text');
        fs.writeFileSync(path.join(workspaceDir, 'script.js'), 'console.log("hello");');
        fs.writeFileSync(path.join(workspaceDir, 'data.xml'), '<root></root>');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'mixedFiles', uri: { fsPath: workspaceDir } }
        ];
        
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        const workspaceFolder = fileExplorerRoot.children[0];
        const fileNames = workspaceFolder.children.map(child => child.label);
        
        
        // Should only include supported files
        assert.ok(fileNames.includes('data.csv'));
        assert.ok(fileNames.includes('config.json'));
        assert.ok(!fileNames.includes('readme.txt'));
        assert.ok(!fileNames.includes('script.js'));
        assert.ok(!fileNames.includes('data.xml'));
    });

    test('should not create duplicate workspace folders on refresh', async () => {
        const workspaceDir = path.join(testWorkspaceDir, 'refreshTest');
        fs.mkdirSync(workspaceDir, { recursive: true });
        fs.writeFileSync(path.join(workspaceDir, 'data.csv'), 'x,y\n1,2\n3,4');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'refreshTest', uri: { fsPath: workspaceDir } }
        ];
        
        // First initialization
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        // Verify initial state
        assert.strictEqual(fileExplorerRoot.children.length, 1);
        assert.strictEqual(fileExplorerRoot.workspaceFolders.size, 1);
        assert.strictEqual(fileExplorerRoot.children[0].label, 'refreshTest');
        
        // Simulate refresh by calling initializeExplorer again
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        // Verify no duplicates were created
        assert.strictEqual(fileExplorerRoot.children.length, 1);
        assert.strictEqual(fileExplorerRoot.workspaceFolders.size, 1);
        assert.strictEqual(fileExplorerRoot.children[0].label, 'refreshTest');
        
        // Verify the workspace folder is still properly mapped
        assert.ok(fileExplorerRoot.workspaceFolders.has(workspaceDir));
    });

    test('should handle multiple workspace folders without duplicates on refresh', async () => {
        const workspaceDir1 = path.join(testWorkspaceDir, 'workspace1');
        const workspaceDir2 = path.join(testWorkspaceDir, 'workspace2');
        
        fs.mkdirSync(workspaceDir1, { recursive: true });
        fs.mkdirSync(workspaceDir2, { recursive: true });
        
        fs.writeFileSync(path.join(workspaceDir1, 'data1.csv'), 'x,y\n1,2\n3,4');
        fs.writeFileSync(path.join(workspaceDir2, 'data2.json'), '[]');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'workspace1', uri: { fsPath: workspaceDir1 } },
            { name: 'workspace2', uri: { fsPath: workspaceDir2 } }
        ];
        
        // First initialization
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        // Verify initial state
        assert.strictEqual(fileExplorerRoot.children.length, 2);
        assert.strictEqual(fileExplorerRoot.workspaceFolders.size, 2);
        
        const folderNames = fileExplorerRoot.children.map(child => child.label);
        assert.ok(folderNames.includes('workspace1'));
        assert.ok(folderNames.includes('workspace2'));
        
        // Simulate refresh by calling initializeExplorer again
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        
        // Verify no duplicates were created
        assert.strictEqual(fileExplorerRoot.children.length, 2);
        assert.strictEqual(fileExplorerRoot.workspaceFolders.size, 2);
        
        const refreshedFolderNames = fileExplorerRoot.children.map(child => child.label);
        assert.ok(refreshedFolderNames.includes('workspace1'));
        assert.ok(refreshedFolderNames.includes('workspace2'));
        
        // Verify both workspace folders are still properly mapped
        assert.ok(fileExplorerRoot.workspaceFolders.has(workspaceDir1));
        assert.ok(fileExplorerRoot.workspaceFolders.has(workspaceDir2));
    });

    test('should handle parallel processing efficiently', async () => {
        const workspaceDir = path.join(testWorkspaceDir, 'parallelTest');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        // Create multiple subdirectories with files to test parallel processing
        const subdirs = ['dir1', 'dir2', 'dir3', 'dir4', 'dir5'];
        for (const subdir of subdirs) {
            const subdirPath = path.join(workspaceDir, subdir);
            fs.mkdirSync(subdirPath, { recursive: true });
            fs.writeFileSync(path.join(subdirPath, 'data.csv'), 'x,y\n1,2\n3,4');
        }
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'parallelTest', uri: { fsPath: workspaceDir } }
        ];
        
        const startTime = Date.now();
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        const endTime = Date.now();
        
        // Verify all subdirectories were found
        const workspaceFolder = fileExplorerRoot.children[0];
        assert.strictEqual(workspaceFolder.children.length, 5); // All 5 subdirectories
        
        // Verify files were found in each subdirectory
        for (const subdir of subdirs) {
            const subdirItem = workspaceFolder.children.find(child => child.label === subdir);
            assert.ok(subdirItem);
            assert.strictEqual(subdirItem!.children.length, 1); // data.csv file
        }
        
        // The scan should complete reasonably quickly (less than 5 seconds for this test)
        const duration = endTime - startTime;
        assert.ok(duration < 5000, `Scan took too long: ${duration}ms`);
    });

    test('should find files in deep directory structures', async () => {
        const workspaceDir = path.join(testWorkspaceDir, 'deepStructure');
        fs.mkdirSync(workspaceDir, { recursive: true });
        
        // Create a deep directory structure (8 levels deep)
        let currentPath = workspaceDir;
        for (let i = 1; i <= 8; i++) {
            currentPath = path.join(currentPath, `level${i}`);
            fs.mkdirSync(currentPath, { recursive: true });
        }
        
        // Add a supported file at the deepest level
        fs.writeFileSync(path.join(currentPath, 'deepfile.csv'), 'x,y\n1,2\n3,4');
        
        // Add some intermediate files
        fs.writeFileSync(path.join(workspaceDir, 'level1', 'level2', 'intermediate.csv'), 'x,y\n5,6\n7,8');
        
        mockVSCode.workspace.workspaceFolders = [
            { name: 'deepStructure', uri: { fsPath: workspaceDir } }
        ];
        
        const startTime = Date.now();
        await fileExplorerRoot.initializeExplorer(mockVSCode);
        const endTime = Date.now();
        
        // Verify the deep structure was found and populated
        const workspaceFolder = fileExplorerRoot.children[0];
        assert.ok(workspaceFolder);
        
        // Should find the intermediate file in level1/level2
        const level1Item = workspaceFolder.children.find(child => child.label === 'level1');
        assert.ok(level1Item);
        
        const level2Item = level1Item!.children.find(child => child.label === 'level2');
        assert.ok(level2Item);
        
        // Should have the intermediate file
        const intermediateFile = level2Item!.children.find(child => child.label === 'intermediate.csv');
        assert.ok(intermediateFile);
        
        // Should also have the deep directory structure
        let currentItem = level2Item;
        for (let i = 3; i <= 8; i++) {
            const nextLevel = currentItem!.children.find(child => child.label === `level${i}`);
            assert.ok(nextLevel, `Level ${i} should be found`);
            currentItem = nextLevel;
        }
        
        // Should have the deep file
        const deepFile = currentItem!.children.find(child => child.label === 'deepfile.csv');
        assert.ok(deepFile);
        
        // The scan should complete in reasonable time even with deep structure
        const duration = endTime - startTime;
        assert.ok(duration < 10000, `Deep structure scan took too long: ${duration}ms`);
    });
});
