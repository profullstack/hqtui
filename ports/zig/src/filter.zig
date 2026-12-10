//! Finding things while somebody types: plain matching, fuzzy matching, and a
//! filter that spreads a million lines over several frames.
//!
//! Capitals in a query mean the case matters; without any, it does not.

const std = @import("std");

const buffer_mod = @import("buffer.zig");
const richtext = @import("richtext.zig");
const unicode = @import("unicode.zig");

const Allocator = std.mem.Allocator;
const Style = buffer_mod.Style;

/// Byte offsets of the first matched byte, and one past the last.
pub const Match = struct { start: usize, end: usize };

fn caseMatters(query: []const u8) bool {
    var i: usize = 0;
    while (i < query.len) {
        const c = unicode.codepointAt(query, i);
        if (unicode.lower(c.cp) != c.cp) return true;
        i += c.len;
    }
    return false;
}

/// Where `query` next appears at or after `from`.
fn find(text: []const u8, query: []const u8, from: usize, exact: bool) ?usize {
    if (exact) return std.mem.indexOfPos(u8, text, from, query);
    var i = from;
    while (i + query.len <= text.len) : (i += unicode.codepointAt(text, i).len) {
        if (unicode.startsWithFold(text[i..], query)) return i;
    }
    return null;
}

/// Where `query` first appears in `text`, or null.
pub fn findMatch(text: []const u8, query: []const u8) ?Match {
    if (query.len == 0) return null;
    const start = find(text, query, 0, caseMatters(query)) orelse return null;
    return .{ .start = start, .end = start + query.len };
}

/// `text` as spans, every appearance of `query` styled as `match` over `base`.
/// The caller owns the line; its text is borrowed from `text`.
pub fn highlightMatches(
    allocator: Allocator,
    text: []const u8,
    query: []const u8,
    match: Style,
    base: Style,
) !richtext.Line {
    var out: std.ArrayList(richtext.Span) = .empty;
    errdefer out.deinit(allocator);
    const exact = caseMatters(query);
    var at: usize = 0;
    while (query.len > 0) {
        const found = find(text, query, at, exact) orelse break;
        if (found > at) try out.append(allocator, .{ .text = text[at..found], .style = base });
        at = found + query.len;
        try out.append(allocator, .{ .text = text[found..at], .style = match.merged(base) });
    }
    if (at < text.len) try out.append(allocator, .{ .text = text[at..], .style = base });
    return out.toOwnedSlice(allocator);
}

pub const FuzzyMatch = struct {
    score: i64,
    /// Byte offset of each matched letter. The caller owns it.
    indices: []usize,
};

const Letter = struct { byte: usize, cp: u32, low: u32 };

fn letters(allocator: Allocator, text: []const u8, spaces: bool) ![]Letter {
    var out: std.ArrayList(Letter) = .empty;
    errdefer out.deinit(allocator);
    var i: usize = 0;
    while (i < text.len) {
        const c = unicode.codepointAt(text, i);
        if (spaces or !unicode.isJsSpace(c.cp)) {
            try out.append(allocator, .{ .byte = i, .cp = c.cp, .low = unicode.lower(c.cp) });
        }
        i += c.len;
    }
    return out.toOwnedSlice(allocator);
}

fn isBoundary(cp: u32) bool {
    return unicode.isJsSpace(cp) or switch (cp) {
        '/', '\\', '.', '_', ':', '-' => true,
        else => false,
    };
}

/// Does `text` contain the letters of `query` in order? Higher scores are
/// better: runs of letters, and letters that start a word, are what people type.
pub fn fuzzyMatch(allocator: Allocator, text: []const u8, query: []const u8) !?FuzzyMatch {
    const q = try letters(allocator, query, false);
    defer allocator.free(q);
    if (q.len == 0) return .{ .score = 0, .indices = &.{} };
    const t = try letters(allocator, text, true);
    defer allocator.free(t);

    const at = try allocator.alloc(usize, q.len);
    defer allocator.free(at);
    const best = try allocator.alloc(usize, q.len);
    errdefer allocator.free(best);
    var best_score: ?i64 = null;

    // Every place the first letter appears is a possible start, and the best
    // match often is not the first: "main" in "src/mail/main.ts".
    starts: for (t, 0..) |first, start| {
        if (first.low != q[0].low) continue;
        at[0] = start;
        for (q[1..], 1..) |letter, i| {
            at[i] = for (t[at[i - 1] + 1 ..], at[i - 1] + 1..) |candidate, k| {
                if (candidate.low == letter.low) break k;
            } else break :starts;
        }
        var score: i64 = 0;
        for (at, 0..) |k, i| {
            if (i > 0 and at[i - 1] + 1 == k) score += 8;
            const capital = t[k].cp != t[k].low and k > 0 and t[k - 1].cp == t[k - 1].low;
            if (k == 0 or isBoundary(t[k - 1].cp) or capital) score += 6;
            score += 1;
        }
        score -= @intCast((at[at.len - 1] - at[0]) / 4 + unicode.utf16Length(text) / 32);
        if (best_score == null or score > best_score.?) {
            best_score = score;
            @memcpy(best, at);
        }
    }
    const score = best_score orelse {
        allocator.free(best);
        return null;
    };
    for (best) |*k| k.* = t[k.*].byte;
    return .{ .score = score, .indices = best };
}

/// The strings that match, best first. Equal scores keep the order they came in.
pub fn fuzzyFilter(allocator: Allocator, items: []const []const u8, query: []const u8) ![][]const u8 {
    return fuzzyFilterBy([]const u8, allocator, items, query, struct {
        fn text(item: []const u8) []const u8 {
            return item;
        }
    }.text);
}

/// `fuzzyFilter` over anything with a text to match. The caller owns the slice.
pub fn fuzzyFilterBy(
    comptime T: type,
    allocator: Allocator,
    items: []const T,
    query: []const u8,
    comptime text: fn (T) []const u8,
) ![]T {
    const Scored = struct {
        item: T,
        score: i64,
        fn better(_: void, a: @This(), b: @This()) bool {
            return a.score > b.score;
        }
    };
    var found: std.ArrayList(Scored) = .empty;
    defer found.deinit(allocator);
    for (items) |item| {
        const match = try fuzzyMatch(allocator, text(item), query) orelse continue;
        allocator.free(match.indices);
        try found.append(allocator, .{ .item = item, .score = match.score });
    }
    std.mem.sort(Scored, found.items, {}, Scored.better);
    const out = try allocator.alloc(T, found.items.len);
    for (out, found.items) |*slot, scored| slot.* = scored.item;
    return out;
}

/// The lines that contain a query, found a slice at a time so a million of them
/// never drops a frame. Call `update` every frame: it goes back over nothing it
/// has already read unless the query changes, and lines may be added at the end.
pub const LineFilter = struct {
    allocator: Allocator,
    found: std.ArrayList(usize) = .empty,
    query: std.ArrayList(u8) = .empty,
    scanned: usize = 0,
    total: usize = 0,

    pub const default_budget = 50_000;

    pub fn init(allocator: Allocator) LineFilter {
        return .{ .allocator = allocator };
    }

    pub fn deinit(self: *LineFilter) void {
        self.found.deinit(self.allocator);
        self.query.deinit(self.allocator);
        self.* = undefined;
    }

    /// Read up to `budget` more lines. Returns true once it has read them all.
    pub fn update(self: *LineFilter, lines: []const []const u8, query: []const u8, budget: usize) !bool {
        const old = self.query.items;
        if (!std.mem.eql(u8, query, old) or lines.len < self.scanned) {
            // One more letter can only remove lines, so only the ones that
            // matched need reading again: this is what makes typing instant.
            const narrowing = old.len > 0 and std.mem.startsWith(u8, query, old) and
                lines.len >= self.scanned and caseMatters(query) == caseMatters(old);
            if (narrowing) {
                var kept: usize = 0;
                for (self.found.items) |i| {
                    if (findMatch(lines[i], query) == null) continue;
                    self.found.items[kept] = i;
                    kept += 1;
                }
                self.found.shrinkRetainingCapacity(kept);
            } else {
                self.found.clearRetainingCapacity();
                self.scanned = 0;
            }
            // Copied first: `query` may be a longer view of the same buffer.
            const copy = try self.allocator.dupe(u8, query);
            defer self.allocator.free(copy);
            self.query.clearRetainingCapacity();
            try self.query.appendSlice(self.allocator, copy);
        }
        self.total = lines.len;
        if (query.len == 0) return true;
        const end = @min(lines.len, self.scanned +| @max(1, budget));
        while (self.scanned < end) : (self.scanned += 1) {
            if (findMatch(lines[self.scanned], self.query.items) != null) {
                try self.found.append(self.allocator, self.scanned);
            }
        }
        return self.done();
    }

    pub fn done(self: LineFilter) bool {
        return self.query.items.len == 0 or self.scanned >= self.total;
    }

    /// How many lines match so far. All of them, for an empty query.
    pub fn count(self: LineFilter) usize {
        return if (self.query.items.len == 0) self.total else self.found.items.len;
    }

    /// The line number of match `i`.
    pub fn at(self: LineFilter, i: usize) usize {
        return if (self.query.items.len == 0) i else self.found.items[i];
    }
};
