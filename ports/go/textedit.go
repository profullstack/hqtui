package hqtui

import (
	"strings"
	"unicode/utf8"
)

// One-line text editing for a text input.
//
//	var field hqtui.TextEdit
//	app.OnKey(func(e hqtui.InputEvent) {
//		if next, ok := hqtui.EditText(field, e); ok {
//			field = next
//		}
//	})
//	app.OnPaste(func(e hqtui.InputEvent) { field = hqtui.InsertText(field, e.Text) })
//
// Readline keys: ←/→ by character, Ctrl/Alt+←/→ (or Alt+B/F) by word,
// Home/Ctrl+A, End/Ctrl+E, Backspace, Delete/Ctrl+D, Ctrl+W (word back),
// Ctrl+U (to start), Ctrl+K (to end).

// TextEdit is a value plus a caret: a byte offset that always sits on a
// grapheme boundary, so an emoji, a flag or a ZWJ family moves and deletes as
// one character.
type TextEdit struct {
	Value  string
	Cursor int
}

// boundaries are the grapheme boundaries of a string, 0 and its length
// included.
func boundaries(value string) []int {
	out := []int{0}
	eachCluster(value, func(start, end int, g Grapheme) {
		// A mark with no column of its own belongs to what is before it.
		first, _ := utf8.DecodeRuneInString(value[start:])
		if g.Width == 0 && !IsUnsafeCodepoint(first) && len(out) > 1 {
			out = out[:len(out)-1]
		}
		out = append(out, end)
	})
	return out
}

func clampCursor(value string, cursor int) int { return prevStop(value, cursor+1) }

func prevStop(value string, cursor int) int {
	best := 0
	for _, stop := range boundaries(value) {
		if stop < cursor {
			best = stop
		}
	}
	return best
}

func nextStop(value string, cursor int) int {
	for _, stop := range boundaries(value) {
		if stop > cursor {
			return stop
		}
	}
	return len(value)
}

func notSpace(r rune) bool { return !isSpace(r) }

func wordLeft(value string, cursor int) int {
	return clampCursor(value, len(strings.TrimRightFunc(trimEndSpace(value[:cursor]), notSpace)))
}

func wordRight(value string, cursor int) int {
	rest := strings.TrimLeftFunc(value[cursor:], isSpace)
	return len(value) - len(strings.TrimLeftFunc(rest, notSpace))
}

// isC0 is a control character below the printable ones, or DEL.
func isC0(r rune) bool { return r < 0x20 || r == 0x7f }

// InsertText inserts at the caret (typing, a paste, a picked emoji). Newlines
// become spaces.
func InsertText(state TextEdit, text string) TextEdit {
	text = strings.ReplaceAll(text, "\r\n", " ")
	text = strings.Map(func(r rune) rune {
		switch {
		case r == '\r' || r == '\n':
			return ' '
		case isC0(r) && r != '\t':
			return -1
		}
		return r
	}, text)
	at := clampCursor(state.Value, state.Cursor)
	return TextEdit{state.Value[:at] + text + state.Value[at:], at + len(text)}
}

// EditText applies one key. It returns false when the key is not an editing key
// (Enter, Escape, Tab, arrows up and down...) so the caller can use it.
func EditText(state TextEdit, event InputEvent) (TextEdit, bool) {
	value := state.Value
	cursor := clampCursor(value, state.Cursor)
	at := func(to int) (TextEdit, bool) { return TextEdit{value, to}, true }
	cut := func(from, to int) (TextEdit, bool) { return TextEdit{value[:from] + value[to:], from}, true }

	switch event.Key {
	case "left":
		return at(prevStop(value, cursor))
	case "right":
		return at(nextStop(value, cursor))
	case "ctrl+left", "alt+left", "alt+b":
		return at(wordLeft(value, cursor))
	case "ctrl+right", "alt+right", "alt+f":
		return at(wordRight(value, cursor))
	case "home", "ctrl+a":
		return at(0)
	case "end", "ctrl+e":
		return at(len(value))
	case "backspace", "ctrl+h":
		return cut(prevStop(value, cursor), cursor)
	case "delete", "ctrl+d":
		return cut(cursor, nextStop(value, cursor))
	case "ctrl+w", "alt+backspace":
		return cut(wordLeft(value, cursor), cursor)
	case "ctrl+u":
		return cut(0, cursor)
	case "ctrl+k":
		return cut(cursor, len(value))
	}
	if event.Ctrl || event.Alt {
		return state, false
	}
	if event.Name == "space" {
		return InsertText(TextEdit{value, cursor}, " "), true
	}
	if event.Char != "" && strings.IndexFunc(event.Char, isC0) < 0 {
		return InsertText(TextEdit{value, cursor}, event.Char), true
	}
	return state, false
}
