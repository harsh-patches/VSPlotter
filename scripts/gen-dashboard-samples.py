#!/usr/bin/env python3
"""Generate the bundled sample "runs" CSVs used by the VSPlotter dashboard examples.

Each run shares the schema ``Time,Temp,Pressure,State`` where:
  * ``Temp``   ramps and oscillates so it crosses a fixed threshold (100) a
    different number of times per run (drives crossings / pulses / peaks).
  * ``Pressure`` loosely tracks temperature (a second plotted series).
  * ``State``  cycles IDLE -> WARMUP -> RUN -> COOLDOWN at run-specific times
    (drives transitions / dwell).

The output is deterministic (no RNG seed dependence beyond a fixed seed) so the
committed CSVs are reproducible and work offline / in tests. Run from the repo
root: ``python3 scripts/gen-dashboard-samples.py``.
"""

import csv
import math
import os

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "media", "data", "dashboards", "runs")

# (filename, number of Temp threshold crossings target, warmup/run/cooldown split)
RUNS = [
    ("run_001.csv", 1.5, (10, 40, 90)),
    ("run_002.csv", 2.5, (8, 35, 95)),
    ("run_003.csv", 3.5, (12, 50, 100)),
    ("run_004.csv", 4.5, (6, 30, 85)),
]

N = 121          # samples per run (Time 0..120)
THRESHOLD = 100.0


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


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, cycles, splits in RUNS:
        rows = generate_run(cycles, splits)
        path = os.path.join(OUT_DIR, name)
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


if __name__ == "__main__":
    main()
