package hqtui

import (
	"fmt"
	"slices"
	"testing"
)

func kitRange(v any) SliderRange {
	r := SliderRange{Max: optFloat(v, "max")}
	if n := optFloat(v, "min"); n != nil {
		r.Min = *n
	}
	if n := optFloat(v, "step"); n != nil {
		r.Step = *n
	}
	return r
}

func kitChoices(v any) []Choice {
	var out []Choice
	for _, c := range arr(v) {
		out = append(out, Choice{str(get(c, "label")), str(get(c, "hint")), boolean(get(c, "disabled"))})
	}
	return out
}

func TestKitSliders(t *testing.T) {
	f := kit(t, "forms")
	for _, c := range arr(get(f, "sliderKeys")) {
		for _, out := range arr(get(c, "out")) {
			key, want := str(arr(out)[0]), arr(out)[1]
			got, ok := SliderKey(num(get(c, "value")), kitKey(key), kitRange(get(c, "range")))
			same(t, ok, want != nil, "slider "+key)
			if ok && want != nil {
				near(t, got, want, "slider "+key)
			}
		}
	}
	for _, c := range arr(get(f, "sliders")) {
		v := get(c, "options")
		o := SliderOptions{SliderRange: kitRange(v), Value: num(get(v, "value")), Label: str(get(v, "label")), Focused: boolean(get(v, "focused")), Disabled: boolean(get(v, "disabled"))}
		kitCells(t, get(c, "result"), fmt.Sprint("slider ", v), func(s Surface) { DrawSlider(s, o) })
		for _, at := range arr(get(c, "valueAt")) {
			near(t, SliderValueAt(i(arr(at)[0]), i(get(c, "width")), o), arr(at)[1], fmt.Sprint("value at ", at))
		}
	}
}

func TestKitChoices(t *testing.T) {
	f := kit(t, "forms")
	for _, c := range arr(get(f, "choices")) {
		items := kitChoices(get(c, "items"))
		v := get(c, "options")
		o := ChoiceOptions{Multiple: boolean(get(v, "multiple")), NoLoop: has(v, "loop") && !boolean(get(v, "loop"))}
		state := ChoiceState{}
		for _, step := range arr(get(c, "steps")) {
			what := fmt.Sprint(v, " ", str(get(step, "key")))
			next, ok := ChoiceKey(state, kitKey(str(get(step, "key"))), items, o)
			same(t, ok, boolean(get(step, "handled")), what)
			state = next
			same(t, state.Index, i(get(step, "index")), what)
			same(t, append([]int{}, state.Chosen...), ints(get(step, "chosen")), what)
		}
		for _, click := range arr(get(c, "clicks")) {
			got := ChoiceClick(ChoiceState{Chosen: []int{0}}, i(get(click, "index")), items, o)
			same(t, append([]int{}, got.Chosen...), ints(get(click, "chosen")), "click")
		}
	}
	for _, c := range arr(get(f, "choiceDraws")) {
		v := get(c, "options")
		o := ChoicesOptions{
			Items: kitChoices(get(v, "items")), Focused: boolean(get(v, "focused")),
			ChoiceOptions: ChoiceOptions{Multiple: boolean(get(v, "multiple"))},
			State:         ChoiceState{Index: i(get(get(v, "state"), "index")), Chosen: ints(get(get(v, "state"), "chosen"))},
		}
		same(t, ChoicesOffset(i(get(get(c, "result"), "height")), o), i(get(c, "offset")), "offset")
		kitCells(t, get(c, "result"), "choices", func(s Surface) { DrawChoices(s, o) })
	}
	if _, ok := ChoiceKey(ChoiceState{}, kitKey("down"), nil, ChoiceOptions{}); !ok {
		t.Error("no items")
	}
	ChoiceKey(ChoiceState{}, kitKey("a"), nil, ChoiceOptions{})
}

func TestKitTextAreas(t *testing.T) {
	f := kit(t, "forms")
	for _, c := range arr(get(f, "areaRows")) {
		value := str(get(c, "value"))
		got := []string{}
		for _, row := range TextAreaRows(value, i(get(c, "width"))) {
			got = append(got, value[row.Start:row.End])
		}
		same(t, got, strs(get(c, "rows")), fmt.Sprintf("rows of %q", value))
	}
	for _, c := range arr(get(f, "areaEdits")) {
		state := TextEdit{str(get(c, "value")), len(str(get(c, "before")))}
		for _, step := range arr(get(c, "steps")) {
			what := fmt.Sprintf("%v %s", state, str(get(step, "key")))
			next, ok := EditTextArea(state, kitKey(str(get(step, "key"))), i(get(c, "width")))
			same(t, ok, boolean(get(step, "handled")), what)
			state = next
			same(t, state, TextEdit{str(get(step, "value")), len(str(get(step, "before")))}, what)
		}
	}
	for _, c := range arr(get(f, "insert")) {
		got := InsertLines(TextEdit{"[]", 1}, str(get(c, "text")))
		same(t, got, TextEdit{str(get(c, "value")), len(str(get(c, "before")))}, "insert")
	}
	for _, c := range arr(get(f, "areas")) {
		cursor := len(str(get(c, "before")))
		o := TextAreaOptions{Value: str(get(c, "value")), Cursor: &cursor, Placeholder: str(get(c, "placeholder")), Focused: boolean(get(c, "focused"))}
		kitCells(t, get(c, "result"), "text area", func(s Surface) { DrawTextArea(s, o) })
	}
	// Fixed in the reference after the vectors were made.
	if got, _ := EditTextArea(TextEdit{"\nab", 0}, kitKey("x"), 9); got != (TextEdit{"x\nab", 1}) {
		t.Errorf("typing before a newline: %v", got)
	}
	// A character that cannot be drawn still takes up room in the value.
	value := "a\x01b cc dd"
	rows := TextAreaRows(value, 5)
	if got := value[rows[0].Start:rows[0].End]; got != "a\x01b " {
		t.Errorf("got %q", got)
	}
}

func TestKitTextEdit(t *testing.T) {
	family := "👨‍👩‍👧"
	for _, c := range []struct {
		value, before, key, want, wantBefore string
	}{
		{"a" + family + "b", "a" + family, "backspace", "ab", "a"},
		{"a" + family + "b", "a", "right", "a" + family + "b", "a" + family},
		{"éx", "é", "left", "éx", ""},
		{"one two", "one two", "ctrl+w", "one ", "one "},
		{"one two", "", "alt+f", "one two", "one"},
		{"abc", "a", "ctrl+k", "a", "a"},
	} {
		got, ok := EditText(TextEdit{c.value, len(c.before)}, kitKey(c.key))
		if !ok || got != (TextEdit{c.want, len(c.wantBefore)}) {
			t.Errorf("%q %s: got %q", c.value, c.key, got)
		}
	}
	if _, ok := EditText(TextEdit{}, kitKey("enter")); ok {
		t.Error("enter is not editing")
	}
	if got := InsertText(TextEdit{"ab", 1}, "x\r\ny\x1b"); got != (TextEdit{"ax yb", 4}) {
		t.Errorf("got %q", got)
	}
}

func TestKitScrollAreas(t *testing.T) {
	for _, c := range arr(get(kit(t, "forms"), "scrollAreas")) {
		v := get(c, "options")
		o := ScrollAreaOptions{Lines: PlainLines(strs(get(c, "lines"))...), StickToEnd: boolean(get(v, "stickToEnd")), NoScrollbar: has(v, "scrollbar") && !boolean(get(v, "scrollbar"))}
		if n := optInt(v, "offset"); n != nil {
			o.Offset = *n
		}
		kitCells(t, get(c, "result"), fmt.Sprint("scroll area ", v), func(s Surface) { DrawScrollArea(s, o) })
	}
}

func TestKitBuilders(t *testing.T) {
	value, wheel := 0.0, 0
	state := ChoiceState{}
	options := ChoicesOptions{Items: []Choice{{Label: "one"}, {Label: "two"}}}
	screen := RenderToScreen(20, 16, "dark", func(ui *Container) {
		ui.Slider(SliderOptions{Value: 50}, func(v float64) { value = v })
		ui.Choices(options, func(s ChoiceState) { state = s })
		ui.TextArea(TextAreaOptions{Value: "some words"}, Layout{Size: ptrSize(Cells(2))})
		ui.Markdown("# Title\n**bold** text", ScrollAreaOptions{}, ScrollHandlers{OnScroll: func(d int) { wheel += d }}, Layout{Size: ptrSize(Cells(3))})
		ui.ScrollArea(ScrollAreaOptions{Lines: PlainLines("a line")}, ScrollHandlers{}, Layout{Size: ptrSize(Cells(1))})
		ui.Pixels(func(c *PixelCanvas) { c.Clear(RGB(255, 0, 0)) }, Layout{Size: ptrSize(Cells(1))})
		ui.Shader(func(int, int, float64, int, int) Color { return RGB(0, 255, 0) }, nil, Layout{Size: ptrSize(Cells(1))})
		ui.Image(PixelImage{1, 1, []byte{0, 0, 255, 255}}, Layout{Size: ptrSize(Cells(1))})
	})
	for _, want := range []string{"●", "( ) one", "some words", "Title", "bold text", "a line"} {
		if !screen.Contains(want) {
			t.Errorf("no %q in\n%s", want, screen.Text())
		}
	}
	for y, want := range map[int]Color{9: RGB(255, 0, 0), 10: RGB(0, 255, 0), 11: RGB(0, 0, 255)} {
		if got := screen.Cell(10, y).Bg; got != want {
			t.Errorf("row %d: %x", y, got)
		}
	}
	if screen.FocusCount != 3 {
		t.Errorf("%d controls", screen.FocusCount)
	}

	var pointer PointerCapture
	mouse := func(action MouseAction, button MouseButton, x, y int) {
		pointer.Dispatch(screen.Regions, InputEvent{Kind: EventMouse, Action: action, Button: button, X: x, Y: y, Scroll: 1})
	}
	// The slider keeps the pointer until it is let go, wherever it goes.
	mouse(MousePress, ButtonLeft, 0, 0)
	same(t, value, 0.0, "press")
	mouse(MouseDrag, ButtonLeft, 99, 2)
	same(t, value, 100.0, "drag")
	mouse(MouseRelease, ButtonLeft, 0, 2)
	same(t, value, 100.0, "release")
	mouse(MouseDrag, ButtonLeft, 0, 0)
	same(t, value, 100.0, "drag after release")
	mouse(MousePress, ButtonRight, 0, 0)
	same(t, value, 100.0, "right press")
	mouse(MousePress, ButtonLeft, 1, 2)
	if !slices.Equal(state.Chosen, []int{1}) {
		t.Errorf("click chose %v", state.Chosen)
	}
	mouse(MouseScroll, ButtonNone, 1, 6)
	same(t, wheel, 1, "wheel")
}

func ptrSize(s Size) *Size { return &s }
