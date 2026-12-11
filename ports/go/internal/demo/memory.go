package demo

// What the memory screen knows: readings go in, rows, sentences and log lines
// come out. Native counterpart of apps/demo/src/memory/model.ts. There is no
// clock and no randomness in here, and every quantity is a whole number of KiB
// or milliseconds, so one recorded trace gives the same answers as it does
// there.

import (
	"fmt"
	"slices"
	"strings"
)

// appReading is one app at one moment: every process of one program, added up.
type appReading struct {
	Name string `json:"name"`
	// KiB is the memory it holds, with pages its processes share counted once
	// where the platform can tell.
	KiB       int64 `json:"kib"`
	Processes int   `json:"processes"`
	// Resident is what its processes report one by one, shared pages counted
	// every time.
	Resident int64 `json:"resident"`
}

// reading is the machine at one moment.
type reading struct {
	// At is milliseconds since the epoch; Zone is minutes east of UTC.
	At       int64        `json:"at"`
	Zone     int64        `json:"zone"`
	TotalKiB int64        `json:"totalKib"`
	UsedKiB  int64        `json:"usedKib"`
	Apps     []appReading `json:"apps"`
}

type logKind string

const (
	logUp    logKind = "up"
	logDown  logKind = "down"
	logGone  logKind = "gone"
	logTight logKind = "tight"
	logFull  logKind = "full"
	logCalm  logKind = "calm"
)

type logLine struct {
	at, zone int64
	kind     logKind
	text     string
}

// swing is one app moving a lot in one direction, which is one line in the log
// however long it lasts.
type swing struct {
	direction    int64
	from, fromAt int64
	best         int64
	// The size at which it last made real progress, and when.
	mark, markAt int64
	line         *logLine
}

type memoryApp struct {
	name          string
	kib, resident int64
	processes     int
	// Recent sizes, oldest first. The last one belongs to the newest reading.
	trail []int64
	// It was not there when watching began, so all of it is growth.
	opened bool
	// The extremes since it last settled, which a swing is measured from.
	low, lowAt, high, highAt int64
	// The extremes since it was first seen.
	most, least int64
	// Change over the last minute, or since it was first seen.
	change int64
	swing  *swing
}

// stratum is one column of the history picture.
type stratum struct {
	used, total int64
	// The size of the app in each color slot, zero for an empty slot.
	bands []int64
	// Whose colors they were then. A color can pass to another app later.
	owners []string
}

type memoryModel struct {
	zone, total, used int64
	// When each recent reading was taken, oldest first.
	times []int64
	// How many readings there have been in all.
	count int
	// Biggest first.
	apps   []*memoryApp
	strata []stratum
	// Which app owns each color, "" for none.
	slots []string
	// 0 roomy, 1 filling up, 2 tight, 3 nearly full.
	level int
	log   []*logLine
	// The app the user chose, by name, so it survives reordering.
	picked string
	// The names on screen and the row that was lit, as of the last frame.
	listed []string
	lit    int
}

const (
	// How far back "growing" looks.
	memoryWindowMs = 60_000
	// Filling up further off than this is not worth a worry yet.
	memorySoonMs = 900_000
	// A swing is over once it has gone this long without getting anywhere.
	memoryQuietMs = 20_000
	// Readings kept, which is also the widest the history picture gets.
	memoryKept    = 240
	memoryLogKept = 200
	memorySlots   = 6
	// An app keeps its color until it falls out of the biggest eight...
	memorySlotKeepers = 8
	// ...or one of the biggest five needs it.
	memorySlotTakers = 5
	// A level is only left this far below where it began, so it cannot flicker.
	memorySlack = 30
)

// Per mille of the machine at which it fills up, gets tight, and is nearly full.
var memoryLevels = [3]int64{700, 850, 940}
var memoryLevelWords = [4]string{"roomy", "filling up", "tight", "nearly full"}

func newMemoryModel() *memoryModel {
	return &memoryModel{slots: make([]string, memorySlots)}
}

// observe puts one reading in. The same reading twice, or an empty one, changes
// nothing.
func (m *memoryModel) observe(r reading) {
	if r.TotalKiB <= 0 || len(r.Apps) == 0 {
		return
	}
	if m.count > 0 && r.At == m.newest() {
		return
	}
	m.zone, m.total, m.used = r.Zone, r.TotalKiB, r.UsedKiB
	m.count++
	m.times = keep(m.times, r.At, memoryKept)
	m.observeApps(r)
	m.assignSlots()
	m.strata = keep(m.strata, m.stratum(), memoryKept)
	m.observeLevel()
}

// observeReading is for the collector's, which has none until it has read the
// processes.
func (s *state) observeReading(r *reading) {
	if r != nil {
		s.memory.observe(*r)
	}
}

func keep[T any](list []T, item T, limit int) []T {
	list = append(list, item)
	if len(list) > limit {
		list = list[1:]
	}
	return list
}

func (m *memoryModel) newest() int64 { return m.times[len(m.times)-1] }

// bigStep is how much change counts as "a lot" here: a fortieth of the machine,
// within reason.
func (m *memoryModel) bigStep() int64 { return max(65_536, min(1_048_576, m.total/40)) }

func (m *memoryModel) observeApps(r reading) {
	before := map[string]*memoryApp{}
	for _, app := range m.apps {
		before[app.name] = app
	}
	now := make([]*memoryApp, 0, len(r.Apps))
	for _, entry := range r.Apps {
		app := before[entry.Name]
		if app == nil {
			app = newMemoryApp(entry, r.At, m.count > 1)
		}
		delete(before, entry.Name)
		m.updateApp(app, entry, r.At)
		now = append(now, app)
	}
	// Whatever is left was there last time and is not now.
	for _, app := range m.apps {
		if before[app.name] != nil && app.kib >= m.bigStep() {
			m.say(logGone, app.name+" quit holding "+sizeText(app.kib))
		}
	}
	// Biggest first; a tie goes by name. Go compares strings a byte at a time,
	// which for UTF-8 is the reference's code point order.
	slices.SortStableFunc(now, func(a, b *memoryApp) int {
		if a.kib != b.kib {
			if a.kib > b.kib {
				return -1
			}
			return 1
		}
		return strings.Compare(a.name, b.name)
	})
	m.apps = now
}

func newMemoryApp(entry appReading, at int64, opened bool) *memoryApp {
	start := entry.KiB
	if opened {
		start = 0
	}
	return &memoryApp{name: entry.Name, opened: opened, low: start, lowAt: at, high: start, highAt: at, most: entry.KiB, least: entry.KiB}
}

func (m *memoryModel) updateApp(app *memoryApp, entry appReading, at int64) {
	app.kib, app.processes, app.resident = entry.KiB, entry.Processes, entry.Resident
	app.most = max(app.most, app.kib)
	app.least = min(app.least, app.kib)
	app.trail = keep(app.trail, app.kib, memoryKept)
	app.change = m.changeOf(app)
	m.followSwing(app, at)
}

// changeOf is the size now, less the size a minute ago, or less the oldest size
// known.
func (m *memoryModel) changeOf(app *memoryApp) int64 {
	if base := m.minuteAgo(len(app.trail)); base >= 0 {
		return app.kib - app.trail[base]
	}
	if app.opened {
		return app.kib
	}
	return app.kib - app.trail[0]
}

// minuteAgo is the index, in a list of length recent values, of the one a minute
// old, or -1 when none is.
func (m *memoryModel) minuteAgo(length int) int {
	shift := len(m.times) - length
	for i := length - 1; i >= 0; i-- {
		if m.newest()-m.times[i+shift] >= memoryWindowMs {
			return i
		}
	}
	return -1
}

// lately is "the last minute", or however much of one there has been.
func (m *memoryModel) lately() string {
	if watched := m.watchedMs(); watched < memoryWindowMs {
		return "the last " + spanText(watched)
	}
	return "the last minute"
}

// ---------------------------------------------------------------- happenings

func (m *memoryModel) say(kind logKind, text string) *logLine {
	line := &logLine{at: m.newest(), zone: m.zone, kind: kind, text: text}
	m.log = keep(m.log, line, memoryLogKept)
	return line
}

func (m *memoryModel) followSwing(app *memoryApp, at int64) {
	if app.swing != nil {
		m.continueSwing(app, at)
	}
	if app.swing != nil {
		return
	}
	if app.kib < app.low {
		app.low, app.lowAt = app.kib, at
	}
	if app.kib > app.high {
		app.high, app.highAt = app.kib, at
	}
	step := m.bigStep()
	if app.kib-app.low >= step {
		m.startSwing(app, 1, app.low, app.lowAt, at)
	} else if app.high-app.kib >= step {
		m.startSwing(app, -1, app.high, app.highAt, at)
	}
}

func (m *memoryModel) startSwing(app *memoryApp, direction, from, fromAt, at int64) {
	kind := logUp
	if direction < 0 {
		kind = logDown
	}
	app.swing = &swing{direction: direction, from: from, fromAt: fromAt, best: app.kib, mark: app.kib, markAt: at, line: m.say(kind, "")}
	app.swing.line.text = app.swing.text(app.name, at)
}

func (m *memoryModel) continueSwing(app *memoryApp, at int64) {
	w := app.swing
	step := m.bigStep()
	ahead := (app.kib - w.best) * w.direction
	if ahead > 0 {
		w.best = app.kib
		w.line.text = w.text(app.name, at)
	}
	if (app.kib-w.mark)*w.direction >= step/8 {
		w.mark, w.markAt = app.kib, at
	}
	// Turning round starts again from the far end; running out of steam, from
	// here.
	if -ahead >= step {
		app.settle(w.best, at)
	} else if at-w.markAt >= memoryQuietMs {
		app.settle(app.kib, at)
	}
}

func (a *memoryApp) settle(from, at int64) {
	a.swing = nil
	a.low, a.high = from, from
	a.lowAt, a.highAt = at, at
}

func (w *swing) text(name string, at int64) string {
	now := sizeText(w.best)
	if w.from == 0 {
		return name + " opened, now " + now
	}
	verb := "grew"
	if w.direction < 0 {
		verb = "gave back"
	}
	return fmt.Sprintf("%s %s %s in %s, now %s", name, verb, sizeText(magnitude(w.best-w.from)), spanText(at-w.fromAt), now)
}

func magnitude(v int64) int64 { return max(v, -v) }

// reached is the level the machine is at, give or take the slack.
func (m *memoryModel) reached(slack int64) int {
	mille := m.used * 1000 / m.total
	level := 0
	for _, start := range memoryLevels {
		if mille >= start-slack {
			level++
		}
	}
	return level
}

func (m *memoryModel) observeLevel() {
	was := m.level
	now := max(m.reached(0), min(was, m.reached(memorySlack)))
	m.level = now
	used := fmt.Sprintf("%d%% used", m.usedPercent())
	switch {
	case now > was && now >= 2:
		kind := logTight
		if now == 3 {
			kind = logFull
		}
		m.say(kind, "Memory is "+memoryLevelWords[now]+", "+used)
	case now < was && now == 2:
		m.say(logTight, "Memory is easing, "+used)
	case now < 2 && was >= 2:
		m.say(logCalm, "Memory has recovered, "+used)
	}
}

// -------------------------------------------------------------------- colors

func (m *memoryModel) assignSlots() {
	keepers := []string{}
	for _, app := range m.apps[:min(len(m.apps), memorySlotKeepers)] {
		keepers = append(keepers, app.name)
	}
	// A new slice every time, because each stratum holds on to the one it saw.
	slots := make([]string, memorySlots)
	for i, name := range m.slots {
		if slices.Contains(keepers, name) {
			slots[i] = name
		}
	}
	for rank, name := range keepers[:min(len(keepers), memorySlots)] {
		if slices.Contains(slots, name) {
			continue
		}
		slot := slices.Index(slots, "")
		if slot < 0 && rank < memorySlotTakers {
			slot = smallestOwner(slots, keepers)
		}
		if slot >= 0 {
			slots[slot] = name
		}
	}
	m.slots = slots
}

// smallestOwner is the slot whose owner comes last in the list.
func smallestOwner(slots, ranked []string) int {
	found := 0
	for i, name := range slots {
		if slices.Index(ranked, name) > slices.Index(ranked, slots[found]) {
			found = i
		}
	}
	return found
}

func (m *memoryModel) stratum() stratum {
	bands := make([]int64, memorySlots)
	for _, app := range m.apps {
		if slot := slices.Index(m.slots, app.name); slot >= 0 {
			bands[slot] = app.kib
		}
	}
	return stratum{used: m.used, total: m.total, bands: bands, owners: m.slots}
}

// ------------------------------------------------------------- what to show

// matching is the apps whose name contains the filter, biggest first.
func (m *memoryModel) matching(filter string) []*memoryApp {
	wanted := strings.ToLower(filter)
	out := []*memoryApp{}
	for _, app := range m.apps {
		if strings.Contains(strings.ToLower(app.name), wanted) {
			out = append(out, app)
		}
	}
	return out
}

func (m *memoryModel) find(name string) *memoryApp {
	for _, app := range m.apps {
		if app.name == name {
			return app
		}
	}
	return nil
}

// heading is 1 growing, -1 shrinking, 0 steady: small wobbles are not news.
func (a *memoryApp) heading() int {
	floor := max(16_384, min(131_072, a.kib/20))
	if a.change >= floor {
		return 1
	}
	if a.change <= -floor {
		return -1
	}
	return 0
}

// watchedMs is how long the change column covers: a minute, or less at the
// start.
func (m *memoryModel) watchedMs() int64 {
	if len(m.times) == 0 {
		return 0
	}
	return min(memoryWindowMs, max(0, m.newest()-m.times[0]))
}

// followPick works out which row is lit. If the arrows or a click moved the
// cursor since the last frame, it moved over the list as it was then, so that is
// the list that says which app was meant. Otherwise the cursor follows the app.
func (m *memoryModel) followPick(rows []*memoryApp, cursor int) int {
	if cursor != m.lit && cursor >= 0 && cursor < len(m.listed) {
		m.picked = m.listed[cursor]
	}
	row := slices.IndexFunc(rows, func(app *memoryApp) bool { return app.name == m.picked })
	if row < 0 {
		row = max(0, min(m.lit, len(rows)-1))
		// Filtered out is not forgotten; only an app that has quit loses its
		// place.
		if m.find(m.picked) == nil && row < len(rows) {
			m.picked = rows[row].name
		}
	}
	m.listed = make([]string, len(rows))
	for i, app := range rows {
		m.listed[i] = app.name
	}
	m.lit = row
	return row
}

// mover is the app moving the most in one direction, if any is.
func (m *memoryModel) mover(direction int) *memoryApp {
	var found *memoryApp
	for _, app := range m.apps {
		if app.heading() == direction && (found == nil || magnitude(app.change) > magnitude(found.change)) {
			found = app
		}
	}
	return found
}

// headline answers "which app is using my memory, and is it growing?" in a
// sentence. The mood is 1 for worrying, -1 for good news and 0 for neither.
func (m *memoryModel) headline() (text string, mood int) {
	if len(m.apps) == 0 {
		return "Waiting for the first reading.", 0
	}
	top := m.apps[0]
	if grower := m.mover(1); grower != nil {
		lead := "is growing"
		if grower == top {
			lead = "is the biggest and still growing"
		}
		return fmt.Sprintf("%s %s: up %s in %s.", grower.name, lead, sizeText(grower.change), m.lately()), 1
	}
	biggest := fmt.Sprintf("%s is the biggest at %s.", top.name, sizeText(top.kib))
	if shrinker := m.mover(-1); shrinker != nil {
		return fmt.Sprintf("%s %s gave back %s in %s.", biggest, shrinker.name, sizeText(-shrinker.change), m.lately()), -1
	}
	return biggest + " Nothing is growing.", 0
}

// outlook is when the machine would fill if it carried on like this, or "" if it
// would not soon.
func (m *memoryModel) outlook() string {
	base := m.minuteAgo(len(m.strata))
	if base < 0 {
		return ""
	}
	rise := m.used - m.strata[base].used
	// At least one, or a machine of under 100 KiB would divide by zero below.
	if rise < max(1, m.total/100) {
		return ""
	}
	left := (m.total - m.used) * (m.newest() - m.times[base]) / rise
	if left > memorySoonMs {
		return ""
	}
	// Nobody can say to the second, until it is seconds.
	if left >= 60_000 {
		left = left / 60_000 * 60_000
	}
	return "full in about " + spanText(left) + " at this pace"
}

func (m *memoryModel) usedPercent() int64 { return percentOf(m.used, m.total) }

// percentOf is a whole percentage, rounded half up.
func percentOf(part, whole int64) int64 {
	if whole <= 0 {
		return 0
	}
	return (part*200 + whole) / (whole * 2)
}

// -------------------------------------------------------------------- words

const gibInKiB = 1_048_576

// sizeText is KiB as people say it: "512 KiB", "312 MiB", "2.1 GiB".
func sizeText(kib int64) string {
	if kib < 1024 {
		return fmt.Sprintf("%d KiB", kib)
	}
	if mib := (kib + 512) / 1024; mib < 1024 {
		return fmt.Sprintf("%d MiB", mib)
	}
	// In tenths of a unit, rounded half up.
	unit, name := int64(gibInKiB), "GiB"
	tenths := (kib*10 + unit/2) / unit
	if tenths >= 10_240 {
		unit, name = gibInKiB*1024, "TiB"
		tenths = (kib*10 + unit/2) / unit
	}
	return fmt.Sprintf("%d.%d %s", tenths/10, tenths%10, name)
}

// spanText is milliseconds as "40s", "4m", "4m 5s" or "2h 3m".
func spanText(ms int64) string {
	seconds := max(0, ms/1000)
	minutes := seconds / 60
	switch {
	case seconds < 60:
		return fmt.Sprintf("%ds", seconds)
	case minutes >= 60:
		return fmt.Sprintf("%dh %dm", minutes/60, minutes%60)
	case seconds%60 == 0:
		return fmt.Sprintf("%dm", minutes)
	}
	return fmt.Sprintf("%dm %ds", minutes, seconds%60)
}

// timeOfDay is a moment as local "hh:mm:ss".
func timeOfDay(at, zone int64) string {
	seconds := (at + zone*60_000) / 1000 % 86_400
	return fmt.Sprintf("%02d:%02d:%02d", seconds/3600, seconds/60%60, seconds%60)
}
