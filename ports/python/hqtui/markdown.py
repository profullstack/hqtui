"""Markdown, as lines of styled text.

For reading in a terminal rather than for rendering a document: it takes what
chat models and READMEs write (headings, emphasis, lists, tasks, quotes, fenced
code, tables, rules, links), and a half-arrived message is as valid as a
finished one, so a stream can be drawn on every token. HTML is shown as the
text it is.
"""

from __future__ import annotations

import re
from dataclasses import replace
from typing import Sequence

from .buffer import Attrs
from .color import Color
from .richtext import Span, SpanLine, fit_spans, span_width, wrap_spans
from .theme import Theme, elevate
from .unicode import Align, _JS_SPACE, cell_text, fit, graphemes, string_width

__all__ = ["markdown_lines", "markdown_spans"]

# JavaScript's `\s`, `\w` and `\d`: Python's are wider.
_SPACES = "".join(sorted(_JS_SPACE))
_S = "[" + _SPACES + "]"
_WORD = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_")
_PUNCTUATION = frozenset("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~")

_ADDRESS = f"[^(){_SPACES}]*"
_TICKS = re.compile("`+")
_LINK = re.compile(
    rf"!?\[([^\]]*)\]\(({_ADDRESS}(?:\({_ADDRESS}\){_ADDRESS})*)(?:{_S}+\"[^\"]*\")?\)"
)
_MARK = re.compile(r"\*\*\*|\*\*|__|~~|\*|_")
_FENCE = re.compile(f"^({_S}*)(`{{3,}}|~{{3,}}){_S}*([^`]*)$")
_HEADING = re.compile(f"^(#{{1,6}}){_S}+(.*)$")
_RULE = re.compile(rf"^{_S}{{0,3}}([-*_])({_S}*\1){{2,}}{_S}*$")
_ITEM = re.compile(rf"^({_S}*)([-*+]|[0-9]{{1,9}}[.)]){_S}+(.*)$")
_TASK = re.compile(rf"^\[([ xX])\]{_S}+(.*)$")
_QUOTE = re.compile(f"^{_S}{{0,3}}>{_S}?")
_TABLE_RULE = re.compile(rf"^\|?{_S}*:?-+:?{_S}*(\|{_S}*:?-+:?{_S}*)*\|?$")

# Nobody nests this far, and Python's stack would not survive somebody trying.
_MAX_DEPTH = 32


def _is_table_rule(line: str) -> bool:
    return _TABLE_RULE.match(line.strip(_SPACES)) is not None


def markdown_spans(text: str, theme: Theme, base: Span = Span()) -> SpanLine:
    """Emphasis and the rest of what happens inside a line. ``base`` is the
    style it starts from; its text is not used."""
    return _inline(text, theme, replace(base, text=""), 0)


def _inline(text: str, theme: Theme, base: Span, depth: int) -> SpanLine:
    out: SpanLine = []
    plain: list[str] = []
    # The marks found to have no close. Nothing further on will find one
    # either, and looking again from every mark is quadratic.
    open_ended: set[str] = set()

    def styled(
        fg: Color | None = None, bg: Color | None = None, attrs: int = 0
    ) -> Span:
        merged = (base.attrs or 0) | attrs
        return replace(
            base,
            fg=fg if fg is not None else base.fg,
            bg=bg if bg is not None else base.bg,
            attrs=merged or base.attrs,
        )

    def flush() -> None:
        if plain:
            out.append(replace(base, text="".join(plain)))
            plain.clear()

    def inner(content: str, style: Span) -> None:
        if depth < _MAX_DEPTH:
            out.extend(_inline(content, theme, style, depth + 1))
        elif content:
            out.append(replace(style, text=content))

    i, n = 0, len(text)
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n and text[i + 1] in _PUNCTUATION:
            plain.append(text[i + 1])
            i += 2
            continue
        if ch == "`":
            ticks = _TICKS.match(text, i)[0]
            start = i + len(ticks)
            close = text.find(ticks, start)
            if close > 0:
                flush()
                style = styled(fg=theme.accent, bg=elevate(theme, 0.08))
                out.append(replace(style, text=text[start:close]))
                i = close + len(ticks)
                continue
        elif ch in "![" and (link := _LINK.match(text, i)):
            flush()
            address = link[2]
            label = link[1] or address
            inner(label, styled(fg=theme.primary, attrs=Attrs.UNDERLINE))
            # The address has to be readable: a terminal has nowhere to hover.
            if address and address != label:
                out.append(replace(styled(fg=theme.muted), text=f" ({address})"))
            i = link.end()
            continue
        elif mark_match := _MARK.match(text, i):
            mark = mark_match[0]
            start = i + len(mark)
            # snake_case is a name, not emphasis: underscores count only at the
            # edge of a word.
            in_word = mark[0] == "_" and i > 0 and text[i - 1] in _WORD
            close = -1
            if (
                not in_word and mark not in open_ended
                and start < n and text[start] not in _JS_SPACE
            ):
                close = _closing(text, start, mark)
                if close < 0:
                    open_ended.add(mark)
            if close > 0:
                flush()
                attrs = {
                    "***": Attrs.BOLD | Attrs.ITALIC, "**": Attrs.BOLD, "__": Attrs.BOLD,
                    "~~": Attrs.STRIKE,
                }.get(mark, Attrs.ITALIC)
                inner(text[start:close], styled(attrs=attrs))
                i = close + len(mark)
            else:
                plain.append(mark)
                i = start
            continue
        plain.append(ch)
        i += 1
    flush()
    return out


def _closing(text: str, start: int, mark: str) -> int:
    """Where an emphasis mark closes: after a letter, and not inside a longer
    mark."""
    at = text.find(mark, start)
    while at >= 0:
        before = text[at - 1]
        after = text[at + len(mark) : at + len(mark) + 1]
        if at == start or before in _JS_SPACE or before == "\\":
            pass
        elif len(mark) == 1 and after == mark:
            at += 1
        elif len(mark) == 1 and before == mark:
            pass
        elif mark[0] == "_" and after in _WORD:
            pass
        else:
            return at
        at = text.find(mark, at + 1)
    return -1


def _cells(line: str) -> list[str]:
    body = line.strip(_SPACES).removeprefix("|").removesuffix("|")
    return [
        cell.strip(_SPACES).replace("\0", "|")
        for cell in body.replace("\0", "").replace("\\|", "\0").split("|")
    ]


def markdown_lines(source: str, width: int, theme: Theme) -> list[SpanLine]:
    """A Markdown document as lines ``width`` columns wide or less."""
    return _blocks(source, width, theme, 0)


def _blocks(source: str, width: int, theme: Theme, depth: int) -> list[SpanLine]:
    if width <= 0:
        return []
    lines = re.sub("\r\n?", "\n", source).replace("\t", "    ").split("\n")
    count = len(lines)
    out: list[SpanLine] = []

    def peek(index: int) -> str:
        return lines[index] if index < count else ""

    def blank() -> None:
        if out and out[-1]:
            out.append([])

    def put(line: SpanLine, first: Sequence[Span] = (), rest: Sequence[Span] = ()) -> None:
        """Wrap ``line`` behind a prefix, with the lines after the first under
        its text."""
        indent = min(span_width(first), width - 1)
        for k, wrapped in enumerate(wrap_spans(line, max(1, width - indent))):
            out.append([*(first if k == 0 else rest), *wrapped])

    i = 0
    while i < count:
        line = lines[i]
        i += 1
        if not line.strip(_SPACES):
            blank()
            continue

        if fence := _FENCE.match(line):
            indent, ticks, language = fence.groups()
            close = re.compile(f"^{_S}*{ticks[0]}{{{len(ticks)},}}{_S}*$")
            style = Span(fg=theme.foreground, bg=elevate(theme, 0.06))
            blank()
            if language := language.strip(_SPACES):
                out.append([Span(re.split(_S, language)[0], fg=theme.muted)])
            # No closing fence means it has not arrived yet, so the rest is code.
            while i < count and not close.match(lines[i]):
                code = lines[i].removeprefix(indent)
                for part in _hard_wrap(code, max(1, width - 2)):
                    out.append([replace(style, text=fit(f" {part}", width))])
                i += 1
            i += 1
            out.append([])
            continue

        if heading := _HEADING.match(line):
            blank()
            level = len(heading[1])
            style = Span(
                fg=theme.title if level == 1 else theme.primary if level == 2 else theme.accent,
                attrs=Attrs.BOLD | Attrs.UNDERLINE if level == 1 else Attrs.BOLD,
            )
            put(markdown_spans(heading[2].rstrip("#").rstrip(_SPACES), theme, style))
            out.append([])
            continue

        if _RULE.match(line):
            blank()
            out.extend(([Span("─" * width, fg=theme.border)], []))
            continue

        if "|" in line and _is_table_rule(peek(i)):
            rows = [_cells(line)]
            aligns = [
                Align.CENTER if c.startswith(":") and c.endswith(":")
                else Align.RIGHT if c.endswith(":") else Align.LEFT
                for c in _cells(lines[i])
            ]
            i += 1
            while "|" in peek(i):
                rows.append(_cells(lines[i]))
                i += 1
            blank()
            out.extend(_table_lines(rows, aligns, width, theme))
            out.append([])
            continue

        if depth < _MAX_DEPTH and _QUOTE.match(line):
            quoted = [_QUOTE.sub("", line)]
            while _QUOTE.match(peek(i)):
                quoted.append(_QUOTE.sub("", lines[i]))
                i += 1
            bar = Span("▌ ", fg=theme.border)
            for inner in _blocks("\n".join(quoted), max(1, width - 2), theme, depth + 1):
                out.append([
                    bar,
                    *(s if s.fg is not None else replace(s, fg=theme.muted) for s in inner),
                ])
            out.append([])
            continue

        if item := _ITEM.match(line):
            parts = [item[3]]
            while _continues(peek(i)):
                parts.append(lines[i].strip(_SPACES))
                i += 1
            text = " ".join(parts)
            # Nesting by how far it is indented, which is how people write it.
            level = min(8, len(item[1]) // 2)
            pad = [Span("  " * level)] if level else []
            task = _TASK.match(text)
            done = task is not None and task[1] != " "
            if task:
                marker = "☑ " if done else "☐ "
            elif item[2][0] not in "-*+":
                marker = f"{item[2]} "
            else:
                marker = f"{'•◦▪'[level % 3]} "
            style = Span(fg=theme.muted, attrs=Attrs.STRIKE) if done else Span()
            put(
                markdown_spans(task[2] if task else text, theme, style),
                [*pad, Span(marker, fg=theme.success if done else theme.accent)],
                [*pad, Span(" " * string_width(marker))],
            )
            continue

        parts = [line.strip(_SPACES)]
        while _continues(peek(i)) and not ("|" in peek(i) and _is_table_rule(peek(i + 1))):
            parts.append(lines[i].strip(_SPACES))
            i += 1
        put(markdown_spans(" ".join(parts), theme))
    return _trim_blank(out)


def _continues(line: str) -> bool:
    """Does this line carry on the paragraph above it?"""
    return bool(line.strip(_SPACES)) and not any(
        pattern.match(line) for pattern in (_FENCE, _HEADING, _RULE, _ITEM, _QUOTE)
    )


def _trim_blank(lines: list[SpanLine]) -> list[SpanLine]:
    start, end = 0, len(lines)
    while start < end and not lines[start]:
        start += 1
    while end > start and not lines[end - 1]:
        end -= 1
    return lines[start:end]


def _hard_wrap(text: str, width: int) -> list[str]:
    """Code keeps its spaces, so it is cut at the edge rather than at words."""
    out: list[str] = []
    line: list[str] = []
    columns = 0
    for g in graphemes(text):
        if line and columns + g.width > width:
            out.append("".join(line))
            line, columns = [], 0
        line.append(cell_text(g.value))
        columns += g.width
    return [*out, "".join(line)]


def _shrink(widths: list[int], room: int) -> list[int]:
    """Take a column at a time from whichever is widest until they fit.

    Worked out directly rather than a column at a time: one cell of a pasted
    table can be a megabyte.
    """
    if sum(widths) <= room:
        return widths
    low, high = 1, max(widths)
    while low < high:
        level = (low + high) // 2
        if sum(min(w, level) for w in widths) >= room:
            high = level
        else:
            low = level + 1
    capped = [min(w, low) for w in widths]
    excess = sum(capped) - room if low > 1 else 0
    for k, w in enumerate(capped):
        if excess > 0 and w == low:
            capped[k] -= 1
            excess -= 1
    return capped


def _table_lines(
    rows: list[list[str]], aligns: list[Align], width: int, theme: Theme
) -> list[SpanLine]:
    columns = max(map(len, rows))
    header = Span(attrs=Attrs.BOLD, fg=theme.title)
    spans = [
        [
            markdown_spans(row[c] if c < len(row) else "", theme, header if r == 0 else Span())
            for c in range(columns)
        ]
        for r, row in enumerate(rows)
    ]
    widths = _shrink(
        [max(1, *(span_width(row[c]) for row in spans)) for c in range(columns)],
        max(columns, width - columns * 3 - 1),
    )

    def edge(left: str, middle: str, right: str) -> SpanLine:
        return [Span(left + middle.join("─" * (w + 2) for w in widths) + right, fg=theme.border)]

    bar, gap = Span("│", fg=theme.border), Span(" ")
    out = [edge("┌", "┬", "┐")]
    for r, row in enumerate(spans):
        wrapped = [wrap_spans(cell, widths[c]) for c, cell in enumerate(row)]
        for y in range(max(1, *map(len, wrapped))):
            line = [bar]
            for c, cell in enumerate(wrapped):
                align = aligns[c] if c < len(aligns) else Align.LEFT
                content = fit_spans(cell[y] if y < len(cell) else [], widths[c], align)
                line += [gap, *content, gap, bar]
            out.append(line)
        if r == 0:
            out.append(edge("├", "┼", "┤"))
    out.append(edge("└", "┴", "┘"))
    return out
