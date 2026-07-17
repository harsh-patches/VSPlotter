#!/usr/bin/env python3
"""Convert a Parquet file to CSV for VSPlotter.

Usage:
  parquet_to_csv.py IN.parquet OUT.csv

Requires: pip install pyarrow

Writes only to OUT (temp + rename). Log diagnostics to stderr.
"""
from __future__ import annotations

import os
import sys
import tempfile


def main() -> None:
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: parquet_to_csv.py IN.parquet OUT.csv\n")
        sys.exit(1)
    src, dst = sys.argv[1], sys.argv[2]
    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    try:
        import pyarrow.parquet as pq
        import pyarrow.csv as pacsv
    except ImportError:
        sys.stderr.write("pyarrow not installed — run: pip install pyarrow\n")
        sys.exit(2)

    pf = pq.ParquetFile(src)
    fd, tmp = tempfile.mkstemp(prefix=".vsplotter-", suffix=".csv", dir=os.path.dirname(dst) or ".")
    os.close(fd)
    try:
        with pacsv.CSVWriter(tmp, pf.schema_arrow) as writer:
            for batch in pf.iter_batches():
                writer.write_batch(batch)
        os.replace(tmp, dst)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


if __name__ == "__main__":
    main()
