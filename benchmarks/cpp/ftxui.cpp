// FTXUI side of benchmarks/README.md.
//   ftxui-bench [iterations]   JSON lines
//   ftxui-bench --show         print the scene as plain text
//
// FTXUI's Screen is a cell buffer, but it has no public differ:
// Screen::ToString() serializes the whole frame every time (the interactive
// loop redraws everything too). So every workload here emits the full frame,
// which is what the README asks of a library without a differ.
//
// Color support is forced to TrueColor; otherwise Color::RGB quietly
// downgrades to the 256-color palette depending on $COLORTERM.
#include <ftxui/dom/elements.hpp>
#include <ftxui/dom/node.hpp>
#include <ftxui/dom/table.hpp>
#include <ftxui/screen/color.hpp>
#include <ftxui/screen/screen.hpp>
#include <ftxui/screen/terminal.hpp>

#include <algorithm>
#include <string>
#include <vector>

#include "common.hpp"

#ifndef FTXUI_VERSION
#define FTXUI_VERSION "unknown"
#endif

using namespace ftxui;

// hqtui's default "dark" theme, so both draw the same colored cells. Set in
// main, after SetColorSupport: Color::RGB picks its encoding when constructed.
static Color kBg, kFg, kMuted, kBorder, kTitle;
static void theme_colors() {
  kBg = Color::RGB(0x05, 0x07, 0x0a);
  kFg = Color::RGB(0xc6, 0xd0, 0xdb);
  kMuted = Color::RGB(0x5a, 0x6b, 0x7d);
  kBorder = Color::RGB(0x24, 0x30, 0x40);
  kTitle = Color::RGB(0x7e, 0xe2, 0xff);
}

static Element scene(const SceneRows &data) {
  std::vector<std::vector<std::string>> cells;
  cells.reserve(kRows + 1);
  cells.push_back({"PID", "Name", "CPU%", "MEM%"});
  for (auto &r : data.rows) cells.push_back({r.pid, r.name, r.cpu, r.mem});
  Table table(cells);
  table.SelectAll().SeparatorVertical(EMPTY); // one blank column between columns
  table.SelectRow(0).Decorate(bold);
  table.SelectRow(0).Decorate(color(kMuted));
  const int widths[4] = {8, 0, 7, 7};
  for (int c = 0; c < 4; ++c)
    if (widths[c]) {
      table.SelectColumn(c).DecorateCells(align_right);
      table.SelectColumn(c).DecorateCells(size(WIDTH, EQUAL, widths[c]));
    }
  return window(text(" Processes ") | bold | color(kTitle), table.Render() | color(kFg) | flex) | color(kBorder) |
         bgcolor(kBg);
}

int main(int argc, char **argv) {
  int iterations = parse_args(argc, argv);
  if (iterations < 0) {
    std::fprintf(stderr, "usage: ftxui-bench [iterations>=100] | --show\n");
    return 2;
  }
  if (iterations == 0) {
    theme_colors();
    Screen screen(kWidth, kHeight);
    Render(screen, scene(SceneRows()));
    for (int y = 0; y < kHeight; ++y) {
      std::string line;
      for (int x = 0; x < kWidth; ++x) {
        const std::string &c = screen.CellAt(x, y).character;
        line += c.empty() ? " " : c;
      }
      std::puts(line.c_str());
    }
    return 0;
  }

  Terminal::SetColorSupport(Terminal::Color::TrueColor);
  theme_colors();
  const char *core_note = "no public differ: CellAt writes, then Screen::ToString() of the whole frame every tick";
  static const char *const core[3] = {"core.unchanged", "core.sparse", "core.full"};
  for (int mode = 0; mode < 3; ++mode) {
    Screen screen(kWidth, kHeight);
    const Color fg = Color::RGB(88, 166, 255), bg = Color::RGB(5, 7, 10);
    int count = mode == 0 ? 0 : mode == 1 ? 100 : kCells;
    std::string out;
    std::size_t bytes = 0;
    double start = 0;
    for (int tick = -100; tick < iterations; ++tick) {
      if (tick == 0) start = now_ns();
      for (int i = 0; i < count; ++i) {
        int pos = mode == 1 ? i * 97 % kCells : i;
        Cell &cell = screen.CellAt(pos % kWidth, pos / kWidth);
        cell.character.assign(1, char('A' + (tick + 100 + i) % 26));
        cell.foreground_color = fg;
        cell.background_color = bg;
      }
      out.clear();
      screen.ToString(out);
      if (tick >= 0) bytes += out.size();
    }
    emit("ftxui", FTXUI_VERSION, core[mode], iterations, (now_ns() - start) / iterations, double(bytes) / iterations,
         core_note);
  }

  int scene_iterations = std::max(100, iterations / 4);
  for (int update = 0; update < 2; ++update) {
    Screen screen(kWidth, kHeight);
    SceneRows data;
    std::string out;
    std::size_t bytes = 0;
    double start = 0;
    for (int tick = -100; tick < scene_iterations; ++tick) {
      if (tick == 0) start = now_ns();
      if (update) data.update(tick);
      screen.Clear();
      Render(screen, scene(data));
      out.clear();
      screen.ToString(out);
      if (tick >= 0) bytes += out.size();
    }
    emit("ftxui", FTXUI_VERSION, update ? "scene.update" : "scene.full", scene_iterations,
         (now_ns() - start) / scene_iterations, double(bytes) / scene_iterations,
         update ? "no public differ: whole frame via Screen::ToString() every tick; window + Table"
                : "window + Table, Screen::ToString()");
  }
  return 0;
}
