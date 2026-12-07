//! hqtui (ports/zig) side of benchmarks/README.md. Mirrors benchmarks/typescript/hqtui.ts.
//!   hqtui-bench [iterations]   JSON lines
//!   hqtui-bench --show         print the scene as plain text
const std = @import("std");
const builtin = @import("builtin");
const hqtui = @import("hqtui");
const build_options = @import("build_options");

const width = 200;
const height = 50;
const cells = width * height;

/// The 60 rows, formatted once; scene.update rewrites one CPU string per tick.
const Scene = struct {
    text: [60][4][16]u8 = undefined,
    len: [60][4]usize = undefined,
    cell_slices: [60][4][]const u8 = undefined,
    rows: [60]hqtui.widgets.TableRow = undefined,

    fn init(self: *Scene) void {
        for (0..60) |i| {
            self.set(i, 0, "{d}", .{1000 + i});
            self.set(i, 1, "process-{d}", .{i});
            self.set(i, 2, "{d:.1}", .{@as(f64, @floatFromInt(i % 100)) / 2.0});
            self.set(i, 3, "{d:.1}", .{@as(f64, @floatFromInt(i % 40)) / 3.0});
        }
    }

    fn set(self: *Scene, row: usize, col: usize, comptime fmt: []const u8, args: anytype) void {
        const s = std.fmt.bufPrint(&self.text[row][col], fmt, args) catch unreachable;
        self.len[row][col] = s.len;
        self.cell_slices[row][col] = self.text[row][col][0..s.len];
        self.rows[row] = .{ .cells = &self.cell_slices[row] };
    }

    fn view(self: *Scene, ui: *hqtui.Container) anyerror!void {
        try ui.panel(.{ .title = "Processes" }, hqtui.Body.with(self, table));
    }

    fn table(self: *Scene, p: *hqtui.Container) anyerror!void {
        try p.table(.{
            .rows = &self.rows,
            .columns = &.{
                .{ .title = "PID", .width = .{ .cells = 8 }, .alignment = .right },
                .{ .title = "Name" },
                .{ .title = "CPU%", .width = .{ .cells = 7 }, .alignment = .right },
                .{ .title = "MEM%", .width = .{ .cells = 7 }, .alignment = .right },
            },
        }, "");
    }

    fn render(self: *Scene, gpa: std.mem.Allocator) !hqtui.testing.RenderedScreen {
        return hqtui.testing.renderToScreen(gpa, width, height, "dark", hqtui.Body.with(self, view));
    }
};

fn nowNs(io: std.Io) i128 {
    return @intCast(std.Io.Timestamp.now(io, .awake).nanoseconds);
}

const Out = struct {
    io: std.Io,
    fn emit(self: Out, workload: []const u8, n: i64, ns: f64, bytes: f64, note: []const u8) !void {
        var buf: [1024]u8 = undefined;
        const line = try std.fmt.bufPrint(&buf,
            \\{{"language":"zig","library":"hqtui","library_version":"{s}","runtime":"zig {s}","workload":"{s}","width":{d},"height":{d},"iterations":{d},"ns_per_frame":{d:.1},"bytes_per_frame":{d:.1},"note":"{s}"}}
            \\
        , .{ build_options.hqtui_version, builtin.zig_version_string, workload, width, height, n, ns, bytes, note });
        try std.Io.File.stdout().writeStreamingAll(self.io, line);
    }
};

pub fn main(init: std.process.Init) !void {
    const gpa = init.gpa;
    const io = init.io;
    const out: Out = .{ .io = io };

    var args = init.minimal.args.iterate();
    _ = args.skip();
    var iterations: i64 = 2000;
    if (args.next()) |arg| {
        if (std.mem.eql(u8, arg, "--show")) {
            var scene: Scene = .{};
            scene.init();
            var screen = try scene.render(gpa);
            defer screen.deinit();
            const text = try screen.text();
            try std.Io.File.stdout().writeStreamingAll(io, text);
            try std.Io.File.stdout().writeStreamingAll(io, "\n");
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
        var a = try hqtui.FrameBuffer.init(gpa, width, height);
        defer a.deinit();
        var b = try hqtui.FrameBuffer.init(gpa, width, height);
        defer b.deinit();
        var encoder = hqtui.Encoder.init(gpa, .{ .colors = .truecolor });
        defer encoder.deinit();
        const style: hqtui.Style = .{ .fg = hqtui.Color.rgb(88, 166, 255), .bg = hqtui.Color.rgb(5, 7, 10), .attrs = .none };
        var bytes: usize = 0;
        var start: i128 = 0;
        var tick: i64 = -100;
        while (tick < iterations) : (tick += 1) {
            if (tick == 0) start = nowNs(io);
            const t: usize = @intCast(tick + 100);
            for (0..mode.count) |i| {
                const pos = if (mode.sparse) i * 97 % cells else i;
                const cp: u32 = @intCast('A' + (t + i) % 26);
                _ = b.setCell(@intCast(pos % width), @intCast(pos / width), cp, style);
            }
            const result = try encoder.encode(&a, &b, tick == -100);
            if (tick >= 0) bytes += result.output.len;
            a.copyFrom(&b);
        }
        const elapsed: f64 = @floatFromInt(nowNs(io) - start);
        const n: f64 = @floatFromInt(iterations);
        try out.emit(mode.name, iterations, elapsed / n, @as(f64, @floatFromInt(bytes)) / n, "");
    }

    {
        var blank = try hqtui.FrameBuffer.init(gpa, width, height);
        defer blank.deinit();
        var scene: Scene = .{};
        scene.init();
        var bytes: usize = 0;
        var start: i128 = 0;
        var tick: i64 = -100;
        while (tick < scene_iterations) : (tick += 1) {
            if (tick == 0) start = nowNs(io);
            var screen = try scene.render(gpa);
            defer screen.deinit();
            var encoder = hqtui.Encoder.init(gpa, .{ .colors = .truecolor });
            defer encoder.deinit();
            const result = try encoder.encode(&blank, &screen.buffer, true);
            if (tick >= 0) bytes += result.output.len;
        }
        const elapsed: f64 = @floatFromInt(nowNs(io) - start);
        const n: f64 = @floatFromInt(scene_iterations);
        try out.emit("scene.full", scene_iterations, elapsed / n, @as(f64, @floatFromInt(bytes)) / n, "");
    }
    {
        var scene: Scene = .{};
        scene.init();
        var encoder = hqtui.Encoder.init(gpa, .{ .colors = .truecolor });
        defer encoder.deinit();
        // Two screens alive at a time: the previous frame and the new one.
        var prev: ?hqtui.testing.RenderedScreen = null;
        var blank = try hqtui.FrameBuffer.init(gpa, width, height);
        defer blank.deinit();
        var bytes: usize = 0;
        var start: i128 = 0;
        var tick: i64 = -100;
        while (tick < scene_iterations) : (tick += 1) {
            if (tick == 0) start = nowNs(io);
            const t: usize = @intCast(tick + 100);
            scene.set(t % 60, 2, "{d:.1}", .{@as(f64, @floatFromInt((t * 7) % 1000)) / 10.0});
            const next = try scene.render(gpa);
            const prev_buf = if (prev) |*p| &p.buffer else &blank;
            const result = try encoder.encode(prev_buf, &next.buffer, tick == -100);
            if (tick >= 0) bytes += result.output.len;
            if (prev) |*p| p.deinit();
            prev = next;
        }
        if (prev) |*p| p.deinit();
        const elapsed: f64 = @floatFromInt(nowNs(io) - start);
        const n: f64 = @floatFromInt(scene_iterations);
        try out.emit("scene.update", scene_iterations, elapsed / n, @as(f64, @floatFromInt(bytes)) / n, "");
    }
}
