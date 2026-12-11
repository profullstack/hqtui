"""What the memory screen knows: readings go in, rows, sentences and log lines come out.

There is no clock and no randomness in here, and every quantity is a whole
number of KiB or milliseconds, so one recorded trace gives the same answers as
the TypeScript reference.

A reading is the machine at one moment: ``at`` (ms since the epoch), ``zone``
(minutes east of UTC), ``totalKib``, ``usedKib`` and ``apps``. Each app is a
``name``, the ``kib`` it holds with shared pages counted once, its number of
``processes`` and its ``resident`` size, with shared pages counted every time.
"""
from __future__ import annotations

from dataclasses import dataclass, field

# How far back "growing" looks.
WINDOW_MS = 60_000
# Filling up further off than this is not worth a worry yet.
SOON_MS = 900_000
# A swing is over once it has gone this long without getting anywhere.
QUIET_MS = 20_000
# Readings kept, which is also the widest the history picture gets.
KEPT = 240
LOG_KEPT = 200
SLOTS = 6
# An app keeps its color until it falls out of the biggest eight...
SLOT_KEEPERS = 8
# ...or one of the biggest five needs it.
SLOT_TAKERS = 5
# Per mille of the machine at which it fills up, gets tight, and is nearly full.
LEVELS = (700, 850, 940)
# A level is only left this far below where it began, so it cannot flicker.
SLACK = 30
LEVEL_WORDS = ("roomy", "filling up", "tight", "nearly full")
GIB = 1_048_576


@dataclass
class LogLine:
    at: int
    zone: int
    kind: str
    """up, down, gone, tight, full or calm."""
    text: str


@dataclass
class Swing:
    """One app moving a lot in one direction, which is one log line however long it lasts."""

    direction: int
    start: int
    start_at: int
    best: int
    mark: int
    """The size at which it last made real progress."""
    mark_at: int
    line: LogLine


@dataclass
class App:
    name: str
    kib: int
    opened: bool
    """It was not there when watching began, so all of it is growth."""
    low: int
    """The extremes since it last settled, which a swing is measured from."""
    low_at: int
    high: int
    high_at: int
    most: int
    """The extremes since it was first seen."""
    least: int
    processes: int = 0
    resident: int = 0
    trail: list[int] = field(default_factory=list)
    """Recent sizes, oldest first. The last belongs to the newest reading."""
    change: int = 0
    """Change over the last minute, or since it was first seen."""
    swing: Swing | None = None


@dataclass
class Stratum:
    """One column of the history picture."""

    used: int
    total: int
    bands: list[int]
    """The size of the app in each color slot, zero for an empty slot."""
    owners: list[str]
    """Whose colors they were then. A color can pass to another app later."""


@dataclass
class Memory:
    zone: int = 0
    total: int = 0
    used: int = 0
    times: list[int] = field(default_factory=list)
    """When each recent reading was taken, oldest first."""
    count: int = 0
    """How many readings there have been in all."""
    apps: list[App] = field(default_factory=list)
    """Biggest first."""
    strata: list[Stratum] = field(default_factory=list)
    slots: list[str] = field(default_factory=lambda: [""] * SLOTS)
    """Which app owns each color, "" for none."""
    level: int = 0
    log: list[LogLine] = field(default_factory=list)
    picked: str = ""
    """The app the user chose, by name, so it survives reordering."""
    listed: list[str] = field(default_factory=list)
    """The names on screen and the row that was lit, as of the last frame."""
    lit: int = 0


def observe(memory: Memory, reading: dict) -> None:
    """Put one reading in. The same reading twice, or an empty one, changes nothing."""
    if reading["totalKib"] <= 0 or not reading["apps"]:
        return
    if memory.count > 0 and reading["at"] == memory.times[-1]:
        return
    memory.zone = reading["zone"]
    memory.total = reading["totalKib"]
    memory.used = reading["usedKib"]
    memory.count += 1
    keep(memory.times, reading["at"], KEPT)
    observe_apps(memory, reading)
    assign_slots(memory)
    keep(memory.strata, stratum(memory), KEPT)
    observe_level(memory)


def keep(items: list, item, limit: int) -> None:
    items.append(item)
    if len(items) > limit:
        del items[0]


def big_step(memory: Memory) -> int:
    """How much change counts as "a lot" here: a fortieth of the machine, within reason."""
    return max(65_536, min(1_048_576, memory.total // 40))


def observe_apps(memory: Memory, reading: dict) -> None:
    at = reading["at"]
    before = {app.name: app for app in memory.apps}
    now = []
    for entry in reading["apps"]:
        app = before.pop(entry["name"], None) or new_app(entry, at, memory.count > 1)
        update_app(memory, app, entry, at)
        now.append(app)
    # Whatever is left was there last time and is not now.
    for app in before.values():
        if app.kib >= big_step(memory):
            say(memory, "gone", f"{app.name} quit holding {size(app.kib)}")
    # Python orders strings by code point, which is the order every port uses.
    memory.apps = sorted(now, key=lambda app: (-app.kib, app.name))


def new_app(entry: dict, at: int, opened: bool) -> App:
    kib = entry["kib"]
    start = 0 if opened else kib
    return App(name=entry["name"], kib=kib, opened=opened, low=start, low_at=at,
               high=start, high_at=at, most=kib, least=kib)


def update_app(memory: Memory, app: App, entry: dict, at: int) -> None:
    app.kib = entry["kib"]
    app.processes = entry["processes"]
    app.resident = entry["resident"]
    app.most = max(app.most, app.kib)
    app.least = min(app.least, app.kib)
    keep(app.trail, app.kib, KEPT)
    app.change = change_of(memory, app)
    follow_swing(memory, app, at)


def change_of(memory: Memory, app: App) -> int:
    """Size now, less size a minute ago, or less the oldest size known."""
    base = minute_ago(memory, len(app.trail))
    if base >= 0:
        return app.kib - app.trail[base]
    return app.kib if app.opened else app.kib - app.trail[0]


def minute_ago(memory: Memory, length: int) -> int:
    """In a list of ``length`` recent values, the index of the one a minute old, or -1."""
    shift = len(memory.times) - length
    for i in range(length - 1, -1, -1):
        if memory.times[-1] - memory.times[i + shift] >= WINDOW_MS:
            return i
    return -1


def lately(memory: Memory) -> str:
    """The words "the last minute", or however much of one there has been."""
    watched = watched_ms(memory)
    return "the last minute" if watched >= WINDOW_MS else f"the last {span(watched)}"


# ---------------------------------------------------------------- happenings

def say(memory: Memory, kind: str, text: str) -> LogLine:
    line = LogLine(memory.times[-1], memory.zone, kind, text)
    keep(memory.log, line, LOG_KEPT)
    return line


def follow_swing(memory: Memory, app: App, at: int) -> None:
    if app.swing:
        continue_swing(memory, app, app.swing, at)
    if app.swing:
        return
    if app.kib < app.low:
        app.low, app.low_at = app.kib, at
    if app.kib > app.high:
        app.high, app.high_at = app.kib, at
    step = big_step(memory)
    if app.kib - app.low >= step:
        start_swing(memory, app, 1, app.low, app.low_at, at)
    elif app.high - app.kib >= step:
        start_swing(memory, app, -1, app.high, app.high_at, at)


def start_swing(memory: Memory, app: App, direction: int, start: int, start_at: int, at: int) -> None:
    line = say(memory, "up" if direction > 0 else "down", "")
    app.swing = Swing(direction, start, start_at, app.kib, app.kib, at, line)
    line.text = swing_text(app.name, app.swing, at)


def continue_swing(memory: Memory, app: App, swing: Swing, at: int) -> None:
    step = big_step(memory)
    ahead = (app.kib - swing.best) * swing.direction
    if ahead > 0:
        swing.best = app.kib
        swing.line.text = swing_text(app.name, swing, at)
    if (app.kib - swing.mark) * swing.direction >= step // 8:
        swing.mark = app.kib
        swing.mark_at = at
    # Turning round starts again from the far end; running out of steam, from here.
    if -ahead >= step:
        settle(app, swing.best, at)
    elif at - swing.mark_at >= QUIET_MS:
        settle(app, app.kib, at)


def settle(app: App, start: int, at: int) -> None:
    app.swing = None
    app.low = app.high = start
    app.low_at = app.high_at = at


def swing_text(name: str, swing: Swing, at: int) -> str:
    now = size(swing.best)
    if swing.start == 0:
        return f"{name} opened, now {now}"
    moved = size(abs(swing.best - swing.start))
    verb = "grew" if swing.direction > 0 else "gave back"
    return f"{name} {verb} {moved} in {span(at - swing.start_at)}, now {now}"


def reached(memory: Memory, slack: int) -> int:
    mille = memory.used * 1000 // memory.total
    return sum(mille >= start - slack for start in LEVELS)


def observe_level(memory: Memory) -> None:
    was = memory.level
    now = max(reached(memory, 0), min(was, reached(memory, SLACK)))
    memory.level = now
    used = f"{used_percent(memory)}% used"
    if now > was and now >= 2:
        say(memory, "full" if now == 3 else "tight", f"Memory is {LEVEL_WORDS[now]}, {used}")
    elif now < was and now == 2:
        say(memory, "tight", f"Memory is easing, {used}")
    elif now < 2 <= was:
        say(memory, "calm", f"Memory has recovered, {used}")


# -------------------------------------------------------------------- colors

def assign_slots(memory: Memory) -> None:
    keepers = [app.name for app in memory.apps[:SLOT_KEEPERS]]
    # A new list every time: the strata hold on to the old ones.
    slots = [name if name in keepers else "" for name in memory.slots]
    for rank, name in enumerate(keepers[:SLOTS]):
        if name in slots:
            continue
        if "" in slots:
            slots[slots.index("")] = name
        elif rank < SLOT_TAKERS:
            smallest = max(range(len(slots)), key=lambda i: keepers.index(slots[i]))
            slots[smallest] = name
    memory.slots = slots


def stratum(memory: Memory) -> Stratum:
    sizes = {app.name: app.kib for app in memory.apps}
    return Stratum(memory.used, memory.total, [sizes.get(name, 0) for name in memory.slots], memory.slots)


# ------------------------------------------------------------- what to show

def matching(memory: Memory, text: str) -> list[App]:
    """The apps whose name contains the filter, biggest first."""
    wanted = text.lower()
    return [app for app in memory.apps if wanted in app.name.lower()]


def heading(app: App) -> int:
    """1 growing, -1 shrinking, 0 steady: small wobbles are not news."""
    floor = max(16_384, min(131_072, app.kib // 20))
    if app.change >= floor:
        return 1
    return -1 if app.change <= -floor else 0


def watched_ms(memory: Memory) -> int:
    """How long the change column covers: a minute, or less at the start."""
    if not memory.times:
        return 0
    return min(WINDOW_MS, max(0, memory.times[-1] - memory.times[0]))


def follow_pick(memory: Memory, rows: list[App], cursor: int) -> int:
    """Work out which row is lit.

    If the arrows or a click moved the cursor since the last frame, it moved
    over the list as it was then, so that is the list that says which app was
    meant. Otherwise the cursor follows the app.
    """
    if cursor != memory.lit and 0 <= cursor < len(memory.listed):
        memory.picked = memory.listed[cursor]
    names = [app.name for app in rows]
    if memory.picked in names:
        row = names.index(memory.picked)
    else:
        row = max(0, min(memory.lit, len(rows) - 1))
        # Filtered out is not forgotten; only an app that has quit loses its place.
        alive = any(app.name == memory.picked for app in memory.apps)
        if not alive and row < len(rows):
            memory.picked = names[row]
    memory.listed = names
    memory.lit = row
    return row


def mover(memory: Memory, direction: int) -> App | None:
    """The app moving the most in one direction, if any is."""
    found = None
    for app in memory.apps:
        if heading(app) == direction and (found is None or app.change * direction > found.change * direction):
            found = app
    return found


def headline(memory: Memory) -> tuple[str, int]:
    """Which app is using the memory, and is it growing? A sentence, and its mood."""
    if not memory.apps:
        return "Waiting for the first reading.", 0
    top = memory.apps[0]
    when = f"in {lately(memory)}"
    grower = mover(memory, 1)
    if grower:
        lead = "is the biggest and still growing" if grower is top else "is growing"
        return f"{grower.name} {lead}: up {size(grower.change)} {when}.", 1
    biggest = f"{top.name} is the biggest at {size(top.kib)}."
    shrinker = mover(memory, -1)
    if shrinker:
        return f"{biggest} {shrinker.name} gave back {size(-shrinker.change)} {when}.", -1
    return f"{biggest} Nothing is growing.", 0


def outlook(memory: Memory) -> str:
    """When the machine would fill if it carried on like this, or "" if it would not soon."""
    base = minute_ago(memory, len(memory.strata))
    if base < 0:
        return ""
    rise = memory.used - memory.strata[base].used
    if rise < memory.total // 100:
        return ""
    elapsed = memory.times[-1] - memory.times[base]
    left = (memory.total - memory.used) * elapsed // rise
    if left > SOON_MS:
        return ""
    # Nobody can say to the second, until it is seconds.
    about = left if left < 60_000 else left // 60_000 * 60_000
    return f"full in about {span(about)} at this pace"


def used_percent(memory: Memory) -> int:
    return percent_of(memory.used, memory.total)


def percent_of(part: int, whole: int) -> int:
    """A whole percentage, rounded half up."""
    return (part * 200 + whole) // (whole * 2) if whole > 0 else 0


# -------------------------------------------------------------------- words

def size(kib: int) -> str:
    """KiB as people say it: "512 KiB", "312 MiB", "2.1 GiB"."""
    if kib < 1024:
        return f"{kib} KiB"
    mib = (kib + 512) // 1024
    if mib < 1024:
        return f"{mib} MiB"
    gib = tenths(kib, GIB)
    return f"{decimal(gib)} GiB" if gib < 10_240 else f"{decimal(tenths(kib, GIB * 1024))} TiB"


def tenths(kib: int, unit: int) -> int:
    """``kib`` in tenths of a unit, rounded half up."""
    return (kib * 10 + unit // 2) // unit


def decimal(value: int) -> str:
    return f"{value // 10}.{value % 10}"


def span(ms: int) -> str:
    """Milliseconds as "40s", "4m", "4m 5s" or "2h 3m"."""
    seconds = max(0, ms // 1000)
    if seconds < 60:
        return f"{seconds}s"
    minutes = seconds // 60
    if minutes >= 60:
        return f"{minutes // 60}h {minutes % 60}m"
    return f"{minutes}m" if seconds % 60 == 0 else f"{minutes}m {seconds % 60}s"


def time_of_day(at: int, zone: int) -> str:
    """A moment as local "hh:mm:ss"."""
    seconds = (at + zone * 60_000) // 1000 % 86_400
    return f"{seconds // 3600:02}:{seconds // 60 % 60:02}:{seconds % 60:02}"
