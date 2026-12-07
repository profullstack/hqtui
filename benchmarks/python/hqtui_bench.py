"""hqtui (pure-Python port, ports/python) side of benchmarks/README.md.

    python hqtui_bench.py [iterations]    JSON lines
    python hqtui_bench.py --show          print the scene as plain text
"""
import json
import os
import platform
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "ports", "python"))

import hqtui  # noqa: E402
import hqtui.widgets as w  # noqa: E402
from hqtui import Panel, render_to_screen  # noqa: E402
from hqtui.buffer import FrameBuffer, Style  # noqa: E402
from hqtui.capabilities import ColorDepth  # noqa: E402
from hqtui.color import Color  # noqa: E402
from hqtui.diff import Encoder  # noqa: E402

WIDTH, HEIGHT = 200, 50
CELLS = WIDTH * HEIGHT

COLUMNS = (
    w.TableColumn("PID", width=8, align="right"),
    w.TableColumn("Name"),
    w.TableColumn("CPU%", width=7, align="right"),
    w.TableColumn("MEM%", width=7, align="right"),
)


def base_rows():
    return [[str(1000 + i), f"process-{i}", f"{(i % 100) / 2:.1f}", f"{(i % 40) / 3:.1f}"] for i in range(60)]


def render(rows):
    options = w.TableOptions(rows=[w.TableRow(tuple(r)) for r in rows], columns=COLUMNS)
    return render_to_screen(WIDTH, HEIGHT, view=lambda ui: ui.panel(
        Panel(title="Processes"), lambda p: p.table(options)))


def main():
    if "--show" in sys.argv:
        print(render(base_rows()).text())
        return
    iterations = int(sys.argv[1]) if len(sys.argv) > 1 else 2000
    if iterations < 100:
        raise SystemExit("iterations must be an integer >= 100")
    scene_iterations = max(100, iterations // 4)
    runtime = f"{platform.python_implementation()} {platform.python_version()}"

    def emit(workload, n, ns, nbytes, note=""):
        print(json.dumps({
            "language": "python", "library": "hqtui", "library_version": hqtui.__version__, "runtime": runtime,
            "workload": workload, "width": WIDTH, "height": HEIGHT, "iterations": n,
            "ns_per_frame": ns, "bytes_per_frame": nbytes, "note": note,
        }), flush=True)

    style = Style(fg=Color.rgb(88, 166, 255), bg=Color.rgb(5, 7, 10), attrs=0)
    for workload in ("unchanged", "sparse", "full"):
        a, b = FrameBuffer(WIDTH, HEIGHT), FrameBuffer(WIDTH, HEIGHT)
        encoder = Encoder(ColorDepth.TRUECOLOR)
        count = 0 if workload == "unchanged" else 100 if workload == "sparse" else CELLS
        sparse = workload == "sparse"
        nbytes = 0
        start = 0
        set_cell = b.set_cell
        for tick in range(-100, iterations):
            if tick == 0:
                start = time.perf_counter_ns()
            for i in range(count):
                pos = i * 97 % CELLS if sparse else i
                set_cell(pos % WIDTH, pos // WIDTH, 65 + (tick + 100 + i) % 26, style)
            out = encoder.encode(a, b, tick == -100).output
            if tick >= 0:
                nbytes += len(out)  # ASCII only: len == bytes
            a.copy_from(b)
        emit(f"core.{workload}", iterations, (time.perf_counter_ns() - start) / iterations, nbytes / iterations)

    rows = base_rows()
    blank = FrameBuffer(WIDTH, HEIGHT)
    nbytes = 0
    start = 0
    for tick in range(-100, scene_iterations):
        if tick == 0:
            start = time.perf_counter_ns()
        out = Encoder(ColorDepth.TRUECOLOR).encode(blank, render(rows).buffer, True).output
        if tick >= 0:
            nbytes += len(out.encode("utf-8"))
    emit("scene.full", scene_iterations, (time.perf_counter_ns() - start) / scene_iterations, nbytes / scene_iterations)

    rows = base_rows()
    encoder = Encoder(ColorDepth.TRUECOLOR)
    prev = FrameBuffer(WIDTH, HEIGHT)
    nbytes = 0
    start = 0
    for tick in range(-100, scene_iterations):
        if tick == 0:
            start = time.perf_counter_ns()
        t = tick + 100
        rows[t % 60][2] = f"{((t * 7) % 1000) / 10:.1f}"
        nxt = render(rows).buffer
        out = encoder.encode(prev, nxt, tick == -100).output
        if tick >= 0:
            nbytes += len(out.encode("utf-8"))
        prev = nxt
    emit("scene.update", scene_iterations, (time.perf_counter_ns() - start) / scene_iterations, nbytes / scene_iterations)


if __name__ == "__main__":
    main()
