#!/usr/bin/env python3
"""
Stream a synthetic telemetry CSV for testing VSPlotter live refresh.

Usage:
  # 1) Create / reset the file with ~60 points of history
  python3 scripts/live-refresh-demo.py init

  # 2) In VS Code: open test/live_refresh_demo.csv → Create Plot
  #    X = timestamp, Y = sine (smooth reference) + signal, temperature, throughput
  #    Live refresh is on by default; use chart toolbar Live to override per plot
  #    For smooth streaming, set vsplotter.liveRefresh.throttleMs ≈ interval × 1000

  # 3) Append rows at a steady rate (Ctrl+C to stop)
  python3 scripts/live-refresh-demo.py stream

  # Smooth preset (~10 Hz, prints matching throttle hint)
  python3 scripts/live-refresh-demo.py stream --smooth

  # Target frame rate instead of interval
  python3 scripts/live-refresh-demo.py stream --fps 10

  # Faster / slower
  python3 scripts/live-refresh-demo.py stream --interval 0.25
  python3 scripts/live-refresh-demo.py stream --interval 2

  # Burst mode: 10 rows at once every 2s (stress throttling)
  python3 scripts/live-refresh-demo.py burst --batch 10 --interval 2

  # Stream into the bundled Live Refresh Dashboard sample (same CSV schema;
  # VSPlotter: Show Sample Dashboard → Live Refresh Dashboard creates the file)
  python3 scripts/live-refresh-demo.py stream --smooth --output vsplotter-live-refresh-demo.csv
"""

from __future__ import annotations

import argparse
import math
import os
import random
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

HEADER = "timestamp,sine,signal,temperature,throughput,alert,phase\n"
DEFAULT_OUT = Path(__file__).resolve().parent.parent / "test" / "live_refresh_demo.csv"
DEFAULT_DT = 1.0
DEFAULT_SINE_HZ = 0.25  # 4 s period — easy to eyeball smoothness
SMOOTH_FPS = 10.0


def _sample_values(t_sec: float, rng: random.Random) -> tuple[float, float, float, float, int, float]:
    """Return sine, signal, temperature, throughput, alert, phase for elapsed t_sec."""
    sine = math.sin(2 * math.pi * DEFAULT_SINE_HZ * t_sec)
    signal = (
        sine
        + 0.35 * math.sin(t_sec * 0.45 + 1.2)
        + 0.12 * math.sin(t_sec * 1.1)
        + rng.gauss(0, 0.08)
    )
    temperature = 22.0 + 3.5 * math.sin(t_sec * 0.02) + 0.004 * t_sec + rng.gauss(0, 0.15)
    throughput = max(0.0, 50 + 30 * math.sin(t_sec * 0.08) + rng.gauss(0, 6))
    alert = 1 if rng.random() < 0.03 else 0
    phase = (t_sec * DEFAULT_SINE_HZ * 2 * math.pi) % (2 * math.pi)
    return sine, signal, temperature, throughput, alert, phase


def _format_row(t_sec: float, ts: datetime, rng: random.Random) -> str:
    sine, signal, temperature, throughput, alert, phase = _sample_values(t_sec, rng)
    stamp = ts.strftime("%Y-%m-%dT%H:%M:%S")
    return (
        f"{stamp},{sine:.6f},{signal:.6f},{temperature:.4f},"
        f"{throughput:.2f},{alert},{phase:.6f}\n"
    )


def _throttle_hint_ms(dt: float) -> int:
    """Recommend vsplotter.liveRefresh.throttleMs for the chosen sample period."""
    return max(50, int(round(dt * 1000)))


def write_init(out: Path, history: int, dt: float, rng: random.Random) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    now = datetime.now(timezone.utc)
    with out.open("w", encoding="utf-8", newline="\n") as f:
        f.write(HEADER)
        for i in range(history):
            t_sec = i * dt
            ts = now - timedelta(seconds=(history - i) * dt)
            f.write(_format_row(t_sec, ts, rng))
        f.flush()
        os.fsync(f.fileno())
    print(f"Wrote {history} rows → {out}")


def append_rows(
    out: Path,
    count: int,
    dt: float,
    rng: random.Random,
    *,
    fsync_every: int = 5,
) -> None:
    if not out.is_file():
        print(f"Missing {out}. Run: python3 {Path(__file__).name} init", file=sys.stderr)
        sys.exit(1)

    throttle_ms = _throttle_hint_ms(dt)
    print(f"Appending to {out} ({count} row(s) every {dt:.3f}s ≈ {1.0 / dt:.1f} Hz). Ctrl+C to stop.")
    print(
        f"For smooth live refresh, set vsplotter.liveRefresh.throttleMs to {throttle_ms} "
        f"(plot Y = sine for a clean reference wave)."
    )

    sample_idx = 0
    t_origin = time.monotonic()
    flush_count = 0

    try:
        with out.open("a", encoding="utf-8", newline="\n") as f:
            while True:
                batch_start = sample_idx
                for _ in range(count):
                    t_sec = sample_idx * dt
                    ts = datetime.now(timezone.utc)
                    f.write(_format_row(t_sec, ts, rng))
                    sample_idx += 1
                f.flush()
                flush_count += 1
                if fsync_every <= 1 or flush_count % fsync_every == 0:
                    os.fsync(f.fileno())

                print(
                    f"  +{count} row(s)  samples={sample_idx}  "
                    f"phase={sample_idx * dt:.2f}s",
                    flush=True,
                )

                next_tick = t_origin + sample_idx * dt
                delay = next_tick - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                elif batch_start == 0:
                    # First batch: don't spin if we're already behind schedule
                    time.sleep(dt)
    except KeyboardInterrupt:
        print("\nStopped.")


def main() -> None:
    parser = argparse.ArgumentParser(description="VSPlotter live-refresh demo CSV streamer")
    parser.add_argument(
        "mode",
        choices=("init", "stream", "burst"),
        help="init=reset file; stream=1 row/interval; burst=N rows/interval",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=DEFAULT_OUT,
        help=f"CSV path (default: {DEFAULT_OUT})",
    )
    interval_group = parser.add_mutually_exclusive_group()
    interval_group.add_argument(
        "--interval",
        type=float,
        default=None,
        help=f"Seconds between appends (default: {DEFAULT_DT}, or 1/fps when --fps is set)",
    )
    interval_group.add_argument(
        "--fps",
        type=float,
        default=None,
        help="Target append rate in rows per second (overrides --interval)",
    )
    parser.add_argument(
        "--smooth",
        action="store_true",
        help=f"Shorthand for --fps {SMOOTH_FPS} (good default for live-refresh demos)",
    )
    parser.add_argument(
        "--history",
        type=int,
        default=60,
        help="Rows written by init (default: 60)",
    )
    parser.add_argument(
        "--batch",
        type=int,
        default=10,
        help="Rows per tick in burst mode (default: 10)",
    )
    parser.add_argument(
        "--fsync-every",
        type=int,
        default=5,
        help="Call fsync every N flushes while streaming (default: 5; 1=every flush)",
    )
    parser.add_argument("--seed", type=int, default=42, help="RNG seed (default: 42)")
    args = parser.parse_args()
    rng = random.Random(args.seed)

    if args.smooth and args.fps is not None:
        print("Use either --smooth or --fps, not both.", file=sys.stderr)
        sys.exit(2)

    fps = SMOOTH_FPS if args.smooth else args.fps
    if fps is not None:
        if fps <= 0:
            print("--fps must be positive.", file=sys.stderr)
            sys.exit(2)
        dt = 1.0 / fps
    elif args.interval is not None:
        if args.interval <= 0:
            print("--interval must be positive.", file=sys.stderr)
            sys.exit(2)
        dt = args.interval
    else:
        dt = DEFAULT_DT

    if args.mode == "init":
        write_init(args.output, args.history, dt, rng)
        return

    count = 1 if args.mode == "stream" else args.batch
    append_rows(
        args.output,
        count,
        dt,
        rng,
        fsync_every=args.fsync_every,
    )


if __name__ == "__main__":
    main()
