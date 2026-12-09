//! Finding things while somebody types: plain matching, fuzzy matching, and a
//! filter that spreads a million lines over several frames.
//!
//! Positions are byte offsets on character boundaries, so they slice the text
//! they came from.

use std::ops::Range;

use crate::buffer::Style;
use crate::richtext::{Span, SpanLine};
use crate::unicode::is_space;

/// Lowercase without changing length, counted the way the reference counts it
/// (UTF-16). `"İ"` lowercases to two characters, and a position in the lowered
/// text would then point at the wrong letter.
fn fold(text: &str) -> String {
    let lower = text.to_lowercase();
    if text.is_ascii() || lower.encode_utf16().count() == text.encode_utf16().count() {
        return lower;
    }
    text.chars()
        .map(|c| {
            let mut l = c.to_lowercase();
            match (l.next(), l.next()) {
                (Some(one), None) if one.len_utf16() == 1 && c.len_utf16() == 1 => one,
                _ => c,
            }
        })
        .collect()
}

/// Capitals in the query mean the case matters; without any, it does not.
fn case_matters(query: &str) -> bool {
    query != fold(query)
}

/// A byte offset in the folded text as one in the original. Folding keeps the
/// UTF-16 length, but "K" the kelvin sign is three bytes and "k" is one.
fn unfolded(text: &str, folded: &str, at: usize) -> usize {
    let units = folded[..at].encode_utf16().count();
    let mut seen = 0;
    for (i, c) in text.char_indices() {
        if seen >= units {
            return i;
        }
        seen += c.len_utf16();
    }
    text.len()
}

/// Where `query` first appears in `text`. Lowercase queries ignore case.
pub fn find_match(text: &str, query: &str) -> Option<Range<usize>> {
    if query.is_empty() {
        return None;
    }
    if case_matters(query) {
        return text.find(query).map(|start| start..start + query.len());
    }
    if text.is_ascii() {
        // Nearly every line of a log, and worth not allocating for.
        let start = text
            .as_bytes()
            .windows(query.len())
            .position(|w| w.eq_ignore_ascii_case(query.as_bytes()))?;
        return Some(start..start + query.len());
    }
    let folded = fold(text);
    let start = folded.find(query)?;
    Some(unfolded(text, &folded, start)..unfolded(text, &folded, start + query.len()))
}

/// `text` as spans, every appearance of `query` styled as `matched` over `base`.
pub fn highlight_matches(text: &str, query: &str, matched: Style, base: Style) -> SpanLine {
    if text.is_empty() {
        return Vec::new();
    }
    if query.is_empty() {
        return vec![Span::styled(text, base)];
    }
    let exact = case_matters(query);
    let folded = if exact { text.to_string() } else { fold(text) };
    let mut out = Vec::new();
    let mut at = 0;
    for (start, _) in folded.match_indices(query) {
        let end = start + query.len();
        let (start, end) = if exact || text.is_ascii() {
            (start, end)
        } else {
            (unfolded(text, &folded, start), unfolded(text, &folded, end))
        };
        if start > at {
            out.push(Span::styled(&text[at..start], base));
        }
        out.push(Span::styled(&text[start..end], matched.or(base)));
        at = end;
    }
    if at < text.len() {
        out.push(Span::styled(&text[at..], base));
    }
    out
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FuzzyMatch {
    pub score: i64,
    /// Where each matched character is.
    pub indices: Vec<usize>,
}

/// Does `text` contain the letters of `query` in order? Higher scores are
/// better: runs of letters, and letters that start a word, are what people type.
pub fn fuzzy_match(text: &str, query: &str) -> Option<FuzzyMatch> {
    // In UTF-16, as the reference is, or the same text would score differently.
    let q: Vec<u16> =
        fold(query).chars().filter(|c| !is_space(*c)).collect::<String>().encode_utf16().collect();
    if q.is_empty() {
        return Some(FuzzyMatch { score: 0, indices: Vec::new() });
    }
    let t: Vec<u16> = fold(text).encode_utf16().collect();
    let original: Vec<u16> = text.encode_utf16().collect();
    let next = |unit: u16, from: usize| {
        t.get(from..)?.iter().position(|u| *u == unit).map(|i| from + i)
    };
    let boundary = |unit: u16| {
        char::from_u32(unit as u32).is_some_and(|c| is_space(c) || "/\\._:-".contains(c))
    };

    // Every place the first letter appears is a possible start, and the best
    // match often is not the first: "main" in "src/mail/main.ts".
    let mut best: Option<(i64, Vec<usize>)> = None;
    let mut from = next(q[0], 0);
    while let Some(start) = from {
        from = next(q[0], start + 1);
        let mut indices = vec![start];
        for unit in &q[1..] {
            match next(*unit, indices[indices.len() - 1] + 1) {
                Some(at) => indices.push(at),
                None => break,
            }
        }
        // A later start has fewer letters left to find, so it cannot succeed
        // either.
        if indices.len() < q.len() {
            break;
        }
        let mut score = 0i64;
        for (i, &index) in indices.iter().enumerate() {
            if i > 0 && indices[i - 1] + 1 == index {
                score += 8;
            }
            let starts_word = index == 0 || {
                let before = original[index - 1];
                let camel = original[index] != t[index] && before == t[index - 1];
                boundary(before) || camel
            };
            score += if starts_word { 7 } else { 1 };
        }
        score -= ((indices[indices.len() - 1] - indices[0]) / 4 + t.len() / 32) as i64;
        if best.as_ref().map_or(true, |(s, _)| score > *s) {
            best = Some((score, indices));
        }
    }
    let (score, units) = best?;

    // Both halves of a surrogate pair are one character here.
    let starts: Vec<usize> = text
        .char_indices()
        .flat_map(|(i, c)| std::iter::repeat(i).take(c.len_utf16()))
        .collect();
    let mut indices: Vec<usize> = units.into_iter().map(|u| starts[u]).collect();
    indices.dedup();
    Some(FuzzyMatch { score, indices })
}

/// The items that match, best first. Equal scores keep the order they came in.
pub fn fuzzy_filter<'a, T, S: AsRef<str>>(
    items: &'a [T],
    query: &str,
    text: impl Fn(&'a T) -> S,
) -> Vec<&'a T> {
    let mut found: Vec<(i64, &T)> = items
        .iter()
        .filter_map(|item| Some((fuzzy_match(text(item).as_ref(), query)?.score, item)))
        .collect();
    found.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
    found.into_iter().map(|(_, item)| item).collect()
}

/// The lines that contain a query, found a slice at a time so a million of them
/// never drops a frame. Call `update` every frame: it goes back over nothing it
/// has already read unless the query changes, and lines may be added at the end.
#[derive(Clone, Debug, Default)]
pub struct LineFilter {
    found: Vec<usize>,
    query: String,
    scanned_to: usize,
    total: usize,
}

impl LineFilter {
    /// A slice that fits in a frame.
    pub const BUDGET: usize = 50_000;

    pub fn new() -> LineFilter {
        LineFilter::default()
    }

    /// Read up to `budget` more lines. Returns true once it has read them all.
    pub fn update<S: AsRef<str>>(&mut self, lines: &[S], query: &str, budget: usize) -> bool {
        let matches = |i: usize| find_match(lines[i].as_ref(), query).is_some();
        if query != self.query || lines.len() < self.scanned_to {
            let narrowing = query.starts_with(&self.query)
                && !self.query.is_empty()
                && lines.len() >= self.scanned_to
                && case_matters(query) == case_matters(&self.query);
            self.query = query.to_string();
            if narrowing {
                // One more letter can only remove lines, so only the ones that
                // matched need reading again: this is what makes typing feel
                // instant.
                self.found.retain(|i| matches(*i));
            } else {
                self.found.clear();
                self.scanned_to = 0;
            }
        }
        self.total = lines.len();
        if query.is_empty() {
            return true;
        }
        let end = lines.len().min(self.scanned_to.saturating_add(budget.max(1)));
        self.found.extend((self.scanned_to..end).filter(|i| matches(*i)));
        self.scanned_to = end;
        self.done()
    }

    pub fn done(&self) -> bool {
        self.query.is_empty() || self.scanned_to >= self.total
    }

    /// How many lines match so far. All of them, for an empty query.
    pub fn count(&self) -> usize {
        if self.query.is_empty() {
            self.total
        } else {
            self.found.len()
        }
    }

    /// The line number of match `i`.
    pub fn at(&self, i: usize) -> Option<usize> {
        if self.query.is_empty() {
            (i < self.total).then_some(i)
        } else {
            self.found.get(i).copied()
        }
    }
}
