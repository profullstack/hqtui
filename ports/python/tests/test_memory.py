"""The memory screen: cell for cell with TypeScript, and its model."""
import json
import time
import unittest
from pathlib import Path

from hqtui.testing import render_to_screen
from hqtui_demo.collect import Collector
from hqtui_demo.memory import GIB, Tracker, app_name, best_name, group_apps, scenario, scenario_tracker
from hqtui_demo.memory_view import memory
from hqtui_demo.model import State

FIXTURE = json.loads((Path(__file__).resolve().parents[2] / "conformance/fixtures/demo-memory.json").read_text())


def state(now=9.):
    return State(sample={}, source="simulated", screen="memory", memory=scenario_tracker(now), memory_now=now)


def draw(s, width=150, height=40, theme="dark"):
    return render_to_screen(width, height, theme, lambda ui: memory(ui, s), collapse_borders=s.collapse)


def app(name, gib): return dict(name=name, bytes=gib * GIB, processes=1, largest=gib * GIB)


class Memory(unittest.TestCase):
    def test_typescript_cells(self):
        for case in FIXTURE["cases"]:
            with self.subTest(**{k: case[k] for k in ("now", "width", "theme", "collapsed")}):
                tracker = Tracker()
                for reading in FIXTURE["trace"]:
                    if reading["time"] <= case["now"]: tracker.record(reading["time"], reading, reading["clock"])
                s = state(); s.memory = tracker; s.memory_now = case["now"]; s.collapse = case["collapsed"]
                frame = draw(s, case["width"], case["height"], case["theme"])
                for y, expected in enumerate(case["hashes"]):
                    h = 2166136261
                    for x in range(case["width"]):
                        c = frame.cell(x, y)
                        data = c.char.encode() + b"\0" + b"".join(int(v).to_bytes(4, "little") for v in (c.fg, c.bg, c.attrs))
                        for b in data: h = ((h ^ b) * 16777619) & 0xffffffff
                    self.assertEqual(h, expected, f'row {y}\nTS: {case["text"].splitlines()[y]}\nPY: {frame.line(y)}')

    def test_scenario_is_the_recorded_one(self):
        for reading in FIXTURE["trace"]:
            for got, want in zip(scenario(reading["time"])["apps"], reading["apps"]):
                self.assertEqual(got["name"], want["name"])
                self.assertAlmostEqual(got["bytes"], want["bytes"], delta=2)

    def test_shared_memory_is_counted_once(self):
        backend = ("postgres", "postgres", 900, 800)
        self.assertEqual(group_apps([backend, backend, ("postgres", "postgres", 1000, 800), ("[kthreadd]", "[kthreadd]", 0, 0)]),
                         [dict(name="postgres", bytes=1200, processes=3, largest=1000)])

    def test_names(self):
        chrome = "/Applications/Google Chrome.app/Contents/Frameworks/X.app/Contents/MacOS/Helper"
        for name, command, want in (("Helper", chrome, "Google Chrome"), ("vim", "/usr/bin/vim /A/Foo.app/Contents/x", "vim"),
                                    ("nginx:", "nginx: worker", "nginx"), ("-zsh", "-zsh", "zsh"),
                                    ("next-server (v1", "next-server", "next-server"), ("node-MainThread", "node x", "node")):
            self.assertEqual(app_name(name, command), want)
        self.assertEqual(best_name("systemd-resolve", "/usr/lib/systemd/systemd-resolved"), "systemd-resolved")
        self.assertEqual(best_name("Web Content", "Web Content x"), "Web Content")

    def test_events(self):
        self.assertEqual([e.kind for e in scenario_tracker(20).events], ["up", "high", "up", "crit"])
        tracker = Tracker()
        for t in range(15):
            apps = [app("sh", 1)] + ([app("ffmpeg", 2)] if t < 5 else [])
            tracker.record(t, dict(total=32 * GIB, used=8 * GIB, apps=apps), "")
        self.assertEqual([e.text for e in tracker.events], ["▼ ffmpeg -2.0 GiB"])
        self.assertLess(len(tracker.samples), 40)

    def test_cursor_stays_on_its_app(self):
        s = state(1.); draw(s)
        for _ in range(8): s.key("down")
        draw(s)
        self.assertEqual(s.memory_cursor["name"], "node")
        s.memory, s.memory_now = scenario_tracker(22), 22.
        self.assertTrue(draw(s).contains("node · 4 processes"))

    def test_keys_and_odd_sizes(self):
        s = State(sample={}, source="simulated"); s.key("m")
        self.assertEqual(s.screen, "memory")
        self.assertTrue(draw(s).contains("All quiet"))
        s = state(); s.filter = "no such app"; draw(s)
        for size in ((80, 20), (40, 12), (20, 6), (2, 2)): draw(state(), *size)
        s.key("escape"); s.key("r")
        self.assertEqual(s.memory.samples, [])

    @unittest.skipUnless(Path("/proc/self/status").exists(), "needs procfs")
    def test_real_machine(self):
        collector = Collector(); collector.refresh(); time.sleep(.01)
        apps = collector.sample["apps"]
        self.assertTrue(apps)
        self.assertEqual(apps, sorted(apps, key=lambda a: (-a["bytes"], a["name"])))


if __name__ == "__main__": unittest.main()
