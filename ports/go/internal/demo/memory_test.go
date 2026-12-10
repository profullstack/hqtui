package demo

// The memory screen: its cells against the TypeScript reference, then its model.

import (
	"encoding/json"
	"fmt"
	ui "github.com/profullstack/hqtui/ports/go"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	testMiB = 1024
	testGiB = 1024 * testMiB
)

type memoryFixture struct {
	Trace []reading
	Cases []struct {
		Readings, LogBack, Width, Height    int
		Picked, Filter, Source, Theme, Text string
		Collapsed                           bool
		Hashes                              []uint32
	}
}

func loadMemoryFixture(t *testing.T) memoryFixture {
	t.Helper()
	raw, err := os.ReadFile("../../../conformance/fixtures/demo-memory.json")
	if err != nil {
		t.Fatal(err)
	}
	var f memoryFixture
	if err = json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Trace) == 0 || len(f.Cases) == 0 {
		t.Fatal("empty fixture")
	}
	return f
}

func memoryState(real bool, m *memoryModel) *state {
	s := &state{sample: loadSample(true), real: real, screen: memoryScreenIndex, panes: map[string]*pane{}, focused: map[int]string{}, memory: m}
	return s
}

func memoryFrame(s *state, width, height int, theme string) *ui.RenderedScreen {
	if s.collapse {
		return ui.RenderCollapsedToScreen(width, height, theme, s.body)
	}
	return ui.RenderToScreen(width, height, theme, s.body)
}

// told is a model with the first steps readings of the story in it.
func told(steps int) *memoryModel {
	m := newMemoryModel()
	for i := 0; i < steps; i++ {
		m.observe(storyReading(i))
	}
	return m
}

func TestMemoryScreenCells(t *testing.T) {
	fixture := loadMemoryFixture(t)
	for _, c := range fixture.Cases {
		t.Run(fmt.Sprintf("%d/%s/%dx%d/%v", c.Readings, c.Theme, c.Width, c.Height, c.Collapsed), func(t *testing.T) {
			m := newMemoryModel()
			for _, r := range fixture.Trace[:c.Readings] {
				m.observe(r)
			}
			m.picked = c.Picked
			s := memoryState(!strings.HasPrefix(c.Source, "simulated"), m)
			s.filter = c.Filter
			s.collapse = c.Collapsed
			s.memoryPane("memory.apps", 0)
			s.memoryPane("memory.log", len(m.log)).offset = c.LogBack
			f := memoryFrame(s, c.Width, c.Height, c.Theme)
			expected := strings.Split(c.Text, "\n")
			if len(c.Hashes) != c.Height {
				t.Fatalf("%d hashes for %d rows", len(c.Hashes), c.Height)
			}
			for y, want := range c.Hashes {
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
				if hash != want {
					t.Errorf("row %d\nTS: %s\nGO: %s", y, expected[y], f.Line(y))
				}
			}
		})
	}
}

func TestStoryIsTheRecordedTrace(t *testing.T) {
	for step, want := range loadMemoryFixture(t).Trace {
		if got := storyReading(step); !reflect.DeepEqual(got, want) {
			t.Fatalf("step %d: %+v, want %+v", step, got, want)
		}
	}
}

// --------------------------------------------------------------------- model

// feed is one reading of a 16 GiB machine: seconds, GiB used, and MiB for each
// app.
func feed(m *memoryModel, seconds int64, usedGiB float64, held map[string]int64) {
	r := reading{At: seconds * 1000, TotalKiB: 16 * testGiB, UsedKiB: int64(usedGiB*testGiB + .5)}
	for name, mib := range held {
		r.Apps = append(r.Apps, appReading{Name: name, KiB: mib * testMiB, Processes: 1, Resident: mib * testMiB})
	}
	m.observe(r)
}

func expect[T any](t *testing.T, got, want T) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func said(m *memoryModel) []string {
	out := []string{}
	for _, line := range m.log {
		out = append(out, line.text)
	}
	return out
}

func names(apps []*memoryApp) []string {
	out := []string{}
	for _, app := range apps {
		out = append(out, app.name)
	}
	return out
}

func TestMemoryBiggestFirstTiesByCodePoint(t *testing.T) {
	m := newMemoryModel()
	feed(m, 0, 4, map[string]int64{"b": 100, "small": 10, "\U0001F600": 100, "～": 100, "a": 100})
	expect(t, names(m.apps), []string{"a", "b", "～", "\U0001F600", "small"})
}

func TestMemoryGrowthIsOverTheLastMinute(t *testing.T) {
	m := newMemoryModel()
	for at := int64(0); at <= 200; at += 10 {
		feed(m, at, 4, map[string]int64{"app": 1000 + at})
	}
	expect(t, m.apps[0].change, 60*testMiB)
	expect(t, m.apps[0].heading(), 1)

	wobbly := newMemoryModel()
	feed(wobbly, 0, 4, map[string]int64{"app": 4000})
	feed(wobbly, 10, 4, map[string]int64{"app": 4100})
	if text, _ := wobbly.headline(); !strings.Contains(text, "Nothing is growing") {
		t.Error(text)
	}
}

func TestMemoryLog(t *testing.T) {
	climb := newMemoryModel()
	for at := int64(0); at <= 100; at += 2 {
		feed(climb, at, 4, map[string]int64{"app": 1000 + at*40})
	}
	expect(t, said(climb), []string{"app grew 3.9 GiB in 1m 40s, now 4.9 GiB"})

	round := newMemoryModel()
	for at := int64(0); at <= 20; at++ {
		mib := 1000 + at*100
		if at > 10 {
			mib = 2000 - (at-10)*150
		}
		feed(round, at, 4, map[string]int64{"app": mib})
	}
	expect(t, len(round.log), 2)
	expect(t, round.log[0].kind, logUp)
	expect(t, round.log[1].kind, logDown)

	visit := newMemoryModel()
	feed(visit, 0, 4, map[string]int64{"old": 900, "small": 20})
	feed(visit, 2, 5, map[string]int64{"old": 900, "young": 800})
	feed(visit, 4, 4, map[string]int64{"old": 900})
	expect(t, said(visit), []string{"young opened, now 800 MiB", "young quit holding 800 MiB"})

	levels := newMemoryModel()
	for i, gib := range []float64{8, 13.7, 13.5, 13.7, 13.5, 15.2, 14.9, 14, 12, 8} {
		feed(levels, int64(i*2), gib, map[string]int64{"app": 100})
	}
	expect(t, said(levels), []string{
		"Memory is tight, 86% used", "Memory is nearly full, 95% used",
		"Memory is easing, 88% used", "Memory has recovered, 75% used",
	})
}

func TestMemoryIgnoresRepeatsAndEmptyReadings(t *testing.T) {
	m := newMemoryModel()
	feed(m, 0, 4, map[string]int64{"app": 100})
	feed(m, 0, 4, map[string]int64{"app": 200})
	feed(m, 2, 4, nil)
	expect(t, m.count, 1)
	expect(t, m.apps[0].kib, 100*testMiB)
}

func TestMemoryOutlook(t *testing.T) {
	m := newMemoryModel()
	for at := int64(0); at <= 60; at += 2 {
		feed(m, at, 8+float64(at)/30, map[string]int64{"app": 100})
	}
	expect(t, m.outlook(), "full in about 3m at this pace")
	tiny := newMemoryModel()
	for at := int64(0); at <= 60; at += 2 {
		tiny.observe(reading{At: at * 1000, TotalKiB: 50, UsedKiB: 10, Apps: []appReading{{Name: "a", KiB: 1}}})
	}
	expect(t, tiny.outlook(), "")
}

func TestMemoryColorsStayUntilABiggerAppNeedsOne(t *testing.T) {
	m := newMemoryModel()
	held := map[string]int64{"a": 600, "b": 500, "c": 400, "d": 300, "e": 200, "f": 100}
	feed(m, 0, 4, held)
	held["a"], held["new"] = 50, 900
	feed(m, 2, 4, held)
	expect(t, m.slots, []string{"new", "b", "c", "d", "e", "f"})
	expect(t, m.strata[0].owners, []string{"a", "b", "c", "d", "e", "f"})
}

func TestMemoryWords(t *testing.T) {
	for kib, want := range map[int64]string{0: "0 KiB", 1023: "1023 KiB", 312 * testMiB: "312 MiB", testGiB - 1: "1.0 GiB", testGiB * 21 / 10: "2.1 GiB", 1536 * testGiB: "1.5 TiB"} {
		expect(t, sizeText(kib), want)
	}
	for ms, want := range map[int64]string{59_999: "59s", 60_000: "1m", 245_000: "4m 5s", 3_723_000: "1h 2m"} {
		expect(t, spanText(ms), want)
	}
	expect(t, timeOfDay(3_600_000, -30), "00:30:00")
	expect(t, timeOfDay(90_061_000, 0), "01:01:01")
	expect(t, percentOf(1, 200), 1)
	expect(t, percentOf(1, 0), 0)
}

func TestMemoryPickFollowsItsApp(t *testing.T) {
	m := newMemoryModel()
	feed(m, 0, 4, map[string]int64{"alpha": 300, "beta": 200, "gamma": 100})
	expect(t, m.followPick(m.apps, 0), 0)
	expect(t, m.followPick(m.apps, 1), 1)
	feed(m, 2, 4, map[string]int64{"alpha": 300, "beta": 50, "gamma": 100})
	expect(t, m.followPick(m.apps, 1), 2)
	m.followPick(m.matching("ALP"), 2)
	expect(t, m.picked, "beta")
	feed(m, 4, 4, map[string]int64{"alpha": 300, "gamma": 100})
	m.followPick(m.apps, 0)
	expect(t, m.picked, "alpha")
}

// -------------------------------------------------------------------- screen

func TestMemoryKeyPlaceAndRestart(t *testing.T) {
	expect(t, screens[len(screens)-1], "memory")
	expect(t, index(screens, "memory"), memoryScreenIndex)
	s := newState(false, 1)
	s.key("m", "m")
	expect(t, s.screen, memoryScreenIndex)
	s.playStory()
	expect(t, s.memory.count, storyPrelude+1)
	s.key("r", "r")
	expect(t, s.memory.count, storyPrelude)
}

func TestMemoryRealModeInventsNothing(t *testing.T) {
	s := newState(true, 1)
	s.key("m", "m")
	s.key("r", "r")
	text := memoryFrame(s, 120, 40, "dark").Text()
	if !strings.Contains(text, "Waiting for the first reading") {
		t.Error(text)
	}
	for _, word := range []string{"invented", "GiB", "%"} {
		if strings.Contains(text, word) {
			t.Errorf("real mode says %q", word)
		}
	}
}

func TestMemoryArrowsClicksAndFilter(t *testing.T) {
	s := memoryState(false, told(60))
	memoryFrame(s, 120, 40, "dark")
	for i := 0; i < 5; i++ {
		s.key("down", "")
	}
	memoryFrame(s, 120, 40, "dark")
	picked := s.memory.apps[5].name
	expect(t, s.memory.picked, picked)
	// A filter that leaves one other app must not steal the pick.
	s.filter = "WEATHER"
	memoryFrame(s, 120, 40, "dark")
	memoryFrame(s, 120, 40, "dark")
	expect(t, s.memory.picked, picked)
	s.filter = ""
	f := memoryFrame(s, 120, 40, "dark")
	x, y, found := f.Find("teatimer")
	if !found {
		t.Fatal("teatimer is not listed")
	}
	for _, r := range f.Regions {
		if r.OnClick != nil && r.Rect.Contains(x, y) {
			r.OnClick(x-r.Rect.X, y-r.Rect.Y, "left")
		}
	}
	memoryFrame(s, 120, 40, "dark")
	expect(t, s.memory.picked, "teatimer")
	s.filter = "zzz"
	if !memoryFrame(s, 120, 40, "dark").Contains("No app has that in its name") {
		t.Error("no word about an empty filter")
	}
}

func TestMemoryLogScrollsBack(t *testing.T) {
	s := memoryState(false, told(storyNight))
	f := memoryFrame(s, 120, 30, "dark")
	for _, r := range f.Regions {
		if s.focused[s.screen] != "memory.log" && r.OnClick != nil {
			r.OnClick(0, 0, "left")
		}
	}
	expect(t, s.focused[s.screen], "memory.log")
	s.key("up", "")
	expect(t, s.panes["memory.log"].offset, 1)
	s.key("home", "")
	memoryFrame(s, 120, 30, "dark")
	expect(t, s.panes["memory.log"].offset, len(s.memory.log)-1)
}

func TestMemoryEveryThemeSizeAndBorderMode(t *testing.T) {
	for _, theme := range themes {
		for _, size := range [][2]int{{1, 1}, {2, 2}, {10, 4}, {40, 12}, {80, 16}, {100, 24}, {300, 60}} {
			for _, steps := range []int{0, 1, storyClimax} {
				for _, collapse := range []bool{false, true} {
					s := memoryState(false, told(steps))
					s.collapse = collapse
					memoryFrame(s, size[0], size[1], theme)
				}
			}
		}
	}
}

func TestStoryHasEverythingInIt(t *testing.T) {
	kinds := []logKind{}
	for _, line := range told(storyNight * 2).log {
		kinds = append(kinds, line.kind)
	}
	for _, kind := range []logKind{logUp, logDown, logGone, logTight, logFull, logCalm} {
		if !slices.Contains(kinds, kind) {
			t.Errorf("the story never gets %s", kind)
		}
	}
}

// ------------------------------------------------------------------ readings

func TestAppsCountSharedPagesOnce(t *testing.T) {
	status := "Name:\tpostgres\nVmRSS:\t 8024000 kB\nRssAnon:\t 4000 kB\nRssFile:\t 20000 kB\nRssShmem:\t 8000000 kB\n"
	worker, ok := parseStatus(status, "postgres: worker\x00")
	if !ok {
		t.Fatal("a worker was left out")
	}
	want := []appReading{{Name: "postgres", KiB: 500*4000 + 20_000 + 8_000_000, Processes: 500, Resident: 500 * 8_024_000}}
	workers := make([]processMemory, 500)
	for i := range workers {
		workers[i] = worker
	}
	expect(t, groupApps(workers), want)
}

func TestAppsKernelThreadsAndOldKernels(t *testing.T) {
	if _, ok := parseStatus("Name:\tkworker/0:1\nState:\tI (idle)\n", ""); ok {
		t.Error("a kernel thread has no memory")
	}
	vim, _ := parseStatus("Name:\tvim\nVmRSS:\t 900 kB\n", "vim\x00")
	expect(t, vim, processMemory{name: "vim", own: 900})
}

func TestAppsLinuxNames(t *testing.T) {
	for _, c := range [][3]string{
		{"chrome", "/opt/google/chrome/chrome --type=renderer --foo", "chrome"},
		{"postgres", "postgres: checkpointer ", "postgres"},
		{"nginx", "nginx: worker process\x00", "nginx"},
		{"zsh", "-zsh\x00", "zsh"},
		{"slack", "/proc/self/exe\x00--type=utility\x00", "slack"},
		{"Web Content", "Web\x00", "Web Content"},
		{"bash", "", "bash"},
		{"next-server (v1", "next-server (v16.2.0)\x00", "next-server"},
	} {
		expect(t, linuxName(c[0], c[1]), c[2])
	}
}

func TestAppsNoProcessesIsNoReading(t *testing.T) {
	if takeReading(nil, 1024, 10, time.Now()) != nil || takeReading([]processMemory{{name: "a", own: 1}}, 0, 0, time.Now()) != nil {
		t.Error("made up a reading")
	}
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.FixedZone("", -5400))
	r := takeReading([]processMemory{{name: "a", own: 1}}, 2048, 1536, at)
	expect(t, *r, reading{At: at.UnixMilli(), Zone: -90, TotalKiB: 2, UsedKiB: 2, Apps: []appReading{{Name: "a", KiB: 1, Processes: 1, Resident: 1}}})
}

func TestAppsThisVeryProcessIsRead(t *testing.T) {
	status := readFile("/proc/self/status")
	if status == "" {
		t.Skip("needs procfs")
	}
	mine, _ := parseStatus(status, readFile("/proc/self/cmdline"))
	c := newCollector()
	c.sample["memory"] = object{"total": 16. * testGiB * 1024, "used": 4. * testGiB * 1024}
	c.processes(0)
	if c.reading == nil || !slices.ContainsFunc(c.reading.Apps, func(a appReading) bool { return a.Name == mine.name && a.KiB > 0 }) {
		t.Errorf("%q is not in the reading", mine.name)
	}
}
