//! Derived from ram, https://github.com/cesarferreira/ram
//! Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
//!
//! The memory screen: which app is eating the memory, and which is growing.
const r = @import("reference.zig");
const memory = @import("memory.zig");
const h = r.h;
const m = r.m;
const std = r.std;
const P = r.P;
const Color = r.Color;
const Theme = h.theme.Theme;
const Row = memory.Row;
const gib = memory.gib;

const spark = [_][]const u8{ "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█" };
/// A cell whose left n eighths are one color and the rest another.
const eighths = [_]u21{ ' ', '▏', '▎', '▍', '▌', '▋', '▊', '▉', '█' };
/// Apps with a segment of their own in the stacked bar; the rest are "other".
const segments = 10;
const spark_width = 8;
const bar_width = 16;
/// The bottom of the chart, as a share of memory: an idle machine is not at 0.
const chart_floor: f64 = 0.2;
pub const apps_pane = m.memory_screen * 8;
pub const events_pane = apps_pane + 1;

/// What one frame draws, in its arena.
const Frame = struct {
    s: *m.State,
    time: f64,
    used: f64,
    total: f64,
    load: memory.Load,
    /// Every app, largest first, then "system".
    all: []const Row,
    /// The same, filtered.
    rows: []const Row = &.{},
    table_rows: []const h.widgets.TableRow = &.{},
    columns: []const h.widgets.TableColumn = &.{},
    fn body(f: *Frame, comptime draw: fn (*Frame, *P) anyerror!void) h.Body {
        return h.Body.with(f, draw);
    }
    fn share(f: *const Frame, row: Row) f64 {
        return row.bytes / @max(1, f.used);
    }
    fn ratio(f: *const Frame) f64 {
        return f.used / @max(1, f.total);
    }
};
fn loadColor(t: *const Theme, load: memory.Load) Color {
    return switch (load) {
        .crit => t.danger,
        .high => t.warning,
        .nominal => t.success,
    };
}
/// Twelve distinguishable colors from a theme that defines six.
fn appColor(t: *const Theme, row: Row) Color {
    if (row.group) return t.muted;
    const color = h.theme.seriesColor(t.*, @intCast(row.color));
    return if (row.color % (t.graph.len * 2) >= t.graph.len) color.mix(t.background, 0.45) else color;
}
/// Growing fast enough to have raised an event.
fn hot(row: Row) bool {
    return !row.group and row.delta > memory.hot;
}
/// Moving enough to be worth a number in the delta column.
fn moving(row: Row) bool {
    return !row.group and @abs(row.delta) >= 0.1 * gib;
}
fn pct(p: *P, ratio: f64) ![]const u8 {
    return p.fmt("{s}%", .{try memory.fixed(p.ctx.allocator, std.math.clamp(ratio, 0, 1) * 100, 0)});
}

pub fn render(s: *m.State, p: *P) anyerror!void {
    const a = p.ctx.allocator;
    const time = s.memory_now - memory.lag;
    const f = try a.create(Frame);
    f.* = .{ .s = s, .time = time, .used = s.memory.used(time), .total = s.memory.total, .load = .nominal, .all = try s.memory.rows(a, time) };
    f.load = memory.loadOf(f.ratio());
    const gap = s.panelGap();
    try p.row(.{ .layout = .{ .size = .{ .cells = 3 }, .gap = gap } }, f.body(summary));
    try p.panel(.{ .title = "In use, by app", .subtitle = try r.bytes(p, f.total, 0), .layout = .{ .size = .{ .cells = 5 } } }, f.body(stack));
    if (p.width() >= 110) {
        const Columns = struct {
            f: *Frame,
            tall: bool,
            fn draw(c: *@This(), q: *P) !void {
                try appsPanel(c.f, q, .{ .fr = 1.7 });
                try q.column(.{ .layout = .{ .size = .{ .fr = 1 }, .gap = c.f.s.panelGap(), .bordered = true } }, h.Body.with(c, right));
            }
            fn right(c: *@This(), q: *P) !void {
                try q.panel(.{ .title = try q.fmt("Last {d} seconds", .{memory.chart_span}), .border_color = loadColor(q.theme(), c.f.load), .layout = .{ .size = .{ .fr = 1 } } }, c.f.body(chart));
                try eventsPanel(c.f, q, if (c.tall) 9 else 6);
            }
        };
        const c = try a.create(Columns);
        c.* = .{ .f = f, .tall = p.height() >= 34 };
        try p.row(.{ .layout = .{ .size = .{ .fr = 1 }, .gap = gap } }, h.Body.with(c, Columns.draw));
        return;
    }
    try appsPanel(f, p, .{ .fr = 1 });
    if (p.height() >= 24) try eventsPanel(f, p, 6);
}
fn summary(f: *Frame, p: *P) !void {
    try p.panel(.{ .title = "Used" }, f.body(usedText));
    try p.panel(.{ .title = "Free" }, f.body(freeText));
    try p.panel(.{ .title = "Load", .border_color = loadColor(p.theme(), f.load) }, f.body(loadText));
    try p.panel(.{ .title = "Top app" }, f.body(topText));
}
fn usedText(f: *Frame, p: *P) !void {
    const a = p.ctx.allocator;
    try p.text(try p.fmt("{s} of {s} GiB", .{ try memory.fixed(a, f.used / gib, 1), try memory.fixed(a, f.total / gib, 0) }), .{ .fg = p.theme().foreground, .bold = true });
}
fn freeText(f: *Frame, p: *P) !void {
    try r.tx(p, try p.fmt("{s} GiB", .{try memory.fixed(p.ctx.allocator, @max(0, f.total - f.used) / gib, 1)}), p.theme().accent);
}
fn loadText(f: *Frame, p: *P) !void {
    // Blinks while there is something to look at.
    const lit = f.load == .nominal or @mod(@floor(f.s.memory_now * 2), 2) == 0;
    const name = switch (f.load) {
        .nominal => "NOMINAL",
        .high => "HIGH",
        .crit => "CRIT",
    };
    try p.text(try p.fmt("{s} {s} {s}", .{ if (lit) "●" else "○", name, try pct(p, f.ratio()) }), .{ .fg = loadColor(p.theme(), f.load), .bold = true });
}
fn topText(f: *Frame, p: *P) !void {
    const text = if (f.all.len == 0 or f.all[0].group) "-" else try p.fmt("{s} {s}", .{ f.all[0].name, try pct(p, f.share(f.all[0])) });
    try r.tx(p, text, p.theme().primary);
}

fn stack(f: *Frame, p: *P) !void {
    try p.draw(h.ui.DrawBody.with(f, drawStack));
}
/// The whole machine as one bar: each app, "other", "system", then what is free.
fn drawStack(f: *Frame, s: h.Surface) !void {
    const t = s.theme;
    const w = s.width();
    var values = [_]f64{0} ** (segments + 2);
    var colors = [_]Color{t.background} ** (segments + 2);
    var apps: usize = 0;
    for (f.all) |row| {
        if (row.group) {
            values[segments + 1] = row.bytes;
        } else if (apps < segments) {
            values[apps] = row.bytes;
            colors[apps] = if (hot(row)) t.warning else appColor(t, row);
            apps += 1;
        } else {
            values[segments] += row.bytes;
        }
    }
    colors[segments] = t.border;
    colors[segments + 1] = t.muted;
    // Where each segment ends, in eighths of a column, which is as fine as a
    // terminal can draw an edge. An unused segment ends where it started.
    var ends: [segments + 2]f64 = undefined;
    const limit: f64 = @floatFromInt(w * 8);
    var sum: f64 = 0;
    for (&ends, values) |*end, value| {
        sum += value;
        end.* = @min(limit, @floor(sum / @max(1, f.total) * limit + 0.5));
    }
    const Edge = struct {
        fn color(stops: []const f64, shades: []const Color, free: Color, eighth: usize) Color {
            for (stops, shades) |end, shade| if (@as(f64, @floatFromInt(eighth)) < end) return shade;
            return free;
        }
    };
    for (0..w) |x| {
        const left = Edge.color(&ends, &colors, t.background, x * 8);
        var edge: usize = 8;
        var right = left;
        for (1..8) |e| {
            const color = Edge.color(&ends, &colors, t.background, x * 8 + e);
            if (color == left) continue;
            edge = e;
            right = color;
            break;
        }
        // Free memory: a dotted floor, so the bar's empty end still reads as bar.
        const free = edge == 8 and left == t.background;
        for (0..@min(2, s.height())) |y| {
            if (free) {
                s.char(@intCast(x), @intCast(y), if (y == 1 and x % 2 == 0) '·' else ' ', .{ .fg = t.muted });
            } else {
                s.char(@intCast(x), @intCast(y), eighths[edge], .{ .fg = left, .bg = right });
            }
        }
    }
    if (s.height() < 3) return;
    for ([_]f64{ memory.high, memory.crit }, [_][]const u8{ "high", "crit" }, [_]Color{ t.warning, t.danger }) |mark, label, color| {
        const x: isize = @as(isize, @intFromFloat(@floor(mark * @as(f64, @floatFromInt(w)) + 0.5))) - 1;
        _ = s.text(x - 5, 2, label, .{ .fg = t.muted });
        _ = s.text(x, 2, "▲", .{ .fg = color });
    }
}

fn chart(f: *Frame, p: *P) !void {
    try p.draw(h.ui.DrawBody.with(f, drawChart));
}
/// Memory in use over the last `chart_span` seconds, amber and red past the marks.
fn drawChart(f: *Frame, s: h.Surface) !void {
    const t = s.theme;
    const gutter = 5;
    if (s.width() < gutter + 8 or s.height() < 4) return;
    const w = s.width() - gutter;
    const height = s.height() - 1;
    const units: f64 = @floatFromInt(height * 2);
    const step = memory.chart_span / @as(f64, @floatFromInt(w));
    // Snapped to whole columns, so the curve scrolls rather than shimmering.
    const newest = @floor(f.time / step) * step;
    const mark = height - 1 - @as(usize, @intFromFloat(@floor((memory.high - chart_floor) / (1 - chart_floor) * units / 2)));
    for (0..w) |x| {
        const ratio = f.s.memory.used(newest - @as(f64, @floatFromInt(w - 1 - x)) * step) / @max(1, f.s.memory.total);
        const color = loadColor(t, memory.loadOf(ratio));
        const fill = t.background.mix(color, 0.22);
        const level = (ratio - chart_floor) / (1 - chart_floor) * units;
        // Half-cells filled: the last of them is the line, the rest its shade.
        const top: usize = @intFromFloat(std.math.clamp(@floor(level), 1, units));
        const cx: isize = @intCast(gutter + x);
        for (0..height) |y| {
            const cy: isize = @intCast(y);
            const below = (height - 1 - y) * 2;
            if (below + 2 < top) {
                s.char(cx, cy, '█', .{ .fg = fill });
            } else if (below + 2 == top) {
                s.char(cx, cy, '▀', .{ .fg = color, .bg = fill });
            } else if (below + 1 == top) {
                s.char(cx, cy, '▄', .{ .fg = color });
            } else if (y == mark and x % 2 == 0) {
                s.char(cx, cy, '╌', .{ .fg = t.muted });
            }
        }
    }
    _ = s.text(0, 0, "100%", .{ .fg = t.muted });
    _ = s.text(0, @intCast(mark), " 85%", .{ .fg = t.muted });
    _ = s.text(0, @intCast(height - 1), " 20%", .{ .fg = t.muted });
    _ = s.text(gutter, @intCast(height), std.fmt.comptimePrint("-{d}s", .{memory.chart_span}), .{ .fg = t.muted });
    _ = s.text(@intCast(gutter + w - 3), @intCast(height), "now", .{ .fg = t.muted });
}

fn appsPanel(f: *Frame, p: *P, size: r.Size) !void {
    const a = p.ctx.allocator;
    const filter = f.s.filter.slice();
    var rows: std.ArrayList(Row) = .empty;
    var apps: usize = 0;
    for (f.all) |row| {
        if (!row.group) apps += 1;
        if (m.contains(row.name, filter)) try rows.append(a, row);
    }
    f.rows = rows.items;
    try p.panel(.{
        .title = "Apps by memory",
        .subtitle = if (filter.len > 0) try p.fmt("filter: {s}", .{filter}) else try p.fmt("{d} apps", .{apps}),
        .border_color = p.theme().primary,
        .layout = .{ .size = size },
    }, f.body(appsBody));
}
/// Keep the cursor on the app it was put on. Rows trade places as apps grow, and
/// a cursor that stayed on a row number would inspect a different app each time.
fn followApp(s: *m.State, pane: *m.Pane, rows: []const Row) !void {
    const cursor = &s.memory_cursor;
    // Anything that moved the pane since the last frame was the user choosing.
    if (pane.selected != cursor.index) {
        const order = cursor.order.items;
        cursor.name = if (pane.selected < order.len) order[pane.selected] else if (pane.selected < rows.len) rows[pane.selected].name else "";
    }
    cursor.index = for (rows, 0..) |row, i| {
        if (m.eq(row.name, cursor.name)) break i;
    } else blk: {
        cursor.name = if (rows.len > 0) rows[0].name else "";
        break :blk 0;
    };
    cursor.order.clearRetainingCapacity();
    for (rows) |row| try cursor.order.append(s.gpa, row.name);
    pane.selected = cursor.index;
}
fn sparkline(f: *Frame, a: std.mem.Allocator, name: []const u8) ![]const u8 {
    const step = memory.trend_span / spark_width;
    var values: [spark_width]f64 = undefined;
    for (&values, 0..) |*v, i| v.* = f.s.memory.bytes(name, f.time - @as(f64, @floatFromInt(spark_width - 1 - i)) * step);
    const low = std.mem.min(f64, &values);
    // A wiggle of a few MiB is noise, and stretching it to full height lies.
    const range = @max(std.mem.max(f64, &values) - low, 0.05 * gib);
    var glyphs: [spark_width][]const u8 = undefined;
    for (&glyphs, values) |*glyph, v| glyph.* = spark[@intFromFloat(@min(7, @floor((v - low) / range * 8)))];
    return std.mem.concat(a, u8, &glyphs);
}
fn appsBody(f: *Frame, p: *P) !void {
    const a = p.ctx.allocator;
    const t = p.theme();
    const pane = &f.s.panes[apps_pane];
    pane.total = f.rows.len;
    try followApp(f.s, pane, f.rows);
    var largest: f64 = 1;
    for (f.rows) |row| largest = @max(largest, row.bytes);
    const wide = p.width() >= 64;
    var columns: std.ArrayList(h.widgets.TableColumn) = .empty;
    try columns.append(a, .{ .title = " ", .width = .{ .cells = 1 } });
    try columns.append(a, .{ .title = "App", .width = .{ .fr = 1 }, .min = 8 });
    if (wide) try columns.append(a, .{ .width = .{ .cells = bar_width } });
    try columns.append(a, .{ .title = "Used", .width = .{ .cells = 10 }, .alignment = .right });
    try columns.append(a, .{ .title = "Share", .width = .{ .cells = 5 }, .alignment = .right });
    if (wide) try columns.append(a, .{ .title = try p.fmt("Last {d}s", .{memory.trend_span}), .width = .{ .cells = spark_width } });
    try columns.append(a, .{ .title = "±GiB", .width = .{ .cells = 7 }, .alignment = .right });
    const table_rows = try a.alloc(h.widgets.TableRow, f.rows.len);
    for (table_rows, f.rows) |*out, row| {
        const tint = appColor(t, row);
        var cells: std.ArrayList([]const u8) = .empty;
        var colors: std.ArrayList(?Color) = .empty;
        try cells.append(a, "■");
        try colors.append(a, tint);
        try cells.append(a, row.name);
        try colors.append(a, if (row.group) t.muted else t.foreground);
        if (wide) {
            const full = "━" ** bar_width;
            const length: usize = @intFromFloat(@floor(@max(0, row.bytes) / largest * bar_width + 0.5));
            try cells.append(a, full[0 .. length * "━".len]);
            try colors.append(a, if (hot(row)) t.warning else tint);
        }
        try cells.append(a, try r.bytes(p, row.bytes, 2));
        try colors.append(a, if (hot(row)) t.warning else t.foreground);
        try cells.append(a, try pct(p, f.share(row)));
        try colors.append(a, t.muted);
        if (wide) {
            try cells.append(a, if (row.group) "" else try sparkline(f, a, row.name));
            try colors.append(a, if (hot(row)) t.warning else t.muted);
        }
        try cells.append(a, if (moving(row)) try p.fmt("{s} {s}", .{ if (row.delta > 0) "▲" else "▼", try memory.signedGib(a, row.delta) }) else "·");
        try colors.append(a, if (!moving(row)) t.muted else if (row.delta > 0) t.warning else t.success);
        out.* = .{ .cells = cells.items, .cell_colors = colors.items };
    }
    f.table_rows = table_rows;
    f.columns = columns.items;
    try p.column(.{ .layout = .{ .size = .{ .fr = 1 } } }, f.body(appsTable));
    if (f.rows.len > 0 and p.height() >= 12) try inspect(f, p, f.rows[pane.selected]);
}
/// In a column of its own because only there is the table's height known, and
/// the pane needs its offset to turn a click into a row.
fn appsTable(f: *Frame, p: *P) !void {
    const pane = &f.s.panes[apps_pane];
    pane.offset = h.widgets.resolveOffset(pane.offset, pane.selected, p.height() -| 1, f.table_rows.len, true);
    try p.table(.{ .rows = f.table_rows, .columns = f.columns, .selected = pane.selected, .offset = pane.offset, .follow_selection = true, .scrollbar = true }, try p.fmt("pane:{d}", .{apps_pane}));
}
fn inspect(f: *Frame, p: *P, app: Row) !void {
    const t = p.theme();
    try p.divider(.{ .label = "inspect" });
    const held = try p.fmt("{s} · {s} of used", .{ try r.bytes(p, app.bytes, 2), try pct(p, f.share(app)) });
    if (app.group) {
        try p.text(try p.fmt("{s} · {s}", .{ app.name, held }), .{ .fg = t.foreground, .bold = true });
        try r.tx(p, "Not held by any one process: the kernel and its drivers.", t.muted);
        return;
    }
    try p.text(try p.fmt("{s} · {d} {s} · {s}", .{ app.name, app.processes, if (app.processes == 1) "process" else "processes", held }), .{ .fg = t.foreground, .bold = true });
    // One runaway process reads differently from two dozen ordinary ones.
    const runaway = app.processes > 1 and app.largest / @max(1, app.bytes) > 0.45;
    try r.tx(p, try p.fmt("Largest   {s} {s}", .{ if (app.processes > 1) "one process holds" else "a single process ·", try r.bytes(p, app.largest, 2) }), if (runaway) t.warning else t.muted);
    if (moving(app)) {
        try r.tx(p, try p.fmt("Trend     {s} · {s} GiB in {d} s", .{ if (app.delta > 0) "growing" else "shrinking", try memory.signedGib(p.ctx.allocator, app.delta), memory.trend_span }), if (app.delta > 0) t.warning else t.success);
    } else {
        try r.tx(p, "Trend     steady", t.muted);
    }
}

fn eventsPanel(f: *Frame, p: *P, size: i64) !void {
    try p.panel(.{ .title = "Events", .border_color = p.theme().secondary, .layout = .{ .size = .{ .cells = size } } }, f.body(eventsBody));
}
fn eventsBody(f: *Frame, p: *P) !void {
    const t = p.theme();
    const events = f.s.memory.events.items;
    if (events.len == 0) {
        try p.label("All quiet.");
        return;
    }
    const pane = &f.s.panes[events_pane];
    pane.log = true;
    pane.total = events.len;
    pane.move(0);
    const entries = try p.ctx.allocator.alloc(h.widgets.LogEntry, events.len);
    for (entries, events) |*entry, *event| entry.* = .{
        .time = &event.clock,
        // New lines type themselves in.
        .message = typed(event.text, (f.s.memory_now - event.born) * 40),
        .color = switch (event.kind) {
            .up => t.warning,
            .down => t.success,
            .nominal => loadColor(t, .nominal),
            .high => loadColor(t, .high),
            .crit => loadColor(t, .crit),
        },
    };
    try p.log(.{ .entries = entries, .from_end = pane.offset, .scrollbar = true }, try p.fmt("pane:{d}", .{events_pane}));
}
/// The first `count` characters, and at least one.
fn typed(text: []const u8, count: f64) []const u8 {
    var left: usize = @intFromFloat(std.math.clamp(count, 1, 1000));
    for (text, 0..) |byte, i| {
        if (byte & 0xc0 == 0x80) continue;
        if (left == 0) return text[0..i];
        left -= 1;
    }
    return text;
}
