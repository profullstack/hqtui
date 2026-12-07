"""Rich side of benchmarks/README.md. Run with the venv from setup.sh.

    .venv/bin/python rich_bench.py [iterations]    JSON lines
    .venv/bin/python rich_bench.py --show          print the scene as plain text

Rich renders renderables to a stream of styled segments; it has no
cell-addressable buffer and no differ, so the core workloads are n/a and
scene.update re-renders the whole frame.

Textual (Rich's application framework, which does have a compositor) is not
benchmarked: its frames are produced inside an asyncio message loop
(App.run_test drives a headless driver with timers, CSS and widget refresh
scheduling), so there is no synchronous "build, render, encode one frame" call
to time per frame without measuring the event loop instead.
"""
import io
import json
import platform
import sys
import time
from importlib.metadata import version

from rich.box import ROUNDED
from rich.console import Console
from rich.panel import Panel
from rich.table import Table

WIDTH, HEIGHT = 200, 50

# hqtui's default dark theme colours, so Rich emits a comparable amount of
# truecolor styling (Rich emits no colour at all for unstyled text).
FG, BG, BORDER, HEADER = "#c6d0db", "#05070a", "#243040", "bold #c6d0db"


def base_rows():
    return [[str(1000 + i), f"process-{i}", f"{(i % 100) / 2:.1f}", f"{(i % 40) / 3:.1f}"] for i in range(60)]


def build(rows):
    table = Table(box=None, expand=True, show_edge=False, pad_edge=False, header_style=HEADER, padding=(0, 1))
    table.add_column("PID", justify="right", width=8, no_wrap=True)
    table.add_column("Name", ratio=1, no_wrap=True)
    table.add_column("CPU%", justify="right", width=7, no_wrap=True)
    table.add_column("MEM%", justify="right", width=7, no_wrap=True)
    for r in rows:
        table.add_row(*r)
    return Panel(table, title="Processes", title_align="left", box=ROUNDED, height=HEIGHT,
                 style=f"{FG} on {BG}", border_style=f"{BORDER} on {BG}", padding=0)


def new_console(color=True):
    return Console(file=io.StringIO(), width=WIDTH, height=HEIGHT, color_system="truecolor" if color else None,
                   force_terminal=color, legacy_windows=False, no_color=not color)


def frame(console, rows):
    out = console.file
    out.seek(0)
    out.truncate(0)
    console.print(build(rows))
    return out.getvalue()


def main():
    if "--show" in sys.argv:
        sys.stdout.write(frame(new_console(color=False), base_rows()))
        return
    iterations = int(sys.argv[1]) if len(sys.argv) > 1 else 2000
    if iterations < 100:
        raise SystemExit("iterations must be an integer >= 100")
    scene_iterations = max(100, iterations // 4)
    runtime = f"{platform.python_implementation()} {platform.python_version()}"

    def emit(workload, n, ns, nbytes, note=""):
        print(json.dumps({
            "language": "python", "library": "rich", "library_version": version("rich"), "runtime": runtime,
            "workload": workload, "width": WIDTH, "height": HEIGHT, "iterations": n,
            "ns_per_frame": ns, "bytes_per_frame": nbytes, "note": note,
        }), flush=True)

    for workload in ("unchanged", "sparse", "full"):
        emit(f"core.{workload}", iterations, None, None,
             "n/a: Rich has no cell-addressable buffer or differ (it renders renderables to styled segments)")

    style_note = ("Table(box=None) in Panel(height=50) with hqtui's dark-theme colours as Rich styles; "
                  "rows past the panel are cropped by Rich")
    for workload in ("full", "update"):
        console = new_console()
        rows = base_rows()
        nbytes = 0
        start = 0
        for tick in range(-100, scene_iterations):
            if tick == 0:
                start = time.perf_counter_ns()
            if workload == "update":
                t = tick + 100
                rows[t % 60][2] = f"{((t * 7) % 1000) / 10:.1f}"
            out = frame(console, rows)
            if tick >= 0:
                nbytes += len(out.encode("utf-8"))
        note = style_note if workload == "full" else \
            "no differ: Rich re-renders and emits the whole frame every tick; " + style_note
        emit(f"scene.{workload}", scene_iterations, (time.perf_counter_ns() - start) / scene_iterations,
             nbytes / scene_iterations, note)


if __name__ == "__main__":
    main()
