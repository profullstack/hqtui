package hqtui

import (
	"math"
	"slices"
	"strconv"
	"strings"
)

// The controls a form needs beyond a button and a text field: a slider, a list
// of choices, a text area, and anything that scrolls.
//
// Each is a drawing plus a pure function from a key to a new state: the app
// owns the state.

// ------------------------------------------------------------------- slider

// SliderRange is where a slider can rest.
type SliderRange struct {
	Min float64
	// Max is nil for the default, 100.
	Max *float64
	// Step is zero for the default, 1.
	Step float64
}

func (r SliderRange) ends() (lo, hi, step float64) {
	hi, step = 100, 1
	if r.Max != nil {
		hi = *r.Max
	}
	if r.Step > 0 {
		step = r.Step
	}
	return r.Min, math.Max(r.Min, hi), step
}

type SliderOptions struct {
	SliderRange
	Value    float64
	Label    string
	Focused  bool
	Disabled bool
	Color    *Color
	// Format writes the number at the end. Nil writes the value itself; return
	// "" to hide it.
	Format func(value float64) string
}

func (o SliderOptions) format(value float64) string {
	if o.Format != nil {
		return o.Format(value)
	}
	return strconv.FormatFloat(value, 'f', -1, 64)
}

// SliderSnap is the nearest value a slider can rest on.
func SliderSnap(value float64, r SliderRange) float64 {
	lo, hi, step := r.ends()
	snapped := lo + math.Floor((value-lo)/step+0.5)*step
	// Tenths added up one at a time drift, and 0.30000000000000004 is not a
	// label. Adding zero turns a negative one positive.
	tidy, _ := strconv.ParseFloat(strconv.FormatFloat(snapped, 'f', 10, 64), 64)
	return math.Max(lo, math.Min(hi, tidy+0))
}

// SliderKey applies one key: arrows by a step, PageUp and PageDown by ten, Home
// and End to the ends. It returns false for any other.
func SliderKey(value float64, event InputEvent, r SliderRange) (float64, bool) {
	lo, hi, step := r.ends()
	switch event.Key {
	case "left", "down":
		return SliderSnap(value-step, r), true
	case "right", "up":
		return SliderSnap(value+step, r), true
	case "pagedown":
		return SliderSnap(value-step*10, r), true
	case "pageup":
		return SliderSnap(value+step*10, r), true
	case "home":
		return lo, true
	case "end":
		return hi, true
	}
	return value, false
}

// track is where the line starts, how long it is, and the number after it.
func (o SliderOptions) track(width int) (x, length int, text string) {
	lo, hi, _ := o.ends()
	if o.Label != "" {
		x = min(StringWidth(o.Label)+1, width)
	}
	length = width - x
	// Wide enough for either end, so the track does not change size as it
	// moves.
	if room := max(StringWidth(o.format(lo)), StringWidth(o.format(hi))); room > 0 {
		length -= room + 1
		text = Fit(o.format(o.Value), room, AlignRight)
	}
	return x, max(0, length), text
}

// SliderValueAt is the value under a column, for clicks and drags.
func SliderValueAt(x, width int, o SliderOptions) float64 {
	lo, hi, _ := o.ends()
	start, length, _ := o.track(width)
	t := 0.0
	if length > 1 {
		t = clamp01(float64(x-start) / float64(length-1))
	}
	return SliderSnap(lo+t*(hi-lo), o.SliderRange)
}

// DrawSlider draws `label ━━━━━●────── 42`.
func DrawSlider(s Surface, o SliderOptions) {
	if s.IsEmpty() {
		return
	}
	theme := s.Theme
	lo, hi, _ := o.ends()
	start, length, text := o.track(s.Width())
	color, label, number := theme.Primary, theme.Muted, theme.Foreground
	if o.Focused {
		color, label = theme.BorderFocused, theme.Foreground
	}
	if o.Color != nil {
		color = *o.Color
	}
	if o.Disabled {
		color, number = theme.Muted, theme.Muted
	}
	if o.Label != "" {
		s.Text(0, 0, o.Label, TextOptions{Fg: &label})
	}
	ratio := 0.0
	if hi > lo {
		ratio = clamp01((o.Value - lo) / (hi - lo))
	}
	knob := int(roundHalfUp(ratio * float64(max(0, length-1))))
	for x := 0; x < length; x++ {
		glyph, fg, attrs := '─', theme.Border, AttrNone
		if x < knob {
			glyph, fg = '━', color
		} else if x == knob {
			glyph, fg = '●', color
			if o.Focused {
				attrs = AttrBold
			}
		}
		s.Glyph(start+x, 0, glyph, FG(fg).WithAttrs(attrs))
	}
	if text != "" {
		s.Text(start+length+1, 0, text, TextOptions{Fg: &number})
	}
}

// ------------------------------------------------------------------ choices

type Choice struct {
	Label string
	// Hint is shown after the label, muted.
	Hint     string
	Disabled bool
}

type ChoiceState struct {
	// Index is the highlighted choice.
	Index int
	// Chosen is what is chosen, in the order it was chosen.
	Chosen []int
	// Typed is the letters typed so far to jump to a label.
	Typed string
}

type ChoiceOptions struct {
	// Multiple allows any number of them, rather than exactly one.
	Multiple bool
	// NoLoop stops going past the end from coming back at the start.
	NoLoop bool
}

func choose(state ChoiceState, index int, multiple bool) ChoiceState {
	out := ChoiceState{Index: index, Chosen: []int{index}}
	if multiple {
		out.Chosen = slices.Clone(state.Chosen)
		if at := slices.Index(out.Chosen, index); at >= 0 {
			out.Chosen = slices.Delete(out.Chosen, at, at+1)
		} else {
			out.Chosen = append(out.Chosen, index)
		}
	}
	return out
}

func choosable(items []Choice, index int) bool {
	return index >= 0 && index < len(items) && !items[index].Disabled
}

// ChoiceKey applies one key. Radio buttons choose as the arrows move, as they
// do everywhere; checkboxes wait for Space. Letters jump to the label they
// start. It returns false when the key means nothing here.
func ChoiceKey(state ChoiceState, event InputEvent, items []Choice, o ChoiceOptions) (ChoiceState, bool) {
	quiet := state
	quiet.Typed = ""
	// land highlights a choice, which for radio buttons is choosing it.
	land := func(index int, typed string) (ChoiceState, bool) {
		out := state
		out.Index = index
		if !o.Multiple {
			out = choose(state, index, false)
		}
		out.Typed = typed
		return out, true
	}
	step := func(index, by int) (ChoiceState, bool) {
		for range items {
			index += by
			if !o.NoLoop {
				index = (index%len(items) + len(items)) % len(items)
			}
			if index < 0 || index >= len(items) {
				break
			}
			if !items[index].Disabled {
				return land(index, "")
			}
		}
		return quiet, true
	}
	switch event.Key {
	case "up":
		return step(state.Index, -1)
	case "down":
		return step(state.Index, 1)
	case "home":
		return step(-1, 1)
	case "end":
		return step(len(items), -1)
	case "space":
		return ChoiceClick(state, state.Index, items, o), true
	}
	if o.Multiple && event.Key == "ctrl+a" {
		all := []int{}
		for i, item := range items {
			if !item.Disabled {
				all = append(all, i)
			}
		}
		if len(all) == len(state.Chosen) {
			all = []int{}
		}
		out := state
		out.Chosen = all
		return out, true
	}
	if event.Ctrl || event.Alt || event.Char == "" {
		return state, false
	}
	// "d" then "e" looks for "de"; if nothing starts that way, "e" starts over.
	for _, typed := range []string{state.Typed + event.Char, event.Char} {
		from := state.Index
		if utf16Len(typed) <= 1 {
			from++
		}
		for i := range items {
			index := (from + i) % len(items)
			if choosable(items, index) && strings.HasPrefix(strings.ToLower(items[index].Label), strings.ToLower(typed)) {
				return land(index, typed)
			}
		}
	}
	return quiet, true
}

// ChoiceClick is a click on a choice.
func ChoiceClick(state ChoiceState, index int, items []Choice, o ChoiceOptions) ChoiceState {
	if !choosable(items, index) {
		return state
	}
	return choose(state, index, o.Multiple)
}

type ChoicesOptions struct {
	ChoiceOptions
	Items   []Choice
	State   ChoiceState
	Focused bool
	Color   *Color
}

// ChoicesOffset is which choice is on the first row, so a click can be turned
// back into one.
func ChoicesOffset(height int, o ChoicesOptions) int {
	return ResolveOffset(nil, &o.State.Index, height, len(o.Items), true)
}

// DrawChoices draws radio buttons, or checkboxes when Multiple.
func DrawChoices(s Surface, o ChoicesOptions) {
	if s.IsEmpty() {
		return
	}
	theme := s.Theme
	color := theme.Success
	if o.Color != nil {
		color = *o.Color
	}
	offset := ChoicesOffset(s.Height(), o)
	for y := 0; y < s.Height() && offset+y < len(o.Items); y++ {
		item := o.Items[offset+y]
		chosen := slices.Contains(o.State.Chosen, offset+y)
		mark, label, attrs := theme.Muted, theme.Foreground, AttrNone
		var bg *Color
		if o.Focused && o.State.Index == offset+y {
			bg, label, attrs = &theme.Selection, theme.SelectionText, AttrBold
			s.FillRect(0, y, s.Width(), 1, Style{Bg: bg}, ' ')
		}
		glyph := "( )"
		switch {
		case chosen && o.Multiple:
			glyph = "[✓]"
		case chosen:
			glyph = "(●)"
		case o.Multiple:
			glyph = "[ ]"
		}
		if chosen {
			mark = color
		}
		if item.Disabled {
			mark, label = theme.Border, theme.Border
		}
		s.Text(0, y, glyph, TextOptions{Fg: &mark, Bg: bg})
		x := 4 + s.Text(4, y, Truncate(item.Label, s.Width()-4), TextOptions{Fg: &label, Bg: bg, Attrs: &attrs})
		if item.Hint != "" {
			s.Text(x+2, y, Truncate(item.Hint, s.Width()-x-2), TextOptions{Fg: &theme.Muted, Bg: bg})
		}
	}
}

// ---------------------------------------------------------------- text area

// AreaRow is one row of a text area, as byte offsets into its value.
type AreaRow struct{ Start, End int }

// TextAreaRows is the value as rows of at most width columns, broken after
// spaces.
func TextAreaRows(value string, width int) []AreaRow {
	var rows []AreaRow
	lineStart := 0
	for _, line := range strings.Split(value, "\n") {
		start, at, columns, breakAt := 0, 0, 0, -1
		for _, end := range boundaries(line)[1:] {
			w := StringWidth(line[at:end])
			if columns+w > width && at > start {
				cut := at
				if breakAt > start {
					cut = breakAt
				}
				rows = append(rows, AreaRow{lineStart + start, lineStart + cut})
				start, breakAt = cut, -1
				columns = StringWidth(line[cut:at])
			}
			if strings.ContainsFunc(line[at:end], isSpace) {
				breakAt = end
			}
			at = end
			columns += w
		}
		rows = append(rows, AreaRow{lineStart + start, lineStart + len(line)})
		lineStart += len(line) + 1
	}
	return rows
}

// areaRowOf is the last row that starts at or before the caret: at a soft wrap
// it belongs to the start of the next row, where the next letter will go.
func areaRowOf(rows []AreaRow, cursor int) int {
	found := 0
	for i, row := range rows {
		if row.Start <= cursor {
			found = i
		}
	}
	return found
}

// InsertLines types or pastes several lines.
func InsertLines(state TextEdit, text string) TextEdit {
	text = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(text)
	for i, line := range strings.Split(text, "\n") {
		if i > 0 {
			state = TextEdit{state.Value[:state.Cursor] + "\n" + state.Value[state.Cursor:], state.Cursor + 1}
		}
		state = InsertText(state, line)
	}
	return state
}

// EditTextArea applies one key to a text area width columns wide (see
// TextAreaWidth). Everything a text field understands works on the line the
// caret is on; Enter starts a new one, and up and down move by what is on the
// screen rather than by what was typed. It returns false when the key is not an
// editing key.
func EditTextArea(state TextEdit, event InputEvent, width int) (TextEdit, bool) {
	value := state.Value
	cursor := max(0, min(state.Cursor, len(value)))
	at := func(to int) (TextEdit, bool) { return TextEdit{value, to}, true }
	by := 0
	switch event.Key {
	case "enter":
		return InsertLines(TextEdit{value, cursor}, "\n"), true
	case "ctrl+home":
		return at(0)
	case "ctrl+end":
		return at(len(value))
	case "up":
		by = -1
	case "down":
		by = 1
	case "pageup":
		by = -10
	case "pagedown":
		by = 10
	}
	if by != 0 {
		rows := TextAreaRows(value, width)
		from := areaRowOf(rows, cursor)
		to := max(0, min(len(rows)-1, from+by))
		if to == from {
			if by < 0 {
				return at(0)
			}
			return at(len(value))
		}
		column := StringWidth(value[rows[from].Start:cursor])
		row := rows[to]
		text := value[row.Start:row.End]
		index := 0
		for _, stop := range boundaries(text) {
			if StringWidth(text[:stop]) > column {
				break
			}
			index = stop
		}
		// The end of a wrapped row is the start of the next, so stop one
		// short.
		if index > 0 && index == len(text) && to+1 < len(rows) && rows[to+1].Start == row.End {
			index = prevStop(text, index)
		}
		return at(row.Start + index)
	}
	start := strings.LastIndexByte(value[:cursor], '\n') + 1
	end := len(value)
	if newline := strings.IndexByte(value[cursor:], '\n'); newline >= 0 {
		end = cursor + newline
	}
	if cursor == start && start > 0 {
		switch event.Key {
		case "left":
			return at(cursor - 1)
		case "backspace", "ctrl+h":
			return TextEdit{value[:cursor-1] + value[cursor:], cursor - 1}, true
		}
	}
	if cursor == end && end < len(value) {
		switch event.Key {
		case "right":
			return at(cursor + 1)
		case "delete", "ctrl+d", "ctrl+k":
			return TextEdit{value[:cursor] + value[cursor+1:], cursor}, true
		}
	}
	line, ok := EditText(TextEdit{value[start:end], cursor - start}, event)
	if !ok {
		return state, false
	}
	return TextEdit{value[:start] + line.Value + value[end:], start + line.Cursor}, true
}

type TextAreaOptions struct {
	Value string
	// Cursor is the caret, as a byte offset. Nil means the end.
	Cursor      *int
	Placeholder string
	Focused     bool
	Color       *Color
}

// TextAreaWidth is the columns of text in a text area drawn width wide, which
// is what EditTextArea wants.
func TextAreaWidth(width int) int {
	// A column of padding each side, and the scrollbar.
	return max(1, width-3)
}

// DrawTextArea draws several lines of text, scrolled to keep the caret in view.
func DrawTextArea(s Surface, o TextAreaOptions) {
	if s.IsEmpty() {
		return
	}
	theme := s.Theme
	elevation := 0.05
	if o.Focused {
		elevation = 0.1
	}
	bg := Elevate(theme, elevation)
	s.Fill(Style{Bg: &bg})
	width := TextAreaWidth(s.Width())
	cursor := len(o.Value)
	if o.Cursor != nil {
		cursor = max(0, min(*o.Cursor, cursor))
	}
	rows := TextAreaRows(o.Value, width)
	caret := areaRowOf(rows, cursor)
	offset := ResolveOffset(nil, &caret, s.Height(), len(rows), true)
	if o.Value == "" && o.Placeholder != "" {
		s.Text(1, 0, Truncate(o.Placeholder, width), TextOptions{Fg: &theme.Muted, Bg: &bg})
	}
	for y := 0; y < s.Height() && offset+y < len(rows); y++ {
		row := rows[offset+y]
		s.Text(1, y, o.Value[row.Start:row.End], TextOptions{Fg: &theme.Foreground, Bg: &bg, NoEllipsis: true})
	}
	if len(rows) > s.Height() {
		DrawScrollbar(s, s.Width()-1, 0, s.Height(), len(rows), offset)
	}
	if o.Focused {
		color := theme.Cursor
		if o.Color != nil {
			color = *o.Color
		}
		x := 1 + StringWidth(o.Value[rows[caret].Start:cursor])
		s.StyleRect(min(x, s.Width()-1), caret-offset, 1, 1, FGBG(theme.Background, color))
	}
}

// -------------------------------------------------------------- scroll area

type ScrollAreaOptions struct {
	// Lines are already wrapped. PlainLines makes them from strings.
	Lines []SpanLine
	// Offset is the first line shown, or lines back from the end when
	// StickToEnd.
	Offset int
	// StickToEnd stays at the newest line as lines are added, the way a chat
	// does.
	StickToEnd  bool
	NoScrollbar bool
	Fg          *Color
}

// DrawScrollArea draws a window onto lines. Only what shows is drawn.
func DrawScrollArea(s Surface, o ScrollAreaOptions) {
	if s.IsEmpty() {
		return
	}
	total := len(o.Lines)
	most := max(0, total-s.Height())
	start := max(0, min(most, o.Offset))
	if o.StickToEnd {
		start = most - start
	}
	bar := !o.NoScrollbar && total > s.Height()
	width := s.Width()
	if bar {
		width--
	}
	fg := s.Theme.Foreground
	if o.Fg != nil {
		fg = *o.Fg
	}
	for y := 0; y < s.Height() && start+y < total; y++ {
		s.Spans(0, y, FitSpans(o.Lines[start+y], width, AlignLeft), TextOptions{Fg: &fg})
	}
	if bar {
		DrawScrollbar(s, s.Width()-1, 0, s.Height(), total, start)
	}
}
