package hqtui

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

// Finding things while somebody types: plain matching, fuzzy matching, and a
// filter that spreads a million lines over several frames.
//
// Positions are byte offsets on character boundaries, so they slice the text
// they came from.

// Match is where something was found: the first byte, and one past the last.
type Match struct{ Start, End int }

func foldRune(r rune) rune {
	// Its lowercase is two characters, so it has no single one to become.
	if r == 'İ' {
		return r
	}
	return unicode.ToLower(r)
}

// folded is lowercase text. at maps its byte offsets back to the original, and
// is nil when they are the same: "K" the kelvin sign is three bytes, "k" is one.
type folded struct {
	text string
	at   []int
}

func fold(text string) folded {
	out := folded{text: strings.Map(foldRune, text)}
	same := true
	for _, r := range text {
		if r == utf8.RuneError || utf8.RuneLen(foldRune(r)) != utf8.RuneLen(r) {
			same = false
			break
		}
	}
	if same {
		return out
	}
	for i, r := range text {
		for n := utf8.RuneLen(foldRune(r)); n > 0; n-- {
			out.at = append(out.at, i)
		}
	}
	out.at = append(out.at, len(text))
	return out
}

func (f folded) original(i int) int {
	if f.at == nil {
		return i
	}
	return f.at[i]
}

// caseMatters: capitals in the query mean it does; without any, it does not.
func caseMatters(query string) bool { return query != strings.Map(foldRune, query) }

func haystack(text, query string) folded {
	if caseMatters(query) {
		return folded{text: text}
	}
	return fold(text)
}

// FindMatch is where query first appears in text. A query with no capitals
// ignores case.
func FindMatch(text, query string) (Match, bool) {
	if query == "" {
		return Match{}, false
	}
	hay := haystack(text, query)
	at := strings.Index(hay.text, query)
	if at < 0 {
		return Match{}, false
	}
	return Match{hay.original(at), hay.original(at + len(query))}, true
}

// HighlightMatches is text as spans, every appearance of query styled as match
// over base.
func HighlightMatches(text, query string, match, base Style) SpanLine {
	var out SpanLine
	at := 0
	if query != "" {
		hay := haystack(text, query)
		for from := 0; ; {
			found := strings.Index(hay.text[from:], query)
			if found < 0 {
				break
			}
			from += found + len(query)
			start, end := hay.original(from-len(query)), hay.original(from)
			if start > at {
				out = append(out, Span{text[at:start], base})
			}
			out = append(out, Span{text[start:end], match.over(base)})
			at = end
		}
	}
	if at < len(text) {
		out = append(out, Span{text[at:], base})
	}
	return out
}

type FuzzyResult struct {
	Score int
	// Indices are the byte offsets of the matched characters.
	Indices []int
}

// FuzzyMatch asks whether text contains the letters of query in order. Higher
// scores are better: runs of letters, and letters that start a word, are what
// people type.
func FuzzyMatch(text, query string) (FuzzyResult, bool) {
	// In UTF-16, as the reference is, or the same text would score differently.
	q := utf16.Encode([]rune(strings.Map(func(r rune) rune {
		if isSpace(r) {
			return -1
		}
		return foldRune(r)
	}, query)))
	if len(q) == 0 {
		return FuzzyResult{}, true
	}
	original := utf16.Encode([]rune(text))
	t := utf16.Encode([]rune(strings.Map(foldRune, text)))
	next := func(unit uint16, from int) int {
		if i := slices.Index(t[from:], unit); i >= 0 {
			return from + i
		}
		return -1
	}
	startsWord := func(at int) bool {
		if at == 0 {
			return true
		}
		before := rune(original[at-1])
		return isSpace(before) || strings.ContainsRune("/\\._:-", before) ||
			original[at] != t[at] && original[at-1] == t[at-1]
	}
	// Every place the first letter appears is a possible start, and the best
	// match often is not the first: "main" in "src/mail/main.ts".
	var best []int
	bestScore := 0
	for start := next(q[0], 0); start >= 0; start = next(q[0], start+1) {
		indices := []int{start}
		for _, unit := range q[1:] {
			at := next(unit, indices[len(indices)-1]+1)
			if at < 0 {
				break
			}
			indices = append(indices, at)
		}
		// A later start has fewer letters left to find, so it cannot succeed
		// either.
		if len(indices) < len(q) {
			break
		}
		score := 0
		for i, at := range indices {
			if i > 0 && indices[i-1] == at-1 {
				score += 8
			}
			if startsWord(at) {
				score += 6
			}
			score++
		}
		score -= (indices[len(indices)-1]-indices[0])/4 + len(t)/32
		if best == nil || score > bestScore {
			best, bestScore = indices, score
		}
	}
	if best == nil {
		return FuzzyResult{}, false
	}
	offsets := make([]int, 0, len(t))
	for i, r := range text {
		offsets = append(offsets, i)
		if r > 0xffff {
			offsets = append(offsets, i)
		}
	}
	for i, at := range best {
		best[i] = offsets[at]
	}
	return FuzzyResult{bestScore, best}, true
}

// FuzzyFilter is the items that match, best first. Equal scores keep the order
// they came in. text is what to match an item by.
func FuzzyFilter[T any](items []T, query string, text func(T) string) []T {
	if strings.TrimFunc(query, isSpace) == "" {
		return slices.Clone(items)
	}
	type entry struct {
		item  T
		score int
	}
	var found []entry
	for _, item := range items {
		if m, ok := FuzzyMatch(text(item), query); ok {
			found = append(found, entry{item, m.Score})
		}
	}
	slices.SortStableFunc(found, func(a, b entry) int { return b.score - a.score })
	out := make([]T, len(found))
	for i, e := range found {
		out[i] = e.item
	}
	return out
}

// LineFilter is the lines that contain a query, found a slice at a time so a
// million of them never drops a frame. Call Update every frame: it goes back
// over nothing it has already read unless the query changes, and lines may be
// added at the end. The zero value is ready to use.
type LineFilter struct {
	found     []int
	query     string
	scannedTo int
	total     int
}

// Update reads up to budget more lines; zero means 50,000. It returns true once
// it has read them all.
func (f *LineFilter) Update(lines []string, query string, budget int) bool {
	if budget <= 0 {
		budget = 50_000
	}
	contains := func(i int) bool {
		_, ok := FindMatch(lines[i], query)
		return ok
	}
	if query != f.query || len(lines) < f.scannedTo {
		narrowing := f.query != "" && strings.HasPrefix(query, f.query) && len(lines) >= f.scannedTo &&
			caseMatters(query) == caseMatters(f.query)
		f.query = query
		if narrowing {
			// One more letter can only remove lines, so only the ones that
			// matched need reading again: this is what makes typing feel
			// instant.
			f.found = slices.DeleteFunc(f.found, func(i int) bool { return !contains(i) })
		} else {
			f.found, f.scannedTo = nil, 0
		}
	}
	f.total = len(lines)
	if query == "" {
		return true
	}
	for end := min(len(lines), f.scannedTo+budget); f.scannedTo < end; f.scannedTo++ {
		if contains(f.scannedTo) {
			f.found = append(f.found, f.scannedTo)
		}
	}
	return f.Done()
}

func (f *LineFilter) Done() bool { return f.query == "" || f.scannedTo >= f.total }

// Count is how many lines match so far. All of them, for an empty query.
func (f *LineFilter) Count() int {
	if f.query == "" {
		return f.total
	}
	return len(f.found)
}

// At is the line number of match i.
func (f *LineFilter) At(i int) int {
	if f.query == "" {
		return i
	}
	return f.found[i]
}
