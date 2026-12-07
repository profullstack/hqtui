// hqtui C++ port side of benchmarks/README.md.
//   hqtui-bench [iterations]   JSON lines
//   hqtui-bench --show         print the scene as plain text
//
// Core is ports/cpp/tests/benchmark.cpp. The scene uses the deferred UI
// builder from <hqtui/widgets.hpp>: ui.panel("Processes", table).
#include <hqtui.hpp>
#include <hqtui/widgets.hpp>

#include <algorithm>
#include <utility>
#include <vector>

#include "common.hpp"

#ifndef HQTUI_VERSION
#define HQTUI_VERSION "unknown"
#endif

using namespace hqtui;

static void render(Buffer &buffer, const hq_theme *theme, const SceneRows &data) {
  buffer.clear(theme->background, theme->foreground);
  Table table;
  table.columns = {{"PID", 8, 1, 0, HQ_RIGHT}, {"Name"}, {"CPU%", 7, 1, 0, HQ_RIGHT}, {"MEM%", 7, 1, 0, HQ_RIGHT}};
  table.rows.reserve(kRows);
  for (auto &r : data.rows) table.rows.push_back({{r.pid, r.name, r.cpu, r.mem}, {}});
  UI ui(buffer.surface(theme));
  ui.panel("Processes", [table = std::move(table)](UI &p) { p.table(table); });
  ui.flush();
}

int main(int argc, char **argv) {
  int iterations = parse_args(argc, argv);
  if (iterations < 0) {
    std::fprintf(stderr, "usage: hqtui-bench [iterations>=100] | --show\n");
    return 2;
  }
  const hq_theme *theme = hq_theme_at(0);

  if (iterations == 0) {
    Buffer screen(kWidth, kHeight);
    render(screen, theme, SceneRows());
    for (int y = 0; y < kHeight; ++y) std::puts(screen.row(y).c_str());
    return 0;
  }

  static const char *const core[3] = {"core.unchanged", "core.sparse", "core.full"};
  for (int mode = 0; mode < 3; ++mode) {
    Buffer a(kWidth, kHeight), b(kWidth, kHeight);
    Encoder encoder;
    auto style = Style(rgb(88, 166, 255), rgb(5, 7, 10));
    int count = mode == 0 ? 0 : mode == 1 ? 100 : kCells;
    std::size_t bytes = 0;
    double start = 0;
    for (int tick = -100; tick < iterations; ++tick) {
      if (tick == 0) start = now_ns();
      for (int i = 0; i < count; ++i) {
        int pos = mode == 1 ? i * 97 % kCells : i;
        b.set(pos % kWidth, pos / kWidth, std::uint32_t('A' + (tick + 100 + i) % 26), style);
      }
      auto out = encoder.encode(a, b, tick == -100);
      if (tick >= 0) bytes += out.output.size();
      a.copy_from(b);
    }
    emit("hqtui", HQTUI_VERSION, core[mode], iterations, (now_ns() - start) / iterations,
         double(bytes) / iterations, "");
  }

  int scene_iterations = std::max(100, iterations / 4);
  {
    Buffer blank(kWidth, kHeight), screen(kWidth, kHeight);
    Encoder encoder;
    SceneRows data;
    std::size_t bytes = 0;
    double start = 0;
    for (int tick = -100; tick < scene_iterations; ++tick) {
      if (tick == 0) start = now_ns();
      render(screen, theme, data);
      encoder.invalidate(); // a fresh encoder per frame, as the reference does
      auto out = encoder.encode(blank, screen, true);
      if (tick >= 0) bytes += out.output.size();
    }
    emit("hqtui", HQTUI_VERSION, "scene.full", scene_iterations, (now_ns() - start) / scene_iterations,
         double(bytes) / scene_iterations, "");
  }
  {
    Buffer prev(kWidth, kHeight), next(kWidth, kHeight);
    Encoder encoder;
    SceneRows data;
    std::size_t bytes = 0;
    double start = 0;
    for (int tick = -100; tick < scene_iterations; ++tick) {
      if (tick == 0) start = now_ns();
      data.update(tick);
      render(next, theme, data);
      auto out = encoder.encode(prev, next, tick == -100);
      if (tick >= 0) bytes += out.output.size();
      std::swap(prev, next);
    }
    emit("hqtui", HQTUI_VERSION, "scene.update", scene_iterations, (now_ns() - start) / scene_iterations,
         double(bytes) / scene_iterations, "");
  }
  return 0;
}
