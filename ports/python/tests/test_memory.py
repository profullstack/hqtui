"""The memory screen: its cells against the TypeScript reference, then its model."""
import copy
import json
from pathlib import Path
import unittest

from hqtui.testing import render_to_screen
from hqtui_demo import apps
from hqtui_demo.memory import (Memory, follow_pick, heading, headline, matching, observe, outlook,
                               percent_of, size, span, time_of_day)
from hqtui_demo.memory_story import NIGHT, PRELUDE, story_memory, story_reading
from hqtui_demo.memory_view import memory as memory_screen, pane_of
from hqtui_demo.model import SCREENS, THEMES, State, blank_sample

MIB = 1024
GIB = 1024 * MIB
FIXTURE = Path(__file__).resolve().parents[2] / "conformance/fixtures/demo-memory.json"


def feed(memory, seconds, used_gib, held):
    """One reading of a 16 GiB machine: seconds, GiB used, and MiB for each app."""
    observe(memory, dict(
        at=seconds * 1000, zone=0, totalKib=16 * GIB, usedKib=int(used_gib * GIB + .5),
        apps=[dict(name=name, kib=mib * MIB, processes=1, resident=mib * MIB) for name, mib in held.items()]))


def said(memory):
    return [line.text for line in memory.log]


def state_of(memory, source="simulated"):
    state = State(sample=blank_sample(), source=source, screen="memory")
    state.memory = memory
    return state


def frame(state, width=120, height=40, theme="dark"):
    return render_to_screen(width, height, theme, lambda ui: memory_screen(ui, state),
                            collapse_borders=state.collapse)


class MemoryParity(unittest.TestCase):
    def test_typescript_cells(self):
        fixture = json.loads(FIXTURE.read_text())
        self.assertTrue(fixture["cases"])
        for case in fixture["cases"]:
            with self.subTest(**{key: case[key] for key in ("readings", "width", "theme", "collapsed")}):
                memory = Memory()
                for reading in fixture["trace"][:case["readings"]]:
                    observe(memory, reading)
                state = state_of(memory, case["source"])
                state.filter = case["filter"]
                state.collapse = case["collapsed"]
                memory.picked = case["picked"]
                pane_of(state, "memory.apps", 0)
                pane_of(state, "memory.log", len(memory.log), log=True).offset = case["logBack"]
                f = frame(state, case["width"], case["height"], case["theme"])
                self.assertEqual(len(case["hashes"]), case["height"])
                for y, expected in enumerate(case["hashes"]):
                    h = 2166136261
                    for x in range(case["width"]):
                        c = f.cell(x, y)
                        data = c.char.encode() + b"\0" + b"".join(int(v).to_bytes(4, "little") for v in (c.fg, c.bg, c.attrs))
                        for b in data:
                            h = ((h ^ b) * 16777619) & 0xffffffff
                    self.assertEqual(h, expected, f"row {y}\nTS: {case['text'].splitlines()[y]}\nPY: {f.line(y)}")

    def test_the_story_is_the_recorded_trace(self):
        trace = json.loads(FIXTURE.read_text())["trace"]
        self.assertEqual([story_reading(step) for step in range(len(trace))], trace)


class MemoryModel(unittest.TestCase):
    def test_biggest_first_and_ties_by_code_point(self):
        memory = Memory()
        feed(memory, 0, 4, {"b": 100, "small": 10, "\U0001F600": 100, "～": 100, "a": 100})
        self.assertEqual([app.name for app in memory.apps], ["a", "b", "～", "\U0001F600", "small"])

    def test_growth_is_over_the_last_minute(self):
        memory = Memory()
        for t in range(0, 201, 10):
            feed(memory, t, 4, {"app": 1000 + t})
        self.assertEqual(memory.apps[0].change, 60 * MIB)
        self.assertEqual(heading(memory.apps[0]), 1)

    def test_a_small_wobble_is_steady(self):
        memory = Memory()
        feed(memory, 0, 4, {"app": 4000})
        feed(memory, 10, 4, {"app": 4100})
        self.assertIn("Nothing is growing", headline(memory)[0])

    def test_one_climb_is_one_line(self):
        memory = Memory()
        for t in range(0, 101, 2):
            feed(memory, t, 4, {"app": 1000 + t * 40})
        self.assertEqual(said(memory), ["app grew 3.9 GiB in 1m 40s, now 4.9 GiB"])

    def test_turning_round_is_noticed(self):
        memory = Memory()
        for t in range(11):
            feed(memory, t, 4, {"app": 1000 + t * 100})
        for t in range(11, 21):
            feed(memory, t, 4, {"app": 2000 - (t - 10) * 150})
        self.assertEqual([line.kind for line in memory.log], ["up", "down"])

    def test_opening_and_quitting(self):
        memory = Memory()
        feed(memory, 0, 4, {"old": 900, "small": 20})
        feed(memory, 2, 5, {"old": 900, "young": 800})
        feed(memory, 4, 4, {"old": 900})
        self.assertEqual(said(memory), ["young opened, now 800 MiB", "young quit holding 800 MiB"])

    def test_levels_do_not_flicker(self):
        memory = Memory()
        for i, gib in enumerate((8, 13.7, 13.5, 13.7, 13.5, 15.2, 14.9, 14, 12, 8)):
            feed(memory, i * 2, gib, {"app": 100})
        self.assertEqual(said(memory), [
            "Memory is tight, 86% used", "Memory is nearly full, 95% used",
            "Memory is easing, 88% used", "Memory has recovered, 75% used"])

    def test_the_same_reading_twice_or_an_empty_one_changes_nothing(self):
        memory = Memory()
        feed(memory, 0, 4, {"app": 100})
        before = copy.deepcopy(memory)
        feed(memory, 0, 4, {"app": 100})
        feed(memory, 2, 4, {})
        self.assertEqual(memory, before)

    def test_outlook(self):
        memory = Memory()
        for t in range(0, 61, 2):
            feed(memory, t, 8 + t / 30, {"app": 100})
        self.assertEqual(outlook(memory), "full in about 3m at this pace")

    def test_colors_stay_until_a_bigger_app_needs_one(self):
        memory = Memory()
        held = dict(a=600, b=500, c=400, d=300, e=200, f=100)
        feed(memory, 0, 4, held)
        feed(memory, 2, 4, {**held, "a": 50, "new": 900})
        self.assertEqual(memory.slots, ["new", "b", "c", "d", "e", "f"])

    def test_words(self):
        self.assertEqual([size(n) for n in (0, 1023, 312 * MIB, GIB - 1, int(2.1 * GIB), 1536 * GIB)],
                         ["0 KiB", "1023 KiB", "312 MiB", "1.0 GiB", "2.1 GiB", "1.5 TiB"])
        self.assertEqual([span(n) for n in (59_999, 60_000, 3_723_000)], ["59s", "1m", "1h 2m"])
        self.assertEqual(time_of_day(3_600_000, -30), "00:30:00")
        self.assertEqual((percent_of(1, 200), percent_of(1, 0)), (1, 0))

    def test_the_pick_follows_its_app(self):
        memory = Memory()
        feed(memory, 0, 4, {"alpha": 300, "beta": 200, "gamma": 100})
        self.assertEqual(follow_pick(memory, memory.apps, 0), 0)
        self.assertEqual(follow_pick(memory, memory.apps, 1), 1)
        feed(memory, 2, 4, {"alpha": 300, "beta": 50, "gamma": 100})
        self.assertEqual(follow_pick(memory, memory.apps, 1), 2)
        follow_pick(memory, matching(memory, "ALP"), 2)
        self.assertEqual(memory.picked, "beta")
        feed(memory, 4, 4, {"alpha": 300, "gamma": 100})
        follow_pick(memory, memory.apps, 0)
        self.assertEqual(memory.picked, "alpha")


class MemoryScreen(unittest.TestCase):
    def test_key_place_and_restart(self):
        self.assertEqual(SCREENS[-1], "memory")
        state = State(sample=blank_sample(), source="simulated")
        state.key("m", "m")
        self.assertEqual(state.screen, "memory")
        state.play_story()
        self.assertEqual(state.memory.count, PRELUDE + 1)
        state.key("r", "r")
        self.assertEqual(state.memory.count, PRELUDE)

    def test_real_mode_invents_nothing(self):
        state = State(sample=blank_sample(), source="real", screen="memory")
        state.key("r", "r")
        text = frame(state).text()
        self.assertIn("Waiting for the first reading", text)
        for word in ("invented", "GiB", "%"):
            self.assertNotIn(word, text)

    def test_arrows_clicks_and_filter(self):
        state = state_of(story_memory(60))
        frame(state)
        for _ in range(5):
            state.key("down")
        frame(state)
        picked = state.memory.picked
        self.assertEqual(picked, state.memory.apps[5].name)
        # A filter that leaves one other app must not steal the pick.
        state.filter = "WEATHER"
        frame(state)
        frame(state)
        self.assertEqual(state.memory.picked, picked)
        state.filter = ""
        screen = frame(state)
        x, y = screen.find("teatimer")
        region = next(r for r in reversed(screen.regions) if r.rect.contains(x, y))
        region.on_click(x - region.rect.x, y - region.rect.y, "left")
        frame(state)
        self.assertEqual(state.memory.picked, "teatimer")
        state.filter = "zzz"
        self.assertIn("No app has that in its name", frame(state).text())

    def test_every_theme_size_and_border_mode(self):
        for theme in THEMES:
            for width, height in ((2, 2), (10, 4), (40, 12), (80, 16), (100, 24)):
                for memory in (Memory(), story_memory(1), story_memory(112)):
                    for collapse in (False, True):
                        state = state_of(memory)
                        state.collapse = collapse
                        frame(state, width, height, theme)

    def test_the_story_has_everything_in_it(self):
        memory = story_memory(NIGHT * 2)
        self.assertLessEqual({"up", "down", "gone", "tight", "full", "calm"}, {line.kind for line in memory.log})


class AppReadings(unittest.TestCase):
    def test_500_database_workers_are_not_500_databases(self):
        status = ("Name:\tpostgres\nVmRSS:\t 8024000 kB\nRssAnon:\t 4000 kB\n"
                  "RssFile:\t 20000 kB\nRssShmem:\t 8000000 kB\n")
        worker = apps.parse_status(status, "postgres: worker\0")
        self.assertEqual(apps.group_apps([worker] * 500), [dict(
            name="postgres", kib=500 * 4000 + 20_000 + 8_000_000, processes=500, resident=500 * 8_024_000)])

    def test_kernel_threads_and_old_kernels(self):
        self.assertIsNone(apps.parse_status("Name:\tkworker/0:1\nState:\tI (idle)\n", ""))
        self.assertEqual(apps.parse_status("Name:\tvim\nVmRSS:\t 900 kB\n", "vim\0"), ("vim", 900, 0, 0))

    def test_linux_names(self):
        for comm, cmdline, name in (
            ("chrome", "/opt/google/chrome/chrome --type=renderer --foo", "chrome"),
            ("postgres", "postgres: checkpointer ", "postgres"),
            ("zsh", "-zsh\0", "zsh"),
            ("slack", "/proc/self/exe\0--type=utility\0", "slack"),
            ("Web Content", "Web\0", "Web Content"),
            ("bash", "", "bash"),
            ("next-server (v1", "next-server (v16.2.0)\0", "next-server"),
        ):
            self.assertEqual(apps.linux_name(comm, cmdline), name)

    def test_mac(self):
        chrome = "/Applications/Google Chrome.app/Contents/"
        helper = chrome + "Frameworks/X.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper --type=gpu"
        self.assertEqual(apps.bundle_name(helper), "Google Chrome")
        self.assertIsNone(apps.bundle_name("/usr/bin/open /Applications/Foo.app/Contents/x"))
        text = ("  PID    RSS ARGS\n  501  20480 /Applications/Notes.app/Contents/MacOS/Notes\n"
                "  502  10240 /Applications/Notes.app/Contents/PlugIns/Share.appex/Contents/MacOS/Share\n"
                "  503   4096 /usr/libexec/trustd --agent\n  504      0 (gone)\n")
        names = apps.parse_mac_names("  PID UCOMM\n  503 trustd\n")
        found = apps.group_apps(apps.parse_mac_processes(text, names))
        self.assertEqual([(a["name"], a["kib"], a["processes"]) for a in found],
                         [("Notes", 30_720, 2), ("trustd", 4096, 1)])
        self.assertIsNone(apps.mac_used(100, ""))
        self.assertEqual(apps.mac_used(81_920, "(page size of 4096 bytes)\nPages free: 2.\nPages inactive: 3.\n"), 61_440)

    def test_no_processes_is_no_reading(self):
        self.assertIsNone(apps.take_reading([], 1024, 10))
        self.assertIsNone(apps.take_reading([apps.ProcessMemory("a", 1)], 0, 0))

    @unittest.skipUnless(Path("/proc/self/status").exists(), "needs procfs")
    def test_this_very_process_is_in_the_list(self):
        mine = apps.parse_status(Path("/proc/self/status").read_text(), Path("/proc/self/cmdline").read_text())
        self.assertIn(mine.name, [p.name for p in apps.linux_processes()])


if __name__ == "__main__":
    unittest.main()
