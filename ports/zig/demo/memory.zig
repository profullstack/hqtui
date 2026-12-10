//! Derived from ram, https://github.com/cesarferreira/ram
//! Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
//!
//! Which app is eating the memory, and which is growing right now. The model
//! alone, ported from apps/demo/src/memory.ts: no drawing and no clock of its
//! own, so a recorded trace renders the same frame in every port.
const std = @import("std");
const m = @import("model.zig");
const Allocator = std.mem.Allocator;

/// Every process of one app, added up.
pub const App = struct {
    name: []const u8,
    bytes: f64,
    processes: usize,
    /// What its largest single process holds.
    largest: f64,
};
pub const Snapshot = struct { total: f64, used: f64, apps: []const App };
pub const Load = enum { nominal, high, crit };
pub const Event = struct {
    id: u64,
    /// Tracker time, for the typing-in effect.
    born: f64,
    clock: [8]u8,
    kind: enum { up, down, nominal, high, crit },
    text: []const u8,
};
/// One line of the list, as it stood at some moment.
pub const Row = struct {
    name: []const u8,
    bytes: f64,
    processes: usize,
    largest: f64,
    /// Grown (or shrunk) over the last `trend_span` seconds.
    delta: f64,
    /// Order first seen in, so an app keeps its color when its rank changes.
    color: usize,
    /// "system": memory in use that no process accounts for.
    group: bool,
    fn less(_: void, left: Row, right: Row) bool {
        if (left.group != right.group) return right.group;
        return bigger(left, right);
    }
};

pub const gib: f64 = 1024 * 1024 * 1024;
pub const high: f64 = 0.85;
pub const crit: f64 = 0.95;
/// Seconds the delta column and the sparklines look back.
pub const trend_span: f64 = 4;
/// Seconds the chart reaches back.
pub const chart_span: f64 = 20;
/// Growth over `trend_span` that counts as an event.
pub const hot: f64 = 0.5 * gib;
/// The screen is drawn this far behind the newest sample, so there is always a
/// sample on both sides to interpolate between.
pub const lag: f64 = 1;
pub const system = "system";
const keep: f64 = 30;
const max_events = 100;

pub fn loadOf(ratio: f64) Load {
    return if (ratio >= crit) .crit else if (ratio >= high) .high else .nominal;
}

/// `x.toFixed(digits)`: rounds the exact double, where `{d:.1}` rounds its
/// shortest decimal spelling and so disagrees near a tie.
pub fn fixed(a: Allocator, value: f64, digits: usize) ![]const u8 {
    var scale: u64 = 1;
    for (0..digits) |_| scale *= 10;
    const n: u64 = @intFromFloat(@as(f128, @abs(value)) * @as(f128, @floatFromInt(scale)) + 0.5);
    const sign = if (value < 0) "-" else "";
    if (digits == 0) return std.fmt.allocPrint(a, "{s}{d}", .{ sign, n });
    return std.fmt.allocPrint(a, "{s}{d}.{d:0>[3]}", .{ sign, n / scale, n % scale, digits });
}
pub fn signedGib(a: Allocator, bytes: f64) ![]const u8 {
    const amount = try fixed(a, @abs(bytes) / gib, 1);
    defer a.free(amount);
    return std.fmt.allocPrint(a, "{s}{s}", .{ if (bytes < 0) "-" else "+", amount });
}

/// The last path component of argv[0], which is what a process calls itself.
pub fn processName(args: []const u8) []const u8 {
    var parts = std.mem.tokenizeAny(u8, args, " \t\r\n");
    const first = parts.next() orelse return "-";
    if (first[0] == '[') return first;
    const base = first[if (std.mem.lastIndexOfScalar(u8, first, '/')) |cut| cut + 1 else 0..];
    return if (base.len > 0) base else first;
}
/// The accounting name, but only when it extends the name from argv[0]: one is
/// truncated and the other splits at the first space.
pub fn bestName(accounting: []const u8, from_args: []const u8) []const u8 {
    if (m.eq(from_args, "-") or from_args.len == 0) return if (accounting.len > 0) accounting else from_args;
    return if (accounting.len > from_args.len and std.mem.startsWith(u8, accounting, from_args)) accounting else from_args;
}
/// The outermost `.app` bundle the executable sits in. A bundle named in a
/// later argument is a file being opened, not the app doing the opening.
fn bundleName(command: []const u8) ?[]const u8 {
    if (!std.mem.startsWith(u8, command, "/")) return null;
    const end = std.mem.indexOf(u8, command, ".app/Contents/") orelse return null;
    const start = std.mem.lastIndexOfScalar(u8, command[0..end], '/').? + 1;
    const path = command[1..start];
    if (start == end or std.mem.indexOf(u8, path, " -") != null or std.mem.indexOf(u8, path, " /") != null) return null;
    return command[start..end];
}
/// The app a process belongs to.
pub fn appName(name: []const u8, command: []const u8) []const u8 {
    var app = bundleName(command) orelse name;
    // Login shells ("-zsh"), titles ("nginx: worker"), and names the kernel cut
    // short mid-title ("next-server (v1") or a runtime added to.
    if (std.mem.startsWith(u8, app, "-")) app = app[1..];
    if (std.mem.endsWith(u8, app, ":")) app = app[0 .. app.len - 1];
    if (std.mem.indexOf(u8, app, " (")) |cut| app = app[0..cut];
    if (std.mem.endsWith(u8, app, "-MainThread")) app = app[0 .. app.len - "-MainThread".len];
    return if (app.len > 0) app else if (name.len > 0) name else "-";
}

/// One process, as a collector reads it.
pub const Process = struct {
    name: []const u8,
    command: []const u8 = "",
    /// Resident bytes.
    rss: f64,
    /// How much of `rss` it shares with other processes, where that is known.
    shared: f64 = 0,
};
/// Processes grouped into apps. Kernel threads hold nothing and are left out.
///
/// What an app's processes share is counted once, not once each. Resident size
/// alone has every postgres backend holding all of shared_buffers.
pub fn groupApps(a: Allocator, processes: []const Process) ![]App {
    const Group = struct { app: App, shared: f64 };
    var groups: std.StringArrayHashMapUnmanaged(Group) = .empty;
    defer groups.deinit(a);
    for (processes) |process| {
        if (!(process.rss > 0)) continue;
        const name = appName(process.name, process.command);
        const entry = try groups.getOrPutValue(a, name, .{ .app = .{ .name = name, .bytes = 0, .processes = 0, .largest = 0 }, .shared = 0 });
        const group = entry.value_ptr;
        group.app.bytes += @max(0, process.rss - process.shared);
        group.app.processes += 1;
        group.app.largest = @max(group.app.largest, process.rss);
        group.shared = @max(group.shared, @min(process.shared, process.rss));
    }
    const apps = try a.alloc(App, groups.count());
    for (apps, groups.values()) |*app, group| {
        app.* = group.app;
        app.bytes += group.shared;
    }
    std.mem.sort(App, apps, {}, bySize);
    return apps;
}
fn bigger(left: anytype, right: @TypeOf(left)) bool {
    if (left.bytes != right.bytes) return left.bytes > right.bytes;
    return std.mem.order(u8, left.name, right.name) == .lt;
}
fn bySize(_: void, left: App, right: App) bool {
    return bigger(left, right);
}

const Sample = struct { time: f64, used: f64, apps: std.StringArrayHashMapUnmanaged(App) };
const Field = enum { used, bytes, largest };
/// Everything here outlives a frame, so it is on `gpa` rather than the frame
/// arena: samples are freed as they leave the window, event text as it scrolls
/// off the log, and names (which rows and cursors point at) only by `deinit`.
pub const Tracker = struct {
    gpa: Allocator,
    total: f64 = 0,
    events: std.ArrayList(Event) = .empty,
    samples: std.ArrayList(Sample) = .empty,
    names: std.StringArrayHashMapUnmanaged(void) = .empty,
    /// An app's color is its position here.
    colors: std.StringArrayHashMapUnmanaged(void) = .empty,
    /// Apps in the middle of a move, with the largest amount seen so far.
    moves: std.StringArrayHashMapUnmanaged(struct { event: u64, amount: f64 }) = .empty,
    load: ?Load = null,
    next_event: u64 = 0,

    pub fn deinit(self: *Tracker) void {
        self.reset();
        for (self.names.keys()) |name| self.gpa.free(name);
        self.names.deinit(self.gpa);
        self.samples.deinit(self.gpa);
        self.events.deinit(self.gpa);
        self.colors.deinit(self.gpa);
        self.moves.deinit(self.gpa);
    }
    pub fn reset(self: *Tracker) void {
        for (self.samples.items) |*sample| sample.apps.deinit(self.gpa);
        self.samples.clearRetainingCapacity();
        for (self.events.items) |event| self.gpa.free(event.text);
        self.events.clearRetainingCapacity();
        self.moves.clearRetainingCapacity();
        self.colors.clearRetainingCapacity();
        self.load = null;
    }
    fn intern(self: *Tracker, name: []const u8) ![]const u8 {
        if (self.names.getIndex(name)) |i| return self.names.keys()[i];
        const owned = try self.gpa.dupe(u8, name);
        errdefer self.gpa.free(owned);
        try self.names.put(self.gpa, owned, {});
        return owned;
    }
    /// Take a reading at `time` seconds. `clock` is what the event log shows.
    pub fn record(self: *Tracker, time: f64, snapshot: Snapshot, clock: [8]u8) !void {
        self.total = snapshot.total;
        const sorted = try self.gpa.dupe(App, snapshot.apps);
        defer self.gpa.free(sorted);
        std.mem.sort(App, sorted, {}, bySize);
        var held: f64 = 0;
        {
            var apps: std.StringArrayHashMapUnmanaged(App) = .empty;
            errdefer apps.deinit(self.gpa);
            for (sorted) |*app| {
                app.name = try self.intern(app.name);
                try apps.put(self.gpa, app.name, app.*);
                try self.colors.put(self.gpa, app.name, {});
                held += app.bytes;
            }
            // Apps that share pages can add up to more than is in use; then
            // nothing is left over for the system row.
            try apps.put(self.gpa, system, .{ .name = system, .bytes = @max(0, snapshot.used - held), .processes = 0, .largest = 0 });
            try self.samples.append(self.gpa, .{ .time = time, .used = snapshot.used, .apps = apps });
        }
        while (self.samples.items.len > 2 and self.samples.items[1].time < time - keep) {
            var old = self.samples.orderedRemove(0);
            old.apps.deinit(self.gpa);
        }
        try self.watch(time, clock);
    }
    fn at(self: *const Tracker, time: f64, field: Field, name: []const u8) f64 {
        const s = self.samples.items;
        if (s.len == 0) return 0;
        var i = s.len;
        while (i > 0) {
            i -= 1;
            if (s[i].time > time) continue;
            const from = read(&s[i], field, name);
            if (i + 1 == s.len) return from;
            const next = &s[i + 1];
            return from + (read(next, field, name) - from) * ((time - s[i].time) / @max(0.001, next.time - s[i].time));
        }
        return read(&s[0], field, name);
    }
    fn read(sample: *const Sample, field: Field, name: []const u8) f64 {
        if (field == .used) return sample.used;
        const app = sample.apps.get(name) orelse return 0;
        return if (field == .bytes) app.bytes else app.largest;
    }
    pub fn used(self: *const Tracker, time: f64) f64 {
        return self.at(time, .used, "");
    }
    pub fn bytes(self: *const Tracker, name: []const u8, time: f64) f64 {
        return self.at(time, .bytes, name);
    }
    pub fn delta(self: *const Tracker, name: []const u8, time: f64) f64 {
        return self.bytes(name, time) - self.bytes(name, time - trend_span);
    }
    /// Every app, largest first, then "system".
    pub fn rows(self: *const Tracker, a: Allocator, time: f64) ![]Row {
        const s = self.samples.items;
        if (s.len == 0) return &.{};
        const apps = s[s.len - 1].apps.values();
        const out = try a.alloc(Row, apps.len);
        for (out, apps) |*row, app| row.* = .{
            .name = app.name,
            .bytes = self.bytes(app.name, time),
            .processes = app.processes,
            .largest = self.at(time, .largest, app.name),
            .delta = self.delta(app.name, time),
            .color = self.colors.getIndex(app.name) orelse 0,
            .group = m.eq(app.name, system),
        };
        std.mem.sort(Row, out, {}, Row.less);
        return out;
    }
    /// Log an app once per move past `hot`, and every change of load.
    fn watch(self: *Tracker, time: f64, clock: [8]u8) !void {
        // An app that has just quit is not in the newest sample, and quitting is
        // the biggest drop there is, so the samples still in view count too.
        var seen: std.StringArrayHashMapUnmanaged(void) = .empty;
        defer seen.deinit(self.gpa);
        const samples = self.samples.items;
        for (samples, 0..) |*sample, i| {
            if (i + 1 < samples.len and sample.time < time - trend_span) continue;
            for (sample.apps.keys()) |name| {
                if (!m.eq(name, system)) try seen.put(self.gpa, name, {});
            }
        }
        const names = seen.keys();
        std.mem.sort([]const u8, names, {}, struct {
            fn less(_: void, left: []const u8, right: []const u8) bool {
                return std.mem.order(u8, left, right) == .lt;
            }
        }.less);
        for (names) |name| {
            const change = self.delta(name, time);
            const move = self.moves.getPtr(name) orelse {
                if (@abs(change) <= hot) continue;
                const id = try self.push(time, clock, if (change > 0) .up else .down, try self.moved(name, change));
                try self.moves.put(self.gpa, name, .{ .event = id, .amount = change });
                continue;
            };
            if ((change > 0) == (move.amount > 0) and @abs(change) > @abs(move.amount)) {
                move.amount = change;
                for (self.events.items) |*event| {
                    if (event.id != move.event) continue;
                    const text = try self.moved(name, change);
                    self.gpa.free(event.text);
                    event.text = text;
                }
            }
        }
        // Every move, not just the apps above: one that quit drops out of the
        // samples in view and would otherwise stay "moving" forever.
        var i = self.moves.count();
        while (i > 0) {
            i -= 1;
            if (@abs(self.delta(self.moves.keys()[i], time)) < hot * 0.4) self.moves.swapRemoveAt(i);
        }
        const load = loadOf(samples[samples.len - 1].used / @max(1, self.total));
        if (self.load) |previous| if (load != previous) {
            const text = try std.fmt.allocPrint(self.gpa, "● load {s} → {s}", .{ @tagName(previous), @tagName(load) });
            _ = try self.push(time, clock, switch (load) {
                .nominal => .nominal,
                .high => .high,
                .crit => .crit,
            }, text);
        };
        self.load = load;
    }
    /// Takes ownership of `text`.
    fn push(self: *Tracker, time: f64, clock: [8]u8, kind: @FieldType(Event, "kind"), text: []const u8) !u64 {
        errdefer self.gpa.free(text);
        const id = self.next_event;
        self.next_event += 1;
        try self.events.append(self.gpa, .{ .id = id, .born = time, .clock = clock, .kind = kind, .text = text });
        if (self.events.items.len > max_events) self.gpa.free(self.events.orderedRemove(0).text);
        return id;
    }
    fn moved(self: *Tracker, name: []const u8, change: f64) ![]const u8 {
        const amount = try signedGib(self.gpa, change);
        defer self.gpa.free(amount);
        return std.fmt.allocPrint(self.gpa, "{s} {s} {s} GiB", .{ if (change > 0) "▲" else "▼", name, amount });
    }
};

/// The app the memory cursor is on, which outlives its row number. Names are
/// the tracker's.
pub const Cursor = struct { name: []const u8 = "", index: usize = 0, order: std.ArrayList([]const u8) = .empty };

const Spike = struct { at: f64, seconds: f64, amount: f64 };
const Scripted = struct { name: []const u8, base: f64, largest: f64, processes: usize, spikes: []const Spike = &.{} };
const script = [_]Scripted{
    .{ .name = "chrome", .base = 3.4, .largest = 0.7, .processes = 24, .spikes = &.{ .{ .at = 5, .seconds = 1.4, .amount = 2.3 }, .{ .at = 26, .seconds = 1.1, .amount = -2.3 } } },
    .{ .name = "docker", .base = 2.0, .largest = 1.4, .processes = 9 },
    .{ .name = "code", .base = 1.9, .largest = 0.7, .processes = 17 },
    .{ .name = "postgres", .base = 1.4, .largest = 0.5, .processes = 12 },
    .{ .name = "rust-analyzer", .base = 0.9, .largest = 0.9, .processes = 1 },
    .{ .name = "slack", .base = 0.7, .largest = 0.3, .processes = 6 },
    .{ .name = "figma", .base = 0.6, .largest = 0.4, .processes = 5 },
    .{ .name = "claude", .base = 0.6, .largest = 0.3, .processes = 7 },
    .{ .name = "node", .base = 0.5, .largest = 0.2, .processes = 4, .spikes = &.{ .{ .at = 16, .seconds = 2.2, .amount = 0.9 }, .{ .at = 34, .seconds = 1.6, .amount = -0.9 } } },
    .{ .name = "redis-server", .base = 0.4, .largest = 0.4, .processes = 1 },
    .{ .name = "spotify", .base = 0.3, .largest = 0.2, .processes = 4 },
};
/// Every spike has been undone by now, so the script can start over unseen.
pub const scenario_seconds: f64 = 45;
pub const ScenarioApps = [script.len]App;
fn ease(p: f64) f64 {
    const rest = 2 - 2 * p;
    return if (p < 0.5) 4 * p * p * p else 1 - rest * rest * rest / 2;
}
/// A scripted 18 GiB machine: chrome balloons at 5 s and the load goes high,
/// node follows at 16 s and it goes crit, then both give it back.
pub fn scenario(seconds: f64, apps: *ScenarioApps) Snapshot {
    const t = @mod(seconds, scenario_seconds);
    var held: f64 = 0;
    for (apps, script, 0..) |*app, entry, i| {
        var grown: f64 = 0;
        for (entry.spikes) |spike| grown += spike.amount * ease(std.math.clamp((t - spike.at) / spike.seconds, 0, 1));
        const wobble = entry.base * 0.008 * @sin(seconds * 1.3 + @as(f64, @floatFromInt(i)) * 1.37);
        app.* = .{ .name = entry.name, .bytes = @floor((entry.base + grown + wobble) * gib + 0.5), .processes = entry.processes, .largest = @floor((entry.largest + grown) * gib + 0.5) };
        held += app.bytes;
    }
    return .{ .total = 18 * gib, .used = held + 1.5 * gib, .apps = apps };
}
/// Feed a tracker the scenario from the top up to `seconds`, for stills.
pub fn play(tracker: *Tracker, seconds: f64, step: f64) !void {
    var apps: ScenarioApps = undefined;
    var i: f64 = 0;
    while (i * step <= seconds) : (i += 1) {
        const t = i * step;
        var clock: [8]u8 = undefined;
        _ = try std.fmt.bufPrint(&clock, "12:00:{d:0>2}", .{@as(u64, @intFromFloat(t)) % 60});
        try tracker.record(t, scenario(t, &apps), clock);
    }
}
