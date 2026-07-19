#!/usr/bin/env python3
"""Generate format sample files (requires pyarrow, h5py, numpy).

Writes:
  - media/data/format-demo/run.parquet  (sensor schema aligned with run.vspexample)
  - media/data/sample.h5
"""
from __future__ import annotations

import math
import os

import h5py
import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

ROOT = os.path.join(os.path.dirname(__file__), "..", "media", "data")
DEMO = os.path.join(ROOT, "format-demo")
os.makedirs(DEMO, exist_ok=True)

n = 40
times = [i * 0.5 for i in range(n)]
temps = [20 + 10 * math.sin(t / 3) for t in times]
pressures = [100 + 5 * math.cos(t / 2) for t in times]
table = pa.table(
    {
        "time": pa.array(times, type=pa.float32()),
        "temp": pa.array(temps, type=pa.float32()),
        "pressure": pa.array(pressures, type=pa.float32()),
    }
)
pq.write_table(table, os.path.join(DEMO, "run.parquet"))

with h5py.File(os.path.join(ROOT, "sample.h5"), "w") as f:
    g = f.create_group("run")
    g.create_dataset("t", data=np.asarray(times, dtype=np.float64))
    g.create_dataset("v", data=np.asarray(temps, dtype=np.float64))
    g.create_dataset(
        "signals",
        data=np.column_stack(
            [
                np.asarray(times, dtype=np.float64),
                np.asarray(temps, dtype=np.float64),
                np.asarray(pressures, dtype=np.float64),
            ]
        ),
    )

print("Wrote", os.path.join(DEMO, "run.parquet"), "and", os.path.join(ROOT, "sample.h5"))
