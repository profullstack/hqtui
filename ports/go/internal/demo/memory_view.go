package demo

// The memory screen: which app is using the memory, and is it growing? Native
// counterpart of apps/demo/src/screens/memory.ts. Keep tracks and widths in
// sync; memory_test.go compares actual cells.

import (
	"fmt"
	ui "github.com/profullstack/hqtui/ports/go"
	"slices"
	"strconv"
	"strings"
)

// Eighths of a cell, for bars that grow to the right and for ones that grow up.
var memoryRightward = [9]string{"", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"}
var memoryUpward = []rune(" ▁▂▃▄▅▆▇█")

const (
	memoryShareWidth = 10
	memoryLeanReach  = 5
	memorySparkWidth = 16
	// Readings to one column of a spark.
	memorySparkStride = 4
)

func (s *state) memoryScreen(p *ui.Container) {
	tall := p.Height() >= 24
	// Settled before anything is drawn, because every panel shows which app it
	// is.
	rows := s.memory.matching(s.filter)
	cursor := s.memoryPane("memory.apps", len(rows))
	cursor.selected = s.memory.followPick(rows, cursor.selected)
	s.machinePanel(p, tall)
	if tall && p.Width() >= 100 {
		s.memoryWide(p)
	} else {
		s.memorySmall(p, tall)
	}
}

// memoryPane is pane without its clamp. A list that got shorter must not move
// the cursor, or it would look as though the user had picked another app.
func (s *state) memoryPane(name string, total int) *pane {
	p := s.panes[name]
	if p == nil {
		p = &pane{}
		s.panes[name] = p
	}
	p.total = total
	if s.focused[s.screen] == "" {
		s.focused[s.screen] = name
	}
	return p
}

// memoryWide has the history and the picked app above, the list and the log
// below.
func (s *state) memoryWide(p *ui.Container) {
	upper := max(10, (p.Height()-6)*2/5)
	logWidth := max(44, min(60, p.Width()*2/5))
	p.Row(ui.RowOptions{Layout: s.memoryTrack(ui.Cells(upper))}, func(r *ui.Container) {
		s.layersPanel(r, ui.Fr(1))
		s.pickedPanel(r, 38)
	})
	p.Row(ui.RowOptions{Layout: s.memoryTrack(ui.Fr(1))}, func(r *ui.Container) {
		s.appsPanel(r)
		s.noticedPanel(r, ui.Cells(logWidth))
	})
}

// memorySmall is two columns: what there is on the left, what has been happening
// on the right.
func (s *state) memorySmall(p *ui.Container, tall bool) {
	right := p.Width() * 2 / 5
	upper := max(5, (p.Height()-5)/2)
	p.Row(ui.RowOptions{Layout: s.memoryTrack(ui.Fr(1))}, func(r *ui.Container) {
		r.Column(ui.ColumnOptions{Layout: ui.Layout{Size: ref(ui.Fr(1)), Bordered: true}}, func(c *ui.Container) {
			s.appsPanel(c)
			if tall {
				s.pickedPanel(c, 9)
			}
		})
		r.Column(ui.ColumnOptions{Layout: ui.Layout{Size: ref(ui.Cells(right)), Bordered: true}}, func(c *ui.Container) {
			s.layersPanel(c, ui.Cells(upper))
			s.noticedPanel(c, ui.Fr(1))
		})
	})
}

func (s *state) memoryTrack(size ui.Size) ui.Layout {
	return ui.Layout{Size: &size, Gap: s.panelGap(), Bordered: true}
}

// -------------------------------------------------------------------- colors

func memoryLevelColor(t ui.Theme, level int) ui.Color {
	return [4]ui.Color{t.Success, t.Accent, t.Warning, t.Danger}[level]
}

// changeColor is warm for growing, because that is the thing to worry about.
func (m *memoryModel) changeColor(t ui.Theme, app *memoryApp) ui.Color {
	switch way := app.heading(); {
	case way > 0 && app.change >= m.bigStep():
		return t.Danger
	case way > 0:
		return t.Warning
	case way < 0:
		return t.Success
	}
	return t.Muted
}

// appColor is the color an app has everywhere on the screen, or muted when it is
// too small to have one.
func (m *memoryModel) appColor(t ui.Theme, name string) ui.Color {
	if slot := slices.Index(m.slots, name); slot >= 0 {
		return t.Graph[slot%len(t.Graph)]
	}
	return t.Muted
}

// memoryRestColor is for everything that is not one of the colored apps.
func memoryRestColor(t ui.Theme) ui.Color { return t.Background.Mix(t.Muted, .45) }

// ------------------------------------------------------------------- machine

func (s *state) machinePanel(p *ui.Container, tall bool) {
	m, t := s.memory, p.Theme()
	subtitle, color := "", t.Muted
	if m.count > 0 {
		subtitle, color = memoryLevelWords[m.level], memoryLevelColor(t, m.level)
	}
	footer := ""
	if !s.real {
		footer = "an invented night at an observatory · r starts it over"
	}
	height, ribbon := 5, 1
	if tall {
		height, ribbon = 6, 2
	}
	p.Panel(ui.PanelOptions{Title: "Memory", Subtitle: subtitle, SubtitleColor: &color, BorderColor: &color, Footer: footer, Layout: fixed(height)}, func(p *ui.Container) {
		text, mood := m.headline()
		fg := t.Foreground
		if mood > 0 {
			fg = t.Warning
		} else if mood < 0 {
			fg = t.Success
		}
		p.StyledText(text, ui.TextStyle{Fg: &fg, Bold: true}, fixed(1))
		p.Draw(m.drawRibbon, fixed(ribbon))
		p.Draw(m.drawTotals, fixed(1))
	})
}

// ribbonPart is one piece of the machine, and the colors to draw it in.
type ribbonPart struct {
	label  string
	kib    int64
	fg, bg ui.Color
	free   bool
}

// ribbonParts is the whole machine, cut up: the colored apps, everything else,
// and what is free.
func (m *memoryModel) ribbonParts(t ui.Theme) []ribbonPart {
	out := []ribbonPart{}
	held := int64(0)
	for _, app := range m.apps {
		if slices.Contains(m.slots, app.name) {
			out = append(out, ribbonPart{label: app.name, kib: app.kib, fg: t.Background, bg: m.appColor(t, app.name)})
			held += app.kib
		}
	}
	return append(out,
		ribbonPart{label: "the rest", kib: max(0, m.used-held), fg: t.Foreground, bg: memoryRestColor(t)},
		ribbonPart{label: "free", kib: max(0, m.total-m.used), fg: t.Muted, bg: t.Background, free: true})
}

func (m *memoryModel) drawRibbon(s ui.Surface) {
	if m.count == 0 {
		return
	}
	parts := m.ribbonParts(s.Theme)
	whole := int64(0)
	for _, part := range parts {
		whole += part.kib
	}
	whole = max(1, whole)
	before, wide := int64(0), int64(s.Width())
	for _, part := range parts {
		x := int(before * wide / whole)
		before += part.kib
		drawRibbonPart(s, part, x, int(before*wide/whole)-x)
	}
}

func drawRibbonPart(s ui.Surface, part ribbonPart, x, width int) {
	if part.free {
		s.FillRect(x, 0, width, s.Height(), ui.FGBG(s.Theme.Border, part.bg), ui.Cell('·'))
	} else {
		s.FillRect(x, 0, width, s.Height(), ui.BG(part.bg), ' ')
	}
	// Too narrow for a few letters of the name is better left as plain color.
	if width < 6 {
		return
	}
	style := ui.TextOptions{Fg: &part.fg, Bg: &part.bg, MaxWidth: width - 2}
	s.Text(x+1, 0, part.label, style.WithAttrs(ui.AttrBold))
	if s.Height() > 1 {
		s.Text(x+1, 1, sizeText(part.kib), style.WithAttrs(ui.AttrNone))
	}
}

func (m *memoryModel) drawTotals(s ui.Surface) {
	if m.count == 0 {
		return
	}
	t := s.Theme
	color := memoryLevelColor(t, m.level)
	x := s.Text(0, 0, fmt.Sprintf("%d%% full", m.usedPercent()), ui.Text().WithFg(color).WithAttrs(ui.AttrBold))
	x += s.Text(x, 0, ", "+memoryLevelWords[m.level], ui.Text().WithFg(color))
	free := sizeText(max(0, m.total-m.used))
	x += s.Text(x, 0, fmt.Sprintf("   %s used of %s, %s free", sizeText(m.used), sizeText(m.total), free), ui.Text().WithFg(t.Foreground))
	if soon := m.outlook(); soon != "" && x+len(soon)+3 <= s.Width() {
		s.Text(s.Width()-len(soon), 0, soon, ui.Text().WithFg(t.Warning))
	}
}

// -------------------------------------------------------------------- layers

func (s *state) layersPanel(p *ui.Container, size ui.Size) {
	m, t := s.memory, p.Theme()
	color := m.appColor(t, m.picked)
	p.Panel(ui.PanelOptions{Title: "Layers", Subtitle: m.picked, SubtitleColor: &color, BorderColor: &t.Primary, Layout: ui.Layout{Size: &size}}, func(p *ui.Container) {
		p.Draw(func(s ui.Surface) {
			drawTightLine(s)
			m.drawLayers(s)
		})
	})
}

// drawTightLine marks where "tight" begins. The layers are drawn over it, so it
// shows until they reach it.
func drawTightLine(s ui.Surface) {
	y := s.Height() * (1000 - int(memoryLevels[1])) / 1000
	for x := 0; x < s.Width(); x += 3 {
		s.Glyph(x, y, '·', ui.FG(s.Theme.Muted))
	}
	s.Text(0, y, memoryLevelWords[2]+" ", ui.Text().WithFg(s.Theme.Muted))
}

// layerColors is one color for each slot and one for the rest. The picked app
// stays bright.
func (m *memoryModel) layerColors(t ui.Theme) []ui.Color {
	lit := slices.Index(m.slots, m.picked)
	colors := make([]ui.Color, len(m.slots), len(m.slots)+1)
	for i := range colors {
		colors[i] = t.Graph[i%len(t.Graph)]
		if lit >= 0 && lit != i {
			colors[i] = t.Background.Mix(colors[i], .55)
		}
	}
	return append(colors, memoryRestColor(t))
}

// drawLayers is memory over time, like rock strata: one column to a reading,
// newest on the right, and two pixels to a cell. The apps keep their place in
// the pile, so one that grows is a layer that gets thicker.
func (m *memoryModel) drawLayers(s ui.Surface) {
	t := s.Theme
	colors := m.layerColors(t)
	first := len(m.strata) - s.Width()
	for x := max(0, -first); x < s.Width(); x++ {
		column := m.strata[first+x]
		tops := column.tops(s.Height() * 2)
		for y := 0; y < s.Height(); y++ {
			pixel := (s.Height() - 1 - y) * 2
			lower, upper := m.layerAt(column, tops, pixel), m.layerAt(column, tops, pixel+1)
			if lower < 0 {
				continue
			}
			if upper < 0 {
				s.Glyph(x, y, '▄', ui.FGBG(colors[lower], t.Background))
				continue
			}
			// Two layers can share a color, so it is the colors that decide.
			glyph := '▀'
			if colors[upper] == colors[lower] {
				glyph = '█'
			}
			s.Glyph(x, y, glyph, ui.FGBG(colors[upper], colors[lower]))
		}
	}
}

// tops is the pixel at which each layer ends, counting up from the floor.
func (c stratum) tops(height int) []int64 {
	filled := min(int64(height), c.used*int64(height)/c.total)
	held := int64(0)
	for _, kib := range c.bands {
		held += kib
	}
	// Apps can hold file pages the machine counts as free, so they may add up to
	// more than is used.
	whole := max(1, c.used, held)
	below := int64(0)
	out := make([]int64, 0, len(c.bands)+1)
	for _, kib := range c.bands {
		below += kib
		out = append(out, below*filled/whole)
	}
	return append(out, filled)
}

// layerAt is the layer a pixel is in, or -1 for the free space above them all.
func (m *memoryModel) layerAt(c stratum, tops []int64, pixel int) int {
	layer := slices.IndexFunc(tops, func(top int64) bool { return int64(pixel) < top })
	if layer < 0 || layer >= len(m.slots) {
		return layer
	}
	// A layer whose color has since gone to another app joins the rest, rather
	// than look like that app.
	if owner := m.slots[layer]; owner != "" && owner != c.owners[layer] {
		return len(m.slots)
	}
	return layer
}

// ---------------------------------------------------------------------- apps

func (s *state) appsPanel(p *ui.Container) {
	m, t := s.memory, p.Theme()
	rows := m.matching(s.filter)
	running := 0
	for _, app := range rows {
		running += app.processes
	}
	subtitle := fmt.Sprintf("%d apps, %d processes", len(rows), running)
	if s.filter != "" {
		subtitle = "filter: " + s.filter
	}
	p.Panel(ui.PanelOptions{Title: "Apps", Subtitle: subtitle, BorderColor: &t.Accent, Layout: fraction(1)}, func(p *ui.Container) {
		cursor := s.memoryPane("memory.apps", len(rows))
		cursor.offset = windowStart(cursor.offset, cursor.selected, p.Height()-1, len(rows))
		if len(rows) == 0 {
			if s.filter != "" {
				p.Label("No app has that in its name.")
			} else {
				p.Label("Waiting for the first reading.")
			}
			return
		}
		o := ui.TableOptions{Selected: &cursor.selected, Offset: &cursor.offset, Scrollbar: true}
		columns := m.columns(p.Width(), rows, t)
		for _, column := range columns {
			o.Columns = append(o.Columns, column.TableColumn)
		}
		for _, app := range rows {
			r := ui.TableRow{}
			for _, column := range columns {
				r.Cells = append(r.Cells, column.text(app))
				var color *ui.Color
				if column.color != nil {
					color = ref(column.color(app))
				}
				r.CellColors = append(r.CellColors, color)
			}
			o.Rows = append(o.Rows, r)
		}
		p.Table(o, ui.ScrollHandlers{
			OnFocus: s.action(func() { s.focused[s.screen] = "memory.apps" }),
			OnScroll: func(d int) {
				if !s.overlay() {
					// The selection is dragged along, so it stays inside.
					last := max(0, cursor.total-1)
					cursor.offset = max(0, min(cursor.offset+d*3, last))
					cursor.selected = max(cursor.offset, min(cursor.selected, last))
				}
			},
			OnSelectRow: func(i int) {
				if !s.overlay() {
					cursor.selected = cursor.offset + i
				}
			},
		})
	})
}

// windowStart is the first row on screen: as near to where it was as keeps the
// selection in view.
func windowStart(offset, selected, capacity, total int) int {
	last := max(0, total-max(1, capacity))
	lowest := max(0, selected-max(1, capacity)+1)
	return min(last, max(lowest, min(offset, selected)))
}

type memoryColumn struct {
	ui.TableColumn
	text  func(*memoryApp) string
	color func(*memoryApp) ui.Color
}

// columns is as many as there is room for. The name takes whatever the rest
// leave.
func (m *memoryModel) columns(width int, rows []*memoryApp, t ui.Theme) []memoryColumn {
	biggest, furthest := rows[0].kib, int64(1)
	for _, app := range rows {
		furthest = max(furthest, magnitude(app.change))
	}
	own := func(app *memoryApp) ui.Color { return m.appColor(t, app.name) }
	moved := func(app *memoryApp) ui.Color { return m.changeColor(t, app) }
	muted := func(*memoryApp) ui.Color { return t.Muted }

	out := []memoryColumn{}
	// Every column has a gap after it, and the scrollbar has the last cell. The
	// name's own gap is counted here, and its width when the rest are known.
	others := 2
	add := func(title string, width int, right bool, text func(*memoryApp) string, color func(*memoryApp) ui.Color) {
		column := ui.Col(title).Sized(ui.Cells(width))
		if right {
			column = column.Right()
		}
		out = append(out, memoryColumn{column, text, color})
		others += width + 1
	}
	add("", 1, false, func(*memoryApp) string { return "█" }, own)
	add("Procs", 5, true, func(app *memoryApp) string { return strconv.Itoa(app.processes) }, muted)
	add("Memory", 8, true, func(app *memoryApp) string { return sizeText(app.kib) }, nil)
	if width >= 88 {
		add("", memoryShareWidth, false, func(app *memoryApp) string { return shareBar(app.kib, biggest) }, own)
	}
	add("in "+spanText(m.watchedMs()), 10, true, (*memoryApp).changeText, moved)
	if width >= 58 {
		add(" less│more ", 11, false, func(app *memoryApp) string { return app.leanBar(furthest) }, moved)
	}
	if width >= 88 {
		add("Lately", memorySparkWidth, false, func(app *memoryApp) string { return app.spark(m.count) }, own)
	}
	name := memoryColumn{ui.Col("App").Sized(ui.Cells(max(4, width-others))), func(app *memoryApp) string { return app.name }, nil}
	return slices.Insert(out, 1, name)
}

func shareBar(kib, biggest int64) string {
	eighths := kib * memoryShareWidth * 8 / max(1, biggest)
	return strings.Repeat("█", int(eighths/8)) + memoryRightward[eighths%8]
}

func (a *memoryApp) changeText() string {
	switch a.heading() {
	case 1:
		return "▲ " + sizeText(a.change)
	case -1:
		return "▼ " + sizeText(-a.change)
	}
	return "steady"
}

// leanBar leans right for growing and left for shrinking, the furthest mover
// filling its side.
func (a *memoryApp) leanBar(furthest int64) string {
	way, reach := a.heading(), 0
	if way != 0 {
		reach = max(1, int(magnitude(a.change)*memoryLeanReach/furthest))
	}
	bar := strings.Repeat("━", reach)
	if way < 0 {
		return strings.Repeat(" ", memoryLeanReach-reach) + bar + "│"
	}
	return strings.Repeat(" ", memoryLeanReach) + "│" + bar
}

// memoryScale is the highest value and the lowest worth drawing, which is never
// above three quarters of the highest, or an app that is hardly moving would
// look as busy as one that is.
func memoryScale(values []int64) (lowest, highest int64) {
	highest = 1
	for _, v := range values {
		highest = max(highest, v)
	}
	lowest = highest * 3 / 4
	for _, v := range values {
		lowest = min(lowest, v)
	}
	return lowest, highest
}

func (a *memoryApp) spark(count int) string {
	sampled := sampleTrail(a.trail, count)
	lowest, highest := memoryScale(sampled)
	out := []rune(strings.Repeat(" ", memorySparkWidth-len(sampled)))
	for _, kib := range sampled {
		out = append(out, memoryUpward[1+(kib-lowest)*7/(highest-lowest)])
	}
	return string(out)
}

// sampleTrail is the last value of each run of four readings. Runs are counted
// from the very first reading, so a column does not change once it is drawn.
func sampleTrail(trail []int64, count int) []int64 {
	out := []int64{}
	last := (count - 1) / memorySparkStride
	for i, kib := range trail {
		number := count - len(trail) + i
		if number/memorySparkStride <= last-memorySparkWidth {
			continue
		}
		if i == len(trail)-1 || number%memorySparkStride == memorySparkStride-1 {
			out = append(out, kib)
		}
	}
	return out
}

// -------------------------------------------------------------------- picked

func (s *state) pickedPanel(p *ui.Container, extent int) {
	m, t := s.memory, p.Theme()
	app := m.find(m.picked)
	o := ui.PanelOptions{Title: "No app picked", TitleColor: &t.Muted, SubtitleColor: &t.Muted, BorderColor: &t.Secondary, Layout: fixed(extent)}
	if app == nil {
		p.Panel(o, nil)
		return
	}
	color := m.appColor(t, app.name)
	o.Title, o.TitleColor = app.name, &color
	o.Subtitle, o.SubtitleColor = [3]string{"shrinking", "steady", "growing"}[app.heading()+1], ref(m.changeColor(t, app))
	p.Panel(o, func(p *ui.Container) {
		keys(p, m.facts(app, t), true)
		p.Draw(func(s ui.Surface) { drawHills(s, app.trail, color) })
	})
}

func (m *memoryModel) facts(app *memoryApp, t ui.Theme) []ui.KeyValueRow {
	rows := []ui.KeyValueRow{
		kv("Memory", fmt.Sprintf("%s, %d%% of it all", sizeText(app.kib), percentOf(app.kib, m.total)), t.Foreground),
		kv("In "+spanText(m.watchedMs()), app.changeText(), m.changeColor(t, app)),
		kv("Range", sizeText(app.least)+" to "+sizeText(app.most), t.Foreground),
		kv("Processes", strconv.Itoa(app.processes), t.Foreground),
	}
	if twice := app.resident - app.kib; twice >= 1024 {
		rows = append(rows, kv("Shared", sizeText(twice)+", counted once", t.Muted))
	}
	return rows
}

// drawHills is an app's own history, one column to a reading, newest on the
// right.
func drawHills(s ui.Surface, trail []int64, color ui.Color) {
	if s.IsEmpty() {
		return
	}
	values := trail[max(0, len(trail)-s.Width()):]
	lowest, highest := memoryScale(values)
	for i, kib := range values {
		eighths := 1 + int((kib-lowest)*int64(s.Height()*8-1)/(highest-lowest))
		for up := 0; up*8 < eighths; up++ {
			s.Glyph(s.Width()-len(values)+i, s.Height()-1-up, memoryUpward[min(8, eighths-up*8)], ui.FG(color))
		}
	}
}

// ----------------------------------------------------------------------- log

func (s *state) noticedPanel(p *ui.Container, size ui.Size) {
	m, t := s.memory, p.Theme()
	subtitle := ""
	if len(m.log) > 0 {
		subtitle = strconv.Itoa(len(m.log))
	}
	p.Panel(ui.PanelOptions{Title: "Noticed", Subtitle: subtitle, BorderColor: &t.Warning, Layout: ui.Layout{Size: &size}}, func(p *ui.Container) {
		cursor := s.memoryPane("memory.log", len(m.log))
		cursor.log = true
		if len(m.log) == 0 {
			p.Label("Nothing worth a mention yet.")
			return
		}
		lines := make([]ui.SpanLine, len(m.log))
		for i, line := range m.log {
			glyph, color := line.look(t)
			stamp := timeOfDay(line.at, line.zone) + " "
			// Cut short here with an ellipsis, where a scroll area would just cut.
			text := ui.Truncate(glyph+" "+line.text, max(0, p.Width()-len(stamp)))
			lines[i] = ui.SpanLine{{Text: stamp, Style: ui.FG(t.Muted)}, {Text: text, Style: ui.FG(color)}}
		}
		// A log reads newest at the bottom, scrolled back so many lines.
		p.ScrollArea(ui.ScrollAreaOptions{Lines: lines, Offset: cursor.offset, StickToEnd: true, NoScrollbar: true}, ui.ScrollHandlers{
			OnFocus: s.action(func() { s.focused[s.screen] = "memory.log" }),
			OnScroll: func(d int) {
				if !s.overlay() {
					cursor.move(d)
				}
			},
		})
	})
}

func (l *logLine) look(t ui.Theme) (string, ui.Color) {
	switch l.kind {
	case logUp:
		return "▲", t.Warning
	case logDown:
		return "▼", t.Success
	case logGone:
		return "×", t.Accent
	case logTight:
		return "!", t.Warning
	case logFull:
		return "!", t.Danger
	}
	return "✓", t.Success
}
