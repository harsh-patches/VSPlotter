import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    FormatRegistry,
    parseFormatHandlers,
    isValidFormatHandler,
    substituteFormatVariables,
    resolveOutputPath,
    isOutputPathAllowed,
    isOutputFresh,
    buildFormatVarContext,
    buildConverterArgs,
    buildCommandLine,
    runConverter,
    runJsConverter,
    resolveConverterCommand,
    resolveModulePath,
    buildJsCommandLine,
    describeHandlerCommand,
    isJsFormatHandler,
    createThrottledProgressReporter,
    ensureConvertedFile,
    setFormatRegistry,
    setFormatConversionHost,
    getFormatRegistry,
    getBuiltinFormatHandlers,
    cleanConvertedOutputs,
    type FormatConversionHost,
    type FormatHandler,
    type ConversionSidecarRecord,
    type FormatProgressUpdate,
} from '../formats';
import {
    parseFile,
    syncFormatRegistry,
    getEffectiveFileExtensions,
    SUPPORTED_FILE_TYPES,
    createFormatHandlerTreeItem,
} from '../vsplotter';
import * as vscode from 'vscode';

suite('Format handlers — validation & substitution', () => {
    test('isValidFormatHandler accepts a minimal handler', () => {
        assert.strictEqual(isValidFormatHandler({
            extensions: ['.parquet'],
            command: 'python',
            args: ['${file}', '${output}'],
            output: '${fileDir}/out.csv'
        }), true);
    });

    test('isValidFormatHandler accepts a module handler', () => {
        assert.strictEqual(isValidFormatHandler({
            extensions: ['.vspexample'],
            module: '${workspaceFolder}/tools/convert.js',
            output: '${fileDir}/out.csv'
        }), true);
    });

    test('isValidFormatHandler rejects bad shapes', () => {
        assert.strictEqual(isValidFormatHandler(null), false);
        assert.strictEqual(isValidFormatHandler({ extensions: [], command: 'x', args: [], output: 'o' }), false);
        assert.strictEqual(isValidFormatHandler({
            extensions: ['parquet'], // missing leading dot
            command: 'python',
            args: [],
            output: 'o.csv'
        }), false);
        assert.strictEqual(isValidFormatHandler({
            extensions: ['.x'],
            command: '',
            args: [],
            output: 'o.csv'
        }), false);
        assert.strictEqual(isValidFormatHandler({
            extensions: ['.x'],
            command: 'python',
            args: [1 as unknown as string],
            output: 'o.csv'
        }), false);
        // neither command nor module
        assert.strictEqual(isValidFormatHandler({
            extensions: ['.x'],
            output: 'o.csv'
        }), false);
        // both command and module
        assert.strictEqual(isValidFormatHandler({
            extensions: ['.x'],
            command: 'node',
            args: [],
            module: 'x.js',
            output: 'o.csv'
        }), false);
        // module with args is invalid
        assert.strictEqual(isValidFormatHandler({
            extensions: ['.x'],
            module: 'x.js',
            args: ['a'],
            output: 'o.csv'
        }), false);
    });

    test('FormatHandler schema forbids module+args and documents case-insensitive extensions', () => {
        const schemaPath = path.join(__dirname, '..', '..', 'schemas', 'vsplotter.json');
        const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
        const fh = schema.definitions.FormatHandler;
        const moduleBranch = fh.oneOf.find((b: { required?: string[] }) => b.required?.includes('module'));
        assert.ok(moduleBranch, 'schema must have a module branch');
        assert.ok(moduleBranch.not?.anyOf, 'module branch must forbid command and args');
        const forbidden = moduleBranch.not.anyOf.map((n: { required: string[] }) => n.required[0]).sort();
        assert.deepStrictEqual(forbidden, ['args', 'command']);
        assert.ok(
            /case-insensitive/i.test(fh.properties.extensions.description),
            'extensions description should mention case-insensitive matching'
        );
        // Runtime still accepts uppercase and normalizes
        assert.strictEqual(isValidFormatHandler({
            extensions: ['.PARQUET'],
            command: 'python',
            args: ['${file}', '${output}'],
            output: '${fileDir}/out.csv'
        }), true);
    });

    test('bundled format-demo JSON examples match FormatHandler contract', () => {
        const demo = JSON.parse(fs.readFileSync(
            path.join(__dirname, '..', '..', 'media', 'data', 'format-demo', 'vsplotter.formats.example.json'),
            'utf8'
        ));
        const handlers = parseFormatHandlers(demo.__formats__, true);
        assert.ok(handlers.some(h => h.name === 'vspexample'));
        assert.ok(handlers.some(h => h.extensions.includes('.h5') && h.extensions.includes('.hdf5')));
        for (const raw of Object.values(demo.__formats__) as unknown[]) {
            assert.ok(isValidFormatHandler(raw), 'every bundled __formats__ entry must be valid');
        }
        const dash = demo.__dashboards__['Format Demo'];
        assert.ok(Array.isArray(dash.files) && dash.files.length >= 2, 'Format Demo uses explicit files');
        assert.ok(typeof dash.match === 'string', 'Format Demo keeps match as reusable discovery pattern');
    });

    test('parseFormatHandlers skips invalid entries and keeps valid ones', () => {
        const warnings: string[] = [];
        const handlers = parseFormatHandlers({
            good: {
                extensions: ['.PARQUET'],
                command: 'python',
                args: ['${file}', '${output}'],
                output: '${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv'
            },
            bad: { extensions: ['nope'] }
        }, true, warnings);
        assert.strictEqual(handlers.length, 1);
        assert.strictEqual(handlers[0].name, 'good');
        assert.deepStrictEqual(handlers[0].extensions, ['.parquet']);
        assert.strictEqual(handlers[0].fromWorkspace, true);
        assert.ok(warnings.some(w => w.includes('bad')));
    });

    test('substituteFormatVariables replaces all known vars', () => {
        const ctx = {
            file: '/data/run.parquet',
            fileDir: '/data',
            fileBasename: 'run.parquet',
            fileBasenameNoExt: 'run',
            output: '/data/.vsplotter/run.csv',
            workspaceFolder: '/ws',
            extensionPath: '/ext'
        };
        assert.strictEqual(
            substituteFormatVariables('${file} ${fileDir} ${fileBasename} ${fileBasenameNoExt} ${output} ${workspaceFolder} ${extensionPath}', ctx),
            '/data/run.parquet /data run.parquet run /data/.vsplotter/run.csv /ws /ext'
        );
        assert.strictEqual(substituteFormatVariables('${unknown}', ctx), '${unknown}');
    });

    test('substituteFormatVariables handles Windows-style paths', () => {
        const ctx = buildFormatVarContext(
            'C:\\data\\run.parquet',
            'C:\\ws',
            'C:\\ext',
            {}
        );
        const out = substituteFormatVariables('${fileDir}\\${fileBasenameNoExt}.csv', ctx);
        assert.ok(out.includes('run.csv'));
        assert.ok(out.includes('data') || out.includes('data'));
    });

    test('resolveOutputPath resolves relative output against fileDir', () => {
        const handler: FormatHandler = {
            name: 't',
            extensions: ['.fake'],
            command: 'node',
            args: [],
            output: 'converted/${fileBasenameNoExt}.csv',
            outputFormat: 'csv',
            timeoutMs: 30000,
            fromWorkspace: false
        };
        const resolved = resolveOutputPath(handler, '/proj/data/a.fake', '/proj', '/ext', {});
        assert.strictEqual(path.normalize(resolved), path.normalize('/proj/data/converted/a.csv'));
    });

    test('resolveOutputPath appends sanitized params to basename', () => {
        const handler: FormatHandler = {
            name: 't',
            extensions: ['.h5'],
            command: 'python',
            args: [],
            output: '${workspaceFolder}/.vsplotter/${fileBasenameNoExt}.csv',
            outputFormat: 'csv',
            timeoutMs: 30000,
            fromWorkspace: true
        };
        const resolved = resolveOutputPath(
            handler,
            '/proj/run.h5',
            '/proj',
            '/ext',
            { dataset: '/group/data' }
        );
        assert.ok(resolved.includes('dataset-group_data') || resolved.includes('dataset-_group_data') || resolved.includes('run_dataset'));
        assert.ok(resolved.endsWith('.csv'));
    });

    test('isOutputPathAllowed enforces workspace roots', () => {
        assert.strictEqual(isOutputPathAllowed('/ws/a/out.csv', ['/ws']), true);
        assert.strictEqual(isOutputPathAllowed('/other/out.csv', ['/ws']), false);
    });
});

suite('FormatRegistry', () => {
    test('workspace handlers win over settings on extension conflict', () => {
        const reg = new FormatRegistry();
        const settings = parseFormatHandlers({
            s: { extensions: ['.parquet'], command: 'a', args: [], output: 'o.csv' }
        }, false);
        const workspace = parseFormatHandlers({
            w: { extensions: ['.parquet'], command: 'b', args: [], output: 'o.csv' }
        }, true);
        const warnings = reg.replace(workspace, settings);
        const h = reg.resolveHandler('/x/file.PARQUET');
        assert.ok(h);
        assert.strictEqual(h!.name, 'w');
        assert.ok(warnings.length >= 0);
        assert.deepStrictEqual(reg.allHandledExtensions(), ['.parquet']);
    });

    test('syncFormatRegistry merges configs and settings', () => {
        const prev = getFormatRegistry();
        const reg = new FormatRegistry();
        setFormatRegistry(reg);
        try {
            syncFormatRegistry(
                [{
                    __formats__: {
                        parquet: {
                            extensions: ['.parquet'],
                            command: 'python',
                            args: ['${file}', '${output}'],
                            output: '${file}.csv'
                        }
                    }
                }],
                {
                    tsvish: {
                        extensions: ['.tsv'],
                        command: 'cat',
                        args: ['${file}'],
                        output: '${file}.csv'
                    }
                }
            );
            assert.ok(reg.resolveHandler('a.parquet'));
            assert.ok(reg.resolveHandler('a.tsv'));
            const eff = getEffectiveFileExtensions(SUPPORTED_FILE_TYPES);
            assert.ok(eff.includes('.parquet'));
            assert.ok(eff.includes('.tsv'));
            assert.ok(eff.includes('.csv') || eff.includes('.json'));
        } finally {
            // Clear handlers so later suites that parse .tsv as plain CSV are not polluted.
            reg.replace([], []);
            setFormatRegistry(prev);
            prev?.replace([], []);
        }
    });

    test('recorded outputs can be tracked and queried', () => {
        const reg = new FormatRegistry();
        const p = path.resolve('/tmp/vsplotter-test-out.csv');
        reg.recordOutputPath(p);
        assert.strictEqual(reg.isRecordedOutput(p), true);
        reg.unrecordOutputPath(p);
        assert.strictEqual(reg.isRecordedOutput(p), false);
    });

    test('built-in parquet registers with fromBuiltin and appears in Formats tree', () => {
        const extRoot = path.join(__dirname, '..', '..');
        const builtins = getBuiltinFormatHandlers(extRoot, { parquetEnabled: true });
        assert.strictEqual(builtins.length, 1);
        assert.strictEqual(builtins[0].name, 'parquet');
        assert.ok(builtins[0].fromBuiltin);
        assert.ok(fs.existsSync(builtins[0].module!));

        const reg = new FormatRegistry();
        reg.replace([], [], builtins);
        const h = reg.resolveHandler(path.join(extRoot, 'media', 'data', 'format-demo', 'run.parquet'));
        assert.ok(h);
        assert.strictEqual(h!.fromBuiltin, true);

        const item = createFormatHandlerTreeItem(h!);
        const tip = item.tooltip as vscode.MarkdownString;
        assert.ok(tip.value.includes('built-in'), `expected built-in in tooltip, got: ${tip.value}`);
    });

    test('disabling builtinFormats.parquet omits the handler; workspace override wins', () => {
        const extRoot = path.join(__dirname, '..', '..');
        assert.deepStrictEqual(
            getBuiltinFormatHandlers(extRoot, { parquetEnabled: false }),
            []
        );

        const prev = getFormatRegistry();
        const reg = new FormatRegistry();
        setFormatRegistry(reg);
        try {
            syncFormatRegistry([], undefined, {
                extensionPath: extRoot,
                builtinParquetEnabled: false
            });
            assert.strictEqual(reg.resolveHandler('a.parquet'), undefined);

            const workspace = parseFormatHandlers({
                customPq: {
                    extensions: ['.parquet'],
                    module: path.join(extRoot, 'media', 'data', 'formats', 'parquet_to_table.js'),
                    output: '${workspaceFolder}/out.csv'
                }
            }, true);
            reg.replace(workspace, [], getBuiltinFormatHandlers(extRoot, { parquetEnabled: true }));
            const h = reg.resolveHandler('a.parquet');
            assert.ok(h);
            assert.strictEqual(h!.name, 'customPq');
            assert.strictEqual(h!.fromBuiltin, false);
            assert.strictEqual(h!.fromWorkspace, true);
        } finally {
            reg.replace([], []);
            setFormatRegistry(prev);
            prev?.replace([], []);
        }
    });
});

suite('Format converter runner & parseFile dispatch', () => {
    let tmpDir: string;
    let sourceFile: string;
    let fixtureScript: string;
    let registry: FormatRegistry;
    let sidecars: Map<string, ConversionSidecarRecord>;
    let prevRegistry: FormatRegistry | undefined;

    const makeHost = (overrides?: Partial<FormatConversionHost>): FormatConversionHost => {
        const host: FormatConversionHost = {
            isTrusted: () => true,
            getExtensionPath: () => path.join(__dirname, '..', '..'),
            getWorkspaceFolders: () => [tmpDir],
            getExtensionStoragePath: () => path.join(tmpDir, '.storage'),
            resolveParams: async () => ({}),
            ensureConsent: async () => true,
            getSidecar: (p) => sidecars.get(path.resolve(p)),
            setSidecar: (p, r) => { sidecars.set(path.resolve(p), r); },
            deleteSidecar: (p) => { sidecars.delete(path.resolve(p)); },
            getAllSidecars: () => [...sidecars.entries()],
            clearAllSidecars: () => { sidecars.clear(); },
            log: () => {},
            deleteOutputAfterLoadDefault: () => false,
            ...overrides
        };
        return host;
    };

    setup(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsplotter-fmt-'));
        sourceFile = path.join(tmpDir, 'sample.fake');
        fs.writeFileSync(sourceFile, 'binary-ish', 'utf8');
        fixtureScript = path.join(__dirname, 'fixtures', 'fake_to_csv.js');
        // When compiled, tests run from out/test — fixture is copied? tsc doesn't copy .js fixtures.
        // Prefer source path under src/test/fixtures.
        const srcFixture = path.join(__dirname, '..', '..', 'src', 'test', 'fixtures', 'fake_to_csv.js');
        if (fs.existsSync(srcFixture)) {
            fixtureScript = srcFixture;
        } else if (!fs.existsSync(fixtureScript)) {
            // write a local copy into tmp if missing
            fixtureScript = path.join(tmpDir, 'fake_to_csv.js');
            fs.writeFileSync(fixtureScript, fs.readFileSync(path.join(__dirname, 'fixtures', 'fake_to_csv.js'), 'utf8'));
        }
        registry = new FormatRegistry();
        sidecars = new Map();
        prevRegistry = getFormatRegistry();
        setFormatRegistry(registry);
        const handler: FormatHandler = {
            name: 'fake',
            extensions: ['.fake'],
            command: 'node',
            args: [fixtureScript, '${file}', '${output}'],
            output: '${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv',
            outputFormat: 'csv',
            timeoutMs: 15000,
            fromWorkspace: false
        };
        registry.replace([handler], []);
        setFormatConversionHost(makeHost());
    });

    teardown(() => {
        setFormatConversionHost(undefined);
        setFormatRegistry(prevRegistry);
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
            /* ignore */
        }
    });

    test('runConverter writes output via fixture script', async () => {
        const out = path.join(tmpDir, 'out.csv');
        await runConverter('node', [fixtureScript, sourceFile, out], out, 10000);
        assert.ok(fs.existsSync(out));
        const text = fs.readFileSync(out, 'utf8');
        assert.ok(text.includes('x,y'));
    });

    test('resolveConverterCommand falls back to host executable for bare node', () => {
        const candidates = resolveConverterCommand('node');
        assert.strictEqual(candidates[0].command, 'node');
        assert.strictEqual(candidates.length, 2);
        assert.strictEqual(candidates[1].command, process.execPath);
        assert.strictEqual(candidates[1].env?.ELECTRON_RUN_AS_NODE, '1');
        assert.deepStrictEqual(
            resolveConverterCommand('python').map(c => c.command),
            ['python3', 'python']
        );
        assert.deepStrictEqual(
            resolveConverterCommand('/usr/bin/customtool').map(c => c.command),
            ['/usr/bin/customtool']
        );
    });

    test('runConverter node fallback works when PATH lacks node', async () => {
        const prevPath = process.env.PATH;
        process.env.PATH = '';
        const out = path.join(tmpDir, 'out-nopath.csv');
        try {
            await runConverter('node', [fixtureScript, sourceFile, out], out, 15000);
        } finally {
            process.env.PATH = prevPath;
        }
        assert.ok(fs.existsSync(out));
        assert.ok(fs.readFileSync(out, 'utf8').includes('x,y'));
    });

    test('parseFile converts .fake through handler and returns rows', async () => {
        const data = await parseFile(sourceFile);
        assert.ok(data.headers.includes('x'));
        assert.ok(data.headers.includes('y'));
        assert.ok(data.rowData.length >= 3);
        assert.strictEqual(Number(data.rowData[0].x), 1);
        assert.strictEqual(Number(data.rowData[0].y), 10);
    });

    test('freshness skips reconversion on second parse', async () => {
        await parseFile(sourceFile);
        const out = path.join(tmpDir, '.vsplotter', 'converted', 'sample.csv');
        const counterPath = out + '.counter';
        const afterFirst = parseInt(fs.readFileSync(counterPath, 'utf8'), 10);
        await parseFile(sourceFile);
        const afterSecond = parseInt(fs.readFileSync(counterPath, 'utf8'), 10);
        assert.strictEqual(afterSecond, afterFirst, 'converter should not re-run when fresh');
    });

    test('touching source triggers reconversion', async () => {
        await parseFile(sourceFile);
        const out = path.join(tmpDir, '.vsplotter', 'converted', 'sample.csv');
        const counterPath = out + '.counter';
        const afterFirst = parseInt(fs.readFileSync(counterPath, 'utf8'), 10);
        const now = new Date(Date.now() + 2000);
        fs.utimesSync(sourceFile, now, now);
        // Also bump size so sidecar sourceSize mismatches even if mtime granularity is coarse
        fs.writeFileSync(sourceFile, 'binary-ish!', 'utf8');
        await parseFile(sourceFile);
        const afterSecond = parseInt(fs.readFileSync(counterPath, 'utf8'), 10);
        assert.ok(afterSecond > afterFirst, 'converter should re-run after source change');
    });

    test('deleteOutputAfterLoad removes output after parse', async () => {
        setFormatConversionHost(makeHost({ deleteOutputAfterLoadDefault: () => true }));
        const data = await parseFile(sourceFile);
        assert.ok(data.rowData.length >= 3);
        const out = path.join(tmpDir, '.vsplotter', 'converted', 'sample.csv');
        assert.strictEqual(fs.existsSync(out), false);
    });

    test('nonzero exit rejects and does not fall through to CSV', async () => {
        const prev = process.env.FAKE_FAIL;
        process.env.FAKE_FAIL = '1';
        try {
            await assert.rejects(() => parseFile(sourceFile), /forced failure|Converter failed/);
        } finally {
            if (prev === undefined) {
                delete process.env.FAKE_FAIL;
            } else {
                process.env.FAKE_FAIL = prev;
            }
        }
    });

    test('timeout rejects', async () => {
        const prev = process.env.FAKE_HANG;
        process.env.FAKE_HANG = '1';
        const handler: FormatHandler = {
            name: 'fake',
            extensions: ['.fake'],
            command: 'node',
            args: [fixtureScript, '${file}', '${output}'],
            output: '${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}-hang.csv',
            outputFormat: 'csv',
            timeoutMs: 200,
            fromWorkspace: false
        };
        registry.replace([handler], []);
        try {
            await assert.rejects(() => parseFile(sourceFile), /timed out/);
        } finally {
            if (prev === undefined) {
                delete process.env.FAKE_HANG;
            } else {
                process.env.FAKE_HANG = prev;
            }
        }
    });

    test('missing command yields ENOENT-style message', async () => {
        const handler: FormatHandler = {
            name: 'missing',
            extensions: ['.fake'],
            command: 'vsplotter-definitely-not-a-command-xyz',
            args: ['${file}', '${output}'],
            output: '${workspaceFolder}/out.csv',
            outputFormat: 'csv',
            timeoutMs: 5000,
            fromWorkspace: false
        };
        registry.replace([handler], []);
        await assert.rejects(() => parseFile(sourceFile), /not found/);
    });

    test('isOutputFresh requires matching sidecar', () => {
        const out = path.join(tmpDir, 'fresh.csv');
        fs.writeFileSync(out, 'x,y\n1,2\n', 'utf8');
        const st = fs.statSync(sourceFile);
        const cmd = 'node a b';
        assert.strictEqual(isOutputFresh(sourceFile, out, cmd, {}, undefined), false);
        const record: ConversionSidecarRecord = {
            sourcePath: path.resolve(sourceFile),
            sourceMtimeMs: st.mtimeMs,
            sourceSize: st.size,
            commandLine: cmd,
            params: {}
        };
        assert.strictEqual(isOutputFresh(sourceFile, out, cmd, {}, record), true);
        assert.strictEqual(isOutputFresh(sourceFile, out, 'other', {}, record), false);
    });

    test('cleanConvertedOutputs deletes recorded files', async () => {
        await parseFile(sourceFile);
        const out = path.join(tmpDir, '.vsplotter', 'converted', 'sample.csv');
        assert.ok(fs.existsSync(out));
        const n = cleanConvertedOutputs(registry, makeHost());
        assert.ok(n >= 1);
        assert.strictEqual(fs.existsSync(out), false);
    });

    test('ensureConvertedFile refuses untrusted workspace', async () => {
        setFormatConversionHost(makeHost({ isTrusted: () => false }));
        await assert.rejects(() => ensureConvertedFile(sourceFile), /untrusted/i);
    });

    test('buildConverterArgs substitutes and appends params', () => {
        const handler: FormatHandler = {
            name: 'h',
            extensions: ['.h5'],
            command: 'python',
            args: ['script.py', '${file}', '${output}'],
            output: '${fileBasenameNoExt}.csv',
            outputFormat: 'csv',
            timeoutMs: 1000,
            fromWorkspace: true
        };
        const out = '/ws/out.csv';
        const args = buildConverterArgs(handler, '/ws/a.h5', out, '/ws', '/ext', { dataset: '/g' });
        assert.ok(args.includes('/ws/a.h5'));
        assert.ok(args.includes(out));
        assert.ok(args.includes('--dataset'));
        assert.ok(args.includes('/g'));
        assert.ok(buildCommandLine('python', args).includes('script.py'));
    });
});

suite('JS format converter plugins', () => {
    let tmpDir: string;
    let sourceFile: string;
    let fixtureDir: string;
    let registry: FormatRegistry;
    let sidecars: Map<string, ConversionSidecarRecord>;
    let prevRegistry: FormatRegistry | undefined;
    let progressUpdates: FormatProgressUpdate[];

    const fixture = (name: string) => path.join(fixtureDir, name);

    const makeHost = (overrides?: Partial<FormatConversionHost>): FormatConversionHost => ({
        isTrusted: () => true,
        getExtensionPath: () => path.join(__dirname, '..', '..'),
        getWorkspaceFolders: () => [tmpDir],
        getExtensionStoragePath: () => path.join(tmpDir, '.storage'),
        resolveParams: async () => ({}),
        ensureConsent: async () => true,
        getSidecar: (p) => sidecars.get(path.resolve(p)),
        setSidecar: (p, r) => { sidecars.set(path.resolve(p), r); },
        deleteSidecar: (p) => { sidecars.delete(path.resolve(p)); },
        getAllSidecars: () => [...sidecars.entries()],
        clearAllSidecars: () => { sidecars.clear(); },
        log: () => {},
        deleteOutputAfterLoadDefault: () => false,
        withProgress: async (_title, task) => {
            await task((update) => { progressUpdates.push({ ...update }); });
        },
        ...overrides
    });

    const installJsHandler = (moduleRel: string, ext: string = '.fake'): FormatHandler => {
        const handler: FormatHandler = {
            name: 'js',
            extensions: [ext],
            module: fixture(moduleRel),
            output: '${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv',
            outputFormat: 'csv',
            timeoutMs: 5000,
            fromWorkspace: false
        };
        registry.replace([handler], []);
        return handler;
    };

    setup(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsplotter-jsfmt-'));
        sourceFile = path.join(tmpDir, 'sample.fake');
        fs.writeFileSync(sourceFile, '3', 'utf8');
        fixtureDir = path.join(__dirname, '..', '..', 'src', 'test', 'fixtures');
        registry = new FormatRegistry();
        sidecars = new Map();
        progressUpdates = [];
        prevRegistry = getFormatRegistry();
        setFormatRegistry(registry);
        setFormatConversionHost(makeHost());
    });

    teardown(() => {
        setFormatConversionHost(undefined);
        setFormatRegistry(prevRegistry);
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
            /* ignore */
        }
    });

    test('describeHandlerCommand / isJsFormatHandler distinguish kinds', () => {
        const js: FormatHandler = {
            name: 'j',
            extensions: ['.x'],
            module: '/tmp/a.js',
            output: 'o.csv',
            outputFormat: 'csv',
            timeoutMs: 1,
            fromWorkspace: false
        };
        const sub: FormatHandler = {
            name: 's',
            extensions: ['.x'],
            command: 'python',
            args: ['a.py'],
            output: 'o.csv',
            outputFormat: 'csv',
            timeoutMs: 1,
            fromWorkspace: false
        };
        assert.strictEqual(isJsFormatHandler(js), true);
        assert.strictEqual(isJsFormatHandler(sub), false);
        assert.ok(describeHandlerCommand(js).startsWith('node(in-process)'));
        assert.ok(describeHandlerCommand(sub).includes('python'));
    });

    test('runJsConverter serializes {headers, rows} and reports progress', async () => {
        const out = path.join(tmpDir, 'table.csv');
        const updates: FormatProgressUpdate[] = [];
        await runJsConverter(
            fixture('js_convert_table.js'),
            {
                sourcePath: sourceFile,
                outputPath: out,
                params: {},
                workspaceFolder: tmpDir,
                extensionPath: path.join(__dirname, '..', '..'),
                outputFormat: 'csv',
                reportProgress: (u) => updates.push({ ...u })
            },
            5000
        );
        assert.ok(fs.existsSync(out));
        const text = fs.readFileSync(out, 'utf8');
        assert.ok(text.includes('x,y'));
        assert.ok(text.includes('1,10'));
        assert.ok(updates.length >= 1);
        assert.ok(updates.some(u => typeof u.message === 'string'));
        assert.ok(updates.some(u => typeof u.increment === 'number' && u.increment! > 0));
    });

    test('runJsConverter writes returned string and honors self-written output', async () => {
        const out1 = path.join(tmpDir, 'string.csv');
        await runJsConverter(
            fixture('js_convert_string.js'),
            {
                sourcePath: sourceFile,
                outputPath: out1,
                params: {},
                workspaceFolder: tmpDir,
                extensionPath: '/',
                outputFormat: 'csv'
            },
            5000
        );
        assert.ok(fs.readFileSync(out1, 'utf8').includes('a,b'));

        const out2 = path.join(tmpDir, 'written.csv');
        await runJsConverter(
            fixture('js_convert_write.js'),
            {
                sourcePath: sourceFile,
                outputPath: out2,
                params: {},
                workspaceFolder: tmpDir,
                extensionPath: '/',
                outputFormat: 'csv'
            },
            5000
        );
        assert.ok(fs.readFileSync(out2, 'utf8').includes('p,q'));
    });

    test('runJsConverter rejects throw and timeout', async () => {
        await assert.rejects(
            () => runJsConverter(
                fixture('js_convert_throw.js'),
                {
                    sourcePath: sourceFile,
                    outputPath: path.join(tmpDir, 'boom.csv'),
                    params: {},
                    workspaceFolder: tmpDir,
                    extensionPath: '/',
                    outputFormat: 'csv'
                },
                5000
            ),
            /plugin boom/
        );
        await assert.rejects(
            () => runJsConverter(
                fixture('js_convert_hang.js'),
                {
                    sourcePath: sourceFile,
                    outputPath: path.join(tmpDir, 'hang.csv'),
                    params: {},
                    workspaceFolder: tmpDir,
                    extensionPath: '/',
                    outputFormat: 'csv'
                },
                200
            ),
            /timed out/
        );
    });

    test('createThrottledProgressReporter ignores malformed values', () => {
        const seen: FormatProgressUpdate[] = [];
        const report = createThrottledProgressReporter((u) => seen.push({ ...u }), 0);
        report({ message: 'ok', increment: 5 });
        report({ increment: NaN });
        report({ increment: -1 });
        report({});
        assert.strictEqual(seen.length, 1);
        assert.strictEqual(seen[0].message, 'ok');
        assert.strictEqual(seen[0].increment, 5);
    });

    test('parseFile through JS handler returns rows and uses withProgress', async () => {
        installJsHandler('js_convert_table.js');
        const data = await parseFile(sourceFile);
        assert.ok(data.headers.includes('x'));
        assert.ok(data.headers.includes('y'));
        assert.ok(data.rowData.length >= 3);
        assert.strictEqual(Number(data.rowData[0].x), 1);
        assert.ok(progressUpdates.length >= 1, 'expected progress updates via host.withProgress');
    });

    test('JS handler freshness includes module mtime/size', async () => {
        // Copy fixture into tmp so we can edit it without mutating the repo.
        const localMod = path.join(tmpDir, 'js_convert_table.js');
        fs.copyFileSync(fixture('js_convert_table.js'), localMod);
        const handler: FormatHandler = {
            name: 'js',
            extensions: ['.fake'],
            module: localMod,
            output: '${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv',
            outputFormat: 'csv',
            timeoutMs: 5000,
            fromWorkspace: false
        };
        registry.replace([handler], []);

        await parseFile(sourceFile);
        const out = path.join(tmpDir, '.vsplotter', 'converted', 'sample.csv');
        const moduleAbs = resolveModulePath(handler, sourceFile, tmpDir, path.join(__dirname, '..', '..'));
        const key1 = buildJsCommandLine(moduleAbs);
        const record = sidecars.get(path.resolve(out));
        assert.ok(record);
        assert.strictEqual(record!.commandLine, key1);

        // Second parse should skip reconversion (fresh)
        const before = fs.readFileSync(out, 'utf8');
        await parseFile(sourceFile);
        assert.strictEqual(fs.readFileSync(out, 'utf8'), before);

        // Touch the module so freshness key changes
        const now = new Date(Date.now() + 2000);
        fs.utimesSync(moduleAbs, now, now);
        fs.appendFileSync(moduleAbs, '\n// touch\n', 'utf8');
        const key2 = buildJsCommandLine(moduleAbs);
        assert.notStrictEqual(key1, key2);
        await parseFile(sourceFile);
        const record2 = sidecars.get(path.resolve(out));
        assert.ok(record2);
        assert.strictEqual(record2!.commandLine, key2);
    });

    test('shipped .vspexample plugin parses source rows', async () => {
        const demoDir = path.join(__dirname, '..', '..', 'media', 'data', 'format-demo');
        const src = path.join(demoDir, 'run.vspexample');
        const mod = path.join(demoDir, 'vspexample_to_table.js');
        assert.ok(fs.existsSync(src));
        assert.ok(fs.existsSync(mod));

        // Copy into tmp workspace so output stays under allowed roots
        const localSrc = path.join(tmpDir, 'run.vspexample');
        const localMod = path.join(tmpDir, 'vspexample_to_table.js');
        fs.copyFileSync(src, localSrc);
        fs.copyFileSync(mod, localMod);

        const handler: FormatHandler = {
            name: 'vspexample',
            extensions: ['.vspexample'],
            module: localMod,
            output: '${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv',
            outputFormat: 'csv',
            timeoutMs: 10000,
            fromWorkspace: false
        };
        registry.replace([handler], []);
        const data = await parseFile(localSrc);
        assert.ok(data.headers.includes('time'));
        assert.ok(data.headers.includes('temp'));
        assert.ok(data.headers.includes('pressure'));
        assert.strictEqual(data.rowData.length, 40);
        assert.strictEqual(Number(data.rowData[0].time), 0);
        assert.strictEqual(Number(data.rowData[0].temp), 20);
        assert.strictEqual(Number(data.rowData[0].pressure), 105);
        assert.ok(progressUpdates.length >= 1);
    });

    test('built-in parquet plugin parses format-demo/run.parquet', async () => {
        const extRoot = path.join(__dirname, '..', '..');
        const src = path.join(extRoot, 'media', 'data', 'format-demo', 'run.parquet');
        const mod = path.join(extRoot, 'media', 'data', 'formats', 'parquet_to_table.js');
        assert.ok(fs.existsSync(src));
        assert.ok(fs.existsSync(mod));

        const localSrc = path.join(tmpDir, 'run.parquet');
        fs.copyFileSync(src, localSrc);

        const handler: FormatHandler = {
            name: 'parquet',
            extensions: ['.parquet'],
            module: mod,
            output: '${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv',
            outputFormat: 'csv',
            timeoutMs: 30000,
            fromWorkspace: false,
            fromBuiltin: true
        };
        registry.replace([], [], [handler]);
        // Default makeHost() already points extensionPath at the repo root (hyparquet).
        const data = await parseFile(localSrc, { allowPrompt: false });
        assert.ok(data.headers.includes('time'));
        assert.ok(data.headers.includes('temp'));
        assert.ok(data.headers.includes('pressure'));
        assert.strictEqual(data.rowData.length, 40);
        assert.ok(progressUpdates.length >= 1);
    });

    test('shipped .vspexample plugin rejects bad header and bad rows', async () => {
        const mod = path.join(__dirname, '..', '..', 'media', 'data', 'format-demo', 'vspexample_to_table.js');
        const badHeader = path.join(tmpDir, 'bad.vspexample');
        fs.writeFileSync(badHeader, '# nope\n0|1|2\n', 'utf8');
        await assert.rejects(
            () => runJsConverter(
                mod,
                {
                    sourcePath: badHeader,
                    outputPath: path.join(tmpDir, 'bad.csv'),
                    params: {},
                    workspaceFolder: tmpDir,
                    extensionPath: '/',
                    outputFormat: 'csv'
                },
                5000
            ),
            /Expected/
        );

        const badRow = path.join(tmpDir, 'badrow.vspexample');
        fs.writeFileSync(badRow, '# VSPlotter Example Sensor Log v1\n0|1\n', 'utf8');
        await assert.rejects(
            () => runJsConverter(
                mod,
                {
                    sourcePath: badRow,
                    outputPath: path.join(tmpDir, 'badrow.csv'),
                    params: {},
                    workspaceFolder: tmpDir,
                    extensionPath: '/',
                    outputFormat: 'csv'
                },
                5000
            ),
            /line 2/
        );

        const nonNumeric = path.join(tmpDir, 'nan.vspexample');
        fs.writeFileSync(nonNumeric, '# VSPlotter Example Sensor Log v1\n0|x|2\n', 'utf8');
        await assert.rejects(
            () => runJsConverter(
                mod,
                {
                    sourcePath: nonNumeric,
                    outputPath: path.join(tmpDir, 'nan.csv'),
                    params: {},
                    workspaceFolder: tmpDir,
                    extensionPath: '/',
                    outputFormat: 'csv'
                },
                5000
            ),
            /line 2/
        );
    });
});
