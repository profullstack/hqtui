# Derived from ram, https://github.com/cesarferreira/ram
# Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
"""Which app is eating the memory, and which is growing right now.

Derived from ram by Cesar Ferreira (MIT),
https://github.com/cesarferreira/ram. This is the model alone: it draws nothing
and has no clock, so a recorded trace gives the same frame as the TypeScript
reference in apps/demo/src/memory.ts.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass

GIB = 1024**3
HIGH, CRIT = .85, .95
# Seconds the delta column and the sparklines look back, and the chart.
TREND_SPAN, CHART_SPAN = 4, 20
# Growth over TREND_SPAN that counts as an event.
HOT = .5 * GIB
# The screen is drawn this far behind the newest sample, so there is always one
# on either side to interpolate between and the bars glide rather than step.
LAG = 1
KEEP, MAX_EVENTS = 30, 100
SYSTEM = "system"
BUNDLE = re.compile(r"^/(?:(?! -| /).)*?([^/]+)\.app/Contents/")


def load_of(ratio: float) -> str:
    return "crit" if ratio >= CRIT else "high" if ratio >= HIGH else "nominal"


def app_name(name: str, command: str) -> str:
    """The app a process belongs to: its macOS bundle, or the name it goes by."""
    # Only the executable counts. A bundle named in an argument is a file being
    # opened, not the app opening it.
    bundle = BUNDLE.match(command)
    app = bundle.group(1) if bundle else name
    app = re.sub(r"-MainThread$", "", re.sub(r" \(.*$", "", re.sub(r":$", "", re.sub(r"^-", "", app))))
    return app or name or "-"


def best_name(comm: str, command: str) -> str:
    """The kernel cuts names at 15 bytes and argv splits at spaces: take the fuller."""
    argv = command.split()[0] if command.split() else ""
    argv = argv if argv.startswith("[") else argv.rsplit("/", 1)[-1] or argv
    if not argv or not comm: return comm or argv
    return comm if len(comm) > len(argv) and comm.startswith(argv) else argv


def by_size(app: dict) -> tuple:
    return (-app["bytes"], app["name"])


def group_apps(processes) -> list[dict]:
    """Processes as apps, from (name, command, rss, shared) tuples.

    What an app's processes share is counted once, not once each. Resident size
    alone has every postgres backend holding all of shared_buffers.
    """
    apps: dict[str, dict] = {}
    shared_by: dict[str, int] = {}
    for name, command, rss, shared in processes:
        if rss <= 0: continue
        key = app_name(name, command)
        app = apps.setdefault(key, dict(name=key, bytes=0, processes=0, largest=0))
        app["bytes"] += max(0, rss - shared)
        app["processes"] += 1
        app["largest"] = max(app["largest"], rss)
        shared_by[key] = max(shared_by.get(key, 0), min(shared, rss))
    for key, app in apps.items(): app["bytes"] += shared_by[key]
    return sorted(apps.values(), key=by_size)


@dataclass
class Event:
    born: float
    clock: str
    kind: str
    text: str


@dataclass
class Row:
    name: str
    bytes: float
    processes: int
    largest: float
    # Grown or shrunk over TREND_SPAN.
    delta: float
    # Order first seen in, so an app keeps its color when its rank changes.
    color: int
    # "system": in use, but held by no process.
    group: bool


class Tracker:
    def __init__(self):
        self.total = 0
        self.events: list[Event] = []
        # (time, used, {name: app})
        self.samples: list[tuple[float, float, dict[str, dict]]] = []
        self.colors: dict[str, int] = {}
        # Apps in the middle of a move: [event, largest amount so far].
        self.moves: dict[str, list] = {}
        self.load: str | None = None

    def record(self, time: float, snapshot: dict, clock: str) -> None:
        self.total = snapshot["total"]
        apps, held = {}, 0
        for app in sorted(snapshot["apps"], key=by_size):
            apps[app["name"]] = dict(app)
            held += app["bytes"]
            self.colors.setdefault(app["name"], len(self.colors))
        # Apps can still add up to more than is in use; then nothing is left.
        apps[SYSTEM] = dict(name=SYSTEM, bytes=max(0, snapshot["used"] - held), processes=0, largest=0)
        self.samples.append((time, snapshot["used"], apps))
        while len(self.samples) > 2 and self.samples[1][0] < time - KEEP: self.samples.pop(0)
        self._watch(time, clock)

    def _at(self, time: float, read) -> float:
        s = self.samples
        if not s: return 0
        if time <= s[0][0]: return read(s[0])
        for i in range(len(s) - 1, -1, -1):
            if s[i][0] > time: continue
            start = read(s[i])
            if i + 1 == len(s): return start
            return start + (read(s[i + 1]) - start) * ((time - s[i][0]) / max(.001, s[i + 1][0] - s[i][0]))
        return read(s[0])

    def used(self, time: float) -> float:
        return self._at(time, lambda s: s[1])

    def _field(self, name: str, key: str, time: float) -> float:
        return self._at(time, lambda s: s[2][name][key] if name in s[2] else 0)

    def bytes(self, name: str, time: float) -> float:
        return self._field(name, "bytes", time)

    def delta(self, name: str, time: float) -> float:
        return self.bytes(name, time) - self.bytes(name, time - TREND_SPAN)

    def rows(self, time: float) -> list[Row]:
        """Every app, largest first, then "system"."""
        if not self.samples: return []
        rows = [Row(name, self.bytes(name, time), app["processes"], self._field(name, "largest", time),
                    self.delta(name, time), self.colors.get(name, 0), name == SYSTEM)
                for name, app in self.samples[-1][2].items()]
        return sorted(rows, key=lambda r: (r.group, -r.bytes, r.name))

    def _watch(self, time: float, clock: str) -> None:
        """Log an app once per move past HOT, and every change of load."""
        last = self.samples[-1]
        # An app that just quit is not in the newest sample, and quitting is the
        # biggest drop there is.
        names = set(last[2])
        for s in self.samples:
            if s[0] >= time - TREND_SPAN: names.update(s[2])
        names.discard(SYSTEM)
        for name in sorted(names):
            delta = self.delta(name, time)
            move = self.moves.get(name)
            if move is None:
                if abs(delta) <= HOT: continue
                event = Event(time, clock, "up" if delta > 0 else "down", moved(name, delta))
                self.moves[name] = [event, delta]
                self._push(event)
            elif (delta > 0) == (move[1] > 0) and abs(delta) > abs(move[1]):
                move[1] = delta
                move[0].text = moved(name, delta)
        for name in list(self.moves):
            if abs(self.delta(name, time)) < HOT * .4: del self.moves[name]
        load = load_of(last[1] / max(1, self.total))
        if self.load is not None and load != self.load:
            self._push(Event(time, clock, load, f"● load {self.load} → {load}"))
        self.load = load

    def _push(self, event: Event) -> None:
        self.events.append(event)
        del self.events[:-MAX_EVENTS]


def moved(name: str, delta: float) -> str:
    return f'{"▲" if delta > 0 else "▼"} {name} {signed_gib(delta)} GiB'


def signed_gib(value: float) -> str:
    return f'{"-" if value < 0 else "+"}{abs(value) / GIB:.1f}'


# (name, GiB, GiB in the largest process, processes, ((at, seconds, GiB), ...))
SCENARIO = (
    ("chrome", 3.4, .7, 24, ((5, 1.4, 2.3), (26, 1.1, -2.3))),
    ("docker", 2.0, 1.4, 9, ()),
    ("code", 1.9, .7, 17, ()),
    ("postgres", 1.4, .5, 12, ()),
    ("rust-analyzer", .9, .9, 1, ()),
    ("slack", .7, .3, 6, ()),
    ("figma", .6, .4, 5, ()),
    ("claude", .6, .3, 7, ()),
    ("node", .5, .2, 4, ((16, 2.2, .9), (34, 1.6, -.9))),
    ("redis-server", .4, .4, 1, ()),
    ("spotify", .3, .2, 4, ()),
)
SCENARIO_SECONDS = 45


def ease(p: float) -> float:
    return 4 * p**3 if p < .5 else 1 - (-2 * p + 2)**3 / 2


def scenario(seconds: float) -> dict:
    """A scripted 18 GiB machine, for --sim: chrome balloons, then node does."""
    t = seconds % SCENARIO_SECONDS
    apps = []
    for i, (name, base, largest, processes, spikes) in enumerate(SCENARIO):
        grown = 0
        for at, length, amount in spikes: grown += amount * ease(max(0, min(1, (t - at) / length)))
        wobble = base * .008 * math.sin(seconds * 1.3 + i * 1.37)
        apps.append(dict(name=name, bytes=math.floor((base + grown + wobble) * GIB + .5), processes=processes,
                         largest=math.floor((largest + grown) * GIB + .5)))
    return dict(total=18 * GIB, used=sum(a["bytes"] for a in apps) + 1.5 * GIB, apps=apps)


def scenario_tracker(seconds: float) -> Tracker:
    """A tracker already this far into the script, for stills."""
    tracker = Tracker()
    for i in range(int(seconds * 2) + 1): tracker.record(i / 2, scenario(i / 2), f"12:00:{i // 2 % 60:02d}")
    return tracker
