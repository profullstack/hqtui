// Derived from ram, https://github.com/cesarferreira/ram
// Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md

package demo

import (
	"fmt"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
)

// Which app is eating the memory, and which is growing right now. Native
// counterpart of apps/demo/src/memory.ts.
//
// Derived from ram by Cesar Ferreira (MIT),
// https://github.com/cesarferreira/ram. This file is the model alone, with no
// drawing and no clock of its own: every time is passed in, so a recorded trace
// renders the same frame in every language the demo is ported to.

const (
	gib        = float64(1 << 30)
	memoryHigh = .85
	memoryCrit = .95
	// trendSpan is how many seconds the delta column and sparklines look back.
	trendSpan = 4
	// chartSpan is how many seconds the chart reaches back.
	chartSpan = 20
	// hotGrowth over trendSpan counts as an event.
	hotGrowth = .5 * gib
	// memoryLag is how far behind the newest sample the screen is drawn, so
	// there is always a sample on both sides to interpolate between: the bars
	// glide instead of stepping once a second, with no animation state to keep.
	memoryLag       = 1
	memoryKeep      = 30
	maxMemoryEvents = 100
	systemGroup     = "system"
)

// appMemory is every process of one app, added up.
type appMemory struct {
	Name      string
	Bytes     float64
	Processes int
	// Largest is what its largest single process holds.
	Largest float64
}

type memorySnapshot struct {
	Total, Used float64
	Apps        []appMemory
}

type memoryEvent struct {
	// born is tracker time, for the typing-in effect.
	born float64
	// kind is "up", "down" or a load.
	clock, kind, text string
}

func loadOf(ratio float64) string {
	if ratio >= memoryCrit {
		return "crit"
	}
	if ratio >= memoryHigh {
		return "high"
	}
	return "nominal"
}

// toFixed rounds exact ties away from zero, as JavaScript does. Go rounds them
// to even.
func toFixed(v float64, digits int) string {
	exact := strconv.FormatFloat(v, 'f', digits+30, 64)
	if strings.HasSuffix(exact, "5"+strings.Repeat("0", 29)) {
		v = math.Nextafter(v, math.Copysign(math.Inf(1), v))
	}
	return strconv.FormatFloat(v, 'f', digits, 64)
}

func signedGib(v float64) string {
	sign := "+"
	if v < 0 {
		sign = "-"
	}
	return sign + toFixed(math.Abs(v)/gib, 1)
}

func movedText(name string, delta float64) string {
	arrow := "▼"
	if delta > 0 {
		arrow = "▲"
	}
	return fmt.Sprintf("%s %s %s GiB", arrow, name, signedGib(delta))
}

// processName is the file name of argv[0].
func processName(command string) string {
	fields := strings.Fields(command)
	if len(fields) == 0 {
		return "-"
	}
	// Kernel threads are already bracketed names, not paths.
	if strings.HasPrefix(fields[0], "[") {
		return fields[0]
	}
	if base := fields[0][strings.LastIndex(fields[0], "/")+1:]; base != "" {
		return base
	}
	return fields[0]
}

// bestName takes the accounting name only when it extends the one from argv[0]:
// the first is truncated and the second splits at its first space.
func bestName(accounting, fromArgs string) string {
	if accounting != "" && (fromArgs == "" || fromArgs == "-" || len(accounting) > len(fromArgs) && strings.HasPrefix(accounting, fromArgs)) {
		return accounting
	}
	return fromArgs
}

// bundleName is the outermost `.app` bundle the executable sits in. A bundle
// named in a later argument is a file being opened, not the app doing the
// opening.
func bundleName(command string) string {
	if !strings.HasPrefix(command, "/") {
		return ""
	}
	for start := 1; ; {
		length := strings.Index(command[start:], "/")
		path := command[1:start]
		if length < 0 || strings.Contains(path, " -") || strings.Contains(path, " /") {
			return ""
		}
		end := start + length
		if name, ok := strings.CutSuffix(command[start:end], ".app"); ok && name != "" && strings.HasPrefix(command[end:], "/Contents/") {
			return name
		}
		start = end + 1
	}
}

// appName is the app a process belongs to. On macOS that is its bundle, so
// Chrome's helpers count as Chrome; elsewhere it is the name the process table
// already shows.
func appName(name, command string) string {
	app := bundleName(command)
	if app == "" {
		app = name
	}
	// Login shells ("-zsh"), titles ("nginx: worker"), and names the kernel cut
	// short mid-title ("next-server (v1") or a runtime added to ("node-MainThread").
	app = strings.TrimSuffix(strings.TrimPrefix(app, "-"), ":")
	app, _, _ = strings.Cut(app, " (")
	app = strings.TrimSuffix(app, "-MainThread")
	for _, v := range []string{app, name} {
		if v != "" {
			return v
		}
	}
	return "-"
}

// processMemory is one process, as a collector reads it. shared is how much of
// rss it shares with other processes, where that is known.
type processMemory struct {
	name, command string
	rss, shared   float64
}

func bySize(a, b appMemory) int {
	if a.Bytes != b.Bytes {
		if a.Bytes > b.Bytes {
			return -1
		}
		return 1
	}
	return strings.Compare(a.Name, b.Name)
}

// groupApps adds processes up into apps. Kernel threads hold nothing and are
// left out.
//
// What an app's processes share is counted once, not once each. Resident size
// alone has every postgres backend holding all of shared_buffers, and 500 of
// them holding several times the memory in the machine.
func groupApps(processes []processMemory) []appMemory {
	apps := map[string]*appMemory{}
	sharedBy := map[string]float64{}
	for _, p := range processes {
		if !(p.rss > 0) {
			continue
		}
		key := appName(p.name, p.command)
		app := apps[key]
		if app == nil {
			app = &appMemory{Name: key}
			apps[key] = app
		}
		app.Bytes += math.Max(0, p.rss-p.shared)
		app.Processes++
		app.Largest = math.Max(app.Largest, p.rss)
		sharedBy[key] = math.Max(sharedBy[key], math.Min(p.shared, p.rss))
	}
	out := make([]appMemory, 0, len(apps))
	for key, app := range apps {
		app.Bytes += sharedBy[key]
		out = append(out, *app)
	}
	slices.SortFunc(out, bySize)
	return out
}

type memorySample struct {
	time, used float64
	apps       map[string]appMemory
}

// appRow is one line of the list, as it stood at some moment.
type appRow struct {
	appMemory
	// delta is how much it grew (or shrank) over the last trendSpan seconds.
	delta float64
	// color is the order first seen in, so an app keeps its color when its rank
	// changes.
	color int
	// group is "system": memory in use that no process accounts for.
	group bool
}

// memoryMove is an app in the middle of a move, with the largest amount seen.
type memoryMove struct {
	event  *memoryEvent
	amount float64
}

type memoryTracker struct {
	total   float64
	events  []*memoryEvent
	samples []memorySample
	colors  map[string]int
	moves   map[string]*memoryMove
	load    string
}

func newMemoryTracker() *memoryTracker {
	return &memoryTracker{colors: map[string]int{}, moves: map[string]*memoryMove{}}
}

// record takes a reading at time seconds. clock is what the event log shows.
func (t *memoryTracker) record(time float64, snapshot memorySnapshot, clock string) {
	t.total = snapshot.Total
	apps := map[string]appMemory{}
	held := 0.
	sorted := slices.Clone(snapshot.Apps)
	slices.SortFunc(sorted, bySize)
	for _, app := range sorted {
		apps[app.Name] = app
		held += app.Bytes
		if _, ok := t.colors[app.Name]; !ok {
			t.colors[app.Name] = len(t.colors)
		}
	}
	// Shared pages count once per process in RSS, so apps can add up to more
	// than is in use; then nothing is left over for the system row.
	apps[systemGroup] = appMemory{Name: systemGroup, Bytes: math.Max(0, snapshot.Used-held)}
	t.samples = append(t.samples, memorySample{time, snapshot.Used, apps})
	for len(t.samples) > 2 && t.samples[1].time < time-memoryKeep {
		t.samples = t.samples[1:]
	}
	t.watch(time, clock)
}

func (t *memoryTracker) at(time float64, read func(memorySample) float64) float64 {
	s := t.samples
	if len(s) == 0 {
		return 0
	}
	for i := len(s) - 1; i >= 0; i-- {
		if s[i].time > time {
			continue
		}
		from := read(s[i])
		if i == len(s)-1 {
			return from
		}
		next := s[i+1]
		// The conversion forbids fused multiply-add, which would round
		// differently on arm64.
		return from + float64((read(next)-from)*((time-s[i].time)/math.Max(.001, next.time-s[i].time)))
	}
	return read(s[0])
}
func (t *memoryTracker) used(time float64) float64 {
	return t.at(time, func(s memorySample) float64 { return s.used })
}
func (t *memoryTracker) bytes(name string, time float64) float64 {
	return t.at(time, func(s memorySample) float64 { return s.apps[name].Bytes })
}
func (t *memoryTracker) delta(name string, time float64) float64 {
	return t.bytes(name, time) - t.bytes(name, time-trendSpan)
}

// rows is every app, largest first, then "system".
func (t *memoryTracker) rows(time float64) []appRow {
	if len(t.samples) == 0 {
		return nil
	}
	rows := []appRow{}
	for name, app := range t.samples[len(t.samples)-1].apps {
		app.Bytes = t.bytes(name, time)
		app.Largest = t.at(time, func(s memorySample) float64 { return s.apps[name].Largest })
		rows = append(rows, appRow{app, t.delta(name, time), t.colors[name], name == systemGroup})
	}
	slices.SortFunc(rows, func(a, b appRow) int {
		if a.group != b.group {
			if a.group {
				return 1
			}
			return -1
		}
		return bySize(a.appMemory, b.appMemory)
	})
	return rows
}

// watch logs an app once per move past hotGrowth, and every change of load.
func (t *memoryTracker) watch(time float64, clock string) {
	last := t.samples[len(t.samples)-1]
	// An app that has just quit is not in the newest sample, and quitting is
	// the biggest drop there is, so the samples still in view count too.
	names := []string{}
	for _, s := range t.samples {
		if s.time >= time-trendSpan {
			for name := range s.apps {
				if name != systemGroup {
					names = append(names, name)
				}
			}
		}
	}
	slices.Sort(names)
	for _, name := range slices.Compact(names) {
		delta := t.delta(name, time)
		move := t.moves[name]
		if move == nil {
			if math.Abs(delta) <= hotGrowth {
				continue
			}
			kind := "down"
			if delta > 0 {
				kind = "up"
			}
			event := &memoryEvent{time, clock, kind, movedText(name, delta)}
			t.moves[name] = &memoryMove{event, delta}
			t.push(event)
		} else if delta*move.amount > 0 && math.Abs(delta) > math.Abs(move.amount) {
			move.amount = delta
			move.event.text = movedText(name, delta)
		}
	}
	// Every move, not just the apps above: one that quit drops out of the
	// samples in view and would otherwise stay "moving" forever.
	maps.DeleteFunc(t.moves, func(name string, _ *memoryMove) bool {
		return math.Abs(t.delta(name, time)) < hotGrowth*.4
	})
	load := loadOf(last.used / math.Max(1, t.total))
	if t.load != "" && load != t.load {
		t.push(&memoryEvent{time, clock, load, fmt.Sprintf("● load %s → %s", t.load, load)})
	}
	t.load = load
}
func (t *memoryTracker) push(event *memoryEvent) {
	t.events = append(t.events, event)
	if len(t.events) > maxMemoryEvents {
		t.events = t.events[1:]
	}
}

// memorySpike is growth of gib starting at `at` and taking `seconds`.
type memorySpike struct{ at, seconds, gib float64 }

var memoryScript = []struct {
	name          string
	base, largest float64
	processes     int
	spikes        []memorySpike
}{
	{"chrome", 3.4, .7, 24, []memorySpike{{5, 1.4, 2.3}, {26, 1.1, -2.3}}},
	{"docker", 2, 1.4, 9, nil},
	{"code", 1.9, .7, 17, nil},
	{"postgres", 1.4, .5, 12, nil},
	{"rust-analyzer", .9, .9, 1, nil},
	{"slack", .7, .3, 6, nil},
	{"figma", .6, .4, 5, nil},
	{"claude", .6, .3, 7, nil},
	{"node", .5, .2, 4, []memorySpike{{16, 2.2, .9}, {34, 1.6, -.9}}},
	{"redis-server", .4, .4, 1, nil},
	{"spotify", .3, .2, 4, nil},
}

// Every spike has been undone by the end, so the script can start over unseen.
const scenarioSeconds = 45

func easeInOut(p float64) float64 {
	if p < .5 {
		return 4 * p * p * p
	}
	return 1 - math.Pow(-2*p+2, 3)/2
}

// memoryScenario is a scripted 18 GiB machine: chrome balloons at 5 s and the
// load goes high, node follows at 16 s and it goes crit, then both give it back.
func memoryScenario(seconds float64) memorySnapshot {
	t := math.Mod(seconds, scenarioSeconds)
	out := memorySnapshot{Total: 18 * gib, Used: 1.5 * gib}
	for i, app := range memoryScript {
		grown := 0.
		for _, spike := range app.spikes {
			grown += spike.gib * easeInOut(math.Max(0, math.Min(1, (t-spike.at)/spike.seconds)))
		}
		wobble := app.base * .008 * math.Sin(seconds*1.3+float64(i)*1.37)
		held := math.Floor((app.base+grown+wobble)*gib + .5)
		out.Apps = append(out.Apps, appMemory{app.name, held, app.processes, math.Floor((app.largest+grown)*gib + .5)})
		out.Used += held
	}
	return out
}

// scenarioTracker is a tracker already `seconds` into the script, for stills.
func scenarioTracker(seconds, step float64) *memoryTracker {
	tracker := newMemoryTracker()
	for i := 0; float64(i)*step <= seconds; i++ {
		t := float64(i) * step
		tracker.record(t, memoryScenario(t), fmt.Sprintf("12:00:%02d", int(t)%60))
	}
	return tracker
}
