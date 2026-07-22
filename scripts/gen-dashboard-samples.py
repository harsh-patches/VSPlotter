#!/usr/bin/env python3
"""Generate the bundled sample CSVs used by the VSPlotter dashboard examples.

1. Peer runs (``media/data/dashboards/runs/``) — each CSV is a full run with
   schema ``Time,Temp,Pressure,State``. Runs 1–2 are top-level ``run_001.csv`` /
   ``run_002.csv``; runs 3–4 are ``run_003/data.csv`` / ``run_004/data.csv``
   (shared basename) so dashboard File labels exercise path disambiguation.
2. Split run (``media/data/dashboards/split/``) — one logical run whose columns
   are spread across two CSVs sharing ``Time``:
     * ``telemetry.csv`` — ``Time,Temp,Pressure``
     * ``process.csv``  — ``Time,State``

The output is deterministic so the committed CSVs are reproducible and work
offline / in tests. Run from the repo root:
``python3 scripts/gen-dashboard-samples.py``.
"""

import csv
import math
import os
import shutil

RUNS_DIR = os.path.join(os.path.dirname(__file__), "..", "media", "data", "dashboards", "runs")
SPLIT_DIR = os.path.join(os.path.dirname(__file__), "..", "media", "data", "dashboards", "split")
# Optional workspace mirror under data/
WORKSPACE_RUNS = os.path.join(os.path.dirname(__file__), "..", "data", "runs")
WORKSPACE_SPLIT = os.path.join(os.path.dirname(__file__), "..", "data", "split")

# (relative path under runs/, Temp threshold crossings target, warmup/run/cooldown split)
# run_003 / run_004 share basename data.csv so aggregate/per-file labels exercise path
# disambiguation (run_003/data.csv vs run_004/data.csv).
RUNS = [
    ("run_001.csv", 1.5, (10, 40, 90)),
    ("run_002.csv", 2.5, (8, 35, 95)),
    ("run_003/data.csv", 3.5, (12, 50, 100)),
    ("run_004/data.csv", 4.5, (6, 30, 85)),
]

N = 121          # samples per run (Time 0..120)
THRESHOLD = 100.0
# Split-run sample is derived from run_001's shape.
SPLIT_CYCLES = 1.5
SPLIT_SPLITS = (10, 40, 90)


def state_for(t, splits):
    warm, run, cool = splits
    if t < warm:
        return "IDLE"
    if t < run:
        return "WARMUP"
    if t < cool:
        return "RUN"
    return "COOLDOWN"


def generate_run(cycles, splits):
    rows = []
    for t in range(N):
        phase = (t / (N - 1)) * math.pi * 2.0 * cycles
        # Oscillate around the threshold with a gentle upward ramp so Temp crosses
        # 100 roughly 2*cycles times per run (distinct counts across runs).
        ramp = 92.0 + 12.0 * (t / (N - 1))
        temp = ramp + 22.0 * math.sin(phase)
        pressure = 1.0 + max(0.0, (temp - 90.0)) * 0.05 + 0.3 * math.sin(phase * 0.5)
        rows.append(
            (
                t,
                round(temp, 2),
                round(pressure, 3),
                state_for(t, splits),
            )
        )
    return rows


def write_runs(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    for name, cycles, splits in RUNS:
        rows = generate_run(cycles, splits)
        path = os.path.join(out_dir, name)
        os.makedirs(os.path.dirname(path) or out_dir, exist_ok=True)
        with open(path, "w", newline="") as fh:
            writer = csv.writer(fh)
            writer.writerow(["Time", "Temp", "Pressure", "State"])
            writer.writerows(rows)
        crossings = sum(
            1
            for i in range(1, len(rows))
            if (rows[i - 1][1] < THRESHOLD) != (rows[i][1] < THRESHOLD)
        )
        print(f"Wrote {path} ({len(rows)} rows, {crossings} threshold crossings)")


def write_split(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    rows = generate_run(SPLIT_CYCLES, SPLIT_SPLITS)
    tele_path = os.path.join(out_dir, "telemetry.csv")
    proc_path = os.path.join(out_dir, "process.csv")
    with open(tele_path, "w", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(["Time", "Temp", "Pressure"])
        for t, temp, pressure, _state in rows:
            writer.writerow([t, temp, pressure])
    with open(proc_path, "w", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(["Time", "State"])
        for t, _temp, _pressure, state in rows:
            writer.writerow([t, state])
    print(f"Wrote {tele_path} ({len(rows)} rows)")
    print(f"Wrote {proc_path} ({len(rows)} rows)")


def mirror_dir(src, dst):
    if not os.path.isdir(os.path.dirname(dst)):
        return
    if os.path.isdir(dst):
        shutil.rmtree(dst)
    shutil.copytree(src, dst)
    print(f"Mirrored {src} -> {dst}")


def main():
    write_runs(RUNS_DIR)
    write_split(SPLIT_DIR)
    # Keep the workspace demo data in sync when present.
    if os.path.isdir(os.path.join(os.path.dirname(__file__), "..", "data")):
        mirror_dir(RUNS_DIR, WORKSPACE_RUNS)
        mirror_dir(SPLIT_DIR, WORKSPACE_SPLIT)


if __name__ == "__main__":
    main()
