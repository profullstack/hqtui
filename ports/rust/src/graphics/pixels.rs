//! Full-color pixels, two to a cell.
//!
//! A half block paints its top half in the foreground and its bottom half in
//! the background, so a cell is two roughly square pixels of any color. Braille
//! gets eight dots from the same cell but only one color for all of them: use
//! that for lines, and this for pictures.

use std::collections::HashMap;

use crate::buffer::Style;
use crate::color::Color;
use crate::surface::Surface;

/// RGBA bytes, four per pixel, top row first.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PixelImage {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

/// A grid of colors. [`Color::DEFAULT`] is transparent.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PixelCanvas {
    pub width: usize,
    pub height: usize,
    /// One color per pixel, row by row.
    pub data: Vec<Color>,
}

impl PixelCanvas {
    /// `height` is in pixels: twice the rows it will cover.
    pub fn new(width: usize, height: usize) -> PixelCanvas {
        PixelCanvas { width, height, data: vec![Color::DEFAULT; width * height] }
    }

    pub fn clear(&mut self, color: Color) {
        self.data.fill(color);
    }

    fn index(&self, x: f64, y: f64) -> Option<usize> {
        let (px, py) = (x.floor(), y.floor());
        let inside = px >= 0.0 && py >= 0.0 && px < self.width as f64 && py < self.height as f64;
        inside.then(|| py as usize * self.width + px as usize)
    }

    /// The color at a point, transparent off the canvas.
    pub fn get(&self, x: f64, y: f64) -> Color {
        self.index(x, y).map_or(Color::DEFAULT, |i| self.data[i])
    }

    /// Set one pixel. Off the canvas is ignored.
    pub fn set(&mut self, x: f64, y: f64, color: Color) {
        self.blend(x, y, color, 1.0);
    }

    /// Set one pixel, mixed with what is there when `alpha` is under 1.
    pub fn blend(&mut self, x: f64, y: f64, color: Color, alpha: f64) {
        let Some(i) = self.index(x, y) else { return };
        if alpha <= 0.0 {
            return;
        }
        let under = self.data[i];
        self.data[i] =
            if alpha >= 1.0 || under.is_default() { color } else { under.mix(color, alpha) };
    }

    /// Add light: what sparks and beams do, rather than covering what is behind
    /// them.
    pub fn add(&mut self, x: f64, y: f64, color: Color, amount: f64) {
        let Some(i) = self.index(x, y) else { return };
        let under = self.data[i];
        let sum = |a: u8, b: u8| (a as f64 + (b as f64 * amount).floor()).clamp(0.0, 255.0) as u8;
        self.data[i] = Color::rgb(
            sum(under.red(), color.red()),
            sum(under.green(), color.green()),
            sum(under.blue(), color.blue()),
        );
    }

    pub fn fill_rect(&mut self, x: f64, y: f64, width: f64, height: f64, color: Color, alpha: f64) {
        if [x, y, width, height].iter().any(|v| v.is_nan()) {
            return;
        }
        let range = |from: f64, length: f64, most: usize| {
            let end = (from.floor() + length.floor()).min(most as f64);
            (from.floor().max(0.0) as usize, end.max(0.0) as usize)
        };
        let (x0, x1) = range(x, width, self.width);
        let (y0, y1) = range(y, height, self.height);
        for py in y0..y1 {
            for px in x0..x1 {
                self.blend(px as f64, py as f64, color, alpha);
            }
        }
    }

    pub fn line(&mut self, x0: f64, y0: f64, x1: f64, y1: f64, color: Color, alpha: f64) {
        if ![x0, y0, x1, y1].iter().all(|v| v.is_finite()) {
            return;
        }
        let steps = (x1.floor() - x0.floor()).abs().max((y1.floor() - y0.floor()).abs());
        // A coordinate that ran away must not draw for a minute, off the screen.
        if steps > ((self.width + self.height) * 8) as f64 {
            return;
        }
        for i in 0..=steps as usize {
            let t = if steps == 0.0 { 0.0 } else { i as f64 / steps };
            self.blend(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, color, alpha);
        }
    }

    /// A filled disc.
    pub fn disc(&mut self, cx: f64, cy: f64, radius: f64, color: Color, alpha: f64) {
        if !(radius >= 0.0) || cx.is_nan() || cy.is_nan() {
            return;
        }
        let range = |center: f64, most: usize| {
            let end = ((center + radius).floor() + 1.0).min(most as f64);
            (center - radius).floor().max(0.0) as usize..end.max(0.0) as usize
        };
        for y in range(cy, self.height) {
            for x in range(cx, self.width) {
                let dx = x as f64 + 0.5 - cx;
                let dy = y as f64 + 0.5 - cy;
                if dx * dx + dy * dy <= radius * radius {
                    self.blend(x as f64, y as f64, color, alpha);
                }
            }
        }
    }

    /// Copy a picture on, scaled to fit the canvas with its shape kept.
    pub fn image(&mut self, image: &PixelImage) {
        self.image_in(image, 0.0, 0.0, self.width as f64, self.height as f64);
    }

    /// Copy a picture on, scaled to fit inside a rectangle with its shape kept.
    pub fn image_in(&mut self, image: &PixelImage, x: f64, y: f64, width: f64, height: f64) {
        let (iw, ih) = (image.width, image.height);
        if iw == 0 || ih == 0 || image.data.len() < iw * ih * 4 {
            return;
        }
        let scale = (width / iw as f64).min(height / ih as f64);
        let w = (iw as f64 * scale).floor().max(1.0) as usize;
        let h = (ih as f64 * scale).floor().max(1.0) as usize;
        let left = (x + (width - w as f64) / 2.0).floor();
        let top = (y + (height - h as f64) / 2.0).floor();
        for py in 0..h {
            // Averaged over the source pixels each one covers: picking a single
            // one turns a shrunk photo into noise.
            let sy0 = py * ih / h;
            let sy1 = ((py + 1) * ih / h).max(sy0 + 1);
            for px in 0..w {
                let sx0 = px * iw / w;
                let sx1 = ((px + 1) * iw / w).max(sx0 + 1);
                let mut sums = [0u64; 3];
                let mut a = 0u64;
                for sy in sy0..sy1 {
                    for sx in sx0..sx1 {
                        let i = (sy * iw + sx) * 4;
                        let alpha = image.data[i + 3] as u64;
                        for (sum, byte) in sums.iter_mut().zip(&image.data[i..]) {
                            *sum += *byte as u64 * alpha;
                        }
                        a += alpha;
                    }
                }
                if a == 0 {
                    continue;
                }
                let [r, g, b] = sums.map(|sum| (sum / a) as u8);
                let alpha = a as f64 / (255 * (sy1 - sy0) * (sx1 - sx0)) as f64;
                self.blend(left + px as f64, top + py as f64, Color::rgb(r, g, b), alpha);
            }
        }
    }

    /// Draw a sprite with its top left at a point, mirrored when `flip`.
    pub fn sprite(&mut self, sprite: &Sprite, x: f64, y: f64, flip: bool) {
        let left = (x + 0.5).floor();
        let top = (y + 0.5).floor();
        for sy in 0..sprite.height {
            for sx in 0..sprite.width {
                let from = if flip { sprite.width - 1 - sx } else { sx };
                let color = sprite.data[sy * sprite.width + from];
                if !color.is_default() {
                    self.set(left + sx as f64, top + sy as f64, color);
                }
            }
        }
    }
}

/// Put a canvas on the screen. Transparent pixels leave the cell's background
/// alone.
pub fn draw_pixels(surface: &Surface, canvas: &PixelCanvas, x: isize, y: isize) {
    for row in 0..canvas.height.div_ceil(2) {
        for col in 0..canvas.width {
            let top = canvas.data[row * 2 * canvas.width + col];
            let below =
                canvas.data.get((row * 2 + 1) * canvas.width + col).copied().unwrap_or_default();
            let (glyph, style) = match (top.is_default(), below.is_default()) {
                (true, true) => continue,
                _ if top == below => (' ', Style::new().with_bg(top)),
                // A lower half block, rather than an upper one over a
                // background that would have to be guessed.
                (true, false) => ('▄', Style::new().with_fg(below)),
                (false, true) => ('▀', Style::new().with_fg(top)),
                (false, false) => ('▀', Style::new().with_fg(top).with_bg(below)),
            };
            surface.glyph(x + col as isize, y + row as isize, glyph, &style);
        }
    }
}

/// A pixel, and the picture it is in, for a shader to color.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShaderPixel {
    pub x: f64,
    pub y: f64,
    /// Seconds.
    pub time: f64,
    pub width: f64,
    pub height: f64,
}

/// A color for every pixel, from a function of where it is and when.
pub fn draw_shader(surface: &Surface, time: f64, mut shader: impl FnMut(ShaderPixel) -> Color) {
    let mut canvas = PixelCanvas::new(surface.width(), surface.height() * 2);
    let (width, height) = (canvas.width as f64, canvas.height as f64);
    for (i, pixel) in canvas.data.iter_mut().enumerate() {
        let x = (i % canvas.width) as f64;
        let y = (i / canvas.width) as f64;
        *pixel = shader(ShaderPixel { x, y, time, width, height });
    }
    draw_pixels(surface, &canvas, 0, 0);
}

// ------------------------------------------------------------------- sprites

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Sprite {
    pub width: usize,
    pub height: usize,
    /// Row by row; [`Color::DEFAULT`] is transparent.
    pub data: Vec<Color>,
}

impl Sprite {
    /// Pixel art from text: each character is looked up in the palette, and one
    /// that is not in it (a space, usually) is transparent.
    pub fn new<S: AsRef<str>>(rows: &[S], palette: &[(char, Color)]) -> Sprite {
        let width = rows.iter().map(|row| row.as_ref().chars().count()).max().unwrap_or(0);
        let mut data = Vec::with_capacity(width * rows.len());
        for row in rows {
            let chars = row.as_ref().chars().chain(std::iter::repeat(' ')).take(width);
            data.extend(chars.map(|ch| {
                palette.iter().find(|(c, _)| *c == ch).map_or(Color::DEFAULT, |(_, color)| *color)
            }));
        }
        Sprite { width, height: rows.len(), data }
    }
}

// ------------------------------------------------------------------- tilemap

#[derive(Clone, Debug, Default)]
pub struct Tile {
    /// Drawn in every cell of the tile's kind. Without one the tile is empty.
    pub color: Option<Color>,
    pub sprite: Option<Sprite>,
    pub solid: bool,
}

/// A box in pixels, for things that move.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Body {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Body {
    pub fn new(x: f64, y: f64, width: f64, height: f64) -> Body {
        Body { x, y, width, height }
    }
}

/// Which sides of a body ran into something.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Hit {
    pub left: bool,
    pub right: bool,
    pub top: bool,
    pub bottom: bool,
}

impl Hit {
    pub fn any(self) -> bool {
        self != Hit::default()
    }
}

/// A map drawn as text, one character to a tile.
#[derive(Clone, Debug)]
pub struct Tilemap {
    pub tiles: HashMap<char, Tile>,
    /// Pixels to a side.
    size: usize,
    columns: usize,
    cells: Vec<Vec<char>>,
}

impl Tilemap {
    /// `size` is pixels to a side.
    pub fn new<S: AsRef<str>>(
        rows: &[S],
        tiles: impl IntoIterator<Item = (char, Tile)>,
        size: usize,
    ) -> Tilemap {
        let columns = rows.iter().map(|row| row.as_ref().chars().count()).max().unwrap_or(0);
        let cells = rows
            .iter()
            .map(|row| row.as_ref().chars().chain(std::iter::repeat(' ')).take(columns).collect())
            .collect();
        Tilemap { tiles: tiles.into_iter().collect(), size: size.max(1), columns, cells }
    }

    pub fn columns(&self) -> usize {
        self.columns
    }

    pub fn rows(&self) -> usize {
        self.cells.len()
    }

    pub fn size(&self) -> usize {
        self.size
    }

    /// The tile at a place, a space off the map.
    pub fn get(&self, column: isize, row: isize) -> char {
        let cell = || {
            let cells = self.cells.get(usize::try_from(row).ok()?)?;
            cells.get(usize::try_from(column).ok()?).copied()
        };
        cell().unwrap_or(' ')
    }

    pub fn set(&mut self, column: usize, row: usize, tile: char) {
        if let Some(cell) = self.cells.get_mut(row).and_then(|cells| cells.get_mut(column)) {
            *cell = tile;
        }
    }

    /// Every `(column, row)` a tile appears at, for spawning what the map marks.
    pub fn find(&self, tile: char) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        for (row, cells) in self.cells.iter().enumerate() {
            let found = cells.iter().enumerate().filter(|(_, cell)| **cell == tile);
            out.extend(found.map(|(column, _)| (column, row)));
        }
        out
    }

    pub fn solid(&self, column: isize, row: isize) -> bool {
        self.tiles.get(&self.get(column, row)).is_some_and(|tile| tile.solid)
    }

    /// Whether a body overlaps any tile of this kind.
    pub fn touches(&self, body: &Body, tile: char) -> bool {
        self.over(body, |column, row| self.get(column, row) == tile)
    }

    fn over(&self, body: &Body, test: impl Fn(isize, isize) -> bool) -> bool {
        let size = self.size as f64;
        let range = |from: f64, length: f64| {
            (from / size).floor() as isize..((from + length) / size).ceil() as isize
        };
        range(body.y, body.height)
            .any(|row| range(body.x, body.width).any(|column| test(column, row)))
    }

    /// Move a body, stopping it at solid tiles. One axis at a time, so running
    /// into a wall while falling slides down it. Returns the sides it hit.
    pub fn move_body(&self, body: &mut Body, dx: f64, dy: f64) -> Hit {
        let mut hit = Hit::default();
        if !dx.is_finite() || !dy.is_finite() {
            return hit;
        }
        let size = self.size as f64;
        let solid = |body: &Body| self.over(body, |column, row| self.solid(column, row));
        // Flush against the tile it ran into.
        let stop = |at: f64, length: f64, by: f64| {
            if by > 0.0 {
                ((at + length) / size - 1.0).ceil() * size - length
            } else {
                ((at / size).floor() + 1.0) * size
            }
        };
        // In steps no longer than a tile, or something fast passes through a wall.
        let steps = (dx.abs().max(dy.abs()) / size).ceil().max(1.0);
        let Body { x, y, .. } = *body;
        for i in 1..=steps as u64 {
            let t = i as f64;
            if dx != 0.0 && !hit.left && !hit.right {
                body.x = x + dx * t / steps;
                if solid(body) {
                    body.x = stop(body.x, body.width, dx);
                    hit.right = dx > 0.0;
                    hit.left = dx < 0.0;
                }
            }
            if dy != 0.0 && !hit.top && !hit.bottom {
                body.y = y + dy * t / steps;
                if solid(body) {
                    body.y = stop(body.y, body.height, dy);
                    hit.bottom = dy > 0.0;
                    hit.top = dy < 0.0;
                }
            }
        }
        hit
    }

    /// Draw what the camera can see. `x` and `y` are the canvas's top left on
    /// the map.
    pub fn draw(&self, canvas: &mut PixelCanvas, x: f64, y: f64) {
        let size = self.size as isize;
        let ox = (x + 0.5).floor() as isize;
        let oy = (y + 0.5).floor() as isize;
        let range = |from: isize, length: usize| {
            from.div_euclid(size)..(from + length as isize + size - 1).div_euclid(size)
        };
        for row in range(oy, canvas.height) {
            for column in range(ox, canvas.width) {
                let Some(tile) = self.tiles.get(&self.get(column, row)) else { continue };
                let left = (column * size - ox) as f64;
                let top = (row * size - oy) as f64;
                if let Some(color) = tile.color {
                    canvas.fill_rect(left, top, size as f64, size as f64, color, 1.0);
                }
                if let Some(sprite) = &tile.sprite {
                    canvas.sprite(sprite, left, top, false);
                }
            }
        }
    }

    /// Where to put a view so a point is in the middle of it, without showing
    /// past the edges.
    pub fn follow(&self, x: f64, y: f64, width: f64, height: f64) -> (f64, f64) {
        let clamp = |at: f64, view: f64, tiles: usize| {
            let most = (tiles * self.size) as f64 - view;
            (at - view / 2.0).min(most.max(0.0)).max(0.0)
        };
        (clamp(x, width, self.columns), clamp(y, height, self.cells.len()))
    }
}

/// Do two bodies overlap?
pub fn overlaps(a: &Body, b: &Body) -> bool {
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}
