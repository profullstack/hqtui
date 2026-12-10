package hqtui

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// Markdown, as lines of styled text.
//
// For reading in a terminal rather than for rendering a document: it takes what
// chat models and READMEs write (headings, emphasis, lists, tasks, quotes,
// fenced code, tables, rules, links), and a half-arrived message is as valid as
// a finished one, so a stream can be drawn on every token. HTML is shown as the
// text it is.

// Emphasis inside emphasis, or a quote inside a quote, past this many is text.
// Nobody writes it, and somebody else's input must not run away with us.
const markdownDepth = 64

func styled(base, extra Style, attrs Attrs) Style {
	for _, a := range []*Attrs{base.Attrs, extra.Attrs} {
		if a != nil {
			attrs |= *a
		}
	}
	out := extra.over(base)
	if out.Attrs = nil; attrs != AttrNone {
		out.Attrs = &attrs
	}
	return out
}

func trimSpace(s string) string      { return strings.TrimFunc(s, isSpace) }
func trimStartSpace(s string) string { return strings.TrimLeftFunc(s, isSpace) }

// indentOf is how many characters of space a line starts with.
func indentOf(line string) int {
	return utf8.RuneCountInString(line) - utf8.RuneCountInString(trimStartSpace(line))
}

// runLength is how many of a byte text starts with.
func runLength(text string, b byte) int {
	n := 0
	for n < len(text) && text[n] == b {
		n++
	}
	return n
}

// ------------------------------------------------------------------- inline

var markdownMarks = [...]struct {
	mark  string
	attrs Attrs
}{
	{"***", AttrBold | AttrItalic},
	{"**", AttrBold},
	{"__", AttrBold},
	{"~~", AttrStrike},
	{"*", AttrItalic},
	{"_", AttrItalic},
}

// wordAt reports whether there is a letter, a digit or an underscore at i.
func wordAt(text string, i int) bool {
	if i < 0 || i >= len(text) {
		return false
	}
	b := text[i]
	return b == '_' || b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

// lookahead looks ahead in one piece of text, remembering what it found: a
// thousand marks that all look for the same missing partner must not each read
// to the end. -1 is a search that found nothing, and 0 one not made yet, which
// no answer can be.
type lookahead struct {
	text  string
	marks [len(markdownMarks)]int
	// ticks are the lengths of backtick run known to have no partner.
	ticks map[int]bool
	// bracket is the last `]` found, and target what follows it.
	bracket int
	target  linkTarget
}

type linkTarget struct{ label, start, end, after int }

// mark is where an emphasis mark closes, after from: after a letter, and not
// inside a longer mark.
func (l *lookahead) mark(which, from int) int {
	if known := l.marks[which]; known < 0 || known > from {
		return known
	}
	mark := markdownMarks[which].mark
	l.marks[which] = -1
	for at := from + 1; at < len(l.text); at++ {
		next := strings.Index(l.text[at:], mark)
		if next < 0 {
			break
		}
		at += next
		before, _ := utf8.DecodeLastRuneInString(l.text[:at])
		if isSpace(before) || before == '\\' || mark[0] == '_' && wordAt(l.text, at+len(mark)) {
			continue
		}
		if len(mark) == 1 && (l.text[at-1] == mark[0] || strings.HasPrefix(l.text[at+1:], mark)) {
			continue
		}
		l.marks[which] = at
		break
	}
	return l.marks[which]
}

// code is where the backticks close a run of count ending at from.
func (l *lookahead) code(count, from int) int {
	if l.ticks[count] {
		return -1
	}
	found := strings.Index(l.text[from:], strings.Repeat("`", count))
	if found < 0 {
		if l.ticks == nil {
			l.ticks = map[int]bool{}
		}
		l.ticks[count] = true
		return -1
	}
	return from + found
}

// link is a link whose `[` is at open: where its label ends, its address, and
// the end of it all.
func (l *lookahead) link(open int) (linkTarget, bool) {
	if l.bracket >= 0 && l.bracket <= open {
		l.bracket = strings.IndexByte(l.text[open:], ']')
		if l.bracket >= 0 {
			l.bracket += open
		}
	}
	if l.bracket < 0 {
		return linkTarget{}, false
	}
	if l.target.label != l.bracket {
		l.target = l.readTarget(l.bracket)
	}
	return l.target, l.target.after > 0
}

// readTarget reads `(address "title")` after a label: the address may hold one
// level of brackets.
func (l *lookahead) readTarget(label int) linkTarget {
	text, out := l.text, linkTarget{label: label}
	if !strings.HasPrefix(text[label+1:], "(") {
		return out
	}
	run := func(from int) int {
		n := strings.IndexFunc(text[from:], func(r rune) bool { return r == '(' || r == ')' || isSpace(r) })
		if n < 0 {
			return len(text)
		}
		return from + n
	}
	start := label + 2
	end := run(start)
	for strings.HasPrefix(text[end:], "(") {
		inner := run(end + 1)
		if !strings.HasPrefix(text[inner:], ")") {
			return out
		}
		end = run(inner + 1)
	}
	last := end
	if rest := trimStartSpace(text[end:]); len(rest) < len(text)-end {
		title := strings.TrimPrefix(rest, `"`)
		quote := strings.IndexByte(title, '"')
		if len(title) == len(rest) || quote < 0 {
			return out
		}
		last = len(text) - len(title) + quote + 1
	}
	if strings.HasPrefix(text[last:], ")") {
		out.start, out.end, out.after = start, end, last+1
	}
	return out
}

// MarkdownSpans is emphasis and the rest of what happens inside a line.
func MarkdownSpans(text string, theme Theme, base Style) SpanLine {
	return markdownInline(text, theme, base, 0)
}

func markdownInline(text string, theme Theme, base Style, depth int) SpanLine {
	if depth >= markdownDepth {
		return SpanLine{{text, base}}
	}
	var out SpanLine
	var plain strings.Builder
	flush := func() {
		if plain.Len() > 0 {
			out = append(out, Span{plain.String(), base})
			plain.Reset()
		}
	}
	ahead := lookahead{text: text}
	for i := 0; i < len(text); {
		ch := text[i]
		if ch == '\\' && i+1 < len(text) && text[i+1] > ' ' && text[i+1] < 0x7f && (text[i+1] == '_' || !wordAt(text, i+1)) {
			plain.WriteByte(text[i+1])
			i += 2
			continue
		}
		if ch == '`' {
			count := runLength(text[i:], '`')
			from := i + count
			if end := ahead.code(count, from); end >= 0 {
				flush()
				style := styled(base, FGBG(theme.Accent, Elevate(theme, 0.08)), AttrNone)
				out = append(out, Span{text[from:end], style})
				i = end + count
				continue
			}
		}
		open := i
		if ch == '!' {
			open++
		}
		if strings.HasPrefix(text[open:], "[") {
			if link, ok := ahead.link(open); ok {
				flush()
				label, address := text[open+1:link.label], text[link.start:link.end]
				if label == "" {
					label = address
				}
				out = append(out, markdownInline(label, theme, styled(base, FG(theme.Primary), AttrUnderline), depth+1)...)
				// The address has to be readable: a terminal has nowhere to
				// hover.
				if address != "" && address != label {
					out = append(out, Span{" (" + address + ")", styled(base, FG(theme.Muted), AttrNone)})
				}
				i = link.after
				continue
			}
		}
		which := 0
		for which < len(markdownMarks) && !strings.HasPrefix(text[i:], markdownMarks[which].mark) {
			which++
		}
		if which == len(markdownMarks) {
			plain.WriteByte(ch)
			i++
			continue
		}
		mark := markdownMarks[which]
		from := i + len(mark.mark)
		next, size := utf8.DecodeRuneInString(text[from:])
		// snake_case is a name, not emphasis: underscores count only at the
		// edge of a word.
		inWord := ch == '_' && wordAt(text, i-1)
		if size > 0 && !isSpace(next) && !inWord {
			if end := ahead.mark(which, from); end > 0 {
				flush()
				out = append(out, markdownInline(text[from:end], theme, styled(base, Style{}, mark.attrs), depth+1)...)
				i = end + len(mark.mark)
				continue
			}
		}
		plain.WriteString(mark.mark)
		i = from
	}
	flush()
	return out
}

// ------------------------------------------------------------------- blocks

type markdownFence struct {
	indent string
	mark   byte
	count  int
	info   string
}

func fenceOf(line string) (markdownFence, bool) {
	rest := trimStartSpace(line)
	if rest == "" || rest[0] != '`' && rest[0] != '~' {
		return markdownFence{}, false
	}
	f := markdownFence{indent: line[:len(line)-len(rest)], mark: rest[0], count: runLength(rest, rest[0])}
	f.info = trimSpace(rest[f.count:])
	return f, f.count >= 3 && !strings.Contains(f.info, "`")
}

func (f markdownFence) closes(line string) bool {
	body := trimSpace(line)
	return len(body) >= f.count && runLength(body, f.mark) == len(body)
}

// headingOf is the level of a heading, or 0, and its text.
func headingOf(line string) (int, string) {
	level := runLength(line, '#')
	body := trimStartSpace(line[level:])
	if level < 1 || level > 6 || len(body) == len(line)-level {
		return 0, ""
	}
	return level, trimEndSpace(strings.TrimRight(body, "#"))
}

func isRule(line string) bool {
	count := 0
	var mark rune
	for _, r := range line {
		if isSpace(r) {
			continue
		}
		if count == 0 {
			mark = r
		}
		if r != mark || !strings.ContainsRune("-*_", r) {
			return false
		}
		count++
	}
	return count >= 3 && indentOf(line) <= 3
}

// itemOf is a list item: its marker, or "", and its text.
func itemOf(line string) (string, string) {
	rest := trimStartSpace(line)
	digits := 0
	for digits < len(rest) && rest[digits] >= '0' && rest[digits] <= '9' {
		digits++
	}
	if digits >= len(rest) || digits > 9 {
		return "", ""
	}
	if digits == 0 && !strings.ContainsRune("-*+", rune(rest[0])) || digits > 0 && !strings.ContainsRune(".)", rune(rest[digits])) {
		return "", ""
	}
	text := trimStartSpace(rest[digits+1:])
	if len(text) == len(rest)-digits-1 {
		return "", ""
	}
	return rest[:digits+1], text
}

// tableCells cuts a table's row at its bars, outer ones aside.
func tableBody(line string) string {
	return strings.TrimSuffix(strings.TrimPrefix(trimSpace(line), "|"), "|")
}

func isTableRule(line string) bool {
	for _, cell := range strings.Split(tableBody(line), "|") {
		cell = strings.TrimSuffix(strings.TrimPrefix(trimSpace(cell), ":"), ":")
		if cell == "" || runLength(cell, '-') != len(cell) {
			return false
		}
	}
	return true
}

func startsTable(lines []string) bool {
	return len(lines) > 1 && strings.Contains(lines[0], "|") && isTableRule(lines[1])
}

func tableCells(line string) []string {
	body := strings.ReplaceAll(tableBody(line), `\|`, "\x00")
	out := strings.Split(body, "|")
	for i, cell := range out {
		out[i] = trimSpace(strings.ReplaceAll(cell, "\x00", "|"))
	}
	return out
}

// quoteOf is what is quoted, when the line is a quote.
func quoteOf(line string) (string, bool) {
	text, ok := strings.CutPrefix(trimStartSpace(line), ">")
	if !ok || indentOf(line) > 3 {
		return "", false
	}
	if r, size := utf8.DecodeRuneInString(text); isSpace(r) {
		text = text[size:]
	}
	return text, true
}

// taskOf is the text of a task, and whether it is done.
func taskOf(text string) (body string, done, ok bool) {
	if len(text) < 4 || text[0] != '[' || text[2] != ']' || !strings.ContainsRune(" xX", rune(text[1])) {
		return "", false, false
	}
	body = trimStartSpace(text[3:])
	return body, text[1] != ' ', len(body) < len(text)-3
}

// carriesOn reports whether a line continues the paragraph above it.
func carriesOn(line string) bool {
	_, fence := fenceOf(line)
	level, _ := headingOf(line)
	marker, _ := itemOf(line)
	_, quote := quoteOf(line)
	return trimSpace(line) != "" && !fence && level == 0 && marker == "" && !quote && !isRule(line)
}

// MarkdownLines is a Markdown document as lines width columns wide or less.
func MarkdownLines(source string, width int, theme Theme) []SpanLine {
	if width <= 0 {
		return nil
	}
	source = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\t", "    ").Replace(source)
	return markdownBlocks(strings.Split(source, "\n"), width, theme, 0)
}

func markdownBlocks(input []string, width int, theme Theme, depth int) []SpanLine {
	var out []SpanLine
	// blank is a blank line, unless there is one already or nothing to separate.
	blank := func() {
		if len(out) > 0 && len(out[len(out)-1]) > 0 {
			out = append(out, nil)
		}
	}
	// put wraps a line behind a prefix, with the lines after the first under
	// its text.
	put := func(line, first, rest SpanLine) {
		indent := min(first.Width(), width-1)
		for i, wrapped := range WrapSpans(line, max(1, width-indent)) {
			prefix := rest
			if i == 0 {
				prefix = first
			}
			out = append(out, append(append(SpanLine{}, prefix...), wrapped...))
		}
	}
	// paragraph is text with the lines that carry it on.
	paragraph := func(text string, i *int, stop func() bool) string {
		parts := []string{text}
		for *i+1 < len(input) && carriesOn(input[*i+1]) && !stop() {
			*i++
			parts = append(parts, trimSpace(input[*i]))
		}
		return strings.Join(parts, " ")
	}

	for i := 0; i < len(input); i++ {
		line := input[i]
		if trimSpace(line) == "" {
			blank()
			continue
		}

		if fence, ok := fenceOf(line); ok {
			style := FGBG(theme.Foreground, Elevate(theme, 0.06))
			blank()
			if words := strings.FieldsFunc(fence.info, isSpace); len(words) > 0 {
				out = append(out, SpanLine{{words[0], FG(theme.Muted)}})
			}
			// No closing fence means it has not arrived yet, so the rest is
			// code.
			for i++; i < len(input) && !fence.closes(input[i]); i++ {
				for _, part := range hardWrap(strings.TrimPrefix(input[i], fence.indent), max(1, width-2)) {
					out = append(out, SpanLine{{Fit(" "+part, width, AlignLeft), style}})
				}
			}
			out = append(out, nil)
			continue
		}

		if level, text := headingOf(line); level > 0 {
			blank()
			style := FG(theme.Accent).WithAttrs(AttrBold)
			switch level {
			case 1:
				style = FG(theme.Title).WithAttrs(AttrBold | AttrUnderline)
			case 2:
				style = FG(theme.Primary).WithAttrs(AttrBold)
			}
			put(MarkdownSpans(text, theme, style), nil, nil)
			out = append(out, nil)
			continue
		}

		if isRule(line) {
			blank()
			out = append(out, SpanLine{{strings.Repeat("─", width), FG(theme.Border)}}, nil)
			continue
		}

		if startsTable(input[i:]) {
			var aligns []Align
			for _, cell := range tableCells(input[i+1]) {
				align := AlignLeft
				if strings.HasSuffix(cell, ":") {
					align = AlignRight
					if strings.HasPrefix(cell, ":") {
						align = AlignCenter
					}
				}
				aligns = append(aligns, align)
			}
			rows := [][]string{tableCells(line)}
			for i++; i+1 < len(input) && strings.Contains(input[i+1], "|"); i++ {
				rows = append(rows, tableCells(input[i+1]))
			}
			blank()
			out = append(append(out, markdownTable(rows, aligns, width, theme)...), nil)
			continue
		}

		if text, ok := quoteOf(line); ok && depth < markdownDepth {
			var quoted []string
			for ; ok; i++ {
				quoted = append(quoted, text)
				if i+1 == len(input) {
					break
				}
				if text, ok = quoteOf(input[i+1]); !ok {
					break
				}
			}
			for _, inner := range markdownBlocks(quoted, max(1, width-2), theme, depth+1) {
				whole := SpanLine{{"▌ ", FG(theme.Border)}}
				for _, span := range inner {
					span.Style = span.Style.over(FG(theme.Muted))
					whole = append(whole, span)
				}
				out = append(out, whole)
			}
			out = append(out, nil)
			continue
		}

		if marker, text := itemOf(line); marker != "" {
			text = paragraph(text, &i, func() bool { return false })
			// Nesting by how far it is indented, which is how people write it.
			nested := min(8, indentOf(line)/2)
			color, style := theme.Accent, Style{}
			bullet := marker + " "
			if len(marker) == 1 {
				bullet = []string{"• ", "◦ ", "▪ "}[nested%3]
			}
			if body, done, ok := taskOf(text); ok {
				text, bullet = body, "☐ "
				if done {
					bullet, color, style = "☑ ", theme.Success, FG(theme.Muted).WithAttrs(AttrStrike)
				}
			}
			var pad SpanLine
			if nested > 0 {
				pad = SpanLine{{Text: strings.Repeat("  ", nested)}}
			}
			first := append(append(SpanLine{}, pad...), Span{bullet, FG(color)})
			rest := append(append(SpanLine{}, pad...), Span{Text: strings.Repeat(" ", StringWidth(bullet))})
			put(MarkdownSpans(text, theme, style), first, rest)
			continue
		}

		text := paragraph(trimSpace(line), &i, func() bool { return startsTable(input[i+1:]) })
		put(MarkdownSpans(text, theme, Style{}), nil, nil)
	}
	for len(out) > 0 && len(out[0]) == 0 {
		out = out[1:]
	}
	for len(out) > 0 && len(out[len(out)-1]) == 0 {
		out = out[:len(out)-1]
	}
	return out
}

// hardWrap cuts at the edge rather than at words, because code keeps its
// spaces.
func hardWrap(text string, width int) []string {
	var out []string
	var line strings.Builder
	columns := 0
	for _, g := range Graphemes(text) {
		if columns+g.Width > width && line.Len() > 0 {
			out = append(out, line.String())
			line.Reset()
			columns = 0
		}
		line.WriteString(CellText(g.Value))
		columns += g.Width
	}
	return append(out, line.String())
}

// narrowColumns makes widths fit in room, taken a column at a time from
// whichever is widest.
func narrowColumns(widths []int, room int) {
	sum := func(most int) int {
		total := 0
		for _, w := range widths {
			total += min(w, most)
		}
		return total
	}
	low, high := 1, 1
	for _, w := range widths {
		high = max(high, w)
	}
	// The widest a column can be with all of them under it.
	for low < high {
		middle := (low + high + 1) / 2
		if sum(middle) <= room {
			low = middle
		} else {
			high = middle - 1
		}
	}
	// The room left over goes to the last of the ones that were cut.
	spare := room - sum(low)
	for i := len(widths) - 1; i >= 0; i-- {
		if widths[i] <= low {
			continue
		}
		widths[i] = low
		if spare > 0 {
			widths[i]++
			spare--
		}
	}
}

func markdownTable(rows [][]string, aligns []Align, width int, theme Theme) []SpanLine {
	columns := 0
	for _, row := range rows {
		columns = max(columns, len(row))
	}
	widths := make([]int, columns)
	spans := make([][]SpanLine, len(rows))
	for r, row := range rows {
		base := Style{}
		if r == 0 {
			base = FG(theme.Title).WithAttrs(AttrBold)
		}
		spans[r] = make([]SpanLine, columns)
		for c := range widths {
			if c < len(row) {
				spans[r][c] = MarkdownSpans(row[c], theme, base)
			}
			widths[c] = max(max(1, widths[c]), spans[r][c].Width())
		}
	}
	narrowColumns(widths, max(columns, width-columns*3-1))

	border := FG(theme.Border)
	edge := func(left, middle, right string) SpanLine {
		runs := make([]string, columns)
		for c, w := range widths {
			runs[c] = strings.Repeat("─", w+2)
		}
		return SpanLine{{fmt.Sprint(left, strings.Join(runs, middle), right), border}}
	}
	out := []SpanLine{edge("┌", "┬", "┐")}
	for r, row := range spans {
		wrapped := make([][]SpanLine, columns)
		height := 1
		for c, cell := range row {
			wrapped[c] = WrapSpans(cell, widths[c])
			height = max(height, len(wrapped[c]))
		}
		for y := 0; y < height; y++ {
			line := SpanLine{{"│", border}}
			for c, lines := range wrapped {
				var cell SpanLine
				if y < len(lines) {
					cell = lines[y]
				}
				align := AlignLeft
				if c < len(aligns) {
					align = aligns[c]
				}
				line = append(append(line, Span{Text: " "}), FitSpans(cell, widths[c], align)...)
				line = append(line, Span{Text: " "}, Span{"│", border})
			}
			out = append(out, line)
		}
		if r == 0 {
			out = append(out, edge("├", "┼", "┤"))
		}
	}
	return append(out, edge("└", "┴", "┘"))
}
