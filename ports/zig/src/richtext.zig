//! Styled text: more than one color on a line.
//!
//! A `Span` is a run of text with its own style and a `Line` is a list of them.
//! The measuring and cutting matches `unicode.zig` column for column.
//!
//! Everything that returns a line allocates pieces it does not track, so give
//! it an arena: the frame's (`container.ctx.allocator`) is the usual one.

const std = @import("std");

const buffer_mod = @import("buffer.zig");
const unicode = @import("unicode.zig");

const Align = unicode.Align;
const Allocator = std.mem.Allocator;
const Style = buffer_mod.Style;

pub const Span = struct {
    text: []const u8,
    style: Style = .{},
};

/// One line of styled text.
pub const Line = []const Span;

/// The style a span paints with, over whatever the widget already decided.
pub fn spanStyle(span: Span, base: Style) Style {
    var style = span.style.merged(base);
    style.attrs = style.attrs orelse .none;
    return style;
}

/// Display width of a line in terminal columns.
pub fn lineWidth(line: Line) usize {
    var w: usize = 0;
    for (line) |span| w += unicode.stringWidth(span.text);
    return w;
}

/// Concatenated text of a line, with styling discarded.
pub fn lineText(allocator: Allocator, line: Line) ![]const u8 {
    var out: std.ArrayList(u8) = .empty;
    for (line) |span| try out.appendSlice(allocator, span.text);
    return out.toOwnedSlice(allocator);
}

/// Cut a line to `max` columns, with an ellipsis when it does not fit. The
/// ellipsis takes the style of the span it interrupts.
pub fn truncateLine(allocator: Allocator, line: Line, max: usize) !Line {
    if (max == 0) return &.{};
    if (lineWidth(line) <= max) return line;
    const limit = max - 1;
    var out: std.ArrayList(Span) = .empty;
    var w: usize = 0;
    var last: Style = if (line.len > 0) line[0].style else .{};
    for (line) |span| {
        var text: std.ArrayList(u8) = .empty;
        var it = unicode.graphemes(span.text);
        while (it.next()) |g| {
            if (w + g.width > limit) break;
            var buf: [4]u8 = undefined;
            try text.appendSlice(allocator, unicode.cellText(g.value, &buf));
            w += g.width;
        }
        if (text.items.len > 0) {
            last = span.style;
            try out.append(allocator, .{ .text = try text.toOwnedSlice(allocator), .style = span.style });
        }
        if (w >= limit) break;
    }
    try out.append(allocator, .{ .text = "…", .style = last });
    return out.toOwnedSlice(allocator);
}

/// `text` repeated `n` times.
pub fn repeat(allocator: Allocator, text: []const u8, n: usize) ![]const u8 {
    const out = try allocator.alloc(u8, text.len * n);
    for (0..n) |i| @memcpy(out[i * text.len ..][0..text.len], text);
    return out;
}

/// Pad or cut a line to exactly `width` columns. The padding carries no style,
/// so it picks up the widget's.
pub fn fitLine(allocator: Allocator, line: Line, width: usize, alignment: Align) !Line {
    const cut = try truncateLine(allocator, line, width);
    const pad = width -| lineWidth(cut);
    if (pad == 0) return cut;
    const left = switch (alignment) {
        .left => 0,
        .right => pad,
        .center => pad / 2,
    };
    var out: std.ArrayList(Span) = .empty;
    if (left > 0) try out.append(allocator, .{ .text = try repeat(allocator, " ", left) });
    try out.appendSlice(allocator, cut);
    if (pad > left) try out.append(allocator, .{ .text = try repeat(allocator, " ", pad - left) });
    return out.toOwnedSlice(allocator);
}

/// Greedy word wrap at `width` columns, keeping each span's style across the
/// break. A word longer than the line is split.
pub fn wrapLine(allocator: Allocator, line: Line, width: usize) ![]const Line {
    var lines: std.ArrayList(Line) = .empty;
    if (width == 0) return lines.items;
    var current: std.ArrayList(Span) = .empty;
    var current_width: usize = 0;

    for (line) |span| {
        var at: usize = 0;
        while (at < span.text.len) {
            const space = unicode.spaceLen(span.text, at) > 0;
            var end = at;
            while (end < span.text.len) {
                const len = unicode.spaceLen(span.text, end);
                if ((len > 0) != space) break;
                end += if (len > 0) len else 1;
            }
            const token = span.text[at..end];
            at = end;
            const w = unicode.stringWidth(token);
            if (current_width + w > width and current_width > 0) {
                try lines.append(allocator, try finish(allocator, &current, true));
                current_width = 0;
                // A break swallows the whitespace that caused it.
                if (space) continue;
            }
            if (w <= width) {
                try current.append(allocator, .{ .text = token, .style = span.style });
                current_width += w;
                continue;
            }
            var it = unicode.graphemes(token);
            while (it.next()) |g| {
                if (current_width + g.width > width) {
                    // Mid-word, so the whitespace it would trim is content.
                    try lines.append(allocator, try finish(allocator, &current, false));
                    current_width = 0;
                }
                var buf: [4]u8 = undefined;
                const text = try allocator.dupe(u8, unicode.cellText(g.value, &buf));
                try current.append(allocator, .{ .text = text, .style = span.style });
                current_width += g.width;
            }
        }
    }
    try lines.append(allocator, try finish(allocator, &current, true));
    return lines.toOwnedSlice(allocator);
}

/// Take the line being built: trimmed at the end if it is a soft wrap, with
/// neighbours that share a style joined.
fn finish(allocator: Allocator, current: *std.ArrayList(Span), trim: bool) !Line {
    defer current.clearRetainingCapacity();
    while (trim and current.items.len > 0) {
        const last = &current.items[current.items.len - 1];
        last.text = unicode.trimEnd(last.text);
        if (last.text.len > 0) break;
        _ = current.pop();
    }
    var out: std.ArrayList(Span) = .empty;
    var i: usize = 0;
    while (i < current.items.len) {
        const style = current.items[i].style;
        var end = i + 1;
        while (end < current.items.len and std.meta.eql(current.items[end].style, style)) end += 1;
        const text = if (end == i + 1)
            current.items[i].text
        else
            try lineText(allocator, current.items[i..end]);
        if (text.len > 0) try out.append(allocator, .{ .text = text, .style = style });
        i = end;
    }
    return out.toOwnedSlice(allocator);
}
