# Custom file formats

VSPlotter can open non-CSV/JSON files (Parquet, HDF5, lab-specific binaries, …) by running a **workspace-local converter** that writes a CSV or JSON file, then parsing that output through the normal plot / grid / dashboard pipeline.

You do **not** need to publish a VS Code extension. Converters are ordinary scripts or CLIs declared in config.

## Quick start (Parquet)

1. Ensure Python can import `pyarrow`: `pip install pyarrow`
2. Add to `.vscode/vsplotter.json`:

```json
{
  "__formats__": {
    "parquet": {
      "extensions": [".parquet"],
      "command": "python",
      "args": [
        "${extensionPath}/media/data/formats/parquet_to_csv.py",
        "${file}",
        "${output}"
      ],
      "output": "${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv"
    }
  }
}
```

3. Add `.vsplotter/` to `.gitignore`
4. Open `media/data/sample.parquet` (or any `.parquet`) and use **Create Plot** / **Create Grid** as usual

## Confirming registration

The **Formats** node in the VSPlotter Plots sidebar lists every registered handler — its name, claimed extensions, source (workspace `__formats__` vs the `formatHandlers` setting), command, and output template. If a handler you declared is missing there, it was not registered (e.g. invalid shape). Converter run logs still go to the **VSPlotter Formats** output channel.

You can also register formats by running **VSPlotter: Load Auto-Plot Configuration** on any config file containing a `__formats__` section (e.g. `media/data/format-demo/vsplotter.formats.example.json`); the file is merged into workspace `.vscode/vsplotter.json` and its converters are registered immediately.

## Handler contract

Each entry under `__formats__` (or the `vsplotter.formatHandlers` setting) describes:

| Field | Required | Meaning |
|---|---|---|
| `extensions` | yes | Extensions claimed (e.g. `[".parquet"]`) |
| `command` | yes | Executable spawned with **no shell**. Bare `python` tries `python3` then `python`. |
| `args` | yes | Argument list after variable substitution |
| `output` | yes | Path template for the converted file |
| `outputFormat` | no | `"csv"` (default) or `"json"` — which built-in parser to use |
| `deleteOutputAfterLoad` | no | Delete the output after parsing (overrides the global setting) |
| `timeoutMs` | no | Default `30000` |
| `params` | no | Named parameters (see HDF5 below) |

**Converter protocol**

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

## Freshness & cleanup

Before converting, VSPlotter skips the command when:

1. The output file exists,
2. `output.mtime >= source.mtime`, and
3. A sidecar record matches (source path/mtime/size, command line, params).

The output file **is** the cache. There is no hidden temp directory.

- Setting `vsplotter.formats.deleteOutputAfterLoad` (or per-handler `deleteOutputAfterLoad: true`) deletes the output after a successful parse — every open reconverts.
- Command **VSPlotter: Clean Converted Outputs** deletes only the exact `${output}` paths VSPlotter recorded. It does **not** delete converter logs, scratch files, or `__pycache__`.

### Converter authoring conventions

1. Write **only** to `${output}` (temp + rename).
2. Log to **stderr** — do not create log files for VSPlotter’s sake.
3. Use the OS temp directory for scratch space and remove it before exit.
4. Prefer a gitignored `${workspaceFolder}/.vsplotter/converted/` location.

## Security

Workspace-declared converters are arbitrary code (same class as `tasks.json`):

- Converters do **not** run in Restricted Mode (untrusted workspaces).
- The first run of a workspace-declared command prompts **Allow / Always Allow / Deny**.
- Handlers from user settings (`vsplotter.formatHandlers`) skip the consent prompt.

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
| `vsplotter.formatHandlers` | `{}` | Same map as `__formats__` (user/workspace settings) |
| `vsplotter.formats.deleteOutputAfterLoad` | `false` | Global delete-after-load |
| `vsplotter.fileExtensions` | `[".csv"]` | Discovery base; handler extensions are merged automatically |

Workspace `__formats__` wins over settings on extension conflicts.

## Dashboards

`api.load('run.parquet')` and plot/grid widgets that reference registered formats work through the same host `parseFile` path. No dashboard API changes. See [html-dashboards.md](html-dashboards.md).

## Regenerating samples

With `pyarrow` / `h5py` / `numpy` installed:

```bash
python3 scripts/gen-format-samples.py
```
