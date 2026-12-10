#ifndef HQTUI_RICHTEXT_HPP
#define HQTUI_RICHTEXT_HPP
// Styled text: more than one color on a line.
//
// A Span is a run of text with its own style, and a line is a list of them.
#include <hqtui.hpp>
#include <vector>

namespace hqtui {
/// One character a cell can hold: where its bytes are, and its columns.
struct Cluster {
  std::size_t start = 0, length = 0;
  int width = 0;
};
/// Every character of a string. Bytes that paint nothing (a control, a stray
/// combining mark) come back as clusters of no width, so the lengths always
/// add up to the string's.
std::vector<Cluster> clusters(std::string_view);
/// Bytes of the white space at `at`, or 0 when there is none there. `before`
/// looks at what ends there instead.
std::size_t space_at(std::string_view, std::size_t at);
std::size_t space_before(std::string_view, std::size_t at);
/// Without the white space at either end.
std::string_view trim(std::string_view);

/// What a run of text looks like. A color of 0 means whatever the widget uses.
struct SpanStyle {
  Color fg = 0, bg = 0;
  std::uint16_t attrs = 0;
  bool operator==(const SpanStyle &o) const {
    return fg == o.fg && bg == o.bg && attrs == o.attrs;
  }
};
struct Span : SpanStyle {
  std::string text;
  Span() = default;
  Span(std::string value, SpanStyle style = {})
      : SpanStyle(style), text(std::move(value)) {}
  Span(const char *value, SpanStyle style = {})
      : SpanStyle(style), text(value) {}
};
using SpanLine = std::vector<Span>;

/// Columns a line takes up.
int span_width(const SpanLine &);
/// Its text, with the styling discarded.
std::string span_text(const SpanLine &);
/// Cut to `max` columns, with an ellipsis in the style of the span it
/// interrupts when something was cut.
SpanLine truncate_spans(const SpanLine &, int max);
std::string truncate(std::string_view, int max);
/// Pad or cut to exactly `width` columns. `align` is HQ_LEFT, _CENTER, _RIGHT.
SpanLine fit_spans(const SpanLine &, int width, int align = HQ_LEFT);
/// Break a line at words into lines of `width` columns, styles kept.
std::vector<SpanLine> wrap_spans(const SpanLine &, int width);
/// Draw a line, `base` filling in what its spans leave open. Returns the
/// columns written.
int draw_spans(Surface, int x, int y, const SpanLine &, SpanStyle base = {});
} // namespace hqtui
#endif
