#include <algorithm>
#include <hqtui/richtext.hpp>

namespace hqtui {
namespace {
/// The code point at `at` and how many bytes it takes.
std::pair<std::uint32_t, std::size_t> code_point(std::string_view s,
                                                 std::size_t at) {
  unsigned char c = static_cast<unsigned char>(s[at]);
  std::size_t n = c < 0x80 ? 1 : c < 0xe0 ? 2 : c < 0xf0 ? 3 : 4;
  if (n == 1 || at + n > s.size())
    return {c, 1};
  std::uint32_t cp = c & (0xffu >> (n + 1));
  for (std::size_t i = 1; i < n; i++)
    cp = cp << 6 | (static_cast<unsigned char>(s[at + i]) & 63u);
  return {cp, n};
}
bool is_space(std::uint32_t c) {
  return (c >= 9 && c <= 13) || c == 32 || c == 0xa0 || c == 0x1680 ||
         (c >= 0x2000 && c <= 0x200a) || c == 0x2028 || c == 0x2029 ||
         c == 0x202f || c == 0x205f || c == 0x3000 || c == 0xfeff;
}
} // namespace
std::size_t space_at(std::string_view s, std::size_t at) {
  if (at >= s.size())
    return 0;
  auto [cp, n] = code_point(s, at);
  return is_space(cp) ? n : 0;
}
std::size_t space_before(std::string_view s, std::size_t at) {
  if (at == 0 || at > s.size())
    return 0;
  std::size_t from = at - 1;
  while (from > 0 && at - from < 4 &&
         (static_cast<unsigned char>(s[from]) & 0xc0) == 0x80)
    from--;
  return space_at(s, from) == at - from ? at - from : 0;
}
std::string_view trim(std::string_view s) {
  while (auto n = space_at(s, 0))
    s.remove_prefix(n);
  while (auto n = space_before(s, s.size()))
    s.remove_suffix(n);
  return s;
}

std::vector<Cluster> clusters(std::string_view s) {
  std::vector<Cluster> out;
  std::size_t at = 0, offset = 0;
  while (at < s.size()) {
    std::size_t start = 0, bytes = 0;
    int w = 0;
    bool found =
        hq_next_cluster(s.data(), s.size(), &offset, &start, &bytes, &w) != 0;
    std::size_t stop = found ? start : s.size();
    while (at < stop) {
      auto n = std::min(code_point(s, at).second, stop - at);
      out.push_back({at, n, 0});
      at += n;
    }
    if (found) {
      out.push_back({start, bytes, w});
      at = start + bytes;
    }
  }
  return out;
}

int span_width(const SpanLine &line) {
  int w = 0;
  for (auto &span : line)
    w += int(width(span.text));
  return w;
}
std::string span_text(const SpanLine &line) {
  std::string out;
  for (auto &span : line)
    out += span.text;
  return out;
}

SpanLine truncate_spans(const SpanLine &line, int max) {
  if (max <= 0)
    return {};
  if (span_width(line) <= max)
    return line;
  const int limit = max - 1;
  SpanLine out;
  int w = 0;
  SpanStyle last = line[0];
  for (auto &span : line) {
    std::string kept;
    for (auto &c : clusters(span.text)) {
      if (w + c.width > limit)
        break;
      if (c.width)
        kept.append(span.text, c.start, c.length);
      w += c.width;
    }
    if (!kept.empty()) {
      last = span;
      out.push_back({std::move(kept), span});
    }
    if (w >= limit)
      break;
  }
  out.push_back({"…", last});
  return out;
}
std::string truncate(std::string_view s, int max) {
  return span_text(truncate_spans({Span(std::string(s))}, max));
}
SpanLine fit_spans(const SpanLine &line, int width, int align) {
  auto out = truncate_spans(line, width);
  int pad = width - span_width(out);
  if (pad <= 0)
    return out;
  // Padding carries no style of its own, so it picks up the widget's.
  int left = align == HQ_RIGHT ? pad : align == HQ_CENTER ? pad / 2 : 0;
  if (left > 0)
    out.insert(out.begin(), Span(std::string(std::size_t(left), ' ')));
  if (pad > left)
    out.push_back(Span(std::string(std::size_t(pad - left), ' ')));
  return out;
}

/// Join runs that share a style.
static void append(SpanLine &line, std::string_view text,
                   const SpanStyle &style) {
  if (text.empty())
    return;
  if (!line.empty() && static_cast<SpanStyle &>(line.back()) == style)
    line.back().text += text;
  else
    line.push_back({std::string(text), style});
}
static void trim_end(SpanLine &line) {
  while (!line.empty()) {
    auto &last = line.back().text;
    while (auto n = space_before(last, last.size()))
      last.resize(last.size() - n);
    if (!last.empty())
      return;
    line.pop_back();
  }
}
std::vector<SpanLine> wrap_spans(const SpanLine &line, int max) {
  std::vector<SpanLine> lines;
  if (max <= 0)
    return lines;
  SpanLine current;
  int columns = 0;
  auto push = [&](bool trimmed) {
    if (trimmed)
      trim_end(current);
    lines.push_back(std::move(current));
    current.clear();
    columns = 0;
  };
  for (auto &span : line) {
    std::string_view text = span.text;
    for (std::size_t at = 0; at < text.size();) {
      // A run of white space, or of anything else.
      const bool space = space_at(text, at) > 0;
      std::size_t end = at;
      while (end < text.size()) {
        auto n = space_at(text, end);
        if ((n > 0) != space)
          break;
        end += n ? n : code_point(text, end).second;
      }
      auto word = text.substr(at, end - at);
      at = end;
      int w = int(width(word));
      if (columns + w > max && columns > 0) {
        push(true);
        // A break swallows the white space that caused it.
        if (space)
          continue;
      }
      if (w > max) {
        for (auto &c : clusters(word)) {
          if (!c.width)
            continue;
          if (columns + c.width > max)
            push(false);
          append(current, word.substr(c.start, c.length), span);
          columns += c.width;
        }
        continue;
      }
      append(current, word, span);
      columns += w;
    }
  }
  push(true);
  return lines;
}

int draw_spans(Surface s, int x, int y, const SpanLine &line, SpanStyle base) {
  int written = 0;
  for (auto &span : line) {
    hq_text_options o{};
    o.no_ellipsis = 1;
    Style style = Style().attributes(span.attrs ? span.attrs : base.attrs);
    if (Color fg = span.fg ? span.fg : base.fg)
      style = style.foreground(fg);
    if (Color bg = span.bg ? span.bg : base.bg)
      style = style.background(bg);
    o.style = style;
    written += int(s.text(x + written, y, span.text.c_str(), o));
  }
  return written;
}
} // namespace hqtui
