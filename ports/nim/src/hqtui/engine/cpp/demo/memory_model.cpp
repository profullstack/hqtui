#include "memory_model.hpp"
#include <algorithm>
namespace demo {
namespace {
/// How far back "growing" looks.
constexpr std::int64_t window_ms = 60'000;
/// Filling up further off than this is not worth a worry yet.
constexpr std::int64_t soon_ms = 900'000;
/// A swing is over once it has gone this long without getting anywhere.
constexpr std::int64_t quiet_ms = 20'000;
/// Readings kept, which is also the widest the history picture gets.
constexpr std::size_t readings_kept = 240;
constexpr std::size_t lines_kept = 200;
/// An app keeps its color until it falls out of the biggest eight...
constexpr std::size_t slot_keepers = 8;
/// ...or one of the biggest five needs it.
constexpr std::size_t slot_takers = 5;
/// A level is only left this far below where it began, so it cannot flicker.
constexpr int slack = 30;
constexpr std::int64_t gib = 1'048'576;

template <class T> void keep(std::vector<T> &list, T item, std::size_t limit) {
  list.push_back(std::move(item));
  if (list.size() > limit)
    list.erase(list.begin());
}
std::int64_t newest(const Memory &m) { return m.times.back(); }

/// In a list of `length` recent values, the index of the one a minute old, or
/// -1 when none is.
int minute_ago(const Memory &m, std::size_t length) {
  std::size_t shift = m.times.size() - length;
  for (int i = int(length) - 1; i >= 0; i--)
    if (newest(m) - m.times[std::size_t(i) + shift] >= window_ms)
      return i;
  return -1;
}
/// Size now, less size a minute ago, or less the oldest size known.
std::int64_t change_of(const Memory &m, const App &app) {
  int base = minute_ago(m, app.trail.size());
  if (base >= 0)
    return app.kib - app.trail[std::size_t(base)];
  return app.opened ? app.kib : app.kib - app.trail.front();
}

// Happenings.

std::size_t say(Memory &m, LogKind kind, std::string text) {
  LogLine line;
  line.serial = m.lines_logged++;
  line.at = newest(m);
  line.zone = m.zone;
  line.kind = kind;
  line.text = std::move(text);
  keep(m.log, std::move(line), lines_kept);
  return m.lines_logged - 1;
}
/// Rewrite a line, if it has not scrolled off the end of the log.
void amend(Memory &m, std::size_t serial, std::string text) {
  if (!m.log.empty() && serial >= m.log.front().serial)
    m.log[serial - m.log.front().serial].text = std::move(text);
}
std::string swing_text(const std::string &name, const Swing &swing,
                       std::int64_t at) {
  auto now = size_text(swing.best);
  if (swing.from == 0)
    return name + " opened, now " + now;
  auto moved = size_text((swing.best - swing.from) * swing.direction);
  return name + (swing.direction > 0 ? " grew " : " gave back ") + moved +
         " in " + span_text(at - swing.from_at) + ", now " + now;
}
void settle(App &app, std::int64_t from, std::int64_t at) {
  app.swing.reset();
  app.low = app.high = from;
  app.low_at = app.high_at = at;
}
void start_swing(Memory &m, App &app, int direction, std::int64_t from,
                 std::int64_t from_at, std::int64_t at) {
  Swing swing;
  swing.direction = direction;
  swing.from = from;
  swing.from_at = from_at;
  swing.best = swing.mark = app.kib;
  swing.mark_at = at;
  swing.line = say(m, direction > 0 ? LogKind::up : LogKind::down,
                   swing_text(app.name, swing, at));
  app.swing = swing;
}
void continue_swing(Memory &m, App &app, std::int64_t at) {
  Swing &swing = *app.swing;
  auto step = big_step(m);
  auto ahead = (app.kib - swing.best) * swing.direction;
  if (ahead > 0) {
    swing.best = app.kib;
    amend(m, swing.line, swing_text(app.name, swing, at));
  }
  if ((app.kib - swing.mark) * swing.direction >= step / 8) {
    swing.mark = app.kib;
    swing.mark_at = at;
  }
  // Turning round starts again from the far end; running out of steam, from
  // here.
  if (-ahead >= step)
    settle(app, swing.best, at);
  else if (at - swing.mark_at >= quiet_ms)
    settle(app, app.kib, at);
}
void follow_swing(Memory &m, App &app, std::int64_t at) {
  if (app.swing)
    continue_swing(m, app, at);
  if (app.swing)
    return;
  if (app.kib < app.low) {
    app.low = app.kib;
    app.low_at = at;
  }
  if (app.kib > app.high) {
    app.high = app.kib;
    app.high_at = at;
  }
  auto step = big_step(m);
  if (app.kib - app.low >= step)
    start_swing(m, app, 1, app.low, app.low_at, at);
  else if (app.high - app.kib >= step)
    start_swing(m, app, -1, app.high, app.high_at, at);
}
/// How many levels the machine has reached.
int reached(const Memory &m, int allowance) {
  auto mille = m.used_kib * 1000 / m.total_kib;
  return int(
      std::count_if(std::begin(level_starts), std::end(level_starts),
                    [&](int start) { return mille >= start - allowance; }));
}
void observe_level(Memory &m) {
  int was = m.level;
  int now = std::max(reached(m, 0), std::min(was, reached(m, slack)));
  m.level = now;
  auto used = std::to_string(used_percent(m)) + "% used";
  if (now > was && now >= 2)
    say(m, now == 3 ? LogKind::full : LogKind::tight,
        std::string("Memory is ") + level_words[now] + ", " + used);
  else if (now < was && now == 2)
    say(m, LogKind::tight, "Memory is easing, " + used);
  else if (now < 2 && was >= 2)
    say(m, LogKind::calm, "Memory has recovered, " + used);
}

// Readings.

App new_app(const AppReading &entry, std::int64_t at, bool opened) {
  App app;
  app.name = entry.name;
  app.opened = opened;
  app.low = app.high = opened ? 0 : entry.kib;
  app.low_at = app.high_at = at;
  app.most = app.least = entry.kib;
  return app;
}
void update_app(Memory &m, App &app, const AppReading &entry, std::int64_t at) {
  app.kib = entry.kib;
  app.processes = entry.processes;
  app.resident = entry.resident;
  app.most = std::max(app.most, app.kib);
  app.least = std::min(app.least, app.kib);
  keep(app.trail, app.kib, readings_kept);
  app.change = change_of(m, app);
  follow_swing(m, app, at);
}
/// Biggest first; a tie goes by name. The bytes of UTF-8 sort the way its code
/// points do, which is the one order every language agrees on.
bool bigger(const App &a, const App &b) {
  return a.kib != b.kib ? a.kib > b.kib : a.name < b.name;
}
void observe_apps(Memory &m, const Reading &reading) {
  std::map<std::string, const App *> before;
  for (auto &app : m.apps)
    before[app.name] = &app;
  std::vector<App> now;
  now.reserve(reading.apps.size());
  for (auto &entry : reading.apps) {
    auto found = before.find(entry.name);
    if (found == before.end())
      now.push_back(new_app(entry, reading.at, m.count > 1));
    else {
      now.push_back(*found->second);
      before.erase(found);
    }
    update_app(m, now.back(), entry, reading.at);
  }
  // Whatever is left was there last time and is not now.
  for (auto &app : m.apps)
    if (before.count(app.name) && app.kib >= big_step(m))
      say(m, LogKind::gone, app.name + " quit holding " + size_text(app.kib));
  std::stable_sort(now.begin(), now.end(), bigger);
  m.apps = std::move(now);
}

// Colors.

void assign_slots(Memory &m) {
  std::vector<std::string> ranked;
  for (std::size_t i = 0; i < m.apps.size() && i < slot_keepers; i++)
    ranked.push_back(m.apps[i].name);
  auto rank_of = [&](const std::string &name) {
    return std::find(ranked.begin(), ranked.end(), name) - ranked.begin();
  };
  for (auto &owner : m.slots)
    if (rank_of(owner) == std::ptrdiff_t(ranked.size()))
      owner.clear();
  for (std::size_t i = 0; i < ranked.size() && i < m.slots.size(); i++) {
    if (slot_of(m, ranked[i]) >= 0)
      continue;
    auto slot = std::find(m.slots.begin(), m.slots.end(), "");
    if (slot == m.slots.end() && i < slot_takers)
      // The one whose owner comes last in the list.
      slot = std::max_element(m.slots.begin(), m.slots.end(),
                              [&](const std::string &a, const std::string &b) {
                                return rank_of(a) < rank_of(b);
                              });
    if (slot != m.slots.end())
      *slot = ranked[i];
  }
}
Stratum stratum(const Memory &m) {
  Stratum out;
  out.used_kib = m.used_kib;
  out.total_kib = m.total_kib;
  out.owners = m.slots;
  for (auto &app : m.apps) {
    int slot = slot_of(m, app.name);
    if (slot >= 0)
      out.bands[std::size_t(slot)] = app.kib;
  }
  return out;
}

/// The app moving the most in one direction, if any is.
const App *mover(const Memory &m, int direction) {
  const App *found = nullptr;
  for (auto &app : m.apps)
    if (heading(app) == direction &&
        (!found || app.change * direction > found->change * direction))
      found = &app;
  return found;
}

/// `kib` in tenths of a unit, rounded half up.
std::int64_t tenths(std::int64_t kib, std::int64_t unit) {
  return (kib * 10 + unit / 2) / unit;
}
std::string decimal(std::int64_t value) {
  return std::to_string(value / 10) + "." + std::to_string(value % 10);
}
std::int64_t whole(const Json &value, double most) {
  double n = value.n();
  return n > 0 ? std::int64_t(std::min(n, most)) : 0;
}
} // namespace

Reading reading_from(const Json &json) {
  // Far beyond any machine, and still far from overflowing when multiplied by
  // the width of a screen.
  constexpr double most_kib = double(1LL << 38), most_at = double(1LL << 50);
  Reading out;
  out.at = whole(json["at"], most_at);
  out.zone = std::int64_t(std::clamp(json["zone"].n(), -1440., 1440.));
  out.total_kib = whole(json["totalKib"], most_kib);
  out.used_kib = whole(json["usedKib"], most_kib);
  for (auto &app : json["apps"].array())
    out.apps.push_back({app["name"].s(""), whole(app["kib"], most_kib),
                        whole(app["processes"], 1e9),
                        whole(app["resident"], most_kib)});
  return out;
}
Json to_json(const Reading &reading) {
  Json::Array apps;
  for (auto &app : reading.apps)
    apps.push_back(Json::Object{{"name", app.name},
                                {"kib", double(app.kib)},
                                {"processes", double(app.processes)},
                                {"resident", double(app.resident)}});
  return Json::Object{{"at", double(reading.at)},
                      {"zone", double(reading.zone)},
                      {"totalKib", double(reading.total_kib)},
                      {"usedKib", double(reading.used_kib)},
                      {"apps", std::move(apps)}};
}

void observe(Memory &m, const Reading &reading) {
  if (reading.total_kib <= 0 || reading.apps.empty())
    return;
  if (m.count > 0 && reading.at == newest(m))
    return;
  m.zone = reading.zone;
  m.total_kib = reading.total_kib;
  m.used_kib = reading.used_kib;
  m.count++;
  keep(m.times, reading.at, readings_kept);
  observe_apps(m, reading);
  assign_slots(m);
  keep(m.strata, stratum(m), readings_kept);
  observe_level(m);
}
std::int64_t big_step(const Memory &m) {
  return std::clamp<std::int64_t>(m.total_kib / 40, 65'536, 1'048'576);
}
int heading(const App &app) {
  auto floor = std::clamp<std::int64_t>(app.kib / 20, 16'384, 131'072);
  return app.change >= floor ? 1 : app.change <= -floor ? -1 : 0;
}
int slot_of(const Memory &m, std::string_view name) {
  auto found = std::find(m.slots.begin(), m.slots.end(), name);
  return found == m.slots.end() ? -1 : int(found - m.slots.begin());
}
std::int64_t watched_ms(const Memory &m) {
  if (m.times.empty())
    return 0;
  return std::clamp<std::int64_t>(newest(m) - m.times.front(), 0, window_ms);
}
AppRows matching(const Memory &m, std::string_view filter) {
  auto wanted = hqtui::fold(filter);
  AppRows out;
  for (auto &app : m.apps)
    if (hqtui::fold(app.name).find(wanted) != std::string::npos)
      out.push_back(&app);
  return out;
}
int follow_pick(Memory &m, const AppRows &rows, int cursor) {
  // If the arrows or a click moved the cursor since the last frame, it moved
  // over the list as it was then, so that is the list that says which app was
  // meant. Otherwise the cursor follows the app.
  if (cursor != m.lit && cursor >= 0 && cursor < int(m.listed.size()))
    m.picked = m.listed[std::size_t(cursor)];
  auto found = std::find_if(rows.begin(), rows.end(), [&](const App *app) {
    return app->name == m.picked;
  });
  int row = int(found - rows.begin());
  if (found == rows.end()) {
    row = std::max(0, std::min(m.lit, int(rows.size()) - 1));
    // Filtered out is not forgotten; only an app that has quit loses its place.
    bool alive =
        std::any_of(m.apps.begin(), m.apps.end(),
                    [&](const App &app) { return app.name == m.picked; });
    if (!alive && !rows.empty())
      m.picked = rows[std::size_t(row)]->name;
  }
  m.listed.clear();
  for (auto *app : rows)
    m.listed.push_back(app->name);
  m.lit = row;
  return row;
}
Headline headline(const Memory &m) {
  if (m.apps.empty())
    return {"Waiting for the first reading.", 0};
  auto &top = m.apps.front();
  auto watched = watched_ms(m);
  // "the last minute", or however much of one there has been.
  auto when = " in the last " +
              (watched >= window_ms ? "minute" : span_text(watched)) + ".";
  if (auto *grower = mover(m, 1))
    return {grower->name +
                (grower == &top ? " is the biggest and still growing"
                                : " is growing") +
                ": up " + size_text(grower->change) + when,
            1};
  auto biggest = top.name + " is the biggest at " + size_text(top.kib) + ". ";
  if (auto *shrinker = mover(m, -1))
    return {biggest + shrinker->name + " gave back " +
                size_text(-shrinker->change) + when,
            -1};
  return {biggest + "Nothing is growing.", 0};
}
std::string outlook(const Memory &m) {
  int base = m.strata.empty() ? -1 : minute_ago(m, m.strata.size());
  if (base < 0)
    return {};
  auto rise = m.used_kib - m.strata[std::size_t(base)].used_kib;
  if (rise <= 0 || rise < m.total_kib / 100)
    return {};
  // Real numbers, because the product of a size and a time can be very large.
  double elapsed = double(newest(m) - m.times[std::size_t(base)]);
  double left =
      std::floor(double(m.total_kib - m.used_kib) * elapsed / double(rise));
  if (left > double(soon_ms))
    return {};
  // Nobody can say to the second, until it is seconds.
  auto about = std::int64_t(std::max(0., left));
  if (about >= 60'000)
    about -= about % 60'000;
  return "full in about " + span_text(about) + " at this pace";
}
std::int64_t used_percent(const Memory &m) {
  return percent_of(m.used_kib, m.total_kib);
}
std::int64_t percent_of(std::int64_t part, std::int64_t whole) {
  return whole > 0 ? (part * 200 + whole) / (whole * 2) : 0;
}
std::string size_text(std::int64_t kib) {
  if (kib < 1024)
    return std::to_string(kib) + " KiB";
  auto mib = (kib + 512) / 1024;
  if (mib < 1024)
    return std::to_string(mib) + " MiB";
  auto in_gib = tenths(kib, gib);
  return in_gib < 10'240 ? decimal(in_gib) + " GiB"
                         : decimal(tenths(kib, gib * 1024)) + " TiB";
}
std::string span_text(std::int64_t ms) {
  auto seconds = std::max<std::int64_t>(0, ms / 1000), minutes = seconds / 60;
  if (seconds < 60)
    return std::to_string(seconds) + "s";
  if (minutes >= 60)
    return std::to_string(minutes / 60) + "h " + std::to_string(minutes % 60) +
           "m";
  return std::to_string(minutes) + "m" +
         (seconds % 60 ? " " + std::to_string(seconds % 60) + "s" : "");
}
std::string time_of_day(std::int64_t at, std::int64_t zone) {
  auto seconds = std::max<std::int64_t>(0, at + zone * 60'000) / 1000 % 86'400;
  auto two = [](std::int64_t n) {
    return (n < 10 ? "0" : "") + std::to_string(n);
  };
  return two(seconds / 3600) + ":" + two(seconds / 60 % 60) + ":" +
         two(seconds % 60);
}
} // namespace demo
