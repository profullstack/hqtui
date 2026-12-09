//! The controls a form needs beyond a button and a text field: a slider, a list
//! of choices, a text area, and anything that scrolls.
//!
//! Each is a drawing plus a pure function from a key to a new state: the app
//! owns the state.

use crate::buffer::{Attrs, Style};
use crate::color::Color;
use crate::input::KeyEvent;
use crate::richtext::{fit_spans, SpanLine};
use crate::surface::{Surface, TextOptions};
use crate::text_edit::{edit_text, insert_text, TextEditState};
use crate::theme::elevate;
use crate::unicode::{cluster_spans, fit, is_space, string_width, truncate, Align};
use crate::widgets::scrollbar::draw_scrollbar;
use crate::widgets::table::resolve_offset;

// ------------------------------------------------------------------- slider

/// Where a slider can rest. 0 to 100 by 1, unless you say.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SliderRange {
    pub min: f64,
    pub max: f64,
    pub step: f64,
}

impl Default for SliderRange {
    fn default() -> SliderRange {
        SliderRange { min: 0.0, max: 100.0, step: 1.0 }
    }
}

impl SliderRange {
    pub fn new(min: f64, max: f64, step: f64) -> SliderRange {
        SliderRange { min, max, step }
    }

    fn normal(&self) -> SliderRange {
        SliderRange {
            min: self.min,
            max: self.max.max(self.min),
            step: if self.step > 0.0 { self.step } else { 1.0 },
        }
    }

    /// The nearest value a slider can rest on.
    pub fn snap(&self, value: f64) -> f64 {
        let SliderRange { min, max, step } = self.normal();
        let snapped = min + ((value - min) / step + 0.5).floor() * step;
        // Tenths added up one at a time drift, and 0.30000000000000004 is not a
        // label.
        let snapped = format!("{snapped:.10}").parse().unwrap_or(snapped);
        snapped.min(max).max(min)
    }
}

#[derive(Clone, Debug, Default)]
pub struct SliderOptions {
    pub value: f64,
    pub range: SliderRange,
    pub label: Option<String>,
    pub focused: bool,
    pub disabled: bool,
    pub color: Option<Color>,
    /// The number at the end. Default the value itself; return an empty string
    /// to hide it.
    pub format: Option<fn(f64) -> String>,
}

impl SliderOptions {
    pub fn new(value: f64) -> SliderOptions {
        SliderOptions { value, ..Default::default() }
    }

    pub fn label(mut self, label: impl Into<String>) -> SliderOptions {
        self.label = Some(label.into());
        self
    }

    pub fn range(mut self, min: f64, max: f64, step: f64) -> SliderOptions {
        self.range = SliderRange { min, max, step };
        self
    }

    pub fn format(mut self, format: fn(f64) -> String) -> SliderOptions {
        self.format = Some(format);
        self
    }
}

/// Arrows by a step, PageUp/PageDown by ten, Home and End to the ends.
pub fn slider_key(value: f64, event: &KeyEvent, range: &SliderRange) -> Option<f64> {
    let SliderRange { min, max, step } = range.normal();
    Some(match event.key.as_str() {
        "left" | "down" => range.snap(value - step),
        "right" | "up" => range.snap(value + step),
        "pagedown" => range.snap(value - step * 10.0),
        "pageup" => range.snap(value + step * 10.0),
        "home" => min,
        "end" => max,
        _ => return None,
    })
}

/// Where the track starts, how long it is, and the number after it.
fn slider_track(width: usize, options: &SliderOptions) -> (usize, usize, String) {
    let SliderRange { min, max, .. } = options.range.normal();
    // Adding zero turns -0 into 0.
    let format = options.format.unwrap_or(|v| (v + 0.0).to_string());
    let label = options.label.as_deref().filter(|l| !l.is_empty());
    let x = label.map_or(0, |l| string_width(l) + 1).min(width);
    // Wide enough for either end, so the track does not change size as it moves.
    let room = string_width(&format(min)).max(string_width(&format(max)));
    if room == 0 {
        return (x, width - x, String::new());
    }
    (x, (width - x).saturating_sub(room + 1), fit(&format(options.value), room, Align::Right))
}

/// The value under a column of a slider drawn `width` wide, for clicks and
/// drags.
pub fn slider_value_at(x: isize, width: usize, options: &SliderOptions) -> f64 {
    let (start, length, _) = slider_track(width, options);
    let SliderRange { min, max, .. } = options.range.normal();
    let t = if length > 1 { (x - start as isize) as f64 / (length - 1) as f64 } else { 0.0 };
    options.range.snap(min + t.clamp(0.0, 1.0) * (max - min))
}

/// `label ━━━━━●────── 42`
pub fn draw_slider(surface: &Surface, options: &SliderOptions) {
    if surface.is_empty() {
        return;
    }
    let theme = surface.theme.clone();
    let SliderRange { min, max, .. } = options.range.normal();
    let (start, length, number) = slider_track(surface.width(), options);
    let color = if options.disabled {
        theme.muted
    } else {
        let fallback = if options.focused { theme.border_focused } else { theme.primary };
        options.color.unwrap_or(fallback)
    };
    if let Some(label) = &options.label {
        let fg = if options.focused { theme.foreground } else { theme.muted };
        surface.text(0, 0, label, &TextOptions::new().fg(fg));
    }
    let ratio =
        if max > min { ((options.value - min) / (max - min)).clamp(0.0, 1.0) } else { 0.0 };
    let knob = (ratio * length.saturating_sub(1) as f64 + 0.5).floor() as usize;
    for x in 0..length {
        let glyph = match x.cmp(&knob) {
            std::cmp::Ordering::Less => '━',
            std::cmp::Ordering::Equal => '●',
            std::cmp::Ordering::Greater => '─',
        };
        let bold = x == knob && options.focused;
        let style = Style::new()
            .with_fg(if x <= knob { color } else { theme.border })
            .with_attrs(if bold { Attrs::BOLD } else { Attrs::NONE });
        surface.glyph((start + x) as isize, 0, glyph, &style);
    }
    if !number.is_empty() {
        let fg = if options.disabled { theme.muted } else { theme.foreground };
        let x = (start + length + 1) as isize;
        surface.text(x, 0, &number, &TextOptions::new().fg(fg));
    }
}

// ------------------------------------------------------------------ choices

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Choice {
    pub label: String,
    /// Shown after the label, muted.
    pub hint: Option<String>,
    pub disabled: bool,
}

impl Choice {
    pub fn new(label: impl Into<String>) -> Choice {
        Choice { label: label.into(), ..Default::default() }
    }

    pub fn hint(mut self, hint: impl Into<String>) -> Choice {
        self.hint = Some(hint.into());
        self
    }

    pub fn disabled(mut self) -> Choice {
        self.disabled = true;
        self
    }
}

impl From<&str> for Choice {
    fn from(label: &str) -> Choice {
        Choice::new(label)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ChoiceState {
    /// The highlighted choice.
    pub index: usize,
    /// What is chosen, in the order it was chosen.
    pub chosen: Vec<usize>,
    /// Letters typed so far to jump to a label.
    pub typed: String,
}

#[derive(Clone, Debug)]
pub struct ChoicesOptions {
    pub items: Vec<Choice>,
    pub state: ChoiceState,
    /// Any number of them, rather than exactly one.
    pub multiple: bool,
    /// Going past the end comes back at the start. Default true.
    pub wrap: bool,
    pub focused: bool,
    pub color: Option<Color>,
}

impl Default for ChoicesOptions {
    fn default() -> ChoicesOptions {
        ChoicesOptions {
            items: Vec::new(),
            state: ChoiceState::default(),
            multiple: false,
            wrap: true,
            focused: false,
            color: None,
        }
    }
}

impl ChoicesOptions {
    pub fn new<I, C>(items: I, state: ChoiceState) -> ChoicesOptions
    where
        I: IntoIterator<Item = C>,
        C: Into<Choice>,
    {
        let items = items.into_iter().map(Into::into).collect();
        ChoicesOptions { items, state, ..Default::default() }
    }

    /// Checkboxes rather than radio buttons.
    pub fn multiple(mut self) -> ChoicesOptions {
        self.multiple = true;
        self
    }

    fn enabled(&self, index: usize) -> bool {
        self.items.get(index).is_some_and(|item| !item.disabled)
    }

    fn choose(&self, index: usize) -> ChoiceState {
        let mut chosen = vec![index];
        if self.multiple {
            chosen = self.state.chosen.clone();
            if chosen.contains(&index) {
                chosen.retain(|i| *i != index);
            } else {
                chosen.push(index);
            }
        }
        ChoiceState { index, chosen, typed: String::new() }
    }

    /// Highlight a choice, which for radio buttons chooses it too.
    fn go(&self, index: usize) -> ChoiceState {
        if self.multiple {
            ChoiceState { index, chosen: self.state.chosen.clone(), typed: String::new() }
        } else {
            self.choose(index)
        }
    }

    fn step(&self, from: isize, by: isize) -> ChoiceState {
        let count = self.items.len() as isize;
        let mut index = from;
        for _ in 0..count {
            index += by;
            if self.wrap {
                index = index.rem_euclid(count);
            }
            if index < 0 || index >= count {
                break;
            }
            if self.enabled(index as usize) {
                return self.go(index as usize);
            }
        }
        ChoiceState { typed: String::new(), ..self.state.clone() }
    }
}

/// Apply one key, and return the new state. Radio buttons choose as the arrows
/// move, as they do everywhere; checkboxes wait for Space. Letters jump to the
/// label they start. `None` when the key is not one of those.
pub fn choice_key(options: &ChoicesOptions, event: &KeyEvent) -> Option<ChoiceState> {
    let state = &options.state;
    let count = options.items.len();
    match event.key.as_str() {
        "up" => return Some(options.step(state.index as isize, -1)),
        "down" => return Some(options.step(state.index as isize, 1)),
        "home" => return Some(options.step(-1, 1)),
        "end" => return Some(options.step(count as isize, -1)),
        "space" => return Some(choice_click(options, state.index)),
        "ctrl+a" if options.multiple => {
            let all: Vec<usize> = (0..count).filter(|i| options.enabled(*i)).collect();
            let chosen = if state.chosen.len() == all.len() { Vec::new() } else { all };
            return Some(ChoiceState { chosen, ..state.clone() });
        }
        _ => {}
    }
    let typed = event.char.as_deref().filter(|c| !c.is_empty() && !event.ctrl && !event.alt)?;
    // "d" then "e" looks for "de"; if nothing starts that way, "e" starts over.
    for typed in [format!("{}{typed}", state.typed), typed.to_string()] {
        let wanted = typed.to_lowercase();
        let from = state.index + usize::from(typed.chars().count() <= 1);
        let found = (0..count).map(|i| (from + i) % count).find(|i| {
            options.enabled(*i) && options.items[*i].label.to_lowercase().starts_with(&wanted)
        });
        if let Some(index) = found {
            return Some(ChoiceState { typed, ..options.go(index) });
        }
    }
    Some(ChoiceState { typed: String::new(), ..state.clone() })
}

/// A click on choice `index`.
pub fn choice_click(options: &ChoicesOptions, index: usize) -> ChoiceState {
    if options.enabled(index) {
        options.choose(index)
    } else {
        options.state.clone()
    }
}

/// Which choice is on the first row, so a click can be turned back into one.
pub fn choices_offset(height: usize, options: &ChoicesOptions) -> usize {
    resolve_offset(Some(0), Some(options.state.index), height, options.items.len(), true)
}

/// Radio buttons, or checkboxes when `multiple`.
pub fn draw_choices(surface: &Surface, options: &ChoicesOptions) {
    if surface.is_empty() {
        return;
    }
    let theme = surface.theme.clone();
    let width = surface.width();
    let offset = choices_offset(surface.height(), options);
    for (row, (index, item)) in
        options.items.iter().enumerate().skip(offset).take(surface.height()).enumerate()
    {
        let y = row as isize;
        let chosen = options.state.chosen.contains(&index);
        let current = options.focused && options.state.index == index;
        let bg = current.then_some(theme.selection);
        if let Some(bg) = bg {
            surface.fill_rect(0, y, width, 1, &Style::new().with_bg(bg), 32);
        }
        let glyph = match (options.multiple, chosen) {
            (true, true) => "[✓]",
            (true, false) => "[ ]",
            (false, true) => "(●)",
            (false, false) => "( )",
        };
        let mark = if item.disabled {
            theme.border
        } else if chosen {
            options.color.unwrap_or(theme.success)
        } else {
            theme.muted
        };
        surface.text(0, y, glyph, &TextOptions { fg: Some(mark), bg, ..Default::default() });
        let fg = if item.disabled {
            theme.border
        } else if current {
            theme.selection_text
        } else {
            theme.foreground
        };
        let x = 4 + surface.text(
            4,
            y,
            &truncate(&item.label, width.saturating_sub(4)),
            &TextOptions {
                fg: Some(fg),
                bg,
                attrs: Some(if current { Attrs::BOLD } else { Attrs::NONE }),
                ..Default::default()
            },
        );
        if let Some(hint) = &item.hint {
            surface.text(
                x as isize + 2,
                y,
                &truncate(hint, width.saturating_sub(x + 2)),
                &TextOptions { fg: Some(theme.muted), bg, ..Default::default() },
            );
        }
    }
}

// ---------------------------------------------------------------- text area

/// The value as rows of at most `width` columns, broken after spaces. Each is
/// the range of bytes it shows.
pub fn text_area_rows(value: &str, width: usize) -> Vec<std::ops::Range<usize>> {
    let mut rows = Vec::new();
    let mut line_start = 0;
    for line in value.split('\n') {
        let mut start = 0;
        let mut columns = 0;
        let mut break_at = 0;
        for (at, end, cell) in cluster_spans(line) {
            let w = cell.map_or(0, |g| g.width);
            if w > 0 && columns + w > width && at > start {
                let cut = if break_at > start { break_at } else { at };
                rows.push(line_start + start..line_start + cut);
                start = cut;
                columns = string_width(&line[cut..at]);
            }
            columns += w;
            if line[at..end].contains(is_space) {
                break_at = end;
            }
        }
        rows.push(line_start + start..line_start + line.len());
        line_start += line.len() + 1;
    }
    rows
}

/// The last row that starts at or before the caret: at a soft wrap it belongs
/// to the start of the next row, where the next letter will go.
fn row_of(rows: &[std::ops::Range<usize>], cursor: usize) -> usize {
    rows.iter().rposition(|row| row.start <= cursor).unwrap_or(0)
}

fn caret_in(value: &str, cursor: usize) -> usize {
    let mut at = cursor.min(value.len());
    while !value.is_char_boundary(at) {
        at -= 1;
    }
    at
}

fn cut(value: &str, from: usize, to: usize) -> TextEditState {
    TextEditState { value: format!("{}{}", &value[..from], &value[to..]), cursor: from }
}

/// Type or paste several lines.
pub fn insert_lines(state: &TextEditState, text: &str) -> TextEditState {
    let mut out = state.clone();
    out.cursor = caret_in(&out.value, out.cursor);
    for (i, line) in text.replace("\r\n", "\n").split(['\n', '\r']).enumerate() {
        if i > 0 {
            out.value.insert(out.cursor, '\n');
            out.cursor += 1;
        }
        out = insert_text(&out, line);
    }
    out
}

/// Apply one key to a text area `width` columns wide. Everything a text field
/// understands works on the line the caret is on; Enter starts a new one, and
/// up and down move by what is on the screen rather than by what was typed.
/// `None` when the key is not an editing key.
pub fn edit_text_area(
    state: &TextEditState,
    event: &KeyEvent,
    width: usize,
) -> Option<TextEditState> {
    let value = state.value.as_str();
    let cursor = caret_in(value, state.cursor);
    let at = |cursor: usize| Some(TextEditState { value: value.into(), cursor });
    let key = event.key.as_str();
    match key {
        "enter" => {
            return Some(insert_lines(&TextEditState { value: value.into(), cursor }, "\n"));
        }
        "ctrl+home" => return at(0),
        "ctrl+end" => return at(value.len()),
        "up" | "down" | "pageup" | "pagedown" => return at(move_rows(value, cursor, key, width)),
        _ => {}
    }
    let start = value[..cursor].rfind('\n').map_or(0, |i| i + 1);
    let end = value[cursor..].find('\n').map_or(value.len(), |i| cursor + i);
    if cursor == start && start > 0 {
        match key {
            "left" => return at(cursor - 1),
            "backspace" | "ctrl+h" => return Some(cut(value, cursor - 1, cursor)),
            _ => {}
        }
    }
    if cursor == end && end < value.len() {
        match key {
            "right" => return at(cursor + 1),
            "delete" | "ctrl+d" | "ctrl+k" => return Some(cut(value, cursor, cursor + 1)),
            _ => {}
        }
    }
    let line = TextEditState { value: value[start..end].into(), cursor: cursor - start };
    let line = edit_text(&line, event)?;
    Some(TextEditState {
        value: format!("{}{}{}", &value[..start], line.value, &value[end..]),
        cursor: start + line.cursor,
    })
}

/// Where the caret goes, up or down.
fn move_rows(value: &str, cursor: usize, key: &str, width: usize) -> usize {
    let rows = text_area_rows(value, width);
    let from = row_of(&rows, cursor);
    let by: isize = match key {
        "up" => -1,
        "down" => 1,
        "pageup" => -10,
        _ => 10,
    };
    let to = from.saturating_add_signed(by).min(rows.len() - 1);
    if to == from {
        return if by < 0 { 0 } else { value.len() };
    }
    let column = string_width(&value[rows[from].start..cursor]);
    let row = rows[to].clone();
    let mut columns = 0;
    let mut index = row.start;
    for (_, end, cell) in cluster_spans(&value[row.clone()]) {
        columns += cell.map_or(0, |g| g.width);
        if columns > column {
            break;
        }
        index = row.start + end;
    }
    // The end of a wrapped row is the start of the next, so stop one short.
    let wrapped = rows.get(to + 1).is_some_and(|next| next.start == row.end);
    if index == row.end && wrapped {
        let last = cluster_spans(&value[row.clone()]).filter(|(_, _, cell)| cell.is_some()).last();
        index = row.start + last.map_or(0, |(start, _, _)| start);
    }
    index
}

#[derive(Clone, Debug, Default)]
pub struct TextAreaOptions {
    pub value: String,
    /// Caret, as a byte offset; defaults to the end.
    pub cursor: Option<usize>,
    pub placeholder: Option<String>,
    pub focused: bool,
    pub color: Option<Color>,
}

impl TextAreaOptions {
    pub fn new(value: impl Into<String>) -> TextAreaOptions {
        TextAreaOptions { value: value.into(), ..Default::default() }
    }
}

impl From<&TextEditState> for TextAreaOptions {
    fn from(state: &TextEditState) -> TextAreaOptions {
        TextAreaOptions { cursor: Some(state.cursor), ..TextAreaOptions::new(&state.value) }
    }
}

/// Columns of text in a text area drawn `width` wide, which is what
/// [`edit_text_area`] wants.
pub fn text_area_width(width: usize) -> usize {
    // A column of padding each side, and the scrollbar.
    width.saturating_sub(3).max(1)
}

pub fn draw_text_area(surface: &Surface, options: &TextAreaOptions) {
    if surface.is_empty() {
        return;
    }
    let theme = surface.theme.clone();
    let height = surface.height();
    let bg = elevate(&theme, if options.focused { 0.1 } else { 0.05 });
    surface.fill(&Style::new().with_bg(bg));
    let width = text_area_width(surface.width());
    let value = options.value.as_str();
    let cursor = caret_in(value, options.cursor.unwrap_or(value.len()));
    let rows = text_area_rows(value, width);
    let caret = row_of(&rows, cursor);
    let offset = resolve_offset(Some(0), Some(caret), height, rows.len(), true);
    if let Some(placeholder) = options.placeholder.as_ref().filter(|_| value.is_empty()) {
        let style = TextOptions::new().fg(theme.muted).bg(bg);
        surface.text(1, 0, &truncate(placeholder, width), &style);
    }
    for (y, row) in rows.iter().skip(offset).take(height).enumerate() {
        surface.text(
            1,
            y as isize,
            &value[row.clone()],
            &TextOptions {
                ellipsis: Some(false),
                ..TextOptions::new().fg(theme.foreground).bg(bg)
            },
        );
    }
    if rows.len() > height {
        draw_scrollbar(surface, surface.width() as isize - 1, 0, height, rows.len(), offset);
    }
    if options.focused {
        let x = 1 + string_width(&value[rows[caret].start..cursor]);
        let style =
            Style::new().with_bg(options.color.unwrap_or(theme.cursor)).with_fg(theme.background);
        let x = x.min(surface.width() - 1) as isize;
        surface.style_rect(x, (caret - offset) as isize, 1, 1, &style);
    }
}

// ------------------------------------------------------------- scroll area

#[derive(Clone, Debug)]
pub struct ScrollAreaOptions {
    pub lines: Vec<SpanLine>,
    /// The first line shown, or lines back from the end when `stick_to_end`.
    pub offset: usize,
    /// Stay at the newest line as lines are added, the way a chat does.
    pub stick_to_end: bool,
    /// Default true.
    pub scrollbar: bool,
    pub fg: Option<Color>,
}

impl Default for ScrollAreaOptions {
    fn default() -> ScrollAreaOptions {
        ScrollAreaOptions {
            lines: Vec::new(),
            offset: 0,
            stick_to_end: false,
            scrollbar: true,
            fg: None,
        }
    }
}

impl ScrollAreaOptions {
    /// Lines of plain text.
    pub fn text<I, S>(lines: I) -> ScrollAreaOptions
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let lines =
            lines.into_iter().map(|line| vec![crate::richtext::Span::new(line)]).collect();
        ScrollAreaOptions { lines, ..Default::default() }
    }

    pub fn offset(mut self, lines: usize) -> ScrollAreaOptions {
        self.offset = lines;
        self
    }

    pub fn stick_to_end(mut self) -> ScrollAreaOptions {
        self.stick_to_end = true;
        self
    }
}

/// Lines that are already wrapped, and a window onto them. Only what shows is
/// drawn.
pub fn draw_scroll_area(surface: &Surface, options: &ScrollAreaOptions) {
    if surface.is_empty() {
        return;
    }
    let (total, height) = (options.lines.len(), surface.height());
    let most = total.saturating_sub(height);
    let offset = options.offset.min(most);
    let start = if options.stick_to_end { most - offset } else { offset };
    let bar = options.scrollbar && total > height;
    let width = surface.width() - usize::from(bar);
    let style = TextOptions::new().fg(options.fg.unwrap_or(surface.theme.foreground));
    for (y, line) in options.lines.iter().skip(start).take(height).enumerate() {
        surface.spans(0, y as isize, &fit_spans(line, width, Align::Left), &style);
    }
    if bar {
        draw_scrollbar(surface, surface.width() as isize - 1, 0, height, total, start);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_first_line_that_is_blank_can_be_typed_on() {
        let state = TextEditState { value: "\nrest".into(), cursor: 0 };
        let key = KeyEvent {
            name: "x".into(),
            ctrl: false,
            alt: false,
            shift: false,
            char: Some("x".into()),
            key: "x".into(),
            raw: String::new(),
        };
        assert_eq!(edit_text_area(&state, &key, 10).unwrap().value, "x\nrest");
    }

    #[test]
    fn rows_cover_text_with_characters_that_draw_nothing() {
        let value = "a\u{200d}b\u{202e}c\u{7}日本 語";
        for width in 0..6 {
            let rows = text_area_rows(value, width);
            let joined: String = rows.iter().map(|row| &value[row.clone()]).collect();
            assert_eq!(joined, value);
        }
    }
}
