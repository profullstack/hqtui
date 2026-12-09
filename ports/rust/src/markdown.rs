//! Markdown, as lines of styled text.
//!
//! For reading in a terminal rather than for rendering a document: it takes
//! what chat models and READMEs write (headings, emphasis, lists, tasks,
//! quotes, fenced code, tables, rules, links), and a half-arrived message is as
//! valid as a finished one, so a stream can be drawn on every token. HTML is
//! shown as the text it is.

use std::collections::HashSet;

use crate::buffer::{Attrs, Style};
use crate::richtext::{fit_spans, span_width, wrap_spans, Span, SpanLine};
use crate::theme::{elevate, Theme};
use crate::unicode::{cell_text, fit, graphemes, is_space, string_width, Align};

/// Emphasis inside emphasis, or a quote inside a quote, past this many is text.
/// Nobody writes it, and somebody else's input must not run out the stack.
const MAX_DEPTH: usize = 64;

fn styled(base: Style, extra: Style, attrs: Attrs) -> Style {
    let bits = base.attrs.unwrap_or_default() | extra.attrs.unwrap_or_default() | attrs;
    let attrs = if bits.is_empty() { None } else { Some(bits) };
    Style { attrs, ..extra.or(base) }
}

fn fg(color: crate::color::Color) -> Style {
    Style::new().with_fg(color)
}

fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

fn trim_start(text: &str) -> &str {
    text.trim_start_matches(is_space)
}

/// How many characters of space a line starts with.
fn indent_of(line: &str) -> usize {
    line.chars().take_while(|c| is_space(*c)).count()
}

// -------------------------------------------------------------------- inline

const MARKS: [(&str, Attrs); 6] = [
    ("***", Attrs::from_bits(Attrs::BOLD.bits() | Attrs::ITALIC.bits())),
    ("**", Attrs::BOLD),
    ("__", Attrs::BOLD),
    ("~~", Attrs::STRIKE),
    ("*", Attrs::ITALIC),
    ("_", Attrs::ITALIC),
];

fn is_word(byte: Option<&u8>) -> bool {
    byte.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

/// Looks ahead in one piece of text, remembering what it found: a thousand
/// marks that all look for the same missing partner must not each read to the
/// end.
struct Ahead<'t> {
    text: &'t str,
    /// For each mark, the last `(from, found)`.
    marks: [Option<(usize, Option<usize>)>; MARKS.len()],
    /// Lengths of backtick run known to have no partner.
    ticks: HashSet<usize>,
    bracket: Option<(usize, Option<usize>)>,
    target: Option<(usize, Option<(usize, usize, usize)>)>,
}

impl<'t> Ahead<'t> {
    fn new(text: &'t str) -> Ahead<'t> {
        Ahead {
            text,
            marks: [None; MARKS.len()],
            ticks: HashSet::new(),
            bracket: None,
            target: None,
        }
    }

    /// Where an emphasis mark closes, after `from`: after a letter, and not
    /// inside a longer mark.
    fn mark(&mut self, which: usize, from: usize) -> Option<usize> {
        match self.marks[which] {
            Some((_, None)) => return None,
            Some((_, Some(at))) if at > from => return Some(at),
            _ => {}
        }
        let mark = MARKS[which].0;
        let bytes = self.text.as_bytes();
        let closes = |at: usize| {
            let before = self.text[..at].chars().next_back();
            let Some(before) = before.filter(|c| !is_space(*c) && *c != '\\') else { return false };
            let one = mark.len() == 1;
            let longer = before == mark.as_bytes()[0] as char
                || bytes.get(at + 1) == Some(&mark.as_bytes()[0]);
            !(one && longer) && !(mark.starts_with('_') && is_word(bytes.get(at + mark.len())))
        };
        let found = (from + 1..bytes.len())
            .find(|at| bytes[*at..].starts_with(mark.as_bytes()) && closes(*at));
        self.marks[which] = Some((from, found));
        found
    }

    /// The backticks that close a run of `count` ending at `from`.
    fn code(&mut self, count: usize, from: usize) -> Option<usize> {
        if self.ticks.contains(&count) {
            return None;
        }
        let found = self.text[from..].find(&"`".repeat(count)).map(|i| from + i);
        if found.is_none() {
            self.ticks.insert(count);
        }
        found
    }

    /// A link whose `[` is at `open`: where its label ends, its address, and
    /// the end of it all.
    fn link(&mut self, open: usize) -> Option<(usize, &'t str, usize)> {
        let label_end = match self.bracket {
            Some((from, None)) if from <= open => return None,
            Some((from, Some(at))) if from <= open && at > open => at,
            _ => {
                let found = self.text[open..].find(']').map(|i| open + i);
                self.bracket = Some((open, found));
                found?
            }
        };
        let target = match self.target {
            Some((at, target)) if at == label_end => target,
            _ => {
                let target = self.read_target(label_end + 1);
                self.target = Some((label_end, target));
                target
            }
        };
        let (start, end, after) = target?;
        Some((label_end, &self.text[start..end], after))
    }

    /// `(address "title")`: the address may hold one level of brackets.
    fn read_target(&self, at: usize) -> Option<(usize, usize, usize)> {
        let text = self.text;
        let start = at + text[at..].strip_prefix('(').map(|_| 1)?;
        let run = |from: usize| {
            let stop = |c: char| c == '(' || c == ')' || is_space(c);
            from + text[from..].find(stop).unwrap_or(text.len() - from)
        };
        let mut end = run(start);
        while text[end..].starts_with('(') {
            let inner = run(end + 1);
            if !text[inner..].starts_with(')') {
                return None;
            }
            end = run(inner + 1);
        }
        let mut close = end;
        let rest = trim_start(&text[end..]);
        if rest.len() < text.len() - end {
            let title = rest.strip_prefix('"')?;
            close = text.len() - title.len() + title.find('"')? + 1;
        }
        text[close..].starts_with(')').then_some((start, end, close + 1))
    }
}

/// Emphasis and the rest of what happens inside a line.
pub fn markdown_spans(text: &str, theme: &Theme, base: Style) -> SpanLine {
    inline(text, theme, base, 0)
}

fn inline(text: &str, theme: &Theme, base: Style, depth: usize) -> SpanLine {
    let mut out: SpanLine = Vec::new();
    let mut plain = String::new();
    if depth >= MAX_DEPTH {
        out.push(Span::styled(text, base));
        return out;
    }
    fn flush(out: &mut SpanLine, plain: &mut String, base: Style) {
        if !plain.is_empty() {
            out.push(Span::styled(std::mem::take(plain), base));
        }
    }
    let bytes = text.as_bytes();
    let mut ahead = Ahead::new(text);
    let mut i = 0;
    while let Some(ch) = text[i..].chars().next() {
        if ch == '\\' && bytes.get(i + 1).is_some_and(u8::is_ascii_punctuation) {
            plain.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }
        if ch == '`' {
            let count = bytes[i..].iter().take_while(|b| **b == b'`').count();
            let from = i + count;
            if let Some(close) = ahead.code(count, from) {
                flush(&mut out, &mut plain, base);
                let style = styled(base, fg(theme.accent).with_bg(elevate(theme, 0.08)), Attrs::NONE);
                out.push(Span::styled(&text[from..close], style));
                i = close + count;
                continue;
            }
        }
        let open = if ch == '!' { i + 1 } else { i };
        if bytes.get(open) == Some(&b'[') {
            if let Some((label_end, address, after)) = ahead.link(open) {
                flush(&mut out, &mut plain, base);
                let label = &text[open + 1..label_end];
                let label = if label.is_empty() { address } else { label };
                let style = styled(base, fg(theme.primary), Attrs::UNDERLINE);
                out.extend(inline(label, theme, style, depth + 1));
                // The address has to be readable: a terminal has nowhere to
                // hover.
                if !address.is_empty() && address != label {
                    let style = styled(base, fg(theme.muted), Attrs::NONE);
                    out.push(Span::styled(format!(" ({address})"), style));
                }
                i = after;
                continue;
            }
        }
        if let Some(which) = MARKS.iter().position(|(mark, _)| text[i..].starts_with(mark)) {
            let (mark, attrs) = MARKS[which];
            let from = i + mark.len();
            // snake_case is a name, not emphasis: underscores count only at the
            // edge of a word.
            let in_word = mark.starts_with('_') && i > 0 && is_word(bytes.get(i - 1));
            let spaced = text[from..].chars().next().map_or(true, is_space);
            if !in_word && !spaced {
                if let Some(close) = ahead.mark(which, from) {
                    flush(&mut out, &mut plain, base);
                    let style = styled(base, Style::NONE, attrs);
                    out.extend(inline(&text[from..close], theme, style, depth + 1));
                    i = close + mark.len();
                    continue;
                }
            }
            plain.push_str(mark);
            i = from;
            continue;
        }
        plain.push(ch);
        i += ch.len_utf8();
    }
    flush(&mut out, &mut plain, base);
    out
}

// -------------------------------------------------------------------- blocks

/// An opening fence: its indent, its mark, how many of it, and what follows.
fn fence(line: &str) -> Option<(&str, char, usize, &str)> {
    let rest = trim_start(line);
    let mark = rest.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let info = rest.trim_start_matches(mark);
    let count = rest.len() - info.len();
    let indent = &line[..line.len() - rest.len()];
    (count >= 3 && !info.contains('`')).then(|| (indent, mark, count, trim(info)))
}

fn closes_fence(line: &str, mark: char, count: usize) -> bool {
    let body = trim(line);
    body.len() >= count && body.chars().all(|c| c == mark)
}

fn heading(line: &str) -> Option<(usize, &str)> {
    let rest = line.trim_start_matches('#');
    let level = line.len() - rest.len();
    let body = trim_start(rest);
    if !(1..=6).contains(&level) || body.len() == rest.len() {
        return None;
    }
    Some((level, body.trim_end_matches('#').trim_end_matches(is_space)))
}

fn is_rule(line: &str) -> bool {
    let mut marks = line.chars().filter(|c| !is_space(*c));
    let Some(mark) = marks.next().filter(|c| "-*_".contains(*c)) else { return false };
    let mut count = 1;
    for c in marks {
        if c != mark {
            return false;
        }
        count += 1;
    }
    count >= 3 && indent_of(line) <= 3
}

/// A list item: how far in it is, its marker, and its text.
fn item(line: &str) -> Option<(usize, &str, &str)> {
    let rest = trim_start(line);
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    let marker = match rest.as_bytes().get(digits)? {
        b'-' | b'*' | b'+' if digits == 0 => 1,
        b'.' | b')' if (1..=9).contains(&digits) => digits + 1,
        _ => return None,
    };
    let text = trim_start(&rest[marker..]);
    (text.len() < rest.len() - marker).then(|| (indent_of(line), &rest[..marker], text))
}

fn is_table_rule(line: &str) -> bool {
    let body = trim(line);
    let body = body.strip_prefix('|').unwrap_or(body);
    let body = body.strip_suffix('|').unwrap_or(body);
    body.split('|').all(|cell| {
        let cell = trim(cell);
        let cell = cell.strip_prefix(':').unwrap_or(cell);
        let cell = cell.strip_suffix(':').unwrap_or(cell);
        !cell.is_empty() && cell.bytes().all(|b| b == b'-')
    })
}

fn starts_table(lines: &[&str]) -> bool {
    matches!(lines, [line, rule, ..] if line.contains('|') && is_table_rule(rule))
}

/// What is quoted, when the line is a quote.
fn quoted(line: &str) -> Option<&str> {
    let inner = trim_start(line).strip_prefix('>')?;
    let text = inner.strip_prefix(is_space).unwrap_or(inner);
    (indent_of(line) <= 3).then_some(text)
}

fn task(text: &str) -> Option<(bool, &str)> {
    let rest = text.strip_prefix('[')?;
    let mark = rest.chars().next().filter(|c| " xX".contains(*c))?;
    let rest = rest[1..].strip_prefix(']')?;
    let body = trim_start(rest);
    (body.len() < rest.len()).then_some((mark != ' ', body))
}

/// Does this line carry on the paragraph above it?
fn continues(line: &str) -> bool {
    !trim(line).is_empty()
        && fence(line).is_none()
        && heading(line).is_none()
        && !is_rule(line)
        && item(line).is_none()
        && quoted(line).is_none()
}

fn cells(line: &str) -> Vec<String> {
    let body = trim(line);
    let body = body.strip_prefix('|').unwrap_or(body);
    let body = body.strip_suffix('|').unwrap_or(body);
    let mut out = vec![String::new()];
    let mut chars = body.chars().peekable();
    while let Some(c) = chars.next() {
        let last = out.len() - 1;
        if c == '\\' && chars.peek() == Some(&'|') {
            chars.next();
            out[last].push('|');
        } else if c == '|' {
            out.push(String::new());
        } else {
            out[last].push(c);
        }
    }
    out.iter().map(|cell| trim(cell).to_string()).collect()
}

/// A blank line, unless there is one already or nothing to separate.
fn blank(out: &mut Vec<SpanLine>) {
    if out.last().is_some_and(|line| !line.is_empty()) {
        out.push(Vec::new());
    }
}

/// Wrap `line` behind a prefix, with the lines after the first under its text.
fn put(out: &mut Vec<SpanLine>, line: &[Span], width: usize, first: &[Span], rest: &[Span]) {
    let indent = span_width(first).min(width - 1);
    for (i, wrapped) in wrap_spans(line, (width - indent).max(1)).into_iter().enumerate() {
        let mut whole = if i == 0 { first.to_vec() } else { rest.to_vec() };
        whole.extend(wrapped);
        out.push(whole);
    }
}

/// A Markdown document as lines `width` columns wide or less.
pub fn markdown_lines(source: &str, width: usize, theme: &Theme) -> Vec<SpanLine> {
    if width == 0 {
        return Vec::new();
    }
    let source = source.replace("\r\n", "\n").replace('\r', "\n").replace('\t', "    ");
    let input: Vec<&str> = source.split('\n').collect();
    blocks(&input, width, theme, 0)
}

fn blocks(input: &[&str], width: usize, theme: &Theme, depth: usize) -> Vec<SpanLine> {
    let mut out: Vec<SpanLine> = Vec::new();
    let mut i = 0;
    while i < input.len() {
        let line = input[i];
        i += 1;
        if trim(line).is_empty() {
            blank(&mut out);
            continue;
        }

        if let Some((indent, mark, count, info)) = fence(line) {
            let style = fg(theme.foreground).with_bg(elevate(theme, 0.06));
            blank(&mut out);
            if let Some(language) = info.split(is_space).next().filter(|l| !l.is_empty()) {
                out.push(vec![Span::styled(language, fg(theme.muted))]);
            }
            // No closing fence means it has not arrived yet, so the rest is code.
            while i < input.len() && !closes_fence(input[i], mark, count) {
                let code = input[i].strip_prefix(indent).unwrap_or(input[i]);
                for part in hard_wrap(code, width.saturating_sub(2).max(1)) {
                    let text = fit(&format!(" {part}"), width, Align::Left);
                    out.push(vec![Span::styled(text, style)]);
                }
                i += 1;
            }
            i += 1;
            out.push(Vec::new());
            continue;
        }

        if let Some((level, text)) = heading(line) {
            blank(&mut out);
            let style = match level {
                1 => fg(theme.title).with_attrs(Attrs::BOLD | Attrs::UNDERLINE),
                2 => fg(theme.primary).with_attrs(Attrs::BOLD),
                _ => fg(theme.accent).with_attrs(Attrs::BOLD),
            };
            put(&mut out, &markdown_spans(text, theme, style), width, &[], &[]);
            out.push(Vec::new());
            continue;
        }

        if is_rule(line) {
            blank(&mut out);
            out.push(vec![Span::styled("─".repeat(width), fg(theme.border))]);
            out.push(Vec::new());
            continue;
        }

        if starts_table(&input[i - 1..]) {
            let aligns: Vec<Align> = cells(input[i])
                .iter()
                .map(|c| match (c.starts_with(':'), c.ends_with(':')) {
                    (true, true) => Align::Center,
                    (false, true) => Align::Right,
                    _ => Align::Left,
                })
                .collect();
            let mut rows = vec![cells(line)];
            i += 1;
            while i < input.len() && input[i].contains('|') {
                rows.push(cells(input[i]));
                i += 1;
            }
            blank(&mut out);
            out.extend(table_lines(&rows, &aligns, width, theme));
            out.push(Vec::new());
            continue;
        }

        if quoted(line).is_some() && depth < MAX_DEPTH {
            i -= 1;
            let inner: Vec<&str> = input[i..].iter().map_while(|line| quoted(line)).collect();
            i += inner.len();
            let bar = Span::styled("▌ ", fg(theme.border));
            for line in blocks(&inner, width.saturating_sub(2).max(1), theme, depth + 1) {
                let mut whole = vec![bar.clone()];
                whole.extend(line.into_iter().map(|mut span| {
                    span.style.fg = span.style.fg.or(Some(theme.muted));
                    span
                }));
                out.push(whole);
            }
            out.push(Vec::new());
            continue;
        }

        if let Some((indent, bullet, text)) = item(line) {
            let mut text = text.to_string();
            while input.get(i).is_some_and(|next| continues(next)) {
                text.push(' ');
                text.push_str(trim(input[i]));
                i += 1;
            }
            // Nesting by how far it is indented, which is how people write it.
            let depth = (indent / 2).min(8);
            let (done, marker, body) = match task(&text) {
                Some((done, body)) => (done, (if done { "☑ " } else { "☐ " }).to_string(), body),
                None if bullet.len() > 1 => (false, format!("{bullet} "), text.as_str()),
                None => (false, format!("{} ", ["•", "◦", "▪"][depth % 3]), text.as_str()),
            };
            let style = if done {
                fg(theme.muted).with_attrs(Attrs::STRIKE)
            } else {
                Style::NONE
            };
            let mut first: SpanLine = Vec::new();
            if depth > 0 {
                first.push(Span::new("  ".repeat(depth)));
            }
            let mut rest = first.clone();
            rest.push(Span::new(" ".repeat(string_width(&marker))));
            first.push(Span::styled(marker, fg(if done { theme.success } else { theme.accent })));
            put(&mut out, &markdown_spans(body, theme, style), width, &first, &rest);
            continue;
        }

        let mut text = trim(line).to_string();
        while input.get(i).is_some_and(|next| continues(next)) && !starts_table(&input[i..]) {
            text.push(' ');
            text.push_str(trim(input[i]));
            i += 1;
        }
        put(&mut out, &markdown_spans(&text, theme, Style::NONE), width, &[], &[]);
    }
    trim_blank(out)
}

fn trim_blank(mut lines: Vec<SpanLine>) -> Vec<SpanLine> {
    while lines.last().is_some_and(Vec::is_empty) {
        lines.pop();
    }
    let start = lines.iter().take_while(|line| line.is_empty()).count();
    lines.drain(..start);
    lines
}

/// Code keeps its spaces, so it is cut at the edge rather than at words.
fn hard_wrap(text: &str, width: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut line = String::new();
    let mut columns = 0;
    for g in graphemes(text) {
        if columns + g.width > width && !line.is_empty() {
            out.push(std::mem::take(&mut line));
            columns = 0;
        }
        line.push_str(&cell_text(g.value));
        columns += g.width;
    }
    out.push(line);
    out
}

/// Column widths that fit in `room`, taken a column at a time from whichever is
/// widest.
fn narrow(mut widths: Vec<usize>, room: usize) -> Vec<usize> {
    let sum = |most: usize| widths.iter().map(|w| (*w).min(most)).sum::<usize>();
    if sum(usize::MAX) <= room {
        return widths;
    }
    // The widest a column can be with all of them under it.
    let (mut low, mut high) = (1, widths.iter().copied().max().unwrap_or(1));
    while low < high {
        let middle = (low + high + 1) / 2;
        if sum(middle) <= room {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    // The room left over goes to the last of the ones that were cut.
    let mut spare = room.saturating_sub(sum(low));
    for w in widths.iter_mut().rev().filter(|w| **w > low) {
        *w = low + usize::from(spare > 0);
        spare = spare.saturating_sub(1);
    }
    widths
}

fn table_lines(
    rows: &[Vec<String>],
    aligns: &[Align],
    width: usize,
    theme: &Theme,
) -> Vec<SpanLine> {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    let spans: Vec<Vec<SpanLine>> = rows
        .iter()
        .enumerate()
        .map(|(r, row)| {
            let base = if r == 0 { fg(theme.title).with_attrs(Attrs::BOLD) } else { Style::NONE };
            let cell = |c| row.get(c).map(String::as_str).unwrap_or("");
            (0..columns).map(|c| markdown_spans(cell(c), theme, base)).collect()
        })
        .collect();
    let widest = |c: usize| spans.iter().map(|row| span_width(&row[c])).max().unwrap_or(0).max(1);
    let room = width.saturating_sub(columns * 3 + 1).max(columns);
    let widths = narrow((0..columns).map(widest).collect(), room);

    let edge = |left: &str, middle: &str, right: &str| {
        let runs: Vec<String> = widths.iter().map(|w| "─".repeat(w + 2)).collect();
        vec![Span::styled(format!("{left}{}{right}", runs.join(middle)), fg(theme.border))]
    };
    let bar = Span::styled("│", fg(theme.border));
    let mut out = vec![edge("┌", "┬", "┐")];
    for (r, row) in spans.iter().enumerate() {
        let wrapped: Vec<Vec<SpanLine>> =
            row.iter().zip(&widths).map(|(cell, w)| wrap_spans(cell, *w)).collect();
        let height = wrapped.iter().map(Vec::len).max().unwrap_or(0).max(1);
        for y in 0..height {
            let mut line = vec![bar.clone()];
            for (c, lines) in wrapped.iter().enumerate() {
                let cell = lines.get(y).map(Vec::as_slice).unwrap_or(&[]);
                let align = aligns.get(c).copied().unwrap_or_default();
                line.push(Span::new(" "));
                line.extend(fit_spans(cell, widths[c], align));
                line.push(Span::new(" "));
                line.push(bar.clone());
            }
            out.push(line);
        }
        if r == 0 {
            out.push(edge("├", "┼", "┤"));
        }
    }
    out.push(edge("└", "┴", "┘"));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// None of these may hang, overflow the stack or panic.
    #[test]
    fn hostile_input_is_only_slow_to_read() {
        let theme = crate::theme::dark();
        let many = |piece: &str| piece.repeat(5000);
        for source in [
            many("*"),
            many("*a "),
            many("*a **b "),
            format!("{}x{}", many("*a **b "), many(" b** a*")),
            many("["),
            many("[a]("),
            format!("{}]({}", many("["), many("a")),
            many("`a``b"),
            many("> "),
            many("> a\n>"),
            many("|"),
            format!("{}\n{}", many("a|"), many("-|")),
            many("\\"),
            many("- "),
            many("👨‍👩‍👧*"),
            "a\u{85}b\u{feff}*c\u{2028}* _é_ ~~日~~".to_string(),
        ] {
            for width in [1, 2, 40] {
                markdown_lines(&source, width, &theme);
            }
        }
    }

    #[test]
    fn narrowing_takes_from_the_widest_first() {
        assert_eq!(narrow(vec![3, 9, 9], 15), vec![3, 6, 6]);
        assert_eq!(narrow(vec![3, 9, 9], 14), vec![3, 5, 6]);
        assert_eq!(narrow(vec![4, 4], 99), vec![4, 4]);
        assert_eq!(narrow(vec![4, 4], 1), vec![1, 1]);
    }
}
