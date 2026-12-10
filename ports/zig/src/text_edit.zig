//! One-line text editing: the state is the value plus a caret, a byte offset
//! that always sits on a grapheme boundary, so an emoji, a flag or a ZWJ family
//! moves and deletes as one character.
//!
//! Readline keys: arrows by character, Ctrl/Alt+arrows (or Alt+B/F) by word,
//! Home/Ctrl+A, End/Ctrl+E, Backspace, Delete/Ctrl+D, Ctrl+W (word back),
//! Ctrl+U (to start), Ctrl+K (to end).
//!
//! An edit returns a new value from `allocator` and frees nothing, so give it
//! an arena, or free the old value once you have the new one and it differs.

const std = @import("std");

const input = @import("input.zig");
const unicode = @import("unicode.zig");

const Allocator = std.mem.Allocator;

pub const TextEditState = struct {
    value: []const u8 = "",
    /// Caret, as a byte offset.
    cursor: usize = 0,
};

/// The end of the character starting at `at`.
fn nextStop(value: []const u8, at: usize) usize {
    if (at >= value.len) return value.len;
    if (value[at] == '\r' and at + 1 < value.len and value[at + 1] == '\n') return at + 2;
    if (value[at] < 0x20) return at + 1;
    // The iterator drops control characters, which are places a caret can be.
    var end = at;
    while (end < value.len and value[end] >= 0x20) end += 1;
    var it = unicode.graphemes(value[at..end]);
    return if (it.next() == null) end else at + it.i;
}

/// The last boundary at or before `cursor`.
fn clampCursor(value: []const u8, cursor: usize) usize {
    var at: usize = 0;
    while (at < value.len) {
        const next = nextStop(value, at);
        if (next > cursor) break;
        at = next;
    }
    return at;
}

/// The last boundary before `cursor`.
pub fn prevStop(value: []const u8, cursor: usize) usize {
    return if (cursor == 0) 0 else clampCursor(value, cursor - 1);
}

fn wordLeft(value: []const u8, cursor: usize) usize {
    var i = cursor;
    while (i > 0) {
        const len = unicode.spaceLenBefore(value, i);
        if (len == 0) break;
        i -= len;
    }
    while (i > 0 and unicode.spaceLenBefore(value, i) == 0) i -= 1;
    return clampCursor(value, i);
}

fn wordRight(value: []const u8, cursor: usize) usize {
    var i = cursor;
    while (i < value.len) {
        const len = unicode.spaceLen(value, i);
        if (len == 0) break;
        i += len;
    }
    while (i < value.len and unicode.spaceLen(value, i) == 0) i += 1;
    return i;
}

/// Insert text at the caret (typing, a paste). Newlines become spaces.
pub fn insertText(allocator: Allocator, state: TextEditState, text: []const u8) !TextEditState {
    const cursor = clampCursor(state.value, state.cursor);
    var out: std.ArrayList(u8) = .empty;
    errdefer out.deinit(allocator);
    try out.appendSlice(allocator, state.value[0..cursor]);
    for (text, 0..) |byte, i| switch (byte) {
        '\n' => if (i == 0 or text[i - 1] != '\r') try out.append(allocator, ' '),
        '\r' => try out.append(allocator, ' '),
        0...8, 0x0b, 0x0c, 0x0e...0x1f, 0x7f => {},
        else => try out.append(allocator, byte),
    };
    const caret = out.items.len;
    try out.appendSlice(allocator, state.value[cursor..]);
    return .{ .value = try out.toOwnedSlice(allocator), .cursor = caret };
}

/// `value` without the bytes from `from` to `to`, the caret where they were.
pub fn cut(allocator: Allocator, value: []const u8, from: usize, to: usize) !TextEditState {
    return .{ .value = try std.mem.concat(allocator, u8, &.{ value[0..from], value[to..] }), .cursor = from };
}

/// Apply one key. Null when it is not an editing key (Enter, Escape, Tab, up,
/// down) so the caller can use it.
pub fn editText(allocator: Allocator, state: TextEditState, event: input.KeyEvent) !?TextEditState {
    const value = state.value;
    const cursor = clampCursor(value, @min(state.cursor, value.len));
    const key = event.key;
    const is = struct {
        fn f(k: []const u8, names: []const []const u8) bool {
            for (names) |name| if (std.mem.eql(u8, k, name)) return true;
            return false;
        }
    }.f;
    const at: ?usize =
        if (is(key, &.{"left"})) prevStop(value, cursor) else if (is(key, &.{"right"})) nextStop(value, cursor) else if (is(key, &.{ "ctrl+left", "alt+left", "alt+b" })) wordLeft(value, cursor) else if (is(key, &.{ "ctrl+right", "alt+right", "alt+f" })) wordRight(value, cursor) else if (is(key, &.{ "home", "ctrl+a" })) 0 else if (is(key, &.{ "end", "ctrl+e" })) value.len else null;
    if (at) |caret| return .{ .value = value, .cursor = caret };

    const range: ?[2]usize =
        if (is(key, &.{ "backspace", "ctrl+h" })) .{ prevStop(value, cursor), cursor } else if (is(key, &.{ "delete", "ctrl+d" })) .{ cursor, nextStop(value, cursor) } else if (is(key, &.{ "ctrl+w", "alt+backspace" })) .{ wordLeft(value, cursor), cursor } else if (is(key, &.{"ctrl+u"})) .{ 0, cursor } else if (is(key, &.{"ctrl+k"})) .{ cursor, value.len } else null;
    if (range) |r| return try cut(allocator, value, r[0], r[1]);

    if (event.ctrl or event.alt) return null;
    const here: TextEditState = .{ .value = value, .cursor = cursor };
    if (std.mem.eql(u8, event.name, "space")) return try insertText(allocator, here, " ");
    const char = event.char orelse return null;
    if (char.len == 0) return null;
    for (char) |byte| if (byte < 0x20 or byte == 0x7f) return null;
    return try insertText(allocator, here, char);
}
