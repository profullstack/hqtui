#ifndef HQTUI_MARKDOWN_HPP
#define HQTUI_MARKDOWN_HPP
// Markdown, as lines of styled text.
//
// For reading in a terminal rather than for rendering a document: it takes
// what chat models and READMEs write (headings, emphasis, lists, tasks, quotes,
// fenced code, tables, rules, links), and a half-arrived message is as valid as
// a finished one, so a stream can be drawn on every token. HTML is shown as the
// text it is.
#include <hqtui/richtext.hpp>

namespace hqtui {
/// Emphasis and the rest of what happens inside a line.
SpanLine markdown_spans(std::string_view text, const hq_theme &,
                        SpanStyle base = {});
/// A Markdown document as lines `width` columns wide or less.
std::vector<SpanLine> markdown_lines(std::string_view source, int width,
                                     const hq_theme &);
} // namespace hqtui
#endif
