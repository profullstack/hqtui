// Charm side of benchmarks/README.md: the stack a Bubble Tea v2 app renders
// with.
//
//   - lipgloss:    Lip Gloss v2 builds the frame as a string (`View()`); that is
//     all Lip Gloss does, so it has no cell buffer and no differ.
//
//   - ultraviolet: Bubble Tea v2's cell renderer (the version Bubble Tea pins).
//     Core workloads write cells into a uv.RenderBuffer and diff-render with
//     uv.TerminalRenderer. Scene workloads take the Lip Gloss string through the
//     same steps Bubble Tea's renderer runs every frame (cursed_renderer.go
//     flushLocked: parse the string into the cell buffer, Render, Flush).
//
//     charm-bench [iterations]   JSON lines
//     charm-bench --show         print the scene as plain text
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image/color"
	"os"
	"runtime"
	"runtime/debug"
	"strconv"
	"time"

	"charm.land/lipgloss/v2"
	"charm.land/lipgloss/v2/table"
	"github.com/charmbracelet/colorprofile"
	uv "github.com/charmbracelet/ultraviolet"
	"github.com/charmbracelet/x/ansi"
)

// bubbleteaVersion is the Bubble Tea release whose go.mod pins the ultraviolet
// commit in go.mod (ultraviolet has no tagged releases).
const bubbleteaVersion = "v2.2.0"

const (
	width  = 200
	height = 50
	cells  = width * height
)

// Colors are the hqtui "dark" theme's, so both sides emit comparable SGR.
var (
	bg      = lipgloss.Color("#05070a")
	fg      = lipgloss.Color("#c6d0db")
	border  = lipgloss.Color("#243040")
	title   = lipgloss.Color("#7ee2ff")
	primary = lipgloss.Color("#58a6ff")
)

type sceneRow struct{ pid, name, cpu, mem string }

func baseRows() []sceneRow {
	rows := make([]sceneRow, 60)
	for i := range rows {
		rows[i] = sceneRow{
			pid:  strconv.Itoa(1000 + i),
			name: fmt.Sprintf("process-%d", i),
			cpu:  strconv.FormatFloat(float64(i%100)/2, 'f', 1, 64),
			mem:  strconv.FormatFloat(float64(i%40)/3, 'f', 1, 64),
		}
	}
	return rows
}

// Inner area of the panel: 200x50 minus the rounded border and one column of
// padding either side, minus the title line.
const (
	innerWidth  = width - 2 - 2
	innerHeight = height - 2
	tableHeight = innerHeight - 1
)

var (
	panelStyle = lipgloss.NewStyle().
			Border(lipgloss.RoundedBorder()).
			BorderForeground(border).
			BorderBackground(bg).
			Background(bg).
			Foreground(fg).
			Padding(0, 1).
			Width(width).
			Height(height)
	titleStyle  = lipgloss.NewStyle().Bold(true).Foreground(title).Background(bg).Width(innerWidth)
	headerStyle = lipgloss.NewStyle().Bold(true).Foreground(primary).Background(bg)
	cellStyle   = lipgloss.NewStyle().Foreground(fg).Background(bg)
	colWidths   = []int{8, innerWidth - 8 - 7 - 7 - 3, 7, 7}
)

// view builds the whole scene from the rows, as a Bubble Tea View() does every
// frame: the idiomatic lipgloss/table inside a bordered style.
func view(rows []sceneRow) string {
	data := make([][]string, len(rows))
	for i, r := range rows {
		data[i] = []string{r.pid, r.name, r.cpu, r.mem}
	}
	t := table.New().
		Border(lipgloss.HiddenBorder()).
		BorderTop(false).BorderBottom(false).BorderLeft(false).BorderRight(false).
		BorderHeader(false).BorderColumn(true).
		BorderStyle(cellStyle).
		Headers("PID", "Name", "CPU%", "MEM%").
		Rows(data...).
		Width(innerWidth).
		Height(tableHeight).
		StyleFunc(func(row, col int) lipgloss.Style {
			s := cellStyle
			if row == table.HeaderRow {
				s = headerStyle
			}
			s = s.Width(colWidths[col])
			if col != 1 {
				s = s.Align(lipgloss.Right)
			}
			return s
		})
	return panelStyle.Render(lipgloss.JoinVertical(lipgloss.Left, titleStyle.Render("Processes"), t.Render()))
}

func depVersion(path string) string {
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, dep := range info.Deps {
			if dep.Path == path {
				if dep.Replace != nil {
					return dep.Replace.Version
				}
				return dep.Version
			}
		}
	}
	return "unknown"
}

type row struct {
	Language       string   `json:"language"`
	Library        string   `json:"library"`
	LibraryVersion string   `json:"library_version"`
	Runtime        string   `json:"runtime"`
	Workload       string   `json:"workload"`
	Width          int      `json:"width"`
	Height         int      `json:"height"`
	Iterations     int      `json:"iterations"`
	NsPerFrame     *float64 `json:"ns_per_frame"`
	BytesPerFrame  *float64 `json:"bytes_per_frame"`
	Note           string   `json:"note"`
}

func emit(library, version, workload string, n int, elapsed time.Duration, bytes int, note string) {
	ns := float64(elapsed.Nanoseconds()) / float64(n)
	b := float64(bytes) / float64(n)
	out, _ := json.Marshal(row{"go", library, version, runtime.Version(), workload, width, height, n, &ns, &b, note})
	fmt.Println(string(out))
}

func emitNull(library, version, workload string, n int, note string) {
	out, _ := json.Marshal(row{"go", library, version, runtime.Version(), workload, width, height, n, nil, nil, note})
	fmt.Println(string(out))
}

// newRenderer is a uv.TerminalRenderer configured the way Bubble Tea v2
// configures it for a fullscreen (alt screen) program, writing to memory.
func newRenderer(out *bytes.Buffer) *uv.TerminalRenderer {
	scr := uv.NewTerminalRenderer(out, []string{"TERM=xterm-256color", "COLORTERM=truecolor"})
	scr.SetColorProfile(colorprofile.TrueColor)
	scr.SetScrollOptim(runtime.GOOS != "windows")
	scr.Resize(width, height)
	scr.SetFullscreen(true)
	scr.SetRelativeCursor(false)
	return scr
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--show" {
		fmt.Println(ansi.Strip(view(baseRows())))
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--ansi" {
		// The frame exactly as Bubble Tea's renderer would write it to a blank
		// alt screen: proof that truecolor SGR is really emitted.
		var out bytes.Buffer
		scr := newRenderer(&out)
		cellbuf := uv.NewScreenBuffer(width, height)
		uv.NewStyledString(view(baseRows())).Draw(cellbuf, cellbuf.Bounds())
		scr.Erase()
		scr.Render(cellbuf.RenderBuffer)
		_ = scr.Flush()
		os.Stdout.Write(out.Bytes())
		return
	}
	iterations := 2000
	if len(os.Args) > 1 {
		n, err := strconv.Atoi(os.Args[1])
		if err != nil || n < 100 {
			fmt.Fprintln(os.Stderr, "iterations must be an integer >= 100")
			os.Exit(2)
		}
		iterations = n
	}
	sceneIterations := max(100, iterations/4)
	lgVersion := depVersion("charm.land/lipgloss/v2")
	uvVersion := depVersion("github.com/charmbracelet/ultraviolet")
	uvNote := "Bubble Tea " + bubbleteaVersion + "'s renderer, at the commit it pins; "

	// --- ultraviolet: core ---
	for _, workload := range []string{"unchanged", "sparse", "full"} {
		var out bytes.Buffer
		scr := newRenderer(&out)
		buf := uv.NewRenderBuffer(width, height)
		style := uv.Style{Fg: color.RGBA{88, 166, 255, 255}, Bg: color.RGBA{5, 7, 10, 255}}
		var letters [26]uv.Cell
		for i := range letters {
			letters[i] = uv.Cell{Content: string(rune('A' + i)), Width: 1, Style: style}
		}
		count := map[string]int{"unchanged": 0, "sparse": 100, "full": cells}[workload]
		bytes := 0
		var start time.Time
		for tick := -100; tick < iterations; tick++ {
			if tick == 0 {
				start = time.Now()
			}
			for i := 0; i < count; i++ {
				pos := i
				if workload == "sparse" {
					pos = i * 97 % cells
				}
				buf.SetCell(pos%width, pos/width, &letters[(tick+100+i)%26])
			}
			if tick == -100 {
				scr.Erase() // forced full repaint
			}
			scr.Render(buf)
			_ = scr.Flush()
			if tick >= 0 {
				bytes += out.Len()
			}
			out.Reset()
		}
		emit("ultraviolet", uvVersion, "core."+workload, iterations, time.Since(start), bytes,
			uvNote+"no prev->next copy: the renderer keeps its own model of the screen and RenderBuffer tracks touched lines, which is how uv finds nothing to do")
	}

	// --- lipgloss: string only ---
	for _, w := range []string{"core.unchanged", "core.sparse", "core.full"} {
		emitNull("lipgloss", lgVersion, w, iterations, "Lip Gloss builds strings; it has no cell-addressable buffer (see the ultraviolet rows for Bubble Tea's cell renderer)")
	}
	{
		rows := baseRows()
		bytes := 0
		var start time.Time
		for tick := -100; tick < sceneIterations; tick++ {
			if tick == 0 {
				start = time.Now()
			}
			s := view(rows)
			if tick >= 0 {
				bytes += len(s)
			}
		}
		emit("lipgloss", lgVersion, "scene.full", sceneIterations, time.Since(start), bytes,
			"lipgloss/table in a rounded-border style, title on the first inner line (Lip Gloss has no border titles); bytes are the View() string, with no cursor positioning")
	}
	{
		rows := baseRows()
		bytes := 0
		var start time.Time
		for tick := -100; tick < sceneIterations; tick++ {
			if tick == 0 {
				start = time.Now()
			}
			t := tick + 100
			rows[t%60].cpu = strconv.FormatFloat(float64((t*7)%1000)/10, 'f', 1, 64)
			s := view(rows)
			if tick >= 0 {
				bytes += len(s)
			}
		}
		emit("lipgloss", lgVersion, "scene.update", sceneIterations, time.Since(start), bytes,
			"no differ in Lip Gloss: full frame string every tick (Bubble Tea's differ is measured in the ultraviolet row)")
	}

	// --- ultraviolet: the Lip Gloss scene through Bubble Tea's render path ---
	{
		var out bytes.Buffer
		scr := newRenderer(&out)
		cellbuf := uv.NewScreenBuffer(width, height)
		rows := baseRows()
		bytes := 0
		var start time.Time
		for tick := -100; tick < sceneIterations; tick++ {
			if tick == 0 {
				start = time.Now()
			}
			content := uv.NewStyledString(view(rows))
			cellbuf.Clear()
			content.Draw(cellbuf, cellbuf.Bounds())
			scr.Erase() // full repaint, as to a blank terminal
			scr.Render(cellbuf.RenderBuffer)
			_ = scr.Flush()
			if tick >= 0 {
				bytes += out.Len()
			}
			out.Reset()
		}
		emit("ultraviolet", uvVersion, "scene.full", sceneIterations, time.Since(start), bytes,
			uvNote+"scene built by Lip Gloss "+lgVersion+" (View() string), parsed into the cell buffer and fully repainted (Erase) each tick")
	}
	{
		var out bytes.Buffer
		scr := newRenderer(&out)
		cellbuf := uv.NewScreenBuffer(width, height)
		rows := baseRows()
		bytes := 0
		var start time.Time
		for tick := -100; tick < sceneIterations; tick++ {
			if tick == 0 {
				start = time.Now()
			}
			t := tick + 100
			rows[t%60].cpu = strconv.FormatFloat(float64((t*7)%1000)/10, 'f', 1, 64)
			content := uv.NewStyledString(view(rows))
			cellbuf.Clear()
			content.Draw(cellbuf, cellbuf.Bounds())
			if tick == -100 {
				scr.Erase()
			}
			scr.Render(cellbuf.RenderBuffer)
			_ = scr.Flush()
			if tick >= 0 {
				bytes += out.Len()
			}
			out.Reset()
		}
		emit("ultraviolet", uvVersion, "scene.update", sceneIterations, time.Since(start), bytes,
			uvNote+"scene built by Lip Gloss "+lgVersion+", parsed into the cell buffer and diff-rendered, as Bubble Tea's renderer does each frame")
	}
}
