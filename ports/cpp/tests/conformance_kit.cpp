// Every vector in conformance/fixtures/kit.json: motion, filtering, keymaps,
// Markdown, pixels and form controls, against what the TypeScript reference
// produced. A position in a string is given there as the text before it.
#include "json.hpp"
#include <cstdio>
#include <fstream>
#include <functional>
#include <iterator>

using namespace hqtui;
using demo::Json;

namespace {
int checked = 0, failed = 0;


void expect(bool ok, const std::string &what) {
  checked++;
  if (ok)
    return;
  if (++failed <= 30)
    std::fprintf(stderr, "FAIL %s\n", what.c_str());
}
void near(double got, double want, const std::string &what) {
  expect(std::abs(got - want) <= 1e-6, what + ": want " + std::to_string(want) +
                                           ", got " + std::to_string(got));
}
void same(const std::string &got, const std::string &want,
          const std::string &what) {
  expect(got == want, what + ": want \"" + want + "\", got \"" + got + "\"");
}
std::vector<std::string> strings(const Json &json) {
  std::vector<std::string> out;
  for (auto &v : json.array())
    out.push_back(v.s(""));
  return out;
}
std::vector<int> integers(const Json &json) {
  std::vector<int> out;
  for (auto &v : json.array())
    out.push_back(int(v.n()));
  return out;
}
bool absent(const Json &options, const char *key) {
  return options[key].null();
}

/// A drawing against its run-length encoded cells.
void drawn(const Json &want, const std::function<void(Surface)> &draw,
           const std::string &what) {
  const int w = int(want["width"].n()), h = int(want["height"].n());
  auto *t = hq_theme_named(want["theme"].s().c_str());
  Buffer buffer(w, h);
  buffer.clear(t->background, t->foreground);
  draw(buffer.surface(t));
  for (int y = 0; y < h; y++) {
    int x = 0;
    for (auto &run : want["rows"].at(std::size_t(y)).array())
      for (int i = int(run.at(0).n()); i > 0; i--, x++) {
        char scratch[5];
        auto cell = buffer.cell(x, y);
        std::string text =
            hq_buffer_cell_text(buffer.native_handle(), x, y, scratch);
        // A wide character's second half is an empty cell there, a space here.
        auto wanted = run.at(1).s("");
        if (wanted.empty())
          wanted = text = "";
        auto at = what + " cell " + std::to_string(x) + "," + std::to_string(y);
        same(text, wanted, at);
        near(cell.fg, run.at(2).n(), at + " fg");
        near(cell.bg, run.at(3).n(), at + " bg");
        near(cell.attrs, run.at(4).n(), at + " attrs");
      }
    expect(x == w, what + " row " + std::to_string(y) + " width");
  }
}

template <class T> void steps(T &thing, const Json &vector) {
  for (auto &step : vector["steps"].array()) {
    const auto op = step["op"].s();
    const double value = step["value"].n();
    if (op == "to")
      thing.to(value);
    else if (op == "set")
      thing.set(value);
    else
      thing.update(value);
    near(thing.value, step["at"].n(), "motion " + op);
    expect(thing.moving() == step["moving"].b(), "motion moving");
  }
}
void motion(const Json &json) {
  const std::map<std::string, Easing> easings = {{"linear", ease_linear},
                                                 {"easeIn", ease_in},
                                                 {"easeOut", ease_out},
                                                 {"easeInOut", ease_in_out}};
  for (auto &easing : json["easings"].array())
    for (auto &at : easing["at"].array())
      near(easings.at(easing["name"].s())(at.at(0).n()), at.at(1).n(),
           easing["name"].s());
  for (auto &vector : json["springs"].array()) {
    auto &given = vector["options"];
    SpringOptions o;
    o.stiffness = given["stiffness"].n(o.stiffness);
    o.damping = given["damping"].n(o.damping);
    o.mass = given["mass"].n(o.mass);
    o.precision = given["precision"].n(o.precision);
    Spring spring(0, o);
    steps(spring, vector);
  }
  for (auto &vector : json["transitions"].array()) {
    auto &given = vector["options"];
    TransitionOptions o;
    o.duration = given["duration"].n(o.duration);
    if (!absent(given, "easing"))
      o.easing = easings.at(given["easing"].s());
    Transition transition(0, o);
    steps(transition, vector);
  }
  for (auto &vector : json["fixedSteps"].array()) {
    int ticks = 0;
    FixedStep clock([&](double) { ticks++; }, vector["rate"].n(),
                    vector["most"].n());
    for (auto &update : vector["updates"].array()) {
      near(clock.update(update["seconds"].n()), update["alpha"].n(),
           "fixed step alpha");
      near(ticks, update["ticks"].n(), "fixed step ticks");
    }
  }
}

void filter(const Json &json) {
  for (auto &vector : json["find"].array()) {
    const auto text = vector["text"].s(), query = vector["query"].s();
    const auto what = "find \"" + query + "\" in \"" + text + "\"";
    auto match = find_match(text, query);
    expect(match.has_value() == !vector["match"].null(), what);
    if (match && !vector["match"].null()) {
      same(text.substr(0, match->start), vector["match"]["before"].s(), what);
      same(text.substr(match->start, match->end - match->start),
           vector["match"]["matched"].s(), what);
    }
  }
  for (auto &vector : json["highlight"].array()) {
    auto spans = highlight_matches(vector["text"].s(), vector["query"].s(),
                                   {0, 0, HQ_BOLD});
    auto &want = vector["spans"].array();
    expect(spans.size() == want.size(), "highlight count");
    for (std::size_t i = 0; i < std::min(spans.size(), want.size()); i++) {
      same(spans[i].text, want[i].at(0).s(), "highlight");
      expect((spans[i].attrs == HQ_BOLD) == want[i].at(1).b(),
             "highlight style");
    }
  }
  for (auto &vector : json["fuzzy"].array()) {
    const auto text = vector["text"].s(), query = vector["query"].s();
    const auto what = "fuzzy \"" + query + "\" in \"" + text + "\"";
    auto match = fuzzy_match(text, query);
    auto &want = vector["match"];
    expect(match.has_value() == !want.null(), what);
    if (!match || want.null())
      continue;
    near(match->score, want["score"].n(), what + " score");
    std::vector<std::string> before;
    for (auto index : match->indices)
      before.push_back(text.substr(0, index));
    expect(before == strings(want["before"]), what + " indices");
  }
  for (auto &vector : json["fuzzyFilter"].array())
    expect(fuzzy_filter(strings(vector["items"]), vector["query"].s()) ==
               strings(vector["out"]),
           "fuzzy filter " + vector["query"].s());
  auto lines = strings(json["lines"]);
  LineFilter lf;
  for (auto &vector : json["lineFilter"].array()) {
    const auto what = "line filter \"" + vector["query"].s() + "\"";
    bool done = lf.update(lines, vector["query"].s(),
                          std::size_t(vector["budget"].n()));
    expect(done == vector["done"].b(), what + " done");
    near(double(lf.count()), vector["count"].n(), what + " count");
    if (lf.count() > 0 && !vector["first"].null()) {
      near(double(lf.at(0)), vector["first"].n(), what + " first");
      near(double(lf.at(lf.count() - 1)), vector["last"].n(), what + " last");
    }
  }
}

void keymap(const Json &json) {
  std::vector<Binding> bindings;
  for (auto &given : json["bindings"].array()) {
    Binding b;
    b.keys = strings(given["keys"]);
    if (b.keys.empty())
      b.keys = {given["keys"].s()};
    b.action = given["action"].s();
    b.help = given["help"].s("");
    b.scope = given["scope"].s(GLOBAL_SCOPE);
    bindings.push_back(b);
  }
  for (auto &vector : json["cases"].array()) {
    Keymap map(bindings);
    for (auto &scope : strings(vector["disabled"]))
      map.set_scope(scope, false);
    auto scopes = strings(vector["scopes"]);
    for (auto &match : vector["matches"].array())
      same(map.match(KeyEvent::of(match["key"].s()), scopes),
           match["action"].s(""), "keymap " + match["key"].s());
    auto help = map.help(scopes);
    auto &want = vector["help"].array();
    expect(help.size() == want.size(), "keymap help count");
    for (std::size_t i = 0; i < std::min(help.size(), want.size()); i++) {
      same(help[i].keys, want[i]["keys"].s(), "keymap help keys");
      same(help[i].help, want[i]["help"].s(), "keymap help text");
    }
  }
}

void markdown(const Json &json) {
  for (auto &vector : json.array()) {
    const int max = int(vector["width"].n());
    const auto what = "markdown at " + std::to_string(max) + " of \"" +
                      vector["source"].s().substr(0, 30) + "\"";
    auto lines = markdown_lines(vector["source"].s(), max,
                                *hq_theme_named(vector["theme"].s().c_str()));
    auto &want = vector["lines"].array();
    expect(lines.size() == want.size(),
           what + ": want " + std::to_string(want.size()) + " lines, got " +
               std::to_string(lines.size()));
    for (std::size_t y = 0; y < std::min(lines.size(), want.size()); y++) {
      auto &spans = want[y].array();
      const auto at = what + " line " + std::to_string(y);
      expect(lines[y].size() == spans.size(), at + " spans");
      for (std::size_t i = 0; i < std::min(lines[y].size(), spans.size());
           i++) {
        auto &span = lines[y][i];
        same(span.text, spans[i].at(0).s(), at);
        near(span.fg, spans[i].at(1).n(), at + " fg");
        near(span.bg, spans[i].at(2).n(), at + " bg");
        near(span.attrs, spans[i].at(3).n(), at + " attrs");
      }
    }
  }
}

void pixels(const Json &json) {
  std::map<char, Color> palette;
  for (auto &entry : std::get<Json::Object>(json["sprite"]["palette"].value))
    palette[entry.first[0]] = Color(entry.second.n());
  const auto sprite = create_sprite(strings(json["sprite"]["rows"]), palette);
  std::map<char, Tile> tiles;
  for (auto &given : json["map"]["tiles"].array()) {
    Tile tile;
    tile.color = Color(given["color"].n());
    tile.solid = given["solid"].b();
    if (given["sprite"].b())
      tile.sprite = sprite;
    tiles[given["char"].s()[0]] = tile;
  }
  const Tilemap map(strings(json["map"]["rows"]), tiles,
                    int(json["map"]["size"].n()));
  for (auto &scene : json["scenes"].array()) {
    drawn(
        scene["result"],
        [&](Surface s) {
          PixelCanvas px(s.rect().width, s.rect().height * 2);
          for (auto &given : scene["ops"].array()) {
            const auto op = given.at(0).s();
            auto n = [&](std::size_t i) { return given.at(i + 1).n(); };
            auto c = [&](std::size_t i) { return Color(n(i)); };
            if (op == "set")
              px.set(n(0), n(1), c(2), n(3));
            else if (op == "add")
              px.add(n(0), n(1), c(2), n(3));
            else if (op == "fillRect")
              px.fill_rect(n(0), n(1), n(2), n(3), c(4), n(5));
            else if (op == "line")
              px.line(n(0), n(1), n(2), n(3), c(4), n(5));
            else if (op == "disc")
              px.disc(n(0), n(1), n(2), c(3), n(4));
            else if (op == "clear")
              px.clear(c(0));
            else if (op == "sprite")
              draw_sprite(px, sprite, n(0), n(1), n(2) == 1);
            else if (op == "map")
              map.draw(px, n(0), n(1));
            else
              expect(false, "unknown pixel op " + op);
          }
          draw_pixels(s, px);
        },
        "pixels " + scene["name"].s());
  }
  for (auto &vector : json["images"].array()) {
    PixelImage image;
    image.width = int(vector["image"]["width"].n());
    image.height = int(vector["image"]["height"].n());
    for (int byte : integers(vector["image"]["data"]))
      image.data.push_back(std::uint8_t(byte));
    drawn(
        vector["result"],
        [&](Surface s) {
          PixelCanvas px(s.rect().width, s.rect().height * 2);
          px.image(image);
          draw_pixels(s, px);
        },
        "image");
  }
  drawn(
      json["shader"]["result"],
      [&](Surface s) {
        draw_shader(s, json["shader"]["time"].n(),
                    [](int x, int y, double time, int, int) {
                      return hq_rgb(x * 10, y * 20, int(time * 30));
                    });
      },
      "shader");
  for (auto &vector : json["moves"].array()) {
    auto at = demo::numbers(vector["body"]), by = demo::numbers(vector["by"]);
    Body body{at[0], at[1], at[2], at[3]};
    near(map.move(body, by[0], by[1]), vector["hit"].n(), "move hit");
    near(body.x, vector["x"].n(), "move x");
    near(body.y, vector["y"].n(), "move y");
  }
  auto found = map.find('@');
  expect(found.size() == json["find"].array().size(), "find count");
  for (std::size_t i = 0; i < found.size(); i++) {
    near(found[i].column, json["find"].at(i)["column"].n(), "find column");
    near(found[i].row, json["find"].at(i)["row"].n(), "find row");
  }
  for (auto &vector : json["follow"].array()) {
    auto at = map.follow(vector["x"].n(), vector["y"].n(),
                         vector["width"].n(), vector["height"].n());
    near(at.first, vector["at"]["x"].n(), "follow x");
    near(at.second, vector["at"]["y"].n(), "follow y");
  }
  for (auto &vector : json["overlaps"].array()) {
    auto a = demo::numbers(vector["a"]), b = demo::numbers(vector["b"]);
    expect(overlaps({a[0], a[1], a[2], a[3]}, {b[0], b[1], b[2], b[3]}) ==
               vector["out"].b(),
           "overlaps");
  }
}

SliderRange range_of(const Json &json) {
  SliderRange o;
  o.min = json["min"].n(o.min);
  o.max = json["max"].n(o.max);
  o.step = json["step"].n(o.step);
  return o;
}
std::vector<Choice> choices_of(const Json &json) {
  std::vector<Choice> out;
  for (auto &item : json.array())
    out.push_back({item["label"].s(), item["hint"].s(""),
                   item["disabled"].b()});
  return out;
}
void forms(const Json &json) {
  for (auto &vector : json["sliderKeys"].array())
    for (auto &out : vector["out"].array()) {
      auto value = slider_key(vector["value"].n(), KeyEvent::of(out.at(0).s()),
                              range_of(vector["range"]));
      expect(value.has_value() == !out.at(1).null(),
             "slider key " + out.at(0).s());
      if (value)
        near(*value, out.at(1).n(), "slider key " + out.at(0).s());
    }
  for (auto &vector : json["sliders"].array()) {
    auto &given = vector["options"];
    Slider o;
    static_cast<SliderRange &>(o) = range_of(given);
    o.value = given["value"].n();
    o.label = given["label"].s("");
    o.focused = given["focused"].b();
    o.disabled = given["disabled"].b();
    drawn(vector["result"], [&](Surface s) { draw_slider(s, o); }, "slider");
    for (auto &at : vector["valueAt"].array())
      near(slider_value_at(at.at(0).n(), int(vector["width"].n()), o),
           at.at(1).n(), "slider value at");
  }
  for (auto &vector : json["choices"].array()) {
    auto items = choices_of(vector["items"]);
    ChoiceOptions o;
    o.multiple = vector["options"]["multiple"].b();
    o.loop = vector["options"]["loop"].b(true);
    ChoiceState state;
    for (auto &step : vector["steps"].array()) {
      const auto what = "choice key " + step["key"].s();
      auto next = choice_key(state, KeyEvent::of(step["key"].s()), items, o);
      expect(next.has_value() == step["handled"].b(), what + " handled");
      if (next)
        state = *next;
      near(state.index, step["index"].n(), what + " index");
      expect(state.chosen == integers(step["chosen"]), what + " chosen");
    }
    for (auto &click : vector["clicks"].array())
      expect(choice_click({0, {0}, ""}, int(click["index"].n()), items, o)
                     .chosen == integers(click["chosen"]),
             "choice click");
  }
  for (auto &vector : json["choiceDraws"].array()) {
    auto &given = vector["options"];
    Choices o;
    o.items = choices_of(given["items"]);
    o.multiple = given["multiple"].b();
    o.focused = given["focused"].b();
    o.state.index = int(given["state"]["index"].n());
    o.state.chosen = integers(given["state"]["chosen"]);
    near(choices_offset(int(vector["result"]["height"].n()), o),
         vector["offset"].n(), "choices offset");
    drawn(vector["result"], [&](Surface s) { draw_choices(s, o); }, "choices");
  }
  for (auto &vector : json["areaRows"].array()) {
    const auto value = vector["value"].s();
    std::vector<std::string> rows;
    for (auto &row : text_area_rows(value, int(vector["width"].n())))
      rows.push_back(value.substr(row.start, row.end - row.start));
    expect(rows == strings(vector["rows"]), "text area rows of \"" + value +
                                                "\" at " +
                                                vector["width"].s());
  }
  for (auto &vector : json["areaEdits"].array()) {
    TextEditState state{vector["value"].s(), vector["before"].s().size()};
    for (auto &step : vector["steps"].array()) {
      const auto what = "text area key " + step["key"].s();
      auto next = edit_text_area(state, KeyEvent::of(step["key"].s()),
                                 int(vector["width"].n()));
      expect(next.has_value() == step["handled"].b(), what + " handled");
      if (next)
        state = *next;
      same(state.value, step["value"].s(), what);
      same(state.value.substr(0, state.cursor), step["before"].s(),
           what + " caret");
    }
  }
  for (auto &vector : json["insert"].array()) {
    auto out = insert_lines({"[]", 1}, vector["text"].s());
    same(out.value, vector["value"].s(), "insert");
    same(out.value.substr(0, out.cursor), vector["before"].s(), "insert caret");
  }
  for (auto &vector : json["areas"].array()) {
    TextArea o;
    o.value = vector["value"].s();
    o.cursor = vector["before"].s().size();
    o.placeholder = vector["placeholder"].s();
    o.focused = vector["focused"].b();
    drawn(
        vector["result"], [&](Surface s) { draw_text_area(s, o); },
        "text area \"" + o.value + "\"");
  }
  for (auto &vector : json["scrollAreas"].array()) {
    auto &given = vector["options"];
    ScrollArea o;
    o.lines = plain_lines(strings(vector["lines"]));
    o.offset = int(given["offset"].n());
    o.stick_to_end = given["stickToEnd"].b();
    o.scrollbar = given["scrollbar"].b(true);
    drawn(
        vector["result"], [&](Surface s) { draw_scroll_area(s, o); },
        "scroll area");
  }
}

/// What the fixture cannot hold: input out to hang or crash a renderer.
void hostile() {
  auto &t = *hq_theme_named("dark");
  for (std::string piece : {"*", "`", "[", "> ", "**a ", "_a", "|", "(", "- "}) {
    std::string source;
    for (int i = 0; i < 4000; i++)
      source += piece;
    markdown_lines(source, 40, t);
    checked++;
  }
  std::string text = "a\xff\xe2\x80 b";
  for (auto key : {"left", "right", "up", "ctrl+w", "backspace", "x"})
    edit_text_area({text, 3}, KeyEvent::of(key), 4);
  expect(fold("\xc3") == "\xc3" && fold("ÀΩЯ") == "àωя", "fold");
  Buffer buffer(20, 5);
  UI ui(buffer.surface(&t));
  Slider slider;
  slider.value = 50;
  ui.slider(slider);
  Choices choices;
  choices.items = {{"One", "", false}, {"Two", "", false}};
  ui.choices(choices);
  ui.markdown("**bold**", {}, cells(1));
  ui.pixels([](PixelCanvas &px) { px.clear(hq_rgb(255, 0, 0)); }, cells(1));
  ui.flush();
  expect(buffer.row(1).rfind("( ) One", 0) == 0 &&
             buffer.row(3).rfind("bold", 0) == 0 &&
             buffer.cell(0, 4).bg == hq_rgb(255, 0, 0),
         "builder");
}
} // namespace

int main(int argc, char **argv) {
  std::ifstream in(argc > 1 ? argv[1] : "../conformance/fixtures/kit.json",
                   std::ios::binary);
  if (!in) {
    std::fprintf(stderr, "cannot open the kit fixture\n");
    return 2;
  }
  try {
    const auto json = Json::parse(
        std::string{std::istreambuf_iterator<char>(in), {}});
    const std::map<std::string, void (*)(const Json &)> sections = {
        {"motion", motion},     {"filter", filter}, {"keymap", keymap},
        {"markdown", markdown}, {"pixels", pixels}, {"forms", forms}};
    for (auto &section : std::get<Json::Object>(json.value)) {
      auto run = sections.find(section.first);
      expect(run != sections.end(), "no test for section " + section.first);
      if (run != sections.end())
        run->second(section.second);
    }
    hostile();
  } catch (const std::exception &e) {
    std::fprintf(stderr, "%s\n", e.what());
    return 1;
  }
  std::printf("kit: %d checks, %d failed\n", checked, failed);
  return failed == 0 ? 0 : 1;
}
