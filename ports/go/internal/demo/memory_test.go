package demo

import (
	"encoding/json"
	"fmt"
	ui "github.com/profullstack/hqtui/ports/go"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

func memoryApp(name string, size float64) appMemory {
	return appMemory{Name: name, Bytes: size * gib, Processes: 1, Largest: size * gib}
}

func eventList(tracker *memoryTracker) (kinds, texts []string) {
	for _, event := range tracker.events {
		kinds, texts = append(kinds, event.kind), append(texts, event.text)
	}
	return
}

func memoryState(seconds float64) *state {
	s := newState(false, 1337)
	s.screen = memoryIndex
	s.memory = scenarioTracker(seconds, .5)
	s.memoryNow = seconds
	return s
}

func TestTypeScriptMemoryCells(t *testing.T) {
	raw, err := os.ReadFile("../../../conformance/fixtures/demo-memory.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Trace []struct {
			memorySnapshot
			Time  float64
			Clock string
		}
		Cases []struct {
			Now           float64
			Theme, Text   string
			Width, Height int
			Collapsed     bool
			Hashes        []uint32
		}
	}
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Cases) == 0 || len(fixture.Trace) == 0 || len(fixture.Trace[0].Apps) == 0 {
		t.Fatal("empty fixture")
	}
	for _, c := range fixture.Cases {
		t.Run(fmt.Sprintf("%s/%dx%d/%gs/%t", c.Theme, c.Width, c.Height, c.Now, c.Collapsed), func(t *testing.T) {
			s := newState(false, 1337)
			s.screen = memoryIndex
			s.collapse = c.Collapsed
			s.memoryNow = c.Now
			for _, reading := range fixture.Trace {
				if reading.Time <= c.Now {
					s.memory.record(reading.Time, reading.memorySnapshot, reading.Clock)
				}
			}
			render := ui.RenderToScreen
			if c.Collapsed {
				render = ui.RenderCollapsedToScreen
			}
			f := render(c.Width, c.Height, c.Theme, s.body)
			expected := strings.Split(c.Text, "\n")
			for y := 0; y < c.Height; y++ {
				hash := uint32(2166136261)
				add := func(v byte) { hash = (hash ^ uint32(v)) * 16777619 }
				for x := 0; x < c.Width; x++ {
					cell := f.Cell(x, y)
					for _, b := range []byte(cell.Char) {
						add(b)
					}
					add(0)
					for _, v := range []uint32{uint32(cell.Fg), uint32(cell.Bg), uint32(cell.Attrs)} {
						for i := 0; i < 4; i++ {
							add(byte(v >> (i * 8)))
						}
					}
				}
				if hash != c.Hashes[y] {
					t.Errorf("row %d\nTS: %s\nGO: %s", y, expected[y], f.Line(y))
				}
			}
		})
	}
}

func TestAppGrouping(t *testing.T) {
	const bundle = "/Applications/Google Chrome.app/Contents/"
	got := groupApps([]processMemory{
		{"Google", bundle + "MacOS/Google Chrome", 100, 0},
		{"Helper", bundle + "Frameworks/X.app/Contents/MacOS/Helper --type=renderer", 300, 0},
		{"node", "node a.js", 50, 0},
		{"[kthreadd]", "[kthreadd]", 0, 0},
	})
	if want := []appMemory{{"Google Chrome", 400, 2, 300}, {"node", 50, 1, 50}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v", got)
	}
	// What an app's processes share is counted once.
	got = groupApps([]processMemory{{"postgres", "postgres", 900, 800}, {"postgres", "postgres", 900, 800}, {"postgres", "postgres", 1000, 800}})
	if want := []appMemory{{"postgres", 1200, 3, 1000}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v", got)
	}
	for _, c := range [][3]string{
		{"vim", "vim /Applications/Foo.app/Contents/Info.plist", "vim"},
		{"vim", "/usr/bin/vim /Applications/Foo.app/Contents/Info.plist", "vim"},
		{"nginx:", "nginx: worker process", "nginx"},
		{"-zsh", "-zsh", "zsh"},
		{"next-server (v1", "next-server (v16.4.3)", "next-server"},
		{"node-MainThread", "node a.js", "node"},
		{"(sd-pam)", "(sd-pam)", "(sd-pam)"},
		{"", "", "-"},
	} {
		if got := appName(c[0], c[1]); got != c[2] {
			t.Errorf("%q %q: got %q", c[0], c[1], got)
		}
	}
	if got := bestName("Web Content", processName("/opt/Web Content -x")); got != "Web Content" {
		t.Errorf("got %q", got)
	}
}

func TestMemoryEventsLoggedOnce(t *testing.T) {
	kinds, texts := eventList(scenarioTracker(20, 1))
	if !reflect.DeepEqual(kinds, []string{"up", "high", "up", "crit"}) {
		t.Fatalf("got %v", kinds)
	}
	if !regexp.MustCompile(`^▲ chrome \+2\.[23] GiB$`).MatchString(texts[0]) || texts[1] != "● load nominal → high" {
		t.Fatalf("got %v", texts)
	}
}

func TestMemoryAppQuits(t *testing.T) {
	tracker := newMemoryTracker()
	record := func(from, to int, apps ...appMemory) {
		for i := from; i < to; i++ {
			tracker.record(float64(i), memorySnapshot{32 * gib, 8 * gib, apps}, "")
		}
	}
	record(0, 5, memoryApp("ffmpeg", 2), memoryApp("sh", 1))
	record(5, 15, memoryApp("sh", 1))
	if _, texts := eventList(tracker); !reflect.DeepEqual(texts, []string{"▼ ffmpeg -2.0 GiB"}) {
		t.Fatalf("got %v", texts)
	}
	record(15, 20, memoryApp("ffmpeg", 2), memoryApp("sh", 1))
	if kinds, _ := eventList(tracker); !reflect.DeepEqual(kinds, []string{"down", "up"}) {
		t.Fatalf("got %v", kinds)
	}
}

func TestMemoryReadings(t *testing.T) {
	tracker := newMemoryTracker()
	tracker.record(0, memorySnapshot{8 * gib, 2 * gib, nil}, "")
	tracker.record(2, memorySnapshot{8 * gib, 4 * gib, nil}, "")
	if tracker.used(1) != 3*gib || tracker.used(-5) != 2*gib || tracker.used(99) != 4*gib {
		t.Fatal("not interpolated")
	}
	for i := 3; i < 500; i++ {
		tracker.record(float64(i), memorySnapshot{8 * gib, float64(i), nil}, "")
	}
	if got := tracker.used(0); got != 468 {
		t.Fatalf("unbounded history: %v", got)
	}
	shared := newMemoryTracker()
	shared.record(0, memorySnapshot{8 * gib, 3 * gib, []appMemory{memoryApp("a", 2), memoryApp("b", 2)}}, "")
	if rows := shared.rows(0); len(rows) != 3 || rows[2].Name != systemGroup || rows[2].Bytes != 0 {
		t.Fatalf("got %v", rows)
	}
	for _, c := range []struct {
		value  float64
		digits int
		want   string
	}{{.25, 1, "0.3"}, {-.25, 1, "-0.3"}, {.125, 2, "0.13"}, {2.5, 0, "3"}, {.35, 1, "0.3"}} {
		if got := toFixed(c.value, c.digits); got != c.want {
			t.Errorf("toFixed(%v, %d) = %s", c.value, c.digits, got)
		}
	}
}

func TestMemoryCursorFollowsApp(t *testing.T) {
	s := memoryState(1)
	draw := func() *ui.RenderedScreen { return ui.RenderToScreen(150, 40, "dark", s.body) }
	draw()
	s.focused[memoryIndex] = "memory.apps"
	for range 8 {
		s.key("down", "")
	}
	draw()
	if s.memoryCursor.name != "node" {
		t.Fatalf("on %q", s.memoryCursor.name)
	}
	s.memory, s.memoryNow = scenarioTracker(22, .5), 22
	if f := draw(); s.memoryCursor.name != "node" || s.panes["memory.apps"].selected == 8 || !f.Contains("node · 4 processes") {
		t.Fatal("cursor did not follow its app")
	}
	// A filter that shrinks the list to the same app is not a move either.
	s.filter = "node"
	draw()
	s.filter = ""
	if draw(); s.memoryCursor.name != "node" {
		t.Fatalf("filter moved the cursor to %q", s.memoryCursor.name)
	}
}

func TestMemoryScreenEdges(t *testing.T) {
	s := memoryState(1)
	s.filter = "nothing-called-this"
	if !ui.RenderToScreen(150, 40, "dark", s.body).Contains("filter: nothing") {
		t.Fatal("filter not shown")
	}
	s = newState(true, 1337)
	s.screen = memoryIndex
	s.readMemory()
	if len(s.memory.samples) != 0 || !ui.RenderToScreen(150, 40, "dark", s.body).Contains("All quiet") {
		t.Fatal("real mode invented a reading")
	}
}

func TestMemoryKeys(t *testing.T) {
	s := newState(false, 1337)
	s.key("m", "m")
	if s.screen != memoryIndex || !ui.RenderToScreen(150, 40, "dark", s.render).Contains("Replay") {
		t.Fatal("m did not select the memory screen")
	}
	s.memory, s.memoryNow = scenarioTracker(20, .5), 20
	s.key("r", "r")
	if len(s.memory.samples) != 1 || len(s.memory.events) != 0 || s.memoryNow != 0 {
		t.Fatal("r did not replay")
	}
	s.key("0", "0")
	if s.screen != 9 {
		t.Fatal("0 moved")
	}
}
