#!/usr/bin/env node
/**
 * VSPlotter CLI entry — install vscode stub first, then dynamic-import command modules
 * (static imports would load vsplotter.ts before the stub is installed).
 */
import * as fs from 'fs';
import * as path from 'path';
import { installVscodeStub, setCliConfigOverrides } from './cli/installVscodeStub';

installVscodeStub();

function readPackageVersion(root: string): string {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
        return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
    } catch {
        return '0.0.0';
    }
}

function defaultOutDir(kind: string, stem: string): string {
    return path.join('out', `${stem}-${kind}`);
}

function loadConfigFlag(configPath: string | undefined): void {
    if (!configPath) {
        return;
    }
    const abs = path.resolve(configPath);
    let text: string;
    try {
        text = fs.readFileSync(abs, 'utf8');
    } catch {
        throw new Error(`--config file not found: ${abs}\n`);
    }
    let raw: Record<string, unknown>;
    try {
        raw = JSON.parse(text) as Record<string, unknown>;
    } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        throw new Error(`--config is not valid JSON (${abs}): ${why}\n`);
    }
    setCliConfigOverrides(raw);
}

async function main(): Promise<number> {
    const {
        flagBool,
        flagString,
        flagStrings,
        HELP_TEXT,
        parseArgs,
        parseCountFlag,
        parsePdfMode,
        parsePdfNumber,
        parsePdfTheme
    } = await import('./cli/args.js');
    const { discoverExtensionRoot } = await import('./cli/paths.js');
    const { resolveCliDashboard } = await import('./cli/resolveDash.js');

    let parsed;
    try {
        parsed = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        return 2;
    }

    if (parsed.command === 'help' || flagBool(parsed.flags, 'help')) {
        process.stdout.write(HELP_TEXT);
        return 0;
    }

    // doctor soft-resolves the root so diagnostics still print when discovery fails.
    if (parsed.command === 'doctor') {
        loadConfigFlag(flagString(parsed.flags, 'config'));
        const { initCliFormats, parseCliFormatParams } = await import('./cli/initFormats.js');
        const { runDoctor, formatDoctorText } = await import('./cli/doctor.js');
        let softRoot: string | undefined;
        try {
            softRoot = discoverExtensionRoot({
                explicit: flagString(parsed.flags, 'extension-root')
            }).root;
        } catch {
            softRoot = undefined;
        }
        if (softRoot) {
            initCliFormats({
                extensionRoot: softRoot,
                workspaceRoot: flagString(parsed.flags, 'workspace'),
                formatsFiles: flagStrings(parsed.flags, 'formats'),
                settingsPath: flagString(parsed.flags, 'settings'),
                formatParams: parseCliFormatParams(flagStrings(parsed.flags, 'format-param')),
                disabled: flagBool(parsed.flags, 'no-formats')
            });
        }
        const report = runDoctor({
            explicit: flagString(parsed.flags, 'extension-root'),
            settingsPath: flagString(parsed.flags, 'settings')
        });
        if (flagBool(parsed.flags, 'json')) {
            console.log(JSON.stringify(report, null, 2));
        } else {
            process.stdout.write(formatDoctorText(report));
        }
        return report.ok ? 0 : 1;
    }

    let extensionRoot: string;
    try {
        extensionRoot = discoverExtensionRoot({
            explicit: flagString(parsed.flags, 'extension-root')
        }).root;
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        return 1;
    }

    if (parsed.command === 'version') {
        console.log(readPackageVersion(extensionRoot));
        return 0;
    }

    loadConfigFlag(flagString(parsed.flags, 'config'));

    if (parsed.command === 'serve') {
        const dir = parsed.positionals[0];
        if (!dir) {
            console.error('serve requires a directory (emitted grid folder)\n');
            process.stdout.write(HELP_TEXT);
            return 2;
        }
        try {
            const { runServeFolder, parseServePort, parseServeHost } = await import(
                './cli/serveFolder.js'
            );
            await runServeFolder({
                dir,
                port: parseServePort(flagString(parsed.flags, 'port')),
                host: parseServeHost(flagString(parsed.flags, 'host'))
            });
            return 0;
        } catch (err) {
            console.error(err instanceof Error ? err.message : String(err));
            return 1;
        }
    }

    // Load engine modules only after stub + config overrides are in place.
    const { emitPlot } = await import('./cli/emitPlot.js');
    const { emitGrid } = await import('./cli/emitGrid.js');
    const { emitDashboard } = await import('./cli/emitDash.js');
    const { checkDashboard, checkExitCode } = await import('./cli/checkDash.js');
    const { initCliFormats, parseCliFormatParams } = await import('./cli/initFormats.js');

    // Format converters (built-in Parquet + workspace __formats__) before any parseFile.
    initCliFormats({
        extensionRoot,
        workspaceRoot: flagString(parsed.flags, 'workspace'),
        formatsFiles: flagStrings(parsed.flags, 'formats'),
        settingsPath: flagString(parsed.flags, 'settings'),
        formatParams: parseCliFormatParams(flagStrings(parsed.flags, 'format-param')),
        disabled: flagBool(parsed.flags, 'no-formats')
    });

    const requirePdfPath = (): string | undefined => {
        const pdfFlag = parsed.flags.pdf;
        if (pdfFlag === true) {
            throw new Error('--pdf requires a path (e.g. --pdf out/report.pdf)\n');
        }
        return flagString(parsed.flags, 'pdf');
    };

    const pdfOptsFromFlags = () => ({
        theme: parsePdfTheme(flagString(parsed.flags, 'pdf-theme')),
        mode: parsePdfMode(flagString(parsed.flags, 'pdf-mode')),
        landscape: flagBool(parsed.flags, 'pdf-landscape'),
        paperWidthIn: parsePdfNumber(parsed.flags, 'pdf-paper-width', 8.5),
        paperHeightIn: parsePdfNumber(parsed.flags, 'pdf-paper-height', 11),
        marginIn: parsePdfNumber(parsed.flags, 'pdf-margin', 0.4)
    });

    try {
        if (parsed.command === 'plot') {
            const files =
                parsed.positionals.length > 0
                    ? parsed.positionals
                    : flagStrings(parsed.flags, 'files');
            if (files.length === 0) {
                throw new Error('plot requires an input file\n' + HELP_TEXT);
            }
            const settingsJson = flagString(parsed.flags, 'settings');
            const x = flagString(parsed.flags, 'x');
            const y = flagStrings(parsed.flags, 'y');
            if (!settingsJson && (!x || y.length === 0)) {
                throw new Error('plot requires --x and --y (or --settings)\n');
            }
            const stem = path.basename(files[0], path.extname(files[0]));
            const outDir =
                flagString(parsed.flags, 'out') || defaultOutDir('plot', stem);
            const pdfPath = requirePdfPath();
            const indexPath = await emitPlot({
                extensionRoot,
                files,
                x: x || '<Row>',
                y: y.length ? y : ['Y'],
                outDir,
                settingsJson,
                title: flagString(parsed.flags, 'title'),
                maxPoints: parseCountFlag(parsed.flags, 'max-points')
            });
            console.log(`Wrote plot → ${indexPath}`);
            if (pdfPath) {
                const { printHtmlPdf } = await import('./cli/printPdf.js');
                const written = await printHtmlPdf({
                    htmlDir: outDir,
                    pdfPath,
                    ...pdfOptsFromFlags()
                });
                console.log(`Wrote PDF → ${written}`);
            }
            return 0;
        }

        if (parsed.command === 'grid') {
            const file = parsed.positionals[0] || flagStrings(parsed.flags, 'files')[0];
            if (!file) {
                throw new Error('grid requires an input file\n');
            }
            const stem = path.basename(file, path.extname(file));
            const outDir =
                flagString(parsed.flags, 'out') || defaultOutDir('grid', stem);
            const pdfPath = requirePdfPath();
            const indexPath = await emitGrid({
                extensionRoot,
                file,
                outDir,
                settingsJson: flagString(parsed.flags, 'settings'),
                title: flagString(parsed.flags, 'title'),
                maxRows: parseCountFlag(parsed.flags, 'max-rows')
            });
            console.log(`Wrote grid → ${indexPath}`);
            if (pdfPath) {
                const { printHtmlPdf } = await import('./cli/printPdf.js');
                const written = await printHtmlPdf({
                    htmlDir: outDir,
                    pdfPath,
                    ...pdfOptsFromFlags()
                });
                console.log(`Wrote PDF → ${written}`);
            }
            return 0;
        }

        if (parsed.command === 'dash') {
            const idOrPath = parsed.positionals[0];
            if (!idOrPath) {
                throw new Error(
                    'dash requires a template id, HTML/JSON path, or dashboard name\n'
                );
            }
            const resolved = resolveCliDashboard({
                extensionRoot,
                ref: idOrPath,
                name: flagString(parsed.flags, 'name'),
                settingsPath: flagString(parsed.flags, 'settings')
            });
            const fileOverrides = flagStrings(parsed.flags, 'files');
            const doCheck = flagBool(parsed.flags, 'check');
            const allowWarn = flagBool(parsed.flags, 'allow-warn');
            const strict = flagBool(parsed.flags, 'strict');
            const asJson = flagBool(parsed.flags, 'json');
            const pdfPath = requirePdfPath();
            const stem = resolved.def.name.replace(/[^\w.-]+/g, '-') || 'dashboard';
            const outDir =
                flagString(parsed.flags, 'out') || defaultOutDir('dash', stem);

            const parseCache = new Map();
            let checkResult;
            if (doCheck) {
                checkResult = await checkDashboard({
                    extensionRoot,
                    resolved,
                    fileOverrides: fileOverrides.length ? fileOverrides : undefined,
                    allowWarn,
                    strict,
                    parseCache,
                    quiet: asJson
                });
                if (asJson) {
                    const { parseCache: _pc, ...rest } = checkResult;
                    console.log(JSON.stringify(rest, null, 2));
                } else {
                    console.log(`Dashboard check: ${checkResult.verdict}`);
                    for (const c of checkResult.checks) {
                        const detail = c.detail ? ` — ${c.detail}` : '';
                        const fileBit = c.file ? ` @ ${c.file}` : '';
                        console.log(`  [${c.status.toUpperCase()}] ${c.label}${fileBit}${detail}`);
                    }
                }
            }

            // Emit HTML when not check-only, when --out was set with --check, or for --pdf.
            const outExplicit = flagString(parsed.flags, 'out') !== undefined;
            const shouldEmit = !doCheck || outExplicit || !!pdfPath;
            if (shouldEmit) {
                const indexPath = await emitDashboard({
                    extensionRoot,
                    resolved,
                    outDir,
                    fileOverrides: fileOverrides.length ? fileOverrides : undefined,
                    title: flagString(parsed.flags, 'title'),
                    copySource: flagBool(parsed.flags, 'copy-source'),
                    maxTableRows: parseCountFlag(parsed.flags, 'max-rows'),
                    maxPlotPoints: parseCountFlag(parsed.flags, 'max-points'),
                    parseCache,
                    quiet: asJson
                });
                console.log(`Wrote dashboard → ${indexPath}`);
            }

            if (pdfPath) {
                const { printHtmlPdf } = await import('./cli/printPdf.js');
                const written = await printHtmlPdf({
                    htmlDir: outDir,
                    pdfPath,
                    ...pdfOptsFromFlags()
                });
                console.log(`Wrote PDF → ${written}`);
            }

            if (doCheck && checkResult) {
                return checkExitCode(checkResult, allowWarn);
            }
            return 0;
        }

        if (parsed.command === 'list') {
            const { listCatalog, formatListCatalogText, parseListKind } = await import(
                './cli/listCatalog.js'
            );
            const kind = parseListKind(parsed.positionals[0]);
            const result = listCatalog({
                extensionRoot,
                kind,
                settingsPath: flagString(parsed.flags, 'settings')
            });
            if (flagBool(parsed.flags, 'json')) {
                console.log(JSON.stringify(result, null, 2));
            } else {
                process.stdout.write(formatListCatalogText(result, process.cwd()));
            }
            return 0;
        }

        process.stdout.write(HELP_TEXT);
        return 0;
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        return 1;
    }
}

main().then(
    code => {
        // Force exit: CDP Chrome / HTTP sockets can otherwise keep the event loop alive
        // after "Wrote PDF" (hangs the CLI despite success).
        process.exit(code ?? 0);
    },
    err => {
        console.error(err);
        process.exit(1);
    }
);
