package hqtui

import (
	"slices"
	"strings"
)

// Named key bindings with scopes, and the help text that comes free with them.
//
//	keys := hqtui.NewKeymap(
//		hqtui.Binding{Keys: []string{"ctrl+s"}, Action: "save", Help: "Save"},
//		hqtui.Binding{Keys: []string{"x", "delete"}, Action: "remove", Help: "Remove", Scope: "list"},
//	)
//	app.OnKey(func(e hqtui.InputEvent) {
//		switch keys.Match(e, "list") {
//		case "save":
//		}
//	})

// GlobalScope is where a binding lives unless it says otherwise.
const GlobalScope = "global"

type Binding struct {
	Keys   []string
	Action string
	// Help is what it does. Bindings without it are not listed.
	Help string
	// Scope is where it applies. Empty means GlobalScope.
	Scope string
	// When skips the binding, and leaves it out of the help, while it returns
	// false.
	When func() bool
}

type HelpEntry struct {
	Keys string
	Help string
}

type Keymap struct {
	bindings []Binding
	disabled map[string]bool
}

func NewKeymap(bindings ...Binding) *Keymap {
	return &Keymap{bindings: bindings, disabled: map[string]bool{}}
}

// active is the bindings live in scopes, innermost scope first.
func (k *Keymap) active(scopes []string) []Binding {
	if !slices.Contains(scopes, GlobalScope) {
		scopes = append(slices.Clone(scopes), GlobalScope)
	}
	var out []Binding
	for _, scope := range scopes {
		if k.disabled[scope] {
			continue
		}
		for _, b := range k.bindings {
			in := b.Scope
			if in == "" {
				in = GlobalScope
			}
			if in == scope && (b.When == nil || b.When()) {
				out = append(out, b)
			}
		}
	}
	return out
}

// Match is the action for a key, or "". Scopes are tried innermost first, so a
// list can take a key its screen also uses. GlobalScope is tried last unless it
// is named.
func (k *Keymap) Match(event InputEvent, scopes ...string) string {
	for _, b := range k.active(scopes) {
		for _, key := range b.Keys {
			if MatchKey(event, key) {
				return b.Action
			}
		}
	}
	return ""
}

// Help is what the keys do here. A key an inner scope took over is listed once,
// as that.
func (k *Keymap) Help(scopes ...string) []HelpEntry {
	taken := map[string]bool{}
	var out []HelpEntry
	for _, b := range k.active(scopes) {
		var keys []string
		for _, key := range b.Keys {
			if !taken[key] {
				keys = append(keys, key)
			}
		}
		for _, key := range keys {
			taken[key] = true
		}
		if b.Help != "" && len(keys) > 0 {
			out = append(out, HelpEntry{Keys: strings.Join(keys, "/"), Help: b.Help})
		}
	}
	return out
}

// SetScope switches a whole scope on or off, e.g. every shortcut while a text
// field has the keys.
func (k *Keymap) SetScope(scope string, enabled bool) { k.disabled[scope] = !enabled }
