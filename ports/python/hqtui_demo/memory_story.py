"""The invented machine behind ``--sim``: the night shift at a small observatory.

``stacker`` adds up photographs until there is hardly any memory left, just as
``aurora`` opens. It saves its work and lets go. Then ``moonphase`` leaks,
slowly enough to miss, until it dies, and ``archiver`` tidies up at dawn.
"""
from __future__ import annotations

from .memory import Memory, observe

# Readings in one night; after the last it is dusk again.
NIGHT = 240
# Readings already taken when the curtain goes up, so the picture is not blank.
PRELUDE = 40
# A still has no future, so it is taken where the story is at its worst.
CLIMAX = 112
# How often the demo plays a reading. Each covers two seconds, so the night
# passes four times too fast.
PLAY_SECONDS = 0.5
STEP_MS = 2000
# 22:15, when it gets properly dark.
DUSK_MS = 80_100_000
TOTAL_MIB = 32_768
# The kernel and everything else that is not an app.
SYSTEM_MIB = 2_300

# Name, processes, the MiB each extra process shares with the first (which must
# not be counted again), and (step, MiB) pairs. The size runs straight from one
# pair to the next; outside them the app is not running.
CAST = (
    ("stacker", 9, 40, ((0, 1300), (40, 1300), (104, 11400), (116, 11900), (126, 3000), (160, 1400), (239, 1300))),
    ("skycam", 1, 0, ((0, 2900), (239, 2900))),
    ("starmap", 3, 210, ((0, 2600), (239, 2600))),
    ("moonphase", 17, 90, ((0, 2400), (60, 2600), (140, 3900), (184, 6200))),
    ("moonphase", 4, 90, ((192, 700), (214, 2400), (239, 2400))),
    ("logbook", 48, 900, ((0, 2200), (239, 2200))),
    ("aurora", 4, 120, ((82, 700), (90, 4300), (150, 4200), (205, 3600))),
    ("archiver", 2, 10, ((196, 200), (212, 2700), (232, 1500))),
    ("nightradio", 1, 0, ((0, 480), (239, 480))),
    ("domekeeper", 1, 0, ((0, 340), (239, 340))),
    ("weathervane", 2, 12, ((0, 210), (239, 210))),
    ("shell", 6, 4, ((0, 120), (239, 120))),
    ("teatimer", 1, 0, ((0, 64), (239, 64))),
)


def scripted(script, step: int) -> int | None:
    """The size of a part at a step, in MiB, or None when it is not running."""
    for (start, before), (end, after) in zip(script, script[1:]):
        if start <= step <= end:
            # int() cuts towards zero, as the reference does; // would not.
            return before + int((after - before) * (step - start) / (end - start))
    return None


def wobble(mib: int, step: int, part: int) -> int:
    """Up to one percent, because nothing real sits perfectly still."""
    return mib * (step * (5 + 2 * part) % 9) // 800


def play(part: int, step: int) -> dict | None:
    name, processes, shared, script = CAST[part]
    base = scripted(script, step)
    if base is None:
        return None
    # The camera fills a buffer and empties it, over and over.
    buffer = step % 24 * 20 if name == "skycam" else 0
    mib = base + buffer + wobble(base, step, part)
    return dict(name=name, kib=mib * 1024, processes=processes,
                resident=(mib + shared * (processes - 1)) * 1024)


def story_reading(step: int) -> dict:
    """Reading number ``step`` of the story, which loops forever."""
    apps = [app for part in range(len(CAST)) if (app := play(part, step % NIGHT))]
    held = sum(app["kib"] for app in apps)
    return dict(at=DUSK_MS + step * STEP_MS, zone=0, totalKib=TOTAL_MIB * 1024,
                usedKib=held + SYSTEM_MIB * 1024, apps=apps)


def story_memory(steps: int) -> Memory:
    """The story from the beginning: ``steps`` readings already in."""
    memory = Memory()
    for step in range(steps):
        observe(memory, story_reading(step))
    return memory
