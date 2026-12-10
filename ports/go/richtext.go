package hqtui

import "strings"

// Styled text: more than one color on a line.
//
// The measuring and cutting mirrors unicode.go exactly, so a one-span line
// takes the same columns as the string would.

// Span is a run of text with its own style. What the style leaves out comes
// from wherever it is drawn.
type Span struct {
	Text string
	Style
}

// SpanLine is one line of styled text.
type SpanLine []Span

// PlainLines is unstyled text, one SpanLine per string.
func PlainLines(lines ...string) []SpanLine {
	out := make([]SpanLine, len(lines))
	for i, line := range lines {
		out[i] = SpanLine{{Text: line}}
	}
	return out
}

// Width is the display width in terminal columns.
func (l SpanLine) Width() int {
	w := 0
	for _, span := range l {
		w += StringWidth(span.Text)
	}
	return w
}

// Text is the text of the line, with its styling discarded.
func (l SpanLine) Text() string {
	var b strings.Builder
	for _, span := range l {
		b.WriteString(span.Text)
	}
	return b.String()
}

// over is this style, with what it leaves out taken from base.
func (s Style) over(base Style) Style {
	if s.Fg == nil {
		s.Fg = base.Fg
	}
	if s.Bg == nil {
		s.Bg = base.Bg
	}
	if s.Attrs == nil {
		s.Attrs = base.Attrs
	}
	return s
}

func samePtr[T comparable](a, b *T) bool {
	return a == b || a != nil && b != nil && *a == *b
}

func (s Style) same(o Style) bool {
	return samePtr(s.Fg, o.Fg) && samePtr(s.Bg, o.Bg) && samePtr(s.Attrs, o.Attrs)
}

// TruncateSpans cuts a line to max columns, ending in an ellipsis when it did
// not fit. The ellipsis takes the style of the span it interrupts.
func TruncateSpans(line SpanLine, max int) SpanLine {
	if max <= 0 {
		return nil
	}
	if line.Width() <= max {
		return line
	}
	const ellipsis = "…"
	limit := max - StringWidth(ellipsis)
	var out SpanLine
	style := line[0].Style
	w := 0
	for _, span := range line {
		var b strings.Builder
		for _, g := range Graphemes(span.Text) {
			if w+g.Width > limit {
				break
			}
			b.WriteString(CellText(g.Value))
			w += g.Width
		}
		if b.Len() > 0 {
			style = span.Style
			out = append(out, Span{b.String(), style})
		}
		if w >= limit {
			break
		}
	}
	return append(out, Span{ellipsis, style})
}

// FitSpans pads or truncates a line to exactly width columns. Padding carries
// no style of its own.
func FitSpans(line SpanLine, width int, align Align) SpanLine {
	cut := TruncateSpans(line, width)
	pad := width - cut.Width()
	if pad <= 0 {
		return cut
	}
	left := 0
	switch align {
	case AlignRight:
		left = pad
	case AlignCenter:
		left = pad / 2
	}
	var out SpanLine
	if left > 0 {
		out = append(out, Span{Text: strings.Repeat(" ", left)})
	}
	out = append(out, cut...)
	if pad > left {
		out = append(out, Span{Text: strings.Repeat(" ", pad-left)})
	}
	return out
}

// coalesce joins runs that share a style.
func coalesce(line SpanLine) SpanLine {
	var out SpanLine
	for i := 0; i < len(line); {
		j := i + 1
		for j < len(line) && line[j].same(line[i].Style) {
			j++
		}
		if text := line[i:j].Text(); text != "" {
			out = append(out, Span{text, line[i].Style})
		}
		i = j
	}
	return out
}

// trimEndSpans drops trailing whitespace, the way a soft wrap trims its line
// end. It edits line in place.
func trimEndSpans(line SpanLine) SpanLine {
	for len(line) > 0 {
		last := &line[len(line)-1]
		if last.Text = trimEndSpace(last.Text); last.Text != "" {
			break
		}
		line = line[:len(line)-1]
	}
	return line
}

// WrapSpans is a greedy word wrap at width columns, preserving each span's
// style across the break. It mirrors Wrap, including its hard split of a word
// longer than the line.
func WrapSpans(line SpanLine, width int) []SpanLine {
	if width <= 0 {
		return nil
	}
	var lines []SpanLine
	var current SpanLine
	currentWidth := 0
	push := func(trim bool) {
		if trim {
			current = trimEndSpans(current)
		}
		lines = append(lines, coalesce(current))
		current, currentWidth = nil, 0
	}
	for _, span := range line {
		for _, word := range splitKeepingWhitespace(span.Text) {
			if word == "" {
				continue
			}
			w := StringWidth(word)
			if currentWidth+w > width && currentWidth > 0 {
				push(true)
				// A break swallows the whitespace that caused it.
				if allSpace(word) {
					continue
				}
			}
			if w > width {
				for _, g := range Graphemes(word) {
					if currentWidth+g.Width > width {
						// Mid-word, so there is no soft line end to trim.
						push(false)
					}
					current = append(current, Span{CellText(g.Value), span.Style})
					currentWidth += g.Width
				}
				continue
			}
			current = append(current, Span{word, span.Style})
			currentWidth += w
		}
	}
	push(true)
	return lines
}

// Spans draws a line of styled text at local (x, y) and returns columns
// written. Each span paints with its own style over the options given here.
func (s Surface) Spans(x, y int, line SpanLine, o TextOptions) int {
	ay := s.Rect.Y + y
	if ay < s.Clip.Y || ay >= s.Clip.Y+s.Clip.Height {
		return 0
	}
	limit := s.Width() - x
	if o.MaxWidth > 0 {
		limit = min(limit, o.MaxWidth)
	}
	if limit <= 0 {
		return 0
	}
	if !o.NoEllipsis {
		line = TruncateSpans(line, limit)
	}
	if o.Align != AlignLeft {
		line = FitSpans(line, limit, o.Align)
	}
	base := o.style().over(AT(AttrNone))
	cx, written := s.Rect.X+x, 0
	for _, span := range line {
		style := span.Style.over(base)
		for _, g := range Graphemes(span.Text) {
			if written+g.Width > limit {
				return written
			}
			if cx >= s.Clip.X && cx+g.Width <= s.Clip.X+s.Clip.Width {
				s.buffer.SetCell(cx, ay, g.Value, style)
			}
			cx += g.Width
			written += g.Width
		}
	}
	return written
}
