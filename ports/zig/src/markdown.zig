//! Markdown, as lines of styled text.
//!
//! For reading in a terminal rather than for rendering a document: it takes
//! what chat models and READMEs write (headings, emphasis, lists, tasks,
//! quotes, fenced code, tables, rules, links), and a half-arrived message is as
//! valid as a finished one, so a stream can be drawn on every token. HTML is
//! shown as the text it is.
//!
//! Nothing here is freed piece by piece. Give it an arena.

const std = @import("std");

const buffer_mod = @import("buffer.zig");
const color_mod = @import("color.zig");
const richtext = @import("richtext.zig");
const theme_mod = @import("theme.zig");
const unicode = @import("unicode.zig");

const Align = unicode.Align;
const Allocator = std.mem.Allocator;
const Attrs = buffer_mod.Attrs;
const Color = color_mod.Color;
const Error = Allocator.Error;
const Line = richtext.Line;
const Span = richtext.Span;
const Style = buffer_mod.Style;
const Theme = theme_mod.Theme;

/// Emphasis and quotes nest this deep; past it they are shown as written, so a
/// file of ten thousand `>` cannot overflow the stack.
const max_depth = 32;

// -------------------------------------------------------------------- inline

fn styled(base: Style, extra: Style) Style {
    var style = extra.merged(base);
    const bits = (base.attrs orelse Attrs.none).merge(extra.attrs orelse Attrs.none);
    style.attrs = if (bits.isEmpty()) base.attrs else bits;
    return style;
}

/// Emphasis and the rest of what happens inside a line.
pub fn markdownSpans(allocator: Allocator, text: []const u8, theme: *const Theme, base: Style) Error!Line {
    var inliner: Inline = .{ .allocator = allocator, .theme = theme };
    try inliner.run(text, base, 0);
    return inliner.out.toOwnedSlice(allocator);
}

const Inline = struct {
    allocator: Allocator,
    theme: *const Theme,
    out: std.ArrayList(Span) = .empty,

    fn push(self: *Inline, text: []const u8, style: Style) Error!void {
        try self.out.append(self.allocator, .{ .text = text, .style = style });
    }

    fn run(self: *Inline, text: []const u8, base: Style, depth: usize) Error!void {
        var plain: std.ArrayList(u8) = .empty;
        const theme = self.theme;
        var i: usize = 0;
        while (i < text.len) {
            const ch = text[i];
            if (ch == '\\' and i + 1 < text.len and std.ascii.isPrint(text[i + 1]) and
                !std.ascii.isAlphanumeric(text[i + 1]) and text[i + 1] != ' ')
            {
                try plain.append(self.allocator, text[i + 1]);
                i += 2;
                continue;
            }
            if (ch == '`') {
                var n: usize = 1;
                while (i + n < text.len and text[i + n] == '`') n += 1;
                if (std.mem.indexOfPos(u8, text, i + n, text[i..][0..n])) |close| {
                    try self.flush(&plain, base);
                    const style = styled(base, .{ .fg = theme.accent, .bg = theme_mod.elevate(theme.*, 0.08) });
                    try self.push(text[i + n .. close], style);
                    i = close + n;
                    continue;
                }
            }
            if (linkAt(text[i..])) |link| {
                try self.flush(&plain, base);
                const label = if (link.label.len > 0) link.label else link.address;
                const style = styled(base, .{ .fg = theme.primary, .attrs = .{ .underline = true } });
                if (depth < max_depth) {
                    try self.run(label, style, depth + 1);
                } else {
                    try self.push(label, style);
                }
                // The address has to be readable: a terminal has nowhere to hover.
                if (link.address.len > 0 and !std.mem.eql(u8, link.address, label)) {
                    const shown = try std.fmt.allocPrint(self.allocator, " ({s})", .{link.address});
                    try self.push(shown, styled(base, .{ .fg = theme.muted }));
                }
                i += link.len;
                continue;
            }
            if (markAt(text[i..])) |mark| {
                const from = i + mark.len;
                if (depth < max_depth and opens(text, i, mark)) {
                    if (closing(text, from, mark)) |close| {
                        try self.flush(&plain, base);
                        const attrs: Attrs = if (mark.len == 3)
                            .{ .bold = true, .italic = true }
                        else if (mark[0] == '~')
                            .{ .strike = true }
                        else if (mark.len == 2)
                            .{ .bold = true }
                        else
                            .{ .italic = true };
                        try self.run(text[from..close], styled(base, .{ .attrs = attrs }), depth + 1);
                        i = close + mark.len;
                        continue;
                    }
                }
                try plain.appendSlice(self.allocator, mark);
                i = from;
                continue;
            }
            try plain.append(self.allocator, ch);
            i += 1;
        }
        try self.flush(&plain, base);
    }

    fn flush(self: *Inline, plain: *std.ArrayList(u8), base: Style) Error!void {
        if (plain.items.len > 0) try self.push(try plain.toOwnedSlice(self.allocator), base);
    }
};

fn isWord(byte: u8) bool {
    return std.ascii.isAlphanumeric(byte) or byte == '_';
}

fn markAt(text: []const u8) ?[]const u8 {
    for ([_][]const u8{ "***", "**", "__", "~~", "*", "_" }) |mark| {
        if (std.mem.startsWith(u8, text, mark)) return mark;
    }
    return null;
}

/// Can this mark start emphasis? Not before a space, and snake_case is a name:
/// underscores count only at the edge of a word.
fn opens(text: []const u8, at: usize, mark: []const u8) bool {
    if (mark[0] == '_' and at > 0 and isWord(text[at - 1])) return false;
    const next = at + mark.len;
    return next < text.len and unicode.spaceLen(text, next) == 0;
}

/// Where an emphasis mark closes: after a letter, and not inside a longer mark.
fn closing(text: []const u8, from: usize, mark: []const u8) ?usize {
    var search = from;
    while (std.mem.indexOfPos(u8, text, search, mark)) |at| {
        search = at + 1;
        if (at == from or unicode.spaceLenBefore(text, at) > 0 or text[at - 1] == '\\') continue;
        const after: u8 = if (at + mark.len < text.len) text[at + mark.len] else 0;
        if (mark.len == 1) {
            if (after == mark[0]) {
                search = at + 2;
                continue;
            }
            if (text[at - 1] == mark[0]) continue;
        }
        if (mark[0] == '_' and isWord(after)) continue;
        return at;
    }
    return null;
}

const Link = struct { label: []const u8, address: []const u8, len: usize };

/// `[label](address "title")`, or the same with a `!` in front.
fn linkAt(text: []const u8) ?Link {
    var i: usize = 0;
    if (text[0] == '!') i = 1;
    if (i >= text.len or text[i] != '[') return null;
    const label_end = std.mem.indexOfScalarPos(u8, text, i + 1, ']') orelse return null;
    const label = text[i + 1 .. label_end];
    i = label_end + 1;
    if (i >= text.len or text[i] != '(') return null;
    i += 1;
    const start = i;
    // An address may hold parentheses one deep, as Wikipedia's do.
    var inside = false;
    while (i < text.len and unicode.spaceLen(text, i) == 0) : (i += 1) {
        if (text[i] == '(') {
            if (inside) return null;
            inside = true;
        } else if (text[i] == ')') {
            if (!inside) break;
            inside = false;
        }
    }
    if (inside) return null;
    const address = text[start..i];
    const title = skipSpace(text, i);
    if (title > i and title < text.len and text[title] == '"') {
        i = (std.mem.indexOfScalarPos(u8, text, title + 1, '"') orelse return null) + 1;
    }
    if (i >= text.len or text[i] != ')') return null;
    return .{ .label = label, .address = address, .len = i + 1 };
}

// --------------------------------------------------------------- whole lines

fn skipSpace(text: []const u8, from: usize) usize {
    var i = from;
    while (true) {
        const len = unicode.spaceLen(text, i);
        if (len == 0) return i;
        i += len;
    }
}

fn trim(text: []const u8) []const u8 {
    const end = unicode.trimEnd(text);
    return end[skipSpace(end, 0)..];
}

/// How many whitespace characters `text` starts with, up to byte `end`.
fn spaces(text: []const u8, end: usize) usize {
    var i: usize = 0;
    var n: usize = 0;
    while (i < end) : (n += 1) i += unicode.spaceLen(text, i);
    return n;
}

fn runOf(text: []const u8, from: usize) usize {
    var i = from;
    while (i < text.len and text[i] == text[from]) i += 1;
    return i - from;
}

const Fence = struct { indent: []const u8, mark: u8, len: usize, info: []const u8 };

fn fenceAt(line: []const u8) ?Fence {
    const i = skipSpace(line, 0);
    if (i >= line.len or (line[i] != '`' and line[i] != '~')) return null;
    const n = runOf(line, i);
    if (n < 3 or std.mem.indexOfScalar(u8, line[i + n ..], '`') != null) return null;
    return .{ .indent = line[0..i], .mark = line[i], .len = n, .info = trim(line[i + n ..]) };
}

fn closesFence(line: []const u8, fence: Fence) bool {
    const body = trim(line);
    return body.len >= fence.len and body[0] == fence.mark and runOf(body, 0) == body.len;
}

const Heading = struct { level: usize, text: []const u8 };

fn headingAt(line: []const u8) ?Heading {
    if (line.len == 0 or line[0] != '#') return null;
    const level = runOf(line, 0);
    if (level > 6 or unicode.spaceLen(line, level) == 0) return null;
    const body = line[skipSpace(line, level)..];
    return .{ .level = level, .text = unicode.trimEnd(std.mem.trimEnd(u8, body, "#")) };
}

fn isRule(line: []const u8) bool {
    var i = skipSpace(line, 0);
    if (i >= line.len or spaces(line, i) > 3) return false;
    const mark = line[i];
    if (mark != '-' and mark != '*' and mark != '_') return false;
    var n: usize = 0;
    while (i < line.len) : (i = skipSpace(line, i + 1)) {
        if (line[i] != mark) return false;
        n += 1;
    }
    return n >= 3;
}

const Item = struct { indent: usize, marker: []const u8, text: []const u8 };

fn itemAt(line: []const u8) ?Item {
    const start = skipSpace(line, 0);
    var i = start;
    while (i < line.len and std.ascii.isDigit(line[i])) i += 1;
    if (i >= line.len) return null;
    const digits = i - start;
    const marked = if (digits == 0)
        line[i] == '-' or line[i] == '*' or line[i] == '+'
    else
        digits <= 9 and (line[i] == '.' or line[i] == ')');
    if (!marked or unicode.spaceLen(line, i + 1) == 0) return null;
    return .{
        .indent = spaces(line, start),
        .marker = line[start .. i + 1],
        .text = line[skipSpace(line, i + 1)..],
    };
}

/// The line without its `>`, or null when it is not a quote.
fn quoteAt(line: []const u8) ?[]const u8 {
    const i = skipSpace(line, 0);
    if (i >= line.len or line[i] != '>' or spaces(line, i) > 3) return null;
    return line[i + 1 + unicode.spaceLen(line, i + 1) ..];
}

/// The `|---|:--:|` under a table's header.
fn isTableRule(line: []const u8) bool {
    var i = skipSpace(line, 0);
    if (i < line.len and line[i] == '|') i = skipSpace(line, i + 1);
    while (true) {
        if (i < line.len and line[i] == ':') i += 1;
        if (i >= line.len or line[i] != '-') return false;
        i += runOf(line, i);
        if (i < line.len and line[i] == ':') i += 1;
        i = skipSpace(line, i);
        if (i >= line.len) return true;
        if (line[i] != '|') return false;
        i = skipSpace(line, i + 1);
        if (i >= line.len) return true;
    }
}

fn hasPipe(line: []const u8) bool {
    return std.mem.indexOfScalar(u8, line, '|') != null;
}

/// Does this line carry on the paragraph above it?
fn continues(line: []const u8) bool {
    return trim(line).len > 0 and fenceAt(line) == null and headingAt(line) == null and
        !isRule(line) and itemAt(line) == null and quoteAt(line) == null;
}

// ------------------------------------------------------------------ document

/// A Markdown document as lines `width` columns wide or less.
pub fn markdownLines(allocator: Allocator, source: []const u8, width: usize, theme: *const Theme) Error![]const Line {
    if (width == 0) return &.{};
    var clean: std.ArrayList(u8) = .empty;
    for (source, 0..) |byte, i| switch (byte) {
        '\r' => try clean.append(allocator, '\n'),
        '\n' => if (i == 0 or source[i - 1] != '\r') try clean.append(allocator, '\n'),
        '\t' => try clean.appendSlice(allocator, "    "),
        else => try clean.append(allocator, byte),
    };
    var lines: std.ArrayList([]const u8) = .empty;
    var it = std.mem.splitScalar(u8, clean.items, '\n');
    while (it.next()) |line| try lines.append(allocator, line);
    var document: Document = .{ .allocator = allocator, .theme = theme, .width = width };
    return document.render(lines.items, 0);
}

const Document = struct {
    allocator: Allocator,
    theme: *const Theme,
    width: usize,
    out: std.ArrayList(Line) = .empty,

    fn emit(self: *Document, line: []const Span) Error!void {
        try self.out.append(self.allocator, try self.allocator.dupe(Span, line));
    }

    /// A blank line, unless there is one already.
    fn blank(self: *Document) Error!void {
        if (self.out.items.len > 0 and self.out.items[self.out.items.len - 1].len > 0) try self.emit(&.{});
    }

    /// Wrap `line` behind a prefix, with the lines after the first under its text.
    fn put(self: *Document, line: Line, first: []const Span, rest: []const Span) Error!void {
        const indent = @min(richtext.lineWidth(first), self.width - 1);
        const wrapped = try richtext.wrapLine(self.allocator, line, @max(1, self.width - indent));
        for (wrapped, 0..) |part, i| {
            const prefix = if (i == 0) first else rest;
            try self.out.append(self.allocator, try std.mem.concat(self.allocator, Span, &.{ prefix, part }));
        }
    }

    fn render(self: *Document, input: []const []const u8, depth: usize) Error![]const Line {
        const a = self.allocator;
        const theme = self.theme;
        var i: usize = 0;
        while (i < input.len) {
            const line = input[i];
            i += 1;
            if (trim(line).len == 0) {
                try self.blank();
            } else if (fenceAt(line)) |fence| {
                i = try self.code(input, i, fence);
            } else if (headingAt(line)) |heading| {
                try self.blank();
                const style: Style = .{
                    .fg = switch (heading.level) {
                        1 => theme.title,
                        2 => theme.primary,
                        else => theme.accent,
                    },
                    .attrs = .{ .bold = true, .underline = heading.level == 1 },
                };
                try self.put(try markdownSpans(a, heading.text, theme, style), &.{}, &.{});
                try self.emit(&.{});
            } else if (isRule(line)) {
                try self.blank();
                try self.emit(&.{.{ .text = try richtext.repeat(a, "─", self.width), .style = .{ .fg = theme.border } }});
                try self.emit(&.{});
            } else if (hasPipe(line) and i < input.len and isTableRule(input[i])) {
                i = try self.table(input, i);
            } else if (depth < max_depth and quoteAt(line) != null) {
                i = try self.quote(input, i - 1, depth);
            } else if (itemAt(line)) |item| {
                var text: std.ArrayList(u8) = .empty;
                try text.appendSlice(a, item.text);
                while (i < input.len and continues(input[i])) : (i += 1) {
                    try text.append(a, ' ');
                    try text.appendSlice(a, trim(input[i]));
                }
                try self.listItem(item, text.items);
            } else {
                var text: std.ArrayList(u8) = .empty;
                try text.appendSlice(a, trim(line));
                while (i < input.len and continues(input[i])) : (i += 1) {
                    if (hasPipe(input[i]) and i + 1 < input.len and isTableRule(input[i + 1])) break;
                    try text.append(a, ' ');
                    try text.appendSlice(a, trim(input[i]));
                }
                try self.put(try markdownSpans(a, text.items, theme, .{}), &.{}, &.{});
            }
        }
        return trimBlank(self.out.items);
    }

    /// Fenced code from line `from`. Returns the line after it.
    fn code(self: *Document, input: []const []const u8, from: usize, fence: Fence) Error!usize {
        const a = self.allocator;
        const style: Style = .{ .fg = self.theme.foreground, .bg = theme_mod.elevate(self.theme.*, 0.06) };
        try self.blank();
        var end: usize = 0;
        while (end < fence.info.len and unicode.spaceLen(fence.info, end) == 0) end += 1;
        if (end > 0) try self.emit(&.{.{ .text = fence.info[0..end], .style = .{ .fg = self.theme.muted } }});
        // No closing fence means it has not arrived yet, so the rest is code.
        var i = from;
        while (i < input.len and !closesFence(input[i], fence)) : (i += 1) {
            const body = if (std.mem.startsWith(u8, input[i], fence.indent)) input[i][fence.indent.len..] else input[i];
            for (try hardWrap(a, body, @max(1, self.width -| 2))) |part| {
                const shown = try std.mem.concat(a, u8, &.{ " ", part });
                const fitted = try richtext.fitLine(a, &.{.{ .text = shown }}, self.width, .left);
                try self.emit(&.{.{ .text = try richtext.lineText(a, fitted), .style = style }});
            }
        }
        try self.emit(&.{});
        return @min(i + 1, input.len);
    }

    fn quote(self: *Document, input: []const []const u8, from: usize, depth: usize) Error!usize {
        const a = self.allocator;
        var quoted: std.ArrayList([]const u8) = .empty;
        var i = from;
        while (i < input.len) : (i += 1) {
            try quoted.append(a, quoteAt(input[i]) orelse break);
        }
        var inner: Document = .{ .allocator = a, .theme = self.theme, .width = @max(1, self.width -| 2) };
        for (try inner.render(quoted.items, depth + 1)) |line| {
            const spans = try a.alloc(Span, line.len + 1);
            spans[0] = .{ .text = "▌ ", .style = .{ .fg = self.theme.border } };
            @memcpy(spans[1..], line);
            for (spans[1..]) |*span| span.style.fg = span.style.fg orelse self.theme.muted;
            try self.out.append(a, spans);
        }
        try self.emit(&.{});
        return i;
    }

    fn listItem(self: *Document, item: Item, text: []const u8) Error!void {
        const a = self.allocator;
        const theme = self.theme;
        // Nesting by how far it is indented, which is how people write it.
        const depth = @min(8, item.indent / 2);
        const pad: Span = .{ .text = try richtext.repeat(a, "  ", depth) };
        const task: ?[]const u8 = if (text.len > 3 and text[0] == '[' and text[2] == ']' and
            std.mem.indexOfScalar(u8, " xX", text[1]) != null and unicode.spaceLen(text, 3) > 0)
            text[skipSpace(text, 3)..]
        else
            null;
        const done = task != null and text[1] != ' ';
        const marker = if (task != null)
            (if (done) "☑ " else "☐ ")
        else if (std.ascii.isDigit(item.marker[0]))
            try std.fmt.allocPrint(a, "{s} ", .{item.marker})
        else
            ([_][]const u8{ "• ", "◦ ", "▪ " })[depth % 3];
        const style: Style = if (done) .{ .fg = theme.muted, .attrs = .{ .strike = true } } else .{};
        const body = try markdownSpans(a, task orelse text, theme, style);
        const first = [_]Span{ pad, .{ .text = marker, .style = .{ .fg = if (done) theme.success else theme.accent } } };
        const rest = [_]Span{ pad, .{ .text = try richtext.repeat(a, " ", unicode.stringWidth(marker)) } };
        const skip: usize = if (depth == 0) 1 else 0;
        try self.put(body, first[skip..], rest[skip..]);
    }

    /// The table whose rule is line `rule`. Returns the line after it.
    fn table(self: *Document, input: []const []const u8, rule: usize) Error!usize {
        const a = self.allocator;
        var rows: std.ArrayList([]const []const u8) = .empty;
        try rows.append(a, try cells(a, input[rule - 1]));
        var i = rule + 1;
        while (i < input.len and hasPipe(input[i]) and trim(input[i]).len > 0) : (i += 1) {
            try rows.append(a, try cells(a, input[i]));
        }
        var columns: usize = 0;
        for (rows.items) |row| columns = @max(columns, row.len);

        const aligns = try a.alloc(Align, columns);
        @memset(aligns, .left);
        const marks = try cells(a, input[rule]);
        for (marks[0..@min(columns, marks.len)], 0..) |mark, c| {
            const right = std.mem.endsWith(u8, mark, ":");
            aligns[c] = if (!right) .left else if (std.mem.startsWith(u8, mark, ":")) .center else .right;
        }

        const widths = try a.alloc(usize, columns);
        @memset(widths, 1);
        const spans = try a.alloc([]Line, rows.items.len);
        for (spans, rows.items, 0..) |*out, row, r| {
            out.* = try a.alloc(Line, columns);
            for (out.*, 0..) |*cell, c| {
                const style: Style = if (r == 0) .{ .fg = self.theme.title, .attrs = .bold_only } else .{};
                cell.* = try markdownSpans(a, if (c < row.len) row[c] else "", self.theme, style);
                widths[c] = @max(widths[c], richtext.lineWidth(cell.*));
            }
        }
        // Too wide: take a column at a time from whichever is widest.
        const room = @max(columns, self.width -| (columns * 3 + 1));
        var sum: usize = 0;
        for (widths) |w| sum += w;
        while (sum > room) : (sum -= 1) {
            const widest = std.mem.indexOfMax(usize, widths);
            if (widths[widest] <= 1) break;
            widths[widest] -= 1;
        }

        try self.blank();
        try self.edge(widths, "┌", "┬", "┐");
        for (spans, 0..) |row, r| {
            const wrapped = try a.alloc([]const Line, columns);
            var height: usize = 1;
            for (wrapped, row, widths) |*lines, cell, w| {
                lines.* = try richtext.wrapLine(a, cell, w);
                height = @max(height, lines.len);
            }
            for (0..height) |y| {
                const bar: Span = .{ .text = "│", .style = .{ .fg = self.theme.border } };
                var line: std.ArrayList(Span) = .empty;
                try line.append(a, bar);
                for (wrapped, widths, aligns) |lines, w, alignment| {
                    try line.append(a, .{ .text = " " });
                    try line.appendSlice(a, try richtext.fitLine(a, if (y < lines.len) lines[y] else &.{}, w, alignment));
                    try line.append(a, .{ .text = " " });
                    try line.append(a, bar);
                }
                try self.out.append(a, line.items);
            }
            if (r == 0) try self.edge(widths, "├", "┼", "┤");
        }
        try self.edge(widths, "└", "┴", "┘");
        try self.emit(&.{});
        return i;
    }

    fn edge(self: *Document, widths: []const usize, left: []const u8, middle: []const u8, right: []const u8) Error!void {
        const a = self.allocator;
        var text: std.ArrayList(u8) = .empty;
        for (widths, 0..) |w, c| {
            try text.appendSlice(a, if (c == 0) left else middle);
            for (0..w + 2) |_| try text.appendSlice(a, "─");
        }
        try text.appendSlice(a, right);
        try self.emit(&.{.{ .text = text.items, .style = .{ .fg = self.theme.border } }});
    }
};

fn trimBlank(lines: []const Line) []const Line {
    var start: usize = 0;
    var end = lines.len;
    while (start < end and lines[start].len == 0) start += 1;
    while (end > start and lines[end - 1].len == 0) end -= 1;
    return lines[start..end];
}

/// A table row, split at its pipes. `\|` is a pipe in a cell.
fn cells(allocator: Allocator, line: []const u8) Error![]const []const u8 {
    var body = trim(line);
    if (std.mem.startsWith(u8, body, "|")) body = body[1..];
    if (std.mem.endsWith(u8, body, "|")) body = body[0 .. body.len - 1];
    var out: std.ArrayList([]const u8) = .empty;
    var cell: std.ArrayList(u8) = .empty;
    var i: usize = 0;
    while (i < body.len) : (i += 1) {
        if (body[i] == '|') {
            try out.append(allocator, trim(try cell.toOwnedSlice(allocator)));
            continue;
        }
        if (body[i] == '\\' and i + 1 < body.len and body[i + 1] == '|') i += 1;
        try cell.append(allocator, body[i]);
    }
    try out.append(allocator, trim(cell.items));
    return out.items;
}

/// Code keeps its spaces, so it is cut at the edge rather than at words.
fn hardWrap(allocator: Allocator, text: []const u8, width: usize) Error![]const []const u8 {
    var out: std.ArrayList([]const u8) = .empty;
    var line: std.ArrayList(u8) = .empty;
    var columns: usize = 0;
    var it = unicode.graphemes(text);
    while (it.next()) |g| {
        if (columns + g.width > width and line.items.len > 0) {
            try out.append(allocator, try line.toOwnedSlice(allocator));
            columns = 0;
        }
        var buf: [4]u8 = undefined;
        try line.appendSlice(allocator, unicode.cellText(g.value, &buf));
        columns += g.width;
    }
    try out.append(allocator, line.items);
    return out.items;
}
