//! The invented machine behind `--sim`, ported from
//! apps/demo/src/memory/story.ts: the night shift at a small observatory.
//!
//! `stacker` adds up photographs until there is hardly any memory left, just as
//! `aurora` opens. It saves its work and lets go. Then `moonphase` leaks, slowly
//! enough to miss, until it dies, and `archiver` tidies up at dawn.
const std = @import("std");
const memory = @import("memory.zig");

/// Readings in one night; after the last it is dusk again.
pub const night = 240;
/// Readings already taken when the curtain goes up, so the picture is not blank.
pub const prelude = 40;
/// The climax, which is what a single picture of the story should show.
pub const climax = 112;
/// How often the demo plays a reading, in seconds. Each covers two, so the
/// night passes four times too fast.
pub const play_seconds = 0.5;
const step_ms = 2000;
/// 22:15, when it gets properly dark.
const dusk_ms = 80_100_000;
const total_mib = 32_768;
/// The kernel and everything else that is not an app.
const system_mib = 2_300;

/// Steps and MiB. The size runs straight from one to the next; outside them
/// the part is not running.
const Script = []const [2]i64;

const Part = struct {
    name: []const u8,
    processes: i64,
    /// MiB each extra process shares with the first, which must not be counted
    /// again.
    shared: i64,
    script: Script,
};

const cast = [_]Part{
    .{
        .name = "stacker",
        .processes = 9,
        .shared = 40,
        .script = &.{ .{ 0, 1300 }, .{ 40, 1300 }, .{ 104, 11400 }, .{ 116, 11900 }, .{ 126, 3000 }, .{ 160, 1400 }, .{ 239, 1300 } },
    },
    .{ .name = "skycam", .processes = 1, .shared = 0, .script = &.{ .{ 0, 2900 }, .{ 239, 2900 } } },
    .{ .name = "starmap", .processes = 3, .shared = 210, .script = &.{ .{ 0, 2600 }, .{ 239, 2600 } } },
    .{ .name = "moonphase", .processes = 17, .shared = 90, .script = &.{ .{ 0, 2400 }, .{ 60, 2600 }, .{ 140, 3900 }, .{ 184, 6200 } } },
    .{ .name = "moonphase", .processes = 4, .shared = 90, .script = &.{ .{ 192, 700 }, .{ 214, 2400 }, .{ 239, 2400 } } },
    .{ .name = "logbook", .processes = 48, .shared = 900, .script = &.{ .{ 0, 2200 }, .{ 239, 2200 } } },
    .{ .name = "aurora", .processes = 4, .shared = 120, .script = &.{ .{ 82, 700 }, .{ 90, 4300 }, .{ 150, 4200 }, .{ 205, 3600 } } },
    .{ .name = "archiver", .processes = 2, .shared = 10, .script = &.{ .{ 196, 200 }, .{ 212, 2700 }, .{ 232, 1500 } } },
    .{ .name = "nightradio", .processes = 1, .shared = 0, .script = &.{ .{ 0, 480 }, .{ 239, 480 } } },
    .{ .name = "domekeeper", .processes = 1, .shared = 0, .script = &.{ .{ 0, 340 }, .{ 239, 340 } } },
    .{ .name = "weathervane", .processes = 2, .shared = 12, .script = &.{ .{ 0, 210 }, .{ 239, 210 } } },
    .{ .name = "shell", .processes = 6, .shared = 4, .script = &.{ .{ 0, 120 }, .{ 239, 120 } } },
    .{ .name = "teatimer", .processes = 1, .shared = 0, .script = &.{ .{ 0, 64 }, .{ 239, 64 } } },
};

/// Where a reading's apps are put. The caller owns it.
pub const Stage = [cast.len]memory.AppReading;

/// The size of a part at a step, in MiB, or null when it is not running.
fn scripted(script: Script, step: i64) ?i64 {
    for (script[0 .. script.len - 1], script[1..]) |from, to| {
        if (step < from[0] or step > to[0]) continue;
        return from[1] + @divTrunc((to[1] - from[1]) * (step - from[0]), to[0] - from[0]);
    }
    return null;
}

/// A wobble of up to one percent, because nothing real sits perfectly still.
fn wobble(mib: i64, step: i64, part: i64) i64 {
    return @divTrunc(mib * @mod(step * (5 + 2 * part), 9), 800);
}

fn play(part: Part, index: i64, step: i64) ?memory.AppReading {
    const base = scripted(part.script, step) orelse return null;
    // The camera fills a buffer and empties it, over and over.
    const buffer = if (std.mem.eql(u8, part.name, "skycam")) @mod(step, 24) * 20 else 0;
    const mib = base + buffer + wobble(base, step, index);
    return .{
        .name = part.name,
        .kib = mib * 1024,
        .processes = part.processes,
        .resident = (mib + part.shared * (part.processes - 1)) * 1024,
    };
}

/// Reading number `step` of the story, which loops forever.
pub fn reading(step: usize, stage: *Stage) memory.Reading {
    var held: i64 = 0;
    var n: usize = 0;
    for (cast, 0..) |part, i| {
        const app = play(part, @intCast(i), @intCast(step % night)) orelse continue;
        stage[n] = app;
        n += 1;
        held += app.kib;
    }
    return .{
        .at = dusk_ms + @as(i64, @intCast(step)) * step_ms,
        .zone = 0,
        .total_kib = total_mib * 1024,
        .used_kib = held + system_mib * 1024,
        .apps = stage[0..n],
    };
}

/// The story from the beginning: `steps` readings already in.
pub fn remembered(gpa: std.mem.Allocator, steps: usize) !memory.Memory {
    var result = memory.Memory.init(gpa);
    errdefer result.deinit();
    for (0..steps) |step| {
        var stage: Stage = undefined;
        try result.observe(reading(step, &stage));
    }
    return result;
}
