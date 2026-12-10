"""Movement: springs, timed transitions and a fixed-rate clock.

None of these own a timer. They are numbers that move when you call ``update``
with the seconds that have passed, so an app decides when to draw and a test
decides what time it is. While one is ``moving``, ask for another frame::

    x.to(target)
    x.update(dt)
    if x.moving:
        app.invalidate()
"""

from __future__ import annotations

from typing import Callable

__all__ = ["EASINGS", "FixedStep", "Spring", "Transition", "lerp"]


def lerp(start: float, end: float, t: float) -> float:
    return start + (end - start) * t


def _ease_in_out(t: float) -> float:
    return 4 * t * t * t if t < 0.5 else 1 - (2 - 2 * t) ** 3 / 2


EASINGS: dict[str, Callable[[float], float]] = {
    "linear": lambda t: t,
    "easeIn": lambda t: t * t * t,
    "easeOut": lambda t: 1 - (1 - t) ** 3,
    "easeInOut": _ease_in_out,
}
"""Keyed as the reference names them."""


class Spring:
    """A value on a spring.

    Unlike a transition it keeps its speed when the target changes halfway,
    which is why a highlight chasing a held arrow key glides instead of
    stuttering.
    """

    __slots__ = ("value", "target", "velocity", "stiffness", "damping", "mass", "precision")

    def __init__(
        self,
        value: float = 0.0,
        *,
        stiffness: float = 170,
        damping: float = 26,
        mass: float = 1,
        precision: float = 0.01,
    ) -> None:
        """``stiffness`` is how hard it pulls and ``damping`` how quickly it
        stops swinging; the defaults barely overshoot. Closer and slower than
        ``precision`` and it has arrived."""
        self.value = value
        self.target = value
        self.velocity = 0.0
        self.stiffness = stiffness
        self.damping = damping
        self.mass = mass
        self.precision = precision

    @property
    def moving(self) -> bool:
        return self.value != self.target or self.velocity != 0

    def to(self, target: float) -> "Spring":
        self.target = target
        return self

    def set(self, value: float) -> "Spring":
        """Jump there, with no motion."""
        self.value = self.target = value
        self.velocity = 0.0
        return self

    def update(self, seconds: float) -> float:
        """Advance by ``seconds``, and return the new value."""
        # A stalled app (a suspended laptop, a breakpoint) must not simulate
        # the whole gap: a second is longer than any spring worth looking at.
        left = min(max(0.0, seconds), 1.0)
        while left > 0 and self.moving:
            # Small fixed steps. One step the length of a slow frame overshoots
            # further than it started from, and a stiff spring never settles.
            step = min(left, 1 / 240)
            force = -self.stiffness * (self.value - self.target) - self.damping * self.velocity
            self.velocity += force / self.mass * step
            self.value += self.velocity * step
            left -= step
            if abs(self.value - self.target) < self.precision and abs(self.velocity) < self.precision:
                self.set(self.target)
        return self.value


class Transition:
    """A value that takes a fixed time to get where it is going."""

    __slots__ = ("value", "target", "_from", "_elapsed", "_duration", "_easing")

    def __init__(
        self,
        value: float = 0.0,
        *,
        duration: float = 0.25,
        easing: "str | Callable[[float], float]" = "easeOut",
    ) -> None:
        """``duration`` is in seconds; ``easing`` a function or a name from
        :data:`EASINGS`."""
        self.value = value
        self.target = value
        self._from = value
        self._elapsed = 0.0
        self._duration = duration
        self._easing = EASINGS[easing] if isinstance(easing, str) else easing

    @property
    def moving(self) -> bool:
        return self.value != self.target

    def to(self, target: float) -> "Transition":
        """Head for ``target``. Asking for the one it is already heading for
        changes nothing."""
        if target != self.target:
            self._from = self.value
            self.target = target
            self._elapsed = 0.0
        return self

    def set(self, value: float) -> "Transition":
        self.value = self.target = self._from = value
        return self

    def update(self, seconds: float) -> float:
        if not self.moving:
            return self.value
        self._elapsed += max(0.0, seconds)
        t = min(1.0, self._elapsed / self._duration) if self._duration > 0 else 1.0
        self.value = self.target if t >= 1 else lerp(self._from, self.target, self._easing(t))
        return self.value


class FixedStep:
    """Runs ``tick`` at a fixed rate whatever the frame rate is, which is what
    keeps a game's physics the same over SSH at 15 fps as on a laptop at 60."""

    __slots__ = ("step", "_tick", "_most", "_left")

    def __init__(self, tick: Callable[[float], None], rate: float = 60, most: float = 0.25) -> None:
        """``most`` caps the seconds caught up in one go, so a stall is skipped
        rather than replayed."""
        self.step = 1 / rate
        self._tick = tick
        self._most = most
        self._left = 0.0

    def update(self, seconds: float) -> float:
        """Returns how far into the next tick this frame falls, 0-1, for
        :func:`lerp`."""
        self._left += min(max(0.0, seconds), self._most)
        while self._left >= self.step:
            self._left -= self.step
            self._tick(self.step)
        return self._left / self.step

    def reset(self) -> None:
        self._left = 0.0
