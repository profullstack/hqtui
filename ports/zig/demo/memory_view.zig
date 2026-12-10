//! Which app is using the memory, and is it growing? Ported from
//! apps/demo/src/screens/memory.ts.
const r = @import("reference.zig");
const memory = @import("memory.zig");
const h = r.h;
const m = r.m;
const std = r.std;
const P = r.P;
const Color = r.Color;
const Size = r.Size;
const Theme = h.theme.Theme;
const Memory = memory.Memory;
const App = memory.App;
const size = memory.size;
const span = memory.span;

/// This screen's panes, for the arrow keys and the mouse.
pub const apps_pane = m.memory_screen * 8;
pub const log_pane = apps_pane + 1;

/// Eighths of a cell, for bars that grow to the right and for ones that grow up.
const rightward = [_][]const u8{ "", "▏", "▎", "▍", "▌", "▋", "▊", "▉" };
const upward = [_]u21{ ' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█' };
const share_width = 10;
const lean_reach = 5;
const spark_width = 16;
/// Readings to one column of a spark.
const spark_stride = 4;

/// The screen for one frame, which lives in the frame arena with everything it
/// points at.
const View = struct {
    s: *m.State,
    memory: *Memory,
    t: *const Theme,
    a: std.mem.Allocator,
    ctx: *h.ui.Ctx,
    /// The apps the filter lets through.
    rows: []const *const App,
    /// The app that is lit, if it is still running.
    app: ?*const App,
    tall: bool,
    gap: usize,
    /// How much room the panels that do not share the rest get.
    layers: Size,
    picked: Size,
    noticed: Size,
    right: Size = .fill,
};

pub fn render(s: *m.State, p: *P) anyerror!void {
    const wide = p.height() >= 24 and p.width() >= 100;
    // Settled before anything is drawn, because every panel shows which app it
    // is.
    const rows = try s.memory.matching(p.ctx.allocator, s.filter.slice());
    const cursor = &s.panes[apps_pane];
    cursor.total = rows.len;
    cursor.selected = try s.memory.followPick(rows, cursor.selected);
    s.panes[log_pane].total = s.memory.log.items.len;
    s.panes[log_pane].log = true;
    const two_fifths = p.width() * 2 / 5;
    const v = try p.ctx.allocator.create(View);
    v.* = .{
        .s = s,
        .memory = &s.memory,
        .t = p.theme(),
        .a = p.ctx.allocator,
        .ctx = p.ctx,
        .rows = rows,
        .app = s.memory.find(s.memory.picked),
        .tall = p.height() >= 24,
        .gap = s.panelGap(),
        .layers = if (wide) .{ .fr = 1 } else cells(@max(5, (p.height() -| 5) / 2)),
        .picked = cells(if (wide) 38 else 9),
        .noticed = if (wide) cells(std.math.clamp(two_fifths, 44, 60)) else .{ .fr = 1 },
        .right = cells(two_fifths),
    };
    try machinePanel(v, p);
    if (wide) {
        // History and the picked app above, the list and the log below.
        const upper = cells(@max(10, (p.height() - 6) * 2 / 5));
        try p.row(.{ .layout = .{ .size = upper, .gap = v.gap, .bordered = true } }, h.Body.with(v, upperRow));
        try p.row(.{ .layout = .{ .size = .{ .fr = 1 }, .gap = v.gap, .bordered = true } }, h.Body.with(v, lowerRow));
    } else {
        // What there is on the left, what has been happening on the right.
        try p.row(.{ .layout = .{ .size = .{ .fr = 1 }, .gap = v.gap, .bordered = true } }, h.Body.with(v, twoColumns));
    }
}

fn cells(n: usize) Size {
    return .{ .cells = @intCast(n) };
}

fn upperRow(v: *View, p: *P) anyerror!void {
    try layersPanel(v, p);
    try pickedPanel(v, p);
}

fn lowerRow(v: *View, p: *P) anyerror!void {
    try appsPanel(v, p);
    try logPanel(v, p);
}

fn twoColumns(v: *View, p: *P) anyerror!void {
    try p.column(.{ .layout = .{ .size = .{ .fr = 1 }, .bordered = true } }, h.Body.with(v, leftColumn));
    try p.column(.{ .layout = .{ .size = v.right, .bordered = true } }, h.Body.with(v, rightColumn));
}

fn leftColumn(v: *View, p: *P) anyerror!void {
    try appsPanel(v, p);
    if (v.tall) try pickedPanel(v, p);
}

fn rightColumn(v: *View, p: *P) anyerror!void {
    try layersPanel(v, p);
    try logPanel(v, p);
}

// --------------------------------------------------------------------- colors

fn levelColor(v: *const View) Color {
    const colors = [_]Color{ v.t.success, v.t.accent, v.t.warning, v.t.danger };
    return colors[v.memory.level];
}

/// Growing is the thing to worry about, so it is the warm color.
fn changeColor(v: *const View, app: *const App) Color {
    return switch (app.heading()) {
        .up => if (app.change >= v.memory.bigStep()) v.t.danger else v.t.warning,
        .down => v.t.success,
        .steady => v.t.muted,
    };
}

fn slotColor(t: *const Theme, slot: usize) Color {
    return t.graph[slot % t.graph.len];
}

/// The color an app has everywhere on the screen, or muted when it is too small
/// to have one.
fn appColor(v: *const View, name: []const u8) Color {
    return if (v.memory.slotOf(name)) |slot| slotColor(v.t, slot) else v.t.muted;
}

/// Everything that is not one of the colored apps.
fn restColor(t: *const Theme) Color {
    return t.background.mix(t.muted, 0.45);
}

// -------------------------------------------------------------------- machine

fn machinePanel(v: *View, p: *P) anyerror!void {
    const ready = v.memory.count > 0;
    const color = if (ready) levelColor(v) else v.t.muted;
    try p.panel(.{
        .title = "Memory",
        .subtitle = if (ready) memory.level_words[v.memory.level] else "",
        .subtitle_color = color,
        .border_color = color,
        .footer = if (v.s.real) "" else "an invented night at an observatory · r starts it over",
        .layout = .{ .size = cells(if (v.tall) 6 else 5) },
    }, h.Body.with(v, machineBody));
}

fn machineBody(v: *View, p: *P) anyerror!void {
    const said = try v.memory.headline(v.a);
    const mood = switch (said.mood) {
        .up => v.t.warning,
        .down => v.t.success,
        .steady => v.t.foreground,
    };
    try p.text(said.text, .{ .fg = mood, .bold = true });
    try p.sized(cells(if (v.tall) 2 else 1), h.Body.with(v, ribbon));
    try p.sized(cells(1), h.Body.with(v, totals));
}

fn ribbon(v: *View, p: *P) anyerror!void {
    try p.draw(h.ui.DrawBody.with(v, drawRibbon));
}

fn totals(v: *View, p: *P) anyerror!void {
    try p.draw(h.ui.DrawBody.with(v, drawTotals));
}

const Segment = struct {
    label: []const u8,
    kib: i64,
    color: Color,
    part: enum { app, rest, free } = .app,
};

/// The whole machine, cut up: the colored apps, everything else, and what is
/// free.
fn segments(v: *View) ![]Segment {
    var out: std.ArrayList(Segment) = .empty;
    var held: i64 = 0;
    for (v.memory.apps.items) |app| {
        const slot = v.memory.slotOf(app.name) orelse continue;
        try out.append(v.a, .{ .label = app.name, .kib = app.kib, .color = slotColor(v.t, slot) });
        held += app.kib;
    }
    try out.append(v.a, .{ .label = "the rest", .kib = @max(0, v.memory.used_kib - held), .color = restColor(v.t), .part = .rest });
    try out.append(v.a, .{ .label = "free", .kib = v.memory.freeKib(), .color = v.t.background, .part = .free });
    return out.items;
}

fn drawRibbon(v: *View, s: h.Surface) anyerror!void {
    if (v.memory.count == 0) return;
    const parts = try segments(v);
    var whole: usize = 0;
    for (parts) |part| whole += @intCast(part.kib);
    whole = @max(1, whole);
    var before: usize = 0;
    for (parts) |part| {
        const x = before * s.width() / whole;
        before += @intCast(part.kib);
        try drawSegment(v, s, part, x, before * s.width() / whole - x);
    }
}

fn drawSegment(v: *View, s: h.Surface, part: Segment, at: usize, width: usize) !void {
    const x: isize = @intCast(at);
    const bg = part.color;
    if (part.part == .free) {
        s.fillRect(x, 0, width, s.height(), .{ .fg = v.t.border, .bg = bg }, '·');
    } else {
        s.fillRect(x, 0, width, s.height(), .{ .bg = bg }, ' ');
    }
    // Too narrow for a few letters of the name is better left as plain color.
    if (width < 6) return;
    const fg = switch (part.part) {
        .app => v.t.background,
        .rest => v.t.foreground,
        .free => v.t.muted,
    };
    _ = s.text(x + 1, 0, part.label, .{ .fg = fg, .bg = bg, .attrs = .bold_only, .max_width = width - 2 });
    if (s.height() < 2) return;
    const amount = try std.fmt.allocPrint(v.a, "{f}", .{size(part.kib)});
    _ = s.text(x + 1, 1, amount, .{ .fg = fg, .bg = bg, .attrs = .none, .max_width = width - 2 });
}

fn drawTotals(v: *View, s: h.Surface) anyerror!void {
    const mem = v.memory;
    if (mem.count == 0) return;
    const color = levelColor(v);
    const full = try std.fmt.allocPrint(v.a, "{d}% full", .{mem.usedPercent()});
    var x = s.text(0, 0, full, .{ .fg = color, .attrs = .bold_only });
    const level = try std.fmt.allocPrint(v.a, ", {s}", .{memory.level_words[mem.level]});
    x += s.text(@intCast(x), 0, level, .{ .fg = color });
    const rest = try std.fmt.allocPrint(v.a, "   {f} used of {f}, {f} free", .{ size(mem.used_kib), size(mem.total_kib), size(mem.freeKib()) });
    x += s.text(@intCast(x), 0, rest, .{ .fg = v.t.foreground });
    const soon = try std.fmt.allocPrint(v.a, "full in about {f} at this pace", .{mem.outlook() orelse return});
    if (x + soon.len + 3 <= s.width()) _ = s.text(@intCast(s.width() - soon.len), 0, soon, .{ .fg = v.t.warning });
}

// --------------------------------------------------------------------- layers

fn layersPanel(v: *View, p: *P) anyerror!void {
    try p.panel(.{
        .title = "Layers",
        .subtitle = v.memory.picked,
        .subtitle_color = appColor(v, v.memory.picked),
        .border_color = v.t.primary,
        .layout = .{ .size = v.layers },
    }, h.Body.with(v, layersBody));
}

fn layersBody(v: *View, p: *P) anyerror!void {
    try p.draw(h.ui.DrawBody.with(v, drawLayers));
}

/// Memory over time, like rock strata: one column to a reading, newest on the
/// right, and two pixels to a cell. The apps keep their place in the pile, so
/// one that grows is a layer that gets thicker.
fn drawLayers(v: *View, s: h.Surface) anyerror!void {
    drawTightLine(v, s);
    const colors = layerColors(v);
    const strata = last(memory.Stratum, v.memory.strata.items, s.width());
    for (strata, s.width() - strata.len..) |stratum, x| {
        const tops = layerTops(stratum, @intCast(s.height() * 2));
        for (0..s.height()) |y| {
            const pixel = (s.height() - 1 - y) * 2;
            drawPixelPair(v, s, x, y, pixelColor(v, stratum, tops, colors, pixel + 1), pixelColor(v, stratum, tops, colors, pixel));
        }
    }
}

/// The newest `n` of a list, or all of it.
fn last(comptime T: type, items: []const T, n: usize) []const T {
    return items[items.len -| n..];
}

/// Where "tight" begins. The layers are drawn over it, so it shows until they
/// reach it.
fn drawTightLine(v: *View, s: h.Surface) void {
    const y = s.height() * (1000 - memory.levels[1]) / 1000;
    var x: usize = 0;
    while (x < s.width()) : (x += 3) s.glyph(@intCast(x), @intCast(y), '·', .{ .fg = v.t.muted });
    _ = s.text(0, @intCast(y), memory.level_words[2] ++ " ", .{ .fg = v.t.muted });
}

/// One color for each slot and one for the rest.
const layer_count = memory.slot_count + 1;

/// The picked app stays bright.
fn layerColors(v: *View) [layer_count]Color {
    var out: [layer_count]Color = @splat(restColor(v.t));
    const lit = v.memory.slotOf(v.memory.picked);
    for (out[0..memory.slot_count], 0..) |*color, i| {
        const full = slotColor(v.t, i);
        color.* = if (lit == null or lit.? == i) full else v.t.background.mix(full, 0.55);
    }
    return out;
}

/// The pixel at which each layer ends, counting up from the floor.
fn layerTops(stratum: memory.Stratum, height: i64) [layer_count]i64 {
    const filled = @min(height, @divTrunc(stratum.used_kib * height, stratum.total_kib));
    var held: i64 = 0;
    for (stratum.bands) |kib| held += kib;
    // Apps can hold file pages the machine counts as free, so they may add up
    // to more than is used.
    const whole = @max(1, stratum.used_kib, held);
    var out: [layer_count]i64 = @splat(filled);
    var below: i64 = 0;
    for (out[0..memory.slot_count], stratum.bands) |*top, kib| {
        below += kib;
        top.* = @divTrunc(below * filled, whole);
    }
    return out;
}

/// The color of a pixel, or null in the free space above every layer.
fn pixelColor(v: *View, stratum: memory.Stratum, tops: [layer_count]i64, colors: [layer_count]Color, pixel: usize) ?Color {
    for (tops, 0..) |top, layer| {
        if (pixel < top) return colors[ownedLayer(v, stratum, layer)];
    }
    return null;
}

/// A layer whose color has since gone to another app joins the rest, rather
/// than look like that app.
fn ownedLayer(v: *View, stratum: memory.Stratum, layer: usize) usize {
    const rest = memory.slot_count;
    if (layer == rest) return rest;
    const owner = v.memory.slots[layer];
    return if (owner.len == 0 or m.eq(owner, stratum.owners[layer])) layer else rest;
}

/// A cell with a color in each half, either of which may be missing.
fn drawPixelPair(v: *View, s: h.Surface, x: usize, y: usize, upper: ?Color, lower: ?Color) void {
    const below = lower orelse return;
    const above = upper orelse {
        s.glyph(@intCast(x), @intCast(y), '▄', .{ .fg = below, .bg = v.t.background });
        return;
    };
    s.glyph(@intCast(x), @intCast(y), if (above == below) '█' else '▀', .{ .fg = above, .bg = below });
}

// ----------------------------------------------------------------------- apps

fn appsPanel(v: *View, p: *P) anyerror!void {
    var running: i64 = 0;
    for (v.rows) |app| running += app.processes;
    const filter = v.s.filter.slice();
    try p.panel(.{
        .title = "Apps",
        .subtitle = if (filter.len > 0) try p.fmt("filter: {s}", .{filter}) else try p.fmt("{d} apps, {d} processes", .{ v.rows.len, running }),
        .border_color = v.t.accent,
        .layout = .{ .size = .{ .fr = 1 } },
    }, h.Body.with(v, appsBody));
}

fn appsBody(v: *View, p: *P) anyerror!void {
    const cursor = &v.s.panes[apps_pane];
    cursor.offset = windowStart(cursor.offset, cursor.selected, p.height() -| 1, v.rows.len);
    if (v.rows.len == 0) {
        return p.label(if (v.s.filter.len > 0) "No app has that in its name." else "Waiting for the first reading.");
    }
    const columns = try columnsFor(v, p.width());
    const titles = try v.a.alloc(h.widgets.TableColumn, columns.len);
    for (titles, columns) |*title, column| title.* = .{ .title = column.title, .width = cells(column.width), .alignment = column.alignment };
    const rows = try v.a.alloc(h.widgets.TableRow, v.rows.len);
    for (rows, v.rows) |*row, app| {
        const texts = try v.a.alloc([]const u8, columns.len);
        const colors = try v.a.alloc(?Color, columns.len);
        for (texts, colors, columns) |*text, *color, column| {
            text.* = try cellText(v, column.key, app);
            color.* = switch (column.key) {
                .name, .kib => null,
                .processes => v.t.muted,
                .chip, .share, .spark => appColor(v, app.name),
                .change, .lean => changeColor(v, app),
            };
        }
        row.* = .{ .cells = texts, .cell_colors = colors };
    }
    try p.table(.{ .rows = rows, .columns = titles, .selected = cursor.selected, .offset = cursor.offset, .scrollbar = true }, try p.fmt("pane:{d}", .{apps_pane}));
}

/// The first row on screen: as near to where it was as keeps the selection in
/// view.
fn windowStart(offset: usize, selected: usize, room: usize, total: usize) usize {
    const capacity = @max(1, room);
    const lowest = (selected + 1) -| capacity;
    return @min(total -| capacity, @max(lowest, @min(offset, selected)));
}

const Key = enum { chip, name, processes, kib, share, change, lean, spark };

const Column = struct {
    key: Key,
    title: []const u8,
    width: usize,
    alignment: h.Align = .left,
};

/// As many columns as there is room for. The name takes whatever the rest leave.
fn columnsFor(v: *View, width: usize) ![]Column {
    var out: std.ArrayList(Column) = .empty;
    try out.appendSlice(v.a, &.{
        .{ .key = .chip, .title = "", .width = 1 },
        .{ .key = .name, .title = "App", .width = 8 },
        .{ .key = .processes, .title = "Procs", .width = 5, .alignment = .right },
        .{ .key = .kib, .title = "Memory", .width = 8, .alignment = .right },
    });
    if (width >= 88) try out.append(v.a, .{ .key = .share, .title = "", .width = share_width });
    const when = try std.fmt.allocPrint(v.a, "in {f}", .{span(v.memory.watchedMs())});
    try out.append(v.a, .{ .key = .change, .title = when, .width = 10, .alignment = .right });
    if (width >= 58) try out.append(v.a, .{ .key = .lean, .title = " less│more ", .width = 11 });
    if (width >= 88) try out.append(v.a, .{ .key = .spark, .title = "Lately", .width = spark_width });
    // Every column has a gap after it, and the scrollbar has the last cell.
    var others: usize = 1;
    for (out.items) |column| others += column.width + 1;
    const name = &out.items[1];
    others -= name.width;
    name.width = @max(4, width -| others);
    return out.items;
}

fn cellText(v: *View, key: Key, app: *const App) ![]const u8 {
    return switch (key) {
        .chip => "█",
        .name => app.name,
        .processes => std.fmt.allocPrint(v.a, "{d}", .{app.processes}),
        .kib => std.fmt.allocPrint(v.a, "{f}", .{size(app.kib)}),
        .share => shareBar(v.a, app.kib, v.rows[0].kib),
        .change => changeText(v.a, app),
        .lean => leanBar(v, app),
        .spark => spark(v.a, app, v.memory.count),
    };
}

/// A string over and over, then another after it.
fn repeated(a: std.mem.Allocator, text: []const u8, n: usize, end: []const u8) ![]const u8 {
    var out: std.ArrayList(u8) = .empty;
    for (0..n) |_| try out.appendSlice(a, text);
    try out.appendSlice(a, end);
    return out.items;
}

fn shareBar(a: std.mem.Allocator, kib: i64, biggest: i64) ![]const u8 {
    const eighths: usize = @intCast(@divTrunc(kib * share_width * 8, @max(1, biggest)));
    return repeated(a, "█", eighths / 8, rightward[eighths % 8]);
}

fn changeText(a: std.mem.Allocator, app: *const App) ![]const u8 {
    const arrow = switch (app.heading()) {
        .up => "▲",
        .down => "▼",
        .steady => return "steady",
    };
    return std.fmt.allocPrint(a, "{s} {f}", .{ arrow, size(memory.magnitude(app.change)) });
}

/// A bar that leans right for growing and left for shrinking, the furthest
/// mover filling its side.
fn leanBar(v: *View, app: *const App) ![]const u8 {
    var furthest: i64 = 1;
    for (v.rows) |row| furthest = @max(furthest, memory.magnitude(row.change));
    const reach: usize = @intCast(@max(1, @divTrunc(memory.magnitude(app.change) * lean_reach, furthest)));
    return switch (app.heading()) {
        .down => repeated(v.a, " ", lean_reach - reach, try repeated(v.a, "━", reach, "│")),
        .steady => repeated(v.a, " ", lean_reach, "│"),
        .up => repeated(v.a, " ", lean_reach, try std.mem.concat(v.a, u8, &.{ "│", try repeated(v.a, "━", reach, "") })),
    };
}

/// The lowest and highest values worth drawing. The lowest is never above three
/// quarters of the highest, or an app that is hardly moving would look as busy
/// as one that is.
const Limits = struct {
    lowest: i64,
    highest: i64,

    fn of(values: []const i64) Limits {
        var highest: i64 = 1;
        for (values) |kib| highest = @max(highest, kib);
        var lowest = @divTrunc(highest * 3, 4);
        for (values) |kib| lowest = @min(lowest, kib);
        return .{ .lowest = lowest, .highest = highest };
    }

    /// Where a value is between them, out of `steps`.
    fn place(self: Limits, kib: i64, steps: usize) usize {
        return @intCast(@divTrunc((kib - self.lowest) * @as(i64, @intCast(steps)), self.highest - self.lowest));
    }
};

fn spark(a: std.mem.Allocator, app: *const App, count: usize) ![]const u8 {
    const sampled = try sampleTrail(a, app.trail.items, count);
    const limits = Limits.of(sampled);
    var glyphs: std.ArrayList(u8) = .empty;
    for (sampled) |kib| try glyphs.print(a, "{u}", .{upward[1 + limits.place(kib, 7)]});
    return repeated(a, " ", spark_width -| sampled.len, glyphs.items);
}

/// The last value of each run of four readings. Runs are counted from the very
/// first reading, so a column does not change once it is drawn.
fn sampleTrail(a: std.mem.Allocator, trail: []const i64, count: usize) ![]i64 {
    var out: std.ArrayList(i64) = .empty;
    const newest = (count -| 1) / spark_stride;
    for (trail, count - trail.len..) |kib, nth| {
        if (nth / spark_stride + spark_width <= newest) continue;
        if (nth + 1 == count or nth % spark_stride == spark_stride - 1) try out.append(a, kib);
    }
    return out.items;
}

// --------------------------------------------------------------------- picked

fn pickedPanel(v: *View, p: *P) anyerror!void {
    var options: h.PanelOptions = .{
        .title = "No app picked",
        .title_color = v.t.muted,
        .border_color = v.t.secondary,
        .layout = .{ .size = v.picked },
    };
    if (v.app) |app| {
        options.title = app.name;
        options.title_color = appColor(v, app.name);
        options.subtitle = switch (app.heading()) {
            .down => "shrinking",
            .steady => "steady",
            .up => "growing",
        };
        options.subtitle_color = changeColor(v, app);
    }
    try p.panel(options, h.Body.with(v, pickedBody));
}

fn pickedBody(v: *View, p: *P) anyerror!void {
    const app = v.app orelse return;
    const t = v.t;
    const share = memory.percentOf(app.kib, v.memory.total_kib);
    var rows: std.ArrayList(h.widgets.KeyValueRow) = .empty;
    try rows.appendSlice(v.a, &.{
        r.kv("Memory", try p.fmt("{f}, {d}% of it all", .{ size(app.kib), share }), t.foreground),
        r.kv(try p.fmt("In {f}", .{span(v.memory.watchedMs())}), try changeText(v.a, app), changeColor(v, app)),
        r.kv("Range", try p.fmt("{f} to {f}", .{ size(app.least), size(app.most) }), t.foreground),
        r.kv("Processes", try p.fmt("{d}", .{app.processes}), t.foreground),
    });
    const twice = app.resident - app.kib;
    if (twice >= 1024) try rows.append(v.a, r.kv("Shared", try p.fmt("{f}, counted once", .{size(twice)}), t.muted));
    try p.keyValues(.{ .rows = rows.items, .spread = true });
    try p.draw(h.ui.DrawBody.with(v, drawHills));
}

/// An app's own history, one column to a reading, newest on the right.
fn drawHills(v: *View, s: h.Surface) anyerror!void {
    const app = v.app orelse return;
    if (s.isEmpty()) return;
    const color = appColor(v, app.name);
    const values = last(i64, app.trail.items, s.width());
    const limits = Limits.of(values);
    for (values, s.width() - values.len..) |kib, x| {
        var left = 1 + limits.place(kib, s.height() * 8 - 1);
        var y = s.height();
        while (left > 0) : (left -|= 8) {
            y -= 1;
            s.glyph(@intCast(x), @intCast(y), upward[@min(8, left)], .{ .fg = color });
        }
    }
}

// ------------------------------------------------------------------------ log

fn logPanel(v: *View, p: *P) anyerror!void {
    const total = v.memory.log.items.len;
    try p.panel(.{
        .title = "Noticed",
        .subtitle = if (total > 0) try p.fmt("{d}", .{total}) else "",
        .border_color = v.t.warning,
        .layout = .{ .size = v.noticed },
    }, h.Body.with(v, logBody));
}

fn logBody(v: *View, p: *P) anyerror!void {
    if (v.memory.log.items.len == 0) return p.label("Nothing worth a mention yet.");
    try p.draw(h.ui.DrawBody.with(v, drawLog));
}

/// Newest at the bottom, the way a log reads, scrolled back by the pane's
/// offset.
fn drawLog(v: *View, s: h.Surface) anyerror!void {
    v.ctx.hit(try std.fmt.allocPrint(v.a, "pane:{d}", .{log_pane}), s.hitRect(), 0);
    const log = v.memory.log.items;
    const start = log.len -| (s.height() + v.s.panes[log_pane].offset);
    for (log[start..@min(log.len, start + s.height())], 0..) |line, y| {
        const row: isize = @intCast(y);
        const glyph, const color = logStyle(v.t, line.kind);
        const time = try std.fmt.allocPrint(v.a, "{f} ", .{memory.timeOfDay(line.at, line.zone)});
        const x = s.text(0, row, time, .{ .fg = v.t.muted });
        _ = s.text(@intCast(x), row, try std.fmt.allocPrint(v.a, "{s} {s}", .{ glyph, line.text }), .{ .fg = color });
    }
}

fn logStyle(t: *const Theme, kind: memory.Kind) struct { []const u8, Color } {
    return switch (kind) {
        .up => .{ "▲", t.warning },
        .down => .{ "▼", t.success },
        .gone => .{ "×", t.accent },
        .tight => .{ "!", t.warning },
        .full => .{ "!", t.danger },
        .calm => .{ "✓", t.success },
    };
}
