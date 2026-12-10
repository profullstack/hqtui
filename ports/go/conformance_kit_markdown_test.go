package hqtui

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestKitMarkdown(t *testing.T) {
	for _, c := range arr(kit(t, "markdown")) {
		source, width := str(get(c, "source")), i(get(c, "width"))
		lines := MarkdownLines(source, width, ResolveTheme(str(get(c, "theme"))))
		got := [][]any{}
		for _, line := range lines {
			spans := []any{}
			for _, span := range line {
				zero, none := DefaultColor, AttrNone
				s := span.Style.over(Style{&zero, &zero, &none})
				spans = append(spans, []any{span.Text, float64(*s.Fg), float64(*s.Bg), float64(*s.Attrs)})
			}
			got = append(got, spans)
		}
		want := arr(get(c, "lines"))
		for n := 0; n < max(len(got), len(want)); n++ {
			var g, w any
			if n < len(got) {
				g = any([]any(got[n]))
			}
			if n < len(want) {
				w = want[n]
			}
			if !reflect.DeepEqual(g, w) {
				t.Errorf("%q at %d, line %d:\n got %v\nwant %v", source, width, n, g, w)
				break
			}
		}
	}
}

// None of these may hang, overflow the stack or panic.
func TestKitMarkdownHostileInput(t *testing.T) {
	many := func(piece string) string { return strings.Repeat(piece, 5000) }
	started := time.Now()
	for _, source := range []string{
		many("*"), many("*a "), many("*a **b "), many("*a **b ") + "x" + many(" b** a*"), many("["), many("[a]("),
		many("[") + "](" + many("a"), many("`a``b"), many("> "), many("> a\n>"), many("|"), many("a|") + "\n" + many("-|"),
		many("\\"), many("- "), many("👨‍👩‍👧*"), many("_a_"), many("a\n"), many("a\x00b\\|"),
		"a\u0085b\ufeff*c\u2028* _é_ ~~日~~ \xff\xfe*\xff*", "[a](\x00", "`", "![", "[]()", "\\",
	} {
		for _, width := range []int{1, 2, 40} {
			MarkdownLines(source, width, ResolveTheme("dark"))
		}
	}
	if took := time.Since(started); took > 30*time.Second {
		t.Errorf("took %v", took)
	}
}

func TestKitMarkdownNarrowsTheWidest(t *testing.T) {
	for _, c := range []struct {
		in   []int
		room int
		want []int
	}{{[]int{3, 9, 9}, 15, []int{3, 6, 6}}, {[]int{3, 9, 9}, 14, []int{3, 5, 6}}, {[]int{4, 4}, 99, []int{4, 4}}, {[]int{4, 4}, 1, []int{1, 1}}} {
		narrowColumns(c.in, c.room)
		same(t, c.in, c.want, fmt.Sprint(c.room))
	}
}
