//! The memory screen: against the reference's cells, and its model alone.
const std = @import("std");
const h = @import("hqtui");
const m = @import("model.zig");
const apps = @import("apps.zig");
const memory = @import("memory.zig");
const memory_view = @import("memory_view.zig");
const reference = @import("reference.zig");
const story = @import("story.zig");
const view = @import("view.zig");
const rowHash = @import("tests.zig").rowHash;
const t = std.testing;
const Memory = memory.Memory;

const mib = 1024;
const gib = 1024 * mib;

fn int(v: m.Value) i64 {
    return @intFromFloat(m.num(v));
}
fn count(v: m.Value) usize {
    return @intCast(int(v));
}
fn fixture(a: std.mem.Allocator) !m.Value {
    const raw = try std.Io.Dir.cwd().readFileAlloc(t.io, @import("build_options").fixtures ++ "/demo-memory.json", a, .limited(8 * 1024 * 1024));
    return std.json.parseFromSliceLeaky(m.Value, a, raw, .{});
}
fn recorded(a: std.mem.Allocator, v: m.Value) !memory.Reading {
    const entries = m.arr(m.get(v, "apps"));
    const out = try a.alloc(memory.AppReading, entries.len);
    for (out, entries) |*app, entry| app.* = .{
        .name = m.string(m.get(entry, "name")),
        .kib = int(m.get(entry, "kib")),
        .processes = int(m.get(entry, "processes")),
        .resident = int(m.get(entry, "resident")),
    };
    return .{
        .at = int(m.get(v, "at")),
        .zone = int(m.get(v, "zone")),
        .total_kib = int(m.get(v, "totalKib")),
        .used_kib = int(m.get(v, "usedKib")),
        .apps = out,
    };
}
fn frame(s: *m.State, width: usize, height: usize, theme: []const u8) !h.RenderedScreen {
    const body = h.Body.with(s, memory_view.render);
    if (s.collapse) return h.renderCollapsedToScreen(t.allocator, width, height, theme, body);
    return h.renderToScreen(t.allocator, width, height, theme, body);
}
/// A frame nobody looks at.
fn draw(s: *m.State, width: usize, height: usize) !void {
    var screen = try frame(s, width, height, "dark");
    screen.deinit();
}

const Size = struct { []const u8, i64 };
/// One reading of a 16 GiB machine: seconds, MiB used, and MiB for each app.
fn feed(mem: *Memory, seconds: i64, used: i64, sizes: []const Size) !void {
    var entries: [16]memory.AppReading = undefined;
    for (sizes, 0..) |one, i| entries[i] = .{ .name = one[0], .kib = one[1] * mib, .processes = 1, .resident = one[1] * mib };
    try mem.observe(.{ .at = seconds * 1000, .zone = 0, .total_kib = 16 * gib, .used_kib = used * mib, .apps = entries[0..sizes.len] });
}
fn expectLog(mem: Memory, expected: []const []const u8) !void {
    try t.expectEqual(expected.len, mem.log.items.len);
    for (expected, mem.log.items) |text, line| try t.expectEqualStrings(text, line.text);
}
/// The row `followPick` lights, with a filter.
fn pick(mem: *Memory, filter: []const u8, cursor: usize) !usize {
    const rows = try mem.matching(t.allocator, filter);
    defer t.allocator.free(rows);
    return mem.followPick(rows, cursor);
}

test "the memory screen matches TypeScript reference cells" {
    var arena = std.heap.ArenaAllocator.init(t.allocator);
    defer arena.deinit();
    const vectors = try fixture(arena.allocator());
    const trace = m.arr(m.get(vectors, "trace"));
    const cases = m.arr(m.get(vectors, "cases"));
    try t.expect(cases.len > 0);
    for (cases) |case| {
        var s = try m.State.init(t.allocator, true, 1337);
        defer s.deinit();
        for (trace[0..count(m.get(case, "readings"))]) |entry| {
            try s.memory.observe(try recorded(arena.allocator(), entry));
        }
        s.screen = m.memory_screen;
        s.memory.picked = m.string(m.get(case, "picked"));
        s.real = !std.mem.startsWith(u8, m.string(m.get(case, "source")), "simulated");
        s.filter.append(m.string(m.get(case, "filter")));
        s.collapse = m.get(case, "collapsed").bool;
        s.panes[memory_view.log_pane].offset = count(m.get(case, "logBack"));
        const width = count(m.get(case, "width"));
        const height = count(m.get(case, "height"));
        const theme = m.string(m.get(case, "theme"));
        var screen = try frame(&s, width, height, theme);
        defer screen.deinit();
        const hashes = m.arr(m.get(case, "hashes"));
        try t.expectEqual(height, hashes.len);
        for (hashes, 0..) |expected, y| {
            const hash = rowHash(&screen, width, y);
            if (hash == int(expected)) continue;
            std.debug.print("memory {d}x{d}/{s}{s} after {d}, row {d}: {s}\n", .{ width, height, theme, if (s.collapse) " collapsed" else "", count(m.get(case, "readings")), y, try screen.line(y) });
            try t.expectEqual(int(expected), hash);
        }
    }
}
test "the story is the recorded trace" {
    var arena = std.heap.ArenaAllocator.init(t.allocator);
    defer arena.deinit();
    const trace = m.arr(m.get(try fixture(arena.allocator()), "trace"));
    try t.expect(trace.len > story.night);
    for (trace, 0..) |entry, step| {
        var stage: story.Stage = undefined;
        try t.expectEqualDeep(try recorded(arena.allocator(), entry), story.reading(step, &stage));
    }
}

test "apps are listed biggest first, and ties go by code point" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    try feed(&mem, 0, 4096, &.{ .{ "b", 100 }, .{ "small", 10 }, .{ "\u{1F600}", 100 }, .{ "～", 100 }, .{ "a", 100 } });
    for ([_][]const u8{ "a", "b", "～", "\u{1F600}", "small" }, mem.apps.items) |name, app| try t.expectEqualStrings(name, app.name);
}
test "growth is measured over the last minute" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    var at: i64 = 0;
    while (at <= 200) : (at += 10) try feed(&mem, at, 4096, &.{.{ "app", 1000 + at }});
    try t.expectEqual(60 * mib, mem.apps.items[0].change);
    try t.expectEqual(memory.Heading.up, mem.apps.items[0].heading());
}
test "a long climb is one line in the log, and an opening is another" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    var at: i64 = 0;
    while (at <= 100) : (at += 2) try feed(&mem, at, 4096, &.{.{ "app", 1000 + at * 40 }});
    try expectLog(mem, &.{"app grew 3.9 GiB in 1m 40s, now 4.9 GiB"});
    try feed(&mem, 102, 4096, &.{ .{ "app", 5000 }, .{ "young", 800 } });
    try feed(&mem, 104, 4096, &.{.{ "young", 800 }});
    try expectLog(mem, &.{ "app grew 3.9 GiB in 1m 40s, now 4.9 GiB", "young opened, now 800 MiB", "app quit holding 4.9 GiB" });
}
test "turning round is noticed" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    for (0..11) |i| try feed(&mem, @intCast(i), 4096, &.{.{ "app", 1000 + @as(i64, @intCast(i)) * 100 }});
    for (11..21) |i| try feed(&mem, @intCast(i), 4096, &.{.{ "app", 2000 - (@as(i64, @intCast(i)) - 10) * 150 }});
    try t.expectEqual(@as(usize, 2), mem.log.items.len);
    try t.expectEqual(memory.Kind.up, mem.log.items[0].kind);
    try t.expectEqual(memory.Kind.down, mem.log.items[1].kind);
}
test "a climb goes on after the log has let its line go" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    // Every visitor opens and quits, which fills the log past its limit.
    for (0..150) |i| {
        var buf: [32]u8 = undefined;
        const visitor = try std.fmt.bufPrint(&buf, "visitor{d}", .{i});
        try feed(&mem, @intCast(i), 4096, &.{ .{ "app", 1000 + @as(i64, @intCast(i)) * 100 }, .{ visitor, 2000 } });
    }
    try t.expectEqual(@as(usize, 200), mem.log.items.len);
    for (mem.log.items) |line| try t.expect(!std.mem.startsWith(u8, line.text, "app "));
    try t.expectEqualStrings("visitor149 opened, now 2.0 GiB", mem.log.items[198].text);
    try t.expectEqualStrings("visitor148 quit holding 2.0 GiB", mem.log.items[199].text);
}
test "getting tight and recovering is logged once each, without flicker" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    for ([_]i64{ 8192, 14029, 13824, 14029, 13824, 15565, 15258, 14336, 12288, 8192 }, 0..) |used, i| {
        try feed(&mem, @intCast(i * 2), used, &.{.{ "app", 100 }});
    }
    try expectLog(mem, &.{
        "Memory is tight, 86% used",  "Memory is nearly full, 95% used",
        "Memory is easing, 88% used", "Memory has recovered, 75% used",
    });
}
test "the same reading twice, or an empty one, changes nothing" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    try feed(&mem, 0, 4096, &.{.{ "app", 100 }});
    try feed(&mem, 0, 8192, &.{.{ "app", 900 }});
    try feed(&mem, 2, 8192, &.{});
    try t.expectEqual(@as(usize, 1), mem.count);
    try t.expectEqual(4 * gib, mem.used_kib);
    try t.expectEqual(100 * mib, mem.apps.items[0].kib);
}
test "the outlook only speaks up when memory is running out" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    var calm = Memory.init(t.allocator);
    defer calm.deinit();
    for (0..31) |i| {
        const at: i64 = @intCast(i * 2);
        try feed(&mem, at, 8192 + @divTrunc(at * 1024, 30), &.{.{ "app", 100 }});
        try feed(&calm, at, 8192, &.{.{ "app", 100 }});
    }
    try t.expectFmt("3m", "{f}", .{mem.outlook().?});
    try t.expectEqual(null, calm.outlook());
}
test "a big newcomer takes the color of the smallest app that has one" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    const sizes = [_]Size{ .{ "a", 600 }, .{ "b", 500 }, .{ "c", 400 }, .{ "d", 300 }, .{ "e", 200 }, .{ "f", 100 }, .{ "new", 900 } };
    try feed(&mem, 0, 4096, sizes[0..6]);
    try feed(&mem, 2, 4096, &sizes);
    for ([_][]const u8{ "a", "b", "c", "d", "e", "new" }, mem.slots) |expected, name| try t.expectEqualStrings(expected, name);
}
test "sizes, times and percentages" {
    for ([_]i64{ 0, 1023, 312 * mib, gib - 1, 1536 * gib }, [_][]const u8{ "0 KiB", "1023 KiB", "312 MiB", "1.0 GiB", "1.5 TiB" }) |kib, expected| {
        try t.expectFmt(expected, "{f}", .{memory.size(kib)});
    }
    for ([_]i64{ 59_999, 60_000, 245_000, 3_723_000 }, [_][]const u8{ "59s", "1m", "4m 5s", "1h 2m" }) |ms, expected| {
        try t.expectFmt(expected, "{f}", .{memory.span(ms)});
    }
    try t.expectFmt("00:30:00", "{f}", .{memory.timeOfDay(3_600_000, -30)});
    try t.expectFmt("01:01:01", "{f}", .{memory.timeOfDay(90_061_000, 0)});
    try t.expectEqual(@as(i64, 1), memory.percentOf(1, 200));
    try t.expectEqual(@as(i64, 0), memory.percentOf(1, 0));
}
test "a filter hides the pick without forgetting it, and quitting gives it up" {
    var mem = Memory.init(t.allocator);
    defer mem.deinit();
    try feed(&mem, 0, 4096, &.{ .{ "alpha", 300 }, .{ "beta", 200 } });
    _ = try pick(&mem, "", 0);
    _ = try pick(&mem, "BET", 0);
    try t.expectEqualStrings("alpha", mem.picked);
    try t.expectEqual(@as(usize, 0), try pick(&mem, "", 0));
    try feed(&mem, 2, 4096, &.{ .{ "beta", 200 }, .{ "gamma", 100 } });
    _ = try pick(&mem, "", 0);
    try t.expectEqualStrings("beta", mem.picked);
}

test "m opens the last screen and arrows move the pick" {
    var s = try m.State.init(t.allocator, false, 42);
    defer s.deinit();
    _ = try s.key("m", "m");
    try t.expectEqual(m.screens.len - 1, s.screen);
    try s.tellStory(60);
    try draw(&s, 120, 40);
    try t.expectEqualStrings("stacker", s.memory.picked);
    _ = try s.key("down", "");
    try draw(&s, 120, 40);
    try t.expectEqualStrings("skycam", s.memory.picked);
    // The list reorders, and the cursor goes with its app.
    const before = s.panes[memory_view.apps_pane].selected;
    var stage: story.Stage = undefined;
    try s.memory.observe(story.reading(130, &stage));
    try draw(&s, 120, 40);
    try t.expectEqualStrings("skycam", s.memory.picked);
    try t.expect(s.panes[memory_view.apps_pane].selected != before);
}
test "r starts the story over, on its own screen and never on a real machine" {
    var s = try m.State.init(t.allocator, false, 42);
    defer s.deinit();
    for (0..5) |_| try s.playStory();
    _ = try s.key("r", "r");
    try t.expectEqual(@as(usize, 45), s.memory.count);
    _ = try s.key("m", "m");
    _ = try s.key("r", "r");
    try t.expectEqual(@as(usize, 40), s.memory.count);
    var real = try m.State.init(t.allocator, true, 42);
    defer real.deinit();
    _ = try real.key("m", "m");
    _ = try real.key("r", "r");
    try real.playStory();
    try t.expectEqual(@as(usize, 0), real.memory.count);
    var screen = try frame(&real, 120, 40, "dark");
    defer screen.deinit();
    try t.expect(screen.contains("Waiting for the first reading"));
    try t.expect(!screen.contains("invented"));
}
test "the palette goes to memory" {
    var s = try m.State.init(t.allocator, false, 42);
    defer s.deinit();
    _ = try s.key("ctrl+k", "");
    _ = try s.key("m", "memory");
    _ = try s.key("enter", "");
    try t.expectEqual(@as(usize, m.memory_screen), s.screen);
}
test "both lists can be reached with the mouse" {
    var s = try m.State.init(t.allocator, false, 42);
    defer s.deinit();
    try s.tellStory(story.climax);
    s.screen = m.memory_screen;
    var screen = try h.renderToScreen(t.allocator, 120, 40, "dark", h.Body.with(&s, view.render));
    defer screen.deinit();
    var found: usize = 0;
    for (screen.regions) |region| {
        if (m.eq(region.id, "pane:80") or m.eq(region.id, "pane:81")) found += 1;
    }
    try t.expectEqual(@as(usize, 2), found);
    s.panes[memory_view.log_pane].move(-1);
    try t.expectEqual(@as(usize, 1), s.panes[memory_view.log_pane].offset);
}
test "it draws at every size in both border modes" {
    var s = try m.State.init(t.allocator, false, 42);
    defer s.deinit();
    for ([_]usize{ 0, 1, story.climax }) |steps| {
        try s.tellStory(steps);
        for ([_][2]usize{ .{ 1, 1 }, .{ 2, 2 }, .{ 10, 4 }, .{ 40, 12 }, .{ 80, 16 }, .{ 100, 24 }, .{ 300, 60 } }) |size| {
            for ([_]bool{ false, true }) |collapse| {
                s.collapse = collapse;
                try draw(&s, size[0], size[1]);
            }
        }
    }
}

test "500 database workers are not 500 databases" {
    var arena = std.heap.ArenaAllocator.init(t.allocator);
    defer arena.deinit();
    const status = "Name:\tpostgres\nVmRSS:\t 8024000 kB\nRssAnon:\t 4000 kB\nRssFile:\t 20000 kB\nRssShmem:\t 8000000 kB\n";
    const workers: [500]apps.ProcessMemory = @splat(apps.parseStatus(status, "postgres: worker\x00").?);
    const found = try apps.groupApps(arena.allocator(), &workers);
    try t.expectEqual(@as(usize, 1), found.len);
    try t.expectEqualDeep(memory.AppReading{ .name = "postgres", .kib = 500 * 4000 + 20_000 + 8_000_000, .processes = 500, .resident = 500 * 8_024_000 }, found[0]);
}
test "processes without memory, old kernels, and no processes at all" {
    try t.expectEqual(null, apps.parseStatus("Name:\tkworker/0:1\nState:\tI (idle)\n", ""));
    const old = apps.parseStatus("Name:\tvim\nVmRSS:\t 900 kB\n", "vim\x00").?;
    try t.expectEqualDeep(apps.ProcessMemory{ .name = "vim", .own = 900 }, old);
    try t.expectEqual(null, try apps.takeReading(t.allocator, &.{}, 1024, 10, 0, 0));
    try t.expectEqual(null, try apps.takeReading(t.allocator, &.{old}, 0, 0, 0, 0));
}
test "programs are named by what was run" {
    for ([_][3][]const u8{
        .{ "chrome", "/opt/google/chrome/chrome --type=renderer --foo", "chrome" },
        .{ "postgres", "postgres: checkpointer ", "postgres" },
        .{ "nginx", "nginx: worker process\x00", "nginx" },
        .{ "zsh", "-zsh\x00", "zsh" },
        .{ "slack", "/proc/self/exe\x00--type=utility\x00", "slack" },
        .{ "Web Content", "Web\x00", "Web Content" },
        .{ "bash", "", "bash" },
        .{ "next-server (v1", "next-server (v16.2.0)\x00", "next-server" },
    }) |case| try t.expectEqualStrings(case[2], apps.linuxName(case[0], case[1]));
}
test "time zones are minutes east" {
    try t.expectEqual(@as(?i64, 330), apps.parseZone("+0530\n"));
    try t.expectEqual(@as(?i64, -480), apps.parseZone("-0800"));
    try t.expectEqual(@as(?i64, null), apps.parseZone("UTC"));
}
test "on Linux this very process is in the list" {
    if (@import("builtin").os.tag != .linux) return;
    var arena = std.heap.ArenaAllocator.init(t.allocator);
    defer arena.deinit();
    const found = try apps.linuxProcesses(arena.allocator(), t.io);
    try t.expect(found.len > 1);
    for (found) |process| try t.expect(process.own >= 0 and process.name.len > 0);
}
test "decimals are written as JavaScript writes them" {
    for ([_]f64{ 0, 0.15, 0.25, 0.35, 1.005, 2.5, 9.96, 1023.96 }, [_]usize{ 1, 1, 1, 1, 2, 0, 1, 1 }, [_][]const u8{ "0.0", "0.1", "0.3", "0.3", "1.00", "3", "10.0", "1024.0" }) |value, digits, expected| {
        const text = try reference.toFixed(t.allocator, value, digits);
        defer t.allocator.free(text);
        try t.expectEqualStrings(expected, text);
    }
}
