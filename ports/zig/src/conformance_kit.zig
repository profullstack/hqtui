//! Replays `kit.json`: motion, filtering, keymaps, Markdown, pixels and form
//! controls, as the TypeScript reference does them. A position in a string is
//! given there as the text before it, and floats are compared to 1e-6.

const std = @import("std");

const buffer_mod = @import("buffer.zig");
const color_mod = @import("color.zig");
const conformance = @import("conformance.zig");
const filter = @import("filter.zig");
const graphics = @import("graphics.zig");
const input = @import("input.zig");
const keymap = @import("keymap.zig");
const layout = @import("layout.zig");
const markdown = @import("markdown.zig");
const motion = @import("motion.zig");
const richtext = @import("richtext.zig");
const surface_mod = @import("surface.zig");
const testing = @import("testing.zig");
const theme_mod = @import("theme.zig");
const ui = @import("ui.zig");
const unicode = @import("unicode.zig");
const w = @import("widgets.zig");

const Color = color_mod.Color;
const FrameBuffer = buffer_mod.FrameBuffer;
const Json = std.json.Value;
const Surface = surface_mod.Surface;

const arr = conformance.arrOf;
const flag = conformance.boolOf;
const get = conformance.getOf;
const has = conformance.hasOf;
const str = conformance.strOf;
const usz = conformance.uszOf;

const expect = std.testing.expect;
const expectEqual = std.testing.expectEqual;
const expectEqualStrings = std.testing.expectEqualStrings;

fn num(v: Json) f64 {
    return switch (v) {
        .float => |f| f,
        .integer => |i| @floatFromInt(i),
        else => std.math.nan(f64),
    };
}

fn numOr(v: Json, key: []const u8, default: f64) f64 {
    return if (has(v, key)) num(get(v, key)) else default;
}

fn near(expected: Json, actual: f64) !void {
    try std.testing.expectApproxEqAbs(num(expected), actual, 1e-6);
}

fn colorOf(v: Json) Color {
    return Color.fromRaw(@intCast(usz(v)));
}

/// Everything a test needs: the fixture, and an arena that lets it be careless.
const Kit = struct {
    arena: std.heap.ArenaAllocator,
    root: Json = .null,

    fn load(self: *Kit, section: []const u8) !Json {
        const parsed = try conformance.fixtureFor(self.arena.allocator(), "kit");
        self.root = parsed.value;
        const found = get(self.root, section);
        try expect(found != .null);
        return found;
    }
};

fn kit() Kit {
    return .{ .arena = .init(std.testing.allocator) };
}

fn strings(a: std.mem.Allocator, v: Json) ![]const []const u8 {
    const out = try a.alloc([]const u8, arr(v).len);
    for (out, arr(v)) |*slot, item| slot.* = str(item);
    return out;
}

/// A frame the way the generator makes one.
fn frame(a: std.mem.Allocator, result: Json, theme: *theme_mod.Theme) !Surface {
    theme.* = theme_mod.resolve(str(get(result, "theme")));
    const buffer = try a.create(FrameBuffer);
    buffer.* = try FrameBuffer.init(a, usz(get(result, "width")), usz(get(result, "height")));
    buffer.clear(theme.background, theme.foreground);
    return Surface.root(buffer, theme);
}

/// Compare a frame with its run-length rows of [count, text, fg, bg, attrs].
fn compare(name: []const u8, case: usize, result: Json, s: Surface) !void {
    const buffer = s.buffer;
    for (arr(get(result, "rows")), 0..) |row, y| {
        var x: usize = 0;
        for (arr(row)) |run| {
            const want = arr(run);
            for (0..usz(want[0])) |_| {
                const i = buffer.index(x, y);
                var buf: [4]u8 = undefined;
                const value = buffer.chars[i];
                // The tail of a wide character is nothing here and "" there.
                const text = if (value == unicode.continuation) "" else unicode.cellText(value, &buf);
                const tail = value == unicode.continuation and (str(want[1]).len == 0 or std.mem.eql(u8, str(want[1]), " "));
                if ((!tail and !std.mem.eql(u8, text, str(want[1]))) or buffer.fg[i] != colorOf(want[2]) or
                    buffer.bg[i] != colorOf(want[3]) or buffer.attrs[i].bits() != usz(want[4]))
                {
                    std.debug.print("{s} {d} at {d},{d}: want '{s}' {x} {x} {d}, got '{s}' {x} {x} {d}\n", .{
                        name, case,               x,                  y,                      str(want[1]), usz(want[2]), usz(want[3]), usz(want[4]),
                        text, buffer.fg[i].raw(), buffer.bg[i].raw(), buffer.attrs[i].bits(),
                    });
                    return error.KitMismatch;
                }
                x += 1;
            }
        }
        try expectEqual(buffer.width, x);
    }
}

fn keyEvent(k: []const u8) input.KeyEvent {
    const plus = std.mem.lastIndexOfScalar(u8, k, '+');
    const name = if (plus) |at| k[at + 1 ..] else k;
    const single = plus == null and (std.unicode.utf8CountCodepoints(name) catch 0) == 1;
    return .{
        .name = name,
        .key = k,
        .ctrl = std.mem.startsWith(u8, k, "ctrl+"),
        .alt = std.mem.startsWith(u8, k, "alt+"),
        .shift = std.mem.startsWith(u8, k, "shift+"),
        .char = if (single) name else if (std.mem.eql(u8, k, "space")) " " else null,
    };
}

// -------------------------------------------------------------------- motion

fn steps(thing: anytype, list: Json) !void {
    for (arr(list)) |step| {
        const op = str(get(step, "op"));
        const value = num(get(step, "value"));
        if (std.mem.eql(u8, op, "to")) thing.to(value) else if (std.mem.eql(u8, op, "set")) thing.set(value) else _ = thing.update(value);
        try near(get(step, "at"), thing.value);
        try expectEqual(flag(get(step, "moving")), thing.moving());
    }
}

test "kit: motion" {
    var k = kit();
    defer k.arena.deinit();
    const section = try k.load("motion");
    for (arr(get(section, "easings"))) |easing| {
        const ease = motion.easings.named(str(get(easing, "name"))).?;
        for (arr(get(easing, "at"))) |pair| try near(arr(pair)[1], ease(num(arr(pair)[0])));
    }
    for (arr(get(section, "springs"))) |case| {
        const o = get(case, "options");
        var spring = motion.Spring.init(0, .{
            .stiffness = numOr(o, "stiffness", 170),
            .damping = numOr(o, "damping", 26),
            .mass = numOr(o, "mass", 1),
            .precision = numOr(o, "precision", 0.01),
        });
        try steps(&spring, get(case, "steps"));
    }
    for (arr(get(section, "transitions"))) |case| {
        const o = get(case, "options");
        var transition = motion.Transition.init(0, .{
            .duration = numOr(o, "duration", 0.25),
            .easing = motion.easings.named(str(get(o, "easing"))) orelse motion.easings.easeOut,
        });
        try steps(&transition, get(case, "steps"));
    }
    for (arr(get(section, "fixedSteps"))) |case| {
        var clock = motion.FixedStep.init(num(get(case, "rate")));
        clock.most = num(get(case, "most"));
        var ticks: usize = 0;
        for (arr(get(case, "updates"))) |update| {
            const alpha = clock.update(num(get(update, "seconds")), &ticks, struct {
                fn tick(n: *usize, _: f64) void {
                    n.* += 1;
                }
            }.tick);
            try expectEqual(usz(get(update, "ticks")), ticks);
            try near(get(update, "alpha"), alpha);
        }
    }
}

// -------------------------------------------------------------------- filter

test "kit: filter" {
    var k = kit();
    defer k.arena.deinit();
    const a = k.arena.allocator();
    const section = try k.load("filter");
    for (arr(get(section, "find"))) |case| {
        const text = str(get(case, "text"));
        const want = get(case, "match");
        const match = filter.findMatch(text, str(get(case, "query")));
        try expectEqual(want != .null, match != null);
        const found = match orelse continue;
        try expectEqualStrings(str(get(want, "before")), text[0..found.start]);
        try expectEqualStrings(str(get(want, "matched")), text[found.start..found.end]);
    }
    for (arr(get(section, "highlight"))) |case| {
        const line = try filter.highlightMatches(a, str(get(case, "text")), str(get(case, "query")), .{ .attrs = .bold_only }, .{});
        const want = arr(get(case, "spans"));
        try expectEqual(want.len, line.len);
        for (want, line) |pair, span| {
            try expectEqualStrings(str(arr(pair)[0]), span.text);
            try expectEqual(flag(arr(pair)[1]), span.style.attrs != null);
        }
    }
    for (arr(get(section, "fuzzy"))) |case| {
        const text = str(get(case, "text"));
        const want = get(case, "match");
        const match = try filter.fuzzyMatch(a, text, str(get(case, "query")));
        try expectEqual(want != .null, match != null);
        const found = match orelse continue;
        try expectEqual(conformance.i64Of(get(want, "score")), found.score);
        const before = arr(get(want, "before"));
        try expectEqual(before.len, found.indices.len);
        for (before, found.indices) |prefix, index| try expectEqualStrings(str(prefix), text[0..index]);
    }
    for (arr(get(section, "fuzzyFilter"))) |case| {
        const out = try filter.fuzzyFilter(a, try strings(a, get(case, "items")), str(get(case, "query")));
        const want = arr(get(case, "out"));
        try expectEqual(want.len, out.len);
        for (want, out) |item, got| try expectEqualStrings(str(item), got);
    }
    const lines = try strings(a, get(section, "lines"));
    var narrowing = filter.LineFilter.init(a);
    for (arr(get(section, "lineFilter"))) |case| {
        const done = try narrowing.update(lines, str(get(case, "query")), usz(get(case, "budget")));
        try expectEqual(flag(get(case, "done")), done);
        try expectEqual(usz(get(case, "count")), narrowing.count());
        if (narrowing.count() == 0) continue;
        try expectEqual(usz(get(case, "first")), narrowing.at(0));
        try expectEqual(usz(get(case, "last")), narrowing.at(narrowing.count() - 1));
    }
}

test "kit: searches free what they allocate, and survive bad UTF-8" {
    const a = std.testing.allocator;
    const out = try filter.fuzzyFilter(a, &.{ "src/mail/main.ts", "nothing", "\xff\xfemain\xe6" }, "main");
    defer a.free(out);
    try expectEqual(@as(usize, 2), out.len);
    const line = try filter.highlightMatches(a, "Éa ÉA", "éa", .{}, .{});
    defer a.free(line);
    try expectEqual(@as(usize, 3), line.len);
    var lines = filter.LineFilter.init(a);
    defer lines.deinit();
    try expect(try lines.update(&.{ "one", "two" }, "o", 9));
    try expect(try lines.update(&.{ "one", "two" }, "on", 9));
    try expectEqual(@as(usize, 1), lines.count());
}

// -------------------------------------------------------------------- keymap

test "kit: keymap" {
    var k = kit();
    defer k.arena.deinit();
    const a = k.arena.allocator();
    const section = try k.load("keymap");
    var bindings: std.ArrayList(keymap.Binding) = .empty;
    for (arr(get(section, "bindings"))) |binding| {
        const keys = get(binding, "keys");
        try bindings.append(a, .{
            .keys = if (keys == .array) try strings(a, keys) else try a.dupe([]const u8, &.{str(keys)}),
            .action = str(get(binding, "action")),
            .help = str(get(binding, "help")),
            .scope = if (has(binding, "scope")) str(get(binding, "scope")) else keymap.global_scope,
        });
    }
    for (arr(get(section, "cases"))) |case| {
        var map = keymap.Keymap.init(a, bindings.items);
        for (arr(get(case, "disabled"))) |scope| try map.setScope(str(scope), false);
        const scopes = try strings(a, get(case, "scopes"));
        for (arr(get(case, "matches"))) |match| {
            const action = map.match(keyEvent(str(get(match, "key"))), scopes);
            try expectEqual(get(match, "action") != .null, action != null);
            try expectEqualStrings(str(get(match, "action")), action orelse "");
        }
        const want = arr(get(case, "help"));
        const help = try map.help(a, scopes);
        try expectEqual(want.len, help.len);
        for (want, help) |entry, got| {
            try expectEqualStrings(str(get(entry, "keys")), got.keys);
            try expectEqualStrings(str(get(entry, "help")), got.help);
        }
    }
    const never = struct {
        fn f(yes: *const bool) bool {
            return yes.*;
        }
    }.f;
    const no = false;
    const map = keymap.Keymap.init(a, &.{.{ .keys = &.{"z"}, .action = "zap", .help = "Zap", .when = .with(&no, never) }});
    try expect(map.match(keyEvent("z"), &.{}) == null);
}

// ------------------------------------------------------------------ markdown

test "kit: markdown" {
    var k = kit();
    defer k.arena.deinit();
    const a = k.arena.allocator();
    const section = try k.load("markdown");
    for (arr(section), 0..) |case, n| {
        errdefer std.debug.print("markdown case {d}, width {d}: {s}\n", .{ n, usz(get(case, "width")), str(get(case, "source")) });
        const theme = theme_mod.resolve(str(get(case, "theme")));
        const lines = try markdown.markdownLines(a, str(get(case, "source")), usz(get(case, "width")), &theme);
        const want = arr(get(case, "lines"));
        try expectEqual(want.len, lines.len);
        for (want, lines) |want_line, line| {
            try expectEqual(arr(want_line).len, line.len);
            for (arr(want_line), line) |want_span, span| {
                const v = arr(want_span);
                const style = richtext.spanStyle(span, .{});
                try expectEqualStrings(str(v[0]), span.text);
                try expectEqual(colorOf(v[1]), style.fg orelse .default);
                try expectEqual(colorOf(v[2]), style.bg orelse .default);
                try expectEqual(usz(v[3]), style.attrs.?.bits());
            }
        }
    }
}

test "kit: hostile markdown neither crashes nor hangs" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    for ([_][]const u8{ "*", "[", "> ", "`", "**a ", "_a", "|", "[a](", "*a **b ", "\xff", "(", "- ", "#" }) |piece| {
        const source = try richtext.repeat(a, piece, 4000);
        _ = try markdown.markdownLines(a, source, 40, &theme_mod.dark);
    }
}

// -------------------------------------------------------------------- pixels

const Scene = struct { sprite: graphics.Sprite, map: graphics.Tilemap };

fn pixelScene(a: std.mem.Allocator, section: Json) !Scene {
    var palette: std.ArrayList(graphics.PaletteColor) = .empty;
    var entries = get(get(section, "sprite"), "palette").object.iterator();
    while (entries.next()) |entry| {
        try palette.append(a, .{ .char = entry.key_ptr.*[0], .color = colorOf(entry.value_ptr.*) });
    }
    const sprite = try graphics.createSprite(a, try strings(a, get(get(section, "sprite"), "rows")), palette.items);
    const spec = get(section, "map");
    var tiles: std.ArrayList(graphics.Tile) = .empty;
    for (arr(get(spec, "tiles"))) |tile| try tiles.append(a, .{
        .char = str(get(tile, "char"))[0],
        .solid = flag(get(tile, "solid")),
        .color = if (has(tile, "color")) colorOf(get(tile, "color")) else null,
        .sprite = if (flag(get(tile, "sprite"))) sprite else null,
    });
    return .{
        .sprite = sprite,
        .map = try graphics.Tilemap.init(a, try strings(a, get(spec, "rows")), tiles.items, usz(get(spec, "size"))),
    };
}

fn boxOf(v: Json) graphics.Box {
    const n = arr(v);
    return .{ .x = num(n[0]), .y = num(n[1]), .width = num(n[2]), .height = num(n[3]) };
}

test "kit: pixels" {
    var k = kit();
    defer k.arena.deinit();
    const a = k.arena.allocator();
    const section = try k.load("pixels");
    const scene = try pixelScene(a, section);
    var theme: theme_mod.Theme = undefined;

    for (arr(get(section, "scenes")), 0..) |case, i| {
        const result = get(case, "result");
        const s = try frame(a, result, &theme);
        var px = try graphics.PixelCanvas.init(a, s.width(), s.height() * 2);
        for (arr(get(case, "ops"))) |op| {
            const name = str(arr(op)[0]);
            const v = arr(op)[1..];
            var n = [_]f64{0} ** 6;
            for (n[0..v.len], v) |*slot, value| slot.* = num(value);
            const eq = std.mem.eql;
            if (eq(u8, name, "set")) px.set(n[0], n[1], colorOf(v[2]), n[3]) else if (eq(u8, name, "add")) px.add(n[0], n[1], colorOf(v[2]), n[3]) else if (eq(u8, name, "fillRect")) px.fillRect(n[0], n[1], n[2], n[3], colorOf(v[4]), n[5]) else if (eq(u8, name, "line")) px.line(n[0], n[1], n[2], n[3], colorOf(v[4]), n[5]) else if (eq(u8, name, "disc")) px.disc(n[0], n[1], n[2], colorOf(v[3]), n[4]) else if (eq(u8, name, "clear")) px.clear(colorOf(v[0])) else if (eq(u8, name, "sprite")) graphics.drawSprite(&px, scene.sprite, n[0], n[1], n[2] == 1) else if (eq(u8, name, "map")) scene.map.draw(&px, n[0], n[1]) else return error.UnknownOp;
        }
        graphics.drawPixels(s, px, 0, 0);
        try compare("pixels", i, result, s);
    }
    for (arr(get(section, "images")), 0..) |case, i| {
        const picture = get(case, "image");
        const data = try a.alloc(u8, arr(get(picture, "data")).len);
        for (data, arr(get(picture, "data"))) |*byte, v| byte.* = @intCast(usz(v));
        const s = try frame(a, get(case, "result"), &theme);
        var px = try graphics.PixelCanvas.init(a, s.width(), s.height() * 2);
        px.image(.{ .width = usz(get(picture, "width")), .height = usz(get(picture, "height")), .data = data });
        graphics.drawPixels(s, px, 0, 0);
        try compare("image", i, get(case, "result"), s);
    }
    {
        const case = get(section, "shader");
        const s = try frame(a, get(case, "result"), &theme);
        try graphics.drawShader(a, s, num(get(case, "time")), .plain(struct {
            fn f(p: graphics.ShaderPoint) Color {
                return Color.rgb(@intCast(p.x * 10), @intCast(p.y * 20), @intFromFloat(p.time * 30));
            }
        }.f));
        try compare("shader", 0, get(case, "result"), s);
    }
    for (arr(get(section, "moves"))) |case| {
        var box = boxOf(get(case, "body"));
        const by = arr(get(case, "by"));
        const hit = scene.map.move(&box, num(by[0]), num(by[1]));
        try expectEqual(usz(get(case, "hit")), hit.bits());
        try near(get(case, "x"), box.x);
        try near(get(case, "y"), box.y);
    }
    const places = try scene.map.find(a, '@');
    try expectEqual(arr(get(section, "find")).len, places.len);
    for (arr(get(section, "find")), places) |want, place| {
        try expectEqual(usz(get(want, "column")), place.column);
        try expectEqual(usz(get(want, "row")), place.row);
    }
    for (arr(get(section, "follow"))) |case| {
        const at = scene.map.follow(num(get(case, "x")), num(get(case, "y")), num(get(case, "width")), num(get(case, "height")));
        try near(get(get(case, "at"), "x"), at.x);
        try near(get(get(case, "at"), "y"), at.y);
    }
    for (arr(get(section, "overlaps"))) |case| {
        try expectEqual(flag(get(case, "out")), graphics.overlaps(boxOf(get(case, "a")), boxOf(get(case, "b"))));
    }
}

test "kit: pixels off the canvas, or not numbers, are ignored" {
    var px = try graphics.PixelCanvas.init(std.testing.allocator, 4, 4);
    defer px.deinit();
    const nan = std.math.nan(f64);
    for ([_]f64{ nan, std.math.inf(f64), -1e300, 1e300 }) |v| {
        px.set(v, v, .hex(1), 1);
        px.add(v, v, .hex(1), 1);
        px.line(v, 0, 0, v, .hex(1), 1);
        px.disc(v, v, 2, .hex(1), 1);
        px.fillRect(v, v, 2, 2, .hex(1), 1);
        px.imageIn(.{ .width = 1, .height = 1, .data = &.{ 1, 2, 3, 255 } }, v, v, 2, 2);
    }
    for (px.data) |color| try expectEqual(Color.default, color);
}

// --------------------------------------------------------------------- forms

fn rangeOf(v: Json) w.SliderRange {
    return .{ .min = numOr(v, "min", 0), .max = numOr(v, "max", 100), .step = numOr(v, "step", 1) };
}

fn sliderOf(v: Json) w.SliderOptions {
    return .{
        .value = num(get(v, "value")),
        .range = rangeOf(v),
        .label = str(get(v, "label")),
        .focused = flag(get(v, "focused")),
        .disabled = flag(get(v, "disabled")),
    };
}

fn choicesOf(a: std.mem.Allocator, v: Json) ![]w.Choice {
    const out = try a.alloc(w.Choice, arr(v).len);
    for (out, arr(v)) |*slot, item| slot.* = .{
        .label = str(get(item, "label")),
        .hint = str(get(item, "hint")),
        .disabled = flag(get(item, "disabled")),
    };
    return out;
}

fn indices(a: std.mem.Allocator, v: Json) ![]usize {
    const out = try a.alloc(usize, arr(v).len);
    for (out, arr(v)) |*slot, item| slot.* = usz(item);
    return out;
}

test "kit: sliders and choices" {
    var k = kit();
    defer k.arena.deinit();
    const a = k.arena.allocator();
    const section = try k.load("forms");
    var theme: theme_mod.Theme = undefined;

    for (arr(get(section, "sliderKeys"))) |case| {
        for (arr(get(case, "out"))) |pair| {
            const out = w.sliderKey(num(get(case, "value")), keyEvent(str(arr(pair)[0])), rangeOf(get(case, "range")));
            try expectEqual(arr(pair)[1] != .null, out != null);
            if (out) |value| try near(arr(pair)[1], value);
        }
    }
    for (arr(get(section, "sliders")), 0..) |case, i| {
        const options = sliderOf(get(case, "options"));
        const s = try frame(a, get(case, "result"), &theme);
        w.drawSlider(s, options);
        try compare("slider", i, get(case, "result"), s);
        for (arr(get(case, "valueAt"))) |pair| {
            try near(arr(pair)[1], w.sliderValueAt(@intCast(conformance.i64Of(arr(pair)[0])), usz(get(case, "width")), options));
        }
    }
    for (arr(get(section, "choices"))) |case| {
        const items = try choicesOf(a, get(case, "items"));
        const o = get(case, "options");
        const options: w.ChoiceOptions = .{
            .multiple = flag(get(o, "multiple")),
            .loop = !has(o, "loop") or flag(get(o, "loop")),
        };
        var state: w.ChoiceState = .{};
        for (arr(get(case, "steps"))) |step| {
            const next = try w.choiceKey(a, state, keyEvent(str(get(step, "key"))), items, options);
            state = next orelse state;
            try expectEqual(flag(get(step, "handled")), next != null);
            try expectEqual(usz(get(step, "index")), state.index);
            try std.testing.expectEqualSlices(usize, try indices(a, get(step, "chosen")), state.chosen);
        }
        for (arr(get(case, "clicks"))) |click| {
            const out = try w.choiceClick(a, .{ .chosen = &.{0} }, usz(get(click, "index")), items, options);
            try std.testing.expectEqualSlices(usize, try indices(a, get(click, "chosen")), out.chosen);
        }
    }
    for (arr(get(section, "choiceDraws")), 0..) |case, i| {
        const o = get(case, "options");
        const options: w.ChoicesOptions = .{
            .items = try choicesOf(a, get(o, "items")),
            .state = .{ .index = usz(get(get(o, "state"), "index")), .chosen = try indices(a, get(get(o, "state"), "chosen")) },
            .multiple = flag(get(o, "multiple")),
            .focused = flag(get(o, "focused")),
        };
        const s = try frame(a, get(case, "result"), &theme);
        try expectEqual(usz(get(case, "offset")), w.choicesOffset(s.height(), options));
        w.drawChoices(s, options);
        try compare("choices", i, get(case, "result"), s);
    }
}

test "kit: text areas and scroll areas" {
    var k = kit();
    defer k.arena.deinit();
    const a = k.arena.allocator();
    const section = try k.load("forms");
    var theme: theme_mod.Theme = undefined;

    for (arr(get(section, "areaRows"))) |case| {
        const value = str(get(case, "value"));
        const rows = try w.textAreaRows(a, value, usz(get(case, "width")));
        const want = arr(get(case, "rows"));
        try expectEqual(want.len, rows.len);
        for (want, rows) |text, row| try expectEqualStrings(str(text), value[row.start..row.end]);
    }
    for (arr(get(section, "areaEdits"))) |case| {
        var state: @import("text_edit.zig").TextEditState = .{
            .value = str(get(case, "value")),
            .cursor = str(get(case, "before")).len,
        };
        for (arr(get(case, "steps"))) |step| {
            const next = try w.editTextArea(a, state, keyEvent(str(get(step, "key"))), usz(get(case, "width")));
            state = next orelse state;
            try expectEqual(flag(get(step, "handled")), next != null);
            try expectEqualStrings(str(get(step, "value")), state.value);
            try expectEqualStrings(str(get(step, "before")), state.value[0..state.cursor]);
        }
    }
    for (arr(get(section, "insert"))) |case| {
        const out = try w.insertLines(a, .{ .value = "[]", .cursor = 1 }, str(get(case, "text")));
        try expectEqualStrings(str(get(case, "value")), out.value);
        try expectEqualStrings(str(get(case, "before")), out.value[0..out.cursor]);
    }
    for (arr(get(section, "areas")), 0..) |case, i| {
        const s = try frame(a, get(case, "result"), &theme);
        try w.drawTextArea(a, s, .{
            .value = str(get(case, "value")),
            .cursor = str(get(case, "before")).len,
            .focused = flag(get(case, "focused")),
            .placeholder = str(get(case, "placeholder")),
        });
        try compare("area", i, get(case, "result"), s);
    }
    for (arr(get(section, "scrollAreas")), 0..) |case, i| {
        const o = get(case, "options");
        const lines = try a.alloc(w.ScrollLine, arr(get(case, "lines")).len);
        for (lines, arr(get(case, "lines"))) |*line, text| line.* = .{ .text = str(text) };
        const s = try frame(a, get(case, "result"), &theme);
        w.drawScrollArea(s, .{
            .lines = lines,
            .offset = usz(get(o, "offset")),
            .stick_to_end = flag(get(o, "stickToEnd")),
            .scrollbar = !has(o, "scrollbar") or flag(get(o, "scrollbar")),
        });
        try compare("scroll", i, get(case, "result"), s);
    }
}

// ------------------------------------------------------------------- builder

test "kit: everything public compiles, called here or not" {
    @setEvalBranchQuota(10_000);
    inline for (.{
        @import("app.zig").App, ui.Container,     ui.PixelsBody,     ui.PointerCapture,
        graphics.PixelCanvas,   graphics.Tilemap, filter.LineFilter, filter,
        keymap.Keymap,          motion.easings,   motion.FixedStep,  richtext,
        markdown,               w.forms,          Surface,
    }) |T| std.testing.refAllDecls(T);
}

fn gallery(container: *ui.Container) !void {
    try container.slider(.{ .value = 40, .label = "vol" }, "vol");
    try container.choices(.{ .items = &.{ .{ .label = "Alpha" }, .{ .label = "Beta" } } }, "pick");
    try container.textArea(.{ .value = "typed" }, "area");
    try container.markdown("# Title\nsome **bold**", .{}, "doc");
    try container.scrollArea(.{ .lines = &.{ .{ .text = "plain" }, .{ .spans = &.{.{ .text = "styled" }} } } }, "lines");
    try container.pixels(.plain(struct {
        fn f(px: *graphics.PixelCanvas) !void {
            px.clear(.hex(0xff0000));
        }
    }.f));
    try container.image(.{ .width = 1, .height = 1, .data = &.{ 9, 9, 9, 255 } });
    try container.shader(.plain(struct {
        fn f(_: graphics.ShaderPoint) Color {
            return .hex(0x00ff00);
        }
    }.f), null);
}

test "kit: every builder draws, and a slider drags" {
    var screen = try testing.renderToScreen(std.testing.allocator, 40, 33, "dark", .plain(gallery));
    defer screen.deinit();
    for ([_][]const u8{ "vol ", "( ) Alpha", "typed", "Title", "some bold", "plain", "styled" }) |text| {
        try expect(screen.contains(text));
    }
    const regions = screen.regions;
    var capture: ui.PointerCapture = .{};
    const down: input.MouseEvent = .{ .action = .press, .button = .left, .x = 10, .y = 0 };
    try expectEqualStrings("vol", capture.feed(regions, down).?.id);
    // Off the end, and off the control: it still belongs to the slider.
    const moved = capture.feed(regions, .{ .action = .drag, .button = .left, .x = 39, .y = 20 }).?;
    try expectEqual(@as(f64, 100), w.sliderValueAt(moved.x, moved.width, .{ .label = "vol" }));
    try expect(capture.feed(regions, .{ .action = .release, .button = .left, .x = 0, .y = 0 }).?.phase == .end);
    try expect(capture.feed(regions, .{ .action = .drag, .button = .left, .x = 12, .y = 0 }) == null);
    // Choices take clicks, not drags.
    try expect(capture.feed(regions, .{ .action = .press, .button = .left, .x = 2, .y = 1 }) == null);
}
