export type CliCommand = 'plot' | 'grid' | 'dash' | 'help' | 'version';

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
    if (command !== 'plot' && command !== 'grid' && command !== 'dash') {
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
            'json'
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
        if (key === 'y' || key === 'files' || key === 'file') {
            const expanded = values.flatMap(v => v.split(',').map(s => s.trim()).filter(Boolean));
            setFlag(flags, key === 'file' ? 'files' : key, expanded);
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

export const HELP_TEXT = `vsplotter — lightweight CLI for plots, grids, and dashboards

Usage:
  vsplotter plot  <file> [file...] --x <col> --y <col>[,col...] [options]
  vsplotter grid  <file> [options]
  vsplotter dash  <template-id|path.html> [options]
  vsplotter --help
  vsplotter --version

Commands:
  plot   Build an offline HTML chart folder from CSV/JSON (reuses createPlotInfo)
  grid   Build an offline HTML grid folder from CSV/JSON
  dash   Build an offline HTML dashboard folder, and/or run headless checks

Common options:
  --out <dir>              Output directory (default: out/<name>)
  --title <text>           Document title
  --settings <file.json>   PlotSettings or grid settings JSON
  --extension-root <dir>   VSPlotter install/repo root (auto-detected)
  --config <file.json>     Flat overrides for vsplotter.* settings (CLI stub)

plot options:
  --x <column>             X column (required unless --settings)
  --y <col> [col...]       Y column(s) (required unless --settings)
  Multiple files → overlay plot (createOverlayPlotInfo)

grid options:
  --settings <file.json>   Optional gridOptions / userOptions JSON

dash options:
  --files <csv...>         Override / supply source CSVs
  --check                  Evaluate <vsp-check> limits/timing gates; set exit code
  --allow-warn             Exit 0 when verdict is WARN
  --strict                 Treat SKIP checks as failure
  --json                   Print check results as JSON

Examples:
  vsplotter plot media/data/sampledata.csv --x X --y "Sin(x)" "Cos(x)" --out out/sample-plot
  vsplotter grid media/data/sampledata.csv --out out/sample-grid
  vsplotter dash gate-card --out out/gate-card
  vsplotter dash gate-card --check
  vsplotter dash path/to/my.html --files a.csv b.csv --out out/report --check --allow-warn

Open the generated folder's index.html in a browser (file:// or a static server).
CLI plots: Save as PNG downloads in the browser; Settings/Refresh/Live are hidden.
CLI dashboards: IDE toolbar is hidden. Grid Plot supports enum axis labels.

Docs: docs/cli.md (repo) · examples/cli/
`;
