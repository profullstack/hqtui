"""Finding things while somebody types: plain matching, fuzzy matching, and a
filter that spreads a million lines over several frames."""

from __future__ import annotations

from dataclasses import replace
from typing import Callable, NamedTuple, Sequence, TypeVar

from .richtext import Span, SpanLine
from .unicode import _JS_SPACE

__all__ = [
    "FuzzyMatch", "LineFilter", "Match", "find_match", "fuzzy_filter", "fuzzy_match",
    "highlight_matches",
]

T = TypeVar("T")


class Match(NamedTuple):
    start: int
    """Index of the first matched character, and one past the last."""
    end: int


class FuzzyMatch(NamedTuple):
    score: int
    indices: list[int]
    """Index of each matched character."""


def _fold(text: str) -> str:
    """Lowercase without changing length: ``"İ".lower()`` is two characters,
    and an index into the lowered string would point at the wrong letter."""
    lower = text.lower()
    if len(lower) == len(text):
        return lower
    return "".join(low if len(low := ch.lower()) == 1 else ch for ch in text)


def _case_matters(query: str) -> bool:
    """Capitals in the query mean the case matters; without any, it does not."""
    return query != _fold(query)


def find_match(text: str, query: str) -> Match | None:
    """Where ``query`` first appears in ``text``, or None."""
    if not query:
        return None
    start = (text if _case_matters(query) else _fold(text)).find(query)
    return None if start < 0 else Match(start, start + len(query))


def highlight_matches(text: str, query: str, match: Span, base: Span = Span()) -> SpanLine:
    """``text`` as spans, every appearance of ``query`` styled as ``match``
    over ``base``. Only the styling of those two is used, not their text."""
    if not query:
        return [replace(base, text=text)] if text else []
    hit = replace(
        base,
        fg=match.fg if match.fg is not None else base.fg,
        bg=match.bg if match.bg is not None else base.bg,
        attrs=match.attrs if match.attrs is not None else base.attrs,
        bold=match.bold or base.bold,
        dim=match.dim or base.dim,
        italic=match.italic or base.italic,
        underline=match.underline or base.underline,
    )
    haystack = text if _case_matters(query) else _fold(text)
    out: SpanLine = []
    at = 0
    while (found := haystack.find(query, at)) >= 0:
        if found > at:
            out.append(replace(base, text=text[at:found]))
        at = found + len(query)
        out.append(replace(hit, text=text[found:at]))
    if at < len(text):
        out.append(replace(base, text=text[at:]))
    return out


_BOUNDARY = _JS_SPACE | frozenset("/\\._:-")


def fuzzy_match(text: str, query: str) -> FuzzyMatch | None:
    """Does ``text`` contain the letters of ``query`` in order?

    Higher scores are better: runs of letters, and letters that start a word,
    are what people type.
    """
    q = "".join(ch for ch in _fold(query) if ch not in _JS_SPACE)
    if not q:
        return FuzzyMatch(0, [])
    t = _fold(text)
    best: FuzzyMatch | None = None
    # Every place the first letter appears is a possible start, and the best
    # match often is not the first: "main" in "src/mail/main.ts".
    start = t.find(q[0])
    while start >= 0:
        indices = [start]
        at = start
        for ch in q[1:]:
            at = t.find(ch, at + 1)
            if at < 0:
                break
            indices.append(at)
        # A later start has fewer letters left to find, so it cannot succeed
        # either.
        if len(indices) < len(q):
            break
        score = 0
        for i, index in enumerate(indices):
            if i > 0 and indices[i - 1] == index - 1:
                score += 8
            before = text[index - 1] if index > 0 else ""
            if index == 0 or before in _BOUNDARY or (
                text[index] != t[index] and before == t[index - 1]
            ):
                score += 6
            score += 1
        score -= (indices[-1] - indices[0]) // 4 + len(t) // 32
        if best is None or score > best.score:
            best = FuzzyMatch(score, indices)
        start = t.find(q[0], start + 1)
    return best


def fuzzy_filter(
    items: Sequence[T], query: str, text: Callable[[T], str] = str
) -> list[T]:
    """``items`` that match, best first. Equal scores keep the order they came
    in."""
    if not query.strip():
        return list(items)
    scored = [(m.score, item) for item in items if (m := fuzzy_match(text(item), query))]
    scored.sort(key=lambda entry: -entry[0])
    return [item for _, item in scored]


class LineFilter:
    """The lines that contain a query, found a slice at a time so a million of
    them never drops a frame.

    Call :meth:`update` every frame: it goes back over nothing it has already
    read unless the query changes, and lines may be added at the end.
    """

    __slots__ = ("_found", "_query", "_scanned", "_total")

    def __init__(self) -> None:
        self._found: list[int] = []
        self._query = ""
        self._scanned = 0
        self._total = 0

    def update(self, lines: Sequence[str], query: str, budget: int = 50_000) -> bool:
        """Read up to ``budget`` more lines. Returns True once it has read them
        all."""
        shrunk = len(lines) < self._scanned
        if query != self._query or shrunk:
            narrowing = (
                self._query != "" and query.startswith(self._query) and not shrunk
                and _case_matters(query) == _case_matters(self._query)
            )
            self._query = query
            if narrowing:
                # One more letter can only remove lines, so only the ones that
                # matched need reading again: this is what makes typing feel
                # instant.
                self._found = [i for i in self._found if find_match(lines[i], query)]
            else:
                self._found = []
                self._scanned = 0
        self._total = len(lines)
        if not query:
            return True
        end = min(len(lines), self._scanned + max(1, budget))
        for i in range(self._scanned, end):
            if find_match(lines[i], query):
                self._found.append(i)
        self._scanned = end
        return self.done

    @property
    def done(self) -> bool:
        return self._query == "" or self._scanned >= self._total

    @property
    def count(self) -> int:
        """How many lines match so far. All of them, for an empty query."""
        return self._total if self._query == "" else len(self._found)

    def at(self, i: int) -> int:
        """The line number of match ``i``."""
        return i if self._query == "" else self._found[i]
