#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <hqtui/filter.hpp>
#include <hqtui/forms.hpp>
#include <hqtui/widgets.hpp>

namespace hqtui {
/// Where a window starts so that `selected` is in it.
static int window_start(int selected, int capacity, int total) {
  int start = capacity > 0 && selected >= capacity ? selected - capacity + 1 : 0;
  return std::clamp(start, 0, std::max(0, total - capacity));
}

// -------------------------------------------------------------------- slider

static SliderRange tidy(const SliderRange &o) {
  return {o.min, std::max(o.min, o.max), o.step > 0 ? o.step : 1};
}
double slider_snap(double value, const SliderRange &range) {
  auto o = tidy(range);
  double snapped = o.min + std::floor((value - o.min) / o.step + .5) * o.step;
  // Tenths added up one at a time drift, and 0.30000000000000004 is not a
  // label.
  char text[400];
  std::snprintf(text, sizeof text, "%.10f", snapped);
  snapped = std::strtod(text, nullptr);
  return std::max(o.min, std::min(o.max, snapped));
}
std::optional<double> slider_key(double value, const KeyEvent &event,
                                 const SliderRange &range) {
  auto o = tidy(range);
  auto &key = event.key;
  if (key == "left" || key == "down")
    return slider_snap(value - o.step, range);
  if (key == "right" || key == "up")
    return slider_snap(value + o.step, range);
  if (key == "pagedown")
    return slider_snap(value - o.step * 10, range);
  if (key == "pageup")
    return slider_snap(value + o.step * 10, range);
  if (key == "home")
    return o.min;
  if (key == "end")
    return o.max;
  return {};
}
namespace {
struct Track {
  int x, width;
  std::string text;
};
std::string slider_text(const Slider &o, double value) {
  if (o.format)
    return o.format(value);
  char text[80];
  if (value == std::floor(value) && std::abs(value) < 1e21) {
    std::snprintf(text, sizeof text, "%.0f", value == 0 ? 0. : value);
    return text;
  }
  auto end = std::to_chars(text, text + sizeof text, value);
  return std::string(text, end.ptr);
}
Track slider_track(int total, const Slider &o) {
  auto range = tidy(o);
  int label = o.label.empty() ? 0 : int(width(o.label)) + 1;
  // Wide enough for either end, so the track does not change size as it
  // moves.
  int room = int(std::max(width(slider_text(o, range.min)),
                          width(slider_text(o, range.max))));
  int x = std::min(label, total);
  return {x, std::max(0, total - x - (room > 0 ? room + 1 : 0)),
          room > 0 ? span_text(fit_spans({Span(slider_text(o, o.value))}, room,
                                         HQ_RIGHT))
                   : ""};
}
} // namespace
double slider_value_at(double x, int total, const Slider &o) {
  auto track = slider_track(total, o);
  auto range = tidy(o);
  double t = track.width > 1 ? (x - track.x) / (track.width - 1) : 0;
  return slider_snap(
      range.min + std::clamp(t, 0., 1.) * (range.max - range.min), o);
}
void draw_slider(Surface s, const Slider &o) {
  if (s.rect().width <= 0 || s.rect().height <= 0)
    return;
  auto &t = theme(s);
  auto range = tidy(o);
  auto track = slider_track(s.rect().width, o);
  Color color = o.disabled  ? t.muted
                : o.color   ? o.color
                : o.focused ? t.border_focused
                            : t.primary;
  if (!o.label.empty())
    text(s, 0, 0, o.label, o.focused ? t.foreground : t.muted);
  double part = range.max > range.min ? std::clamp((o.value - range.min) /
                                                       (range.max - range.min),
                                                   0., 1.)
                                      : 0;
  int knob = iround(part * std::max(0, track.width - 1));
  for (int x = 0; x < track.width; x++)
    s.set(track.x + x, 0, x == knob ? 0x25cf : x < knob ? 0x2501 : 0x2500,
          Style()
              .foreground(x <= knob ? color : t.border)
              .attributes(x == knob && o.focused ? HQ_BOLD : 0));
  if (!track.text.empty())
    text(s, track.x + track.width + 1, 0, track.text,
         o.disabled ? t.muted : t.foreground);
}

// ------------------------------------------------------------------- choices

static ChoiceState choose(ChoiceState state, int index, bool multiple) {
  state.index = index;
  state.typed.clear();
  if (!multiple) {
    state.chosen = {index};
    return state;
  }
  auto found = std::find(state.chosen.begin(), state.chosen.end(), index);
  if (found == state.chosen.end())
    state.chosen.push_back(index);
  else
    state.chosen.erase(found);
  return state;
}
static bool can_choose(const std::vector<Choice> &items, int index) {
  return index >= 0 && index < int(items.size()) &&
         !items[std::size_t(index)].disabled;
}
std::optional<ChoiceState> choice_key(const ChoiceState &state,
                                      const KeyEvent &event,
                                      const std::vector<Choice> &items,
                                      const ChoiceOptions &o) {
  const int count = int(items.size());
  auto untyped = state;
  untyped.typed.clear();
  auto step = [&](int index, int by) {
    for (int i = 0; i < count; i++) {
      index += by;
      if (o.loop)
        index = (index % count + count) % count;
      if (index < 0 || index >= count)
        break;
      if (!can_choose(items, index))
        continue;
      if (!o.multiple)
        return choose(state, index, false);
      untyped.index = index;
      break;
    }
    return untyped;
  };
  auto &key = event.key;
  if (key == "up")
    return step(state.index, -1);
  if (key == "down")
    return step(state.index, 1);
  if (key == "home")
    return step(-1, 1);
  if (key == "end")
    return step(count, -1);
  if (key == "space")
    return choice_click(state, state.index, items, o);
  if (o.multiple && key == "ctrl+a") {
    std::vector<int> all;
    for (int i = 0; i < count; i++)
      if (can_choose(items, i))
        all.push_back(i);
    auto out = state;
    out.chosen = state.chosen.size() == all.size() ? std::vector<int>{} : all;
    return out;
  }
  if (event.ctrl || event.alt || event.text.empty())
    return {};
  // "d" then "e" looks for "de"; if nothing starts that way, "e" starts over.
  for (auto &typed : {state.typed + event.text, event.text}) {
    const auto wanted = fold(typed);
    const int from = std::max(0, state.index) +
                     (clusters(typed).size() > 1 ? 0 : 1);
    for (int i = 0; i < count; i++) {
      const int index = (from + i) % count;
      if (!can_choose(items, index) ||
          fold(items[std::size_t(index)].label).rfind(wanted, 0) != 0)
        continue;
      auto out = o.multiple ? state : choose(state, index, false);
      out.index = index;
      out.typed = typed;
      return out;
    }
  }
  return untyped;
}
ChoiceState choice_click(const ChoiceState &state, int index,
                         const std::vector<Choice> &items,
                         const ChoiceOptions &o) {
  return can_choose(items, index) ? choose(state, index, o.multiple) : state;
}
int choices_offset(int height, const Choices &o) {
  return window_start(o.state.index, height, int(o.items.size()));
}
void draw_choices(Surface s, const Choices &o) {
  const int w = s.rect().width, h = s.rect().height;
  if (w <= 0 || h <= 0)
    return;
  auto &t = theme(s);
  const int offset = choices_offset(h, o);
  for (int y = 0; y < h && offset + y < int(o.items.size()); y++) {
    const int index = offset + y;
    auto &item = o.items[std::size_t(index)];
    const bool chosen = std::find(o.state.chosen.begin(), o.state.chosen.end(),
                                  index) != o.state.chosen.end();
    const bool current = o.focused && o.state.index == index;
    std::optional<Color> bg;
    if (current) {
      bg = t.selection;
      s.sub({0, y, w, 1}).fill(' ', Style().background(*bg));
    }
    text(s, 0, y,
         o.multiple ? (chosen ? "[✓]" : "[ ]") : (chosen ? "(●)" : "( )"),
         item.disabled ? t.border
         : chosen      ? (o.color ? o.color : t.success)
                       : t.muted,
         0, bg);
    const int x =
        4 + int(text(s, 4, y, truncate(item.label, std::max(0, w - 4)),
                     item.disabled ? t.border
                     : current     ? t.selection_text
                                   : t.foreground,
                     current ? HQ_BOLD : 0, bg));
    if (!item.hint.empty())
      text(s, x + 2, y, truncate(item.hint, std::max(0, w - x - 2)), t.muted, 0,
           bg);
  }
}

// ---------------------------------------------------------------------- text

namespace {
/// The last place at or before `at` a caret can stand.
std::size_t stop_at(std::string_view value, std::size_t at) {
  std::size_t best = 0;
  for (auto &c : clusters(value))
    if (c.start + c.length <= at)
      best = c.start + c.length;
  return best;
}
std::size_t next_stop(std::string_view value, std::size_t at) {
  for (auto &c : clusters(value))
    if (c.start + c.length > at)
      return c.start + c.length;
  return value.size();
}
std::size_t previous_stop(std::string_view value, std::size_t at) {
  return at == 0 ? 0 : stop_at(value, at - 1);
}
std::size_t word_left(std::string_view value, std::size_t at) {
  while (auto n = space_before(value, at))
    at -= n;
  while (at > 0 && !space_before(value, at))
    at--;
  return stop_at(value, at);
}
std::size_t word_right(std::string_view value, std::size_t at) {
  while (auto n = space_at(value, at))
    at += n;
  while (at < value.size() && !space_at(value, at))
    at++;
  return at;
}
bool control(char c) {
  return static_cast<unsigned char>(c) < 32 || c == 127;
}
} // namespace
TextEditState insert_text(const TextEditState &state, std::string_view text) {
  std::string clean;
  for (std::size_t i = 0; i < text.size(); i++) {
    if (text[i] == '\r' && i + 1 < text.size() && text[i + 1] == '\n')
      continue;
    if (text[i] == '\n' || text[i] == '\r')
      clean += ' ';
    else if (!control(text[i]) || text[i] == '\t')
      clean += text[i];
  }
  auto out = state;
  out.cursor = stop_at(state.value, state.cursor);
  out.value.insert(out.cursor, clean);
  out.cursor += clean.size();
  return out;
}
std::optional<TextEditState> edit_text(const TextEditState &state,
                                       const KeyEvent &event) {
  auto &value = state.value;
  const auto cursor = stop_at(value, std::min(state.cursor, value.size()));
  auto at = [&](std::size_t to) { return TextEditState{value, to}; };
  auto cut = [&](std::size_t from, std::size_t to) {
    auto out = value;
    return TextEditState{out.erase(from, to - from), from};
  };
  auto key = [&](std::initializer_list<const char *> names) {
    return std::find(names.begin(), names.end(), event.key) != names.end();
  };
  if (key({"left"}))
    return at(previous_stop(value, cursor));
  if (key({"right"}))
    return at(next_stop(value, cursor));
  if (key({"ctrl+left", "alt+left", "alt+b"}))
    return at(word_left(value, cursor));
  if (key({"ctrl+right", "alt+right", "alt+f"}))
    return at(word_right(value, cursor));
  if (key({"home", "ctrl+a"}))
    return at(0);
  if (key({"end", "ctrl+e"}))
    return at(value.size());
  if (key({"backspace", "ctrl+h"}))
    return cut(previous_stop(value, cursor), cursor);
  if (key({"delete", "ctrl+d"}))
    return cut(cursor, next_stop(value, cursor));
  if (key({"ctrl+w", "alt+backspace"}))
    return cut(word_left(value, cursor), cursor);
  if (key({"ctrl+u"}))
    return cut(0, cursor);
  if (key({"ctrl+k"}))
    return cut(cursor, value.size());
  if (event.ctrl || event.alt)
    return {};
  if (event.name == "space")
    return insert_text(at(cursor), " ");
  if (event.text.empty() ||
      std::any_of(event.text.begin(), event.text.end(), control))
    return {};
  return insert_text(at(cursor), event.text);
}

std::vector<AreaRow> text_area_rows(std::string_view value, int max) {
  std::vector<AreaRow> rows;
  for (std::size_t line_start = 0;;) {
    auto newline = value.find('\n', line_start);
    auto line = value.substr(line_start, newline == value.npos
                                             ? value.npos
                                             : newline - line_start);
    std::size_t start = 0, at = 0, break_at = 0;
    int columns = 0;
    for (auto &c : clusters(line)) {
      if (columns + c.width > max && at > start) {
        const auto cut = break_at > start ? break_at : at;
        rows.push_back({line_start + start, line_start + cut});
        start = cut;
        break_at = 0;
        columns = int(width(line.substr(cut, at - cut)));
      }
      at += c.length;
      columns += c.width;
      if (space_at(line, c.start))
        break_at = at;
    }
    rows.push_back({line_start + start, line_start + line.size()});
    if (newline == value.npos)
      return rows;
    line_start = newline + 1;
  }
}
/// The last row that starts at or before the caret: at a soft wrap it belongs
/// to the start of the next row, where the next letter will go.
static std::size_t row_of(const std::vector<AreaRow> &rows, std::size_t at) {
  std::size_t found = 0;
  for (std::size_t i = 0; i < rows.size(); i++)
    if (rows[i].start <= at)
      found = i;
  return found;
}
TextEditState insert_lines(const TextEditState &state, std::string_view text) {
  auto out = state;
  std::string line;
  for (std::size_t i = 0; i < text.size(); i++) {
    if (text[i] != '\n' && text[i] != '\r') {
      line += text[i];
      continue;
    }
    if (text[i] == '\r' && i + 1 < text.size() && text[i + 1] == '\n')
      i++;
    out = insert_text(out, line);
    line.clear();
    out.value.insert(out.cursor++, "\n");
  }
  return insert_text(out, line);
}
std::optional<TextEditState> edit_text_area(const TextEditState &state,
                                            const KeyEvent &event, int max) {
  auto &value = state.value;
  auto &key = event.key;
  const auto cursor = std::min(state.cursor, value.size());
  auto at = [&](std::size_t to) { return TextEditState{value, to}; };
  if (key == "enter")
    return insert_lines(at(cursor), "\n");
  if (key == "ctrl+home")
    return at(0);
  if (key == "ctrl+end")
    return at(value.size());
  if (key == "up" || key == "down" || key == "pageup" || key == "pagedown") {
    const auto rows = text_area_rows(value, max);
    const int from = int(row_of(rows, cursor)),
              by = key == "up"       ? -1
                   : key == "down"   ? 1
                   : key == "pageup" ? -10
                                     : 10;
    const int to = std::clamp(from + by, 0, int(rows.size()) - 1);
    if (to == from)
      return at(by < 0 ? 0 : value.size());
    const auto view = std::string_view(value);
    const auto left = rows[std::size_t(from)].start;
    const int column = int(width(view.substr(left, cursor - left)));
    const auto row = rows[std::size_t(to)];
    const auto text = view.substr(row.start, row.end - row.start);
    int columns = 0;
    auto index = row.start;
    for (auto &c : clusters(text)) {
      if (columns + c.width > column)
        break;
      columns += c.width;
      index += c.length;
    }
    // The end of a wrapped row is the start of the next, so stop one short.
    if (index == row.end && index > row.start &&
        std::size_t(to) + 1 < rows.size() &&
        rows[std::size_t(to) + 1].start == row.end)
      index = row.start + previous_stop(text, text.size());
    return at(index);
  }
  const auto newline = cursor == 0 ? value.npos : value.rfind('\n', cursor - 1);
  const auto start = newline == value.npos ? 0 : newline + 1,
             end = std::min(value.size(), value.find('\n', cursor));
  auto join = [&](std::size_t where) {
    auto out = value;
    return TextEditState{out.erase(where, 1), where};
  };
  if (cursor == start && start > 0) {
    if (key == "left")
      return at(cursor - 1);
    if (key == "backspace" || key == "ctrl+h")
      return join(cursor - 1);
  }
  if (cursor == end && end < value.size()) {
    if (key == "right")
      return at(cursor + 1);
    if (key == "delete" || key == "ctrl+d" || key == "ctrl+k")
      return join(cursor);
  }
  auto line =
      edit_text({value.substr(start, end - start), cursor - start}, event);
  if (!line)
    return {};
  return TextEditState{value.substr(0, start) + line->value + value.substr(end),
                       start + line->cursor};
}

int text_area_width(int total) {
  // A column of padding each side, and the scrollbar.
  return std::max(1, total - 3);
}
void draw_text_area(Surface s, const TextArea &o) {
  const int w = s.rect().width, h = s.rect().height;
  if (w <= 0 || h <= 0)
    return;
  auto &t = theme(s);
  const Color bg = elevate(t, o.focused ? .1 : .05);
  s.fill(' ', Style().background(bg));
  const int room = text_area_width(w);
  const auto cursor = std::min(o.cursor, o.value.size());
  const auto rows = text_area_rows(o.value, room);
  const int caret = int(row_of(rows, cursor)), total = int(rows.size()),
            offset = window_start(caret, h, total);
  if (o.value.empty() && !o.placeholder.empty())
    text(s, 1, 0, truncate(o.placeholder, room), t.muted, 0, bg);
  for (int y = 0; y < h && offset + y < total; y++) {
    auto &row = rows[std::size_t(offset + y)];
    draw_spans(s, 1, y,
               {Span(o.value.substr(row.start, row.end - row.start),
                     {t.foreground, bg, 0})});
  }
  if (total > h)
    draw_scrollbar(s, w - 1, 0, h, total, offset);
  if (o.focused) {
    const auto left = rows[std::size_t(caret)].start;
    const int x =
        1 + int(width(std::string_view(o.value).substr(left, cursor - left)));
    const auto cell = s.sub({std::min(x, w - 1), caret - offset, 1, 1}).native();
    hq_buffer_style(
        cell.buffer, hq_intersect(cell.rect, cell.clip),
        Style().background(o.color ? o.color : t.cursor).foreground(
            t.background));
  }
}

// --------------------------------------------------------------- scroll area

void draw_scroll_area(Surface s, const ScrollArea &o) {
  const int w = s.rect().width, h = s.rect().height;
  if (w <= 0 || h <= 0)
    return;
  const int total = int(o.lines.size()), most = std::max(0, total - h);
  const int offset = std::clamp(o.offset, 0, most),
            start = o.stick_to_end ? most - offset : offset;
  const bool bar = o.scrollbar && total > h;
  const SpanStyle style{o.color ? o.color : theme(s).foreground, 0, 0};
  for (int y = 0; y < h && start + y < total; y++)
    draw_spans(s, 0, y,
               fit_spans(o.lines[std::size_t(start + y)], w - int(bar)), style);
  if (bar)
    draw_scrollbar(s, w - 1, 0, h, total, start);
}
std::vector<SpanLine> plain_lines(const std::vector<std::string> &lines) {
  std::vector<SpanLine> out;
  for (auto &line : lines)
    out.push_back({Span(line)});
  return out;
}
} // namespace hqtui
