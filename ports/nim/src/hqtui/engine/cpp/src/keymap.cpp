#include <hqtui/filter.hpp>
#include <hqtui/keymap.hpp>

namespace hqtui {
KeyEvent KeyEvent::of(std::string_view key) {
  KeyEvent out;
  out.key = key;
  auto take = [&key](std::string_view prefix) {
    if (key.size() <= prefix.size() || key.substr(0, prefix.size()) != prefix)
      return false;
    key.remove_prefix(prefix.size());
    return true;
  };
  for (;;) {
    if (take("ctrl+"))
      out.ctrl = true;
    else if (take("alt+"))
      out.alt = true;
    else if (take("shift+"))
      out.shift = true;
    else
      break;
  }
  out.name = key;
  if (key == "space")
    out.text = " ";
  else if (!out.ctrl && !out.alt && !out.shift && clusters(key).size() == 1)
    out.text = key;
  return out;
}
bool match_key(const KeyEvent &event, std::string_view binding) {
  auto wanted = fold(trim(binding));
  return fold(event.key) == wanted ||
         (fold(event.name) == wanted && !event.ctrl && !event.alt);
}
std::vector<const Binding *>
Keymap::active(const std::vector<std::string> &scopes) const {
  auto order = scopes;
  if (std::find(order.begin(), order.end(), GLOBAL_SCOPE) == order.end())
    order.push_back(GLOBAL_SCOPE);
  std::vector<const Binding *> out;
  for (auto &scope : order)
    if (!disabled_.count(scope))
      for (auto &binding : bindings_)
        if (binding.scope == scope && (!binding.when || binding.when()))
          out.push_back(&binding);
  return out;
}
std::string Keymap::match(const KeyEvent &event,
                          const std::vector<std::string> &scopes) const {
  for (auto *binding : active(scopes))
    for (auto &key : binding->keys)
      if (match_key(event, key))
        return binding->action;
  return {};
}
std::vector<HelpEntry>
Keymap::help(const std::vector<std::string> &scopes) const {
  std::set<std::string> taken;
  std::vector<HelpEntry> out;
  for (auto *binding : active(scopes)) {
    std::string keys;
    for (auto &key : binding->keys)
      if (taken.insert(key).second)
        keys += (keys.empty() ? "" : "/") + key;
    if (!binding->help.empty() && !keys.empty())
      out.push_back({keys, binding->help});
  }
  return out;
}
void Keymap::set_scope(const std::string &scope, bool enabled) {
  if (enabled)
    disabled_.erase(scope);
  else
    disabled_.insert(scope);
}
} // namespace hqtui
