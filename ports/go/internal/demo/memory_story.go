package demo

// The invented machine behind --sim: the night shift at a small observatory.
// Native counterpart of apps/demo/src/memory/story.ts, where the plot is told.

import "time"

const (
	// Readings in one night; after the last it is dusk again.
	storyNight = 240
	// Readings already taken when the curtain goes up, so the picture is not
	// blank.
	storyPrelude = 40
	// A still has no future, so it is taken where the story is at its worst.
	storyClimax = 112
	// How often the demo plays a reading. Each covers two seconds, so the night
	// passes four times too fast.
	storyPlay   = 500 * time.Millisecond
	storyStepMs = 2000
	// 22:15, when it gets properly dark.
	storyDuskMs   = 80_100_000
	storyTotalMiB = 32_768
	// The kernel and everything else that is not an app.
	storySystemMiB = 2_300
)

type storyPart struct {
	name      string
	processes int
	// MiB each extra process shares with the first, which must not be counted
	// again.
	shared int64
	// [step, MiB] pairs. The size runs straight from one to the next; outside
	// them it is not running.
	script [][2]int64
}

var storyCast = []storyPart{
	{"stacker", 9, 40, [][2]int64{{0, 1300}, {40, 1300}, {104, 11400}, {116, 11900}, {126, 3000}, {160, 1400}, {239, 1300}}},
	{"skycam", 1, 0, [][2]int64{{0, 2900}, {239, 2900}}},
	{"starmap", 3, 210, [][2]int64{{0, 2600}, {239, 2600}}},
	{"moonphase", 17, 90, [][2]int64{{0, 2400}, {60, 2600}, {140, 3900}, {184, 6200}}},
	{"moonphase", 4, 90, [][2]int64{{192, 700}, {214, 2400}, {239, 2400}}},
	{"logbook", 48, 900, [][2]int64{{0, 2200}, {239, 2200}}},
	{"aurora", 4, 120, [][2]int64{{82, 700}, {90, 4300}, {150, 4200}, {205, 3600}}},
	{"archiver", 2, 10, [][2]int64{{196, 200}, {212, 2700}, {232, 1500}}},
	{"nightradio", 1, 0, [][2]int64{{0, 480}, {239, 480}}},
	{"domekeeper", 1, 0, [][2]int64{{0, 340}, {239, 340}}},
	{"weathervane", 2, 12, [][2]int64{{0, 210}, {239, 210}}},
	{"shell", 6, 4, [][2]int64{{0, 120}, {239, 120}}},
	{"teatimer", 1, 0, [][2]int64{{0, 64}, {239, 64}}},
}

// size is how big a part is at a step, in MiB, or false when it is not running.
func (p storyPart) size(step int64) (int64, bool) {
	for i := 1; i < len(p.script); i++ {
		from, to := p.script[i-1], p.script[i]
		if step >= from[0] && step <= to[0] {
			return from[1] + (to[1]-from[1])*(step-from[0])/(to[0]-from[0]), true
		}
	}
	return 0, false
}

// storyReading is reading number step of the story, which loops forever.
func storyReading(step int) reading {
	r := reading{At: storyDuskMs + int64(step)*storyStepMs, TotalKiB: storyTotalMiB * 1024, UsedKiB: storySystemMiB * 1024}
	now := int64(step % storyNight)
	for i, part := range storyCast {
		mib, running := part.size(now)
		if !running {
			continue
		}
		// A wobble of up to one percent, because nothing real sits perfectly
		// still.
		mib += mib * (now * int64(5+2*i) % 9) / 800
		if part.name == "skycam" {
			// The camera fills a buffer and empties it, over and over.
			mib += now % 24 * 20
		}
		r.UsedKiB += mib * 1024
		r.Apps = append(r.Apps, appReading{Name: part.name, KiB: mib * 1024, Processes: part.processes, Resident: (mib + part.shared*int64(part.processes-1)) * 1024})
	}
	return r
}

// restartStory tells the story from the beginning, with steps readings already
// in. A real machine has no story.
func (s *state) restartStory(steps int) {
	if s.real {
		return
	}
	s.memory = newMemoryModel()
	s.storyStep = 0
	for s.storyStep < steps {
		s.playStory()
	}
}

func (s *state) playStory() {
	s.memory.observe(storyReading(s.storyStep))
	s.storyStep++
}
