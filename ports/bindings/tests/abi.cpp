#include "hqtui_bindings.h"
#include <cstring>
#include <iostream>
#include <stdexcept>
#include <string>
static void check_at(bool ok, int line) {
  if (!ok)
    throw std::runtime_error("line " + std::to_string(line) + ": " +
                             hqb_error());
}
#define check(...) check_at((__VA_ARGS__), __LINE__)
int main() {
  try {
    check(hqb_abi_version() == 1);
    check(hqb_create(-1, 20, "dark") == nullptr);
    check(hqb_render(nullptr, "text") == nullptr);
    hqb_destroy(nullptr);
    hqb_close(nullptr);
    auto *s = hqb_create(80, 24, "dark");
    check(s);
    const char *good =
        R"({"type":"panel","title":"ABI","children":[{"type":"text","text":"Unicode → 世界"}]})";
    check(hqb_set(s, good, strlen(good)));
    std::string text = hqb_render(s, "text");
    check(text.find("Unicode") != text.npos);
    check(std::string(hqb_render(s, "diff")).empty());
    for (auto bad :
         {"{", R"({"type":"unknown"})", R"({"type":"col","children":"wrong"})",
          R"({"type":"text","size":-1})",
          R"({"type":"text","color":"invalid"})"}) {
      check(!hqb_set(s, bad, strlen(bad)));
      check(std::string(hqb_render(s, "text")) == text);
    }
    std::string deep = R"({"type":"text","text":"deep"})";
    for (int i = 0; i < 40; i++)
      deep = R"({"type":"col","children":[)" + deep + "]}";
    check(!hqb_set(s, deep.data(), deep.size()));
    check(!hqb_set(s, good, 1048577));
    check(!hqb_resize(s, 501, 200));
    check(hqb_render(s, "unknown") == nullptr);
    check(hqb_demo_frame(s, "missing", "text") == nullptr);
    check(hqb_demo_frame(s, "{", "text") == nullptr);
    check(hqb_demo_frame(s, R"({"screen":"missing"})", "text") == nullptr);
    check(hqb_demo_frame(s, "memory", "text") != nullptr);
    check(std::string(hqb_demo_frame(s, "memory", "text")).find("an invented") !=
          std::string::npos);
    std::string traced = hqb_demo_frame(
        s,
        R"({"screen":"memory","source":"linux /proc","trace":[{"at":1000,"zone":0,"totalKib":8388608,"usedKib":4194304,"apps":[{"name":"soup-kettle","kib":1048576,"processes":2,"resident":1048576}]}]})",
        "text");
    check(traced.find("soup-kettle is the biggest at 1.0 GiB") != traced.npos);
    check(traced.find("invented") == traced.npos);
    // Numbers no machine would report, which must not overflow.
    check(hqb_demo_frame(
              s,
              R"({"screen":"memory","logBack":1e300,"readings":1e300,"trace":[{"at":1e300,"zone":-1e300,"totalKib":1e300,"usedKib":1e300,"apps":[{"name":"","kib":1e300,"processes":1e300,"resident":-1}]},{"at":0,"totalKib":1,"usedKib":-5,"apps":[{"kib":0}]},{"apps":7},8]})",
              "text") != nullptr);
    auto kit = [](const char *name, const char *json) -> std::string {
      const char *out = hqb_kit(name, json, strlen(json));
      return out ? out : "error";
    };
    check(kit("missing", "{}") == "error");
    check(kit("slider_key", "{") == "error");
    check(kit("slider_key", R"({"value":4,"key":"up","step":2})") == "6");
    check(kit("slider_key", R"({"value":4,"key":"z"})") == "null");
    check(kit("fuzzy_filter",
              R"({"items":["docs","src/main.ts","mine"],"query":"main"})") ==
          R"(["src/main.ts"])");
    check(kit("choice_key",
              R"({"items":["a",{"label":"b","disabled":true},"c"],"index":0,"key":"down"})") ==
          R"({"chosen":[2],"index":2,"typed":""})");
    check(kit("text_area_key",
              R"({"value":"日本","cursor":1,"key":"enter"})") ==
          "{\"cursor\":2,\"value\":\"日\\u000a本\"}");
    check(kit("text_area_insert", R"({"value":"ab","text":"c\"\\"})") ==
          R"({"cursor":5,"value":"abc\"\\"})");
    check(kit("markdown_lines", R"({"text":"**hi** you","width":20})") ==
          R"([[{"attrs":1,"text":"hi"},{"text":" you"}]])");
    const char *controls =
        R"({"type":"col","children":[{"type":"slider","value":5,"max":10,"label":"vol"},
        {"type":"choices","items":["One",{"label":"Two","hint":"2nd"}],"chosen":[1]},
        {"type":"textarea","value":"typed","size":1},
        {"type":"markdown","text":"# Title","size":1},
        {"type":"scrollarea","lines":["first",[{"text":"second","color":"primary"}]],"size":2},
        {"type":"pixels","width":2,"colors":[16711680,"#00ff00",null,"primary"]}]})";
    check(hqb_set(s, controls, strlen(controls)));
    std::string drawn = hqb_render(s, "text");
    for (auto part : {"vol ━", "( ) One", "(●) Two  2nd", " typed", "Title",
                      "first", "second", "▀"})
      check(drawn.find(part) != drawn.npos);
    for (auto bad : {R"({"type":"pixels","width":0,"colors":[]})",
                     R"({"type":"pixels","width":1,"colors":[-1]})",
                     R"({"type":"choices","items":["a"],"index":-1})"})
      check(!hqb_set(s, bad, strlen(bad)));
    check(hqb_set(s, good, strlen(good)));
    check(hqb_demo("{}", 2) == -1);
    check(hqb_demo("[1]", 3) == -1);
    check(hqb_poll(s, 0) == nullptr);
    check(!hqb_present(s));
    check(hqb_resize(s, 1, 1));
    check(hqb_render(s, "text") != nullptr);
    hqb_destroy(s);
    for (int i = 0; i < 500; i++) {
      s = hqb_create(40, 12, "light");
      check(s);
      check(hqb_set(s, good, strlen(good)));
      check(hqb_render(s, "ansi"));
      hqb_destroy(s);
    }
    std::cout << "Binding ABI: limits, ownership, Unicode, unchanged frames, "
                 "rejected updates and errors passed\n";
  } catch (const std::exception &e) {
    std::cerr << e.what() << "\n";
    return 1;
  }
}
