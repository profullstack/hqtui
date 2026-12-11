"""The memory screen: which app is using the memory, and is it growing?"""
from __future__ import annotations

import hqtui.widgets as w
from hqtui import Layout, Panel, ScrollHandlers
from hqtui.buffer import Attrs, Style
from hqtui.surface import TextOptions
from hqtui.ui import HitRegion

from .dashboard import overlay
from .memory import (LEVELS, LEVEL_WORDS, big_step, follow_pick, heading, headline, matching,
                     outlook, percent_of, size, span, time_of_day, used_percent, watched_ms)
from .model import Pane

# Eighths of a cell, for bars that grow to the right and for ones that grow up.
RIGHTWARD = ("", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█")
UPWARD = (" ", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█")
SHARE_WIDTH = 10
LEAN_REACH = 5
SPARK_WIDTH = 16
# Readings to one column of a spark.
SPARK_STRIDE = 4


def memory(ui, s) -> None:
    tall = ui.height >= 24
    # Settled before anything is drawn, because every panel shows which app it is.
    rows = matching(s.memory, s.filter)
    cursor = pane_of(s, "memory.apps", len(rows))
    cursor.selected = follow_pick(s.memory, rows, cursor.selected)
    machine_panel(ui, s, tall)
    if tall and ui.width >= 100:
        wide_body(ui, s)
    else:
        small_body(ui, s, tall)


def pane_of(s, name: str, total: int, log: bool = False) -> Pane:
    """``State.pane`` without its clamp.

    A list that got shorter must not move the cursor, or it would look as
    though the user had picked another app.
    """
    pane = s.panes.setdefault(name, Pane(log=log))
    pane.total = total
    s.focused.setdefault(s.screen, name)
    return pane


def wide_body(ui, s) -> None:
    """History and the picked app above, the list and the log below."""
    gap = s.panel_gap()
    upper = max(10, (ui.height - 6) * 2 // 5)
    log_width = max(44, min(60, ui.width * 2 // 5))

    def above(row):
        layers_panel(row, s)
        picked_panel(row, s, 38)

    def below(row):
        apps_panel(row, s)
        log_panel(row, s, log_width)

    ui.row(Layout(size=upper, gap=gap, bordered=True), above)
    ui.row(Layout(size="1fr", gap=gap, bordered=True), below)


def small_body(ui, s, tall: bool) -> None:
    """Two columns: what there is on the left, what has been happening on the right."""
    right_width = ui.width * 2 // 5
    upper = max(5, (ui.height - 5) // 2)

    def left(column):
        apps_panel(column, s)
        if tall:
            picked_panel(column, s, 9)

    def right(column):
        layers_panel(column, s, upper)
        log_panel(column, s)

    def both(row):
        row.column(Layout(size="1fr", bordered=True), left)
        row.column(Layout(size=right_width, bordered=True), right)

    ui.row(Layout(size="1fr", gap=s.panel_gap(), bordered=True), both)


# -------------------------------------------------------------------- colors

def level_color(theme, level: int):
    return (theme.success, theme.accent, theme.warning, theme.danger)[level]


def change_color(theme, memory, app):
    """Growing is the thing to worry about, so it is the warm color."""
    way = heading(app)
    if way > 0:
        return theme.danger if app.change >= big_step(memory) else theme.warning
    return theme.success if way < 0 else theme.muted


def app_color(theme, memory, name: str):
    """The color an app has everywhere on the screen, or muted when it is too small to have one."""
    if name not in memory.slots:
        return theme.muted
    return theme.graph[memory.slots.index(name) % len(theme.graph)]


def rest_color(theme):
    """Everything that is not one of the colored apps."""
    return theme.background.mix(theme.muted, .45)


# ------------------------------------------------------------------- machine

def machine_panel(ui, s, tall: bool) -> None:
    memory = s.memory
    theme = ui.theme
    ready = memory.count > 0
    color = level_color(theme, memory.level) if ready else theme.muted

    def draw(p):
        text, mood = headline(memory)
        fg = theme.warning if mood > 0 else theme.success if mood < 0 else theme.foreground
        p.text(text, w.TextStyle(fg=fg, bold=True), Layout(size=1))
        p.draw(lambda surface: draw_ribbon(surface, memory), Layout(size=2 if tall else 1))
        p.draw(lambda surface: draw_totals(surface, memory), Layout(size=1))

    ui.panel(Panel(
        title="Memory",
        subtitle=LEVEL_WORDS[memory.level] if ready else "",
        subtitle_color=color,
        border_color=color,
        footer="an invented night at an observatory · r starts it over" if s.simulated else "",
        size=6 if tall else 5,
    ), draw)


def segments(memory, theme) -> list[tuple]:
    """The whole machine, cut up: the colored apps, everything else, and what is free.

    Each is a label, its KiB, its color and the color of its name.
    """
    out = [(app.name, app.kib, app_color(theme, memory, app.name), theme.background)
           for app in memory.apps if app.name in memory.slots]
    held = sum(kib for _, kib, _, _ in out)
    out.append(("the rest", max(0, memory.used - held), rest_color(theme), theme.foreground))
    out.append(("free", max(0, memory.total - memory.used), theme.background, theme.muted))
    return out


def draw_ribbon(surface, memory) -> None:
    if memory.count == 0:
        return
    theme = surface.theme
    parts = segments(memory, theme)
    whole = max(1, sum(part[1] for part in parts))
    before = 0
    for i, (label, kib, bg, fg) in enumerate(parts):
        x = before * surface.width // whole
        before += kib
        width = before * surface.width // whole - x
        if i == len(parts) - 1:
            surface.fill_rect(x, 0, width, surface.height, Style(fg=theme.border, bg=bg), ord("·"))
        else:
            surface.fill_rect(x, 0, width, surface.height, Style(bg=bg))
        # Too narrow for a few letters of the name is better left as plain color.
        if width < 6:
            continue
        surface.text(x + 1, 0, label, TextOptions(fg=fg, bg=bg, attrs=Attrs.BOLD, max_width=width - 2))
        if surface.height > 1:
            surface.text(x + 1, 1, size(kib), TextOptions(fg=fg, bg=bg, attrs=0, max_width=width - 2))


def draw_totals(surface, memory) -> None:
    if memory.count == 0:
        return
    theme = surface.theme
    color = level_color(theme, memory.level)
    x = surface.text(0, 0, f"{used_percent(memory)}% full", TextOptions(fg=color, attrs=Attrs.BOLD))
    x += surface.text(x, 0, f", {LEVEL_WORDS[memory.level]}", TextOptions(fg=color))
    free = size(max(0, memory.total - memory.used))
    x += surface.text(x, 0, f"   {size(memory.used)} used of {size(memory.total)}, {free} free",
                      TextOptions(fg=theme.foreground))
    soon = outlook(memory)
    if soon and x + len(soon) + 3 <= surface.width:
        surface.text(surface.width - len(soon), 0, soon, TextOptions(fg=theme.warning))


# -------------------------------------------------------------------- layers

def layers_panel(ui, s, height="1fr") -> None:
    memory = s.memory

    def draw(surface):
        draw_tight_line(surface)
        draw_layers(surface, memory)

    ui.panel(Panel(
        title="Layers",
        subtitle=memory.picked,
        subtitle_color=app_color(ui.theme, memory, memory.picked),
        border_color=ui.theme.primary,
        size=height,
    ), lambda p: p.draw(draw))


def draw_tight_line(surface) -> None:
    """Where "tight" begins. The layers are drawn over it, so it shows until they reach it."""
    y = surface.height * (1000 - LEVELS[1]) // 1000
    muted = surface.theme.muted
    for x in range(0, surface.width, 3):
        surface.char(x, y, "·", Style(fg=muted))
    surface.text(0, y, f"{LEVEL_WORDS[2]} ", TextOptions(fg=muted))


def layer_colors(memory, theme) -> list:
    """One color for each slot and one for the rest. The picked app stays bright."""
    lit = memory.slots.index(memory.picked) if memory.picked in memory.slots else -1
    colors = []
    for i in range(len(memory.slots)):
        full = theme.graph[i % len(theme.graph)]
        colors.append(full if lit in (-1, i) else theme.background.mix(full, .55))
    return [*colors, rest_color(theme)]


def draw_layers(surface, memory) -> None:
    """Memory over time, like rock strata.

    One column to a reading, newest on the right, and two pixels to a cell. The
    apps keep their place in the pile, so one that grows is a layer that gets
    thicker.
    """
    theme = surface.theme
    colors = layer_colors(memory, theme)
    first = len(memory.strata) - surface.width
    for x in range(max(0, -first), surface.width):
        stratum = memory.strata[first + x]
        tops = layer_tops(stratum, surface.height * 2)
        pixels = [layer_color(memory, stratum, tops, colors, i) for i in range(surface.height * 2)]
        for y in range(surface.height):
            bottom = (surface.height - 1 - y) * 2
            lower, upper = pixels[bottom], pixels[bottom + 1]
            if lower is None:
                continue
            if upper is None:
                surface.char(x, y, "▄", Style(fg=lower, bg=theme.background))
            else:
                surface.char(x, y, "█" if upper == lower else "▀", Style(fg=upper, bg=lower))


def layer_tops(stratum, height: int) -> list[int]:
    """The pixel at which each layer ends, counting up from the floor."""
    filled = min(height, stratum.used * height // stratum.total)
    # Apps can hold file pages the machine counts as free, so they may add up
    # to more than is used.
    whole = max(1, stratum.used, sum(stratum.bands))
    below = 0
    tops = []
    for kib in stratum.bands:
        below += kib
        tops.append(below * filled // whole)
    return [*tops, filled]


def layer_color(memory, stratum, tops: list[int], colors: list, pixel: int):
    """The color of one pixel, or None for the free space above every layer."""
    layer = next((i for i, top in enumerate(tops) if pixel < top), None)
    if layer is None:
        return None
    # A layer whose color has since gone to another app joins the rest, rather
    # than look like that app.
    if layer < len(memory.slots) and memory.slots[layer] not in ("", stratum.owners[layer]):
        return colors[-1]
    return colors[layer]


# ---------------------------------------------------------------------- apps

def apps_panel(ui, s) -> None:
    memory = s.memory
    rows = matching(memory, s.filter)
    running = sum(app.processes for app in rows)

    def draw(p):
        cursor = pane_of(s, "memory.apps", len(rows))
        cursor.offset = window_start(cursor.offset, cursor.selected, p.height - 1, len(rows))
        if not rows:
            p.label("No app has that in its name." if s.filter else "Waiting for the first reading.")
            return
        columns = columns_for(p.width, memory, rows, p.theme)

        def focus():
            if not overlay(s):
                s.focused[s.screen] = "memory.apps"

        def scroll(delta):
            if overlay(s):
                return
            last = max(0, cursor.total - 1)
            cursor.offset = max(0, min(cursor.offset + delta * 3, last))
            cursor.selected = max(cursor.offset, min(cursor.selected, last))

        def select(row):
            if not overlay(s):
                cursor.selected = cursor.offset + row

        p.table(w.TableOptions(
            rows=[w.TableRow([text(app) for _, text, _ in columns],
                             cell_colors=[color(app) if color else None for _, _, color in columns])
                  for app in rows],
            columns=[column for column, _, _ in columns],
            selected=cursor.selected,
            offset=cursor.offset,
            scrollbar=True,
        ), ScrollHandlers(on_scroll=scroll, on_focus=focus, on_select_row=select))

    ui.panel(Panel(
        title="Apps",
        subtitle=f"filter: {s.filter}" if s.filter else f"{len(rows)} apps, {running} processes",
        border_color=ui.theme.accent,
        size="1fr",
    ), draw)


def window_start(offset: int, selected: int, capacity: int, total: int) -> int:
    """The first row on screen: as near to where it was as keeps the selection in view."""
    last = max(0, total - max(1, capacity))
    lowest = max(0, selected - max(1, capacity) + 1)
    return min(last, max(lowest, min(offset, selected)))


def columns_for(width: int, memory, rows, theme) -> list[tuple]:
    """As many columns as there is room for: the column, its text and its color."""
    biggest = rows[0].kib
    furthest = max(1, *(abs(app.change) for app in rows))

    def own(app):
        return app_color(theme, memory, app.name)

    def moved(app):
        return change_color(theme, memory, app)

    columns = [
        ("", 1, "left", lambda app: "█", own),
        ("Procs", 5, "right", lambda app: str(app.processes), lambda app: theme.muted),
        ("Memory", 8, "right", lambda app: size(app.kib), None),
    ]
    if width >= 88:
        columns.append(("", SHARE_WIDTH, "left", lambda app: share_bar(app.kib, biggest), own))
    columns.append((f"in {span(watched_ms(memory))}", 10, "right", change_text, moved))
    if width >= 58:
        columns.append((" less│more ", 11, "left", lambda app: lean_bar(app, furthest), moved))
    if width >= 88:
        columns.append(("Lately", SPARK_WIDTH, "left", lambda app: spark(app, memory.count), own))
    # The name takes whatever the rest leave. Every column has a gap after it,
    # and the scrollbar has the last cell.
    others = sum(column[1] + 1 for column in columns) + 2
    columns.insert(1, ("App", max(4, width - others), "left", lambda app: app.name, None))
    return [(w.TableColumn(title, width=wide, align=align), text, color)
            for title, wide, align, text, color in columns]


def share_bar(kib: int, biggest: int) -> str:
    eighths = kib * SHARE_WIDTH * 8 // max(1, biggest)
    return "█" * (eighths // 8) + RIGHTWARD[eighths % 8]


def change_text(app) -> str:
    way = heading(app)
    if way == 0:
        return "steady"
    return f'{"▲" if way > 0 else "▼"} {size(abs(app.change))}'


def lean_bar(app, furthest: int) -> str:
    """Leans right for growing and left for shrinking, the furthest mover filling its side."""
    way = heading(app)
    bar = "━" * (max(1, abs(app.change) * LEAN_REACH // furthest) if way else 0)
    return f"{bar:>{LEAN_REACH}}│" if way < 0 else " " * LEAN_REACH + "│" + bar


def floor_of(values: list[int], highest: int) -> int:
    """The lowest value worth drawing.

    Never above three quarters of the highest, or an app that is hardly moving
    would look as busy as one that is.
    """
    return min(highest * 3 // 4, *values)


def spark(app, count: int) -> str:
    sampled = sample_trail(app.trail, count)
    highest = max(1, *sampled)
    lowest = floor_of(sampled, highest)
    return "".join(UPWARD[1 + (kib - lowest) * 7 // (highest - lowest)] for kib in sampled).rjust(SPARK_WIDTH)


def sample_trail(trail: list[int], count: int) -> list[int]:
    """The last value of each run of four readings.

    Runs are counted from the very first reading, so a column does not change
    once it is drawn.
    """
    out = []
    last = (count - 1) // SPARK_STRIDE
    for i, kib in enumerate(trail):
        number = count - len(trail) + i
        if number // SPARK_STRIDE <= last - SPARK_WIDTH:
            continue
        if i == len(trail) - 1 or number % SPARK_STRIDE == SPARK_STRIDE - 1:
            out.append(kib)
    return out


# -------------------------------------------------------------------- picked

def picked_panel(ui, s, extent: int) -> None:
    memory = s.memory
    theme = ui.theme
    app = next((one for one in memory.apps if one.name == memory.picked), None)
    color = app_color(theme, memory, memory.picked)

    def draw(p):
        if app is None:
            return
        p.key_values(w.KeyValueOptions(rows=facts(memory, app, theme), spread=True))
        p.draw(lambda surface: draw_hills(surface, app.trail, color))

    ui.panel(Panel(
        title=app.name if app else "No app picked",
        title_color=color if app else theme.muted,
        subtitle=("shrinking", "steady", "growing")[heading(app) + 1] if app else "",
        subtitle_color=change_color(theme, memory, app) if app else theme.muted,
        border_color=theme.secondary,
        size=extent,
    ), draw)


def facts(memory, app, theme) -> list:
    rows = [
        w.KeyValueRow("Memory", f"{size(app.kib)}, {percent_of(app.kib, memory.total)}% of it all", theme.foreground),
        w.KeyValueRow(f"In {span(watched_ms(memory))}", change_text(app), change_color(theme, memory, app)),
        w.KeyValueRow("Range", f"{size(app.least)} to {size(app.most)}", theme.foreground),
        w.KeyValueRow("Processes", str(app.processes), theme.foreground),
    ]
    twice = app.resident - app.kib
    if twice >= 1024:
        rows.append(w.KeyValueRow("Shared", f"{size(twice)}, counted once", theme.muted))
    return rows


def draw_hills(surface, trail: list[int], color) -> None:
    """An app's own history, one column to a reading, newest on the right."""
    if surface.height < 1 or surface.width < 1:
        return
    values = trail[-surface.width:]
    highest = max(1, *values)
    lowest = floor_of(values, highest)
    for x, kib in enumerate(values, surface.width - len(values)):
        eighths = 1 + (kib - lowest) * (surface.height * 8 - 1) // (highest - lowest)
        for up in range((eighths + 7) // 8):
            surface.char(x, surface.height - 1 - up, UPWARD[min(8, eighths - up * 8)], Style(fg=color))


# ----------------------------------------------------------------------- log

def log_panel(ui, s, width="1fr") -> None:
    log = s.memory.log

    def draw(p):
        cursor = pane_of(s, "memory.log", len(log), log=True)
        if not log:
            p.label("Nothing worth a mention yet.")
            return

        def scroll(delta):
            if not overlay(s):
                cursor.offset = max(0, min(len(log) - 1, cursor.offset - delta))

        def focus(x, y, button):
            if not overlay(s):
                s.focused[s.screen] = "memory.log"

        def lines(surface):
            p.ctx.hit(HitRegion(rect=surface.hit_rect(), on_scroll=scroll, on_click=focus))
            draw_log(surface, log, cursor.offset)

        p.draw(lines)

    ui.panel(Panel(
        title="Noticed",
        subtitle=str(len(log)) if log else "",
        border_color=ui.theme.warning,
        size=width,
    ), draw)


def draw_log(surface, log, back: int) -> None:
    """Newest at the bottom, the way a log reads, scrolled back by ``back`` lines."""
    theme = surface.theme
    start = max(0, len(log) - surface.height - back)
    for y, line in enumerate(log[start:start + surface.height]):
        glyph, color = log_style(line.kind, theme)
        x = surface.text(0, y, f"{time_of_day(line.at, line.zone)} ", TextOptions(fg=theme.muted))
        surface.text(x, y, f"{glyph} {line.text}", TextOptions(fg=color))


def log_style(kind: str, theme) -> tuple:
    return {
        "up": ("▲", theme.warning),
        "down": ("▼", theme.success),
        "gone": ("×", theme.accent),
        "tight": ("!", theme.warning),
        "full": ("!", theme.danger),
    }.get(kind, ("✓", theme.success))
