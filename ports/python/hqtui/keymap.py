"""Named key bindings with scopes, and the help text that comes free with them.

::

    keys = Keymap([
        Binding("ctrl+s", "save", help="Save"),
        Binding(("x", "delete"), "remove", help="Remove", scope="list"),
    ])
    app.on("key", lambda e: run(keys.match(e, ["list"])))
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Iterable, NamedTuple, Sequence

from .input import KeyEvent, match_key

__all__ = ["Binding", "GLOBAL_SCOPE", "HelpEntry", "Keymap"]

GLOBAL_SCOPE = "global"


@dataclass(frozen=True, slots=True)
class Binding:
    keys: "str | Sequence[str]"
    action: str
    help: str = ""
    """What it does, for the help. Bindings without it are not listed."""
    scope: str = GLOBAL_SCOPE
    """Where it applies."""
    when: Callable[[], bool] | None = None
    """Skipped, and left out of the help, while this returns False."""

    @property
    def key_list(self) -> list[str]:
        return [self.keys] if isinstance(self.keys, str) else list(self.keys)


class HelpEntry(NamedTuple):
    keys: str
    help: str


class Keymap:
    __slots__ = ("_bindings", "_disabled")

    def __init__(self, bindings: Iterable[Binding]) -> None:
        self._bindings = list(bindings)
        self._disabled: set[str] = set()

    def _active(self, scopes: Sequence[str]) -> list[Binding]:
        """The bindings live in ``scopes``, innermost scope first."""
        order = list(scopes)
        if GLOBAL_SCOPE not in order:
            order.append(GLOBAL_SCOPE)
        return [
            b
            for scope in order if scope not in self._disabled
            for b in self._bindings if b.scope == scope and (b.when is None or b.when())
        ]

    def match(self, event: KeyEvent, scopes: Sequence[str] = ()) -> str | None:
        """The action for a key.

        Scopes are tried innermost first, so a list can take a key its screen
        also uses. "global" is always tried last.
        """
        for binding in self._active(scopes):
            if any(match_key(event, key) for key in binding.key_list):
                return binding.action
        return None

    def help(self, scopes: Sequence[str] = ()) -> list[HelpEntry]:
        """What the keys do here. A key an inner scope took over is listed
        once, as that."""
        taken: set[str] = set()
        out: list[HelpEntry] = []
        for binding in self._active(scopes):
            keys = [key for key in binding.key_list if key not in taken]
            taken.update(keys)
            if binding.help and keys:
                out.append(HelpEntry("/".join(keys), binding.help))
        return out

    def set_scope(self, scope: str, enabled: bool) -> None:
        """Switch a whole scope off, e.g. every shortcut while a text field has
        the keys."""
        (self._disabled.discard if enabled else self._disabled.add)(scope)
