#pragma once
// What the memory screen knows: readings go in, rows, sentences and log lines
// come out. Native counterpart of apps/demo/src/memory/model.ts and story.ts.
// There is no clock and no randomness in here, and every quantity is a whole
// number of KiB or milliseconds, so one recorded trace gives the same answers
// in every language.
#include "json.hpp"
#include <array>
#include <cstdint>
namespace demo {
/// One app at one moment: every process of one program, added up.
struct AppReading {
  std::string name;
  /// Memory it holds, with pages its processes share counted once where the
  /// platform can tell.
  std::int64_t kib = 0;
  std::int64_t processes = 0;
  /// What its processes report one by one, shared pages counted every time.
  std::int64_t resident = 0;
};
/// The machine at one moment.
struct Reading {
  /// Milliseconds since the epoch.
  std::int64_t at = 0;
  /// Minutes east of UTC, for writing `at` as local time.
  std::int64_t zone = 0;
  std::int64_t total_kib = 0, used_kib = 0;
  std::vector<AppReading> apps;
};
/// A reading as it travels in the collector's data, the conformance fixture and
/// the binding ABI. Numbers are brought into a range that cannot overflow.
Reading reading_from(const Json &);
Json to_json(const Reading &);

enum class LogKind { up, down, gone, tight, full, calm };
struct LogLine {
  /// Counts from the first line ever logged, so a swing can find its own line
  /// after older ones have been dropped.
  std::size_t serial = 0;
  std::int64_t at = 0, zone = 0;
  LogKind kind = LogKind::calm;
  std::string text;
};
/// One app moving a lot in one direction, which is one line in the log however
/// long it lasts.
struct Swing {
  int direction = 1;
  std::int64_t from = 0, from_at = 0, best = 0;
  /// The size at which it last made real progress, and when.
  std::int64_t mark = 0, mark_at = 0;
  std::size_t line = 0;
};
struct App {
  std::string name;
  std::int64_t kib = 0, processes = 0, resident = 0;
  /// Recent sizes, oldest first. The last belongs to the newest reading.
  std::vector<std::int64_t> trail;
  /// It was not there when watching began, so all of it is growth.
  bool opened = false;
  /// The extremes since it last settled, which a swing is measured from.
  std::int64_t low = 0, low_at = 0, high = 0, high_at = 0;
  /// The extremes since it was first seen.
  std::int64_t most = 0, least = 0;
  /// Change over the last minute, or since it was first seen.
  std::int64_t change = 0;
  std::optional<Swing> swing;
};
inline constexpr int color_slots = 6;
/// One column of the history picture.
struct Stratum {
  std::int64_t used_kib = 0, total_kib = 0;
  /// The size of the app in each color slot, zero for an empty slot.
  std::array<std::int64_t, color_slots> bands{};
  /// Whose colors they were then. A color can pass to another app later.
  std::array<std::string, color_slots> owners;
};
/// Per mille of the machine at which it fills up, gets tight and is nearly
/// full, and the words for below and above each.
inline constexpr int level_starts[] = {700, 850, 940};
inline constexpr const char *level_words[] = {"roomy", "filling up", "tight",
                                              "nearly full"};
struct Memory {
  std::int64_t zone = 0, total_kib = 0, used_kib = 0;
  /// When each recent reading was taken, oldest first.
  std::vector<std::int64_t> times;
  /// How many readings there have been in all.
  std::int64_t count = 0;
  /// Biggest first.
  std::vector<App> apps;
  std::vector<Stratum> strata;
  /// Which app owns each color, "" for none.
  std::array<std::string, color_slots> slots;
  /// Index into level_words.
  int level = 0;
  std::vector<LogLine> log;
  std::size_t lines_logged = 0;
  /// The app the user chose, by name, so it survives reordering.
  std::string picked;
  /// The names on screen and the row that was lit, as of the last frame.
  std::vector<std::string> listed;
  int lit = 0;
};
/// Put one reading in. The same reading twice, or an empty one, changes
/// nothing.
void observe(Memory &, const Reading &);
/// How much change counts as "a lot" here: a fortieth of the machine, within
/// reason.
std::int64_t big_step(const Memory &);
/// 1 growing, -1 shrinking, 0 steady: small wobbles are not news.
int heading(const App &);
/// The color slot an app owns, or -1.
int slot_of(const Memory &, std::string_view name);
/// How long the change column covers: a minute, or less at the start.
std::int64_t watched_ms(const Memory &);
/// The apps whose name contains the filter, biggest first. They point into the
/// memory, so they last until the next reading.
using AppRows = std::vector<const App *>;
AppRows matching(const Memory &, std::string_view filter);
/// Work out which row is lit, following the picked app as the list reorders.
int follow_pick(Memory &, const AppRows &, int cursor);
struct Headline {
  std::string text;
  /// 1 something is growing, -1 something is shrinking.
  int mood = 0;
};
/// The answer to "which app is using my memory, and is it growing?".
Headline headline(const Memory &);
/// When the machine would fill if it carried on like this, or "" if it would
/// not soon.
std::string outlook(const Memory &);
std::int64_t used_percent(const Memory &);
/// A whole percentage, rounded half up.
std::int64_t percent_of(std::int64_t part, std::int64_t whole);
/// KiB as people say it: "512 KiB", "312 MiB", "2.1 GiB".
std::string size_text(std::int64_t kib);
/// Milliseconds as "40s", "4m", "4m 5s" or "2h 3m".
std::string span_text(std::int64_t ms);
/// A moment as local "hh:mm:ss".
std::string time_of_day(std::int64_t at, std::int64_t zone);

// The invented machine behind --sim: the night shift at a small observatory.

/// Readings in one night; after the last it is dusk again.
inline constexpr int story_night = 240;
/// Readings already taken when the curtain goes up, so the picture is not
/// blank.
inline constexpr int story_prelude = 40;
/// A still has no future, so it is taken where the story is at its worst.
inline constexpr int story_climax = 112;
/// How often the demo plays a reading. Each covers two seconds, so the night
/// passes four times too fast.
inline constexpr int story_play_ms = 500;
/// Reading number `step` of the story, which loops forever.
Reading story_reading(int step);
/// The story from the beginning: `steps` readings already in.
Memory story_memory(int steps);
} // namespace demo
