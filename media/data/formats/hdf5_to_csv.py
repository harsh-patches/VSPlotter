#!/usr/bin/env python3
"""Convert an HDF5 dataset to CSV for VSPlotter.

Usage:
  hdf5_to_csv.py IN.h5 OUT.csv --dataset /group/name
  hdf5_to_csv.py IN.h5 --list

Requires: pip install h5py numpy

Writes only to OUT (temp + rename). Log diagnostics to stderr.
"""
from __future__ import annotations

import argparse
import csv
import os
import sys
import tempfile
from typing import Any, Iterable, List


def _headers_and_rows(ds: Any) -> tuple[List[str], Iterable[List[Any]]]:
    import numpy as np

    if ds.dtype.fields is not None:
        headers = list(ds.dtype.names)
        data = ds[()]
        if data.ndim == 0:
            return headers, [[data[name] for name in headers]]

        def rows() -> Iterable[List[Any]]:
            for row in data:
                yield [row[name] for name in headers]

        return headers, rows()

    arr = np.asarray(ds[()])
    if arr.ndim == 0:
        return ["value"], [[arr.item()]]
    if arr.ndim == 1:
        return ["value"], ([v] for v in arr.tolist())
    if arr.ndim == 2:
        ncols = arr.shape[1]
        headers = [f"col{i}" for i in range(ncols)]
        return headers, (list(row) for row in arr.tolist())
    raise ValueError(f"Unsupported dataset shape {arr.shape}")


def write_csv(dst: str, headers: List[str], rows: Iterable[List[Any]]) -> None:
    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".vsplotter-", suffix=".csv", dir=os.path.dirname(dst) or ".")
    os.close(fd)
    try:
        with open(tmp, "w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(headers)
            chunk: List[List[Any]] = []
            for row in rows:
                chunk.append(row)
                if len(chunk) >= 10000:
                    w.writerows(chunk)
                    chunk.clear()
            if chunk:
                w.writerows(chunk)
        os.replace(tmp, dst)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def main() -> None:
    ap = argparse.ArgumentParser(description="Convert HDF5 dataset to CSV for VSPlotter")
    ap.add_argument("src")
    ap.add_argument("dst", nargs="?")
    ap.add_argument("--dataset")
    ap.add_argument("--list", action="store_true")
    args = ap.parse_args()

    try:
        import h5py
    except ImportError:
        sys.stderr.write("h5py not installed — run: pip install h5py numpy\n")
        sys.exit(2)

    with h5py.File(args.src, "r") as f:
        if args.list:
            # visitor prints paths
            def visitor(name: str, obj: Any) -> None:
                if not isinstance(obj, h5py.Dataset):
                    return
                path = "/" + name if not name.startswith("/") else name
                if obj.dtype.fields is not None:
                    if obj.ndim <= 1:
                        print(path)
                    return
                if obj.ndim in (1, 2) and obj.dtype.kind in ("i", "u", "f", "b"):
                    print(path)

            f.visititems(visitor)
            return

        if not args.dst:
            sys.stderr.write("OUT.csv is required unless --list is set\n")
            sys.exit(1)
        if not args.dataset:
            sys.stderr.write("--dataset is required (or use --list)\n")
            sys.exit(1)

        key = args.dataset
        if key not in f:
            # allow missing leading slash
            alt = key if key.startswith("/") else "/" + key
            if alt not in f and key.lstrip("/") not in f:
                sys.stderr.write(f"Dataset not found: {args.dataset}\n")
                sys.exit(1)
            key = alt if alt in f else key.lstrip("/")

        ds = f[key]
        headers, rows = _headers_and_rows(ds)
        write_csv(args.dst, headers, rows)


if __name__ == "__main__":
    main()
