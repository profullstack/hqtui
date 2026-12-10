"""The kit (motion, filtering, keymaps, Markdown, pixels, form controls) against
the reference's vectors, and the mouse wiring the vectors cannot reach."""

from __future__ import annotations

import time
import unittest

import hqtui.widgets as w
from hqtui import (
    EASINGS, Binding, Body, FixedStep, HitRegion, Keymap, KeyEvent, Layout, LineFilter,
    MouseAction, MouseEvent, PixelCanvas, PixelImage, PointerCapture, Rect, Span, Spring,
    TextEditState, Tile, Tilemap, Transition, create_sprite, draw_pixels, draw_sprite,
    find_match, fuzzy_filter, fuzzy_match, highlight_matches, markdown_lines, overlaps,
    render_to_screen, resolve_theme, rgb, span_style, wrap,
)
from hqtui.graphics import draw_shader
from hqtui.input import MouseButton
from hqtui.richtext import span_text, wrap_spans
from hqtui.unicode import cell_text, clusters

from .support import fixture, scene

KIT = fixture("kit")


def key(name: str) -> KeyEvent:
    plain = name.split("+")[-1]
    char = name if len(name) == 1 else " " if name == "space" else None
    return KeyEvent(
        name=plain, key=name, char=char, ctrl=name.startswith("ctrl+"),
        alt=name.startswith("alt+"), shift=name.startswith("shift+"),
    )


class KitTestCase(unittest.TestCase):
    def near(self, got, want, what=None):
        self.assertAlmostEqual(got, want, delta=1e-6, msg=what)

    def assert_cells(self, want, draw, what):
        """``want`` is rows of run-length cells, [count, text, fg, bg, attrs]."""
        buffer, surface = scene(want["width"], want["height"], want["theme"])
        draw(surface)
        for y, row in enumerate(want["rows"]):
            x = 0
            for count, *cell in row:
                for _ in range(count):
                    i = buffer.index(x, y)
                    got = [cell_text(buffer.chars[i]), buffer.fg[i], buffer.bg[i], buffer.attrs[i]]
                    self.assertEqual(got, cell, f"{what}: cell {x},{y}")
                    x += 1


class Motion(KitTestCase):
    def test_easings(self):
        for case in KIT["motion"]["easings"]:
            for t, want in case["at"]:
                self.near(EASINGS[case["name"]](t), want, case["name"])

    def test_springs_and_transitions(self):
        for kind, section in ((Spring, "springs"), (Transition, "transitions")):
            for case in KIT["motion"][section]:
                thing = kind(0, **case["options"])
                for i, step in enumerate(case["steps"]):
                    getattr(thing, step["op"])(step["value"])
                    what = f"{section} {case['options']} step {i}"
                    self.near(thing.value, step["at"], what)
                    self.assertEqual(thing.moving, step["moving"], what)

    def test_fixed_steps(self):
        for case in KIT["motion"]["fixedSteps"]:
            ticks = []
            clock = FixedStep(ticks.append, case["rate"], case["most"])
            for step in case["updates"]:
                self.near(clock.update(step["seconds"]), step["alpha"])
                self.assertEqual(len(ticks), step["ticks"])


class Filter(KitTestCase):
    def test_find(self):
        for case in KIT["filter"]["find"]:
            text, m = case["text"], find_match(case["text"], case["query"])
            got = m and {"before": text[: m.start], "matched": text[m.start : m.end]}
            self.assertEqual(got, case["match"], case)

    def test_highlight(self):
        for case in KIT["filter"]["highlight"]:
            spans = highlight_matches(case["text"], case["query"], Span(bold=True))
            self.assertEqual([[s.text, s.bold] for s in spans], case["spans"], case)

    def test_fuzzy(self):
        for case in KIT["filter"]["fuzzy"]:
            text, m = case["text"], fuzzy_match(case["text"], case["query"])
            got = m and {"score": m.score, "before": [text[:i] for i in m.indices]}
            self.assertEqual(got, case["match"], case)
        for case in KIT["filter"]["fuzzyFilter"]:
            self.assertEqual(fuzzy_filter(case["items"], case["query"]), case["out"], case["query"])

    def test_line_filter(self):
        lines, f = KIT["filter"]["lines"], LineFilter()
        for case in KIT["filter"]["lineFilter"]:
            done = f.update(lines, case["query"], case["budget"])
            ends = (f.at(0), f.at(f.count - 1)) if f.count else (None, None)
            want = (case["done"], case["count"], case["first"], case["last"])
            self.assertEqual((done, f.count, *ends), want, case)


class Keys(KitTestCase):
    def test_keymap(self):
        bindings = [Binding(**b) for b in KIT["keymap"]["bindings"]]
        for case in KIT["keymap"]["cases"]:
            keymap = Keymap(bindings)
            for scope in case["disabled"]:
                keymap.set_scope(scope, False)
            for m in case["matches"]:
                self.assertEqual(keymap.match(key(m["key"]), case["scopes"]), m["action"], case)
            self.assertEqual([h._asdict() for h in keymap.help(case["scopes"])], case["help"])

    def test_a_binding_can_be_conditional(self):
        on = False
        keymap = Keymap([Binding("x", "cut", help="Cut", when=lambda: on)])
        self.assertIsNone(keymap.match(key("x")))
        self.assertEqual(keymap.help(), [])
        on = True
        self.assertEqual(keymap.match(key("x")), "cut")


class Markdown(KitTestCase):
    def test_lines(self):
        for case in KIT["markdown"]:
            lines = markdown_lines(case["source"], case["width"], resolve_theme(case["theme"]))
            got = [
                [[s.text, (st := span_style(s)).fg or 0, st.bg or 0, st.attrs] for s in line]
                for line in lines
            ]
            self.assertEqual(got, case["lines"], (case["width"], case["source"]))

    def test_hostile_input_neither_hangs_nor_overflows_the_stack(self):
        theme = resolve_theme("dark")
        started = time.monotonic()
        for piece in ("*", "_", "~~", "`", "[", "![", "](", "*a ", "**a ", "_a* ", "> ", "- ",
                      "|", "# ", " ", "\\", "[a](", "***a ", "`a``", "a*", "\n> ", "| - "):
            markdown_lines(piece * 4000, 40, theme)
            markdown_lines("x" + piece * 4000 + "x", 40, theme)
        markdown_lines("| " + "x" * 20000 + " | b |\n|---|---|", 40, theme)
        self.assertLess(time.monotonic() - started, 60)


class Rich(unittest.TestCase):
    def test_wrapping_one_span_is_wrapping_its_text(self):
        for text in ("", "hello brave world", "a  b   c ", "日本語日本語", "supercalifragilistic x"):
            for width in (1, 5, 9, 30):
                got = [span_text(line) for line in wrap_spans([Span(text)], width)]
                self.assertEqual(got, wrap(text, width), (text, width))

    def test_clusters_keep_every_character(self):
        text = "a\x07é👩‍👩‍👧🇫🇷🇯🇵👍🏽"
        self.assertEqual(clusters(text), ["a", "\x07", "é", "👩‍👩‍👧", "🇫🇷", "🇯🇵", "👍🏽"])


class Pixels(KitTestCase):
    def setUp(self):
        self.kit = KIT["pixels"]
        self.sprite = create_sprite(self.kit["sprite"]["rows"], self.kit["sprite"]["palette"])

    def map(self):
        tiles = {
            t["char"]: Tile(t["color"], self.sprite if t["sprite"] else None, t["solid"])
            for t in self.kit["map"]["tiles"]
        }
        return Tilemap(self.kit["map"]["rows"], tiles, self.kit["map"]["size"])

    def test_scenes(self):
        for case in self.kit["scenes"]:
            def draw(surface, case=case):
                px = PixelCanvas(surface.width, surface.height * 2)
                ops = {
                    "set": px.set, "add": px.add, "fillRect": px.fill_rect, "line": px.line,
                    "disc": px.disc, "clear": px.clear,
                    "sprite": lambda x, y, flip: draw_sprite(px, self.sprite, x, y, flip == 1),
                    "map": lambda x, y: self.map().draw(px, x, y),
                }
                for op, *args in case["ops"]:
                    ops[op](*args)
                draw_pixels(surface, px)

            self.assert_cells(case["result"], draw, case["name"])

    def test_images(self):
        for case in self.kit["images"]:
            image = PixelImage(
                case["image"]["width"], case["image"]["height"], bytes(case["image"]["data"])
            )

            def draw(surface):
                px = PixelCanvas(surface.width, surface.height * 2)
                px.image(image)
                draw_pixels(surface, px)

            self.assert_cells(case["result"], draw, (case["width"], case["height"]))

    def test_shader(self):
        case = self.kit["shader"]
        self.assert_cells(
            case["result"],
            lambda s: draw_shader(
                s, case["time"], lambda x, y, t, w, h: rgb(x * 10, y * 20, int(t * 30))
            ),
            "shader",
        )

    def test_tilemap(self):
        for case in self.kit["moves"]:
            body = Body(*case["body"])
            self.assertEqual(self.map().move(body, *case["by"]), case["hit"], case)
            self.near(body.x, case["x"], case)
            self.near(body.y, case["y"], case)
        self.assertEqual(
            self.map().find("@"), [(p["column"], p["row"]) for p in self.kit["find"]]
        )
        for case in self.kit["follow"]:
            at = self.map().follow(case["x"], case["y"], case["width"], case["height"])
            self.assertEqual(at._asdict(), case["at"])
        for case in self.kit["overlaps"]:
            self.assertEqual(overlaps(Body(*case["a"]), Body(*case["b"])), case["out"])

    def test_a_runaway_coordinate_is_off_the_canvas(self):
        px = PixelCanvas(4, 4)
        for bad in (float("nan"), float("inf"), -float("inf"), 1e300):
            px.set(bad, 0, 1)
            px.line(0, 0, bad, 1, 1)
            px.disc(bad, 0, 2, 1)
            px.fill_rect(bad, 0, 2, 2, 1)
        self.assertEqual(set(px.data), {0})


def slider_options(raw):
    return w.SliderOptions(**raw)


def choices(items):
    return [w.Choice(**item) for item in items]


class Forms(KitTestCase):
    def setUp(self):
        self.kit = KIT["forms"]

    def test_slider(self):
        for case in self.kit["sliderKeys"]:
            for name, want in case["out"]:
                got = w.slider_key(case["value"], key(name), w.SliderRange(**case["range"]))
                if want is None:
                    self.assertIsNone(got)
                else:
                    self.near(got, want, (case["range"], case["value"], name))
        for case in self.kit["sliders"]:
            options = slider_options(case["options"])
            self.assert_cells(case["result"], lambda s: w.draw_slider(s, options), case["options"])
            for x, want in case["valueAt"]:
                self.near(w.slider_value_at(x, case["width"], options), want, (case["options"], x))

    def test_choices(self):
        for case in self.kit["choices"]:
            items, options = choices(case["items"]), case["options"]
            multiple = options["multiple"]
            state = w.ChoiceState()
            for step in case["steps"]:
                after = w.choice_key(state, key(step["key"]), items, **options)
                self.assertEqual(after is not None, step["handled"], (options, step))
                state = after or state
                self.assertEqual(state.index, step["index"], (options, step))
                self.assertEqual(list(state.chosen), step["chosen"], (options, step))
            for click in case["clicks"]:
                got = w.choice_click(w.ChoiceState(0, (0,)), click["index"], items, multiple)
                self.assertEqual(list(got.chosen), click["chosen"], (options, click))
        for case in self.kit["choiceDraws"]:
            raw = case["options"]
            options = w.ChoicesOptions(
                items=choices(raw["items"]), state=w.ChoiceState(**raw["state"]),
                multiple=raw["multiple"], focused=raw["focused"],
            )
            self.assertEqual(w.choices_offset(case["result"]["height"], options), case["offset"])
            self.assert_cells(case["result"], lambda s: w.draw_choices(s, options), raw)

    def test_text_area(self):
        for case in self.kit["areaRows"]:
            value = case["value"]
            rows = w.text_area_rows(value, case["width"])
            self.assertEqual([value[r.start : r.end] for r in rows], case["rows"], case)
        for case in self.kit["areaEdits"]:
            state = TextEditState(case["value"], len(case["before"]))
            for step in case["steps"]:
                after = w.edit_text_area(state, key(step["key"]), case["width"])
                self.assertEqual(after is not None, step["handled"], step)
                state = after or state
                got = (state.value, state.value[: state.cursor])
                self.assertEqual(got, (step["value"], step["before"]), (case["value"], step))
        for case in self.kit["insert"]:
            out = w.insert_lines(TextEditState("[]", 1), case["text"])
            self.assertEqual((out.value, out.value[: out.cursor]), (case["value"], case["before"]))
        for case in self.kit["areas"]:
            options = w.TextAreaOptions(
                value=case["value"], cursor=len(case["before"]),
                placeholder=case["placeholder"], focused=case["focused"],
            )
            self.assert_cells(case["result"], lambda s: w.draw_text_area(s, options), case["value"])

    def test_scroll_area(self):
        names = {"stickToEnd": "stick_to_end"}
        for case in self.kit["scrollAreas"]:
            options = w.ScrollAreaOptions(
                lines=case["lines"], **{names.get(k, k): v for k, v in case["options"].items()}
            )
            self.assert_cells(
                case["result"], lambda s: w.draw_scroll_area(s, options), case["options"]
            )

    def test_a_caret_at_the_top_does_not_see_the_newline_after_it(self):
        state = TextEditState("\nb", 0)
        self.assertEqual(w.edit_text_area(state, key("left"), 10), state)
        self.assertEqual(w.edit_text_area(state, key("backspace"), 10), state)

    def test_characters_that_cannot_be_drawn_still_count(self):
        self.assertEqual(w.text_area_rows("\x07ab", 2), [(0, 3)])


class Builder(unittest.TestCase):
    """What a user writes, with the mouse on it."""

    def mouse(self, action, x, y=0, button=MouseButton.LEFT):
        return MouseEvent(action=action, button=button, x=x, y=y)

    def test_a_slider_is_set_by_a_drag_that_may_leave_it(self):
        seen = []
        screen = render_to_screen(24, 3, "dark", lambda ui: ui.slider(
            w.SliderOptions(value=10, label="vol"), seen.append))
        self.assertTrue(screen.contains("vol"))
        pointer = PointerCapture()
        for action, x, y in (
            (MouseAction.PRESS, 4, 0), (MouseAction.DRAG, 99, 2), (MouseAction.RELEASE, 99, 2),
            (MouseAction.MOVE, 5, 0),
        ):
            pointer.dispatch(screen.regions, self.mouse(action, x, y))
        self.assertEqual(seen, [0, 100])

    def test_only_the_left_button_on_the_topmost_region_captures(self):
        seen = []
        below = HitRegion(Rect(0, 0, 5, 1), on_drag=lambda x, y, phase: seen.append(phase))
        above = HitRegion(Rect(0, 0, 2, 1), on_click=lambda x, y, b: seen.append("click"))
        pointer = PointerCapture()
        pointer.dispatch([below, above], self.mouse(MouseAction.PRESS, 1))
        pointer.dispatch([below, above], self.mouse(MouseAction.PRESS, 3, button=MouseButton.RIGHT))
        self.assertEqual(seen, ["click"])
        pointer.dispatch([below, above], self.mouse(MouseAction.PRESS, 3))
        self.assertEqual(seen, ["click", "start"])

    def test_a_choice_is_clicked_and_a_disabled_slider_is_not(self):
        seen = []
        items = [w.Choice("one"), w.Choice("two")]
        screen = render_to_screen(
            20, 4, "dark", lambda ui: ui.choices(w.ChoicesOptions(items=items), seen.append))
        PointerCapture().dispatch(screen.regions, self.mouse(MouseAction.PRESS, 2, 1))
        self.assertEqual(list(seen[0].chosen), [1])
        screen = render_to_screen(
            20, 1, "dark", lambda ui: ui.slider(w.SliderOptions(disabled=True), seen.append))
        self.assertEqual(screen.regions, [])

    def test_the_rest_of_them_draw(self):
        def view(ui):
            ui.text_area(w.TextAreaOptions(value="typed"), Layout(size=2))
            ui.markdown("# Title\n\nsome *text*", layout=Layout(size=4))
            ui.scroll_area(w.ScrollAreaOptions(lines=["line one", [Span("styled", bold=True)]]))
            ui.pixels(lambda px: px.set(0, 0, rgb(255, 0, 0)), Layout(size=1))
            ui.shader(lambda x, y, t, w, h: rgb(0, 255, 0), layout=Layout(size=1))
            ui.image(PixelImage(1, 1, bytes((0, 0, 255, 255))), Layout(size=1))

        screen = render_to_screen(30, 16, "dark", view)
        for text in ("typed", "Title", "some text", "line one", "styled", "▀"):
            self.assertTrue(screen.contains(text), text)
        self.assertEqual(screen.cell(0, 14).bg, rgb(0, 255, 0))


if __name__ == "__main__":
    unittest.main()
