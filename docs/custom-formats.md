# Custom file formats

VSPlotter can open non-CSV/JSON files (Parquet, HDF5, lab-specific binaries, …) by running a **converter** that writes a CSV or JSON file, then parsing that output through the normal plot / grid / dashboard pipeline.

Converters are ordinary scripts or CLIs declared in config — or, for Parquet, a **built-in** in-process JS plugin.

## Quick start (Parquet — built-in)

Parquet is enabled by default. No config and no Python/`pyarrow` install are required.

1. Open [`media/data/format-demo/run.parquet`](../media/data/format-demo/run.parquet) (or any `.parquet`)
2. Use **Create Plot** / **Create Grid** as usual

The built-in converter is an in-process JS plugin (`media/data/formats/parquet_to_table.js`) powered by the bundled [`hyparquet`](https://www.npmjs.com/package/hyparquet) dependency. Nested LIST/STRUCT/MAP cell values are JSON-stringified into a single column; top-level scalars stay numbers/strings.

- Disable with setting **`vsplotter.builtinFormats.parquet`: `false`**
- Override by declaring your own `.parquet` handler under `__formats__` / `formatHandlers` (workspace wins)

The **Formats** sidebar node lists the built-in as source **built-in** when it is active.

## Confirming registration

The **Formats** node in the VSPlotter Plots sidebar lists every registered handler — its name, claimed extensions, source (`built-in`, workspace `__formats__`, or `formatHandlers`), command or module, and output template. Converter run logs go to the **VSPlotter Formats** output channel.

You can also register formats by running **VSPlotter: Load Auto-Plot Configuration** on any config file containing a `__formats__` section (e.g. `media/data/format-demo/vsplotter.formats.example.json`); the file is merged into workspace `.vscode/vsplotter.json` and its converters are registered immediately.

## Handler contract

Each entry under `__formats__` (or the `vsplotter.formatHandlers` setting) describes **either** a subprocess converter (`command` + `args`) **or** an in-process JS plugin (`module`) — not both:

| Field | Required | Meaning |
|---|---|---|
| `extensions` | yes | Extensions claimed (e.g. `[".parquet"]`) |
| `command` | with `args` | Executable spawned with **no shell**. Bare `python` tries `python3` then `python`. Bare `node` falls back to VS Code's own Node runtime when `node` is not on the extension host's `PATH`. Mutually exclusive with `module`. |
| `args` | with `command` | Argument list after variable substitution |
| `module` | instead of `command` | Path template to an in-process JS converter (default-exported `async function convert(ctx)`). Mutually exclusive with `command`/`args`. |
| `output` | yes | Path template for the converted file |
| `outputFormat` | no | `"csv"` (default) or `"json"` — which built-in parser to use |
| `deleteOutputAfterLoad` | no | Delete the output after parsing (overrides the global setting) |
| `timeoutMs` | no | Default `30000`. For JS modules this rejects the promise but cannot force-kill in-process work. |
| `params` | no | Named parameters (see HDF5 below). Interactive `listArg` prompting is subprocess-only for now. |

**Subprocess converter protocol**

1. Receive the source path and output path (typically as argv).
2. Write CSV (or JSON array-of-objects) to the output path. Prefer temp-file + rename.
3. Exit `0` on success. Print diagnostics to **stderr** (shown in the **VSPlotter Formats** output channel).
4. Do **not** rely on stdout for the table. VSPlotter does not capture stdout as data.

### Variables

| Variable | Meaning |
|---|---|
| `${file}` | Absolute source path |
| `${fileDir}` | Source directory |
| `${fileBasename}` | Source filename with extension |
| `${fileBasenameNoExt}` | Source filename without extension (plus sanitized params when set) |
| `${output}` | Resolved output path (valid in `args` only) |
| `${workspaceFolder}` | Workspace folder containing the source |
| `${extensionPath}` | VSPlotter install directory (bundled example scripts) |

Relative `output` paths resolve against the source file’s directory. Outputs must stay inside the workspace (or the extension storage directory).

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

The Format Demo dashboard in that example config opens **either** bundled `run.parquet` or `run.vspexample` (same schema) via `files` + `match`.

### JS plugin API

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
- a `string` — written verbatim to `outputPath`
- `undefined` — the plugin already wrote `outputPath` itself

JS converters run **in the extension host** (not the webview). Plugins can `require()` CommonJS deps; use `ctx.importModule` for ESM-only packages (e.g. hyparquet). Workspace-declared modules need a trusted workspace and first-run consent. Editing the module invalidates the freshness cache (mtime/size are part of the sidecar key).

## Freshness & cleanup

Before converting, VSPlotter skips the command when:

1. The output file exists,
2. `output.mtime >= source.mtime`, and
3. A sidecar record matches (source path/mtime/size, command line, params).

The output file **is** the cache. There is no hidden temp directory.

- Setting `vsplotter.formats.deleteOutputAfterLoad` (or per-handler `deleteOutputAfterLoad: true`) deletes the output after a successful parse — every open reconverts.
- Command **VSPlotter: Clean Converted Outputs** deletes only the exact `${output}` paths VSPlotter recorded. It does **not** delete converter logs, scratch files, or `__pycache__`.

### Converter authoring conventions

1. Write **only** to `${output}` (temp + rename), or return `{ headers, rows }` / a string from a JS plugin.
2. Log to **stderr** (subprocess) or `ctx.log` (JS) — do not create log files for VSPlotter’s sake.
3. Use the OS temp directory for scratch space and remove it before exit.
4. Prefer a gitignored `${workspaceFolder}/.vsplotter/converted/` location.

## Security

Workspace-declared converters are arbitrary code (same class as `tasks.json`):

- Converters do **not** run in Restricted Mode (untrusted workspaces).
- The first run of a workspace-declared command prompts **Allow / Always Allow / Deny**.
- Handlers from user settings (`vsplotter.formatHandlers`) and built-ins skip the consent prompt.

## HDF5 (multi-dataset)

```json
{
  "__formats__": {
    "hdf5": {
      "extensions": [".h5", ".hdf5"],
      "command": "python",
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

Opening a `.h5` file interactively runs `--list`, shows a quick pick, converts with `--dataset <choice>`, and **pins** the choice for that file. Dashboards reuse the pin; if none is pinned they error with guidance instead of prompting.

Bundled sample: `media/data/sample.h5` (datasets under `/run/signals`, `/run/t`, `/run/v`).

## Off-the-shelf CLI example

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

## Settings

| Setting | Default | Purpose |
|---|---|---|
| `vsplotter.builtinFormats.parquet` | `true` | Register the built-in hyparquet Parquet converter |
| `vsplotter.formatHandlers` | `{}` | Same map as `__formats__` (user/workspace settings) |
| `vsplotter.formats.deleteOutputAfterLoad` | `false` | Global delete-after-load |
| `vsplotter.fileExtensions` | `[".csv", ".json"]` | Discovery base; handler extensions are merged automatically |

Priority on extension conflicts: workspace `__formats__` > settings `formatHandlers` > built-ins.

## Dashboards

`api.load('run.parquet')` and plot/grid widgets that reference registered formats work through the same host `parseFile` path. No dashboard API changes. See [html-dashboards.md](html-dashboards.md).

## Regenerating samples

With `pyarrow` / `h5py` / `numpy` installed:

```bash
python3 scripts/gen-format-samples.py
```

This writes `media/data/format-demo/run.parquet` and `media/data/sample.h5`.
