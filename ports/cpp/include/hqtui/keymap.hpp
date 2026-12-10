#ifndef HQTUI_KEYMAP_HPP
#define HQTUI_KEYMAP_HPP
// A key press, and named key bindings with scopes and the help text that comes
// free with them.
#include <functional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace hqtui {
/// A key the app read. `key` is "ctrl+s", `name` is "s", and `text` is what it
/// types, if anything.
struct KeyEvent {
  std::string key, name, text;
  bool ctrl = false, alt = false, shift = false;
  /// From a name such as "a", "ctrl+left", "space" or "enter".
  static KeyEvent of(std::string_view key);
};
/// Does this event match a binding like "ctrl+c", "q" or "f10"?
bool match_key(const KeyEvent &, std::string_view binding);

inline constexpr const char *GLOBAL_SCOPE = "global";
struct Binding {
  std::vector<std::string> keys;
  std::string action;
  /// What it does, for the help. Bindings without it are not listed.
  std::string help;
  /// Where it applies.
  std::string scope = GLOBAL_SCOPE;
  /// Skipped, and left out of the help, while this returns false.
  std::function<bool()> when;
};
struct HelpEntry {
  std::string keys, help;
};
/// Named key bindings. Scopes are tried innermost first, so a list can take a
/// key its screen also uses; "global" is always tried last.
class Keymap {
  std::vector<Binding> bindings_;
  std::set<std::string> disabled_;
  std::vector<const Binding *>
  active(const std::vector<std::string> &scopes) const;

public:
  explicit Keymap(std::vector<Binding> bindings)
      : bindings_(std::move(bindings)) {}
  /// The action for a key, or "" when nothing is bound to it.
  std::string match(const KeyEvent &,
                    const std::vector<std::string> &scopes = {}) const;
  /// What the keys do here. A key an inner scope took over is listed once, as
  /// that.
  std::vector<HelpEntry> help(const std::vector<std::string> &scopes = {}) const;
  /// Switch a whole scope off, e.g. every shortcut while a text field has the
  /// keys.
  void set_scope(const std::string &scope, bool enabled);
};
} // namespace hqtui
#endif
