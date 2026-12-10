//! Named key bindings with scopes, and the help text that comes free with them.
//!
//! ```zig
//! var keys = Keymap.init(allocator, &.{
//!     .{ .keys = &.{"ctrl+s"}, .action = "save", .help = "Save" },
//!     .{ .keys = &.{ "x", "delete" }, .action = "remove", .help = "Remove", .scope = "list" },
//! });
//! if (keys.match(event, &.{"list"})) |action| { ... }
//! ```

const std = @import("std");

const input = @import("input.zig");

pub const global_scope = "global";

pub const Binding = struct {
    keys: []const []const u8,
    action: []const u8,
    /// What it does, for the help. Bindings without it are not listed.
    help: []const u8 = "",
    /// Where it applies.
    scope: []const u8 = global_scope,
    /// Skipped, and left out of the help, while this returns false.
    when: ?When = null,

    fn live(self: Binding, scope: []const u8) bool {
        if (!std.mem.eql(u8, self.scope, scope)) return false;
        return if (self.when) |when| when.call(when.ctx) else true;
    }
};

/// A condition on your own state.
pub const When = struct {
    ctx: ?*anyopaque = null,
    call: *const fn (?*anyopaque) bool,

    pub fn with(ctx: anytype, comptime f: fn (@TypeOf(ctx)) bool) When {
        const Shim = struct {
            fn call(erased: ?*anyopaque) bool {
                return f(@ptrCast(@alignCast(erased)));
            }
        };
        return .{ .ctx = @ptrCast(@constCast(ctx)), .call = Shim.call };
    }
};

pub const HelpEntry = struct { keys: []const u8, help: []const u8 };

pub const Keymap = struct {
    allocator: std.mem.Allocator,
    bindings: []const Binding,
    disabled: std.ArrayList([]const u8) = .empty,

    pub fn init(allocator: std.mem.Allocator, bindings: []const Binding) Keymap {
        return .{ .allocator = allocator, .bindings = bindings };
    }

    pub fn deinit(self: *Keymap) void {
        self.disabled.deinit(self.allocator);
        self.* = undefined;
    }

    /// Scope `i` of the ones in force, innermost first. "global" is always
    /// tried, and last unless the caller placed it.
    fn scopeAt(scopes: []const []const u8, i: usize) ?[]const u8 {
        if (i < scopes.len) return scopes[i];
        if (i > scopes.len or contains(scopes, global_scope)) return null;
        return global_scope;
    }

    /// The action for a key. Scopes are tried innermost first, so a list can
    /// take a key its screen also uses.
    pub fn match(self: Keymap, event: input.KeyEvent, scopes: []const []const u8) ?[]const u8 {
        var i: usize = 0;
        while (scopeAt(scopes, i)) |scope| : (i += 1) {
            if (contains(self.disabled.items, scope)) continue;
            for (self.bindings) |binding| {
                if (!binding.live(scope)) continue;
                for (binding.keys) |key| if (input.matchKey(event, key)) return binding.action;
            }
        }
        return null;
    }

    /// What the keys do here. A key an inner scope took over is listed once, as
    /// that. Give it an arena: the joined key names are allocated.
    pub fn help(self: Keymap, allocator: std.mem.Allocator, scopes: []const []const u8) ![]HelpEntry {
        var taken: std.ArrayList([]const u8) = .empty;
        var out: std.ArrayList(HelpEntry) = .empty;
        var i: usize = 0;
        while (scopeAt(scopes, i)) |scope| : (i += 1) {
            if (contains(self.disabled.items, scope)) continue;
            for (self.bindings) |binding| {
                if (!binding.live(scope)) continue;
                var keys: std.ArrayList([]const u8) = .empty;
                for (binding.keys) |key| {
                    if (!contains(taken.items, key)) try keys.append(allocator, key);
                }
                try taken.appendSlice(allocator, keys.items);
                if (binding.help.len == 0 or keys.items.len == 0) continue;
                try out.append(allocator, .{
                    .keys = try std.mem.join(allocator, "/", keys.items),
                    .help = binding.help,
                });
            }
        }
        return out.toOwnedSlice(allocator);
    }

    /// Switch a whole scope off or on, e.g. every shortcut while a text field
    /// has the keys. The name is borrowed.
    pub fn setScope(self: *Keymap, scope: []const u8, enabled: bool) !void {
        for (self.disabled.items, 0..) |name, i| {
            if (!std.mem.eql(u8, name, scope)) continue;
            if (enabled) _ = self.disabled.swapRemove(i);
            return;
        }
        if (!enabled) try self.disabled.append(self.allocator, scope);
    }
};

fn contains(items: []const []const u8, wanted: []const u8) bool {
    for (items) |item| if (std.mem.eql(u8, item, wanted)) return true;
    return false;
}
