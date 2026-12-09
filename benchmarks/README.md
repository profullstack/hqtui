# hqtui vs the other TUI library in each language

Every hqtui implementation (the TypeScript reference, the native ports and the
shared-engine bindings) is benchmarked against the TUI library people already
reach for in that language, on the same workloads, on the same machine, in one
serial run.

| Language | hqtui implementation | Compared against |
|---|---|---|
| TypeScript | `packages/hqtui` | [Ink](https://github.com/vadimdemedes/ink) and [vercel-labs/tui](https://github.com/vercel-labs/tui), on Bun and compiled to native with scriptc |
| Rust | `ports/rust` | [ratatui](https://ratatui.rs) |
| Go | `ports/go` | [Lip Gloss](https://github.com/charmbracelet/lipgloss) and [ultraviolet](https://github.com/charmbracelet/ultraviolet) (the cell differ Bubble Tea v2 renders through) |
| Python | `ports/python` | [Rich](https://github.com/Textualize/rich) |
| Zig | `ports/zig` | [libvaxis](https://github.com/rockorager/libvaxis) |
| C | `ports/c` | [ncurses](https://invisible-island.net/ncurses/) |
| C++ | `ports/cpp` | [FTXUI](https://github.com/ArthurSonzogni/FTXUI) |
| Nim | `ports/nim` (binding) | [illwill](https://github.com/johnnovak/illwill) |
| Ruby | `ports/ruby` (binding) | [TTY toolkit](https://ttytoolkit.org) (tty-table, tty-box) |
| PHP | `ports/php` (binding) | [php-tui](https://github.com/php-tui/php-tui) |
| Perl | `ports/perl` (binding) | [Curses](https://metacpan.org/pod/Curses) (ncurses) |
| COBOL | `ports/cobol` | none: no TUI library exists to compare against |

Results: [RESULTS.md](RESULTS.md). Run everything:

```sh
bun benchmarks/run.ts            # build + run every suite, write RESULTS.md
bun benchmarks/run.ts rust go    # only these languages
```

Competitor dependencies live only under `benchmarks/<language>/`. The ports
themselves stay dependency-free.

## Workloads

All workloads use a **200 x 50** grid (10,000 cells), **truecolor** output, and
produce the escape bytes **in memory** (a growable byte buffer, `io::sink`-style
writer, or string). Terminal I/O is excluded. Every workload runs **100 warm-up
ticks** before timing starts. Timing covers the whole loop body.

A benchmark binary takes one optional argument, `iterations` (default 2000).
Core workloads run `iterations` ticks; scene workloads run `max(100, iterations / 4)`.

### Core: cell writes + diff encode

Identical to `ports/c/tests/benchmark.c`, which is the reference.

- Two buffers `prev` and `next`, 200x50. Style: fg `rgb(88,166,255)`, bg `rgb(5,7,10)`, no attributes.
- For each tick (`tick` runs from -100 to `iterations - 1`):
  1. write `count` cells into `next`: for `i` in `0..count`, position
     `pos = (sparse ? i*97 % 10000 : i)`, `x = pos % 200`, `y = pos / 200`,
     character `'A' + ((tick + 100 + i) % 26)`, with the style above;
  2. diff-encode `prev -> next` into the in-memory output (the first warm-up
     tick, `tick == -100`, is a forced full repaint);
  3. copy `next` into `prev`.
- `core.unchanged`: `count = 0`. Measures the cost of finding nothing to do.
- `core.sparse`: `count = 100`. A spinner, a clock, a few counters.
- `core.full`: `count = 10000`. Every cell changes every frame.

A competitor that has a cell buffer but no differ (or whose differ is not
public) runs the same cell writes and renders the whole frame, and says so in
`note`. A competitor with no cell-addressable buffer at all reports `n/a`.

### Scene: build a screen from widgets and encode it

What an application pays each frame: build the widget tree, lay it out, draw it,
encode it.

The scene: one bordered panel titled `Processes` filling the 200x50 screen,
containing a table with the header `PID | Name | CPU% | MEM%` and 60 data rows.
Row `i` (0-based) is `pid = 1000 + i`, `name = "process-" + i`,
`cpu = (i % 100) / 2` and `mem = (i % 40) / 3`, both formatted with one
decimal. PID, CPU% and MEM% are right-aligned with widths 8, 7, 7; Name takes the
rest. Rows that do not fit are clipped (the library's normal behaviour).

- `scene.full`: every tick builds and renders the scene from scratch and encodes
  the whole frame (as if to a blank terminal).
- `scene.update`: every tick changes row `t % 60`'s CPU to
  `((t * 7) % 1000) / 10`, where `t = tick + 100` counts from 0 including warm-up, rebuilds and renders the scene, and encodes only
  the difference from the previous frame. Libraries without a differ (Rich, FTXUI,
  Lip Gloss, TTY, Ink's string output) emit the whole frame and say so in `note`.

Use each library's idiomatic widgets (ratatui `Table` in a `Block`, Lip Gloss
`table` with a border, Rich `Table` in a `Panel`, FTXUI `Table`, ...). Exact cell
output does not need to match between libraries; the workload shape does.

## Output

Each benchmark binary prints one JSON object per line, one line per
(library, workload):

```json
{"language":"rust","library":"ratatui","library_version":"0.29.0","runtime":"rustc 1.97.1",
 "workload":"core.sparse","width":200,"height":50,"iterations":2000,
 "ns_per_frame":5123.4,"bytes_per_frame":1650.0,"note":""}
```

`ns_per_frame` is wall time for the timed loop divided by iterations.
`bytes_per_frame` is the mean encoded output per timed frame. A workload that
cannot be run honestly prints `"ns_per_frame":null` and the reason in `note`.

## Reading the numbers

These are in-memory rendering costs on one machine. They are descriptive, never
a CI threshold. Byte counts matter as much as time: a library that is fast
because it emits three times the bytes moves the cost to the terminal and the
network (SSH, mosh, tmux).
