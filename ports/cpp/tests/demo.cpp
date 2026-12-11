#define HQTUI_DEMO_TEST
#include "../demo/main.cpp"
#include "../demo/process_memory.hpp"

static void require(bool value, const char *message) {
  if (!value)
    throw std::runtime_error(message);
}
namespace {
using namespace demo;
constexpr std::int64_t mib = 1024, gib = 1024 * mib;
/// One reading of a 16 GiB machine: seconds, GiB used, and MiB for each app.
void feed(Memory &memory, int seconds, double used_gib,
          const std::vector<std::pair<std::string, std::int64_t>> &apps) {
  Reading reading;
  reading.at = seconds * 1000;
  reading.total_kib = 16 * gib;
  reading.used_kib = std::int64_t(used_gib * double(gib));
  for (auto &app : apps)
    reading.apps.push_back({app.first, app.second * mib, 1, app.second * mib});
  observe(memory, reading);
}
std::string said(const Memory &memory) {
  std::string out;
  for (auto &line : memory.log)
    out += line.text + "\n";
  return out;
}
std::string names(const Memory &memory) {
  std::string out;
  for (auto &app : memory.apps)
    out += app.name + " ";
  return out;
}

void test_memory_model() {
  Memory ordered;
  feed(ordered, 0, 4, {{"b", 100}, {"small", 10}, {"😀", 100}, {"～", 100}, {"a", 100}});
  require(names(ordered) == "a b ～ 😀 small ", "apps not biggest first");

  Memory minute;
  for (int t = 0; t <= 200; t += 10)
    feed(minute, t, 4, {{"app", 1000 + t}});
  require(minute.apps[0].change == 60 * mib && heading(minute.apps[0]) == 1,
          "growth not measured over a minute");

  Memory opening;
  feed(opening, 0, 4, {{"old", 900}});
  feed(opening, 2, 5, {{"old", 900}, {"young", 800}});
  require(said(opening) == "young opened, now 800 MiB\n", "opening not logged");

  Memory climb;
  for (int t = 0; t <= 100; t += 2)
    feed(climb, t, 4, {{"app", 1000 + t * 40}});
  require(said(climb) == "app grew 3.9 GiB in 1m 40s, now 4.9 GiB\n",
          "a climb is one line");

  Memory quitting;
  feed(quitting, 0, 4, {{"big", 2000}, {"small", 20}, {"other", 5}});
  feed(quitting, 2, 4, {{"other", 5}});
  require(said(quitting) == "big quit holding 2.0 GiB\n", "quitting");

  Memory tight;
  int at = 0;
  for (double used : {8., 13.7, 13.5, 13.7, 13.5, 15.2, 14.9, 14., 12., 8.})
    feed(tight, at += 2, used, {{"app", 100}});
  require(said(tight) == "Memory is tight, 86% used\n"
                         "Memory is nearly full, 95% used\n"
                         "Memory is easing, 88% used\n"
                         "Memory has recovered, 75% used\n",
          "levels flicker");

  Memory filling;
  for (int t = 0; t <= 60; t += 2)
    feed(filling, t, 8 + t / 30., {{"app", 100}});
  require(outlook(filling) == "full in about 3m at this pace", "outlook");
  feed(filling, 60, 1, {{"app", 100}});
  feed(filling, 62, 1, {});
  require(filling.count == 31, "repeated or empty reading counted");

  Memory colors;
  feed(colors, 0, 4, {{"a", 600}, {"b", 500}, {"c", 400}, {"d", 300}, {"e", 200}, {"f", 100}});
  feed(colors, 2, 4, {{"a", 100}, {"b", 500}, {"c", 400}, {"d", 300}, {"e", 200}, {"f", 50}, {"new", 900}});
  require(slot_of(colors, "a") == 0 && slot_of(colors, "new") == 5 &&
              slot_of(colors, "f") == -1,
          "colors not kept and taken");

  // The log forgets its oldest lines while a swing is still rewriting one.
  Memory chatty;
  for (int t = 0; t < 700; t += 2)
    feed(chatty, t, 4,
         {{"long", 1000 + t * 40}, {"blip" + std::to_string(t), 900}});
  require(chatty.log.size() == 200 &&
              said(chatty).find("long") == std::string::npos,
          "a swing wrote over another app's line");

  require(size_text(gib - 1) == "1.0 GiB" && size_text(1536 * gib) == "1.5 TiB",
          "sizes");
  require(span_text(59'999) == "59s" && span_text(3'723'000) == "1h 2m",
          "spans");
  require(time_of_day(3'600'000, -30) == "00:30:00", "time of day");

  Memory picks;
  feed(picks, 0, 4, {{"alpha", 300}, {"beta", 200}, {"gamma", 100}});
  follow_pick(picks, matching(picks, ""), 0);
  follow_pick(picks, matching(picks, ""), 1);
  require(picks.picked == "beta", "cursor did not pick");
  feed(picks, 2, 4, {{"alpha", 300}, {"beta", 50}, {"gamma", 100}});
  require(follow_pick(picks, matching(picks, ""), 1) == 2, "pick not followed");
  follow_pick(picks, matching(picks, "ALP"), 2);
  require(picks.picked == "beta", "filter lost the pick");
  feed(picks, 4, 4, {{"alpha", 300}, {"gamma", 100}});
  follow_pick(picks, matching(picks, ""), 0);
  require(picks.picked == "alpha", "quitting kept the pick");

  require(story_reading(7).apps.size() ==
              story_reading(story_night + 7).apps.size(),
          "story does not loop");
  auto reading = story_reading(90);
  auto copy = reading_from(to_json(reading));
  require(copy.at == reading.at && copy.used_kib == reading.used_kib &&
              copy.apps.size() == reading.apps.size() &&
              copy.apps[3].resident == reading.apps[3].resident,
          "reading changed on its way through JSON");
}

void test_process_memory() {
  auto apps = group_apps({{"db", 100, 50, 900}, {"db", 20, 60, 800}, {"sh", 5, 0, 0}});
  require(apps.size() == 2 && apps[0].kib == 120 + 60 + 900 &&
              apps[0].processes == 2 && apps[0].resident == 1930,
          "shared pages not counted once");
  auto name = [](const char *comm, std::string argv) {
    return linux_name(comm, argv + std::string(1, '\0') + "--flag");
  };
  require(name("postgres", "postgres: writer") == "postgres" &&
              name("bash", "-bash") == "bash" && name("chrome", "/proc/self/exe") == "chrome" &&
              name("Web Content", "/usr/lib/Web Content") == "Web Content" &&
              name("a-very-long-nam", "/bin/a-very-long-name-indeed") == "a-very-long-name-indeed" &&
              name("next-server (v1", "next-server (v16.0)") == "next-server" &&
              linux_name("kworker", "") == "kworker",
          "process names");
  auto one = parse_status("Name:\tdb\nVmRSS:\t  90 kB\nRssAnon:\t 10 kB\n"
                          "RssFile:\t 30 kB\nRssShmem:\t 50 kB\n", "");
  require(one && one->own == 10 && one->file == 30 && one->shared == 50,
          "status fields");
  one = parse_status("Name:\told\xff\nVmRSS:\t 90 kB\n", "");
  require(one && one->own == 90 && one->name == "old\xef\xbf\xbd",
          "old kernel, odd name");
  require(!parse_status("Name:\tkthreadd\n", ""), "kernel thread counted");
}
#if defined(__linux__)
void test_real_reading(const Json &shape) {
  Collector collector(shape);
  require(collector.data["reading"].null(), "invented reading");
  collector.refresh();
  auto reading = reading_from(collector.data["reading"]);
  bool positive = !reading.apps.empty();
  for (auto &app : reading.apps)
    positive = positive && app.kib > 0 && app.processes > 0 && !app.name.empty();
  require(positive && reading.used_kib > 0 &&
              reading.used_kib < reading.total_kib && reading.at > 0,
          "no real reading");
}
#endif
} // namespace
int main() {
  try {
    test_memory_model();
    test_process_memory();
    for (auto source : {"{", "[1,]", "{\"x\":1,\"x\":2}", "1e999", "01",
                        "\"\\uD800\"", "true false"}) {
      bool rejected = false;
      try {
        Json::parse(source);
      } catch (const std::exception &) {
        rejected = true;
      }
      require(rejected, "Malformed JSON accepted");
    }
    require(Json::parse("\"\\uD83D\\uDE80\"").s() == "🚀", "JSON Unicode pair");
    auto shape = Json::parse(sample_json);
    Collector collector(shape);
    require(collector.data["sensors"].array().empty() &&
                collector.data["processes"].array().empty(),
            "real data contains simulated rows");
    require(collector.data["telemetry"]["http"].null() &&
                collector.data["telemetry"]["power"].null(),
            "missing sources not null");
    State s;
    s.data = shape;
    Input input;
    require(!input.feed(s, "\x1b") && !input.feed(s, "O") &&
                !input.feed(s, "P") && s.help,
            "split F1");
    require(!input.feed(s, "q") && !s.help, "help must consume q");
    input.feed(s, "e");
    input.feed(s, "\x1b[B");
    require(s.input.empty(), "arrow inserted text");
    input.feed(s, "q");
    require(s.input == "q", "editing swallowed q");
    input.feed(s, "\x1b[200~hello");
    input.feed(s, " world\x1b[201~");
    require(s.input == "qhello world", "split bracketed paste");
    input.feed(s, "\r");
    require(!s.editing, "finish editing");
    input.feed(s, "3");
    require(s.screen == 2, "numeric tab");
    input.feed(s, "m");
    require(s.screen == memory_index && memory_index == screen_count - 1,
            "m opens the memory screen, which is the last");
    s.restart_story(story_climax);
    input.feed(s, "r");
    require(s.memory.count == story_prelude, "r starts the story over");
    s.real = true;
    s.memory = {};
    input.feed(s, "r");
    require(s.memory.count == 0, "r invented readings of a real machine");
    s.real = false;
    input.feed(s, "\t");
    require(s.screen == 0, "tab wraps after the last screen");
#if defined(__linux__)
    test_real_reading(shape);
#endif
    Pane pane;
    pane.selected = 49;
    Table table;
    table.header = false;
    table.pane = &pane;
    table.columns = {{"Path", -1, 1, 0, HQ_LEFT}};
    for (int i = 0; i < 50; i++)
      table.rows.push_back({{"route-" + std::to_string(i)}, {}});
    Buffer frame(20, 3);
    auto t = hq_theme_named("dark");
    frame.clear(t->background, t->foreground);
    draw_table(frame.surface(t), table);
    require(pane.offset == 47 &&
                frame.row(2).find("route-49") != std::string::npos,
            "table used wrong viewport");
    Pane log;
    log.log = true;
    log.total = 50;
    log.move(-3);
    require(log.offset == 3, "log scroll direction");
    log.move(100);
    require(log.offset == 0, "log tail clamp");
    s.regions = {{{0, 0, 20, 3}, "test.pane", 0}};
    s.panes["test.pane"].total = 50;
    input.feed(s, "\x1b[<65;2;2M");
    require(s.panes["test.pane"].selected == 3, "mouse wheel");
    s.filtering = true;
    input.feed(s, "\x1b[<65;2;2M");
    require(s.panes["test.pane"].selected == 3, "overlay leaked mouse input");
    std::atomic<bool> cancel{false};
    auto start = std::chrono::steady_clock::now();
    command({"sh", "-c", "exec 1>&-; sleep 20"}, &cancel, 100);
    require(std::chrono::steady_clock::now() - start < std::chrono::seconds(1),
            "child closing stdout blocked exit");
    start = std::chrono::steady_clock::now();
    command({"sh", "-c", "sleep 20"}, &cancel, 100);
    require(std::chrono::steady_clock::now() - start < std::chrono::seconds(1),
            "command deadline");
    cancel = true;
    require(command({"sh", "-c", "echo must-not-run"}, &cancel).empty(),
            "cancelled command ran");
    for (int width : {1, 2, 20, 80, 500})
      for (int height : {1, 2, 8, 30, 200})
        for (int screen = 0; screen < screen_count; screen++) {
          State state;
          state.data = shape;
          state.screen = screen;
          state.collapse = width % 2;
          if (height > 1)
            state.restart_story(height > 8 ? story_climax : 1);
          Buffer b(width, height);
          b.clear(t->background, t->foreground);
          UI ui(b.surface(t));
          render(ui, state, true);
          ui.flush();
        }
    std::cout << "C++ input, JSON, viewport, real-data isolation, subprocess "
                 "and extreme-size tests passed.\n";
  } catch (const std::exception &e) {
    std::cerr << e.what() << "\n";
    return 1;
  }
}
