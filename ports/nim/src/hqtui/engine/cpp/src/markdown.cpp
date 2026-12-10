#include <algorithm>
#include <hqtui/markdown.hpp>
#include <hqtui/widgets.hpp>

namespace hqtui {
namespace {
using Text = std::string_view;
constexpr auto npos = Text::npos;
/// How far emphasis and quotes may nest. A document is a few deep; one that is
/// thousands deep is out to overflow the stack, and is shown as it is.
constexpr int DEEPEST = 32;

bool starts(Text s, Text prefix) { return s.substr(0, prefix.size()) == prefix; }
/// A letter, digit or underscore: what regular expressions call \w.
bool word_at(Text s, std::size_t at) {
  if (at >= s.size())
    return false;
  char c = s[at];
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
         (c >= '0' && c <= '9') || c == '_';
}
/// Past any white space.
std::size_t skip(Text s, std::size_t at = 0) {
  while (auto n = space_at(s, at))
    at += n;
  return at;
}
/// Columns of indent, in characters.
std::size_t indent_of(Text s) {
  std::size_t count = 0;
  for (std::size_t at = 0; auto n = space_at(s, at); at += n)
    count++;
  return count;
}

SpanStyle styled(SpanStyle base, SpanStyle extra) {
  return {extra.fg ? extra.fg : base.fg, extra.bg ? extra.bg : base.bg,
          std::uint16_t(base.attrs | extra.attrs)};
}

/// Where an emphasis mark closes: after a letter, and not inside a longer mark.
std::size_t closing(Text text, std::size_t from, Text mark) {
  for (auto at = text.find(mark, from); at != npos;
       at = text.find(mark, at + 1)) {
    if (at == from || space_before(text, at) || text[at - 1] == '\\')
      continue;
    if (mark.size() == 1) {
      if (at + 1 < text.size() && text[at + 1] == mark[0]) {
        at++;
        continue;
      }
      if (text[at - 1] == mark[0])
        continue;
    }
    if (mark[0] == '_' && word_at(text, at + mark.size()))
      continue;
    return at;
  }
  return npos;
}

struct Link {
  Text label, address;
  std::size_t length;
};
/// [label](address "title"), or the same behind a "!".
std::optional<Link> link_at(Text s) {
  std::size_t at = !s.empty() && s[0] == '!' ? 1 : 0;
  if (at >= s.size() || s[at] != '[')
    return {};
  auto close = s.find(']', ++at);
  if (close == npos || close + 1 >= s.size() || s[close + 1] != '(')
    return {};
  Link out;
  out.label = s.substr(at, close - at);
  auto plain = [&](std::size_t i) {
    while (i < s.size() && s[i] != '(' && s[i] != ')' && !space_at(s, i))
      i++;
    return i;
  };
  const auto from = close + 2;
  at = plain(from);
  // One level of parentheses inside, as in a Wikipedia address.
  while (at < s.size() && s[at] == '(') {
    auto end = plain(at + 1);
    if (end >= s.size() || s[end] != ')')
      return {};
    at = plain(end + 1);
  }
  out.address = s.substr(from, at - from);
  if (auto title = skip(s, at); title > at && title < s.size() &&
                                s[title] == '"') {
    auto end = s.find('"', title + 1);
    if (end == npos)
      return {};
    at = end + 1;
  }
  if (at >= s.size() || s[at] != ')')
    return {};
  out.length = at + 1;
  return out;
}

void spans(Text text, const hq_theme &t, SpanStyle base, int depth,
           SpanLine &out) {
  std::string plain;
  auto flush = [&] {
    if (!plain.empty())
      out.push_back({plain, base});
    plain.clear();
  };
  for (std::size_t i = 0; i < text.size();) {
    const char ch = text[i];
    const auto rest = text.substr(i);
    if (ch == '\\' && rest.size() > 1) {
      const char next = rest[1];
      if (next > ' ' && next <= '~' &&
          (next == '_' || !word_at(rest, 1))) {
        plain += next;
        i += 2;
        continue;
      }
    }
    if (ch == '`') {
      auto ticks = rest.substr(0, rest.find_first_not_of('`'));
      auto close = text.find(ticks, i + ticks.size());
      if (close != npos) {
        flush();
        out.push_back({std::string(text.substr(i + ticks.size(),
                                               close - i - ticks.size())),
                       styled(base, {t.accent, elevate(t, .08), 0})});
        i = close + ticks.size();
        continue;
      }
    }
    if (ch == '[' || ch == '!')
      if (auto link = link_at(rest); link && depth < DEEPEST) {
        flush();
        auto label = link->label.empty() ? link->address : link->label;
        spans(label, t, styled(base, {t.primary, 0, HQ_UNDERLINE}), depth + 1,
              out);
        // The address has to be readable: a terminal has nowhere to hover.
        if (!link->address.empty() && link->address != label)
          out.push_back({" (" + std::string(link->address) + ")",
                         styled(base, {t.muted, 0, 0})});
        i += link->length;
        continue;
      }
    Text mark;
    for (Text candidate : {"***", "**", "__", "~~", "*", "_"})
      if (starts(rest, candidate)) {
        mark = candidate;
        break;
      }
    if (!mark.empty()) {
      const auto inner = i + mark.size();
      // snake_case is a name, not emphasis: underscores count only at the edge
      // of a word.
      const bool in_word = mark[0] == '_' && i > 0 && word_at(text, i - 1);
      const bool opens = !in_word && inner < text.size() &&
                         !space_at(text, inner) && depth < DEEPEST;
      const auto close = opens ? closing(text, inner, mark) : npos;
      if (close != npos) {
        flush();
        int attrs = mark == "***"                   ? HQ_BOLD | HQ_ITALIC
                    : mark == "**" || mark == "__" ? HQ_BOLD
                    : mark == "~~"                 ? HQ_STRIKE
                                                   : HQ_ITALIC;
        spans(text.substr(inner, close - inner), t,
              styled(base, {0, 0, std::uint16_t(attrs)}), depth + 1, out);
        i = close + mark.size();
        continue;
      }
      plain += mark;
      i = inner;
      continue;
    }
    plain += ch;
    i++;
  }
  flush();
}

/// ``` or ~~~, what it is indented by, and what follows it.
struct Fence {
  Text indent, mark, info;
};
std::optional<Fence> fence_at(Text line) {
  auto at = skip(line);
  if (at >= line.size() || (line[at] != '`' && line[at] != '~'))
    return {};
  auto end = std::min(line.size(), line.find_first_not_of(line[at], at));
  if (end - at < 3 || line.find('`', end) != npos)
    return {};
  return Fence{line.substr(0, at), line.substr(at, end - at),
               trim(line.substr(end))};
}
bool closes(Text line, const Fence &fence) {
  line = trim(line);
  return line.size() >= fence.mark.size() &&
         line.find_first_not_of(fence.mark[0]) == npos;
}
struct Heading {
  int level;
  Text text;
};
std::optional<Heading> heading_at(Text line) {
  auto level = std::min(line.size(), line.find_first_not_of('#'));
  if (level < 1 || level > 6 || !space_at(line, level))
    return {};
  auto text = line.substr(skip(line, level));
  text = text.substr(0, text.find_last_not_of('#') + 1);
  while (auto n = space_before(text, text.size()))
    text.remove_suffix(n);
  return Heading{int(level), text};
}
bool is_rule(Text line) {
  if (indent_of(line) > 3)
    return false;
  auto at = skip(line);
  if (at >= line.size() || Text("-*_").find(line[at]) == npos)
    return false;
  const char mark = line[at];
  int count = 0;
  while (at < line.size()) {
    if (line[at] == mark) {
      count++;
      at++;
    } else if (auto n = space_at(line, at))
      at += n;
    else
      return false;
  }
  return count >= 3;
}
bool is_quote(Text line) {
  auto at = skip(line);
  return at < line.size() && line[at] == '>' && indent_of(line) <= 3;
}
struct Item {
  std::size_t indent;
  Text marker, text;
};
std::optional<Item> item_at(Text line) {
  auto at = skip(line), end = at;
  if (at < line.size() && Text("-*+").find(line[at]) != npos)
    end++;
  else {
    while (end < line.size() && line[end] >= '0' && line[end] <= '9')
      end++;
    if (end == at || end - at > 9 || end >= line.size() ||
        (line[end] != '.' && line[end] != ')'))
      return {};
    end++;
  }
  if (!space_at(line, end))
    return {};
  return Item{indent_of(line), line.substr(at, end - at),
              line.substr(skip(line, end))};
}
/// The line under a table's header: |---|:-:|
bool is_table_rule(Text line) {
  auto at = skip(line);
  if (at < line.size() && line[at] == '|')
    at = skip(line, at + 1);
  for (bool first = true;; first = false) {
    if (!first) {
      if (at >= line.size())
        return true;
      if (line[at] != '|')
        return false;
      at = skip(line, at + 1);
      if (at >= line.size())
        return true;
    }
    if (at < line.size() && line[at] == ':')
      at++;
    auto dashes = at;
    while (at < line.size() && line[at] == '-')
      at++;
    if (at == dashes)
      return false;
    if (at < line.size() && line[at] == ':')
      at++;
    at = skip(line, at);
  }
}
/// Does this line carry on the paragraph above it?
bool continues(Text line) {
  return !trim(line).empty() && !fence_at(line) && !heading_at(line) &&
         !is_rule(line) && !item_at(line) && !is_quote(line);
}

std::vector<std::string> cells_of(Text line) {
  line = trim(line);
  if (!line.empty() && line.front() == '|')
    line.remove_prefix(1);
  if (!line.empty() && line.back() == '|')
    line.remove_suffix(1);
  std::vector<std::string> out;
  std::string cell;
  auto push = [&] {
    out.emplace_back(trim(cell));
    cell.clear();
  };
  for (std::size_t i = 0; i < line.size(); i++) {
    if (line[i] == '\\' && i + 1 < line.size() && line[i + 1] == '|')
      cell += line[++i];
    else if (line[i] == '|')
      push();
    else
      cell += line[i];
  }
  push();
  return out;
}

using Lines = std::vector<SpanLine>;

void trim_blank(Lines &lines) {
  while (!lines.empty() && lines.back().empty())
    lines.pop_back();
  auto first = std::find_if(lines.begin(), lines.end(),
                            [](const SpanLine &line) { return !line.empty(); });
  lines.erase(lines.begin(), first);
}

/// Code keeps its spaces, so it is cut at the edge rather than at words.
std::vector<std::string> hard_wrap(Text text, int max) {
  std::vector<std::string> out(1);
  int columns = 0;
  for (auto &c : clusters(text)) {
    if (!c.width)
      continue;
    if (columns + c.width > max && !out.back().empty()) {
      out.emplace_back();
      columns = 0;
    }
    out.back() += text.substr(c.start, c.length);
    columns += c.width;
  }
  return out;
}

void table_lines(const std::vector<std::vector<std::string>> &rows,
                 const std::vector<int> &aligns, int max, const hq_theme &t,
                 Lines &out) {
  std::size_t columns = 0;
  for (auto &row : rows)
    columns = std::max(columns, row.size());
  std::vector<Lines> cells;
  std::vector<int> widths(columns, 1);
  for (std::size_t r = 0; r < rows.size(); r++) {
    cells.emplace_back(columns);
    for (std::size_t c = 0; c < rows[r].size(); c++) {
      cells[r][c] = markdown_spans(
          rows[r][c], t, r == 0 ? SpanStyle{t.title, 0, HQ_BOLD} : SpanStyle{});
      widths[c] = std::max(widths[c], span_width(cells[r][c]));
    }
  }
  // Too wide: take a column at a time from whichever is widest.
  const int count = int(columns);
  const int room = std::max(count, max - count * 3 - 1);
  int total = 0;
  for (int w : widths)
    total += w;
  for (; total > room; total--) {
    auto widest = std::max_element(widths.begin(), widths.end());
    if (*widest <= 1)
      break;
    --*widest;
  }
  auto edge = [&](Text left, Text middle, Text right) {
    std::string rule(left);
    for (std::size_t c = 0; c < columns; c++) {
      if (c > 0)
        rule += middle;
      for (int i = 0; i < widths[c] + 2; i++)
        rule += "─";
    }
    out.push_back({{rule + std::string(right), {t.border, 0, 0}}});
  };
  const Span bar("│", {t.border, 0, 0});
  edge("┌", "┬", "┐");
  for (std::size_t r = 0; r < cells.size(); r++) {
    std::vector<Lines> wrapped;
    std::size_t height = 1;
    for (std::size_t c = 0; c < columns; c++) {
      wrapped.push_back(wrap_spans(cells[r][c], widths[c]));
      height = std::max(height, wrapped[c].size());
    }
    for (std::size_t y = 0; y < height; y++) {
      SpanLine line{bar};
      for (std::size_t c = 0; c < columns; c++) {
        line.push_back(" ");
        auto fitted =
            fit_spans(y < wrapped[c].size() ? wrapped[c][y] : SpanLine{},
                      widths[c], c < aligns.size() ? aligns[c] : HQ_LEFT);
        line.insert(line.end(), fitted.begin(), fitted.end());
        line.push_back(" ");
        line.push_back(bar);
      }
      out.push_back(std::move(line));
    }
    if (r == 0)
      edge("├", "┼", "┤");
  }
  edge("└", "┴", "┘");
}

std::string repeat(Text s, int count) {
  std::string out;
  for (int i = 0; i < count; i++)
    out += s;
  return out;
}

Lines document(const std::vector<Text> &input, int max, const hq_theme &t,
               int depth) {
  Lines out;
  auto blank = [&] {
    if (!out.empty() && !out.back().empty())
      out.emplace_back();
  };
  // Wrap `line` behind a prefix, the lines after the first under its text.
  auto put = [&](const SpanLine &line, const SpanLine &first = {},
                 const SpanLine &rest = {}) {
    const int indent = std::min(span_width(first), max - 1);
    auto wrapped = wrap_spans(line, std::max(1, max - indent));
    for (std::size_t i = 0; i < wrapped.size(); i++) {
      auto whole = i == 0 ? first : rest;
      whole.insert(whole.end(), wrapped[i].begin(), wrapped[i].end());
      out.push_back(std::move(whole));
    }
  };
  auto next = [&](std::size_t i) { return i < input.size() ? input[i] : Text(); };

  for (std::size_t i = 0; i < input.size(); i++) {
    const auto line = input[i];
    if (trim(line).empty()) {
      blank();
      continue;
    }

    if (auto fence = fence_at(line)) {
      auto language = fence->info.substr(0, 0);
      for (std::size_t end = 0; end <= fence->info.size(); end++)
        if (end == fence->info.size() || space_at(fence->info, end)) {
          language = fence->info.substr(0, end);
          break;
        }
      blank();
      if (!language.empty())
        out.push_back({{std::string(language), {t.muted, 0, 0}}});
      // No closing fence means it has not arrived yet, so the rest is code.
      for (i++; i < input.size() && !closes(input[i], *fence); i++) {
        auto code = input[i];
        if (starts(code, fence->indent))
          code.remove_prefix(fence->indent.size());
        for (auto &part : hard_wrap(code, std::max(1, max - 2)))
          out.push_back(
              {{span_text(fit_spans({Span(" " + part)}, max)),
                {t.foreground, elevate(t, .06), 0}}});
      }
      out.emplace_back();
      continue;
    }

    if (auto heading = heading_at(line)) {
      blank();
      const int level = heading->level;
      put(markdown_spans(heading->text, t,
                         {level == 1   ? t.title
                          : level == 2 ? t.primary
                                       : t.accent,
                          0,
                          std::uint16_t(level == 1 ? HQ_BOLD | HQ_UNDERLINE
                                                   : HQ_BOLD)}));
      out.emplace_back();
      continue;
    }

    if (is_rule(line)) {
      blank();
      out.push_back({{repeat("─", max), {t.border, 0, 0}}});
      out.emplace_back();
      continue;
    }

    if (line.find('|') != npos && is_table_rule(next(i + 1))) {
      std::vector<std::vector<std::string>> rows{cells_of(line)};
      std::vector<int> aligns;
      for (auto &cell : cells_of(next(i + 1))) {
        const bool left = !cell.empty() && cell.front() == ':',
                   right = !cell.empty() && cell.back() == ':';
        aligns.push_back(left && right ? HQ_CENTER
                         : right       ? HQ_RIGHT
                                       : HQ_LEFT);
      }
      for (i += 2; i < input.size() && input[i].find('|') != npos; i++)
        rows.push_back(cells_of(input[i]));
      i--;
      blank();
      table_lines(rows, aligns, max, t, out);
      out.emplace_back();
      continue;
    }

    if (is_quote(line) && depth < DEEPEST) {
      std::vector<Text> quoted;
      for (; i < input.size() && is_quote(input[i]); i++) {
        auto inner = input[i].substr(skip(input[i]) + 1);
        inner.remove_prefix(space_at(inner, 0));
        quoted.push_back(inner);
      }
      i--;
      auto lines = document(quoted, std::max(1, max - 2), t, depth + 1);
      for (auto &inner : lines) {
        SpanLine whole{Span("▌ ", {t.border, 0, 0})};
        for (auto &span : inner) {
          whole.push_back(span);
          if (!span.fg)
            whole.back().fg = t.muted;
        }
        out.push_back(std::move(whole));
      }
      out.emplace_back();
      continue;
    }

    if (auto item = item_at(line)) {
      std::string text(item->text);
      while (i + 1 < input.size() && continues(input[i + 1]))
        (text += ' ') += trim(input[++i]);
      // Nesting by how far it is indented, which is how people write it.
      const int nested = int(std::min<std::size_t>(8, item->indent / 2));
      Text body = text;
      bool task = false, done = false;
      if (body.size() > 3 && body[0] == '[' &&
          Text(" xX").find(body[1]) != npos && body[2] == ']' &&
          space_at(body, 3)) {
        task = true;
        done = body[1] != ' ';
        body = body.substr(skip(body, 3));
      }
      static constexpr const char *bullets[] = {"• ", "◦ ", "▪ "};
      const std::string marker =
          task                             ? (done ? "☑ " : "☐ ")
          : item->marker[0] >= '0' &&
                  item->marker[0] <= '9' ? std::string(item->marker) + " "
                                         : bullets[nested % 3];
      SpanLine first, rest;
      if (nested > 0)
        first = rest = {Span(std::string(std::size_t(nested) * 2, ' '))};
      first.push_back({marker, {done ? t.success : t.accent, 0, 0}});
      rest.push_back(Span(std::string(width(marker), ' ')));
      put(markdown_spans(
              body, t, done ? SpanStyle{t.muted, 0, HQ_STRIKE} : SpanStyle{}),
          first, rest);
      continue;
    }

    std::string text(trim(line));
    while (i + 1 < input.size() && continues(input[i + 1]) &&
           !(input[i + 1].find('|') != npos && is_table_rule(next(i + 2))))
      (text += ' ') += trim(input[++i]);
    put(markdown_spans(text, t));
  }
  trim_blank(out);
  return out;
}
} // namespace

SpanLine markdown_spans(std::string_view text, const hq_theme &t,
                        SpanStyle base) {
  SpanLine out;
  spans(text, t, base, 0, out);
  return out;
}
std::vector<SpanLine> markdown_lines(std::string_view source, int width,
                                     const hq_theme &t) {
  if (width <= 0)
    return {};
  std::string text;
  text.reserve(source.size());
  for (std::size_t i = 0; i < source.size(); i++) {
    if (source[i] == '\r') {
      if (i + 1 >= source.size() || source[i + 1] != '\n')
        text += '\n';
    } else if (source[i] == '\t')
      text += "    ";
    else
      text += source[i];
  }
  std::vector<Text> lines;
  for (std::size_t at = 0;;) {
    auto end = text.find('\n', at);
    lines.push_back(Text(text).substr(at, end == npos ? npos : end - at));
    if (end == npos)
      break;
    at = end + 1;
  }
  return document(lines, width, t, 0);
}
} // namespace hqtui
