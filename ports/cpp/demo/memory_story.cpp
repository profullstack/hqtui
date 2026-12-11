// The invented machine behind --sim. Native counterpart of
// apps/demo/src/memory/story.ts, where the plot is told.
#include "memory_model.hpp"
namespace demo {
namespace {
constexpr std::int64_t step_ms = 2000;
/// 22:15, when it gets properly dark.
constexpr std::int64_t dusk_ms = 80'100'000;
constexpr std::int64_t total_mib = 32'768;
/// The kernel and everything else that is not an app.
constexpr std::int64_t system_mib = 2'300;
struct Beat {
  int step, mib;
};
struct Part {
  const char *name;
  int processes;
  /// MiB each extra process shares with the first, which must not be counted
  /// again.
  int shared;
  /// The size runs straight from one beat to the next; outside them it is not
  /// running.
  std::vector<Beat> script;
};
const std::vector<Part> &cast() {
  static const std::vector<Part> parts = {
      {"stacker",
       9,
       40,
       {{0, 1300},
        {40, 1300},
        {104, 11400},
        {116, 11900},
        {126, 3000},
        {160, 1400},
        {239, 1300}}},
      {"skycam", 1, 0, {{0, 2900}, {239, 2900}}},
      {"starmap", 3, 210, {{0, 2600}, {239, 2600}}},
      {"moonphase", 17, 90, {{0, 2400}, {60, 2600}, {140, 3900}, {184, 6200}}},
      {"moonphase", 4, 90, {{192, 700}, {214, 2400}, {239, 2400}}},
      {"logbook", 48, 900, {{0, 2200}, {239, 2200}}},
      {"aurora", 4, 120, {{82, 700}, {90, 4300}, {150, 4200}, {205, 3600}}},
      {"archiver", 2, 10, {{196, 200}, {212, 2700}, {232, 1500}}},
      {"nightradio", 1, 0, {{0, 480}, {239, 480}}},
      {"domekeeper", 1, 0, {{0, 340}, {239, 340}}},
      {"weathervane", 2, 12, {{0, 210}, {239, 210}}},
      {"shell", 6, 4, {{0, 120}, {239, 120}}},
      {"teatimer", 1, 0, {{0, 64}, {239, 64}}},
  };
  return parts;
}
/// The size of a part at a step, in MiB, or -1 when it is not running.
int scripted(const std::vector<Beat> &script, int step) {
  for (std::size_t i = 1; i < script.size(); i++) {
    auto &from = script[i - 1], &to = script[i];
    if (step >= from.step && step <= to.step)
      return from.mib +
             (to.mib - from.mib) * (step - from.step) / (to.step - from.step);
  }
  return -1;
}
} // namespace

Reading story_reading(int step) {
  Reading out;
  out.at = dusk_ms + step * step_ms;
  out.total_kib = total_mib * 1024;
  out.used_kib = system_mib * 1024;
  int moment = step % story_night, index = 0;
  for (auto &part : cast()) {
    int base = scripted(part.script, moment), pace = 5 + 2 * index++;
    if (base < 0)
      continue;
    // A wobble of up to one percent, because nothing real sits perfectly still.
    int wobble = base * (moment * pace % 9) / 800;
    // The camera fills a buffer and empties it, over and over.
    int buffer = std::string_view(part.name) == "skycam" ? moment % 24 * 20 : 0;
    std::int64_t mib = base + buffer + wobble;
    out.apps.push_back({part.name, mib * 1024, part.processes,
                        (mib + part.shared * (part.processes - 1)) * 1024});
    out.used_kib += mib * 1024;
  }
  return out;
}
Memory story_memory(int steps) {
  Memory memory;
  for (int step = 0; step < steps; step++)
    observe(memory, story_reading(step));
  return memory;
}
} // namespace demo
