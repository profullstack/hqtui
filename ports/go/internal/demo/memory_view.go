// Derived from ram, https://github.com/cesarferreira/ram
// Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md

package demo

// Native counterpart of apps/demo/src/screens/memory.ts; memory_test.go
// compares actual cells.
import (
	"fmt"
	ui "github.com/profullstack/hqtui/ports/go"
	"math"
	"strings"
)

const (
	sparkGlyphs = "▁▂▃▄▅▆▇█"
	// eighthGlyphs fill the left n eighths of a cell in one color and leave the
	// rest to another.
	eighthGlyphs = " ▏▎▍▌▋▊▉█"
	// memorySegments is how many apps get a segment of their own in the stacked
	// bar; the rest are "other".
	memorySegments = 10
	sparkWidth     = 8
	memoryBarWidth = 16
	// chartFloor is the bottom of the chart, as a share of memory: an idle
	// machine is not at 0.
	chartFloor = .2
)

// memoryCursor is the app the cursor is on, which outlives its row number.
type memoryCursor struct {
	name  string
	index int
	order []string
}

func loadColor(t ui.Theme, load string) ui.Color {
	switch load {
	case "crit":
		return t.Danger
	case "high":
		return t.Warning
	}
	return t.Success
}

// appColor draws twelve distinguishable colors from a theme that defines six.
func appColor(t ui.Theme, row appRow) ui.Color {
	if row.group {
		return t.Muted
	}
	color := ui.SeriesColor(t, row.color)
	if row.color%(len(t.Graph)*2) >= len(t.Graph) {
		return color.Mix(t.Background, .45)
	}
	return color
}

// hot means growing fast enough to have raised an event.
func (r appRow) hot() bool { return !r.group && r.delta > hotGrowth }

// moving means enough to be worth a number in the delta column.
func (r appRow) moving() bool { return !r.group && math.Abs(r.delta) >= .1*gib }

// trendColor is amber while growing, green while shrinking.
func (r appRow) trendColor(t ui.Theme) ui.Color {
	switch {
	case !r.moving():
		return t.Muted
	case r.delta > 0:
		return t.Warning
	}
	return t.Success
}

// followApp keeps the cursor on the app it was put on. Rows trade places as
// apps grow, and a cursor that stayed on a row number would inspect a different
// app each time. It returns the row to select.
func (s *state) followApp(selected int, rows []appRow) int {
	cursor := &s.memoryCursor
	names := make([]string, len(rows))
	for i, row := range rows {
		names[i] = row.Name
	}
	// Anything that moved the pane since the last frame was the user choosing.
	if selected != cursor.index {
		cursor.name = ""
		if selected < len(cursor.order) {
			cursor.name = cursor.order[selected]
		} else if selected < len(names) {
			cursor.name = names[selected]
		}
	}
	found := index(names, cursor.name)
	if found < 0 {
		cursor.name = ""
		if len(names) > 0 {
			cursor.name = names[0]
		}
	}
	cursor.index = max(0, found)
	cursor.order = names
	return cursor.index
}

func memorySparkline(tracker *memoryTracker, name string, time float64) string {
	values := make([]float64, sparkWidth)
	low, high := math.Inf(1), math.Inf(-1)
	for i := range values {
		values[i] = tracker.bytes(name, time-float64(sparkWidth-1-i)*trendSpan/sparkWidth)
		low, high = math.Min(low, values[i]), math.Max(high, values[i])
	}
	// A wiggle of a few MiB is noise, and stretching it to full height lies.
	span := math.Max(high-low, .05*gib)
	glyphs := []rune(sparkGlyphs)
	out := make([]rune, sparkWidth)
	for i, v := range values {
		out[i] = glyphs[min(7, int((v-low)/span*8))]
	}
	return string(out)
}

// drawMemoryStack is the whole machine as one bar: each app, "other", "system",
// then what is free.
func drawMemoryStack(surface ui.Surface, rows []appRow, total float64) {
	t := surface.Theme
	w := surface.Width()
	var colors []ui.Color
	var held []float64
	other, system := 0., 0.
	for _, row := range rows {
		switch {
		case row.group:
			system = row.Bytes
		case len(colors) < memorySegments:
			color := appColor(t, row)
			if row.hot() {
				color = t.Warning
			}
			colors, held = append(colors, color), append(held, row.Bytes)
		default:
			other += row.Bytes
		}
	}
	colors, held = append(colors, t.Border, t.Muted), append(held, other, system)

	// Where each segment ends, in eighths of a column, which is as fine as a
	// terminal can draw an edge.
	ends := make([]int, len(held))
	sum := 0.
	for i, v := range held {
		sum += v
		ends[i] = int(math.Min(float64(w*8), math.Floor(float64(sum/math.Max(1, total)*float64(w)*8)+.5)))
	}
	colorAt := func(eighth int) ui.Color {
		for i, end := range ends {
			if eighth < end {
				return colors[i]
			}
		}
		return t.Background
	}
	eighths := []rune(eighthGlyphs)
	for x := 0; x < w; x++ {
		left := colorAt(x * 8)
		edge, right := 8, left
		for e := 1; e < 8; e++ {
			if color := colorAt(x*8 + e); color != left {
				edge, right = e, color
				break
			}
		}
		// Free memory: a dotted floor, so the bar's empty end still reads as bar.
		free := edge == 8 && left == t.Background
		for y := 0; y < min(2, surface.Height()); y++ {
			if !free {
				surface.Glyph(x, y, eighths[edge], ui.Style{Fg: &left, Bg: &right})
			} else if y == 1 && x%2 == 0 {
				surface.Glyph(x, y, '·', ui.Style{Fg: &t.Muted})
			} else {
				surface.Glyph(x, y, ' ', ui.Style{Fg: &t.Muted})
			}
		}
	}
	if surface.Height() < 3 {
		return
	}
	for i, ratio := range []float64{memoryHigh, memoryCrit} {
		x := int(math.Floor(float64(ratio*float64(w))+.5)) - 1
		surface.Text(x-5, 2, []string{"high", "crit"}[i], ui.TextOptions{Fg: &t.Muted})
		surface.Text(x, 2, "▲", ui.TextOptions{Fg: ref([]ui.Color{t.Warning, t.Danger}[i])})
	}
}

// drawMemoryChart is memory in use over the last chartSpan seconds, amber and
// red past the marks.
func drawMemoryChart(surface ui.Surface, tracker *memoryTracker, time float64) {
	const gutter = 5
	t := surface.Theme
	w, h := surface.Width()-gutter, surface.Height()-1
	if w < 8 || h < 3 {
		return
	}
	units := float64(h * 2)
	level := func(ratio float64) float64 { return (ratio - chartFloor) / (1 - chartFloor) * units }
	step := chartSpan / float64(w)
	// Snapped to whole columns, so the curve scrolls rather than shimmering.
	newest := math.Floor(time/step) * step
	mark := h - 1 - int(math.Floor(level(memoryHigh)/2))
	for x := 0; x < w; x++ {
		ratio := tracker.used(newest-float64(float64(w-1-x)*step)) / math.Max(1, tracker.total)
		color := loadColor(t, loadOf(ratio))
		fill := t.Background.Mix(color, .22)
		// Half-cells filled: the last of them is the line, the rest its shade.
		top := int(math.Max(1, math.Min(units, math.Floor(level(ratio)))))
		for y := 0; y < h; y++ {
			below := (h - 1 - y) * 2
			switch {
			case below+2 < top:
				surface.Glyph(gutter+x, y, '█', ui.Style{Fg: &fill})
			case below+2 == top:
				surface.Glyph(gutter+x, y, '▀', ui.Style{Fg: &color, Bg: &fill})
			case below+1 == top:
				surface.Glyph(gutter+x, y, '▄', ui.Style{Fg: &color})
			case y == mark && x%2 == 0:
				surface.Glyph(gutter+x, y, '╌', ui.Style{Fg: &t.Muted})
			}
		}
	}
	muted := ui.TextOptions{Fg: &t.Muted}
	surface.Text(0, 0, "100%", muted)
	surface.Text(0, mark, " 85%", muted)
	surface.Text(0, h-1, " 20%", muted)
	surface.Text(gutter, h, fmt.Sprintf("-%ds", chartSpan), muted)
	surface.Text(gutter+w-3, h, "now", muted)
}

func (s *state) memoryAppsPanel(p *ui.Container, all []appRow, used float64, layout ui.Layout) {
	const name = "memory.apps"
	t := p.Theme()
	time := s.memoryNow - memoryLag
	rows, apps := []appRow{}, 0
	for _, row := range all {
		if !row.group {
			apps++
		}
		if strings.Contains(strings.ToLower(row.Name), strings.ToLower(s.filter)) {
			rows = append(rows, row)
		}
	}
	subtitle := fmt.Sprintf("%d apps", apps)
	if s.filter != "" {
		subtitle = "filter: " + s.filter
	}
	share := func(row appRow) string { return percent(row.Bytes / math.Max(1, used)) }
	p.Panel(ui.PanelOptions{Title: "Apps by memory", Subtitle: subtitle, BorderColor: &t.Primary, Layout: layout}, func(p *ui.Container) {
		// Creating or clamping the pane must not look like the user moving it.
		selected := 0
		if existing := s.panes[name]; existing != nil {
			selected = existing.selected
		}
		list := s.pane(name, len(rows))
		list.selected = s.followApp(selected, rows)
		largest := 1.
		for _, row := range rows {
			largest = math.Max(largest, row.Bytes)
		}
		wide := p.Width() >= 64
		app := ui.Col("App").Sized(ui.Fr(1))
		app.Min = ref(8)
		columns := []ui.TableColumn{ui.Col(" ").Sized(ui.Cells(1)), app}
		if wide {
			columns = append(columns, ui.Col("").Sized(ui.Cells(memoryBarWidth)))
		}
		columns = append(columns, ui.Col("Used").Sized(ui.Cells(10)).Right(), ui.Col("Share").Sized(ui.Cells(5)).Right())
		if wide {
			columns = append(columns, ui.Col(fmt.Sprintf("Last %ds", trendSpan)).Sized(ui.Cells(sparkWidth)))
		}
		columns = append(columns, ui.Col("±GiB").Sized(ui.Cells(7)).Right())
		table := make([]ui.TableRow, len(rows))
		for i, row := range rows {
			out := &table[i]
			add := func(text string, color ui.Color) {
				out.Cells = append(out.Cells, text)
				out.CellColors = append(out.CellColors, &color)
			}
			tint, label := appColor(t, row), t.Foreground
			bar, value, trend := tint, t.Foreground, t.Muted
			if row.group {
				label = t.Muted
			}
			if row.hot() {
				bar, value, trend = t.Warning, t.Warning, t.Warning
			}
			add("■", tint)
			add(row.Name, label)
			if wide {
				add(strings.Repeat("━", int(math.Floor(float64(row.Bytes/largest*memoryBarWidth)+.5))), bar)
			}
			add(bytes(row.Bytes, 2), value)
			add(share(row), t.Muted)
			if wide {
				spark := ""
				if !row.group {
					spark = memorySparkline(s.memory, row.Name, time)
				}
				add(spark, trend)
			}
			delta := "·"
			if row.moving() {
				arrow := "▼"
				if row.delta > 0 {
					arrow = "▲"
				}
				delta = arrow + " " + signedGib(row.delta)
			}
			add(delta, row.trendColor(t))
		}
		// In a column of its own because only there is the table's height known,
		// and the pane needs its offset to turn a click into a row.
		p.Column(ui.ColumnOptions{Layout: fraction(1)}, func(p *ui.Container) {
			list.offset = ui.ResolveOffset(&list.offset, &list.selected, max(0, p.Height()-1), len(rows), true)
			p.Table(ui.TableOptions{Rows: table, Columns: columns, Selected: &list.selected, Offset: &list.offset, FollowSelection: true, Scrollbar: true}, s.scrollHandlers(name, list))
		})
		if list.selected < len(rows) && p.Height() >= 12 {
			inspectApp(p, rows[list.selected], share(rows[list.selected]))
		}
	})
}

func inspectApp(p *ui.Container, app appRow, share string) {
	t := p.Theme()
	p.Divider(ui.DividerOptions{Label: "inspect"})
	held := fmt.Sprintf("%s · %s of used", bytes(app.Bytes, 2), share)
	heading := ui.TextStyle{Fg: &t.Foreground, Bold: true}
	if app.group {
		p.StyledText(app.Name+" · "+held, heading)
		txt(p, "Not held by any one process: the kernel and its drivers.", t.Muted)
		return
	}
	noun, largest := "processes", "one process holds"
	if app.Processes == 1 {
		noun = "process"
	}
	if app.Processes <= 1 {
		largest = "a single process ·"
	}
	p.StyledText(fmt.Sprintf("%s · %d %s · %s", app.Name, app.Processes, noun, held), heading)
	// One runaway process reads differently from two dozen ordinary ones.
	color := t.Muted
	if app.Processes > 1 && app.Largest/math.Max(1, app.Bytes) > .45 {
		color = t.Warning
	}
	txt(p, "Largest   "+largest+" "+bytes(app.Largest, 2), color)
	trend := "steady"
	if app.moving() {
		trend = "shrinking"
		if app.delta > 0 {
			trend = "growing"
		}
		trend += fmt.Sprintf(" · %s GiB in %d s", signedGib(app.delta), trendSpan)
	}
	txt(p, "Trend     "+trend, app.trendColor(t))
}

func (s *state) memoryEventsPanel(p *ui.Container, height int) {
	const name = "memory.events"
	t := p.Theme()
	events := s.memory.events
	p.Panel(ui.PanelOptions{Title: "Events", Layout: fixed(height), BorderColor: &t.Secondary}, func(p *ui.Container) {
		if len(events) == 0 {
			p.Label("All quiet.")
			return
		}
		pane := s.pane(name, len(events))
		pane.log = true
		pane.move(0)
		entries := make([]ui.LogEntry, len(events))
		for i, event := range events {
			color := loadColor(t, event.kind)
			switch event.kind {
			case "up":
				color = t.Warning
			case "down":
				color = t.Success
			}
			// New lines type themselves in.
			text := []rune(event.text)
			typed := max(1, int((s.memoryNow-event.born)*40))
			entries[i] = ui.LogEntry{Time: event.clock, Message: string(text[:min(len(text), typed)]), Color: &color}
		}
		p.Log(ui.LogOptions{Entries: entries, FromEnd: pane.offset, Scrollbar: true}, s.scrollHandlers(name, pane))
	})
}

// memoryScreen shows which app is eating the memory, and which one is growing
// right now.
func (s *state) memoryScreen(p *ui.Container) {
	gap := s.panelGap()
	t := p.Theme()
	tracker := s.memory
	time := s.memoryNow - memoryLag
	used, total := tracker.used(time), tracker.total
	ratio := used / math.Max(1, total)
	load := loadOf(ratio)
	color := loadColor(t, load)
	rows := tracker.rows(time)
	top := "-"
	if len(rows) > 0 && !rows[0].group {
		top = rows[0].Name + " " + percent(rows[0].Bytes/math.Max(1, used))
	}
	// Blinks while there is something to look at.
	light := "●"
	if load != "nominal" && int(math.Floor(s.memoryNow*2))%2 != 0 {
		light = "○"
	}

	row(p, ui.Cells(3), gap, func(r *ui.Container) {
		r.Panel(ui.PanelOptions{Title: "Used"}, func(p *ui.Container) {
			p.StyledText(fmt.Sprintf("%s of %s GiB", toFixed(used/gib, 1), toFixed(total/gib, 0)), ui.TextStyle{Fg: &t.Foreground, Bold: true})
		})
		r.Panel(ui.PanelOptions{Title: "Free"}, func(p *ui.Container) {
			txt(p, toFixed(math.Max(0, total-used)/gib, 1)+" GiB", t.Accent)
		})
		r.Panel(ui.PanelOptions{Title: "Load", BorderColor: &color}, func(p *ui.Container) {
			p.StyledText(fmt.Sprintf("%s %s %s", light, strings.ToUpper(load), percent(ratio)), ui.TextStyle{Fg: &color, Bold: true})
		})
		r.Panel(ui.PanelOptions{Title: "Top app"}, func(p *ui.Container) { txt(p, top, t.Primary) })
	})
	p.Panel(ui.PanelOptions{Title: "In use, by app", Subtitle: bytes(total, 0), Layout: fixed(5)}, func(p *ui.Container) {
		p.Draw(func(surface ui.Surface) { drawMemoryStack(surface, rows, total) })
	})
	height := p.Height()
	if p.Width() >= 110 {
		row(p, ui.Fr(1), gap, func(r *ui.Container) {
			s.memoryAppsPanel(r, rows, used, fraction(1.7))
			r.Column(ui.ColumnOptions{Layout: ui.Layout{Size: ref(ui.Fr(1)), Gap: gap, Bordered: true}}, func(c *ui.Container) {
				c.Panel(ui.PanelOptions{Title: fmt.Sprintf("Last %d seconds", chartSpan), Layout: fraction(1), BorderColor: &color}, func(p *ui.Container) {
					p.Draw(func(surface ui.Surface) { drawMemoryChart(surface, tracker, time) })
				})
				if height >= 34 {
					s.memoryEventsPanel(c, 9)
				} else {
					s.memoryEventsPanel(c, 6)
				}
			})
		})
		return
	}
	s.memoryAppsPanel(p, rows, used, fraction(1))
	if height >= 24 {
		s.memoryEventsPanel(p, 6)
	}
}

// readMemory takes a reading at memoryNow: what the collector last saw, or the
// script when there is no machine behind the demo.
func (s *state) readMemory() {
	if !s.real {
		s.memory.record(s.memoryNow, memoryScenario(s.memoryNow), s.clock)
		return
	}
	// Absent when the processes could not be read, which is not the same as
	// every app having quit.
	data, ok := s.sample["apps"].([]any)
	if !ok {
		return
	}
	mem := obj(s.sample["memory"])
	snapshot := memorySnapshot{Total: num(mem["total"]), Used: num(mem["used"])}
	for _, v := range data {
		d := obj(v)
		snapshot.Apps = append(snapshot.Apps, appMemory{str(d["name"]), num(d["bytes"]), int(num(d["processes"])), num(d["largest"])})
	}
	s.memory.record(s.memoryNow, snapshot, s.clock)
}
