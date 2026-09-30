# Custom file formats

VSPlotter can open non-CSV/JSON files (Parquet, HDF5, lab-specific binaries, …) by running a **converter** that writes a CSV or JSON file, then parsing that output through the normal plot / grid / dashboard pipeline.

Converters are ordinary scripts or CLIs declared in config — or, for Parquet, a **built-in** in-process JS plugin.

Documentation index: [`docs/README.md`](README.md) · Dashboards: [html-dashboards.md](html-dashboards.md) (see [Data sources](dashboard-configuration.md#data-sources-and-custom-formats))

### Contents

1. [Quick start (Parquet — built-in)](#quick-start-parquet--built-in)
2. [Registering and confirming a handler](#registering-and-confirming-a-handler)
3. [Handler reference](#handler-reference)
4. [Subprocess converters](#subprocess-converters)
5. [In-process JS converters](#in-process-js-converters)
6. [Output lifecycle](#output-lifecycle)
7. [Trust and consent](#trust-and-consent)
8. [Using custom formats in dashboards](#using-custom-formats-in-dashboards)
9. [Troubleshooting](#troubleshooting)
10. [Settings](#settings)
11. [Regenerating samples](#regenerating-samples)
12. [CLI](#cli)

---

## Quick start (Parquet — built-in)

Parquet is enabled by default. No config and no Python/`pyarrow` install are required.

1. Open [`media/data/format-demo/run.parquet`](../media/data/format-demo/run.parquet) (or any `.parquet`)
2. Use **Create Plot** / **Create Grid** as usual

The built-in converter is an in-process JS plugin (`media/data/formats/parquet_to_table.js`) powered by [`hyparquet`](https://www.npmjs.com/package/hyparquet), declared as an **`optionalDependency`**. When `hyparquet` is present under the install’s `node_modules/`, Parquet registers automatically; when it is missing, built-in Parquet is skipped and everything else still works (`npm install hyparquet` in the package root restores it).

Serialization notes for Parquet cells:

- Top-level scalars stay numbers/strings; **null** and **boolean** stay as-is
- Dates become ISO strings
- Safe `BigInt` values become numbers; unsafe `BigInt`s become strings
- Nested LIST/STRUCT/MAP (and other object values) are JSON-stringified into a single column
- Empty tables are rejected

Controls:

- Disable with setting **`vsplotter.builtinFormats.parquet`: `false`**
- Override by declaring your own `.parquet` handler under `__formats__` / `formatHandlers` (workspace wins)

The **Formats** sidebar node lists the built-in as source **built-in** when it is active.

---

## Registering and confirming a handler

Declare converters in workspace **`.vscode/vsplotter.json`** under **`__formats__`**, or in the **`vsplotter.formatHandlers`** setting (user or workspace settings).

```json
{
  "__formats__": {
    "vspexample": {
      "extensions": [".vspexample"],
      "module": "${extensionPath}/media/data/format-demo/vspexample_to_table.js",
      "output": "${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv",
      "outputFormat": "csv"
    }
  }
}
```

You can also run **VSPlotter: Load Auto-Plot Configuration** on any config file containing a `__formats__` section (e.g. [`media/data/format-demo/vsplotter.formats.example.json`](../media/data/format-demo/vsplotter.formats.example.json)); the file is merged into workspace `.vscode/vsplotter.json` and its converters are registered immediately.

The **Formats** node in the VSPlotter Plots sidebar lists every registered handler — name, claimed extensions, source (`built-in`, workspace `__formats__`, or `formatHandlers`), command or module, and output template. Converter **run** logs go to the **VSPlotter Formats** output channel. Invalid handlers are skipped at parse time; the current runtime warning is generic and appears in the extension host console (not the Formats channel).

Priority on extension conflicts: workspace `__formats__` > settings `formatHandlers` > built-ins. Extension matching is **case-insensitive**; values are normalized to lowercase at runtime.

---

## Handler reference

Each entry describes **either** a subprocess converter (`command` + `args`) **or** an in-process JS plugin (`module`) — not both. The JSON schema and runtime both reject `module` together with `command` or `args`.

| Field | Required | Meaning |
|---|---|---|
| `extensions` | yes | Extensions claimed (e.g. `[".parquet"]`). Leading dot required; case-insensitive. |
| `command` | with `args` | Executable spawned with **no shell**. Bare `python` tries `python3` then `python`. Bare `node` falls back to VS Code's own Node runtime when `node` is not on the extension host's `PATH` (`ELECTRON_RUN_AS_NODE=1`). That fallback is IDE-only; running the CLI itself via the editor binary is documented in [CLI — without a system Node install](cli.md#without-a-system-node-install). Mutually exclusive with `module`. |
| `args` | with `command` | Argument list after variable substitution. Must not be set on module handlers. |
| `module` | instead of `command` | Path template to an in-process JS converter. Mutually exclusive with `command`/`args`. |
| `output` | yes | Path template for the converted file |
| `outputFormat` | no | `"csv"` (default) or `"json"` — which built-in parser to use |
| `deleteOutputAfterLoad` | no | Delete the output after each full parse attempt (overrides the global setting) |
| `timeoutMs` | no | Default `30000`. For JS modules this rejects the promise but cannot force-kill in-process work. |
| `params` | no | Named parameters (see [Interactive parameters](#interactive-parameters)). Interactive `listArg` prompting is **subprocess-only**. |

### Variables and path resolution

| Variable | Meaning |
|---|---|
| `${file}` | Absolute source path |
| `${fileDir}` | Source directory |
| `${fileBasename}` | Source filename with extension |
| `${fileBasenameNoExt}` | Source filename without extension (plus sanitized params when set) |
| `${output}` | Resolved output path — valid in subprocess `args` only (not in `module`) |
| `${workspaceFolder}` | Workspace folder containing the source (multi-root: the folder that owns the source; sources outside any folder may leave this empty/unresolved) |
| `${extensionPath}` | VSPlotter install directory (bundled example scripts) |

Unknown `${…}` tokens remain literal in the substituted string.

Path rules:

- Relative **`module`** paths resolve against the **workspace folder**
- Relative **`output`** paths resolve against the **source file’s directory**
- Outputs must stay inside the workspace or the extension storage directory

---

## Subprocess converters

### Protocol

1. Receive the source path and output path (typically as argv).
2. Write CSV (or JSON array-of-objects) to the output path. Prefer temp-file + rename.
3. Exit `0` on success. Print diagnostics to **stderr** (shown in the **VSPlotter Formats** output channel).
4. Do **not** rely on stdout for the table. VSPlotter does not capture stdout as data.

### Interactive parameters

Declare named parameters under `params`. For subprocess handlers:

1. When a param has no pin yet, VSPlotter runs the converter with `listArg` (e.g. `--list`), removing any argv entries that contain `${output}`, and reads **one option per non-empty stdout line**.
2. A quick pick prompts using `prompt`.
3. The choice is **pinned by absolute source path** in workspace state and reused on later opens.
4. Each resolved parameter is appended to the converter argv as `--name value`.

```json
{
  "__formats__": {
    "hdf5": {
      "extensions": [".h5", ".hdf5"],
      "command": "python3",
      "args": [
        "${extensionPath}/media/data/formats/hdf5_to_csv.py",
        "${file}",
        "${output}"
      ],
      "output": "${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv",
      "params": {
        "dataset": {
          "prompt": "HDF5 dataset path",
          "listArg": "--list"
        }
      }
    }
  }
}
```

Requires: `pip install h5py numpy`

Notes:

- There is currently **no command** to inspect, change, or clear a pin — delete/recreate the workspace state entry or open a different absolute path.
- JS module handlers may declare `params`, but interactive `listArg` prompting is **not** supported for them yet. Without a pre-existing pin they are effectively unusable for interactive multi-dataset formats.
- Dashboards never prompt — see [Using custom formats in dashboards](#using-custom-formats-in-dashboards).

Bundled sample: `media/data/sample.h5` (datasets under `/run/signals`, `/run/t`, `/run/v`).

### Off-the-shelf CLI example

Any command that writes the file at `${output}` works. If a tool only prints CSV to stdout, wrap it:

```bash
#!/usr/bin/env bash
# tools/in2csv_wrap.sh
in2csv "$1" > "$2"
```

```json
{
  "__formats__": {
    "xlsx": {
      "extensions": [".xlsx"],
      "command": "bash",
      "args": ["${workspaceFolder}/tools/in2csv_wrap.sh", "${file}", "${output}"],
      "output": "${fileDir}/${fileBasenameNoExt}.csv"
    }
  }
}
```

---

## In-process JS converters

Prefer a JS `module` when the transform is JavaScript-native and you want to avoid PATH / subprocess / ABI issues. Prefer a subprocess when the reader lives in Python/native (HDF5, CLI tools). Built-in Parquet already uses this path via hyparquet.

### Reference example: `.vspexample`

`media/data/format-demo/` ships a teachable text format and plugin you can copy:

- [`run.vspexample`](../media/data/format-demo/run.vspexample) — pipe-delimited sensor log
- [`vspexample_to_table.js`](../media/data/format-demo/vspexample_to_table.js) — JS plugin with progress reporting

```text
# VSPlotter Example Sensor Log v1
# columns: time,temp,pressure
# delimiter: |
0.0|20.000|105.000
0.5|21.659|104.845
```

Rules:

1. First non-empty line must be `# VSPlotter Example Sensor Log v1`.
2. Fixed columns: `time`, `temp`, `pressure`.
3. `#` lines are comments; blank lines are ignored.
4. Data rows are pipe-delimited finite numbers.
5. Malformed rows fail with a source line number.

Register it (also in `media/data/format-demo/vsplotter.formats.example.json`):

```json
{
  "__formats__": {
    "vspexample": {
      "extensions": [".vspexample"],
      "module": "${extensionPath}/media/data/format-demo/vspexample_to_table.js",
      "output": "${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv",
      "outputFormat": "csv"
    }
  }
}
```

The Format Demo dashboard in that example config opens bundled `run.parquet` or `run.vspexample` (same schema). The definition uses explicit `files` (which takes precedence and bypasses `match`); `match` remains as a reusable discovery pattern for workspace opens.

### JS plugin API

The module may use a default export or CommonJS `module.exports` / `exports.default`. The converter function may be **async or sync**.

`ctx` fields:

| Field | Meaning |
|---|---|
| `sourcePath` | Absolute source file path |
| `outputPath` | Absolute resolved `${output}` |
| `params` | Pinned/resolved named params |
| `workspaceFolder` | Workspace folder containing the source |
| `extensionPath` | VSPlotter install directory |
| `outputFormat` | `"csv"` or `"json"` |
| `log(message)` | Append to the **VSPlotter Formats** output channel |
| `reportProgress({ message?, increment? })` | Optional progress UI updates. `increment` is a percentage-point **delta**. Safe no-op when no progress host is attached. |
| `importModule(specifier)` | Host-side dynamic `import()` for ESM packages (absolute path, `file:` URL, or path relative to the plugin). Prefer this over bare `import()` inside the plugin (the plugin VM does not support it). |

Return one of:

- `{ headers, rows }` — preferred; VSPlotter serializes to CSV/JSON per `outputFormat`
  - `rows` are objects keyed by header **or** positional arrays aligned with `headers`
  - Empty / malformed returns are rejected
- a `string` — written verbatim to `outputPath`
- `undefined` — the plugin already wrote `outputPath` itself

JS converters run **in the extension host** (not the webview). Plugins can `require()` CommonJS deps; use `ctx.importModule` for ESM-only packages (e.g. hyparquet). This is **trusted code**, not a security sandbox — see [Trust and consent](#trust-and-consent). Editing the module invalidates the freshness cache (mtime/size are part of the sidecar key).

---

## Output lifecycle

### Freshness (when conversion is skipped)

Before converting, VSPlotter skips the command when:

1. The output file exists,
2. `output.mtime >= source.mtime`, and
3. A sidecar record matches the freshness key and params.

Freshness-key contents today:

| Handler kind | Key includes |
|---|---|
| Subprocess | Resolved command + argument list + params |
| JS module | Module path + module mtime/size + params |

**Not** currently part of the key: `outputFormat`, and the contents of a subprocess converter script (unless those changes show up in the command line). Changing only `outputFormat` may therefore reuse a stale file — delete the output or run **Clean Converted Outputs** after such edits.

The output file **is** the cache. There is no hidden temp directory.

### Collision avoidance

Central templates such as `${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv` collide when two sources share a basename (different directories) or when two formats convert different files to the same `run.csv`. Prefer unique templates (include a parent folder fragment in the path, or keep outputs next to the source via `${fileDir}/…`) when that risk matters. Concurrent conversions targeting one output are not locked.

### Deletion and cleanup

- Setting `vsplotter.formats.deleteOutputAfterLoad` (or per-handler `deleteOutputAfterLoad: true`) deletes the output after **each full parse attempt** — including after parse failure. Every subsequent open reconverts. Header-only parses intentionally retain converted output until a later full parse.
- Per-handler `deleteOutputAfterLoad: false` overrides a globally enabled deletion setting.
- Command **VSPlotter: Clean Converted Outputs** deletes only the exact `${output}` paths VSPlotter recorded in sidecars. It does **not** delete converter logs, scratch files, `__pycache__`, or arbitrary files a converter may have created elsewhere.

### Converter authoring conventions

1. Write **only** to `${output}` (temp + rename), or return `{ headers, rows }` / a string from a JS plugin.
2. Log to **stderr** (subprocess) or `ctx.log` (JS) — do not create log files for VSPlotter’s sake.
3. Use the OS temp directory for scratch space and remove it before exit.
4. Prefer a gitignored `${workspaceFolder}/.vsplotter/converted/` location, with collision-safe basenames when multiple sources share a name.

---

## Trust and consent

Workspace-declared converters are arbitrary code (same class as `tasks.json`):

| Source | Restricted Mode | First-run consent |
|---|---|---|
| Workspace `__formats__` (`fromWorkspace`) | Blocked | **Allow / Always Allow / Deny** prompt |
| Settings `vsplotter.formatHandlers` (user **or** workspace settings scope) | Blocked | Skipped |
| Built-ins (Parquet) | Blocked | Skipped |

- Restricted Mode blocks **all** converters, including built-ins and settings handlers.
- First-run consent applies only to workspace `__formats__` entries.
- JS modules are trusted host code with `require()` — not a sandbox.

---

## Using custom formats in dashboards

`api.load('run.parquet')` and HTML/JSON plot/grid widgets that reference registered formats use the same host `parseFile` path as charts and grids — **no dashboard API changes**.

Dashboards **do not prompt** for interactive format parameters. Open the file once interactively to pin a choice (e.g. HDF5 dataset), then reopen the dashboard. Without a pin, the dashboard errors with guidance.

See [Dashboard configuration — Data sources](dashboard-configuration.md#data-sources-and-custom-formats) and the Format Demo sample in [`vsplotter.formats.example.json`](../media/data/format-demo/vsplotter.formats.example.json).

---

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Handler missing from Formats tree | Invalid handler shape (skipped at parse) — check `__formats__` / settings JSON; schema errors appear in Problems on `.vscode/vsplotter.json` |
| “Workspace is untrusted” / converter blocked | Restricted Mode — trust the workspace; converters never run while untrusted |
| Converter denied | User chose **Deny** on the workspace `__formats__` consent prompt |
| Command / module not found | Bad `command` PATH, wrong relative `module` path (workspace-root relative), or missing `${extensionPath}` |
| Output path rejected | Resolved `${output}` left the workspace / extension storage roots |
| Dashboard fails on HDF5 / params | No pin yet — open the file interactively once |
| Stale or wrong table | Freshness key did not include your change (`outputFormat`, script body) — delete output or **Clean Converted Outputs** |
| Wrong file’s data | Basename collision under `.vsplotter/converted/${fileBasenameNoExt}.csv` — uniquify the output template |
| Where are the logs? | Conversion stderr / `ctx.log` → **VSPlotter Formats** channel; registration skip warnings → extension host console |

---

## Settings

| Setting | Default | Purpose |
|---|---|---|
| `vsplotter.builtinFormats.parquet` | `true` | Register the built-in hyparquet Parquet converter |
| `vsplotter.formatHandlers` | `{}` | Same map as `__formats__` (user/workspace settings) |
| `vsplotter.formats.deleteOutputAfterLoad` | `false` | Global delete-after-load |
| `vsplotter.fileExtensions` | `[".csv", ".json"]` | Discovery base; handler extensions are merged automatically |

---

## Regenerating samples

With `pyarrow` / `h5py` / `numpy` installed:

```bash
python3 scripts/gen-format-samples.py
```

This writes `media/data/format-demo/run.parquet` and `media/data/sample.h5`.

---

## CLI

The same converters run under `vsplotter plot` / `grid` / `dash` after a non-interactive host bootstrap (`src/cli/initFormats.ts`). Built-in Parquet is on by default; pass `--formats` or keep `__formats__` in `.vscode/vsplotter.json`. See [CLI — Format converters](cli.md#format-converters).

```bash
node out/cli.js plot media/data/format-demo/run.parquet --x time --y temp --out out/parquet-plot
```

### Related

- Documentation index: [`docs/README.md`](README.md)
- Dashboard hub: [html-dashboards.md](html-dashboards.md)
- CLI: [cli.md](cli.md)
- JSON schema: [`schemas/vsplotter.json`](../schemas/vsplotter.json) (`FormatHandler`)
- Format demo config: [`media/data/format-demo/vsplotter.formats.example.json`](../media/data/format-demo/vsplotter.formats.example.json)
- README overview: [Custom file formats](../README.md#custom-file-formats)
