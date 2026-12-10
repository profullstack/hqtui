"""Full-color pixels, two to a cell.

A half block paints its top half in the foreground and its bottom half in the
background, so a cell is two roughly square pixels of any color. Braille gets
eight dots from the same cell but only one color for all of them: use that for
lines, and this for pictures.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from enum import IntFlag
from typing import TYPE_CHECKING, Callable, Mapping, NamedTuple, Sequence

from ..buffer import Style
from ..color import Color

if TYPE_CHECKING:
    from ..surface import Surface

__all__ = [
    "Body", "Hit", "MapPoint", "PixelCanvas", "PixelImage", "Shader", "Sprite", "Tile",
    "Tilemap", "create_sprite", "draw_pixels", "draw_shader", "draw_sprite", "overlaps",
]

_UPPER_HALF = 0x2580
_LOWER_HALF = 0x2584


@dataclass(frozen=True, slots=True)
class PixelImage:
    """RGBA bytes, four per pixel, top row first."""

    width: int
    height: int
    data: "bytes | bytearray | Sequence[int]"


class PixelCanvas:
    """Colors in rows. Positions may be fractions, which floor, and anything
    off the canvas is ignored."""

    __slots__ = ("width", "height", "data")

    def __init__(self, width: int, height: int) -> None:
        """``height`` is in pixels: twice the rows it will cover."""
        self.width = max(0, math.floor(width))
        self.height = max(0, math.floor(height))
        self.data: list[int] = [0] * (self.width * self.height)
        """One color per pixel, row by row. 0 is transparent."""

    def _index(self, x: float, y: float) -> int:
        """Where a pixel is in ``data``, or -1. Compared before flooring, so NaN
        and the infinities are simply off the canvas."""
        if not (0 <= x < self.width and 0 <= y < self.height):
            return -1
        return math.floor(y) * self.width + math.floor(x)

    def clear(self, color: int = 0) -> None:
        self.data[:] = [color] * len(self.data)

    def get(self, x: float, y: float) -> Color:
        i = self._index(x, y)
        return Color(0 if i < 0 else self.data[i])

    def set(self, x: float, y: float, color: int, alpha: float = 1) -> None:
        """Set one pixel. ``alpha`` under 1 mixes with what is there."""
        i = self._index(x, y)
        if i < 0 or not alpha > 0:
            return
        under = self.data[i]
        if alpha >= 1 or under == 0:
            self.data[i] = color
        else:
            self.data[i] = Color(under).mix(Color(color), alpha)

    def add(self, x: float, y: float, color: int, amount: float = 1) -> None:
        """Add light: what sparks and beams do, rather than covering what is
        behind them."""
        i = self._index(x, y)
        if i < 0:
            return
        under, light = Color(self.data[i]), Color(color)
        self.data[i] = Color.rgb(
            min(255, under.r + math.floor(light.r * amount)),
            min(255, under.g + math.floor(light.g * amount)),
            min(255, under.b + math.floor(light.b * amount)),
        )

    def fill_rect(
        self, x: float, y: float, width: float, height: float, color: int, alpha: float = 1
    ) -> None:
        if not all(map(math.isfinite, (x, y, width, height))):
            return
        x0, y0 = max(0, math.floor(x)), max(0, math.floor(y))
        x1 = min(self.width, math.floor(x) + math.floor(width))
        y1 = min(self.height, math.floor(y) + math.floor(height))
        if x1 <= x0:
            return
        for py in range(y0, y1):
            if alpha >= 1:
                start = py * self.width
                self.data[start + x0 : start + x1] = [color] * (x1 - x0)
            else:
                for px in range(x0, x1):
                    self.set(px, py, color, alpha)

    def line(
        self, x0: float, y0: float, x1: float, y1: float, color: int, alpha: float = 1
    ) -> None:
        if not all(map(math.isfinite, (x0, y0, x1, y1))):
            return
        steps = max(
            abs(math.floor(x1) - math.floor(x0)), abs(math.floor(y1) - math.floor(y0))
        )
        # A coordinate that ran away must not draw for a minute, off the screen.
        if steps > (self.width + self.height) * 8:
            return
        for i in range(steps + 1):
            t = i / steps if steps else 0
            self.set(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, color, alpha)

    def disc(self, cx: float, cy: float, radius: float, color: int, alpha: float = 1) -> None:
        """A filled disc."""
        if not radius >= 0 or not all(map(math.isfinite, (cx, cy, radius))):
            return
        x1 = min(self.width - 1, math.floor(cx + radius))
        y1 = min(self.height - 1, math.floor(cy + radius))
        for y in range(max(0, math.floor(cy - radius)), y1 + 1):
            for x in range(max(0, math.floor(cx - radius)), x1 + 1):
                dx, dy = x + 0.5 - cx, y + 0.5 - cy
                if dx * dx + dy * dy <= radius * radius:
                    self.set(x, y, color, alpha)

    def image(
        self, image: PixelImage, x: float = 0, y: float = 0,
        width: float | None = None, height: float | None = None,
    ) -> None:
        """Copy a picture on, scaled to fit inside the rectangle (the whole
        canvas, unless given) with its shape kept."""
        if image.width <= 0 or image.height <= 0:
            return
        width = self.width if width is None else width
        height = self.height if height is None else height
        scale = min(width / image.width, height / image.height)
        w = max(1, math.floor(image.width * scale))
        h = max(1, math.floor(image.height * scale))
        left = math.floor(x + (width - w) / 2)
        top = math.floor(y + (height - h) / 2)
        data = image.data
        for py in range(h):
            # Averaged over the source pixels each one covers: picking a single
            # one turns a shrunk photo into noise.
            sy0 = py * image.height // h
            sy1 = max(sy0 + 1, (py + 1) * image.height // h)
            for px in range(w):
                sx0 = px * image.width // w
                sx1 = max(sx0 + 1, (px + 1) * image.width // w)
                r = g = b = a = 0
                for sy in range(sy0, sy1):
                    start = sy * image.width
                    for i in range((start + sx0) * 4, (start + sx1) * 4, 4):
                        opacity = data[i + 3]
                        r += data[i] * opacity
                        g += data[i + 1] * opacity
                        b += data[i + 2] * opacity
                        a += opacity
                if a:
                    self.set(
                        left + px, top + py, Color.rgb(r // a, g // a, b // a),
                        a / (255 * (sy1 - sy0) * (sx1 - sx0)),
                    )


def draw_pixels(surface: "Surface", canvas: PixelCanvas, x: int = 0, y: int = 0) -> None:
    """Put a canvas on the screen. Transparent pixels leave the cell's
    background alone."""
    width, data = canvas.width, canvas.data
    for row in range((canvas.height + 1) // 2):
        upper = row * 2 * width
        has_lower = row * 2 + 1 < canvas.height
        for col in range(width):
            top = data[upper + col]
            below = data[upper + width + col] if has_lower else 0
            if top == below:
                if top:
                    surface.char(x + col, y + row, 32, Style(bg=Color(top)))
            elif top == 0:
                # A lower half block, rather than an upper one over a
                # background that would have to be guessed.
                surface.char(x + col, y + row, _LOWER_HALF, Style(fg=Color(below)))
            else:
                surface.char(
                    x + col, y + row, _UPPER_HALF,
                    Style(fg=Color(top), bg=Color(below) if below else None),
                )


Shader = Callable[[int, int, float, int, int], int]
"""``(x, y, time, width, height) -> Color``, called for every pixel."""


def draw_shader(surface: "Surface", time: float, shader: Shader) -> None:
    canvas = PixelCanvas(surface.width, surface.height * 2)
    w, h = canvas.width, canvas.height
    canvas.data = [shader(x, y, time, w, h) for y in range(h) for x in range(w)]
    draw_pixels(surface, canvas)


# -------------------------------------------------------------------- sprites


@dataclass(frozen=True, slots=True)
class Sprite:
    width: int
    height: int
    data: Sequence[int]
    """Colors row by row; 0 is transparent."""


def create_sprite(rows: Sequence[str], palette: Mapping[str, int]) -> Sprite:
    """Pixel art from text: each character is looked up in the palette, and one
    that is not in it (a space, usually) is transparent."""
    width = max(map(len, rows), default=0)
    data = [
        palette.get(row[x], 0) if x < len(row) else 0 for row in rows for x in range(width)
    ]
    return Sprite(width, len(rows), data)


def draw_sprite(
    canvas: PixelCanvas, sprite: Sprite, x: float, y: float, flip: bool = False
) -> None:
    left, top = math.floor(x + 0.5), math.floor(y + 0.5)
    for sy in range(sprite.height):
        for sx in range(sprite.width):
            column = sprite.width - 1 - sx if flip else sx
            color = sprite.data[sy * sprite.width + column]
            if color:
                canvas.set(left + sx, top + sy, color)


# -------------------------------------------------------------------- tilemap


@dataclass(frozen=True, slots=True)
class Tile:
    color: int | None = None
    """Drawn in every cell of the tile's kind. With neither this nor a sprite
    the tile is empty."""
    sprite: Sprite | None = None
    solid: bool = False


@dataclass(slots=True)
class Body:
    """A box in pixels, for things that move."""

    x: float
    y: float
    width: float
    height: float


class Hit(IntFlag):
    """Which sides of a body ran into something."""

    NONE = 0
    LEFT = 1
    RIGHT = 2
    TOP = 4
    BOTTOM = 8


class MapPoint(NamedTuple):
    x: float
    y: float


class Tilemap:
    """A map drawn as text, one character to a tile."""

    __slots__ = ("columns", "rows", "tiles", "size", "_cells")

    def __init__(self, rows: Sequence[str], tiles: Mapping[str, Tile], size: int = 8) -> None:
        """``size`` is pixels to a side."""
        self.tiles = tiles
        self.size = size
        self.rows = len(rows)
        self.columns = max(map(len, rows), default=0)
        self._cells = [list(row.ljust(self.columns)) for row in rows]

    def _inside(self, column: int, row: int) -> bool:
        return 0 <= row < self.rows and 0 <= column < self.columns

    def get(self, column: int, row: int) -> str:
        return self._cells[row][column] if self._inside(column, row) else " "

    def set(self, column: int, row: int, tile: str) -> None:
        if self._inside(column, row):
            self._cells[row][column] = tile

    def find(self, tile: str) -> list[tuple[int, int]]:
        """Every (column, row) a tile appears at, for spawning what the map
        marks."""
        return [
            (column, row)
            for row, cells in enumerate(self._cells)
            for column, cell in enumerate(cells) if cell == tile
        ]

    def solid(self, column: int, row: int) -> bool:
        tile = self.tiles.get(self.get(column, row))
        return tile is not None and tile.solid

    def touches(self, body: Body, tile: str) -> bool:
        """Whether a body overlaps any tile of this kind."""
        return self._over(body, lambda column, row: self.get(column, row) == tile)

    def _over(self, body: Body, test: Callable[[int, int], bool]) -> bool:
        x1 = math.ceil((body.x + body.width) / self.size)
        y1 = math.ceil((body.y + body.height) / self.size)
        return any(
            test(column, row)
            for row in range(math.floor(body.y / self.size), y1)
            for column in range(math.floor(body.x / self.size), x1)
        )

    def move(self, body: Body, dx: float, dy: float) -> Hit:
        """Move a body, stopping it at solid tiles.

        One axis at a time, so running into a wall while falling slides down
        it. Returns the sides it hit.
        """
        hit = Hit.NONE
        size = self.size
        # In steps no longer than a tile, or something fast passes through a
        # wall.
        steps = max(1, math.ceil(max(abs(dx), abs(dy)) / size))
        x, y = body.x, body.y
        for i in range(1, steps + 1):
            if dx != 0 and not hit & (Hit.LEFT | Hit.RIGHT):
                body.x = x + dx * i / steps
                if self._over(body, self.solid):
                    if dx > 0:
                        body.x = math.ceil((body.x + body.width) / size - 1) * size - body.width
                        hit |= Hit.RIGHT
                    else:
                        body.x = (math.floor(body.x / size) + 1) * size
                        hit |= Hit.LEFT
            if dy != 0 and not hit & (Hit.TOP | Hit.BOTTOM):
                body.y = y + dy * i / steps
                if self._over(body, self.solid):
                    if dy > 0:
                        body.y = math.ceil((body.y + body.height) / size - 1) * size - body.height
                        hit |= Hit.BOTTOM
                    else:
                        body.y = (math.floor(body.y / size) + 1) * size
                        hit |= Hit.TOP
        return hit

    def draw(self, canvas: PixelCanvas, x: float = 0, y: float = 0) -> None:
        """Draw what the camera can see. ``x`` and ``y`` are the canvas's
        top-left on the map."""
        ox, oy = math.floor(x + 0.5), math.floor(y + 0.5)
        size = self.size
        for row in range(oy // size, math.ceil((oy + canvas.height) / size)):
            for column in range(ox // size, math.ceil((ox + canvas.width) / size)):
                tile = self.tiles.get(self.get(column, row))
                if tile is None:
                    continue
                left, top = column * size - ox, row * size - oy
                if tile.color is not None:
                    canvas.fill_rect(left, top, size, size, tile.color)
                if tile.sprite is not None:
                    draw_sprite(canvas, tile.sprite, left, top)

    def follow(self, x: float, y: float, width: float, height: float) -> MapPoint:
        """Where to put a view so a point is in the middle of it, without
        showing past the edges."""

        def clamp(value: float, most: float) -> float:
            return max(0, min(value, max(0, most)))

        return MapPoint(
            clamp(x - width / 2, self.columns * self.size - width),
            clamp(y - height / 2, self.rows * self.size - height),
        )


def overlaps(a: Body, b: Body) -> bool:
    """Do two bodies overlap?"""
    return (
        a.x < b.x + b.width and b.x < a.x + a.width
        and a.y < b.y + b.height and b.y < a.y + a.height
    )
