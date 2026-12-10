//! The controls a form needs beyond a button and a text field: a slider, a list
//! of choices, a text area, and anything that scrolls.
//!
//! Each is a drawing plus a pure function from a key to a new state: the app
//! owns the state. Functions that build a new list or value allocate it and
//! free nothing, so give them an arena, or free the old one yourself.

const std = @import("std");

const buffer_mod = @import("../buffer.zig");
const color_mod = @import("../color.zig");
const input = @import("../input.zig");
const richtext = @import("../richtext.zig");
const surface_mod = @import("../surface.zig");
const text_edit = @import("../text_edit.zig");
const theme_mod = @import("../theme.zig");
const unicode = @import("../unicode.zig");

const drawScrollbar = @import("scrollbar.zig").drawScrollbar;
const resolveOffset = @import("table.zig").resolveOffset;

const Allocator = std.mem.Allocator;
const Attrs = buffer_mod.Attrs;
const Color = color_mod.Color;
const KeyEvent = input.KeyEvent;
const Surface = surface_mod.Surface;
const TextEditState = text_edit.TextEditState;

fn float(n: anytype) f64 {
    return @floatFromInt(n);
}

fn isKey(event: KeyEvent, names: []const []const u8) bool {
    for (names) |name| if (std.mem.eql(u8, event.key, name)) return true;
    return false;
}

// -------------------------------------------------------------------- slider

pub const SliderRange = struct {
    min: f64 = 0,
    max: f64 = 100,
    step: f64 = 1,

    fn top(self: SliderRange) f64 {
        return @max(self.min, self.max);
    }
    fn by(self: SliderRange) f64 {
        return if (self.step > 0) self.step else 1;
    }
};

pub const SliderOptions = struct {
    value: f64 = 0,
    range: SliderRange = .{},
    label: []const u8 = "",
    focused: bool = false,
    disabled: bool = false,
    color: ?Color = null,
    /// The number at the end, written into `buf`. Null is the value itself;
    /// return "" to hide it.
    format: ?*const fn (buf: []u8, value: f64) []const u8 = null,

    fn text(self: SliderOptions, buf: []u8, value: f64) []const u8 {
        if (self.format) |f| return f(buf, value);
        return std.fmt.bufPrint(buf, "{d}", .{value}) catch "";
    }
};

/// The nearest value a slider can rest on.
pub fn sliderSnap(value: f64, range: SliderRange) f64 {
    var snapped = range.min + @floor((value - range.min) / range.by() + 0.5) * range.by();
    // Tenths added up one at a time drift, and 0.30000000000000004 is no label.
    if (@abs(snapped) < 1e5) snapped = @round(snapped * 1e10) / 1e10;
    return @max(range.min, @min(range.top(), snapped));
}

/// Arrows by a step, PageUp/PageDown by ten, Home and End to the ends. Null
/// when the key is not a slider's.
pub fn sliderKey(value: f64, event: KeyEvent, range: SliderRange) ?f64 {
    if (isKey(event, &.{"home"})) return range.min;
    if (isKey(event, &.{"end"})) return range.top();
    const steps: f64 = if (isKey(event, &.{ "left", "down" })) -1 else if (isKey(event, &.{ "right", "up" })) 1 else if (isKey(event, &.{"pagedown"})) -10 else if (isKey(event, &.{"pageup"})) 10 else return null;
    return sliderSnap(value + range.by() * steps, range);
}

const Track = struct {
    x: usize,
    width: usize,
    room: usize,

    fn of(width: usize, options: SliderOptions) Track {
        var low: [64]u8 = undefined;
        var high: [64]u8 = undefined;
        const label = if (options.label.len > 0) unicode.stringWidth(options.label) + 1 else 0;
        // Wide enough for either end, so the track does not change size as it moves.
        const room = @max(
            unicode.stringWidth(options.text(&low, options.range.min)),
            unicode.stringWidth(options.text(&high, options.range.top())),
        );
        const x = @min(label, width);
        return .{ .x = x, .width = width -| x -| (if (room > 0) room + 1 else 0), .room = room };
    }
};

/// The value under a column of a slider drawn `width` wide, for clicks and drags.
pub fn sliderValueAt(x: isize, width: usize, options: SliderOptions) f64 {
    const track = Track.of(width, options);
    const range = options.range;
    const t = if (track.width > 1) (float(x) - float(track.x)) / float(track.width - 1) else 0;
    return sliderSnap(range.min + std.math.clamp(t, 0, 1) * (range.top() - range.min), range);
}

/// `label ━━━━━●────── 42`
pub fn drawSlider(s: Surface, options: SliderOptions) void {
    if (s.isEmpty()) return;
    const theme = s.theme;
    const range = options.range;
    const track = Track.of(s.width(), options);
    const color = if (options.disabled)
        theme.muted
    else
        options.color orelse if (options.focused) theme.border_focused else theme.primary;
    if (options.label.len > 0) {
        _ = s.text(0, 0, options.label, .{ .fg = if (options.focused) theme.foreground else theme.muted });
    }
    const span = range.top() - range.min;
    const ratio = if (span > 0) std.math.clamp((options.value - range.min) / span, 0, 1) else 0;
    const knob: usize = @intFromFloat(@floor(ratio * float(track.width -| 1) + 0.5));
    for (0..track.width) |x| {
        s.char(@intCast(track.x + x), 0, if (x == knob) '●' else if (x < knob) '━' else '─', .{
            .fg = if (x <= knob) color else theme.border,
            .attrs = if (x == knob and options.focused) .bold_only else .none,
        });
    }
    if (track.room == 0) return;
    var buf: [64]u8 = undefined;
    var fitted: [256]u8 = undefined;
    const text = unicode.fit(&fitted, options.text(&buf, options.value), track.room, .right);
    _ = s.text(@intCast(track.x + track.width + 1), 0, text, .{
        .fg = if (options.disabled) theme.muted else theme.foreground,
    });
}

// ------------------------------------------------------------------- choices

pub const Choice = struct {
    label: []const u8,
    /// Shown after the label, muted.
    hint: []const u8 = "",
    disabled: bool = false,
};

pub const ChoiceState = struct {
    /// The highlighted choice.
    index: usize = 0,
    /// What is chosen, in the order it was chosen.
    chosen: []const usize = &.{},
    /// Letters typed so far to jump to a label.
    typed: []const u8 = "",

    pub fn has(self: ChoiceState, index: usize) bool {
        return std.mem.indexOfScalar(usize, self.chosen, index) != null;
    }
};

pub const ChoiceOptions = struct {
    /// Any number of them, rather than exactly one.
    multiple: bool = false,
    /// Going past the end comes back at the start.
    loop: bool = true,
};

fn choose(allocator: Allocator, state: ChoiceState, index: usize, multiple: bool) !ChoiceState {
    var chosen: std.ArrayList(usize) = .empty;
    if (multiple) {
        for (state.chosen) |i| if (i != index) try chosen.append(allocator, i);
    }
    if (!multiple or !state.has(index)) try chosen.append(allocator, index);
    return .{ .index = index, .chosen = try chosen.toOwnedSlice(allocator) };
}

/// Put the highlight on a choice, which also chooses it unless there can be several.
fn moveTo(allocator: Allocator, state: ChoiceState, index: usize, multiple: bool) !ChoiceState {
    if (!multiple) return choose(allocator, state, index, false);
    return .{ .index = index, .chosen = state.chosen };
}

/// Apply one key. Radio buttons choose as the arrows move, as they do
/// everywhere; checkboxes wait for Space. Letters jump to the label they start.
/// Null when the key means nothing here.
pub fn choiceKey(
    allocator: Allocator,
    state: ChoiceState,
    event: KeyEvent,
    items: []const Choice,
    options: ChoiceOptions,
) !?ChoiceState {
    const count: isize = @intCast(items.len);
    var still = state;
    still.typed = "";

    const start: ?[2]isize = if (isKey(event, &.{"up"})) .{ @intCast(state.index), -1 } else if (isKey(event, &.{"down"})) .{ @intCast(state.index), 1 } else if (isKey(event, &.{"home"})) .{ -1, 1 } else if (isKey(event, &.{"end"})) .{ count, -1 } else null;
    if (start) |from| {
        var at = from[0];
        for (0..items.len) |_| {
            at += from[1];
            if (options.loop) at = @mod(at, count);
            if (at < 0 or at >= count) return still;
            const index: usize = @intCast(at);
            if (!items[index].disabled) return try moveTo(allocator, state, index, options.multiple);
        }
        return still;
    }
    if (isKey(event, &.{"space"})) {
        return try choiceClick(allocator, state, state.index, items, options);
    }
    if (options.multiple and isKey(event, &.{"ctrl+a"})) {
        var all: std.ArrayList(usize) = .empty;
        for (items, 0..) |item, i| if (!item.disabled) try all.append(allocator, i);
        var next = state;
        next.chosen = if (state.chosen.len == all.items.len) &.{} else try all.toOwnedSlice(allocator);
        return next;
    }
    if (event.ctrl or event.alt) return null;
    const char = event.char orelse return null;
    if (char.len == 0) return null;
    // "d" then "e" looks for "de"; if nothing starts that way, "e" starts over.
    const longer = try std.mem.concat(allocator, u8, &.{ state.typed, char });
    for ([_][]const u8{ longer, char }) |typed| {
        const wanted = try unicode.lowerAlloc(allocator, typed);
        const from = if (unicode.codepointAt(typed, 0).len < typed.len) state.index else state.index + 1;
        for (0..items.len) |i| {
            const index = (from + i) % items.len;
            if (items[index].disabled or !unicode.startsWithFold(items[index].label, wanted)) continue;
            var next = try moveTo(allocator, state, index, options.multiple);
            next.typed = try allocator.dupe(u8, typed);
            return next;
        }
    }
    return still;
}

/// A click on choice `index`.
pub fn choiceClick(
    allocator: Allocator,
    state: ChoiceState,
    index: usize,
    items: []const Choice,
    options: ChoiceOptions,
) !ChoiceState {
    if (index >= items.len or items[index].disabled) return state;
    return choose(allocator, state, index, options.multiple);
}

pub const ChoicesOptions = struct {
    items: []const Choice = &.{},
    state: ChoiceState = .{},
    multiple: bool = false,
    focused: bool = false,
    color: ?Color = null,
};

/// Which choice is on the first row, so a click can be turned back into one.
pub fn choicesOffset(height: usize, options: ChoicesOptions) usize {
    return resolveOffset(0, options.state.index, height, options.items.len, true);
}

/// Radio buttons, or checkboxes when `multiple`.
pub fn drawChoices(s: Surface, options: ChoicesOptions) void {
    if (s.isEmpty()) return;
    const theme = s.theme;
    const offset = choicesOffset(s.height(), options);
    for (0..s.height()) |row| {
        const index = offset + row;
        if (index >= options.items.len) break;
        const item = options.items[index];
        const y: isize = @intCast(row);
        const chosen = options.state.has(index);
        const current = options.focused and options.state.index == index;
        const bg: ?Color = if (current) theme.selection else null;
        if (current) s.fillRect(0, y, s.width(), 1, .{ .bg = bg }, ' ');
        const glyph = if (options.multiple)
            (if (chosen) "[✓]" else "[ ]")
        else
            (if (chosen) "(●)" else "( )");
        _ = s.text(0, y, glyph, .{
            .fg = if (item.disabled) theme.border else if (chosen) options.color orelse theme.success else theme.muted,
            .bg = bg,
        });
        const x = 4 + s.text(4, y, item.label, .{
            .fg = if (item.disabled) theme.border else if (current) theme.selection_text else theme.foreground,
            .bg = bg,
            .attrs = if (current) .bold_only else .none,
        });
        if (item.hint.len > 0) _ = s.text(@intCast(x + 2), y, item.hint, .{ .fg = theme.muted, .bg = bg });
    }
}

// ----------------------------------------------------------------- text area

/// Byte offsets of one row of a text area in its value.
pub const AreaRow = struct { start: usize, end: usize };

/// The value as rows of at most `width` columns, broken after spaces. The
/// caller owns the slice.
pub fn textAreaRows(allocator: Allocator, value: []const u8, width: usize) ![]AreaRow {
    var rows: std.ArrayList(AreaRow) = .empty;
    errdefer rows.deinit(allocator);
    var line_start: usize = 0;
    var lines = std.mem.splitScalar(u8, value, '\n');
    while (lines.next()) |line| : (line_start += line.len + 1) {
        var start: usize = 0;
        var break_at: usize = 0;
        var columns: usize = 0;
        var at: usize = 0;
        var it = unicode.graphemes(line);
        while (it.next()) |g| : (at = it.i) {
            if (columns + g.width > width and at > start) {
                const cut = if (break_at > start) break_at else at;
                try rows.append(allocator, .{ .start = line_start + start, .end = line_start + cut });
                start = cut;
                columns = unicode.stringWidth(line[cut..at]);
            }
            columns += g.width;
            if (unicode.isJsSpace(g.value)) break_at = it.i;
        }
        try rows.append(allocator, .{ .start = line_start + start, .end = line_start + line.len });
    }
    return rows.toOwnedSlice(allocator);
}

/// The last row that starts at or before the caret: at a soft wrap that is the
/// start of the next row, where the next letter will go.
fn rowOf(rows: []const AreaRow, cursor: usize) usize {
    var found: usize = 0;
    for (rows, 0..) |row, i| if (row.start <= cursor) {
        found = i;
    };
    return found;
}

/// Type or paste several lines.
pub fn insertLines(allocator: Allocator, state: TextEditState, text: []const u8) !TextEditState {
    var at = state;
    var from: usize = 0;
    var i: usize = 0;
    while (true) {
        while (i < text.len and text[i] != '\n' and text[i] != '\r') i += 1;
        at = try text_edit.insertText(allocator, at, text[from..i]);
        if (i == text.len) return at;
        at = .{
            .value = try std.mem.concat(allocator, u8, &.{ at.value[0..at.cursor], "\n", at.value[at.cursor..] }),
            .cursor = at.cursor + 1,
        };
        i += if (text[i] == '\r' and i + 1 < text.len and text[i + 1] == '\n') 2 else 1;
        from = i;
    }
}

/// Apply one key to a text area `width` columns wide. Everything a text field
/// understands works on the line the caret is on; Enter starts a new one, and up
/// and down move by what is on the screen rather than by what was typed. Null
/// when the key is not an editing key.
pub fn editTextArea(allocator: Allocator, state: TextEditState, event: KeyEvent, width: usize) !?TextEditState {
    const value = state.value;
    const cursor = @min(state.cursor, value.len);
    if (isKey(event, &.{"enter"})) return try insertLines(allocator, .{ .value = value, .cursor = cursor }, "\n");
    if (isKey(event, &.{"ctrl+home"})) return .{ .value = value, .cursor = 0 };
    if (isKey(event, &.{"ctrl+end"})) return .{ .value = value, .cursor = value.len };
    const by: isize = if (isKey(event, &.{"up"})) -1 else if (isKey(event, &.{"down"})) 1 else if (isKey(event, &.{"pageup"})) -10 else if (isKey(event, &.{"pagedown"})) 10 else 0;
    if (by != 0) {
        const rows = try textAreaRows(allocator, value, width);
        defer allocator.free(rows);
        const from = rowOf(rows, cursor);
        const to: usize = @intCast(std.math.clamp(@as(isize, @intCast(from)) + by, 0, @as(isize, @intCast(rows.len - 1))));
        if (to == from) return .{ .value = value, .cursor = if (by < 0) 0 else value.len };
        const column = unicode.stringWidth(value[rows[from].start..cursor]);
        const row = value[rows[to].start..rows[to].end];
        var columns: usize = 0;
        var index: usize = 0;
        var it = unicode.graphemes(row);
        while (it.next()) |g| {
            if (columns + g.width > column) break;
            columns += g.width;
            index = it.i;
        }
        // The end of a wrapped row is the start of the next, so stop one short.
        if (index == row.len and index > 0 and to + 1 < rows.len and rows[to + 1].start == rows[to].end) {
            index = text_edit.prevStop(row, row.len);
        }
        return .{ .value = value, .cursor = rows[to].start + index };
    }

    const start = if (std.mem.lastIndexOfScalar(u8, value[0..cursor], '\n')) |at| at + 1 else 0;
    const end = std.mem.indexOfScalarPos(u8, value, cursor, '\n') orelse value.len;
    if (cursor == start and start > 0) {
        if (isKey(event, &.{"left"})) return .{ .value = value, .cursor = cursor - 1 };
        if (isKey(event, &.{ "backspace", "ctrl+h" })) return try text_edit.cut(allocator, value, cursor - 1, cursor);
    }
    if (cursor == end and end < value.len) {
        if (isKey(event, &.{"right"})) return .{ .value = value, .cursor = cursor + 1 };
        if (isKey(event, &.{ "delete", "ctrl+d", "ctrl+k" })) return try text_edit.cut(allocator, value, cursor, cursor + 1);
    }
    const line = try text_edit.editText(allocator, .{ .value = value[start..end], .cursor = cursor - start }, event) orelse return null;
    return .{
        .value = try std.mem.concat(allocator, u8, &.{ value[0..start], line.value, value[end..] }),
        .cursor = start + line.cursor,
    };
}

pub const TextAreaOptions = struct {
    value: []const u8 = "",
    /// Caret, as a byte offset; null is the end.
    cursor: ?usize = null,
    placeholder: []const u8 = "",
    focused: bool = false,
    color: ?Color = null,
};

/// Columns of text in a text area drawn `width` wide, which is what
/// `editTextArea` wants: a column of padding each side, and the scrollbar.
pub fn textAreaWidth(width: usize) usize {
    return @max(1, width -| 3);
}

pub fn drawTextArea(allocator: Allocator, s: Surface, options: TextAreaOptions) !void {
    if (s.isEmpty()) return;
    const theme = s.theme;
    const bg = theme_mod.elevate(theme.*, if (options.focused) 0.1 else 0.05);
    s.fill(.{ .bg = bg });
    const width = textAreaWidth(s.width());
    const cursor = @min(options.cursor orelse options.value.len, options.value.len);
    const rows = try textAreaRows(allocator, options.value, width);
    defer allocator.free(rows);
    const caret = rowOf(rows, cursor);
    const offset = resolveOffset(0, caret, s.height(), rows.len, true);
    if (options.value.len == 0) {
        _ = s.text(1, 0, options.placeholder, .{ .fg = theme.muted, .bg = bg, .max_width = width });
    }
    for (0..@min(s.height(), rows.len - offset)) |y| {
        const row = rows[offset + y];
        _ = s.text(1, @intCast(y), options.value[row.start..row.end], .{ .fg = theme.foreground, .bg = bg, .ellipsis = false });
    }
    if (rows.len > s.height()) drawScrollbar(s, @as(isize, @intCast(s.width())) - 1, 0, s.height(), rows.len, offset);
    if (options.focused) {
        const x = 1 + unicode.stringWidth(options.value[rows[caret].start..cursor]);
        s.styleRect(@intCast(@min(x, s.width() - 1)), @intCast(caret - offset), 1, 1, .{
            .bg = options.color orelse theme.cursor,
            .fg = theme.background,
        });
    }
}

// --------------------------------------------------------------- scroll area

/// A plain line or a styled one.
pub const ScrollLine = union(enum) {
    text: []const u8,
    spans: richtext.Line,
};

pub const ScrollAreaOptions = struct {
    lines: []const ScrollLine = &.{},
    /// The first line shown, or lines back from the end when `stick_to_end`.
    offset: usize = 0,
    /// Stay at the newest line as lines are added, the way a chat does.
    stick_to_end: bool = false,
    scrollbar: bool = true,
    fg: ?Color = null,
};

/// Lines that are already wrapped, and a window onto them. Only what shows is
/// drawn.
pub fn drawScrollArea(s: Surface, options: ScrollAreaOptions) void {
    if (s.isEmpty()) return;
    const total = options.lines.len;
    const most = total -| s.height();
    const offset = @min(most, options.offset);
    const start = if (options.stick_to_end) most - offset else offset;
    const bar = options.scrollbar and total > s.height();
    const width = s.width() - @intFromBool(bar);
    const fg = options.fg orelse s.theme.foreground;
    for (0..@min(s.height(), total - start)) |row| {
        const y: isize = @intCast(row);
        const line: richtext.Line = switch (options.lines[start + row]) {
            .text => |text| &.{.{ .text = text }},
            .spans => |spans| spans,
        };
        s.fillRect(0, y, width, 1, .{ .fg = fg, .attrs = .none }, ' ');
        _ = s.spans(0, y, line, .{ .fg = fg, .max_width = width });
    }
    if (bar) drawScrollbar(s, @as(isize, @intCast(s.width())) - 1, 0, s.height(), total, start);
}
