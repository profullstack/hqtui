//! libvaxis side of benchmarks/README.md, the same workloads as hqtui.zig.
//!   vaxis-bench [iterations]   JSON lines
//!   vaxis-bench --show         print the scene as plain text
//!
//! Output path: Vaxis.render into a std.Io.Writer.Allocating (in memory), with
//! the alternate screen entered so cursor moves are absolute, as a full-screen
//! app's are. Colors are .rgb (truecolor).
const std = @import("std");
const builtin = @import("builtin");
const vaxis = @import("vaxis");
const build_options = @import("build_options");
const Table = vaxis.widgets.Table;

const width = 200;
const height = 50;
const cells = width * height;

// hqtui's "dark" theme colors, so both libraries paint comparable color.
const BG: vaxis.Color = .{ .rgb = .{ 0x05, 0x07, 0x0a } };
const FG: vaxis.Color = .{ .rgb = .{ 0xc6, 0xd0, 0xdb } };
const BORDER: vaxis.Color = .{ .rgb = .{ 0x24, 0x30, 0x40 } };
const TITLE: vaxis.Color = .{ .rgb = .{ 0x7e, 0xe2, 0xff } };

const letters = blk: {
    var out: [26][]const u8 = undefined;
    for (0..26) |i| out[i] = &[_]u8{'A' + i};
    break :blk out;
};

/// One table row: libvaxis' Table reads the fields of a struct.
const Row = struct { pid: []const u8, name: []const u8, cpu: []const u8, mem: []const u8 };

const Rows = struct {
    text: [60][4][16]u8 = undefined,
    rows: [60]Row = undefined,

    fn init(self: *Rows) void {
        for (0..60) |i| {
            self.rows[i] = .{
                .pid = self.fmt(i, 0, "{d}", .{1000 + i}),
                .name = self.fmt(i, 1, "process-{d}", .{i}),
                .cpu = self.fmt(i, 2, "{d:.1}", .{@as(f64, @floatFromInt(i % 100)) / 2.0}),
                .mem = self.fmt(i, 3, "{d:.1}", .{@as(f64, @floatFromInt(i % 40)) / 3.0}),
            };
        }
    }

    fn fmt(self: *Rows, row: usize, col: usize, comptime f: []const u8, args: anytype) []const u8 {
        return std.fmt.bufPrint(&self.text[row][col], f, args) catch unreachable;
    }
};

// Interior is 200 - 2 (border) - 2 (one column of padding each side) = 196.
// libvaxis' Table indents each cell by `cell_x_off` (1), standing in for the
// one-column gap; Name takes the rest.
const col_widths = [_]u16{ 9, 196 - 9 - 8 - 8, 8, 8 };

fn drawScene(win: vaxis.Window, rows: []const Row) !void {
    win.fill(.{ .style = .{ .fg = FG, .bg = BG } });
    const panel = win.child(.{ .border = .{ .where = .all, .glyphs = .single_rounded, .style = .{ .fg = BORDER, .bg = BG } } });
    // Window borders have no title; applications print one over the top edge.
    _ = win.printSegment(.{ .text = " Processes ", .style = .{ .fg = TITLE, .bg = BG, .bold = true } }, .{ .col_offset = 1, .wrap = .none });
    const inner = panel.child(.{ .x_off = 1, .width = panel.width -| 2 });
    var ctx: Table.TableContext = .{
        .selected_bg = BG,
        .active_bg = BG,
        .hdr_bg_1 = BG,
        .hdr_bg_2 = BG,
        .row_bg_1 = BG,
        .row_bg_2 = BG,
        .header_names = .{ .custom = &.{ "PID", "Name", "CPU%", "MEM%" } },
        .header_align = .left,
        .col_align = .{ .all = .left },
        .col_width = .{ .static_individual = &col_widths },
    };
    try Table.drawTable(null, inner, rows, &ctx);
}

fn nowNs(io: std.Io) i128 {
    return @intCast(std.Io.Timestamp.now(io, .awake).nanoseconds);
}

fn emit(io: std.Io, workload: []const u8, n: i64, ns: f64, bytes: f64, note: []const u8) !void {
    var buf: [2048]u8 = undefined;
    const line = try std.fmt.bufPrint(&buf,
        \\{{"language":"zig","library":"libvaxis","library_version":"{s}","runtime":"zig {s}","workload":"{s}","width":{d},"height":{d},"iterations":{d},"ns_per_frame":{d:.1},"bytes_per_frame":{d:.1},"note":"{s}"}}
        \\
    , .{ build_options.vaxis_version, builtin.zig_version_string, workload, width, height, n, ns, bytes, note });
    try std.Io.File.stdout().writeStreamingAll(io, line);
}

/// A Vaxis sized 200x50 in the alternate screen, rendering into `out`.
fn setup(init: std.process.Init, out: *std.Io.Writer.Allocating) !vaxis.Vaxis {
    var vx = try vaxis.init(init.io, init.gpa, init.environ_map, .{});
    vx.caps.rgb = true;
    try vx.resize(init.gpa, &out.writer, .{ .rows = height, .cols = width, .x_pixel = 0, .y_pixel = 0 });
    try vx.enterAltScreen(&out.writer);
    out.clearRetainingCapacity();
    return vx;
}

pub fn main(init: std.process.Init) !void {
    const gpa = init.gpa;
    const io = init.io;

    var args = init.minimal.args.iterate();
    _ = args.skip();
    var iterations: i64 = 2000;
    if (args.next()) |arg| {
        if (std.mem.eql(u8, arg, "--show")) {
            var out: std.Io.Writer.Allocating = .init(gpa);
            defer out.deinit();
            var vx = try setup(init, &out);
            defer vx.deinit(gpa, &out.writer);
            var rows: Rows = .{};
            rows.init();
            try drawScene(vx.window(), &rows.rows);
            var text: std.ArrayList(u8) = .empty;
            defer text.deinit(gpa);
            for (0..height) |y| {
                const start = text.items.len;
                for (0..width) |x| try text.appendSlice(gpa, vx.screen.buf[y * width + x].char.grapheme);
                const trimmed = std.mem.trimEnd(u8, text.items[start..], " ");
                text.shrinkRetainingCapacity(start + trimmed.len);
                try text.append(gpa, '\n');
            }
            try std.Io.File.stdout().writeStreamingAll(io, text.items);
            return;
        }
        iterations = try std.fmt.parseInt(i64, arg, 10);
    }
    if (iterations < 100) return error.IterationsMustBeAtLeast100;
    const scene_iterations = @max(100, @divTrunc(iterations, 4));

    const Mode = struct { name: []const u8, count: usize, sparse: bool };
    for ([_]Mode{
        .{ .name = "core.unchanged", .count = 0, .sparse = false },
        .{ .name = "core.sparse", .count = 100, .sparse = true },
        .{ .name = "core.full", .count = cells, .sparse = false },
    }) |mode| {
        var out: std.Io.Writer.Allocating = try .initCapacity(gpa, 1 << 20);
        defer out.deinit();
        var vx = try setup(init, &out);
        defer vx.deinit(gpa, &out.writer);
        const win = vx.window();
        const style: vaxis.Style = .{ .fg = .{ .rgb = .{ 88, 166, 255 } }, .bg = .{ .rgb = .{ 5, 7, 10 } } };
        var bytes: usize = 0;
        var start: i128 = 0;
        var tick: i64 = -100;
        while (tick < iterations) : (tick += 1) {
            if (tick == 0) start = nowNs(io);
            const t: usize = @intCast(tick + 100);
            for (0..mode.count) |i| {
                const pos = if (mode.sparse) i * 97 % cells else i;
                win.writeCell(@intCast(pos % width), @intCast(pos / width), .{
                    .char = .{ .grapheme = letters[(t + i) % 26], .width = 1 },
                    .style = style,
                });
            }
            // Vaxis diffs `screen` against its own copy of the last frame and
            // updates that copy as it goes: steps 2 and 3 in one call.
            out.clearRetainingCapacity();
            if (tick == -100) vx.refresh = true;
            try vx.render(&out.writer);
            if (tick >= 0) bytes += out.written().len;
        }
        const elapsed: f64 = @floatFromInt(nowNs(io) - start);
        const n: f64 = @floatFromInt(iterations);
        try emit(io, mode.name, iterations, elapsed / n, @as(f64, @floatFromInt(bytes)) / n, "Vaxis.render diffs screen against its internal last frame and updates it (the copy step)");
    }

    {
        var out: std.Io.Writer.Allocating = try .initCapacity(gpa, 1 << 20);
        defer out.deinit();
        var vx = try setup(init, &out);
        defer vx.deinit(gpa, &out.writer);
        var rows: Rows = .{};
        rows.init();
        var bytes: usize = 0;
        var start: i128 = 0;
        var tick: i64 = -100;
        while (tick < scene_iterations) : (tick += 1) {
            if (tick == 0) start = nowNs(io);
            try drawScene(vx.window(), &rows.rows);
            out.clearRetainingCapacity();
            vx.refresh = true; // repaint every cell, as to a blank terminal
            try vx.render(&out.writer);
            if (tick >= 0) bytes += out.written().len;
        }
        const elapsed: f64 = @floatFromInt(nowNs(io) - start);
        const n: f64 = @floatFromInt(scene_iterations);
        try emit(io, "scene.full", scene_iterations, elapsed / n, @as(f64, @floatFromInt(bytes)) / n, "bordered Window + widgets.Table, Vaxis.render with refresh=true; Table has no right alignment so numbers are left-aligned; title printed over the border (Window borders have no title)");
    }
    {
        var out: std.Io.Writer.Allocating = try .initCapacity(gpa, 1 << 20);
        defer out.deinit();
        var vx = try setup(init, &out);
        defer vx.deinit(gpa, &out.writer);
        var rows: Rows = .{};
        rows.init();
        var bytes: usize = 0;
        var start: i128 = 0;
        var tick: i64 = -100;
        while (tick < scene_iterations) : (tick += 1) {
            if (tick == 0) start = nowNs(io);
            const t: usize = @intCast(tick + 100);
            rows.rows[t % 60].cpu = rows.fmt(t % 60, 2, "{d:.1}", .{@as(f64, @floatFromInt((t * 7) % 1000)) / 10.0});
            try drawScene(vx.window(), &rows.rows);
            out.clearRetainingCapacity();
            try vx.render(&out.writer);
            if (tick >= 0) bytes += out.written().len;
        }
        const elapsed: f64 = @floatFromInt(nowNs(io) - start);
        const n: f64 = @floatFromInt(scene_iterations);
        try emit(io, "scene.update", scene_iterations, elapsed / n, @as(f64, @floatFromInt(bytes)) / n, "bordered Window + widgets.Table, Vaxis.render diff against its last frame; numbers left-aligned (no right alignment in Table)");
    }
}
