#define HQTUI_DEMO_TEST
#include "../demo/main.cpp"

static void require(bool value, const char *message) {
  if (!value)
    throw std::runtime_error(message);
}
static void memory_tests() {
  using namespace demo;
  const std::string chrome = "/Applications/Google Chrome.app/Contents/";
  auto apps = group_apps(
      {{"Google", chrome + "MacOS/Google Chrome", 100, 0},
       {"Helper",
        chrome + "Frameworks/X.app/Contents/MacOS/Helper --type=renderer", 300,
        0},
       {"node", "node a.js", 50, 0},
       {"[kthreadd]", "[kthreadd]", 0, 0}});
  require(apps.size() == 2 && apps[0].name == "Google Chrome" &&
              apps[0].bytes == 400 && apps[0].processes == 2 &&
              apps[0].largest == 300 && apps[1].name == "node",
          "processes grouped into apps");
  apps = group_apps({{"postgres", "postgres", 900, 800},
                     {"postgres", "postgres", 900, 800},
                     {"postgres", "postgres", 1000, 800}});
  require(apps.size() == 1 && apps[0].bytes == 1200 && apps[0].largest == 1000,
          "shared pages counted once per app");
  for (auto &names : std::vector<std::vector<std::string>>{
           {"vim", "vim /Applications/Foo.app/Contents/Info.plist", "vim"},
           {"vim", "/usr/bin/vim /Applications/Foo.app/Contents/Info.plist",
            "vim"},
           {"nginx:", "nginx: worker process", "nginx"},
           {"-zsh", "-zsh", "zsh"},
           {"next-server (v1", "next-server (v16.4.3)", "next-server"},
           {"node-MainThread", "node a.js", "node"},
           {"(sd-pam)", "(sd-pam)", "(sd-pam)"}})
    require(app_name(names[0], names[1]) == names[2], "app name");

  auto script = scenario_tracker(20, 1);
  require(script.events.size() == 4 && script.events[0]->kind == MemoryEvent::up &&
              script.events[0]->text.rfind("▲ chrome +2.", 0) == 0 &&
              script.events[1]->text == "● load nominal → high" &&
              script.events[2]->kind == MemoryEvent::up &&
              script.events[3]->level == Load::crit,
          "each move logged once");

  MemoryTracker tracker;
  auto record = [&](int from, int to, bool running) {
    for (int t = from; t < to; t++) {
      MemorySnapshot snapshot{32 * GIB, 8 * GIB, {{"sh", GIB, 1, GIB}}};
      if (running)
        snapshot.apps.push_back({"ffmpeg", 2 * GIB, 1, 2 * GIB});
      tracker.record(t, snapshot, "");
    }
  };
  record(0, 5, true);
  record(5, 15, false);
  require(tracker.events.size() == 1 &&
              tracker.events[0]->text == "▼ ffmpeg -2.0 GiB",
          "an app that quit is logged as down, once");
  record(15, 20, true);
  require(tracker.events.size() == 2 &&
              tracker.events[1]->kind == MemoryEvent::up,
          "an app that came back is logged again");

  MemoryTracker over;
  over.record(0, {8 * GIB, 3 * GIB, {{"b", 2 * GIB, 1, 0}, {"a", 2 * GIB, 1, 0}}},
              "");
  auto rows = over.rows(0);
  require(rows.size() == 3 && rows[0].name == "a" && rows[1].name == "b" &&
              rows[2].group && rows[2].bytes == 0,
          "ties by name, system last and never negative");
  require(fixed(.25, 1) == "0.3" && fixed(.35, 1) == "0.3" &&
              fixed(-.25, 1) == "-0.3" && fixed(2.5) == "3",
          "ties round as toFixed does");

  // The cursor stays on its app when the ranking changes under it.
  State s;
  s.data = Json::parse(sample_json);
  s.screen = memory_index;
  auto draw = [&](double now) {
    s.memory = scenario_tracker(now);
    s.memory_now = now;
    Buffer frame(150, 40);
    UI ui(frame.surface(hq_theme_named("dark")));
    render(ui, s, true);
    ui.flush();
    std::string out;
    for (int y = 0; y < 40; y++)
      out += frame.row(y) + "\n";
    return out;
  };
  draw(1);
  s.panes["memory.apps"].move(8);
  draw(1);
  require(s.memory_cursor.name == "node", "cursor picks an app");
  require(draw(22).find("node · 4 processes") != std::string::npos &&
              s.panes["memory.apps"].selected != 8,
          "cursor follows its app");
}
int main() {
  using namespace demo;
  try {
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
    require(s.screen == memory_index, "memory key");
    input.feed(s, "r");
    require(s.memory_replay, "memory replay key");
    input.feed(s, "\t");
    require(s.screen == 0, "tab wraps after the last screen");
    memory_tests();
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
