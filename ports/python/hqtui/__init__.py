"""HQTUI — High Quality Terminal UI.

    from hqtui import App, Panel

    app = App()
    app.render(lambda f: f.ui.panel(Panel(title="Hello"),
                                    lambda p: p.text("Hello, terminal.")))
    app.start()

Dark theme, mouse, truecolor, resize handling and terminal restoration are all
on by default. https://hqtui.com

This is the Python port of the TypeScript reference implementation. Behaviour is
pinned to it by a shared conformance suite: the same widget arguments produce
the same cells, the same colors and the same escape sequences in both. Where the
two differ, it is called out in the module that differs.
"""

from .app import App, AppOptions, FrameStats, RenderArgs
from .buffer import Attrs, FrameBuffer, Style
from .capabilities import Capabilities, CapabilityOverrides, ColorDepth, detect_capabilities
from .color import Color, DEFAULT_COLOR, Gradient, from_256, rgb
from .diff import EncodeResult, Encoder, encode_full
from .filter import (
    FuzzyMatch, LineFilter, Match, find_match, fuzzy_filter, fuzzy_match, highlight_matches,
)
from .graphics import (
    Body, BrailleCanvas, FillMode, Hit, PixelCanvas, PixelImage, Shader, Sprite, Tile, Tilemap,
    create_sprite, draw_pixels, draw_shader, draw_sprite, overlaps,
)
from .icons import IconGlyphs, icon, icon_glyphs, icon_mode, icon_names, set_icon_mode
from .emoji import (
    EmojiInfo,
    emoji,
    emoji_info,
    emoji_mode,
    emoji_names,
    emoji_search,
    emoji_text,
    emojify,
    set_emoji_mode,
)
from .input import InputParser, KeyEvent, MouseAction, MouseEvent, match_key
from .keymap import Binding, GLOBAL_SCOPE, HelpEntry, Keymap
from .layout import Constraint, Direction, Rect, solve, stack
from .markdown import markdown_lines, markdown_spans
from .motion import EASINGS, FixedStep, Spring, Transition, lerp
from .richtext import (
    RichText, Span, SpanLine, fit_spans, span_style, span_text, span_width, to_span_lines,
    truncate_spans, wrap_rich, wrap_spans,
)
from .surface import BorderStyle, BoxOptions, Surface, TextOptions
from .terminal import Terminal, TerminalOptions, TerminalSize, emergency_restore
from .text_edit import TextEditState, edit_text, insert_text
from .testing import render_to_ansi, render_to_html, render_to_screen, render_to_text
from .theme import THEMES, Theme, define_theme, resolve_theme
from .ui import (
    Cell, Container, Grid, GridSpec, HitRegion, Layout, Panel, PointerCapture, ScrollHandlers,
)
from .unicode import Align, fit, string_width, truncate, wrap

__version__ = "0.2.0"

REFERENCE_VERSION = "0.2.0"
"""The version of the TypeScript reference implementation this port tracks."""

__all__ = [
    "Align", "App", "AppOptions", "Attrs", "BorderStyle", "BoxOptions", "BrailleCanvas",
    "Capabilities", "CapabilityOverrides", "Color", "ColorDepth", "Constraint",
    "DEFAULT_COLOR", "Direction", "EncodeResult", "Encoder", "FillMode",
    "FrameBuffer", "Gradient", "Rect", "Style", "Surface", "THEMES", "Theme",
    "TextOptions", "define_theme", "detect_capabilities", "encode_full", "fit",
    "from_256", "resolve_theme", "solve", "stack", "string_width", "truncate",
    "wrap",
    "Cell", "Container", "FrameStats", "Grid", "GridSpec", "InputParser",
    "KeyEvent", "Layout", "MouseEvent", "MouseAction", "Panel", "RenderArgs",
    "ScrollHandlers", "Terminal", "TerminalOptions", "TerminalSize",
    "emergency_restore", "match_key", "render_to_ansi", "render_to_html",
    "render_to_screen", "render_to_text", "widgets",
    "IconGlyphs", "icon", "icon_glyphs", "icon_mode", "icon_names", "set_icon_mode",
    "EmojiInfo", "emoji", "emoji_info", "emoji_mode", "emoji_names", "emoji_search", "emoji_text",
    "emojify", "set_emoji_mode",
    "Binding", "GLOBAL_SCOPE", "HelpEntry", "Keymap",
    "EASINGS", "FixedStep", "Spring", "Transition", "lerp",
    "FuzzyMatch", "LineFilter", "Match", "find_match", "fuzzy_filter", "fuzzy_match",
    "highlight_matches", "markdown_lines", "markdown_spans",
    "RichText", "Span", "SpanLine", "fit_spans", "span_style", "span_text", "span_width",
    "to_span_lines", "truncate_spans", "wrap_rich", "wrap_spans",
    "TextEditState", "edit_text", "insert_text",
    "Body", "Hit", "HitRegion", "PixelCanvas", "PixelImage", "PointerCapture", "Shader",
    "Sprite", "Tile", "Tilemap", "create_sprite", "draw_pixels", "draw_shader",
    "draw_sprite", "overlaps", "rgb",
]

from . import widgets  # noqa: E402  (re-exported for `hqtui.widgets.*`)
