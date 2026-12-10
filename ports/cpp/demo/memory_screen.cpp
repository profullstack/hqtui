// Derived from ram, https://github.com/cesarferreira/ram
// Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
#include "model.hpp"
namespace demo {
/// Apps with a segment of their own in the stacked bar; the rest are "other".
static constexpr std::size_t SEGMENTS = 10;
static constexpr int SPARK_WIDTH = 8, BAR_WIDTH = 16;
/// The bottom of the chart, as a share of memory: an idle machine is not at 0.
static constexpr double CHART_FLOOR = .2;
using Rows = std::shared_ptr<const std::vector<AppRow>>;

static Color load_color(const hq_theme &t, Load load) {
  return load == Load::crit   ? t.danger
         : load == Load::high ? t.warning
                              : t.success;
}
/// Twelve distinguishable colors from a theme that defines six.
static Color app_color(const hq_theme &t, const AppRow &row) {
  if (row.group)
    return t.muted;
  auto index = std::size_t(row.color), count = std::size_t(t.graph_count);
  auto color = hq_series(&t, index);
  return index % (count * 2) >= count ? hq_mix(color, t.background, .45)
                                      : color;
}
/// Growing fast enough to have raised an event.
static bool hot(const AppRow &row) { return !row.group && row.delta > HOT; }
/// Moving enough to be worth a number in the delta column.
static bool moving(const AppRow &row) {
  return !row.group && std::abs(row.delta) >= .1 * GIB;
}

/// Keep the cursor on the app it was put on. Rows trade places as apps grow,
/// and a cursor that stayed on a row number would inspect a different app each
/// time.
static void follow_app(State &s, Pane &p, std::vector<std::string> names) {
  auto &cursor = s.memory_cursor;
  // Anything that moved the pane since the last frame was the user choosing.
  if (p.selected != cursor.index) {
    auto row = std::size_t(std::max(0, p.selected));
    cursor.name = row < cursor.order.size() ? cursor.order[row]
                  : row < names.size()      ? names[row]
                                            : "";
  }
  auto found = std::find(names.begin(), names.end(), cursor.name);
  if (found == names.end())
    cursor.name = names.empty() ? "" : names[0];
  cursor.index = found == names.end() ? 0 : int(found - names.begin());
  cursor.order = std::move(names);
  p.selected = cursor.index;
}

static std::string sparkline(const MemoryTracker &tracker,
                             const std::string &name, double time) {
  double step = double(TREND_SPAN) / SPARK_WIDTH;
  std::vector<double> values;
  for (int i = SPARK_WIDTH - 1; i >= 0; i--)
    values.push_back(tracker.bytes(name, time - i * step));
  auto ends = std::minmax_element(values.begin(), values.end());
  double low = *ends.first;
  // A wiggle of a few MiB is noise, and stretching it to full height lies.
  double range = std::max(*ends.second - low, .05 * GIB);
  std::string out;
  for (double v : values)
    out += utf8(0x2581u +
                uint32_t(std::min(7, int(std::floor((v - low) / range * 8)))));
  return out;
}

/// The whole machine as one bar: each app, "other", "system", then what is
/// free.
static void draw_stack(Surface surface, const std::vector<AppRow> &rows,
                       double total, const hq_theme &t) {
  int w = surface.rect().width, h = surface.rect().height;
  std::vector<std::pair<double, Color>> segments;
  double other = 0, system = 0;
  for (auto &row : rows) {
    if (row.group)
      system = row.bytes;
    else if (segments.size() < SEGMENTS)
      segments.push_back({row.bytes, hot(row) ? t.warning : app_color(t, row)});
    else
      other += row.bytes;
  }
  segments.push_back({other, t.border});
  segments.push_back({system, t.muted});

  // Where each segment ends, in eighths of a column, which is as fine as a
  // terminal can draw an edge.
  std::vector<int> ends;
  double sum = 0;
  for (auto &segment : segments) {
    sum += segment.first;
    ends.push_back(
        int(std::min(double(w * 8),
                     std::floor(sum / std::max(1., total) * w * 8 + .5))));
  }
  auto color_at = [&](int eighth) -> Color {
    for (std::size_t i = 0; i < ends.size(); i++)
      if (eighth < ends[i])
        return segments[i].second;
    return t.background;
  };
  for (int x = 0; x < w; x++) {
    Color left = color_at(x * 8);
    int edge = 8;
    for (int e = 1; e < 8; e++)
      if (color_at(x * 8 + e) != left) {
        edge = e;
        break;
      }
    Color right = edge == 8 ? left : color_at(x * 8 + edge);
    // Free memory: a dotted floor, so the bar's empty end still reads as bar.
    bool free = edge == 8 && left == t.background;
    for (int y = 0; y < std::min(2, h); y++)
      if (free)
        surface.set(x, y, y == 1 && x % 2 == 0 ? 0xb7 : ' ',
                    Style().foreground(t.muted));
      else
        // The left `edge` eighths are one color and the rest another: U+2588
        // is the full block, and the partial ones after it narrow by an eighth.
        surface.set(x, y, 0x2590u - uint32_t(edge),
                    Style().foreground(left).background(right));
  }
  if (h < 3)
    return;
  auto mark = [&](double ratio, const char *label, Color color) {
    int x = int(std::floor(ratio * w + .5)) - 1;
    text(surface, x - 5, 2, label, t.muted);
    text(surface, x, 2, "▲", color);
  };
  mark(HIGH_LOAD, "high", t.warning);
  mark(CRIT_LOAD, "crit", t.danger);
}

/// Memory in use over the last CHART_SPAN seconds, amber and red past the
/// marks.
static void draw_history(Surface surface, const MemoryTracker &tracker,
                         double time, const hq_theme &t) {
  const int gutter = 5;
  int w = surface.rect().width - gutter, h = surface.rect().height - 1;
  if (w < 8 || h < 3)
    return;
  int units = h * 2;
  auto level = [&](double ratio) {
    return (ratio - CHART_FLOOR) / (1 - CHART_FLOOR) * units;
  };
  double step = double(CHART_SPAN) / w;
  // Snapped to whole columns, so the curve scrolls rather than shimmering.
  double newest = std::floor(time / step) * step;
  int mark = h - 1 - int(std::floor(level(HIGH_LOAD) / 2));
  for (int x = 0; x < w; x++) {
    double ratio = tracker.used(newest - (w - 1 - x) * step) /
                   std::max(1., tracker.total);
    Color color = load_color(t, load_of(ratio)),
          fill = hq_mix(t.background, color, .22);
    // Half-cells filled: the last of them is the line, the rest its shade.
    int top = int(std::clamp(std::floor(level(ratio)), 1., double(units)));
    for (int y = 0; y < h; y++) {
      int below = (h - 1 - y) * 2;
      if (below + 2 < top)
        surface.set(gutter + x, y, 0x2588, Style().foreground(fill));
      else if (below + 2 == top)
        surface.set(gutter + x, y, 0x2580,
                    Style().foreground(color).background(fill));
      else if (below + 1 == top)
        surface.set(gutter + x, y, 0x2584, Style().foreground(color));
      else if (y == mark && x % 2 == 0)
        surface.set(gutter + x, y, 0x254c, Style().foreground(t.muted));
    }
  }
  text(surface, 0, 0, "100%", t.muted);
  text(surface, 0, mark, " 85%", t.muted);
  text(surface, 0, h - 1, " 20%", t.muted);
  text(surface, gutter, h, "-" + std::to_string(CHART_SPAN) + "s", t.muted);
  text(surface, gutter + w - 3, h, "now", t.muted);
}

static std::string lower(std::string s) {
  for (auto &c : s)
    if (c >= 'A' && c <= 'Z')
      c = char(c - 'A' + 'a');
  return s;
}
static Column column(std::string title, int width, int align = HQ_LEFT) {
  Column c;
  c.title = std::move(title);
  c.width = width;
  c.align = align;
  return c;
}
static void apps_panel(UI &ui, State &s, const Rows &all, double used,
                       Constraint size) {
  auto filter = lower(s.filter);
  auto shown = std::make_shared<std::vector<AppRow>>();
  std::size_t apps = 0;
  for (auto &row : *all) {
    apps += !row.group;
    if (filter.empty() || lower(row.name).find(filter) != std::string::npos)
      shown->push_back(row);
  }
  Rows rows = shown;
  double time = s.memory_now - LAG;
  ui.panel(
      "Apps by memory",
      [rows, used, time, &s](UI &p) {
        auto t = p.t();
        auto &list = s.panes["memory.apps"];
        std::vector<std::string> names;
        double largest = 1;
        for (auto &row : *rows) {
          names.push_back(row.name);
          largest = std::max(largest, row.bytes);
        }
        follow_app(s, list, std::move(names));
        bool wide = p.width() >= 64;
        auto share = [used](const AppRow &row) {
          return percent(row.bytes / std::max(1., used));
        };
        Table table;
        table.pane = &list;
        auto name = column("App", -1);
        name.min = 8;
        name.fr = 1;
        table.columns = {column(" ", 1), name};
        if (wide)
          table.columns.push_back(column("", BAR_WIDTH));
        table.columns.push_back(column("Used", 10, HQ_RIGHT));
        table.columns.push_back(column("Share", 5, HQ_RIGHT));
        if (wide)
          table.columns.push_back(
              column("Last " + std::to_string(TREND_SPAN) + "s", SPARK_WIDTH));
        table.columns.push_back(column("±GiB", 7, HQ_RIGHT));
        for (auto &row : *rows) {
          TableRow line;
          auto cell = [&line](std::string value, Color color) {
            line.cells.push_back(std::move(value));
            line.colors.push_back(color);
          };
          Color own = app_color(t, row);
          cell("■", own);
          cell(row.name, row.group ? t.muted : t.foreground);
          if (wide) {
            std::string bar;
            int length = int(std::floor(row.bytes / largest * BAR_WIDTH + .5));
            for (int i = 0; i < length; i++)
              bar += "━";
            cell(bar, hot(row) ? t.warning : own);
          }
          cell(bytes(row.bytes), hot(row) ? t.warning : t.foreground);
          cell(share(row), t.muted);
          if (wide)
            cell(row.group ? "" : sparkline(s.memory, row.name, time),
                 hot(row) ? t.warning : t.muted);
          if (moving(row))
            cell((row.delta > 0 ? "▲ " : "▼ ") + signed_gib(row.delta),
                 row.delta > 0 ? t.warning : t.success);
          else
            cell("·", t.muted);
          table.rows.push_back(std::move(line));
        }
        p.table(std::move(table), "memory.apps");

        if (rows->empty() || p.height() < 12)
          return;
        auto &app = (*rows)[std::size_t(list.selected)];
        p.divider("inspect");
        auto held = bytes(app.bytes) + " · " + share(app) + " of used";
        if (app.group) {
          p.text(app.name + " · " + held, t.foreground, HQ_LEFT, cells(1),
                 HQ_BOLD);
          p.text("Not held by any one process: the kernel and its drivers.",
                 t.muted);
          return;
        }
        p.text(app.name + " · " + std::to_string(app.processes) +
                   (app.processes == 1 ? " process · " : " processes · ") +
                   held,
               t.foreground, HQ_LEFT, cells(1), HQ_BOLD);
        // One runaway process reads differently from two dozen ordinary ones.
        bool runaway =
            app.processes > 1 && app.largest / std::max(1., app.bytes) > .45;
        p.text((app.processes > 1 ? "Largest   one process holds "
                                  : "Largest   a single process · ") +
                   bytes(app.largest),
               runaway ? t.warning : t.muted);
        if (moving(app))
          p.text((app.delta > 0 ? "Trend     growing · "
                                : "Trend     shrinking · ") +
                     signed_gib(app.delta) + " GiB in " +
                     std::to_string(TREND_SPAN) + " s",
                 app.delta > 0 ? t.warning : t.success);
        else
          p.text("Trend     steady", t.muted);
      },
      size,
      filter.empty() ? std::to_string(apps) + " apps" : "filter: " + s.filter,
      ui.t().primary);
}

/// The first `count` characters, for text that types itself in.
static std::string typed(const std::string &value, double count) {
  std::size_t end = 0;
  for (double n = 0; end < value.size() && n < count; n++)
    do
      end++;
    while (end < value.size() &&
           (static_cast<unsigned char>(value[end]) & 192) == 128);
  return value.substr(0, end);
}
static void events_panel(UI &ui, State &s, int height) {
  ui.panel(
      "Events",
      [&s](UI &p) {
        if (s.memory.events.empty()) {
          p.label("All quiet.");
          return;
        }
        auto &t = p.t();
        std::vector<LogEntry> entries;
        for (auto &event : s.memory.events) {
          LogEntry entry;
          entry.time = event->clock;
          entry.message = typed(
              event->text,
              std::max(1., std::floor((s.memory_now - event->born) * 40)));
          entry.color = event->kind == MemoryEvent::up     ? t.warning
                        : event->kind == MemoryEvent::down ? t.success
                                                  : load_color(t, event->level);
          entries.push_back(std::move(entry));
        }
        p.log(std::move(entries), &s.panes["memory.events"], "memory.events");
      },
      cells(height), "", ui.t().secondary);
}

/// Which app is eating the memory, and which one is growing right now.
void memory_screen(UI &ui, State &s) {
  const int gap = s.panel_gap();
  auto t = ui.t();
  double time = s.memory_now - LAG, used = s.memory.used(time),
         total = s.memory.total, ratio = used / std::max(1., total);
  auto load = load_of(ratio);
  Color color = load_color(t, load);
  Rows rows = std::make_shared<const std::vector<AppRow>>(s.memory.rows(time));
  std::string top = "-";
  if (!rows->empty() && !rows->front().group)
    top = rows->front().name + " " +
          percent(rows->front().bytes / std::max(1., used));
  // Blinks while there is something to look at.
  bool lit = load == Load::nominal ||
             std::fmod(std::floor(s.memory_now * 2), 2) == 0;

  ui.row(cells(3), gap, [=](UI &row) {
    row.panel("Used", [=](UI &p) {
      p.text(fixed(used / GIB, 1) + " of " + fixed(total / GIB) + " GiB",
             t.foreground, HQ_LEFT, cells(1), HQ_BOLD);
    });
    row.panel("Free", [=](UI &p) {
      p.text(fixed(std::max(0., total - used) / GIB, 1) + " GiB", t.accent);
    });
    row.panel(
        "Load",
        [=](UI &p) {
          std::string name = load_name(load);
          for (auto &c : name)
            c = char(c - 'a' + 'A');
          p.text((lit ? "● " : "○ ") + name + " " + percent(ratio), color,
                 HQ_LEFT, cells(1), HQ_BOLD);
        },
        fr(), "", color);
    row.panel("Top app", [=](UI &p) { p.text(top, t.primary); });
  });
  ui.panel(
      "In use, by app",
      [=](UI &p) {
        p.draw([=](Surface surface) { draw_stack(surface, *rows, total, t); });
      },
      cells(5), bytes(total, 0));

  if (ui.width() >= 110) {
    int events = ui.height() >= 34 ? 9 : 6;
    ui.row(fr(), gap, [=, &s](UI &row) {
      apps_panel(row, s, rows, used, fr(1.7));
      row.col(
          fr(), gap,
          [=, &s](UI &side) {
            side.panel(
                "Last " + std::to_string(CHART_SPAN) + " seconds",
                [=, &s](UI &p) {
                  p.draw([=, &s](Surface surface) {
                    draw_history(surface, s.memory, time, t);
                  });
                },
                fr(), "", color);
            events_panel(side, s, events);
          },
          true);
    });
    return;
  }
  apps_panel(ui, s, rows, used, fr());
  if (ui.height() >= 24)
    events_panel(ui, s, 6);
}
} // namespace demo
