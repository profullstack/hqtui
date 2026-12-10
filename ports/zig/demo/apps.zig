//! Memory by app, from every process on the machine, ported from
//! apps/demo/src/system/apps.ts. Only its Linux half: this port collects
//! nowhere else. The parsing is separate from the reading, so it can be tested.
const std = @import("std");
const memory = @import("memory.zig");
const native_io = @import("native_io.zig");
const Allocator = std.mem.Allocator;

/// One process. The name points into the text it was parsed from.
pub const ProcessMemory = struct {
    name: []const u8,
    /// KiB nobody else has.
    own: i64,
    /// KiB mapped from files, which other processes of the program usually map
    /// too.
    file: i64 = 0,
    /// KiB of shared memory, such as a database's buffers.
    shared: i64 = 0,
};

/// Add processes up into apps. Resident size counts a shared page once for each
/// process that maps it, so fifty database workers look like fifty databases.
/// Within an app, shared pages count once: as many as the process with the most.
/// The caller owns the slice and every name in it, so give it an arena.
pub fn groupApps(a: Allocator, processes: []const ProcessMemory) ![]memory.AppReading {
    const Group = struct { own: i64 = 0, file: i64 = 0, shared: i64 = 0, processes: i64 = 0, resident: i64 = 0 };
    var groups: std.StringArrayHashMapUnmanaged(Group) = .empty;
    defer groups.deinit(a);
    for (processes) |p| {
        const entry = try groups.getOrPut(a, p.name);
        if (!entry.found_existing) entry.value_ptr.* = .{};
        const g = entry.value_ptr;
        g.own += p.own;
        g.file = @max(g.file, p.file);
        g.shared = @max(g.shared, p.shared);
        g.processes += 1;
        g.resident += p.own + p.file + p.shared;
    }
    const out = try a.alloc(memory.AppReading, groups.count());
    for (out, groups.keys(), groups.values()) |*app, name, g| app.* = .{
        .name = try a.dupe(u8, name),
        .kib = g.own + g.file + g.shared,
        .processes = g.processes,
        .resident = g.resident,
    };
    return out;
}

/// A whole number of KiB, rounded half up as the reference rounds.
fn toKib(bytes: f64) i64 {
    return @intFromFloat(@floor(bytes / 1024 + 0.5));
}

/// A reading, or null when the processes could not be read. The machine's
/// totals come in bytes.
pub fn takeReading(a: Allocator, processes: []const ProcessMemory, total: f64, used: f64, at: i64, zone: i64) !?memory.Reading {
    if (processes.len == 0 or !(total > 0)) return null;
    return .{
        .at = at,
        .zone = zone,
        .total_kib = toKib(total),
        .used_kib = @max(0, toKib(used)),
        .apps = try groupApps(a, processes),
    };
}

/// What follows the label on a line of /proc/<pid>/status.
fn labelled(status: []const u8, label: []const u8) ?[]const u8 {
    var lines = std.mem.splitScalar(u8, status, '\n');
    while (lines.next()) |line| {
        if (!std.mem.startsWith(u8, line, label)) continue;
        const rest = line[label.len..];
        if (std.mem.startsWith(u8, rest, ":")) return rest[1..];
    }
    return null;
}

fn field(status: []const u8, label: []const u8) ?i64 {
    var words = std.mem.tokenizeAny(u8, labelled(status, label) orelse return null, " \t");
    return std.fmt.parseInt(i64, words.next() orelse return null, 10) catch null;
}

/// A program's name from /proc: its first argument, checked against the
/// kernel's short name for it.
pub fn linuxName(comm: []const u8, cmdline: []const u8) []const u8 {
    // Programs that rewrite their title leave one long argument, such as
    // "postgres: writer".
    const first = cmdline[0 .. std.mem.indexOfScalar(u8, cmdline, 0) orelse cmdline.len];
    var words = std.mem.tokenizeAny(u8, first, &std.ascii.whitespace);
    var title = words.next() orelse "";
    // A name in brackets is a kernel thread's, and a slash in it is no path.
    if (!std.mem.startsWith(u8, title, "[") and !std.mem.endsWith(u8, title, "/")) {
        if (std.mem.lastIndexOfScalar(u8, title, '/')) |slash| title = title[slash + 1 ..];
    }
    if (std.mem.endsWith(u8, title, ":")) title = title[0 .. title.len - 1];
    if (std.mem.startsWith(u8, title, "-")) title = title[1..];
    // "/proc/self/exe" is how a browser starts itself again, and says nothing.
    if (title.len == 0 or std.mem.eql(u8, title, "exe")) return comm;
    // The kernel cuts its name short but keeps spaces, so it is only better
    // where it carries on from the other one.
    const name = if (std.mem.startsWith(u8, comm, title)) comm else title;
    // Some titles carry a version, "next-server (v16", which would split one
    // program by release.
    return name[0 .. std.mem.indexOf(u8, name, " (") orelse name.len];
}

/// One process from /proc/<pid>/status, or null for a kernel thread, which
/// holds no memory of its own.
pub fn parseStatus(status: []const u8, cmdline: []const u8) ?ProcessMemory {
    const resident = field(status, "VmRSS") orelse return null;
    if (resident == 0) return null;
    const comm = std.mem.trimStart(u8, labelled(status, "Name") orelse "-", "\t");
    const name = linuxName(comm, cmdline);
    // Kernels before 4.5 do not split it up.
    const own = field(status, "RssAnon") orelse return .{ .name = name, .own = resident };
    return .{
        .name = name,
        .own = own,
        .file = field(status, "RssFile") orelse 0,
        .shared = field(status, "RssShmem") orelse 0,
    };
}

/// Every process there is. Give it an arena: it leaves the text of thousands
/// of small files behind.
pub fn linuxProcesses(a: Allocator, io: std.Io) ![]ProcessMemory {
    var out: std.ArrayList(ProcessMemory) = .empty;
    var dir = std.Io.Dir.cwd().openDir(io, "/proc", .{ .iterate = true }) catch return &.{};
    defer dir.close(io);
    var entries = dir.iterate();
    // Half a list would look as though the other half had quit.
    while (entries.next(io) catch return &.{}) |entry| {
        const pid = std.fmt.parseInt(u32, entry.name, 10) catch continue;
        const status = native_io.read(a, io, try std.fmt.allocPrint(a, "/proc/{d}/status", .{pid}));
        const cmdline = native_io.read(a, io, try std.fmt.allocPrint(a, "/proc/{d}/cmdline", .{pid}));
        // One that exits between being listed and being read has no status left.
        if (parseStatus(status, cmdline)) |process| try out.append(a, process);
    }
    return out.items;
}

/// Minutes east of UTC, from what `date +%z` prints.
pub fn parseZone(text: []const u8) ?i64 {
    const trimmed = std.mem.trim(u8, text, &std.ascii.whitespace);
    if (trimmed.len != 5 or (trimmed[0] != '+' and trimmed[0] != '-')) return null;
    const number = std.fmt.parseInt(u16, trimmed[1..], 10) catch return null;
    const minutes: i64 = number / 100 * 60 + number % 100;
    return if (trimmed[0] == '-') -minutes else minutes;
}
