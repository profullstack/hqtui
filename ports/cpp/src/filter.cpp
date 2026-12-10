#include <hqtui/filter.hpp>

namespace hqtui {
namespace {
/// How many bytes the letter starting with `c` takes, within what is left.
std::size_t letter(char lead, std::size_t left) {
  unsigned char c = static_cast<unsigned char>(lead);
  return std::min<std::size_t>(left, c < 0x80   ? 1
                                     : c < 0xe0 ? 2
                                     : c < 0xf0 ? 3
                                                : 4);
}
std::uint32_t decode(std::string_view s) {
  unsigned char c = static_cast<unsigned char>(s[0]);
  std::uint32_t cp = s.size() == 1 ? c : c & (0xffu >> (s.size() + 1));
  for (std::size_t k = 1; k < s.size(); k++)
    cp = cp << 6 | (static_cast<unsigned char>(s[k]) & 63u);
  return cp;
}
/// The lowercase of a letter that takes as many UTF-8 bytes as it does.
std::uint32_t lower(std::uint32_t c) {
  if ((c >= 'A' && c <= 'Z') || (c >= 0xc0 && c <= 0xde && c != 0xd7) ||
      (c >= 0x391 && c <= 0x3a9) || (c >= 0x410 && c <= 0x42f) ||
      (c >= 0xff21 && c <= 0xff3a))
    return c + 32;
  if (c >= 0x400 && c <= 0x40f)
    return c + 80;
  if (c >= 0x531 && c <= 0x556)
    return c + 48;
  if (c == 0x386)
    return 0x3ac;
  if (c >= 0x388 && c <= 0x38a)
    return c + 37;
  if (c == 0x38c)
    return 0x3cc;
  if (c == 0x38e || c == 0x38f)
    return c + 63;
  if (c == 0x178)
    return 0xff;
  // Pairs, capital first: on even numbers in most blocks, odd in two runs.
  if ((c >= 0x139 && c <= 0x147) || (c >= 0x179 && c <= 0x17d))
    return c + (c & 1);
  if ((c >= 0x100 && c <= 0x136 && c != 0x130) || (c >= 0x14a && c <= 0x176) ||
      (c >= 0x460 && c <= 0x480) || (c >= 0x48a && c <= 0x4be) ||
      (c >= 0x4d0 && c <= 0x52e) || (c >= 0x1e00 && c <= 0x1e94) ||
      (c >= 0x1ea0 && c <= 0x1efe))
    return c | 1;
  return c;
}
/// Capitals in the query mean the case matters; without any, it does not.
bool case_matters(std::string_view query) { return fold(query) != query; }
} // namespace

std::string fold(std::string_view s) {
  std::string out(s);
  for (std::size_t i = 0; i < out.size();) {
    auto n = letter(out[i], out.size() - i);
    auto cp = decode(std::string_view(out).substr(i, n)), low = lower(cp);
    // Text cut off mid-letter is not a letter.
    if (low != cp && n == letter(out[i], 4) && (n > 1 || cp < 0x80)) {
      static constexpr unsigned lead[] = {0, 0, 0xc0, 0xe0, 0xf0};
      for (std::size_t k = n; k-- > 1; low >>= 6)
        out[i + k] = char(0x80 | (low & 63));
      out[i] = char(lead[n] | low);
    }
    i += n;
  }
  return out;
}

std::optional<Match> find_match(std::string_view text, std::string_view query) {
  if (query.empty())
    return {};
  auto start = case_matters(query) ? text.find(query) : fold(text).find(query);
  if (start == text.npos)
    return {};
  return Match{start, start + query.size()};
}
SpanLine highlight_matches(std::string_view text, std::string_view query,
                           SpanStyle match, SpanStyle base) {
  SpanLine out;
  auto add = [&](std::size_t from, std::size_t to, SpanStyle style) {
    if (to > from)
      out.push_back({std::string(text.substr(from, to - from)), style});
  };
  SpanStyle marked{match.fg ? match.fg : base.fg, match.bg ? match.bg : base.bg,
                   match.attrs ? match.attrs : base.attrs};
  std::size_t at = 0;
  if (!query.empty()) {
    const std::string haystack =
        case_matters(query) ? std::string(text) : fold(text);
    for (std::size_t found; (found = haystack.find(query, at)) != text.npos;
         at = found + query.size()) {
      add(at, found, base);
      add(found, found + query.size(), marked);
    }
  }
  add(at, text.size(), base);
  return out;
}

namespace {
/// A UTF-16 unit and the byte its letter starts at: scores count the units the
/// reference does, whatever this port stores.
struct Unit {
  char16_t value;
  std::size_t byte;
};
std::vector<Unit> units(std::string_view s) {
  std::vector<Unit> out;
  for (std::size_t i = 0; i < s.size();) {
    auto n = letter(s[i], s.size() - i);
    auto cp = decode(s.substr(i, n));
    if (cp >= 0x10000) {
      out.push_back({char16_t(0xd800 + ((cp - 0x10000) >> 10)), i});
      out.push_back({char16_t(0xdc00 + ((cp - 0x10000) & 0x3ff)), i});
    } else
      out.push_back({char16_t(cp), i});
    i += n;
  }
  return out;
}
/// A unit after which a word starts.
bool boundary(std::string_view text, const Unit &unit) {
  constexpr std::string_view marks = "/\\._:-";
  return space_at(text, unit.byte) ||
         (unit.value < 128 && marks.find(char(unit.value)) != marks.npos);
}
} // namespace
std::optional<FuzzyMatch> fuzzy_match(std::string_view text,
                                      std::string_view query) {
  std::vector<char16_t> q;
  const std::string folded_query = fold(query), folded = fold(text);
  for (auto &unit : units(folded_query))
    if (!space_at(folded_query, unit.byte))
      q.push_back(unit.value);
  if (q.empty())
    return FuzzyMatch{};
  const auto t = units(folded), original = units(text);
  auto find = [&t](char16_t value, std::size_t from) {
    while (from < t.size() && t[from].value != value)
      from++;
    return from;
  };
  // Every place the first letter appears is a possible start, and the best
  // match often is not the first: "main" in "src/mail/main.ts".
  std::optional<FuzzyMatch> best;
  for (auto start = find(q[0], 0); start < t.size();
       start = find(q[0], start + 1)) {
    std::vector<std::size_t> at{start};
    while (at.size() < q.size()) {
      auto next = find(q[at.size()], at.back() + 1);
      if (next >= t.size())
        break;
      at.push_back(next);
    }
    // A later start has fewer letters left to find, so it cannot succeed
    // either.
    if (at.size() < q.size())
      break;
    FuzzyMatch match;
    for (std::size_t i = 0; i < at.size(); i++) {
      auto index = at[i];
      if (i > 0 && at[i - 1] + 1 == index)
        match.score += 8;
      if (index == 0 || boundary(text, original[index - 1]) ||
          (original[index].value != t[index].value &&
           original[index - 1].value == t[index - 1].value))
        match.score += 6;
      match.score++;
      if (match.indices.empty() || match.indices.back() != t[index].byte)
        match.indices.push_back(t[index].byte);
    }
    match.score -= int((at.back() - at[0]) / 4 + t.size() / 32);
    if (!best || match.score > best->score)
      best = std::move(match);
  }
  return best;
}

bool LineFilter::update(const std::vector<std::string> &lines,
                        std::string_view query, std::size_t budget) {
  if (query != query_ || lines.size() < scanned_) {
    const bool narrowing = !query_.empty() &&
                           query.substr(0, query_.size()) == query_ &&
                           lines.size() >= scanned_ &&
                           case_matters(query) == case_matters(query_);
    query_ = query;
    if (narrowing)
      // One more letter can only remove lines, so only the ones that matched
      // need reading again: this is what makes typing feel instant.
      found_.erase(std::remove_if(found_.begin(), found_.end(),
                                  [&](std::size_t i) {
                                    return !find_match(lines[i], query);
                                  }),
                   found_.end());
    else {
      found_.clear();
      scanned_ = 0;
    }
  }
  total_ = lines.size();
  if (query.empty())
    return true;
  auto end =
      scanned_ + std::min(total_ - scanned_, std::max<std::size_t>(1, budget));
  for (; scanned_ < end; scanned_++)
    if (find_match(lines[scanned_], query))
      found_.push_back(scanned_);
  return done();
}
} // namespace hqtui
