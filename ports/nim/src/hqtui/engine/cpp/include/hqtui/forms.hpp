#ifndef HQTUI_FORMS_HPP
#define HQTUI_FORMS_HPP
// The controls a form needs beyond a button and a text field: a slider, a
// list of choices, a text area, and anything that scrolls.
//
// Each is a drawing plus a pure function from a key to a new state: the app
// owns the state. A key function returns nothing when the key is not one of
// the control's, so the app can use it.
#include <functional>
#include <hqtui/keymap.hpp>
#include <hqtui/richtext.hpp>
#include <optional>

namespace hqtui {
// -------------------------------------------------------------------- slider

struct SliderRange {
  double min = 0, max = 100, step = 1;
};
struct Slider : SliderRange {
  double value = 0;
  std::string label;
  bool focused = false, disabled = false;
  Color color = 0;
  /// The number at the end. The value itself by default; return "" to hide it.
  std::function<std::string(double)> format;
};
/// The nearest value a slider can rest on.
double slider_snap(double value, const SliderRange &);
/// Arrows by a step, PageUp/PageDown by ten, Home and End to the ends.
std::optional<double> slider_key(double value, const KeyEvent &,
                                 const SliderRange & = {});
/// The value under a column of a slider `width` wide, for clicks and drags.
double slider_value_at(double x, int width, const Slider &);
/// `label ━━━━━●────── 42`
void draw_slider(Surface, const Slider &);

// ------------------------------------------------------------------- choices

struct Choice {
  std::string label;
  /// Shown after the label, muted.
  std::string hint;
  bool disabled = false;
};
struct ChoiceState {
  /// The highlighted choice.
  int index = 0;
  /// What is chosen, in the order it was chosen.
  std::vector<int> chosen;
  /// Letters typed so far to jump to a label.
  std::string typed;
};
struct ChoiceOptions {
  /// Any number of them, rather than exactly one.
  bool multiple = false;
  /// Going past the end comes back at the start.
  bool loop = true;
};
struct Choices : ChoiceOptions {
  std::vector<Choice> items;
  ChoiceState state;
  bool focused = false;
  Color color = 0;
};
/// Apply one key. Radio buttons choose as the arrows move, as they do
/// everywhere; checkboxes wait for Space. Letters jump to the label they
/// start.
std::optional<ChoiceState> choice_key(const ChoiceState &, const KeyEvent &,
                                      const std::vector<Choice> &,
                                      const ChoiceOptions & = {});
/// A click on choice `index`.
ChoiceState choice_click(const ChoiceState &, int index,
                         const std::vector<Choice> &,
                         const ChoiceOptions & = {});
/// Which choice is on the first row, so a click can be turned back into one.
int choices_offset(int height, const Choices &);
/// Radio buttons, or checkboxes when `multiple`.
void draw_choices(Surface, const Choices &);

// ---------------------------------------------------------------------- text

struct TextEditState {
  std::string value;
  /// Caret, as a byte offset.
  std::size_t cursor = 0;
};
/// Apply one key to a one-line field. Readline keys: arrows by character,
/// Ctrl or Alt+arrows by word, Home/Ctrl+A, End/Ctrl+E, Backspace,
/// Delete/Ctrl+D, Ctrl+W (word back), Ctrl+U (to start), Ctrl+K (to end).
std::optional<TextEditState> edit_text(const TextEditState &, const KeyEvent &);
/// Insert text at the caret. Newlines become spaces.
TextEditState insert_text(const TextEditState &, std::string_view);

/// Byte offsets of a row of a text area in its value.
struct AreaRow {
  std::size_t start, end;
};
/// The value as rows of at most `width` columns, broken after spaces.
std::vector<AreaRow> text_area_rows(std::string_view value, int width);
/// Apply one key to a text area `width` columns wide. Everything a text field
/// understands works on the line the caret is on; Enter starts a new one, and
/// up and down move by what is on the screen rather than by what was typed.
std::optional<TextEditState> edit_text_area(const TextEditState &,
                                            const KeyEvent &, int width);
/// Type or paste several lines.
TextEditState insert_lines(const TextEditState &, std::string_view);
struct TextArea {
  std::string value;
  /// Caret, as a byte offset. The end by default.
  std::size_t cursor = std::string::npos;
  std::string placeholder;
  bool focused = false;
  Color color = 0;
};
/// Columns of text in a text area drawn `width` wide, which is what
/// `edit_text_area` wants.
int text_area_width(int width);
void draw_text_area(Surface, const TextArea &);

// --------------------------------------------------------------- scroll area

struct ScrollArea {
  std::vector<SpanLine> lines;
  /// The first line shown, or lines back from the end when `stick_to_end`.
  int offset = 0;
  /// Stay at the newest line as lines are added, the way a chat does.
  bool stick_to_end = false;
  bool scrollbar = true;
  Color color = 0;
};
/// Lines that are already wrapped, and a window onto them.
void draw_scroll_area(Surface, const ScrollArea &);
/// Lines without styling.
std::vector<SpanLine> plain_lines(const std::vector<std::string> &);
} // namespace hqtui
#endif
