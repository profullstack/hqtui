//! What the memory screen knows, ported from apps/demo/src/memory/model.ts:
//! readings go in, rows, sentences and log lines come out. There is no clock
//! and no randomness in here, and every quantity is a whole number of KiB or
//! milliseconds, so one recorded trace gives the same answers in every language.
const std = @import("std");
const unicode = @import("hqtui").unicode;
const Allocator = std.mem.Allocator;

/// One app at one moment: every process of one program, added up.
pub const AppReading = struct {
    name: []const u8,
    /// Memory it holds, with pages its processes share counted once where the
    /// platform can tell.
    kib: i64,
    processes: i64,
    /// What its processes report one by one, shared pages counted every time.
    resident: i64,
};

/// The machine at one moment.
pub const Reading = struct {
    /// Milliseconds since the epoch.
    at: i64,
    /// Minutes east of UTC, for writing `at` as local time.
    zone: i64,
    total_kib: i64,
    used_kib: i64,
    apps: []const AppReading,
};

pub const Kind = enum { up, down, gone, tight, full, calm };

pub const LogLine = struct { at: i64, zone: i64, kind: Kind, text: []const u8 };

/// Which way something is going. Growing is up.
pub const Heading = enum { down, steady, up };

/// One app moving a lot in one direction, which is one line in the log however
/// long it lasts.
const Swing = struct {
    growing: bool,
    from: i64,
    from_at: i64,
    best: i64,
    /// The size at which it last made real progress, and when.
    mark: i64,
    mark_at: i64,
    /// Which line of the log it is, counted from the very first.
    line: usize,

    /// How far `kib` is past `base`, in the direction of the swing.
    fn past(self: Swing, kib: i64, base: i64) i64 {
        return if (self.growing) kib - base else base - kib;
    }
};

pub const App = struct {
    name: []const u8,
    kib: i64,
    processes: i64 = 0,
    resident: i64 = 0,
    /// Recent sizes, oldest first. The last one belongs to the newest reading.
    trail: std.ArrayList(i64) = .empty,
    /// It was not there when watching began, so all of it is growth.
    opened: bool,
    /// The extremes since it last settled, which a swing is measured from.
    low: i64,
    low_at: i64,
    high: i64,
    high_at: i64,
    /// The extremes since it was first seen.
    most: i64,
    least: i64,
    /// Change over the last minute, or since it was first seen.
    change: i64 = 0,
    swing: ?Swing = null,

    /// Small wobbles are not news.
    pub fn heading(self: App) Heading {
        const floor: i64 = @max(16_384, @min(131_072, @divTrunc(self.kib, 20)));
        if (self.change >= floor) return .up;
        return if (self.change <= -floor) .down else .steady;
    }

    fn settle(self: *App, from: i64, at: i64) void {
        self.swing = null;
        self.low = from;
        self.high = from;
        self.low_at = at;
        self.high_at = at;
    }

    /// Biggest first; a tie goes by name, a code point at a time, which in
    /// UTF-8 is the order of the bytes.
    fn before(_: void, a: App, b: App) bool {
        if (a.kib != b.kib) return a.kib > b.kib;
        return std.mem.lessThan(u8, a.name, b.name);
    }
};

/// One column of the history picture.
pub const Stratum = struct {
    used_kib: i64,
    total_kib: i64,
    /// The size of the app in each color slot, zero for an empty slot.
    bands: [slot_count]i64,
    /// Whose colors they were then. A color can pass to another app later.
    owners: [slot_count][]const u8,
};

/// How far back "growing" looks.
const window_ms = 60_000;
/// Filling up further off than this is not worth a worry yet.
const soon_ms = 900_000;
/// A swing is over once it has gone this long without getting anywhere.
const quiet_ms = 20_000;
/// Readings kept, which is also the widest the history picture gets.
const kept = 240;
const log_kept = 200;
pub const slot_count = 6;
/// An app keeps its color until it falls out of the biggest eight...
const slot_keepers = 8;
/// ...or one of the biggest five needs it.
const slot_takers = 5;
/// Per mille of the machine at which it fills up, gets tight, and is nearly full.
pub const levels = [_]i64{ 700, 850, 940 };
/// A level is only left this far below where it began, so it cannot flicker.
const slack = 30;
pub const level_words = [_][]const u8{ "roomy", "filling up", "tight", "nearly full" };

pub const Headline = struct { text: []const u8, mood: Heading };

pub const Memory = struct {
    gpa: Allocator,
    zone: i64 = 0,
    total_kib: i64 = 0,
    used_kib: i64 = 0,
    /// When each recent reading was taken, oldest first.
    times: std.ArrayList(i64) = .empty,
    /// How many readings there have been in all.
    count: usize = 0,
    /// Biggest first.
    apps: std.ArrayList(App) = .empty,
    strata: std.ArrayList(Stratum) = .empty,
    /// Which app owns each color, "" for none.
    slots: [slot_count][]const u8 = @splat(""),
    /// An index into `level_words`.
    level: usize = 0,
    log: std.ArrayList(LogLine) = .empty,
    /// Lines the log has let go of, so a swing can still find its own.
    log_dropped: usize = 0,
    /// The app the user chose, by name, so it survives reordering.
    picked: []const u8 = "",
    /// The names on screen and the row that was lit, as of the last frame.
    listed: std.ArrayList([]const u8) = .empty,
    lit: usize = 0,
    /// Every name seen. The history outlives the apps in it, and a machine
    /// runs few different programs, so names are kept until the end.
    names: std.StringHashMapUnmanaged(void) = .empty,

    pub fn init(gpa: Allocator) Memory {
        return .{ .gpa = gpa };
    }

    pub fn deinit(self: *Memory) void {
        const gpa = self.gpa;
        for (self.apps.items) |*app| app.trail.deinit(gpa);
        for (self.log.items) |line| gpa.free(line.text);
        var names = self.names.keyIterator();
        while (names.next()) |name| gpa.free(name.*);
        self.names.deinit(gpa);
        self.times.deinit(gpa);
        self.apps.deinit(gpa);
        self.strata.deinit(gpa);
        self.log.deinit(gpa);
        self.listed.deinit(gpa);
        self.* = undefined;
    }

    /// Put one reading in. The same reading twice, or an empty one, changes
    /// nothing. Nothing of the reading is held on to.
    pub fn observe(self: *Memory, reading: Reading) !void {
        if (reading.total_kib <= 0 or reading.apps.len == 0) return;
        if (self.count > 0 and reading.at == self.newest()) return;
        self.zone = reading.zone;
        self.total_kib = reading.total_kib;
        self.used_kib = reading.used_kib;
        self.count += 1;
        try keep(i64, self.gpa, &self.times, reading.at);
        try self.observeApps(reading);
        self.assignSlots();
        try keep(Stratum, self.gpa, &self.strata, self.stratum());
        try self.observeLevel();
    }

    fn newest(self: Memory) i64 {
        return self.times.getLast();
    }

    fn intern(self: *Memory, name: []const u8) ![]const u8 {
        if (self.names.getKey(name)) |known| return known;
        const copy = try self.gpa.dupe(u8, name);
        errdefer self.gpa.free(copy);
        try self.names.put(self.gpa, copy, {});
        return copy;
    }

    /// How much change counts as "a lot" here: a fortieth of the machine,
    /// within reason.
    pub fn bigStep(self: Memory) i64 {
        return @max(65_536, @min(1_048_576, @divTrunc(self.total_kib, 40)));
    }

    fn observeApps(self: *Memory, reading: Reading) !void {
        var before = self.apps;
        self.apps = .empty;
        defer {
            for (before.items) |*app| app.trail.deinit(self.gpa);
            before.deinit(self.gpa);
        }
        try self.apps.ensureTotalCapacity(self.gpa, reading.apps.len);
        for (reading.apps) |entry| {
            const app = if (indexOf(before.items, entry.name)) |i|
                before.orderedRemove(i)
            else
                try self.newApp(entry, reading.at);
            self.apps.appendAssumeCapacity(app);
            try self.updateApp(&self.apps.items[self.apps.items.len - 1], entry, reading.at);
        }
        // Whatever is left was there last time and is not now.
        for (before.items) |app| try self.farewell(app);
        std.mem.sort(App, self.apps.items, {}, App.before);
    }

    fn newApp(self: *Memory, entry: AppReading, at: i64) !App {
        const opened = self.count > 1;
        const start = if (opened) 0 else entry.kib;
        return .{
            .name = try self.intern(entry.name),
            .kib = entry.kib,
            .opened = opened,
            .low = start,
            .low_at = at,
            .high = start,
            .high_at = at,
            .most = entry.kib,
            .least = entry.kib,
        };
    }

    fn updateApp(self: *Memory, app: *App, entry: AppReading, at: i64) !void {
        app.kib = entry.kib;
        app.processes = entry.processes;
        app.resident = entry.resident;
        app.most = @max(app.most, app.kib);
        app.least = @min(app.least, app.kib);
        try keep(i64, self.gpa, &app.trail, app.kib);
        app.change = self.changeOf(app.*);
        try self.followSwing(app, at);
    }

    /// Size now, less size a minute ago, or less the oldest size known.
    fn changeOf(self: Memory, app: App) i64 {
        const trail = app.trail.items;
        if (self.minuteAgo(trail.len)) |base| return app.kib - trail[base];
        return if (app.opened) app.kib else app.kib - trail[0];
    }

    /// In a list of `length` recent values, the index of the one a minute old.
    fn minuteAgo(self: Memory, length: usize) ?usize {
        const shift = self.times.items.len - length;
        var i = length;
        while (i > 0) {
            i -= 1;
            if (self.newest() - self.times.items[i + shift] >= window_ms) return i;
        }
        return null;
    }

    // ------------------------------------------------------------ happenings

    fn say(self: *Memory, kind: Kind, comptime pattern: []const u8, args: anytype) !void {
        const text = try std.fmt.allocPrint(self.gpa, pattern, args);
        errdefer self.gpa.free(text);
        try self.log.append(self.gpa, .{ .at = self.newest(), .zone = self.zone, .kind = kind, .text = text });
        if (self.log.items.len <= log_kept) return;
        self.gpa.free(self.log.orderedRemove(0).text);
        self.log_dropped += 1;
    }

    fn farewell(self: *Memory, app: App) !void {
        if (app.kib < self.bigStep()) return;
        try self.say(.gone, "{s} quit holding {f}", .{ app.name, size(app.kib) });
    }

    fn followSwing(self: *Memory, app: *App, at: i64) !void {
        if (app.swing != null) try self.continueSwing(app, at);
        if (app.swing != null) return;
        if (app.kib < app.low) {
            app.low = app.kib;
            app.low_at = at;
        }
        if (app.kib > app.high) {
            app.high = app.kib;
            app.high_at = at;
        }
        const step = self.bigStep();
        if (app.kib - app.low >= step) {
            try self.startSwing(app, true, app.low, app.low_at, at);
        } else if (app.high - app.kib >= step) {
            try self.startSwing(app, false, app.high, app.high_at, at);
        }
    }

    fn startSwing(self: *Memory, app: *App, growing: bool, from: i64, from_at: i64, at: i64) !void {
        app.swing = .{
            .growing = growing,
            .from = from,
            .from_at = from_at,
            .best = app.kib,
            .mark = app.kib,
            .mark_at = at,
            .line = self.log_dropped + self.log.items.len,
        };
        try self.say(if (growing) .up else .down, "", .{});
        try self.tellSwing(app.*, at);
    }

    fn continueSwing(self: *Memory, app: *App, at: i64) !void {
        const swing = &app.swing.?;
        const step = self.bigStep();
        const ahead = swing.past(app.kib, swing.best);
        if (ahead > 0) {
            swing.best = app.kib;
            try self.tellSwing(app.*, at);
        }
        if (swing.past(app.kib, swing.mark) >= @divTrunc(step, 8)) {
            swing.mark = app.kib;
            swing.mark_at = at;
        }
        // Turning round starts again from the far end; running out of steam,
        // from here.
        if (-ahead >= step) {
            app.settle(swing.best, at);
        } else if (at - swing.mark_at >= quiet_ms) {
            app.settle(app.kib, at);
        }
    }

    /// Bring a swing's line up to date, unless the log has let go of it.
    fn tellSwing(self: *Memory, app: App, at: i64) !void {
        const swing = app.swing.?;
        if (swing.line < self.log_dropped) return;
        const now = size(swing.best);
        const verb = if (swing.growing) "grew" else "gave back";
        const moved = size(magnitude(swing.best - swing.from));
        const text = if (swing.from == 0)
            try std.fmt.allocPrint(self.gpa, "{s} opened, now {f}", .{ app.name, now })
        else
            try std.fmt.allocPrint(self.gpa, "{s} {s} {f} in {f}, now {f}", .{ app.name, verb, moved, span(at - swing.from_at), now });
        const line = &self.log.items[swing.line - self.log_dropped];
        self.gpa.free(line.text);
        line.text = text;
    }

    /// How many levels the machine is past, if each began `allowance` sooner.
    fn reached(self: Memory, allowance: i64) usize {
        const mille = @divTrunc(self.used_kib * 1000, self.total_kib);
        var n: usize = 0;
        for (levels) |start| {
            if (mille >= start - allowance) n += 1;
        }
        return n;
    }

    fn observeLevel(self: *Memory) !void {
        const was = self.level;
        const now = @max(self.reached(0), @min(was, self.reached(slack)));
        self.level = now;
        const used = self.usedPercent();
        if (now > was and now >= 2) {
            try self.say(if (now == 3) .full else .tight, "Memory is {s}, {d}% used", .{ level_words[now], used });
        } else if (now < was and now == 2) {
            try self.say(.tight, "Memory is easing, {d}% used", .{used});
        } else if (now < 2 and was >= 2) {
            try self.say(.calm, "Memory has recovered, {d}% used", .{used});
        }
    }

    // ---------------------------------------------------------------- colors

    fn assignSlots(self: *Memory) void {
        const keepers = self.apps.items[0..@min(slot_keepers, self.apps.items.len)];
        for (&self.slots) |*name| {
            if (indexOf(keepers, name.*) == null) name.* = "";
        }
        for (keepers[0..@min(slot_count, keepers.len)], 0..) |app, rank| {
            if (self.slotOf(app.name) != null) continue;
            if (self.slotOf("")) |free| {
                self.slots[free] = app.name;
            } else if (rank < slot_takers) {
                self.slots[self.smallestOwner(keepers)] = app.name;
            }
        }
    }

    /// The slot an app owns.
    pub fn slotOf(self: Memory, name: []const u8) ?usize {
        for (self.slots, 0..) |owner, i| {
            if (std.mem.eql(u8, owner, name)) return i;
        }
        return null;
    }

    /// The slot whose owner comes last in the list. Every slot is owned by then.
    fn smallestOwner(self: Memory, ranked: []const App) usize {
        var found: usize = 0;
        for (self.slots, 0..) |name, i| {
            if (indexOf(ranked, name).? > indexOf(ranked, self.slots[found]).?) found = i;
        }
        return found;
    }

    fn stratum(self: Memory) Stratum {
        var bands: [slot_count]i64 = @splat(0);
        for (&bands, self.slots) |*band, name| {
            if (self.find(name)) |app| band.* = app.kib;
        }
        return .{ .used_kib = self.used_kib, .total_kib = self.total_kib, .bands = bands, .owners = self.slots };
    }

    // ---------------------------------------------------------- what to show

    pub fn find(self: Memory, name: []const u8) ?*const App {
        return if (indexOf(self.apps.items, name)) |i| &self.apps.items[i] else null;
    }

    /// The apps whose name contains the filter, biggest first. They point into
    /// this memory, so they are good until the next reading.
    pub fn matching(self: Memory, a: Allocator, filter: []const u8) ![]*const App {
        const wanted = try unicode.lowerAlloc(a, filter);
        defer a.free(wanted);
        var out: std.ArrayList(*const App) = .empty;
        errdefer out.deinit(a);
        for (self.apps.items) |*app| {
            const name = try unicode.lowerAlloc(a, app.name);
            defer a.free(name);
            if (std.mem.indexOf(u8, name, wanted) != null) try out.append(a, app);
        }
        return out.toOwnedSlice(a);
    }

    /// How long the change column covers: a minute, or less at the start.
    pub fn watchedMs(self: Memory) i64 {
        if (self.times.items.len == 0) return 0;
        return @min(window_ms, @max(0, self.newest() - self.times.items[0]));
    }

    /// Work out which row is lit. If the arrows or a click moved the cursor
    /// since the last frame, it moved over the list as it was then, so that is
    /// the list that says which app was meant. Otherwise the cursor follows the
    /// app.
    pub fn followPick(self: *Memory, rows: []const *const App, cursor: usize) !usize {
        if (cursor != self.lit and cursor < self.listed.items.len) self.picked = self.listed.items[cursor];
        const row = for (rows, 0..) |app, i| {
            if (std.mem.eql(u8, app.name, self.picked)) break i;
        } else lost: {
            const near = @min(self.lit, rows.len -| 1);
            // Filtered out is not forgotten; only an app that has quit loses
            // its place.
            if (near < rows.len and self.find(self.picked) == null) self.picked = rows[near].name;
            break :lost near;
        };
        self.listed.clearRetainingCapacity();
        for (rows) |app| try self.listed.append(self.gpa, app.name);
        self.lit = row;
        return row;
    }

    /// The app moving the most in one direction, if any is.
    fn mover(self: Memory, way: Heading) ?*const App {
        var found: ?*const App = null;
        for (self.apps.items) |*app| {
            if (app.heading() != way) continue;
            if (found == null or magnitude(app.change) > magnitude(found.?.change)) found = app;
        }
        return found;
    }

    /// The answer to "which app is using my memory, and is it growing?", in a
    /// sentence.
    pub fn headline(self: Memory, a: Allocator) !Headline {
        if (self.apps.items.len == 0) return .{ .text = "Waiting for the first reading.", .mood = .steady };
        const top = &self.apps.items[0];
        const watched = self.watchedMs();
        const when = if (watched >= window_ms) "the last minute" else try std.fmt.allocPrint(a, "the last {f}", .{span(watched)});
        if (self.mover(.up)) |app| {
            const lead = if (app == top) "is the biggest and still growing" else "is growing";
            const text = try std.fmt.allocPrint(a, "{s} {s}: up {f} in {s}.", .{ app.name, lead, size(app.change), when });
            return .{ .text = text, .mood = .up };
        }
        const biggest = try std.fmt.allocPrint(a, "{s} is the biggest at {f}.", .{ top.name, size(top.kib) });
        if (self.mover(.down)) |app| {
            const text = try std.fmt.allocPrint(a, "{s} {s} gave back {f} in {s}.", .{ biggest, app.name, size(-app.change), when });
            return .{ .text = text, .mood = .down };
        }
        return .{ .text = try std.fmt.allocPrint(a, "{s} Nothing is growing.", .{biggest}), .mood = .steady };
    }

    /// How long until the machine would fill if it carried on like this, or
    /// null if it would not soon.
    pub fn outlook(self: Memory) ?Span {
        const base = self.minuteAgo(self.strata.items.len) orelse return null;
        const rise = self.used_kib - self.strata.items[base].used_kib;
        if (rise < @max(1, @divTrunc(self.total_kib, 100))) return null;
        const elapsed = self.newest() - self.times.items[base];
        const left = @divFloor((self.total_kib - self.used_kib) * elapsed, rise);
        if (left > soon_ms) return null;
        // Nobody can say to the second, until it is seconds.
        return span(if (left < 60_000) left else @divTrunc(left, 60_000) * 60_000);
    }

    pub fn usedPercent(self: Memory) i64 {
        return percentOf(self.used_kib, self.total_kib);
    }

    pub fn freeKib(self: Memory) i64 {
        return @max(0, self.total_kib - self.used_kib);
    }
};

fn indexOf(apps: []const App, name: []const u8) ?usize {
    for (apps, 0..) |app, i| {
        if (std.mem.eql(u8, app.name, name)) return i;
    }
    return null;
}

/// Append, letting go of the oldest once there are as many as are kept.
fn keep(comptime T: type, gpa: Allocator, list: *std.ArrayList(T), item: T) !void {
    try list.append(gpa, item);
    if (list.items.len > kept) _ = list.orderedRemove(0);
}

pub fn magnitude(v: i64) i64 {
    return if (v < 0) -v else v;
}

/// A whole percentage, rounded half up.
pub fn percentOf(part: i64, whole: i64) i64 {
    return if (whole > 0) @divFloor(part * 200 + whole, whole * 2) else 0;
}

// ---------------------------------------------------------------------- words

/// KiB as people say it: "512 KiB", "312 MiB", "2.1 GiB". Print it with `{f}`.
pub fn size(kib: i64) Amount {
    return .{ .kib = kib };
}

pub const Amount = struct {
    kib: i64,

    pub fn format(self: Amount, out: *std.Io.Writer) std.Io.Writer.Error!void {
        const gib = 1_048_576;
        if (self.kib < 1024) return out.print("{d} KiB", .{self.kib});
        const mib = @divTrunc(self.kib + 512, 1024);
        if (mib < 1024) return out.print("{d} MiB", .{mib});
        const small = self.tenths(gib);
        if (small < 10_240) return out.print("{d}.{d} GiB", .{ small / 10, small % 10 });
        const large = self.tenths(gib * 1024);
        return out.print("{d}.{d} TiB", .{ large / 10, large % 10 });
    }

    /// In tenths of a unit, rounded half up.
    fn tenths(self: Amount, unit: i64) u64 {
        return @intCast(@divTrunc(self.kib * 10 + @divTrunc(unit, 2), unit));
    }
};

/// Milliseconds as "40s", "4m", "4m 5s" or "2h 3m". Print it with `{f}`.
pub fn span(ms: i64) Span {
    return .{ .ms = ms };
}

pub const Span = struct {
    ms: i64,

    pub fn format(self: Span, out: *std.Io.Writer) std.Io.Writer.Error!void {
        const seconds: u64 = @intCast(@max(0, @divFloor(self.ms, 1000)));
        const minutes = seconds / 60;
        if (seconds < 60) return out.print("{d}s", .{seconds});
        if (minutes >= 60) return out.print("{d}h {d}m", .{ minutes / 60, minutes % 60 });
        if (seconds % 60 == 0) return out.print("{d}m", .{minutes});
        return out.print("{d}m {d}s", .{ minutes, seconds % 60 });
    }
};

/// A moment as local "hh:mm:ss". Print it with `{f}`.
pub fn timeOfDay(at: i64, zone: i64) Clock {
    return .{ .seconds = @intCast(@mod(@divFloor(at + zone * 60_000, 1000), 86_400)) };
}

pub const Clock = struct {
    seconds: u64,

    pub fn format(self: Clock, out: *std.Io.Writer) std.Io.Writer.Error!void {
        const s = self.seconds;
        return out.print("{d:0>2}:{d:0>2}:{d:0>2}", .{ s / 3600, s / 60 % 60, s % 60 });
    }
};
