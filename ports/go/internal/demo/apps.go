package demo

// Memory by app, from every process on the machine. Native counterpart of
// apps/demo/src/system/apps.ts. The parsing is separate from the reading, so it
// can be tested on any platform.

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// processMemory is one process.
type processMemory struct {
	name string
	// KiB nobody else has.
	own int64
	// KiB mapped from files, which other processes of the program usually map
	// too.
	file int64
	// KiB of shared memory, such as a database's buffers.
	shared int64
}

// groupApps adds processes up into apps. Resident size counts a shared page once
// for each process that maps it, so fifty database workers look like fifty
// databases. Within an app, shared pages count once: as many as the process with
// the most.
func groupApps(processes []processMemory) []appReading {
	type group struct {
		own, file, shared, resident int64
		processes                   int
	}
	groups := map[string]*group{}
	order := []string{}
	for _, p := range processes {
		g := groups[p.name]
		if g == nil {
			g = &group{}
			groups[p.name] = g
			order = append(order, p.name)
		}
		g.own += p.own
		g.file = max(g.file, p.file)
		g.shared = max(g.shared, p.shared)
		g.processes++
		g.resident += p.own + p.file + p.shared
	}
	out := make([]appReading, 0, len(order))
	for _, name := range order {
		g := groups[name]
		out = append(out, appReading{Name: name, KiB: g.own + g.file + g.shared, Processes: g.processes, Resident: g.resident})
	}
	return out
}

// takeReading is a reading of now from sizes in bytes, or nil when the processes
// could not be read.
func takeReading(processes []processMemory, total, used float64, now time.Time) *reading {
	apps := groupApps(processes)
	if len(apps) == 0 || !(total > 0) {
		return nil
	}
	kib := func(size float64) int64 { return int64(math.Floor(size/1024 + .5)) }
	_, east := now.Zone()
	return &reading{At: now.UnixMilli(), Zone: int64(east / 60), TotalKiB: kib(total), UsedKiB: max(0, kib(used)), Apps: apps}
}

// programName is a program's name from its command line. Kernel threads are
// already bracketed names, not paths.
func programName(args string) string {
	fields := strings.Fields(args)
	if len(fields) == 0 {
		return ""
	}
	first := fields[0]
	if strings.HasPrefix(first, "[") {
		return first
	}
	if base := first[strings.LastIndex(first, "/")+1:]; base != "" {
		return base
	}
	return first
}

// linuxName is a program's name: its first argument, checked against the
// kernel's short name for it.
func linuxName(comm, cmdline string) string {
	first, _, _ := strings.Cut(cmdline, "\x00")
	// Programs that rewrite their title leave one long argument: "postgres:
	// writer".
	title := strings.TrimPrefix(strings.TrimSuffix(programName(first), ":"), "-")
	// "/proc/self/exe" is how a browser starts itself again, and says nothing.
	if title == "" || title == "exe" {
		return comm
	}
	// The kernel's name keeps spaces but is cut short; the title is whole but
	// ends at the first space. So the kernel's wins only where it extends the
	// other.
	if strings.HasPrefix(comm, title) {
		title = comm
	}
	// Some titles carry a version, "next-server (v16", which would split one
	// program by release.
	title, _, _ = strings.Cut(title, " (")
	return title
}

var statusSize = regexp.MustCompile(`(?m)^(VmRSS|RssAnon|RssFile|RssShmem):\s+(\d+)`)
var statusName = regexp.MustCompile(`(?m)^Name:\t(.*)$`)

// parseStatus is one process from /proc/<pid>/status, or false for a kernel
// thread, which holds no memory of its own.
func parseStatus(status, cmdline string) (processMemory, bool) {
	sizes := map[string]int64{}
	for _, match := range statusSize.FindAllStringSubmatch(status, -1) {
		sizes[match[1]], _ = strconv.ParseInt(match[2], 10, 64)
	}
	if sizes["VmRSS"] == 0 {
		return processMemory{}, false
	}
	comm := "-"
	if match := statusName.FindStringSubmatch(status); match != nil {
		comm = match[1]
	}
	// A program may call itself anything, and the screen can only draw text.
	name := strings.ToValidUTF8(linuxName(comm, cmdline), "�")
	own, split := sizes["RssAnon"]
	if !split {
		// Kernels before 4.5 do not split it up.
		return processMemory{name: name, own: sizes["VmRSS"]}, true
	}
	return processMemory{name: name, own: own, file: sizes["RssFile"], shared: sizes["RssShmem"]}, true
}
