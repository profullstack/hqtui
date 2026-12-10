//! Full-color pixels, two to a cell.
//!
//! A half block paints its top half in the foreground and its bottom half in
//! the background, so a cell is two roughly square pixels of any color. Braille
//! gets eight dots from the same cell but only one color for all of them: use
//! that for lines, and this for pictures.

const std = @import("std");

const color_mod = @import("../color.zig");
const surface_mod = @import("../surface.zig");
const unicode = @import("../unicode.zig");

const Allocator = std.mem.Allocator;
const Color = color_mod.Color;
const Surface = surface_mod.Surface;

/// RGBA bytes, four per pixel, top row first.
pub const PixelImage = struct {
    width: usize,
    height: usize,
    data: []const u8,
};

fn float(n: anytype) f64 {
    return @floatFromInt(n);
}

/// A float as an index into 0..len, saturating at both ends.
fn clampIndex(value: f64, len: usize) usize {
    if (!(value > 0)) return 0;
    if (value >= float(len)) return len;
    return @intFromFloat(value);
}

pub const PixelCanvas = struct {
    allocator: Allocator,
    width: usize,
    height: usize,
    /// One color per pixel, row by row. `.default` is transparent.
    data: []Color,

    /// `height` is in pixels: twice the rows it will cover.
    pub fn init(allocator: Allocator, width: usize, height: usize) !PixelCanvas {
        const data = try allocator.alloc(Color, width * height);
        @memset(data, .default);
        return .{ .allocator = allocator, .width = width, .height = height, .data = data };
    }

    pub fn deinit(self: *PixelCanvas) void {
        self.allocator.free(self.data);
        self.* = undefined;
    }

    pub fn clear(self: *PixelCanvas, color: Color) void {
        @memset(self.data, color);
    }

    fn index(self: PixelCanvas, x: f64, y: f64) ?usize {
        const px = @floor(x);
        const py = @floor(y);
        if (!(px >= 0 and py >= 0 and px < float(self.width) and py < float(self.height))) return null;
        return @as(usize, @intFromFloat(py)) * self.width + @as(usize, @intFromFloat(px));
    }

    pub fn get(self: PixelCanvas, x: f64, y: f64) Color {
        return self.data[self.index(x, y) orelse return .default];
    }

    /// Set one pixel. Off the canvas is ignored; `alpha` under 1 mixes with what
    /// is there.
    pub fn set(self: *PixelCanvas, x: f64, y: f64, color: Color, alpha: f64) void {
        if (alpha <= 0) return;
        const i = self.index(x, y) orelse return;
        const under = self.data[i];
        self.data[i] = if (alpha >= 1 or under == .default) color else under.mix(color, alpha);
    }

    /// Add light: what sparks and beams do, rather than covering what is behind.
    pub fn add(self: *PixelCanvas, x: f64, y: f64, color: Color, amount: f64) void {
        const i = self.index(x, y) orelse return;
        const under = self.data[i];
        const lit = struct {
            fn f(a: u8, b: u8, by: f64) u8 {
                return @intFromFloat(std.math.clamp(float(a) + @floor(float(b) * by), 0, 255));
            }
        }.f;
        self.data[i] = Color.rgb(
            lit(under.red(), color.red(), amount),
            lit(under.green(), color.green(), amount),
            lit(under.blue(), color.blue(), amount),
        );
    }

    pub fn fillRect(self: *PixelCanvas, x: f64, y: f64, width: f64, height: f64, color: Color, alpha: f64) void {
        const x1 = clampIndex(@floor(x) + @floor(width), self.width);
        const y1 = clampIndex(@floor(y) + @floor(height), self.height);
        for (clampIndex(@floor(y), self.height)..@max(y1, clampIndex(@floor(y), self.height))) |py| {
            for (clampIndex(@floor(x), self.width)..@max(x1, clampIndex(@floor(x), self.width))) |px| {
                self.set(float(px), float(py), color, alpha);
            }
        }
    }

    pub fn line(self: *PixelCanvas, x0: f64, y0: f64, x1: f64, y1: f64, color: Color, alpha: f64) void {
        for ([_]f64{ x0, y0, x1, y1 }) |v| if (!std.math.isFinite(v)) return;
        const steps = @max(@abs(@floor(x1) - @floor(x0)), @abs(@floor(y1) - @floor(y0)));
        // A coordinate that ran away must not draw for a minute, off the screen.
        if (steps > float((self.width + self.height) * 8)) return;
        for (0..@as(usize, @intFromFloat(steps)) + 1) |i| {
            const t = if (steps == 0) 0 else float(i) / steps;
            self.set(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, color, alpha);
        }
    }

    /// A filled disc.
    pub fn disc(self: *PixelCanvas, cx: f64, cy: f64, radius: f64, color: Color, alpha: f64) void {
        if (!(radius >= 0)) return;
        const y0 = clampIndex(@floor(cy - radius), self.height);
        const x0 = clampIndex(@floor(cx - radius), self.width);
        const y1 = clampIndex(@floor(cy + radius) + 1, self.height);
        const x1 = clampIndex(@floor(cx + radius) + 1, self.width);
        for (y0..@max(y0, y1)) |y| {
            for (x0..@max(x0, x1)) |x| {
                const dx = float(x) + 0.5 - cx;
                const dy = float(y) + 0.5 - cy;
                if (dx * dx + dy * dy <= radius * radius) self.set(float(x), float(y), color, alpha);
            }
        }
    }

    /// Copy a picture on, scaled to fit the canvas with its shape kept.
    pub fn image(self: *PixelCanvas, picture: PixelImage) void {
        self.imageIn(picture, 0, 0, float(self.width), float(self.height));
    }

    /// `image`, inside a rectangle.
    pub fn imageIn(self: *PixelCanvas, picture: PixelImage, x: f64, y: f64, width: f64, height: f64) void {
        const iw = picture.width;
        const ih = picture.height;
        if (iw == 0 or ih == 0 or picture.data.len < iw * ih * 4) return;
        const scale = @min(width / float(iw), height / float(ih));
        if (!std.math.isFinite(scale)) return;
        const w = @max(1, @floor(float(iw) * scale));
        const h = @max(1, @floor(float(ih) * scale));
        const left = @floor(x + (width - w) / 2);
        const top = @floor(y + (height - h) / 2);
        // Only the pixels that land on the canvas are worth averaging.
        for (clampIndex(top, self.height)..@max(clampIndex(top, self.height), clampIndex(top + h, self.height))) |cy| {
            // Averaged over the source pixels each one covers: picking a single
            // one turns a shrunk photo into noise.
            const py = float(cy) - top;
            const sy0: usize = @intFromFloat(@floor(py * float(ih) / h));
            const sy1 = @min(ih, @max(sy0 + 1, @as(usize, @intFromFloat(@floor((py + 1) * float(ih) / h)))));
            for (clampIndex(left, self.width)..@max(clampIndex(left, self.width), clampIndex(left + w, self.width))) |cx| {
                const px = float(cx) - left;
                const sx0: usize = @intFromFloat(@floor(px * float(iw) / w));
                const sx1 = @min(iw, @max(sx0 + 1, @as(usize, @intFromFloat(@floor((px + 1) * float(iw) / w)))));
                var sum = [_]u64{0} ** 3;
                var a: u64 = 0;
                for (sy0..sy1) |sy| {
                    for (sx0..sx1) |sx| {
                        const pixel = picture.data[(sy * iw + sx) * 4 ..][0..4];
                        for (&sum, pixel[0..3]) |*channel, value| channel.* += @as(u64, value) * pixel[3];
                        a += pixel[3];
                    }
                }
                if (a == 0) continue;
                const color = Color.rgb(@intCast(sum[0] / a), @intCast(sum[1] / a), @intCast(sum[2] / a));
                const opacity = float(a) / float(255 * (sy1 - sy0) * (sx1 - sx0));
                self.set(float(cx), float(cy), color, opacity);
            }
        }
    }
};

/// Put a canvas on the screen. Transparent pixels leave the cell's background
/// alone.
pub fn drawPixels(s: Surface, canvas: PixelCanvas, x: isize, y: isize) void {
    for (0..(canvas.height + 1) / 2) |row| {
        for (0..canvas.width) |col| {
            const top = canvas.data[row * 2 * canvas.width + col];
            const below: Color = if (row * 2 + 1 < canvas.height)
                canvas.data[(row * 2 + 1) * canvas.width + col]
            else
                .default;
            if (top == .default and below == .default) continue;
            const cx = x + @as(isize, @intCast(col));
            const cy = y + @as(isize, @intCast(row));
            if (top == below) {
                s.char(cx, cy, ' ', .{ .bg = top });
            } else if (top == .default) {
                // A lower half block, rather than an upper one over a
                // background that would have to be guessed.
                s.char(cx, cy, '▄', .{ .fg = below });
            } else {
                s.char(cx, cy, '▀', .{ .fg = top, .bg = if (below == .default) null else below });
            }
        }
    }
}

/// Where a shader is being asked about: the pixel, the seconds, and the size.
pub const ShaderPoint = struct { x: usize, y: usize, time: f64, width: usize, height: usize };

/// A color for every pixel, from a function of where it is and when.
pub const Shader = struct {
    ctx: ?*anyopaque = null,
    call: *const fn (?*anyopaque, ShaderPoint) Color,

    pub fn with(ctx: anytype, comptime f: fn (@TypeOf(ctx), ShaderPoint) Color) Shader {
        const Shim = struct {
            fn call(erased: ?*anyopaque, at: ShaderPoint) Color {
                return f(@ptrCast(@alignCast(erased)), at);
            }
        };
        return .{ .ctx = @ptrCast(@constCast(ctx)), .call = Shim.call };
    }

    pub fn plain(comptime f: fn (ShaderPoint) Color) Shader {
        const Shim = struct {
            fn call(_: ?*anyopaque, at: ShaderPoint) Color {
                return f(at);
            }
        };
        return .{ .call = Shim.call };
    }
};

pub fn drawShader(allocator: Allocator, s: Surface, time: f64, shader: Shader) !void {
    var canvas = try PixelCanvas.init(allocator, s.width(), s.height() * 2);
    defer canvas.deinit();
    for (0..canvas.height) |y| {
        for (0..canvas.width) |x| {
            canvas.data[y * canvas.width + x] = shader.call(shader.ctx, .{
                .x = x,
                .y = y,
                .time = time,
                .width = canvas.width,
                .height = canvas.height,
            });
        }
    }
    drawPixels(s, canvas, 0, 0);
}

// ------------------------------------------------------------------- sprites

pub const Sprite = struct {
    width: usize,
    height: usize,
    /// Row by row; `.default` is transparent.
    data: []const Color,
};

pub const PaletteColor = struct { char: u21, color: Color };

/// Text as a grid of characters, short rows padded with spaces.
fn grid(allocator: Allocator, rows: []const []const u8) !struct { width: usize, cells: []u21 } {
    var width: usize = 0;
    for (rows) |row| {
        var i: usize = 0;
        var n: usize = 0;
        while (i < row.len) : (n += 1) i += unicode.codepointAt(row, i).len;
        width = @max(width, n);
    }
    const cells = try allocator.alloc(u21, width * rows.len);
    @memset(cells, ' ');
    for (rows, 0..) |row, y| {
        var i: usize = 0;
        var x: usize = 0;
        while (i < row.len) : (x += 1) {
            const c = unicode.codepointAt(row, i);
            cells[y * width + x] = @truncate(c.cp);
            i += c.len;
        }
    }
    return .{ .width = width, .cells = cells };
}

/// Pixel art from text: each character is looked up in the palette, and one
/// that is not in it (a space, usually) is transparent. The caller owns `data`.
pub fn createSprite(allocator: Allocator, rows: []const []const u8, palette: []const PaletteColor) !Sprite {
    const text = try grid(allocator, rows);
    defer allocator.free(text.cells);
    const data = try allocator.alloc(Color, text.cells.len);
    for (data, text.cells) |*pixel, char| {
        pixel.* = for (palette) |entry| {
            if (entry.char == char) break entry.color;
        } else .default;
    }
    return .{ .width = text.width, .height = rows.len, .data = data };
}

pub fn drawSprite(canvas: *PixelCanvas, sprite: Sprite, x: f64, y: f64, flip: bool) void {
    const left = @floor(x + 0.5);
    const top = @floor(y + 0.5);
    for (0..sprite.height) |sy| {
        for (0..sprite.width) |sx| {
            const color = sprite.data[sy * sprite.width + if (flip) sprite.width - 1 - sx else sx];
            if (color != .default) canvas.set(left + float(sx), top + float(sy), color, 1);
        }
    }
}

// ------------------------------------------------------------------- tilemap

pub const Tile = struct {
    /// The character it has in the map.
    char: u21,
    /// Drawn in every cell of the tile's kind. Without one the tile is empty.
    color: ?Color = null,
    sprite: ?Sprite = null,
    solid: bool = false,
};

/// A box in pixels, for things that move.
pub const Box = struct { x: f64, y: f64, width: f64, height: f64 };

/// Do two boxes overlap?
pub fn overlaps(a: Box, b: Box) bool {
    return a.x < b.x + b.width and b.x < a.x + a.width and
        a.y < b.y + b.height and b.y < a.y + a.height;
}

/// Which sides of a box ran into something.
pub const Hit = packed struct(u4) {
    left: bool = false,
    right: bool = false,
    top: bool = false,
    bottom: bool = false,

    pub fn bits(self: Hit) u4 {
        return @bitCast(self);
    }
};

pub const Place = struct { column: usize, row: usize };
pub const Camera = struct { x: f64, y: f64 };

pub const Tilemap = struct {
    allocator: Allocator,
    columns: usize,
    rows: usize,
    tiles: []const Tile,
    /// Pixels to a side.
    size: f64,
    cells: []u21,

    /// A map drawn as text, one character to a tile, `size` pixels to a side.
    /// `tiles` is borrowed.
    pub fn init(allocator: Allocator, rows: []const []const u8, tiles: []const Tile, size: usize) !Tilemap {
        const text = try grid(allocator, rows);
        return .{
            .allocator = allocator,
            .columns = text.width,
            .rows = rows.len,
            .tiles = tiles,
            .size = float(@max(1, size)),
            .cells = text.cells,
        };
    }

    pub fn deinit(self: *Tilemap) void {
        self.allocator.free(self.cells);
        self.* = undefined;
    }

    fn index(self: Tilemap, column: isize, row: isize) ?usize {
        if (column < 0 or row < 0) return null;
        const c: usize = @intCast(column);
        const r: usize = @intCast(row);
        return if (c < self.columns and r < self.rows) r * self.columns + c else null;
    }

    /// The character at a place; a space off the map.
    pub fn get(self: Tilemap, column: isize, row: isize) u21 {
        return self.cells[self.index(column, row) orelse return ' '];
    }

    pub fn set(self: *Tilemap, column: isize, row: isize, tile: u21) void {
        self.cells[self.index(column, row) orelse return] = tile;
    }

    /// Every place a tile appears, for spawning what the map marks.
    pub fn find(self: Tilemap, allocator: Allocator, tile: u21) ![]Place {
        var out: std.ArrayList(Place) = .empty;
        for (self.cells, 0..) |cell, i| {
            if (cell == tile) try out.append(allocator, .{ .column = i % self.columns, .row = i / self.columns });
        }
        return out.toOwnedSlice(allocator);
    }

    fn tileAt(self: Tilemap, column: isize, row: isize) ?Tile {
        const char = self.get(column, row);
        for (self.tiles) |tile| if (tile.char == char) return tile;
        return null;
    }

    pub fn solid(self: Tilemap, column: isize, row: isize) bool {
        return if (self.tileAt(column, row)) |tile| tile.solid else false;
    }

    /// Whether a box overlaps any tile of this kind.
    pub fn touches(self: Tilemap, box: Box, tile: u21) bool {
        return self.over(box, tile);
    }

    /// The tiles a span of pixels covers, as [first, last). Everything past the
    /// edge of the map is alike, so one tile of it stands for all of it.
    fn covered(self: Tilemap, at: f64, length: f64, tiles: usize) [2]isize {
        const first = @floor(at / self.size);
        const last = @ceil((at + length) / self.size);
        if (!(last > first)) return .{ 0, 0 };
        const edge = float(tiles);
        return .{
            @intFromFloat(std.math.clamp(first, -1, edge)),
            @intFromFloat(std.math.clamp(last, 0, edge + 1)),
        };
    }

    /// Whether a box is over a given tile, or over anything solid.
    fn over(self: Tilemap, box: Box, tile: ?u21) bool {
        const ys = self.covered(box.y, box.height, self.rows);
        const xs = self.covered(box.x, box.width, self.columns);
        var row = ys[0];
        while (row < ys[1]) : (row += 1) {
            var column = xs[0];
            while (column < xs[1]) : (column += 1) {
                const found = if (tile) |char| self.get(column, row) == char else self.solid(column, row);
                if (found) return true;
            }
        }
        return false;
    }

    /// Move a box, stopping it at solid tiles. One axis at a time, so running
    /// into a wall while falling slides down it. Returns the sides it hit.
    pub fn move(self: Tilemap, box: *Box, dx: f64, dy: f64) Hit {
        var hit: Hit = .{};
        if (!std.math.isFinite(dx) or !std.math.isFinite(dy)) return hit;
        // In steps no longer than a tile, or something fast passes through a wall.
        const steps = @max(1, @ceil(@max(@abs(dx), @abs(dy)) / self.size));
        const x = box.x;
        const y = box.y;
        var i: f64 = 1;
        while (i <= steps) : (i += 1) {
            if (dx != 0 and !hit.left and !hit.right) {
                box.x = x + dx * i / steps;
                if (self.over(box.*, null)) {
                    box.x = self.stop(box.x, box.width, dx > 0);
                    if (dx > 0) hit.right = true else hit.left = true;
                }
            }
            if (dy != 0 and !hit.top and !hit.bottom) {
                box.y = y + dy * i / steps;
                if (self.over(box.*, null)) {
                    box.y = self.stop(box.y, box.height, dy > 0);
                    if (dy > 0) hit.bottom = true else hit.top = true;
                }
            }
        }
        return hit;
    }

    /// Where a span that ran into a tile comes to rest against it.
    fn stop(self: Tilemap, at: f64, length: f64, forward: bool) f64 {
        return if (forward)
            @ceil((at + length) / self.size - 1) * self.size - length
        else
            (@floor(at / self.size) + 1) * self.size;
    }

    /// Draw what the camera can see. `x` and `y` are the canvas's top-left on
    /// the map.
    pub fn draw(self: Tilemap, canvas: *PixelCanvas, x: f64, y: f64) void {
        const ox = @floor(x + 0.5);
        const oy = @floor(y + 0.5);
        const ys = self.covered(oy, float(canvas.height), self.rows);
        const xs = self.covered(ox, float(canvas.width), self.columns);
        var row = ys[0];
        while (row < ys[1]) : (row += 1) {
            var column = xs[0];
            while (column < xs[1]) : (column += 1) {
                const tile = self.tileAt(column, row) orelse continue;
                const left = float(column) * self.size - ox;
                const top = float(row) * self.size - oy;
                if (tile.color) |color| canvas.fillRect(left, top, self.size, self.size, color, 1);
                if (tile.sprite) |sprite| drawSprite(canvas, sprite, left, top, false);
            }
        }
    }

    /// Where to put a view so a point is in the middle of it, without showing
    /// past the edges.
    pub fn follow(self: Tilemap, x: f64, y: f64, width: f64, height: f64) Camera {
        const within = struct {
            fn f(value: f64, most: f64) f64 {
                return @max(0, @min(value, @max(0, most)));
            }
        }.f;
        return .{
            .x = within(x - width / 2, float(self.columns) * self.size - width),
            .y = within(y - height / 2, float(self.rows) * self.size - height),
        };
    }
};
