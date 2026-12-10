// Derived from ram, https://github.com/cesarferreira/ram
// Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
#pragma once
// Which app is eating the memory, and which is growing right now.
//
// Derived from ram by Cesar Ferreira (MIT),
// https://github.com/cesarferreira/ram. This is the model alone, with no
// drawing and no clock of its own: every time is passed in, so a recorded
// trace renders the same frame as the TypeScript reference.
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>
namespace demo {
struct Json;
inline constexpr double GIB = 1024. * 1024 * 1024;
inline constexpr double HIGH_LOAD = .85, CRIT_LOAD = .95;
/// Seconds the delta column and the sparklines look back.
inline constexpr int TREND_SPAN = 4;
/// Seconds the chart reaches back.
inline constexpr int CHART_SPAN = 20;
/// Growth over TREND_SPAN that counts as an event.
inline constexpr double HOT = .5 * GIB;
/// The screen is drawn this far behind the newest sample, so there is always a
/// sample on both sides to interpolate between: the bars glide instead of
/// stepping once a second, with no animation state to keep.
inline constexpr double LAG = 1;

/// Every process of one app, added up.
struct AppMemory {
  std::string name;
  double bytes = 0;
  int processes = 0;
  /// What its largest single process holds.
  double largest = 0;
};
struct MemorySnapshot {
  double total = 0, used = 0;
  std::vector<AppMemory> apps;
};
enum class Load { nominal, high, crit };
Load load_of(double ratio);
const char *load_name(Load);

struct MemoryEvent {
  enum Kind { up, down, load };
  /// Tracker time, for the typing-in effect.
  double born = 0;
  std::string clock;
  Kind kind = up;
  /// What the load became, for a load event.
  Load level = Load::nominal;
  std::string text;
};

/// One process, as a collector reads it.
struct ProcessMemory {
  std::string name, command;
  /// Resident bytes, and how many of them it shares with other processes.
  double rss = 0, shared = 0;
};
/// The app a process belongs to. On macOS that is the outermost `.app` bundle
/// its executable sits in, so Chrome's helpers count as Chrome; elsewhere it
/// is the name the process table already shows.
std::string app_name(const std::string &name, const std::string &command);
/// Processes grouped into apps, largest first. Kernel threads hold nothing and
/// are left out, and what an app's processes share is counted once, not once
/// each.
std::vector<AppMemory> group_apps(const std::vector<ProcessMemory> &);

/// One line of the list, as it stood at some moment.
struct AppRow : AppMemory {
  /// Grown (or shrunk) over the last TREND_SPAN seconds.
  double delta = 0;
  /// Order first seen in, so an app keeps its color when its rank changes.
  int color = 0;
  /// "system": memory in use that no process accounts for.
  bool group = false;
};

class MemoryTracker {
  struct Sample {
    double time, used;
    std::map<std::string, AppMemory> apps;
  };
  struct Move {
    std::shared_ptr<MemoryEvent> event;
    /// The largest amount seen so far.
    double amount;
  };
  std::vector<Sample> samples_;
  std::map<std::string, int> colors_;
  /// Apps in the middle of a move.
  std::map<std::string, Move> moves_;
  std::optional<Load> load_;

  template <class F> double at(double time, F read) const;
  void watch(double time, const std::string &clock);
  void push(std::shared_ptr<MemoryEvent>);

public:
  double total = 0;
  /// Shared, because an app still moving has its amount updated in place.
  std::vector<std::shared_ptr<MemoryEvent>> events;

  void reset();
  /// Take a reading at `time` seconds. `clock` is what the event log shows.
  void record(double time, const MemorySnapshot &, const std::string &clock);
  double used(double time) const;
  double bytes(const std::string &name, double time) const;
  double delta(const std::string &name, double time) const;
  /// Every app, largest first, then "system".
  std::vector<AppRow> rows(double time) const;
};

std::string signed_gib(double bytes);

/// A scripted 18 GiB machine: chrome balloons at 5 s and the load goes high,
/// node follows at 16 s and it goes crit, then both give it back. Drives
/// `--sim`.
MemorySnapshot scenario(double seconds);
/// A tracker already `seconds` into the scenario, for stills.
MemoryTracker scenario_tracker(double seconds, double step = .5);
/// {total, used, apps: [{name, bytes, processes, largest}]}
MemorySnapshot memory_snapshot(const Json &);
/// Record every {time, clock, ...snapshot} of a trace up to `now`.
void record_trace(MemoryTracker &, const Json &trace, double now);

/// The app the memory cursor is on, which outlives its row number.
struct MemoryCursor {
  std::string name;
  int index = 0;
  std::vector<std::string> order;
};
} // namespace demo
