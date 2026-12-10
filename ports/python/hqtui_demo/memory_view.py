# Derived from ram, https://github.com/cesarferreira/ram
# Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
"""The memory screen. Cell expectations come from the TypeScript app."""
from __future__ import annotations

import math

from hqtui.buffer import Style
from hqtui.surface import TextOptions
from hqtui.theme import series_color

from .dashboard import w, Layout, Panel, ScrollHandlers, bytes, data_table, dc, overlay, percent, row
from .memory import CHART_SPAN, CRIT, GIB, HIGH, HOT, LAG, TREND_SPAN, load_of, signed_gib

SPARK = "▁▂▃▄▅▆▇█"
EIGHTHS = " ▏▎▍▌▋▊▉█"
# Apps with a segment of their own in the stacked bar; the rest are "other".
SEGMENTS = 10
SPARK_WIDTH, BAR_WIDTH = 8, 16
# The bottom of the chart, as a share of memory: an idle machine is not at 0.
CHART_FLOOR = .2


def load_color(t, load):
    return t.danger if load == "crit" else t.warning if load == "high" else t.success


def app_color(t, r):
    """Twelve distinguishable colors from a theme that defines six."""
    if r.group: return t.muted
    color = series_color(t, r.color)
    return color.mix(t.background, .45) if r.color % (len(t.graph) * 2) >= len(t.graph) else color


def hot(r): return not r.group and r.delta > HOT
def moving(r): return not r.group and abs(r.delta) >= .1 * GIB


def follow_app(s, pane, names):
    """Keep the cursor on its app: rows trade places as apps grow."""
    cursor = s.memory_cursor
    # Anything that moved the pane since the last frame was the user choosing.
    if pane.selected != cursor["index"]:
        order = cursor["order"] if pane.selected < len(cursor["order"]) else names
        cursor["name"] = order[pane.selected] if pane.selected < len(order) else ""
    if cursor["name"] not in names: cursor["name"] = names[0] if names else ""
    cursor["index"] = names.index(cursor["name"]) if names else 0
    cursor["order"] = names
    pane.selected = cursor["index"]


def sparkline(tracker, name, time):
    step = TREND_SPAN / SPARK_WIDTH
    values = [tracker.bytes(name, time - i * step) for i in range(SPARK_WIDTH - 1, -1, -1)]
    low = min(values)
    # A wiggle of a few MiB is noise, and stretching it to full height lies.
    span = max(max(values) - low, .05 * GIB)
    return "".join(SPARK[min(7, math.floor((v - low) / span * 8))] for v in values)


def draw_stack(surface, rows, total, t):
    """The whole machine as one bar: each app, "other", "system", then what is free."""
    width = surface.width
    apps = [r for r in rows if not r.group]
    segments = [(r.bytes, t.warning if hot(r) else app_color(t, r)) for r in apps[:SEGMENTS]]
    segments.append((sum(r.bytes for r in apps[SEGMENTS:]), t.border))
    segments.append((next((r.bytes for r in rows if r.group), 0), t.muted))
    # Where each ends, in eighths of a column.
    ends, sum_ = [], 0
    for value, _ in segments:
        sum_ += value
        ends.append(min(width * 8, math.floor(sum_ / max(1, total) * width * 8 + .5)))

    def color_at(eighth):
        return next((segments[i][1] for i, end in enumerate(ends) if eighth < end), t.background)

    for x in range(width):
        left = color_at(x * 8)
        edge = next((e for e in range(1, 8) if color_at(x * 8 + e) != left), 8)
        right = left if edge == 8 else color_at(x * 8 + edge)
        free = edge == 8 and left == t.background
        for y in range(min(2, surface.height)):
            if free: surface.char(x, y, "·" if y == 1 and x % 2 == 0 else " ", Style(fg=t.muted))
            else: surface.char(x, y, EIGHTHS[edge], Style(fg=left, bg=right))
    if surface.height < 3: return
    for ratio, label, color in ((HIGH, "high", t.warning), (CRIT, "crit", t.danger)):
        x = math.floor(ratio * width + .5) - 1
        surface.text(x - 5, 2, label, TextOptions(fg=t.muted))
        surface.text(x, 2, "▲", TextOptions(fg=color))


def draw_chart(surface, tracker, time, t):
    """Memory in use over CHART_SPAN, amber and red past the marks."""
    gutter = 5
    width, height = surface.width - gutter, surface.height - 1
    if width < 8 or height < 3: return
    units = height * 2

    def level(ratio): return (ratio - CHART_FLOOR) / (1 - CHART_FLOOR) * units

    step = CHART_SPAN / width
    # Snapped to whole columns, so the curve scrolls rather than shimmering.
    newest = math.floor(time / step) * step
    mark = height - 1 - math.floor(level(HIGH) / 2)
    for x in range(width):
        ratio = tracker.used(newest - (width - 1 - x) * step) / max(1, tracker.total)
        color = load_color(t, load_of(ratio))
        fill = t.background.mix(color, .22)
        top = max(1, min(units, math.floor(level(ratio))))
        for y in range(height):
            below = (height - 1 - y) * 2
            if below + 2 < top: surface.char(gutter + x, y, "█", Style(fg=fill))
            elif below + 2 == top: surface.char(gutter + x, y, "▀", Style(fg=color, bg=fill))
            elif below + 1 == top: surface.char(gutter + x, y, "▄", Style(fg=color))
            elif y == mark and x % 2 == 0: surface.char(gutter + x, y, "╌", Style(fg=t.muted))
    muted = TextOptions(fg=t.muted)
    surface.text(0, 0, "100%", muted)
    surface.text(0, mark, " 85%", muted)
    surface.text(0, height - 1, " 20%", muted)
    surface.text(gutter, height, f"-{CHART_SPAN}s", muted)
    surface.text(gutter + width - 3, height, "now", muted)


def apps_panel(ui, s, everything, used, size):
    t, tracker, time = ui.theme, s.memory, s.memory_now - LAG
    rows = [r for r in everything if s.filter.lower() in r.name.lower()]

    def share(r): return percent(r.bytes / max(1, used))

    def draw(p):
        pane = s.pane("memory.apps", len(rows))
        follow_app(s, pane, [r.name for r in rows])
        largest, wide = max([1] + [r.bytes for r in rows]), p.width >= 64
        columns = [dc("color", " ", 1, fmt=lambda r: "■", cell_color=lambda r: app_color(t, r)),
                   dc("name", "App", "1fr", 8, fmt=lambda r: r.name, cell_color=lambda r: t.muted if r.group else t.foreground)]
        if wide:
            columns.append(dc("bar", "", BAR_WIDTH, fmt=lambda r: "━" * math.floor(r.bytes / largest * BAR_WIDTH + .5),
                              cell_color=lambda r: t.warning if hot(r) else app_color(t, r)))
        columns += [dc("bytes", "Used", 10, right=True, fmt=lambda r: bytes(r.bytes), cell_color=lambda r: t.warning if hot(r) else t.foreground),
                    dc("share", "Share", 5, right=True, fmt=share, color=t.muted)]
        if wide:
            columns.append(dc("spark", f"Last {TREND_SPAN}s", SPARK_WIDTH, fmt=lambda r: "" if r.group else sparkline(tracker, r.name, time),
                              cell_color=lambda r: t.warning if hot(r) else t.muted))
        columns.append(dc("delta", "±GiB", 7, right=True,
                          fmt=lambda r: f'{"▲" if r.delta > 0 else "▼"} {signed_gib(r.delta)}' if moving(r) else "·",
                          cell_color=lambda r: t.muted if not moving(r) else t.warning if r.delta > 0 else t.success))
        data_table(p, s, "memory.apps", rows, columns)
        if not rows or p.height < 12: return
        inspect(p, rows[pane.selected], share)

    apps = sum(not r.group for r in everything)
    ui.panel(Panel(title="Apps by memory", subtitle=f"filter: {s.filter}" if s.filter else f"{apps} apps",
                   border_color=t.primary, size=size), draw)


def inspect(p, r, share):
    t = p.theme

    def line(text, color, bold=False): p.text(text, w.TextStyle(fg=color, bold=bold), Layout(size=1))

    p.divider(w.DividerOptions(label="inspect"))
    held = f"{bytes(r.bytes)} · {share(r)} of used"
    if r.group:
        line(f"{r.name} · {held}", t.foreground, True)
        line("Not held by any one process: the kernel and its drivers.", t.muted)
        return
    line(f'{r.name} · {r.processes} {"process" if r.processes == 1 else "processes"} · {held}', t.foreground, True)
    # One runaway process reads differently from two dozen ordinary ones.
    runaway = r.processes > 1 and r.largest / max(1, r.bytes) > .45
    line(f'Largest   {"one process holds" if r.processes > 1 else "a single process ·"} {bytes(r.largest)}', t.warning if runaway else t.muted)
    if moving(r):
        line(f'Trend     {"growing" if r.delta > 0 else "shrinking"} · {signed_gib(r.delta)} GiB in {TREND_SPAN} s', t.warning if r.delta > 0 else t.success)
    else: line("Trend     steady", t.muted)


def events_panel(ui, s, size):
    t, events = ui.theme, s.memory.events

    def color(event):
        return t.warning if event.kind == "up" else t.success if event.kind == "down" else load_color(t, event.kind)

    def draw(p):
        if not events: p.label("All quiet."); return
        pane = s.pane("memory.events", len(events)); pane.log = True

        def focus():
            if not overlay(s): s.focused[s.screen] = "memory.events"

        def scroll(delta):
            if not overlay(s): focus(); pane.move(delta)

        # New lines type themselves in.
        entries = [w.LogEntry(time=e.clock, color=color(e), message=e.text[:max(1, math.floor((s.memory_now - e.born) * 40))]) for e in events]
        p.log(w.LogOptions(entries=entries, from_end=pane.offset, scrollbar=True), ScrollHandlers(on_focus=focus, on_scroll=scroll))

    ui.panel(Panel(title="Events", size=size, border_color=t.secondary), draw)


def memory(ui, s):
    t, gap, tracker, time = ui.theme, s.panel_gap(), s.memory, s.memory_now - LAG
    used, total = tracker.used(time), tracker.total
    ratio = used / max(1, total)
    load = load_of(ratio)
    color = load_color(t, load)
    rows = tracker.rows(time)
    top = rows[0] if rows and not rows[0].group else None
    # Blinks while there is something to look at.
    lit = load == "nominal" or math.floor(s.memory_now * 2) % 2 == 0

    def stats(r):
        def stat(title, text, fg, bold=False, border=None):
            r.panel(Panel(title=title, border_color=border), lambda p: p.text(text, w.TextStyle(fg=fg, bold=bold)))
        stat("Used", f"{used / GIB:.1f} of {total / GIB:.0f} GiB", t.foreground, True)
        stat("Free", f"{max(0, total - used) / GIB:.1f} GiB", t.accent)
        stat("Load", f'{"●" if lit else "○"} {load.upper()} {percent(ratio)}', color, True, color)
        stat("Top app", f"{top.name} {percent(top.bytes / max(1, used))}" if top else "-", t.primary)

    row(ui, 3, gap, stats)
    ui.panel(Panel(title="In use, by app", subtitle=bytes(total, 0), size=5), lambda p: p.draw(lambda surface: draw_stack(surface, rows, total, t)))
    if ui.width < 110:
        apps_panel(ui, s, rows, used, "1fr")
        if ui.height >= 24: events_panel(ui, s, 6)
        return

    def wide(r):
        apps_panel(r, s, rows, used, "1.7fr")

        def right(c):
            c.panel(Panel(title=f"Last {CHART_SPAN} seconds", size="1fr", border_color=color),
                    lambda p: p.draw(lambda surface: draw_chart(surface, tracker, time, t)))
            events_panel(c, s, 9 if ui.height >= 34 else 6)

        r.column(Layout(size="1fr", gap=gap, bordered=True), right)

    row(ui, "1fr", gap, wide)
