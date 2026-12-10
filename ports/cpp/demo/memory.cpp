// Derived from ram, https://github.com/cesarferreira/ram
// Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
#include "model.hpp"
#include <set>
namespace demo {
static constexpr double KEEP = 30;
static constexpr std::size_t MAX_EVENTS = 100;
static constexpr const char *SYSTEM = "system";

Load load_of(double ratio) {
  return ratio >= CRIT_LOAD   ? Load::crit
         : ratio >= HIGH_LOAD ? Load::high
                              : Load::nominal;
}
const char *load_name(Load load) {
  return load == Load::crit   ? "crit"
         : load == Load::high ? "high"
                              : "nominal";
}

/// The outermost "/Name.app/Contents/" in the executable's path. Only the
/// executable counts: a bundle named in a later argument is a file being
/// opened, not the app doing the opening.
static std::string bundle(const std::string &command) {
  if (command.empty() || command[0] != '/')
    return {};
  const std::string suffix = ".app";
  const auto arguments = std::min(command.find(" -", 1), command.find(" /", 1));
  for (std::size_t start = 1; start < command.size();) {
    if (arguments < start)
      return {};
    auto end = command.find('/', start);
    if (end == command.npos)
      return {};
    auto length = end - start;
    if (length > suffix.size() &&
        command.compare(end - suffix.size(), suffix.size(), suffix) == 0 &&
        command.compare(end, 10, "/Contents/") == 0)
      return command.substr(start, length - suffix.size());
    start = end + 1;
  }
  return {};
}
std::string app_name(const std::string &name, const std::string &command) {
  auto app = bundle(command);
  if (app.empty())
    app = name;
  // Login shells ("-zsh"), titles ("nginx: worker"), and names the kernel cut
  // short mid-title ("next-server (v1") or a runtime added to
  // ("node-MainThread").
  if (!app.empty() && app.front() == '-')
    app.erase(0, 1);
  if (!app.empty() && app.back() == ':')
    app.pop_back();
  app = app.substr(0, app.find(" ("));
  const std::string thread = "-MainThread";
  if (app.size() >= thread.size() &&
      app.compare(app.size() - thread.size(), thread.size(), thread) == 0)
    app.resize(app.size() - thread.size());
  return !app.empty() ? app : !name.empty() ? name : "-";
}

static bool by_size(const AppMemory &a, const AppMemory &b) {
  return a.bytes != b.bytes ? a.bytes > b.bytes : a.name < b.name;
}
std::vector<AppMemory> group_apps(const std::vector<ProcessMemory> &processes) {
  std::map<std::string, AppMemory> apps;
  std::map<std::string, double> shared;
  for (auto &p : processes) {
    if (!(p.rss > 0))
      continue;
    auto key = app_name(p.name, p.command);
    auto &app = apps[key];
    app.name = key;
    app.bytes += std::max(0., p.rss - p.shared);
    app.processes++;
    app.largest = std::max(app.largest, p.rss);
    shared[key] = std::max(shared[key], std::min(p.shared, p.rss));
  }
  std::vector<AppMemory> out;
  for (auto &entry : apps) {
    entry.second.bytes += shared[entry.first];
    out.push_back(entry.second);
  }
  std::sort(out.begin(), out.end(), by_size);
  return out;
}

void MemoryTracker::reset() {
  samples_.clear();
  events.clear();
  moves_.clear();
  colors_.clear();
  load_.reset();
}
void MemoryTracker::record(double time, const MemorySnapshot &snapshot,
                           const std::string &clock) {
  total = snapshot.total;
  auto sorted = snapshot.apps;
  std::sort(sorted.begin(), sorted.end(), by_size);
  Sample sample{time, snapshot.used, {}};
  double held = 0;
  for (auto &app : sorted) {
    sample.apps[app.name] = app;
    held += app.bytes;
    colors_.emplace(app.name, int(colors_.size()));
  }
  // Shared pages count once per process in RSS, so apps can add up to more
  // than is in use; then nothing is left over for the system row.
  sample.apps[SYSTEM] = {SYSTEM, std::max(0., snapshot.used - held), 0, 0};
  samples_.push_back(std::move(sample));
  while (samples_.size() > 2 && samples_[1].time < time - KEEP)
    samples_.erase(samples_.begin());
  watch(time, clock);
}
template <class F> double MemoryTracker::at(double time, F read) const {
  if (samples_.empty())
    return 0;
  if (time <= samples_.front().time)
    return read(samples_.front());
  for (std::size_t i = samples_.size(); i-- > 0;) {
    auto &s = samples_[i];
    if (s.time > time)
      continue;
    if (i + 1 == samples_.size())
      return read(s);
    auto &next = samples_[i + 1];
    double from = read(s);
    return from + (read(next) - from) *
                      ((time - s.time) / std::max(.001, next.time - s.time));
  }
  return read(samples_.front());
}
double MemoryTracker::used(double time) const {
  return at(time, [](const Sample &s) { return s.used; });
}
double MemoryTracker::bytes(const std::string &name, double time) const {
  return at(time, [&](const Sample &s) {
    auto it = s.apps.find(name);
    return it == s.apps.end() ? 0. : it->second.bytes;
  });
}
double MemoryTracker::delta(const std::string &name, double time) const {
  return bytes(name, time) - bytes(name, time - TREND_SPAN);
}
std::vector<AppRow> MemoryTracker::rows(double time) const {
  std::vector<AppRow> rows;
  if (samples_.empty())
    return rows;
  for (auto &entry : samples_.back().apps) {
    auto &name = entry.first;
    AppRow row;
    row.name = name;
    row.bytes = bytes(name, time);
    row.processes = entry.second.processes;
    row.largest = at(time, [&](const Sample &s) {
      auto it = s.apps.find(name);
      return it == s.apps.end() ? 0. : it->second.largest;
    });
    row.delta = delta(name, time);
    auto color = colors_.find(name);
    row.color = color == colors_.end() ? 0 : color->second;
    row.group = name == SYSTEM;
    rows.push_back(std::move(row));
  }
  std::sort(rows.begin(), rows.end(), [](const AppRow &a, const AppRow &b) {
    return a.group != b.group ? b.group : by_size(a, b);
  });
  return rows;
}

static std::string moved(const std::string &name, double delta) {
  return (delta > 0 ? "▲ " : "▼ ") + name + " " + signed_gib(delta) + " GiB";
}
/// Log an app once per move past HOT, and every change of load.
void MemoryTracker::watch(double time, const std::string &clock) {
  auto &last = samples_.back();
  // An app that has just quit is not in the newest sample, and quitting is the
  // biggest drop there is, so the samples still in view count too.
  std::set<std::string> names;
  for (auto &app : last.apps)
    names.insert(app.first);
  for (auto &s : samples_)
    if (s.time >= time - TREND_SPAN)
      for (auto &app : s.apps)
        names.insert(app.first);
  names.erase(SYSTEM);
  for (auto &name : names) {
    double change = delta(name, time);
    auto move = moves_.find(name);
    if (move == moves_.end()) {
      if (std::abs(change) <= HOT)
        continue;
      auto event = std::make_shared<MemoryEvent>();
      event->born = time;
      event->clock = clock;
      event->kind = change > 0 ? MemoryEvent::up : MemoryEvent::down;
      event->text = moved(name, change);
      moves_[name] = {event, change};
      push(std::move(event));
    } else if ((change > 0) == (move->second.amount > 0) &&
               std::abs(change) > std::abs(move->second.amount)) {
      move->second.amount = change;
      move->second.event->text = moved(name, change);
    }
  }
  // Every move, not just the apps above: one that quit drops out of the
  // samples in view and would otherwise stay "moving" forever.
  for (auto it = moves_.begin(); it != moves_.end();)
    if (std::abs(delta(it->first, time)) < HOT * .4)
      it = moves_.erase(it);
    else
      ++it;
  auto load = load_of(last.used / std::max(1., total));
  if (load_ && load != *load_) {
    auto event = std::make_shared<MemoryEvent>();
    event->born = time;
    event->clock = clock;
    event->kind = MemoryEvent::load;
    event->level = load;
    event->text =
        std::string("● load ") + load_name(*load_) + " → " + load_name(load);
    push(std::move(event));
  }
  load_ = load;
}
void MemoryTracker::push(std::shared_ptr<MemoryEvent> event) {
  events.push_back(std::move(event));
  if (events.size() > MAX_EVENTS)
    events.erase(events.begin());
}

std::string signed_gib(double bytes) {
  return (bytes < 0 ? "-" : "+") + fixed(std::abs(bytes) / GIB, 1);
}

namespace {
struct Spike {
  double at, seconds, gib;
};
struct ScriptedApp {
  const char *name;
  double gib, largest;
  int processes;
  std::vector<Spike> spikes;
};
} // namespace
/// Every spike has been undone by now, so the script can start over unseen.
static constexpr double SCENARIO_SECONDS = 45;

static double ease(double p) {
  return p < .5 ? 4 * std::pow(p, 3) : 1 - std::pow(-2 * p + 2, 3) / 2;
}
MemorySnapshot scenario(double seconds) {
  static const std::vector<ScriptedApp> script = {
      {"chrome", 3.4, .7, 24, {{5, 1.4, 2.3}, {26, 1.1, -2.3}}},
      {"docker", 2, 1.4, 9, {}},
      {"code", 1.9, .7, 17, {}},
      {"postgres", 1.4, .5, 12, {}},
      {"rust-analyzer", .9, .9, 1, {}},
      {"slack", .7, .3, 6, {}},
      {"figma", .6, .4, 5, {}},
      {"claude", .6, .3, 7, {}},
      {"node", .5, .2, 4, {{16, 2.2, .9}, {34, 1.6, -.9}}},
      {"redis-server", .4, .4, 1, {}},
      {"spotify", .3, .2, 4, {}},
  };
  double t = std::fmod(seconds, SCENARIO_SECONDS), held = 0;
  MemorySnapshot out;
  for (std::size_t i = 0; i < script.size(); i++) {
    auto &app = script[i];
    double grown = 0;
    for (auto &spike : app.spikes)
      grown +=
          spike.gib * ease(std::clamp((t - spike.at) / spike.seconds, 0., 1.));
    double wobble = app.gib * .008 * std::sin(seconds * 1.3 + double(i) * 1.37);
    double bytes = std::floor((app.gib + grown + wobble) * GIB + .5);
    out.apps.push_back({app.name, bytes, app.processes,
                        std::floor((app.largest + grown) * GIB + .5)});
    held += bytes;
  }
  out.total = 18 * GIB;
  out.used = held + 1.5 * GIB;
  return out;
}
MemoryTracker scenario_tracker(double seconds, double step) {
  MemoryTracker tracker;
  for (int i = 0; i * step <= seconds; i++) {
    double t = i * step;
    auto clock = fixed(std::fmod(std::floor(t), 60));
    tracker.record(t, scenario(t),
                   (clock.size() < 2 ? "12:00:0" : "12:00:") + clock);
  }
  return tracker;
}
MemorySnapshot memory_snapshot(const Json &json) {
  MemorySnapshot out;
  out.total = json["total"].n();
  out.used = json["used"].n();
  for (auto &app : json["apps"].array())
    out.apps.push_back({app["name"].s(), app["bytes"].n(),
                        int(app["processes"].n()), app["largest"].n()});
  return out;
}
void record_trace(MemoryTracker &tracker, const Json &trace, double now) {
  for (auto &entry : trace.array())
    if (entry["time"].n() <= now)
      tracker.record(entry["time"].n(), memory_snapshot(entry),
                     entry["clock"].s(""));
}
} // namespace demo
