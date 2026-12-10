"""Styled text: more than one color on a line.

A :class:`Span` is a run of text with its own style, and a line is a list of
them. The measuring and cutting mirrors :mod:`hqtui.unicode` exactly: for one
span, :func:`truncate_spans`, :func:`fit_spans` and :func:`wrap_spans` produce
the same columns as ``truncate``, ``fit`` and ``wrap``.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Sequence, Union

from .buffer import Attrs, NO_STYLE, Style
from .color import Color
from .unicode import (
    Align, _split_keeping_whitespace, _trim_end, cell_text, graphemes, string_width,
)

__all__ = [
    "RichText", "Span", "SpanLine", "fit_spans", "span_style", "span_text", "span_width",
    "to_span_lines", "truncate_spans", "wrap_rich", "wrap_spans",
]


@dataclass(frozen=True, slots=True)
class Span:
    text: str = ""
    fg: Color | None = None
    bg: Color | None = None
    attrs: int | None = None
    bold: bool = False
    dim: bool = False
    italic: bool = False
    underline: bool = False


SpanLine = list[Span]
"""One line of styled text."""

RichText = Union[str, Sequence[Span], Sequence[Sequence[Span]]]
"""A string is one unstyled span, a list of spans is one line, and a list of
those is several."""


def span_style(span: Span, base: Style = NO_STYLE) -> Style:
    """The style a span paints with, over whatever the widget already decided."""
    attrs = span.attrs if span.attrs is not None else (base.attrs or 0)
    if span.bold:
        attrs |= Attrs.BOLD
    if span.dim:
        attrs |= Attrs.DIM
    if span.italic:
        attrs |= Attrs.ITALIC
    if span.underline:
        attrs |= Attrs.UNDERLINE
    return Style(
        span.fg if span.fg is not None else base.fg,
        span.bg if span.bg is not None else base.bg,
        attrs,
    )


def to_span_lines(value: RichText) -> list[SpanLine]:
    """Any accepted shape as lines of spans, split on newlines.

    Empty spans are dropped, but a line left with none is kept: a blank line
    between two paragraphs is content.
    """
    if isinstance(value, str):
        lines: Sequence = [[Span(value)]]
    elif value and isinstance(value[0], Span):
        lines = [value]
    else:
        lines = value
    out: list[SpanLine] = []
    for line in lines:
        current: SpanLine = []
        for span in line:
            for i, part in enumerate(span.text.split("\n")):
                if i > 0:
                    out.append(current)
                    current = []
                if part:
                    current.append(replace(span, text=part))
        out.append(current)
    return out


def span_width(line: Sequence[Span]) -> int:
    """Display width of a line in terminal columns."""
    return sum(string_width(span.text) for span in line)


def span_text(line: Sequence[Span]) -> str:
    """Concatenated text of a line, with styling discarded."""
    return "".join(span.text for span in line)


def truncate_spans(line: Sequence[Span], max_width: int, ellipsis: str = "…") -> SpanLine:
    """Truncate a line to ``max_width`` columns.

    The ellipsis takes the style of the span it interrupts, so cutting a red
    error message short leaves a red ellipsis.
    """
    if max_width <= 0:
        return []
    if span_width(line) <= max_width:
        return list(line)
    limit = max(0, max_width - string_width(ellipsis))
    out: SpanLine = []
    w = 0
    last: Span | None = None
    for span in line:
        parts: list[str] = []
        for g in graphemes(span.text):
            if w + g.width > limit:
                break
            parts.append(cell_text(g.value))
            w += g.width
        if parts:
            last = span
            out.append(replace(span, text="".join(parts)))
        if w >= limit:
            break
    out.append(replace(last or line[0], text=ellipsis))
    return out


def fit_spans(
    line: Sequence[Span], width: int, align: "Align | str" = Align.LEFT
) -> SpanLine:
    """Pad or truncate a line to exactly ``width`` columns."""
    cut = truncate_spans(line, width)
    pad = width - span_width(cut)
    if pad <= 0:
        return cut
    left = pad if align == Align.RIGHT else pad // 2 if align == Align.CENTER else 0
    # Padding carries no style of its own so it picks up the widget's.
    before = [Span(" " * left)] if left else []
    after = [Span(" " * (pad - left))] if pad > left else []
    return [*before, *cut, *after]


def _same_style(a: Span, b: Span) -> bool:
    return (a.fg, a.bg, a.attrs, a.bold, a.dim, a.italic, a.underline) == (
        b.fg, b.bg, b.attrs, b.bold, b.dim, b.italic, b.underline
    )


def _coalesce(spans: list[tuple[Span, str]]) -> SpanLine:
    """Join runs that share a style."""
    runs: list[tuple[Span, list[str]]] = []
    for style, text in spans:
        if not text:
            continue
        if runs and (runs[-1][0] is style or _same_style(runs[-1][0], style)):
            runs[-1][1].append(text)
        else:
            runs.append((style, [text]))
    return [replace(style, text="".join(parts)) for style, parts in runs]


def wrap_spans(line: Sequence[Span], width: int) -> list[SpanLine]:
    """Greedy word wrap at ``width`` columns, preserving each span's style
    across the break."""
    if width <= 0:
        return []
    lines: list[SpanLine] = []
    current: list[tuple[Span, str]] = []
    current_width = 0

    def push(trim: bool) -> None:
        nonlocal current, current_width
        while trim and current:
            style, text = current.pop()
            if text := _trim_end(text):
                current.append((style, text))
                break
        lines.append(_coalesce(current))
        current = []
        current_width = 0

    for span in line:
        for word in _split_keeping_whitespace(span.text):
            if not word:
                continue
            w = string_width(word)
            if current_width + w > width and current_width > 0:
                push(True)
                # A break swallows the whitespace that caused it.
                if not _trim_end(word):
                    continue
            if w > width:
                for g in graphemes(word):
                    if current_width + g.width > width:
                        push(False)
                    current.append((span, cell_text(g.value)))
                    current_width += g.width
                continue
            current.append((span, word))
            current_width += w
    # The last line is trimmed like a soft-wrapped one. Only the hard split of
    # an overlong word is not, because there the break is mid-word.
    push(True)
    return lines


def wrap_rich(value: RichText, width: int) -> list[SpanLine]:
    """Wrap every line of a rich value, in order."""
    out: list[SpanLine] = []
    for line in to_span_lines(value):
        out.extend(wrap_spans(line, width) if line else [[]])
    return out
