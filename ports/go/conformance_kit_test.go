package hqtui

// The kit: motion, filtering, keymaps, Markdown, pixels and form controls,
// against every vector in kit.json.

import (
	"math"
	"reflect"
	"strings"
	"testing"
)

func kit(t *testing.T, section string) any {
	t.Helper()
	v := get(fixture(t, "kit"), section)
	if v == nil {
		t.Fatalf("kit.json has no %s", section)
	}
	return v
}

func near(t *testing.T, got float64, want any, what string) {
	t.Helper()
	if !(math.Abs(got-num(want)) < 1e-6) {
		t.Errorf("%s: got %v, want %v", what, got, want)
	}
}

func same(t *testing.T, got, want any, what string) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s:\n got %#v\nwant %#v", what, got, want)
	}
}

func strs(v any) []string {
	out := []string{}
	for _, s := range arr(v) {
		out = append(out, str(s))
	}
	return out
}

func ints(v any) []int {
	out := []int{}
	for _, n := range arr(v) {
		out = append(out, i(n))
	}
	return out
}

func kitKey(k string) InputEvent {
	name := k[strings.LastIndex(k, "+")+1:]
	e := InputEvent{Kind: EventKey, Name: name, Key: k, Ctrl: strings.HasPrefix(k, "ctrl+"), Alt: strings.HasPrefix(k, "alt+"), Shift: strings.HasPrefix(k, "shift+")}
	if k == "space" {
		e.Char = " "
	} else if name == k && len([]rune(k)) == 1 {
		e.Char = k
	}
	e.HasChar = e.Char != ""
	return e
}

func TestKitMotion(t *testing.T) {
	m := kit(t, "motion")
	easings := map[string]Easing{"linear": EaseLinear, "easeIn": EaseIn, "easeOut": EaseOut, "easeInOut": EaseInOut}
	for _, c := range arr(get(m, "easings")) {
		for _, at := range arr(get(c, "at")) {
			near(t, easings[str(get(c, "name"))](num(arr(at)[0])), arr(at)[1], str(get(c, "name")))
		}
	}
	run := func(c any, what string, value *float64, ops map[string]func(float64), moving func() bool) {
		for _, step := range arr(get(c, "steps")) {
			ops[str(get(step, "op"))](num(get(step, "value")))
			near(t, *value, get(step, "at"), what)
			same(t, moving(), boolean(get(step, "moving")), what)
		}
	}
	for _, c := range arr(get(m, "springs")) {
		option := func(key string) float64 {
			if p := optFloat(get(c, "options"), key); p != nil {
				return *p
			}
			return 0
		}
		s := NewSpring(0, SpringOptions{option("stiffness"), option("damping"), option("mass"), option("precision")})
		run(c, "spring", &s.Value, map[string]func(float64){
			"to": func(v float64) { s.To(v) }, "set": func(v float64) { s.Set(v) }, "update": func(v float64) { s.Update(v) },
		}, s.Moving)
	}
	for _, c := range arr(get(m, "transitions")) {
		o := get(c, "options")
		s := NewTransition(0, TransitionOptions{optFloat(o, "duration"), easings[str(get(o, "easing"))]})
		run(c, "transition "+str(get(o, "easing")), &s.Value, map[string]func(float64){
			"to": func(v float64) { s.To(v) }, "set": func(v float64) { s.Set(v) }, "update": func(v float64) { s.Update(v) },
		}, s.Moving)
	}
	for _, c := range arr(get(m, "fixedSteps")) {
		ticks := 0
		clock := NewFixedStep(func(float64) { ticks++ }, num(get(c, "rate")), num(get(c, "most")))
		for _, u := range arr(get(c, "updates")) {
			near(t, clock.Update(num(get(u, "seconds"))), get(u, "alpha"), "alpha")
			same(t, ticks, i(get(u, "ticks")), "ticks")
		}
	}
}

func TestKitFilter(t *testing.T) {
	f := kit(t, "filter")
	for _, c := range arr(get(f, "find")) {
		text, query := str(get(c, "text")), str(get(c, "query"))
		m, ok := FindMatch(text, query)
		same(t, ok, has(c, "match"), text+" find "+query)
		if want := get(c, "match"); ok && want != nil {
			same(t, text[:m.Start], str(get(want, "before")), text+" before "+query)
			same(t, text[m.Start:m.End], str(get(want, "matched")), text+" matched "+query)
		}
	}
	for _, c := range arr(get(f, "highlight")) {
		got := []any{}
		for _, s := range HighlightMatches(str(get(c, "text")), str(get(c, "query")), AT(AttrBold), Style{}) {
			got = append(got, []any{s.Text, s.Attrs != nil && s.Attrs.Has(AttrBold)})
		}
		same(t, got, get(c, "spans"), "highlight")
	}
	for _, c := range arr(get(f, "fuzzy")) {
		text, query := str(get(c, "text")), str(get(c, "query"))
		m, ok := FuzzyMatch(text, query)
		same(t, ok, has(c, "match"), text+" fuzzy "+query)
		if want := get(c, "match"); ok && want != nil {
			same(t, m.Score, i(get(want, "score")), text+" score "+query)
			before := []string{}
			for _, at := range m.Indices {
				before = append(before, text[:at])
			}
			same(t, before, strs(get(want, "before")), text+" indices "+query)
		}
	}
	for _, c := range arr(get(f, "fuzzyFilter")) {
		got := FuzzyFilter(strs(get(c, "items")), str(get(c, "query")), func(s string) string { return s })
		same(t, got, strs(get(c, "out")), "fuzzyFilter "+str(get(c, "query")))
	}
	lines := strs(get(f, "lines"))
	var filter LineFilter
	for _, c := range arr(get(f, "lineFilter")) {
		what := "lineFilter " + str(get(c, "query"))
		same(t, filter.Update(lines, str(get(c, "query")), i(get(c, "budget"))), boolean(get(c, "done")), what)
		same(t, filter.Count(), i(get(c, "count")), what)
		if filter.Count() > 0 {
			same(t, filter.At(0), i(get(c, "first")), what)
			same(t, filter.At(filter.Count()-1), i(get(c, "last")), what)
		}
	}
}

func TestKitFoldKeepsItsPlace(t *testing.T) {
	// The kelvin sign is three bytes and lowercases to one.
	text := "3 \u212am İ ok"
	if m, ok := FindMatch(text, "ok"); !ok || text[m.Start:m.End] != "ok" {
		t.Fatalf("got %v", m)
	}
	if got := HighlightMatches(text, "km", AT(AttrBold), Style{}); got.Text() != text || got[1].Text != "\u212am" {
		t.Fatalf("got %v", got)
	}
	if m, ok := FuzzyMatch(text, "kok"); !ok || text[m.Indices[2]:] != "k" {
		t.Fatalf("got %v", m)
	}
}

func TestKitKeymap(t *testing.T) {
	k := kit(t, "keymap")
	var bindings []Binding
	for _, b := range arr(get(k, "bindings")) {
		keys := strs(get(b, "keys"))
		if one := str(get(b, "keys")); one != "" {
			keys = []string{one}
		}
		bindings = append(bindings, Binding{Keys: keys, Action: str(get(b, "action")), Help: str(get(b, "help")), Scope: str(get(b, "scope"))})
	}
	for _, c := range arr(get(k, "cases")) {
		keys := NewKeymap(bindings...)
		for _, scope := range strs(get(c, "disabled")) {
			keys.SetScope(scope, false)
		}
		scopes := strs(get(c, "scopes"))
		for _, m := range arr(get(c, "matches")) {
			same(t, keys.Match(kitKey(str(get(m, "key"))), scopes...), str(get(m, "action")), strings.Join(scopes, " ")+": "+str(get(m, "key")))
		}
		var help []HelpEntry
		for _, h := range arr(get(c, "help")) {
			help = append(help, HelpEntry{str(get(h, "keys")), str(get(h, "help"))})
		}
		same(t, keys.Help(scopes...), help, "help")
	}
	off := NewKeymap(Binding{Keys: []string{"a"}, Action: "x", Help: "X", When: func() bool { return false }})
	if off.Match(kitKey("a")) != "" || off.Help() != nil {
		t.Error("When ignored")
	}
}
