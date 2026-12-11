// Which app is using the memory, and is it growing? Native counterpart of
// apps/demo/src/screens/memory.ts. Keep tracks and widths in sync;
// tests/demo_parity.py compares actual cells.
#include "model.hpp"
#include <numeric>
namespace demo {
namespace {
constexpr const char *apps_pane = "memory.apps", *log_pane = "memory.log";
/// Eighths of a cell, for bars that grow to the right and for ones that grow
/// up.
constexpr const char *rightward[] = {"", "▏", "▎", "▍", "▌", "▋", "▊", "▉"};
constexpr std::uint32_t upward[] = {' ',    0x2581, 0x2582, 0x2583, 0x2584,
                                    0x2585, 0x2586, 0x2587, 0x2588};
constexpr std::uint32_t upper_half = 0x2580, lower_half = 0x2584,
                        full_block = 0x2588, middle_dot = 0xb7;
constexpr int share_width = 10, lean_reach = 5, spark_width = 16;
/// Readings to one column of a spark.
constexpr int spark_stride = 4;

std::string repeated(std::string_view glyph, std::int64_t times) {
  std::string out;
  while (times-- > 0)
    out += glyph;
  return out;
}

// Colors.

Color level_color(const hq_theme &t, int level) {
  const Color colors[] = {t.success, t.accent, t.warning, t.danger};
  return colors[level];
}
/// Growing is the thing to worry about, so it is the warm color.
Color change_color(const hq_theme &t, const Memory &m, const App &app) {
  int way = heading(app);
  if (way > 0)
    return app.change >= big_step(m) ? t.danger : t.warning;
  return way < 0 ? t.success : t.muted;
}
Color slot_color(const hq_theme &t, int slot) {
  return t.graph[std::size_t(slot) % t.graph_count];
}
/// The color an app has everywhere on the screen, or muted when it is too small
/// to have one.
Color app_color(const hq_theme &t, const Memory &m, std::string_view name) {
  int slot = slot_of(m, name);
  return slot < 0 ? t.muted : slot_color(t, slot);
}
/// Everything that is not one of the colored apps.
Color rest_color(const hq_theme &t) {
  return hq_mix(t.background, t.muted, .45);
}

/// UI::panel has no footer and always draws its title in the theme's color.
struct Frame {
  std::string title, subtitle, footer;
  Color border = 0, title_color = 0, subtitle_color = 0;
};
void framed(UI &ui, Frame frame, Constraint size,
            std::function<void(UI &)> body) {
  auto regions = ui.regions;
  bool collapse = ui.collapse_borders();
  ui.draw_bordered(
      [=](Surface s) {
        hq_box_options o{};
        o.collapse = collapse;
        o.title = frame.title.c_str();
        if (!frame.subtitle.empty())
          o.subtitle = frame.subtitle.c_str();
        if (!frame.footer.empty())
          o.footer = frame.footer.c_str();
        o.border_style = Style().foreground(frame.border);
        if (frame.title_color)
          o.title_style = Style().foreground(frame.title_color);
        if (frame.subtitle_color)
          o.subtitle_style = Style().foreground(frame.subtitle_color);
        auto inside = s.box(o);
        auto r = inside.rect();
        UI p(inside.sub({1, 0, std::max(0, r.width - 2), r.height}), false, 0,
             regions, collapse);
        body(p);
        p.flush();
      },
      size, true);
}

// The machine.

/// One piece of the machine, and the colors to draw it in.
struct Segment {
  std::string label;
  std::int64_t kib;
  Color fg, bg;
  bool free;
};
/// The whole machine, cut up: the colored apps, everything else, and what is
/// free.
std::vector<Segment> segments(const Memory &m, const hq_theme &t) {
  std::vector<Segment> out;
  std::int64_t held = 0;
  for (auto &app : m.apps)
    if (int slot = slot_of(m, app.name); slot >= 0) {
      out.push_back(
          {app.name, app.kib, t.background, slot_color(t, slot), false});
      held += app.kib;
    }
  auto none = std::int64_t(0);
  out.push_back({"the rest", std::max(none, m.used_kib - held), t.foreground,
                 rest_color(t), false});
  out.push_back({"free", std::max(none, m.total_kib - m.used_kib), t.muted,
                 t.background, true});
  return out;
}
void draw_segment(Surface s, const Segment &part, int x, int width) {
  int height = s.rect().height;
  auto block = s.sub({x, 0, width, height});
  if (part.free)
    block.fill(middle_dot, Style().foreground(theme(s).border).background(part.bg));
  else
    block.fill(' ', Style().background(part.bg));
  // Too narrow for a few letters of the name is better left as plain color.
  if (width < 6)
    return;
  hq_text_options o{};
  o.has_max_columns = 1;
  o.max_columns = width - 2;
  o.style = Style(part.fg, part.bg, HQ_BOLD);
  s.text(x + 1, 0, part.label.c_str(), o);
  o.style = Style(part.fg, part.bg, 0);
  if (height > 1)
    s.text(x + 1, 1, size_text(part.kib).c_str(), o);
}
void draw_ribbon(Surface s, const Memory &m) {
  if (m.count == 0)
    return;
  auto parts = segments(m, theme(s));
  std::int64_t whole = 0, before = 0, width = s.rect().width;
  for (auto &part : parts)
    whole += part.kib;
  whole = std::max<std::int64_t>(1, whole);
  for (auto &part : parts) {
    auto x = before * width / whole;
    before += part.kib;
    draw_segment(s, part, int(x), int(before * width / whole - x));
  }
}
void draw_totals(Surface s, const Memory &m) {
  if (m.count == 0)
    return;
  auto &t = theme(s);
  auto color = level_color(t, m.level);
  int x = int(text(s, 0, 0, std::to_string(used_percent(m)) + "% full", color,
                   HQ_BOLD));
  x += int(text(s, x, 0, std::string(", ") + level_words[m.level], color));
  auto free = size_text(std::max<std::int64_t>(0, m.total_kib - m.used_kib));
  x += int(text(s, x, 0,
                "   " + size_text(m.used_kib) + " used of " +
                    size_text(m.total_kib) + ", " + free + " free",
                t.foreground));
  auto soon = outlook(m);
  int length = int(soon.size()), width = s.rect().width;
  if (length && x + length + 3 <= width)
    text(s, width - length, 0, soon, t.warning);
}
void machine_panel(UI &ui, const State &s, bool tall) {
  const Memory &m = s.memory;
  auto t = ui.t();
  Frame frame;
  frame.title = "Memory";
  frame.border = frame.subtitle_color = t.muted;
  if (m.count > 0) {
    frame.subtitle = level_words[m.level];
    frame.border = frame.subtitle_color = level_color(t, m.level);
  }
  if (!s.real)
    frame.footer = "an invented night at an observatory · r starts it over";
  framed(ui, frame, cells(tall ? 6 : 5), [&m, t, tall](UI &p) {
    auto said = headline(m);
    p.text(said.text,
           said.mood > 0   ? t.warning
           : said.mood < 0 ? t.success
                           : t.foreground,
           HQ_LEFT, cells(1), HQ_BOLD);
    p.draw([&m](Surface s) { draw_ribbon(s, m); }, cells(tall ? 2 : 1));
    p.draw([&m](Surface s) { draw_totals(s, m); }, cells(1));
  });
}

// Layers.

/// Where "tight" begins. The layers are drawn over it, so it shows until they
/// reach it.
void draw_tight_line(Surface s) {
  auto muted = theme(s).muted;
  int y = s.rect().height * (1000 - level_starts[1]) / 1000;
  for (int x = 0; x < s.rect().width; x += 3)
    s.set(x, y, middle_dot, Style().foreground(muted));
  text(s, 0, y, std::string(level_words[2]) + " ", muted);
}
/// One color for each slot and one for the rest. The picked app stays bright.
std::array<Color, color_slots + 1> layer_colors(const Memory &m,
                                                const hq_theme &t) {
  std::array<Color, color_slots + 1> out;
  int lit = slot_of(m, m.picked);
  for (int i = 0; i < color_slots; i++) {
    auto color = slot_color(t, i);
    out[std::size_t(i)] =
        lit < 0 || lit == i ? color : hq_mix(t.background, color, .55);
  }
  out[color_slots] = rest_color(t);
  return out;
}
/// The pixel at which each layer ends, counting up from the floor.
std::array<std::int64_t, color_slots + 1> layer_tops(const Stratum &column,
                                                     std::int64_t height) {
  auto filled =
      std::min(height, column.used_kib * height / column.total_kib);
  std::int64_t held = 0, below = 0;
  for (auto kib : column.bands)
    held += kib;
  // Apps can hold file pages the machine counts as free, so they may add up to
  // more than is used.
  auto whole = std::max({std::int64_t(1), column.used_kib, held});
  std::array<std::int64_t, color_slots + 1> tops;
  for (std::size_t i = 0; i < column.bands.size(); i++) {
    below += column.bands[i];
    tops[i] = below * filled / whole;
  }
  tops[color_slots] = filled;
  return tops;
}
/// Memory over time, like rock strata: one column to a reading, newest on the
/// right, and two pixels to a cell. The apps keep their place in the pile, so
/// one that grows is a layer that gets thicker.
void draw_layers(Surface s, const Memory &m) {
  auto &t = theme(s);
  auto colors = layer_colors(m, t);
  int width = s.rect().width, height = s.rect().height,
      first = int(m.strata.size()) - width;
  for (int x = std::max(0, -first); x < width; x++) {
    auto &column = m.strata[std::size_t(first + x)];
    auto tops = layer_tops(column, height * 2);
    auto color_at = [&](int pixel) -> std::optional<Color> {
      for (std::size_t layer = 0; layer < tops.size(); layer++) {
        if (pixel >= tops[layer])
          continue;
        // A layer whose color has since gone to another app joins the rest,
        // rather than look like that app.
        if (layer < m.slots.size() && !m.slots[layer].empty() &&
            m.slots[layer] != column.owners[layer])
          return colors[color_slots];
        return colors[layer];
      }
      return {};
    };
    for (int y = 0; y < height; y++) {
      int pixel = (height - 1 - y) * 2;
      auto lower = color_at(pixel), upper = color_at(pixel + 1);
      if (!lower)
        continue;
      if (!upper)
        s.set(x, y, lower_half,
              Style().foreground(*lower).background(t.background));
      else
        s.set(x, y, *upper == *lower ? full_block : upper_half,
              Style().foreground(*upper).background(*lower));
    }
  }
}
void layers_panel(UI &ui, const State &s, Constraint size) {
  const Memory &m = s.memory;
  auto &t = ui.t();
  Frame frame;
  frame.title = "Layers";
  frame.subtitle = m.picked;
  frame.subtitle_color = app_color(t, m, m.picked);
  frame.border = t.primary;
  framed(ui, frame, size, [&m](UI &p) {
    p.draw([&m](Surface s) {
      draw_tight_line(s);
      draw_layers(s, m);
    });
  });
}

// Apps.

std::string share_bar(std::int64_t kib, std::int64_t biggest) {
  auto eighths = kib * share_width * 8 / std::max<std::int64_t>(1, biggest);
  return repeated("█", eighths / 8) + rightward[eighths % 8];
}
std::string change_text(const App &app) {
  int way = heading(app);
  if (way == 0)
    return "steady";
  return way > 0 ? "▲ " + size_text(app.change)
                 : "▼ " + size_text(-app.change);
}
/// A bar that leans right for growing and left for shrinking, the furthest
/// mover filling its side.
std::string lean_bar(const App &app, std::int64_t furthest) {
  int way = heading(app);
  std::int64_t reach =
      way == 0 ? 0
               : std::max<std::int64_t>(
                     1, app.change * way * lean_reach / furthest);
  auto bar = repeated("━", reach);
  return way < 0 ? std::string(std::size_t(lean_reach - reach), ' ') + bar + "│"
                 : std::string(lean_reach, ' ') + "│" + bar;
}
/// The highest value, and the lowest worth drawing: never above three quarters
/// of the highest, or an app that is hardly moving would look as busy as one
/// that is.
struct Scale {
  std::int64_t lowest, highest;
  /// Which of so many steps a value is on.
  std::int64_t step(std::int64_t value, std::int64_t steps) const {
    return (value - lowest) * steps / (highest - lowest);
  }
};
Scale scale_of(const std::vector<std::int64_t> &values) {
  std::int64_t highest = 1;
  for (auto value : values)
    highest = std::max(highest, value);
  auto lowest = highest * 3 / 4;
  for (auto value : values)
    lowest = std::min(lowest, value);
  return {lowest, highest};
}
/// The last value of each run of four readings. Runs are counted from the very
/// first reading, so a column does not change once it is drawn.
std::vector<std::int64_t> sample_trail(const std::vector<std::int64_t> &trail,
                                       std::int64_t count) {
  std::vector<std::int64_t> out;
  auto last = (count - 1) / spark_stride;
  for (std::size_t i = 0; i < trail.size(); i++) {
    auto number = count - std::int64_t(trail.size() - i);
    if (number / spark_stride <= last - spark_width)
      continue;
    if (i + 1 == trail.size() || number % spark_stride == spark_stride - 1)
      out.push_back(trail[i]);
  }
  return out;
}
std::string spark(const App &app, std::int64_t count) {
  auto sampled = sample_trail(app.trail, count);
  auto scale = scale_of(sampled);
  std::string out(std::size_t(spark_width) - sampled.size(), ' ');
  for (auto kib : sampled)
    out += utf8(upward[1 + scale.step(kib, 7)]);
  return out;
}

struct AppColumn {
  Column column;
  std::function<std::string(const App &)> text;
  /// Empty for the theme's foreground.
  std::function<Color(const App &)> color;
};
/// As many columns as there is room for. The name takes whatever the rest
/// leave.
std::vector<AppColumn> columns_for(int width, const Memory &m,
                                   const AppRows &rows, const hq_theme &t) {
  auto biggest = rows.front()->kib;
  std::int64_t furthest = 1;
  for (auto *app : rows)
    furthest = std::max(furthest, std::abs(app->change));
  auto own = [&m, t](const App &app) { return app_color(t, m, app.name); };
  auto moved = [&m, t](const App &app) { return change_color(t, m, app); };
  std::vector<AppColumn> out = {
      {{"", 1}, [](const App &) { return "█"; }, own},
      {{"App", 8}, [](const App &app) { return app.name; }, {}},
      {{"Procs", 5, 1, 0, HQ_RIGHT},
       [](const App &app) { return std::to_string(app.processes); },
       [muted = t.muted](const App &) { return muted; }},
      {{"Memory", 8, 1, 0, HQ_RIGHT},
       [](const App &app) { return size_text(app.kib); },
       {}}};
  if (width >= 88)
    out.push_back({{"", share_width},
                   [biggest](const App &app) {
                     return share_bar(app.kib, biggest);
                   },
                   own});
  out.push_back({{"in " + span_text(watched_ms(m)), 10, 1, 0, HQ_RIGHT},
                 change_text,
                 moved});
  if (width >= 58)
    out.push_back({{" less│more ", lean_reach * 2 + 1},
                   [furthest](const App &app) {
                     return lean_bar(app, furthest);
                   },
                   moved});
  if (width >= 88)
    out.push_back({{"Lately", spark_width},
                   [count = m.count](const App &app) {
                     return spark(app, count);
                   },
                   own});
  // Every column has a gap after it, and the scrollbar has the last cell.
  int others = 1 - out[1].column.width;
  for (auto &one : out)
    others += one.column.width + 1;
  out[1].column.width = std::max(4, width - others);
  return out;
}
void apps_panel(UI &ui, State &s) {
  auto t = ui.t();
  auto rows = matching(s.memory, s.filter);
  auto running = std::accumulate(
      rows.begin(), rows.end(), std::int64_t(0),
      [](std::int64_t sum, const App *app) { return sum + app->processes; });
  Frame frame;
  frame.title = "Apps";
  frame.subtitle = s.filter.empty()
                       ? std::to_string(rows.size()) + " apps, " +
                             std::to_string(running) + " processes"
                       : "filter: " + s.filter;
  frame.border = t.accent;
  framed(ui, frame, fr(), [&s, rows, t](UI &p) {
    if (rows.empty()) {
      p.label(s.filter.empty() ? "Waiting for the first reading."
                               : "No app has that in its name.");
      return;
    }
    auto columns = columns_for(p.width(), s.memory, rows, t);
    Table table;
    table.pane = &s.panes[apps_pane];
    for (auto &one : columns)
      table.columns.push_back(one.column);
    for (auto *app : rows) {
      TableRow row;
      for (auto &one : columns) {
        row.cells.push_back(one.text(*app));
        row.colors.push_back(one.color ? one.color(*app) : 0);
      }
      table.rows.push_back(std::move(row));
    }
    p.table(std::move(table), apps_pane);
  });
}

// The picked app.

std::vector<KeyValue> facts(const Memory &m, const App &app,
                            const hq_theme &t) {
  std::vector<KeyValue> out = {
      kv("Memory",
         size_text(app.kib) + ", " +
             std::to_string(percent_of(app.kib, m.total_kib)) +
             "% of it all",
         t.foreground),
      kv("In " + span_text(watched_ms(m)), change_text(app),
         change_color(t, m, app)),
      kv("Range", size_text(app.least) + " to " + size_text(app.most),
         t.foreground),
      kv("Processes", std::to_string(app.processes), t.foreground)};
  auto twice = app.resident - app.kib;
  if (twice >= 1024)
    out.push_back(
        kv("Shared", size_text(twice) + ", counted once", t.muted));
  return out;
}
/// An app's own history, one column to a reading, newest on the right.
void draw_hills(Surface s, const std::vector<std::int64_t> &trail,
                Color color) {
  int width = s.rect().width, height = s.rect().height;
  int skipped = std::max(0, int(trail.size()) - width);
  std::vector<std::int64_t> values(trail.begin() + skipped, trail.end());
  auto scale = scale_of(values);
  int x = width - int(values.size());
  for (auto kib : values) {
    int eighths = 1 + int(scale.step(kib, height * 8 - 1));
    for (int up = 0; up * 8 < eighths; up++)
      s.set(x, height - 1 - up, upward[std::min(8, eighths - up * 8)],
            Style().foreground(color));
    x++;
  }
}
void picked_panel(UI &ui, const State &s, int extent) {
  const Memory &m = s.memory;
  auto t = ui.t();
  auto found = std::find_if(m.apps.begin(), m.apps.end(), [&](const App &app) {
    return app.name == m.picked;
  });
  const App *app = found == m.apps.end() ? nullptr : &*found;
  Frame frame;
  frame.title = "No app picked";
  frame.title_color = t.muted;
  frame.border = t.secondary;
  if (app) {
    static const char *const ways[] = {"shrinking", "steady", "growing"};
    frame.title = app->name;
    frame.title_color = app_color(t, m, app->name);
    frame.subtitle = ways[heading(*app) + 1];
    frame.subtitle_color = change_color(t, m, *app);
  }
  framed(ui, frame, cells(extent), [&m, app, t](UI &p) {
    if (!app)
      return;
    p.keys(facts(m, *app, t));
    p.draw([&m, app](Surface s) {
      draw_hills(s, app->trail, app_color(theme(s), m, app->name));
    });
  });
}

// The log.

std::pair<const char *, Color> log_style(LogKind kind, const hq_theme &t) {
  switch (kind) {
  case LogKind::up:
    return {"▲", t.warning};
  case LogKind::down:
    return {"▼", t.success};
  case LogKind::gone:
    return {"×", t.accent};
  case LogKind::tight:
    return {"!", t.warning};
  case LogKind::full:
    return {"!", t.danger};
  case LogKind::calm:
    break;
  }
  return {"✓", t.success};
}
/// Newest at the bottom, the way a log reads, scrolled back by `back` lines.
void draw_noticed(Surface s, const std::vector<LogLine> &log, int back) {
  auto &t = theme(s);
  int height = s.rect().height, total = int(log.size());
  int start = std::max(0, total - height - back);
  for (int y = 0; y < height && start + y < total; y++) {
    auto &line = log[std::size_t(start + y)];
    auto look = log_style(line.kind, t);
    int x = int(text(s, 0, y, time_of_day(line.at, line.zone) + " ", t.muted));
    text(s, x, y, look.first + (" " + line.text), look.second);
  }
}
void noticed_panel(UI &ui, State &s, Constraint size) {
  auto total = s.memory.log.size();
  Frame frame;
  frame.title = "Noticed";
  if (total)
    frame.subtitle = std::to_string(total);
  frame.border = ui.t().warning;
  framed(ui, frame, size, [&s](UI &p) {
    auto &log = s.memory.log;
    if (log.empty()) {
      p.label("Nothing worth a mention yet.");
      return;
    }
    Pane *pane = &s.panes[log_pane];
    pane->log = true;
    pane->total = int(log.size());
    pane->capacity = p.height();
    p.draw_region(
        [&log, pane](Surface s) { draw_noticed(s, log, pane->offset); }, fr(),
        log_pane);
  });
}

/// History and the picked app above, the list and the log below.
void wide_body(UI &ui, State &s) {
  int upper = std::max(10, (ui.height() - 6) * 2 / 5);
  int log_width = std::clamp(ui.width() * 2 / 5, 44, 60);
  ui.row(
      cells(upper), s.panel_gap(),
      [&s](UI &row) {
        layers_panel(row, s, fr());
        picked_panel(row, s, 38);
      },
      true);
  ui.row(
      fr(), s.panel_gap(),
      [&s, log_width](UI &row) {
        apps_panel(row, s);
        noticed_panel(row, s, cells(log_width));
      },
      true);
}
/// Two columns: what there is on the left, what has been happening on the
/// right.
void small_body(UI &ui, State &s, bool tall) {
  int right = ui.width() * 2 / 5, upper = std::max(5, (ui.height() - 5) / 2);
  ui.row(
      fr(), s.panel_gap(),
      [&s, tall, right, upper](UI &row) {
        row.col(
            fr(), 0,
            [&s, tall](UI &column) {
              apps_panel(column, s);
              if (tall)
                picked_panel(column, s, 9);
            },
            true);
        row.col(
            cells(right), 0,
            [&s, upper](UI &column) {
              layers_panel(column, s, cells(upper));
              noticed_panel(column, s, fr());
            },
            true);
      },
      true);
}
} // namespace

void memory_screen(UI &ui, State &s) {
  bool tall = ui.height() >= 24;
  // Settled before anything is drawn, because every panel shows which app it
  // is.
  auto rows = matching(s.memory, s.filter);
  auto &cursor = s.panes[apps_pane];
  cursor.total = int(rows.size());
  cursor.selected = follow_pick(s.memory, rows, cursor.selected);
  machine_panel(ui, s, tall);
  if (tall && ui.width() >= 100)
    wide_body(ui, s);
  else
    small_body(ui, s, tall);
}
} // namespace demo
