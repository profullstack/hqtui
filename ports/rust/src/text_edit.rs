//! One-line text editing: the state is the value plus a caret, a byte offset
//! that always sits on a grapheme boundary, so an emoji, a flag or a ZWJ family
//! moves and deletes as one character.
//!
//! Readline keys: ←/→ by character, Ctrl/Alt+←/→ (or Alt+B/F) by word,
//! Home/Ctrl+A, End/Ctrl+E, Backspace, Delete/Ctrl+D, Ctrl+W (word back),
//! Ctrl+U (to start), Ctrl+K (to end).

use crate::input::KeyEvent;
use crate::unicode::{cluster_spans, is_space, is_unsafe_codepoint};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TextEditState {
    pub value: String,
    /// Caret, as a byte offset into `value`.
    pub cursor: usize,
}

impl TextEditState {
    /// The caret at the end.
    pub fn new(value: impl Into<String>) -> TextEditState {
        let value = value.into();
        TextEditState { cursor: value.len(), value }
    }
}

/// Grapheme boundaries of a string, 0 and its length included.
fn boundaries(value: &str) -> Vec<usize> {
    let mut out = vec![0];
    for (start, end, cell) in cluster_spans(value) {
        // A mark with no column of its own belongs to what is before it.
        let steers = value[start..].chars().next().is_some_and(|c| is_unsafe_codepoint(c as u32));
        if cell.is_none() && !steers && out.len() > 1 {
            out.pop();
        }
        out.push(end);
    }
    out
}

fn clamp_cursor(value: &str, cursor: usize) -> usize {
    boundaries(value).into_iter().rev().find(|stop| *stop <= cursor).unwrap_or(0)
}

fn prev_stop(value: &str, cursor: usize) -> usize {
    boundaries(value).into_iter().rev().find(|stop| *stop < cursor).unwrap_or(0)
}

fn next_stop(value: &str, cursor: usize) -> usize {
    boundaries(value).into_iter().find(|stop| *stop > cursor).unwrap_or(value.len())
}

fn word_left(value: &str, cursor: usize) -> usize {
    let words = value[..cursor].trim_end_matches(is_space);
    clamp_cursor(value, words.trim_end_matches(|c| !is_space(c)).len())
}

fn word_right(value: &str, cursor: usize) -> usize {
    let rest = value[cursor..].trim_start_matches(is_space);
    value.len() - rest.trim_start_matches(|c| !is_space(c)).len()
}

/// Insert text at the caret (typing, a paste, a picked emoji). Newlines become
/// spaces.
pub fn insert_text(state: &TextEditState, text: &str) -> TextEditState {
    let clean: String = text
        .replace("\r\n", " ")
        .replace(['\r', '\n'], " ")
        .chars()
        .filter(|c| *c == '\t' || !c.is_ascii_control())
        .collect();
    let cursor = clamp_cursor(&state.value, state.cursor);
    let mut value = state.value.clone();
    value.insert_str(cursor, &clean);
    TextEditState { value, cursor: cursor + clean.len() }
}

/// Apply one key. `None` when the key is not an editing key (Enter, Escape,
/// Tab, arrows up and down), so the caller can use it.
pub fn edit_text(state: &TextEditState, event: &KeyEvent) -> Option<TextEditState> {
    let value = state.value.as_str();
    let cursor = clamp_cursor(value, state.cursor);
    let state = TextEditState { value: value.into(), cursor };
    let at = |cursor: usize| Some(TextEditState { value: value.into(), cursor });
    let cut = |from: usize, to: usize| {
        Some(TextEditState { value: format!("{}{}", &value[..from], &value[to..]), cursor: from })
    };
    match event.key.as_str() {
        "left" => return at(prev_stop(value, cursor)),
        "right" => return at(next_stop(value, cursor)),
        "ctrl+left" | "alt+left" | "alt+b" => return at(word_left(value, cursor)),
        "ctrl+right" | "alt+right" | "alt+f" => return at(word_right(value, cursor)),
        "home" | "ctrl+a" => return at(0),
        "end" | "ctrl+e" => return at(value.len()),
        "backspace" | "ctrl+h" => return cut(prev_stop(value, cursor), cursor),
        "delete" | "ctrl+d" => return cut(cursor, next_stop(value, cursor)),
        "ctrl+w" | "alt+backspace" => return cut(word_left(value, cursor), cursor),
        "ctrl+u" => return cut(0, cursor),
        "ctrl+k" => return cut(cursor, value.len()),
        _ => {}
    }
    if event.ctrl || event.alt {
        return None;
    }
    if event.name == "space" {
        return Some(insert_text(&state, " "));
    }
    let typed = event.char.as_deref()?;
    if typed.is_empty() || typed.chars().any(|c| c.is_ascii_control()) {
        return None;
    }
    Some(insert_text(&state, typed))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(state: TextEditState, key: &str) -> TextEditState {
        let event = KeyEvent {
            name: key.into(),
            ctrl: false,
            alt: false,
            shift: false,
            char: None,
            key: key.into(),
            raw: String::new(),
        };
        edit_text(&state, &event).unwrap()
    }

    #[test]
    fn a_family_deletes_as_one_character() {
        let state = TextEditState::new("a👨‍👩‍👧🇯🇵e\u{301}");
        let state = press(state, "backspace");
        assert_eq!(state.value, "a👨‍👩‍👧🇯🇵");
        let state = press(press(state, "left"), "left");
        assert_eq!(state.cursor, 1);
        assert_eq!(press(state, "delete").value, "a🇯🇵");
    }

    #[test]
    fn a_caret_inside_a_character_is_moved_to_its_start() {
        let state = TextEditState { value: "日本".into(), cursor: 4 };
        assert_eq!(insert_text(&state, "x").value, "日x本");
    }

    #[test]
    fn words() {
        let state = TextEditState::new("one two  ");
        assert_eq!(press(state.clone(), "alt+b").cursor, 4);
        assert_eq!(press(state, "ctrl+w").value, "one ");
    }
}
