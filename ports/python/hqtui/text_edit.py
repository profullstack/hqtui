"""One-line text editing for a text input: the value plus a caret that always
sits between graphemes, so an emoji, a flag or a ZWJ family moves and deletes
as one character.

::

    field = TextEditState()
    app.on("key", on_key)      # field = edit_text(field, event) or field
    app.on("paste", on_paste)  # field = insert_text(field, event.text)

Readline keys: left/right by character, Ctrl/Alt+left/right (or Alt+B/F) by
word, Home/Ctrl+A, End/Ctrl+E, Backspace, Delete/Ctrl+D, Ctrl+W (word back),
Ctrl+U (to start), Ctrl+K (to end).
"""

from __future__ import annotations

import re
from typing import NamedTuple

from .input import KeyEvent
from .unicode import _JS_SPACE, clusters

__all__ = ["TextEditState", "edit_text", "insert_text"]


class TextEditState(NamedTuple):
    value: str = ""
    cursor: int = 0
    """Caret, as a string index."""


def _boundaries(value: str) -> list[int]:
    out = [0]
    for part in clusters(value):
        out.append(out[-1] + len(part))
    return out


def _clamp(value: str, cursor: int) -> int:
    return max((stop for stop in _boundaries(value) if stop <= cursor), default=0)


def _previous(value: str, cursor: int) -> int:
    return max((stop for stop in _boundaries(value) if stop < cursor), default=0)


def _next(value: str, cursor: int) -> int:
    return next((stop for stop in _boundaries(value) if stop > cursor), len(value))


def _word_left(value: str, cursor: int) -> int:
    i = cursor
    while i > 0 and value[i - 1] in _JS_SPACE:
        i -= 1
    while i > 0 and value[i - 1] not in _JS_SPACE:
        i -= 1
    return _clamp(value, i)


def _word_right(value: str, cursor: int) -> int:
    i = cursor
    while i < len(value) and value[i] in _JS_SPACE:
        i += 1
    while i < len(value) and value[i] not in _JS_SPACE:
        i += 1
    return i


_NEWLINE = re.compile(r"\r\n|\r|\n")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def insert_text(state: TextEditState, text: str) -> TextEditState:
    """Insert text at the caret (typing, a paste, a picked emoji). Newlines
    become spaces."""
    clean = _CONTROL.sub("", _NEWLINE.sub(" ", text))
    cursor = _clamp(state.value, state.cursor)
    return TextEditState(
        state.value[:cursor] + clean + state.value[cursor:], cursor + len(clean)
    )


def edit_text(state: TextEditState, event: KeyEvent) -> TextEditState | None:
    """Apply one key.

    Returns the new state, or None when the key is not an editing key (Enter,
    Escape, Tab, arrows up/down...) so the caller can use it.
    """
    value = state.value
    cursor = _clamp(value, max(0, min(state.cursor, len(value))))

    def at(c: int) -> TextEditState:
        return TextEditState(value, c)

    def cut(start: int, end: int) -> TextEditState:
        return TextEditState(value[:start] + value[end:], start)

    key = event.key
    if key == "left":
        return at(_previous(value, cursor))
    if key == "right":
        return at(_next(value, cursor))
    if key in ("ctrl+left", "alt+left", "alt+b"):
        return at(_word_left(value, cursor))
    if key in ("ctrl+right", "alt+right", "alt+f"):
        return at(_word_right(value, cursor))
    if key in ("home", "ctrl+a"):
        return at(0)
    if key in ("end", "ctrl+e"):
        return at(len(value))
    if key in ("backspace", "ctrl+h"):
        return cut(_previous(value, cursor), cursor)
    if key in ("delete", "ctrl+d"):
        return cut(cursor, _next(value, cursor))
    if key in ("ctrl+w", "alt+backspace"):
        return cut(_word_left(value, cursor), cursor)
    if key == "ctrl+u":
        return cut(0, cursor)
    if key == "ctrl+k":
        return cut(cursor, len(value))
    if event.ctrl or event.alt:
        return None
    if event.name == "space":
        return insert_text(at(cursor), " ")
    if event.char and not re.search(r"[\x00-\x1f\x7f]", event.char):
        return insert_text(at(cursor), event.char)
    return None
