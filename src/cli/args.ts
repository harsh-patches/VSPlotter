export type CliCommand = 'plot' | 'grid' | 'dash' | 'serve' | 'list' | 'doctor' | 'help' | 'version';

export type ParsedArgs = {
    command: CliCommand;
    positionals: string[];
    flags: Record<string, string | boolean | string[]>;
};

function takeValues(argv: string[], i: number): { values: string[]; next: number } {
    const values: string[] = [];
    let j = i;
    while (j < argv.length && !argv[j].startsWith('-')) {
        values.push(argv[j]);
        j++;
    }
    return { values, next: j };
}

/**
 * Minimal argv parser (no dependencies).
 * Supports repeated flags and space-separated or comma-separated multi-values for --y / --files.
 */
export function parseArgs(argv: string[]): ParsedArgs {
    const args = argv.slice();
    if (args.length === 0 || args[0] === '-h' || args[0] === '--help' || args[0] === 'help') {
        return { command: 'help', positionals: [], flags: {} };
    }
    if (args[0] === '-V' || args[0] === '--version' || args[0] === 'version') {
        return { command: 'version', positionals: [], flags: {} };
    }

    const commandRaw = args[0];
    const command = commandRaw as CliCommand;
    if (
        command !== 'plot' &&
        command !== 'grid' &&
        command !== 'dash' &&
        command !== 'serve' &&
        command !== 'list' &&
        command !== 'doctor'
    ) {
        throw new Error(`Unknown command: ${commandRaw}\nRun: vsplotter --help`);
    }

    const positionals: string[] = [];
    const flags: Record<string, string | boolean | string[]> = {};
    let i = 1;
    while (i < args.length) {
        const a = args[i];
        if (a === '-h' || a === '--help') {
            flags.help = true;
            i++;
            continue;
        }
        if (!a.startsWith('-')) {
            positionals.push(a);
            i++;
            continue;
        }

        const eq = a.indexOf('=');
        if (eq > 0) {
            const key = normalizeFlag(a.slice(0, eq));
            const val = a.slice(eq + 1);
            setFlag(flags, key, val);
            i++;
            continue;
        }

        const key = normalizeFlag(a);
        const booleanFlags = new Set([
            'check',
            'allow-warn',
            'strict',
            'help',
            'json',
            'no-formats',
            'copy-source',
            'pdf-landscape'
        ]);
        if (booleanFlags.has(key)) {
            flags[key] = true;
            i++;
            continue;
        }

        const { values, next } = takeValues(args, i + 1);
        if (values.length === 0) {
            flags[key] = true;
            i++;
            continue;
        }
        if (key === 'y' || key === 'files' || key === 'file' || key === 'formats' || key === 'format-param') {
            const expanded =
                key === 'format-param'
                    ? values
                    : values.flatMap(v => v.split(',').map(s => s.trim()).filter(Boolean));
            setFlag(
                flags,
                key === 'file' ? 'files' : key,
                expanded
            );
        } else if (values.length === 1) {
            setFlag(flags, key, values[0]);
        } else {
            setFlag(flags, key, values);
        }
        i = next;
    }

    return { command, positionals, flags };
}

function normalizeFlag(raw: string): string {
    return raw.replace(/^--?/, '');
}

function setFlag(
    flags: Record<string, string | boolean | string[]>,
    key: string,
    value: string | string[] | boolean
): void {
    const prev = flags[key];
    if (Array.isArray(value)) {
        const base = Array.isArray(prev) ? prev : prev !== undefined ? [String(prev)] : [];
        flags[key] = base.concat(value);
        return;
    }
    if (typeof value === 'boolean') {
        flags[key] = value;
        return;
    }
    if (prev === undefined) {
        flags[key] = value;
        return;
    }
    if (Array.isArray(prev)) {
        prev.push(value);
        return;
    }
    flags[key] = [String(prev), value];
}

export function flagString(flags: ParsedArgs['flags'], name: string): string | undefined {
    const v = flags[name];
    if (v === undefined || typeof v === 'boolean') {
        return undefined;
    }
    return Array.isArray(v) ? v[0] : v;
}

export function flagStrings(flags: ParsedArgs['flags'], name: string): string[] {
    const v = flags[name];
    if (v === undefined || typeof v === 'boolean') {
        return [];
    }
    return Array.isArray(v) ? v : [v];
}

export function flagBool(flags: ParsedArgs['flags'], name: string): boolean {
    return flags[name] === true;
}

export function parsePdfTheme(raw: string | undefined): 'light' | 'dark' {
    if (!raw) {
        return 'light';
    }
    const v = raw.trim().toLowerCase();
    if (v === 'dark') {
        return 'dark';
    }
    if (v === 'light') {
        return 'light';
    }
    throw new Error(`Invalid --pdf-theme "${raw}" (expected light|dark)\n`);
}

export function parsePdfMode(raw: string | undefined): 'live' | 'static' {
    if (!raw) {
        return 'live';
    }
    const v = raw.trim().toLowerCase();
    if (v === 'static') {
        return 'static';
    }
    if (v === 'live') {
        return 'live';
    }
    throw new Error(`Invalid --pdf-mode "${raw}" (expected live|static)\n`);
}

export function parsePdfNumber(
    flags: ParsedArgs['flags'],
    name: string,
    fallback: number
): number {
    const raw = flagString(flags, name);
    if (raw === undefined) {
        return fallback;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
        throw new Error(`Invalid --${name} "${raw}" (expected positive number)\n`);
    }
    return n;
}

/**
 * Parse a row/point cap flag. `0` means unlimited, matching the
 * `vsplotter.dashboard.max*` settings. Undefined when the flag is absent.
 */
export function parseCountFlag(
    flags: ParsedArgs['flags'],
    name: string
): number | undefined {
    if (flags[name] === undefined) {
        return undefined;
    }
    // A leading '-' makes takeValues() treat the value as the next flag, so
    // `--max-rows -5` arrives as `true`. Reject rather than silently uncapping.
    const raw = flagString(flags, name);
    if (raw === undefined) {
        throw new Error(
            `Missing or negative value for --${name} (expected a non-negative integer; ` +
                `0 = unlimited). Note: a leading '-' (e.g. --${name} -5) is read as the next flag.\n`
        );
    }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) {
        throw new Error(`Invalid --${name} "${raw}" (expected a non-negative integer; 0 = unlimited)\n`);
    }
    return n;
}

export const HELP_TEXT = `vsplotter — lightweight CLI for plots, grids, and dashboards

Usage:
  vsplotter plot  <file> [file...] --x <col> --y <col>[,col...] [options]
  vsplotter grid  <file> [options]
  vsplotter dash  <template-id|path.html|path.json|name> [options]
  vsplotter serve <dir> [options]
  vsplotter list  [dashboards|formats|templates|all] [options]
  vsplotter doctor [options]
  vsplotter --help
  vsplotter --version

Commands:
  plot   Build an offline HTML chart folder from CSV/JSON/Parquet/custom formats
  grid   Build an offline HTML grid folder from CSV/JSON/Parquet/custom formats
  dash   Build an offline HTML dashboard folder, Print → PDF, and/or run headless checks
  serve  Host an emitted folder and answer Plot Selected for sidecar grids
  list   List discoverable dashboards, format converters, and HTML templates
  doctor Diagnose install root, Node, Chrome (PDF), catalogs, and formats

Common options:
  --out <dir>              Output directory (default: out/<name>)
  --title <text>           Document title
  --settings <file.json>   Plot/grid settings, or dashboards/formats catalog
  --extension-root <dir>   VSPlotter install/repo root (auto-detected; see doctor)
  --config <file.json>     Flat overrides for vsplotter.* settings (CLI stub)
  --workspace <dir>        Workspace root for \${workspaceFolder} / .vsplotter/converted
  --formats <file.json>    Load __formats__ converters (repeatable)
  --format-param k=v       Param for converters that require one (e.g. HDF5 dataset)
  --no-formats             Disable built-in Parquet and all custom converters
  --pdf <file.pdf>         Print offline HTML to PDF (requires Chrome/Chromium/Edge)
  Env: VSPLOTTER_ROOT (install dir), VSPLOTTER_CHROME / CHROME_PATH (PDF browser)
  --pdf-theme light|dark   PDF theme (default light; dark keeps on-screen chrome)
  --pdf-mode live|static   live=hydrate then print; static=flatten charts to images (dash)
  --pdf-landscape          Landscape page orientation
  --pdf-paper-width <in>   Paper width inches (default 8.5)
  --pdf-paper-height <in>  Paper height inches (default 11)
  --pdf-margin <in>        Uniform margin inches (default 0.4)

plot options:
  --x <column>             X column (required unless --settings)
  --y <col> [col...]       Y column(s) (required unless --settings)
  --max-points <n>         Cap embedded points per series (0 = all; default vsplotter.plot.maxRenderPoints)
  Multiple files → overlay plot (createOverlayPlotInfo)

grid options:
  --settings <file.json>   Optional gridOptions / userOptions JSON
  --max-rows <n>           Cap an inlined preview (0 = all). Large CSV defaults
                           to chunked sidecars; JSON still refuses above
                           maxClientSideRows without this flag

serve options:
  --port <n>               Listen port (default 7788; 0 = ephemeral)
  --host <addr>            Bind address (default 127.0.0.1; 0.0.0.0 for LAN)

dash options:
  --settings <file.json>   .vscode/vsplotter.json or __dashboards__ catalog (name lookup)
  --name <Name>            Dashboard map key when the positional arg is a .json catalog
  --files <csv...>         Override / supply source CSVs
  --max-rows <n>           Cap embedded table rows (default vsplotter.dashboard.maxTableRows)
  --max-points <n>         Cap plot points per series (default vsplotter.dashboard.maxPlotPoints)
  --copy-source            Also copy source CSVs into out/data/ (unused at runtime)
  --check                  Evaluate when/timing/limits/expr gates (HTML <vsp-check> + JSON)
  --allow-warn             Exit 0 when verdict is WARN
  --strict                 Treat SKIP checks as failure
  --json                   Print check results (or list output) as JSON

list options:
  --settings <file.json>   Include dashboards / __templates__ from this catalog
  --json                   Machine-readable listing

doctor options:
  --json                   Machine-readable diagnostics (exit 1 when unhealthy)

Examples:
  vsplotter plot media/data/sampledata.csv --x X --y "Sin(x)" "Cos(x)" --out out/sample-plot
  vsplotter plot media/data/sampledata.csv --x X --y "Sin(x)" --pdf out/sample-plot.pdf
  vsplotter plot media/data/format-demo/run.parquet --x time --y temp pressure --out out/parquet-plot
  vsplotter grid media/data/sampledata.csv --out out/sample-grid --pdf out/sample-grid.pdf
  vsplotter serve out/telemetry-grid
  vsplotter serve out/telemetry-grid --port 7790 --host 127.0.0.1
  vsplotter dash gate-card --out out/gate-card
  vsplotter dash gate-card --pdf out/gate-card.pdf --pdf-theme dark
  vsplotter dash gate-card --pdf out/gate.pdf --pdf-mode static --check
  vsplotter dash gate-card --check
  vsplotter dash path/to/my.html --files a.csv b.csv --out out/report --check --allow-warn
  vsplotter dash "Runs (per file)" --settings media/data/dashboards/vsplotter.dashboards.example.json --check --files media/data/dashboards/runs/run_001.csv
  vsplotter dash media/data/dashboards/vsplotter.dashboards.example.json --name "Runs (per file)" --check --files media/data/dashboards/runs/run_001.csv
  vsplotter dash examples/cli/ci-gate-pass.json --check --json
  vsplotter dash split-run --check --files media/data/dashboards/split/process.csv media/data/dashboards/split/telemetry.csv
  vsplotter list
  vsplotter list dashboards --json
  vsplotter list formats
  vsplotter list templates
  vsplotter doctor
  vsplotter doctor --json

Large inputs: a single JavaScript string cannot exceed ~512 MB. Large CSV grids
emit chunked sidecars instead of one giant HTML file. Plots default to
plot.maxRenderPoints (minmax). Use --max-rows / --max-points to override;
see docs/large-files.md. Sidecar Plot Selected needs vsplotter serve (not a
static file server).

Open the generated folder's index.html in a browser (file:// or a static server).
CLI plots: Copy PNG uses the browser clipboard; Save as PNG downloads; Settings/Refresh/Live are hidden.
CLI dashboards: IDE toolbar is hidden. Grid Plot supports enum axis labels.
CLI sidecar grids: vsplotter serve <dir> for Plot Selected (CSV index, else chunks).
Allow popups for the site if Plot opens a blocked window.
Format converters: built-in Parquet is on by default; workspace __formats__ loads from
.vscode/vsplotter.json (or --formats / --settings). Outputs land under .vsplotter/converted/.

Docs: docs/cli.md (repo) · examples/cli/
`;
