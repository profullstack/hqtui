#ifndef HQTUI_FILTER_HPP
#define HQTUI_FILTER_HPP
// Finding things while somebody types: plain matching, fuzzy matching, and a
// filter that spreads a million lines over several frames.
#include <algorithm>
#include <hqtui/richtext.hpp>
#include <optional>

namespace hqtui {
/// Lowercase, without changing how many bytes it takes. A letter whose
/// lowercase is longer or shorter is left as it is.
std::string fold(std::string_view);

/// Byte offsets of the first matched byte, and one past the last.
struct Match {
  std::size_t start, end;
};
/// Where `query` first appears in `text`. A capital in the query makes case
/// matter.
std::optional<Match> find_match(std::string_view text, std::string_view query);
/// `text` as spans, every appearance of `query` styled as `match`.
SpanLine highlight_matches(std::string_view text, std::string_view query,
                           SpanStyle match, SpanStyle base = {});

struct FuzzyMatch {
  int score = 0;
  /// Byte offset of each matched letter.
  std::vector<std::size_t> indices;
};
/// Does `text` contain the letters of `query` in order? Higher scores are
/// better: runs of letters, and letters that start a word, are what people
/// type.
std::optional<FuzzyMatch> fuzzy_match(std::string_view text,
                                      std::string_view query);
/// `items` that match, best first, `text` saying what to look for in each.
/// Equal scores keep the order they came in.
template <class T, class Text>
std::vector<T> fuzzy_filter(const std::vector<T> &items, std::string_view query,
                            Text text) {
  if (trim(query).empty())
    return items;
  std::vector<std::pair<int, const T *>> found;
  for (auto &item : items)
    if (auto match = fuzzy_match(text(item), query))
      found.push_back({match->score, &item});
  std::stable_sort(found.begin(), found.end(), [](auto &a, auto &b) {
    return a.first > b.first;
  });
  std::vector<T> out;
  for (auto &entry : found)
    out.push_back(*entry.second);
  return out;
}
inline std::vector<std::string>
fuzzy_filter(const std::vector<std::string> &items, std::string_view query) {
  return fuzzy_filter(items, query, [](const std::string &s) {
    return std::string_view(s);
  });
}

/// The lines that contain a query, found a slice at a time so a million of
/// them never drops a frame. Call `update` every frame: it goes back over
/// nothing it has already read unless the query changes, and lines may be
/// added at the end.
class LineFilter {
  std::vector<std::size_t> found_;
  std::string query_;
  std::size_t scanned_ = 0, total_ = 0;

public:
  /// Read up to `budget` more lines. Returns true once it has read them all.
  bool update(const std::vector<std::string> &lines, std::string_view query,
              std::size_t budget = 50000);
  bool done() const { return query_.empty() || scanned_ >= total_; }
  /// How many lines match so far. All of them, for an empty query.
  std::size_t count() const { return query_.empty() ? total_ : found_.size(); }
  /// The line number of match `i`.
  std::size_t at(std::size_t i) const {
    return query_.empty() ? i : found_.at(i);
  }
};
} // namespace hqtui
#endif
