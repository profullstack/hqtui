// hqtui (Go port) side of benchmarks/README.md.
//
//	hqtui-bench [iterations]   JSON lines
//	hqtui-bench --show         print the scene as plain text
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"runtime/debug"
	"strconv"
	"time"

	hqtui "github.com/profullstack/hqtui/ports/go"
)

const (
	width  = 200
	height = 50
	cells  = width * height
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

var columns = []hqtui.TableColumn{
	hqtui.Col("PID").Sized(hqtui.Cells(8)).Right(),
	hqtui.Col("Name"),
	hqtui.Col("CPU%").Sized(hqtui.Cells(7)).Right(),
	hqtui.Col("MEM%").Sized(hqtui.Cells(7)).Right(),
}

// render builds the whole scene from the rows, as an app does every frame.
func render(rows []sceneRow) *hqtui.RenderedScreen {
	return hqtui.RenderToScreen(width, height, "dark", func(ui *hqtui.Container) {
		ui.Panel(hqtui.PanelOptions{Title: "Processes"}, func(p *hqtui.Container) {
			tableRows := make([]hqtui.TableRow, len(rows))
			for i, r := range rows {
				tableRows[i] = hqtui.Row(r.pid, r.name, r.cpu, r.mem)
			}
			p.Table(hqtui.TableOptions{Rows: tableRows, Columns: columns}, hqtui.ScrollHandlers{})
		})
	})
}

func libraryVersion() string {
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, dep := range info.Deps {
			if dep.Path == "github.com/profullstack/hqtui/ports/go" && dep.Version != "" && dep.Version != "v0.0.0" {
				return dep.Version
			}
		}
	}
	// Built from the repo through the replace directive: report the package
	// version the monorepo ships.
	if v := repoVersion(); v != "" {
		return v
	}
	return "workspace"
}

func repoVersion() string {
	data, err := os.ReadFile("../../packages/hqtui/package.json")
	if err != nil {
		return ""
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if json.Unmarshal(data, &pkg) != nil {
		return ""
	}
	return pkg.Version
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

var version string

func emit(workload string, n int, elapsed time.Duration, bytes int, note string) {
	ns := float64(elapsed.Nanoseconds()) / float64(n)
	b := float64(bytes) / float64(n)
	out, _ := json.Marshal(row{"go", "hqtui", version, runtime.Version(), workload, width, height, n, &ns, &b, note})
	fmt.Println(string(out))
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--show" {
		fmt.Println(render(baseRows()).Text())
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
	version = libraryVersion()

	for _, workload := range []string{"unchanged", "sparse", "full"} {
		a, b := hqtui.NewFrameBuffer(width, height), hqtui.NewFrameBuffer(width, height)
		encoder := hqtui.NewEncoder(hqtui.EncoderOptions{Colors: hqtui.ColorTrueColor})
		style := hqtui.FGBG(hqtui.RGB(88, 166, 255), hqtui.RGB(5, 7, 10)).WithAttrs(0)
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
				b.SetCell(pos%width, pos/width, hqtui.Cell('A'+(tick+100+i)%26), style)
			}
			out := encoder.Encode(a, b, tick == -100)
			if tick >= 0 {
				bytes += len(out.Output)
			}
			a.CopyFrom(b)
		}
		emit("core."+workload, iterations, time.Since(start), bytes, "")
	}

	{
		blank := hqtui.NewFrameBuffer(width, height)
		rows := baseRows()
		bytes := 0
		var start time.Time
		for tick := -100; tick < sceneIterations; tick++ {
			if tick == 0 {
				start = time.Now()
			}
			out := hqtui.NewEncoder(hqtui.EncoderOptions{Colors: hqtui.ColorTrueColor}).Encode(blank, render(rows).Buffer, true)
			if tick >= 0 {
				bytes += len(out.Output)
			}
		}
		emit("scene.full", sceneIterations, time.Since(start), bytes, "")
	}
	{
		rows := baseRows()
		encoder := hqtui.NewEncoder(hqtui.EncoderOptions{Colors: hqtui.ColorTrueColor})
		prev := hqtui.NewFrameBuffer(width, height)
		bytes := 0
		var start time.Time
		for tick := -100; tick < sceneIterations; tick++ {
			if tick == 0 {
				start = time.Now()
			}
			t := tick + 100
			rows[t%60].cpu = strconv.FormatFloat(float64((t*7)%1000)/10, 'f', 1, 64)
			next := render(rows).Buffer
			out := encoder.Encode(prev, next, tick == -100)
			if tick >= 0 {
				bytes += len(out.Output)
			}
			prev = next
		}
		emit("scene.update", sceneIterations, time.Since(start), bytes, "")
	}
}
