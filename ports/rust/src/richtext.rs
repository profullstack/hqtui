//! Styled text: more than one color on a line.
//!
//! A [`Span`] is a run of text with its own style, and a line is a list of
//! them. The measuring and cutting mirrors [`unicode`](crate::unicode) exactly,
//! so a one-span line takes the same columns as the string would.

use crate::buffer::Style;
use crate::unicode::{cell_text, graphemes, is_space, string_width, Align};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Span {
    pub text: String,
    /// What it leaves out comes from wherever it is drawn.
    pub style: Style,
}

/// One line of styled text.
pub type SpanLine = Vec<Span>;

impl Span {
    pub fn new(text: impl Into<String>) -> Span {
        Span::styled(text, Style::NONE)
    }

    pub fn styled(text: impl Into<String>, style: Style) -> Span {
        Span { text: text.into(), style }
    }
}

impl From<&str> for Span {
    fn from(text: &str) -> Span {
        Span::new(text)
    }
}

impl From<String> for Span {
    fn from(text: String) -> Span {
        Span::new(text)
    }
}

/// Display width of a line in terminal columns.
pub fn span_width(line: &[Span]) -> usize {
    line.iter().map(|span| string_width(&span.text)).sum()
}

/// The text of a line, with its styling discarded.
pub fn span_text(line: &[Span]) -> String {
    line.iter().map(|span| span.text.as_str()).collect()
}

/// A line cut to `max` columns, ending in an ellipsis when it did not fit. The
/// ellipsis takes the style of the span it interrupts.
pub fn truncate_spans(line: &[Span], max: usize) -> SpanLine {
    if max == 0 {
        return Vec::new();
    }
    if span_width(line) <= max {
        return line.to_vec();
    }
    let limit = max - 1;
    let mut out: SpanLine = Vec::new();
    let mut w = 0;
    for span in line {
        let mut text = String::new();
        for g in graphemes(&span.text) {
            if w + g.width > limit {
                break;
            }
            text.push_str(&cell_text(g.value));
            w += g.width;
        }
        if !text.is_empty() {
            out.push(Span::styled(text, span.style));
        }
        if w >= limit {
            break;
        }
    }
    let style = out.last().or(line.first()).map(|span| span.style).unwrap_or_default();
    out.push(Span::styled("…", style));
    out
}

/// Pad or truncate a line to exactly `width` columns.
pub fn fit_spans(line: &[Span], width: usize, align: Align) -> SpanLine {
    let mut out = truncate_spans(line, width);
    let pad = width.saturating_sub(span_width(&out));
    let left = match align {
        Align::Left => 0,
        Align::Center => pad / 2,
        Align::Right => pad,
    };
    // Padding carries no style of its own, so it picks up the widget's.
    if left > 0 {
        out.insert(0, Span::new(" ".repeat(left)));
    }
    if pad > left {
        out.push(Span::new(" ".repeat(pad - left)));
    }
    out
}

/// A line's whitespace and non-whitespace runs, each with its style.
fn tokenize(line: &[Span]) -> Vec<(&str, Style, bool)> {
    let mut out = Vec::new();
    for span in line {
        let mut rest = span.text.as_str();
        while let Some(first) = rest.chars().next() {
            let space = is_space(first);
            let end = rest.find(|c| is_space(c) != space).unwrap_or(rest.len());
            out.push((&rest[..end], span.style, space));
            rest = &rest[end..];
        }
    }
    out
}

/// Append to a line, joining runs that share a style.
fn append(line: &mut SpanLine, text: &str, style: Style) {
    match line.last_mut() {
        Some(last) if last.style == style => last.text.push_str(text),
        _ => line.push(Span::styled(text, style)),
    }
}

/// Drop trailing whitespace, the way a soft wrap trims its line end.
fn trim_end(line: &mut SpanLine) {
    while let Some(last) = line.last_mut() {
        let kept = last.text.trim_end_matches(is_space).len();
        last.text.truncate(kept);
        if kept > 0 {
            break;
        }
        line.pop();
    }
}

/// Greedy word wrap at `width` columns, keeping each span's style across the
/// break. A word longer than the line is split where the line ends.
pub fn wrap_spans(line: &[Span], width: usize) -> Vec<SpanLine> {
    if width == 0 {
        return Vec::new();
    }
    let mut lines: Vec<SpanLine> = Vec::new();
    let mut current: SpanLine = Vec::new();
    let mut columns = 0;
    for (text, style, space) in tokenize(line) {
        let w = string_width(text);
        if columns + w > width && columns > 0 {
            trim_end(&mut current);
            lines.push(std::mem::take(&mut current));
            columns = 0;
            // A break swallows the whitespace that caused it.
            if space {
                continue;
            }
        }
        if w > width {
            for g in graphemes(text) {
                // Mid-word, so there is no line end to trim.
                if columns + g.width > width {
                    lines.push(std::mem::take(&mut current));
                    columns = 0;
                }
                append(&mut current, &cell_text(g.value), style);
                columns += g.width;
            }
            continue;
        }
        append(&mut current, text, style);
        columns += w;
    }
    trim_end(&mut current);
    lines.push(current);
    lines
}
