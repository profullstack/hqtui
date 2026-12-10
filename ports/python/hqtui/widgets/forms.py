"""The controls a form needs beyond a button and a text field: a slider, a list
of choices, a text area, and anything that scrolls.

Each is a drawing plus a pure function from a key to a new state: the app owns
the state.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, replace
from typing import Callable, NamedTuple, Sequence

from ..buffer import Attrs, Style
from ..color import Color
from ..input import KeyEvent
from ..richtext import Span, fit_spans
from ..surface import Surface, TextOptions
from ..text_edit import TextEditState, edit_text, insert_text
from ..theme import elevate
from ..unicode import Align, _JS_SPACE, clusters, fit, string_width, truncate
from .scrollbar import draw_scrollbar
from .table import resolve_offset

__all__ = [
    "AreaRow", "Choice", "ChoiceState", "ChoicesOptions", "ScrollAreaOptions",
    "SliderOptions", "SliderRange", "TextAreaOptions", "choice_click", "choice_key",
    "choices_offset", "draw_choices", "draw_scroll_area", "draw_slider", "draw_text_area",
    "edit_text_area", "insert_lines", "slider_key", "slider_snap", "slider_value_at",
    "text_area_rows", "text_area_width",
]

# --------------------------------------------------------------------- slider


@dataclass(frozen=True, slots=True)
class SliderRange:
    min: float = 0
    max: float = 100
    step: float = 1


def _number(value: float) -> str:
    return str(int(value)) if float(value).is_integer() else repr(value)


@dataclass(frozen=True, slots=True)
class SliderOptions(SliderRange):
    value: float = 0
    label: str = ""
    focused: bool = False
    disabled: bool = False
    color: Color | None = None
    format: Callable[[float], str] = _number
    """The number at the end. Return "" to hide it."""


def _bounds(span: SliderRange) -> tuple[float, float, float]:
    return span.min, max(span.min, span.max), span.step if span.step > 0 else 1


def slider_snap(value: float, span: SliderRange) -> float:
    """The nearest value a slider can rest on."""
    low, high, step = _bounds(span)
    snapped = low + math.floor((value - low) / step + 0.5) * step
    # Tenths added up one at a time drift, and 0.30000000000000004 is not a
    # label.
    return max(low, min(high, round(snapped, 10)))


_SLIDER_STEPS = {"left": -1, "down": -1, "right": 1, "up": 1, "pagedown": -10, "pageup": 10}


def slider_key(
    value: float, event: KeyEvent, span: SliderRange = SliderRange()
) -> float | None:
    """Arrows by a step, PageUp/PageDown by ten, Home and End to the ends. None
    when the key is not one of those."""
    low, high, step = _bounds(span)
    if event.key == "home":
        return low
    if event.key == "end":
        return high
    by = _SLIDER_STEPS.get(event.key)
    return None if by is None else slider_snap(value + step * by, span)


def _slider_track(width: int, options: SliderOptions) -> tuple[int, int, str]:
    """Where the track starts, how long it is, and the number after it."""
    low, high, _ = _bounds(options)
    label = string_width(options.label) + 1 if options.label else 0
    # Wide enough for either end, so the track does not change size as it moves.
    room = max(string_width(options.format(low)), string_width(options.format(high)))
    x = min(label, width)
    text = fit(options.format(options.value), room, Align.RIGHT) if room > 0 else ""
    return x, max(0, width - x - (room + 1 if room > 0 else 0)), text


def slider_value_at(x: int, width: int, options: SliderOptions) -> float:
    """The value under a column, for clicks and drags."""
    start, length, _ = _slider_track(width, options)
    low, high, _ = _bounds(options)
    t = (x - start) / (length - 1) if length > 1 else 0
    return slider_snap(low + max(0, min(1, t)) * (high - low), options)


def draw_slider(surface: Surface, options: SliderOptions) -> None:
    """``label ━━━━━●────── 42``"""
    if surface.empty:
        return
    theme = surface.theme
    low, high, _ = _bounds(options)
    start, length, text = _slider_track(surface.width, options)
    if options.disabled:
        color = theme.muted
    elif options.color is not None:
        color = options.color
    else:
        color = theme.border_focused if options.focused else theme.primary
    if options.label:
        surface.text(
            0, 0, options.label,
            TextOptions(fg=theme.foreground if options.focused else theme.muted),
        )
    ratio = max(0, min(1, (options.value - low) / (high - low))) if high > low else 0
    knob = math.floor(ratio * max(0, length - 1) + 0.5)
    for x in range(length):
        surface.char(
            start + x, 0, "●" if x == knob else "━" if x < knob else "─",
            Style(
                fg=color if x <= knob else theme.border,
                attrs=Attrs.BOLD if x == knob and options.focused else 0,
            ),
        )
    if text:
        surface.text(
            start + length + 1, 0, text,
            TextOptions(fg=theme.muted if options.disabled else theme.foreground),
        )


# -------------------------------------------------------------------- choices


@dataclass(frozen=True, slots=True)
class Choice:
    label: str = ""
    hint: str = ""
    """Shown after the label, muted."""
    disabled: bool = False


@dataclass(frozen=True, slots=True)
class ChoiceState:
    index: int = 0
    """The highlighted choice."""
    chosen: Sequence[int] = ()
    """What is chosen, in the order it was chosen."""
    typed: str = ""
    """Letters typed so far to jump to a label."""


@dataclass(frozen=True, slots=True)
class ChoicesOptions:
    items: Sequence[Choice] = ()
    state: ChoiceState = ChoiceState()
    multiple: bool = False
    """Any number of them, rather than exactly one."""
    focused: bool = False
    color: Color | None = None


def _choose(state: ChoiceState, index: int, multiple: bool) -> ChoiceState:
    if not multiple:
        return ChoiceState(index, (index,))
    if index in state.chosen:
        return ChoiceState(index, tuple(i for i in state.chosen if i != index))
    return ChoiceState(index, (*state.chosen, index))


def choice_key(
    state: ChoiceState, event: KeyEvent, items: Sequence[Choice],
    multiple: bool = False, loop: bool = True,
) -> ChoiceState | None:
    """Apply one key, or return None when it is not one of ours.

    Radio buttons choose as the arrows move, as they do everywhere; checkboxes
    wait for Space. Letters jump to the label they start. With ``loop``, going
    past the end comes back at the start.
    """
    count = len(items)

    def step(index: int, by: int) -> ChoiceState:
        for _ in range(count):
            index += by
            if loop:
                index %= count
            if not 0 <= index < count:
                break
            if not items[index].disabled:
                if multiple:
                    return replace(state, index=index, typed="")
                return _choose(state, index, False)
        return replace(state, typed="")

    key = event.key
    if key == "up":
        return step(state.index, -1)
    if key == "down":
        return step(state.index, 1)
    if key == "home":
        return step(-1, 1)
    if key == "end":
        return step(count, -1)
    if key == "space":
        return choice_click(state, state.index, items, multiple)
    if multiple and key == "ctrl+a":
        every = tuple(i for i, item in enumerate(items) if not item.disabled)
        return replace(state, chosen=() if len(state.chosen) == len(every) else every)
    if event.ctrl or event.alt or not event.char:
        return None
    # "d" then "e" looks for "de"; if nothing starts that way, "e" starts over.
    for typed in (state.typed + event.char, event.char):
        wanted = typed.lower()
        start = state.index if len(typed) > 1 else state.index + 1
        for i in range(count):
            index = (start + i) % count
            if items[index].disabled or not items[index].label.lower().startswith(wanted):
                continue
            if multiple:
                return replace(state, index=index, typed=typed)
            return replace(_choose(state, index, False), typed=typed)
    return replace(state, typed="")


def choice_click(
    state: ChoiceState, index: int, items: Sequence[Choice], multiple: bool = False
) -> ChoiceState:
    """A click on choice ``index``."""
    if not 0 <= index < len(items) or items[index].disabled:
        return state
    return _choose(state, index, multiple)


def choices_offset(height: int, options: ChoicesOptions) -> int:
    """Which choice is on the first row, so a click can be turned back into
    one."""
    return resolve_offset(0, options.state.index, height, len(options.items), True)


def draw_choices(surface: Surface, options: ChoicesOptions) -> None:
    """Radio buttons, or checkboxes when ``multiple``."""
    if surface.empty:
        return
    theme = surface.theme
    color = options.color if options.color is not None else theme.success
    offset = choices_offset(surface.height, options)
    for y, item in enumerate(options.items[offset : offset + surface.height]):
        index = offset + y
        chosen = index in options.state.chosen
        current = options.focused and options.state.index == index
        bg = theme.selection if current else None
        if current:
            surface.fill_rect(0, y, surface.width, 1, Style(bg=bg))
        if options.multiple:
            glyph = "[✓]" if chosen else "[ ]"
        else:
            glyph = "(●)" if chosen else "( )"
        if item.disabled:
            glyph_fg = fg = theme.border
        else:
            glyph_fg = color if chosen else theme.muted
            fg = theme.selection_text if current else theme.foreground
        surface.text(0, y, glyph, TextOptions(fg=glyph_fg, bg=bg))
        x = 4 + surface.text(
            4, y, truncate(item.label, max(0, surface.width - 4)),
            TextOptions(fg=fg, bg=bg, attrs=Attrs.BOLD if current else 0),
        )
        if item.hint:
            surface.text(
                x + 2, y, truncate(item.hint, max(0, surface.width - x - 2)),
                TextOptions(fg=theme.muted, bg=bg),
            )


# ------------------------------------------------------------------ text area


class AreaRow(NamedTuple):
    """Where a row starts and ends in the value."""

    start: int
    end: int


def text_area_rows(value: str, width: int) -> list[AreaRow]:
    """The value as rows of at most ``width`` columns, broken after spaces."""
    rows: list[AreaRow] = []
    line_start = 0
    for line in value.split("\n"):
        start = at = columns = 0
        break_at = -1
        for part in clusters(line):
            w = string_width(part)
            if columns + w > width and at > start:
                cut = break_at if break_at > start else at
                rows.append(AreaRow(line_start + start, line_start + cut))
                start = cut
                break_at = -1
                columns = string_width(line[cut:at])
            at += len(part)
            columns += w
            if any(ch in _JS_SPACE for ch in part):
                break_at = at
        rows.append(AreaRow(line_start + start, line_start + len(line)))
        line_start += len(line) + 1
    return rows


def _row_of(rows: Sequence[AreaRow], cursor: int) -> int:
    # The last row that starts at or before it: a caret at a soft wrap belongs
    # to the start of the next row, where the next letter will go.
    return max((i for i, row in enumerate(rows) if row.start <= cursor), default=0)


def insert_lines(state: TextEditState, text: str) -> TextEditState:
    """Type or paste several lines."""
    for i, line in enumerate(text.replace("\r\n", "\n").replace("\r", "\n").split("\n")):
        if i > 0:
            value, cursor = state
            state = TextEditState(f"{value[:cursor]}\n{value[cursor:]}", cursor + 1)
        state = insert_text(state, line)
    return state


def edit_text_area(state: TextEditState, event: KeyEvent, width: int) -> TextEditState | None:
    """Apply one key to a text area ``width`` columns wide (what
    :func:`text_area_width` says, for one that is drawn).

    Everything a text field understands works on the line the caret is on; Enter
    starts a new one, and up and down move by what is on the screen rather than
    by what was typed. None when the key is not an editing key.
    """
    value = state.value
    cursor = max(0, min(state.cursor, len(value)))
    key = event.key
    if key == "enter":
        return insert_lines(TextEditState(value, cursor), "\n")
    if key == "ctrl+home":
        return TextEditState(value, 0)
    if key == "ctrl+end":
        return TextEditState(value, len(value))

    by = {"up": -1, "down": 1, "pageup": -10, "pagedown": 10}.get(key)
    if by is not None:
        rows = text_area_rows(value, width)
        current = _row_of(rows, cursor)
        to = max(0, min(len(rows) - 1, current + by))
        if to == current:
            return TextEditState(value, 0 if by < 0 else len(value))
        column = string_width(value[rows[current].start : cursor])
        row = rows[to]
        parts = clusters(value[row.start : row.end])
        columns, index = 0, row.start
        for part in parts:
            columns += string_width(part)
            if columns > column:
                break
            index += len(part)
        # The end of a wrapped row is the start of the next, so stop one short.
        wraps = to + 1 < len(rows) and rows[to + 1].start == row.end
        if wraps and index == row.end and index > row.start:
            index -= len(parts[-1])
        return TextEditState(value, index)

    start = value.rfind("\n", 0, cursor) + 1
    end = value.find("\n", cursor)
    if end < 0:
        end = len(value)
    if cursor == start and start > 0:
        if key == "left":
            return TextEditState(value, cursor - 1)
        if key in ("backspace", "ctrl+h"):
            return TextEditState(value[: cursor - 1] + value[cursor:], cursor - 1)
    if cursor == end and end < len(value):
        if key == "right":
            return TextEditState(value, cursor + 1)
        if key in ("delete", "ctrl+d", "ctrl+k"):
            return TextEditState(value[:cursor] + value[cursor + 1 :], cursor)
    line = edit_text(TextEditState(value[start:end], cursor - start), event)
    if line is None:
        return None
    return TextEditState(value[:start] + line.value + value[end:], start + line.cursor)


@dataclass(frozen=True, slots=True)
class TextAreaOptions:
    value: str = ""
    cursor: int | None = None
    """Caret, as a string index; None means the end of the value."""
    placeholder: str = ""
    focused: bool = False
    color: Color | None = None


def text_area_width(width: int) -> int:
    """Columns of text in a text area drawn ``width`` wide, which is what
    :func:`edit_text_area` wants."""
    # A column of padding each side, and the scrollbar.
    return max(1, width - 3)


def draw_text_area(surface: Surface, options: TextAreaOptions) -> None:
    if surface.empty:
        return
    theme = surface.theme
    value = options.value
    bg = elevate(theme, 0.1 if options.focused else 0.05)
    surface.fill_rect(0, 0, surface.width, surface.height, Style(bg=bg))
    width = text_area_width(surface.width)
    cursor = len(value) if options.cursor is None else max(0, min(options.cursor, len(value)))
    rows = text_area_rows(value, width)
    caret = _row_of(rows, cursor)
    offset = resolve_offset(0, caret, surface.height, len(rows), True)
    if not value and options.placeholder:
        surface.text(
            1, 0, truncate(options.placeholder, width), TextOptions(fg=theme.muted, bg=bg)
        )
    for y, row in enumerate(rows[offset : offset + surface.height]):
        surface.text(
            1, y, value[row.start : row.end],
            TextOptions(fg=theme.foreground, bg=bg, ellipsis=False),
        )
    if len(rows) > surface.height:
        draw_scrollbar(surface, surface.width - 1, 0, surface.height, len(rows), offset)
    if options.focused:
        x = 1 + string_width(value[rows[caret].start : cursor])
        surface.style_rect(
            min(x, surface.width - 1), caret - offset, 1, 1,
            Style(
                fg=theme.background,
                bg=options.color if options.color is not None else theme.cursor,
            ),
        )


# ---------------------------------------------------------------- scroll area


@dataclass(frozen=True, slots=True)
class ScrollAreaOptions:
    lines: "Sequence[str | Sequence[Span]]" = ()
    offset: float = 0
    """The first line shown, or lines back from the end when ``stick_to_end``."""
    stick_to_end: bool = False
    """Stay at the newest line as lines are added, the way a chat does."""
    scrollbar: bool = True
    fg: Color | None = None


def draw_scroll_area(surface: Surface, options: ScrollAreaOptions) -> None:
    """Lines that are already wrapped, and a window onto them. Only what shows
    is drawn."""
    if surface.empty:
        return
    total = len(options.lines)
    most = max(0, total - surface.height)
    offset = max(0, min(most, math.floor(options.offset)))
    start = most - offset if options.stick_to_end else offset
    bar = options.scrollbar and total > surface.height
    width = surface.width - (1 if bar else 0)
    style = TextOptions(fg=options.fg if options.fg is not None else surface.theme.foreground)
    for y, line in enumerate(options.lines[start : start + surface.height]):
        spans = [Span(line)] if isinstance(line, str) else line
        surface.spans(0, y, fit_spans(spans, width), style)
    if bar:
        draw_scrollbar(surface, surface.width - 1, 0, surface.height, total, start)
