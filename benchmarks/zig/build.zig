const std = @import("std");

/// The `.version = "..."` field of a build.zig.zon.
fn zonVersion(zon: []const u8) []const u8 {
    const marker = ".version = \"";
    const start = (std.mem.indexOf(u8, zon, marker) orelse return "unknown") + marker.len;
    const end = std.mem.indexOfScalarPos(u8, zon, start, '"') orelse return "unknown";
    return zon[start..end];
}

fn depVersion(b: *std.Build, dep: *std.Build.Dependency) []const u8 {
    const zon = dep.builder.build_root.handle.readFileAlloc(b.graph.io, "build.zig.zon", b.allocator, .limited(1 << 16)) catch return "unknown";
    return zonVersion(zon);
}

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const hqtui_dep = b.dependency("hqtui", .{ .target = target, .optimize = optimize });
    const vaxis_dep = b.dependency("vaxis", .{ .target = target, .optimize = optimize });

    // libvaxis is pinned to a commit (the last one before it moved to Zig
    // 0.17), so report its zon version plus that commit.
    const own_zon = @embedFile("build.zig.zon");
    const vaxis_commit = blk: {
        const marker = "libvaxis/archive/";
        const at = (std.mem.indexOf(u8, own_zon, marker) orelse break :blk "unknown") + marker.len;
        break :blk own_zon[at .. at + 8];
    };

    const options = b.addOptions();
    options.addOption([]const u8, "hqtui_version", depVersion(b, hqtui_dep));
    options.addOption([]const u8, "vaxis_version", b.fmt("{s} (git {s})", .{ depVersion(b, vaxis_dep), vaxis_commit }));
    const options_mod = options.createModule();

    const benches = [_]struct { name: []const u8, src: []const u8, dep: *std.Build.Dependency, module: []const u8 }{
        .{ .name = "hqtui-bench", .src = "src/hqtui.zig", .dep = hqtui_dep, .module = "hqtui" },
        .{ .name = "vaxis-bench", .src = "src/vaxis.zig", .dep = vaxis_dep, .module = "vaxis" },
    };
    for (benches) |bench| {
        const exe = b.addExecutable(.{
            .name = bench.name,
            .root_module = b.createModule(.{
                .root_source_file = b.path(bench.src),
                .target = target,
                .optimize = optimize,
                .imports = &.{
                    .{ .name = bench.module, .module = bench.dep.module(bench.module) },
                    .{ .name = "build_options", .module = options_mod },
                },
            }),
        });
        b.installArtifact(exe);
    }
}
