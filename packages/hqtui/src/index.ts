/**
 * HQTUI — High Quality Terminal UI for TypeScript.
 *
 *   import { createApp } from "@profullstack/hqtui";
 *
 *   const app = await createApp();
 *   app.render(({ ui }) => {
 *     ui.panel({ title: "Hello" }, panel => panel.text("Hello, terminal."));
 *   });
 *   await app.start();
 *
 * Dark theme, mouse, truecolor, resize handling and terminal restoration are
 * all on by default. https://hqtui.com
 */

export { App, createApp, type AppOptions, type RenderArgs, type RenderFn, type FrameStats } from "./app.ts";
export { Container, GridContainer } from "./ui.ts";
export type {
  RenderContext, ContainerOptions, PanelOptions, GridOptions, CellOptions, HitRegion, HitEvent, ScrollHandlers, DataGridHandlers, MarkdownCopy,
  OpenContextMenu, TabsMenuOptions, ViewNode,
} from "./ui.ts";
export { dispatchHit, PointerCapture, countClicks, DOUBLE_CLICK_MS, tabMenuItems } from "./ui.ts";
export {
  drawContextMenu, contextMenuLayout, contextMenuKey, contextMenuStep, MENU_SEPARATOR,
  type ContextMenuItem, type ContextMenuOptions, type ContextMenuLayout, type ContextMenuKeyResult,
} from "./widgets/context-menu.ts";

// Terminal + capabilities
export {
  Terminal, createTerminal, emergencyRestore,
  type TerminalOptions, type TerminalSize, type Viewport, type Rect as ViewportRect,
} from "./terminal.ts";
export { detectCapabilities, type Capabilities, type ColorDepth, type CapabilityOverrides } from "./capabilities.ts";

// Rendering core
export { FrameBuffer, Attr, type Style, type Attributes } from "./buffer.ts";
export { Encoder, encodeFull, type EncodeResult } from "./diff.ts";
export {
  Surface, createSurface, BORDERS, resolveSides,
  type BorderStyle, type BoxOptions, type Align, type Side, type Sides,
} from "./surface.ts";
export { ansi, stripAnsi, moveTo, setTitle } from "./ansi.ts";
export { clipboardSequence, markdownText } from "./markdown.ts";

// Color
export {
  rgb, hex, ansi256, gradient, gradientSteps, mix, alpha, lighten, darken, grayscale,
  luminance, contrast, to256, to16, from256, DEFAULT_COLOR, type Color,
} from "./color.ts";

// Theme
export {
  themes, themeList, defineTheme, resolveTheme, elevate, heatColor, seriesColor,
  type Theme, type ThemeName,
} from "./theme.ts";

// Layout
export {
  solve, stack, inset, intersect, contains, isEmpty, fixed, percent, flex, auto, fill,
  remaining, minmax, normalizePadding, distribute,
  type Rect, type Size, type Constraint, type Padding, type Justify,
} from "./layout.ts";

// Input
export { InputParser, matchKey, parseKey, type InputEvent, type KeyEvent, type KeyUpEvent, type MouseEvent, type PasteEvent, type FocusEvent } from "./input.ts";

// Text
export { stringWidth, truncate, fit, wrap, graphemes, charWidth } from "./unicode.ts";
export {
  isRich, spanStyle, spanText, spanWidth, toSpanLines,
  truncateSpans, fitSpans, wrapSpans, wrapRich,
  type Span, type SpanLine, type RichText,
} from "./richtext.ts";

// Icons: the OpenIcon pack, on by default
export {
  icon, iconGlyphs, iconMode, setIconMode, useIconPack, currentIconPack, iconPackFrom, iconNames, openIcon,
  type IconMode, type IconGlyphs, type IconPack, type IconOptions,
} from "./icons.ts";
export {
  emoji, emojify, emojiInfo, emojiText, emojiSearch, emojiNames, emojiMode, setEmojiMode, emojiWidth,
  emojiGroups, emojiByGroup,
  openEmoji,
} from "./emoji.ts";
export type { EmojiMode, EmojiInfo, EmojiOptions } from "./emoji.ts";
export { editText, insertText, type TextEditState } from "./text-edit.ts";
export { markdownLines, markdownSpans } from "./markdown-view.ts";
export {
  sliderKey, sliderSnap, sliderValueAt, choiceKey, choiceClick, editTextArea, insertLines, textAreaRows, textAreaWidth,
  type SliderOptions, type SliderRange, type Choice, type ChoiceState, type ChoiceOptions, type ChoicesOptions,
  type TextAreaOptions, type ScrollAreaOptions,
} from "./widgets/forms.ts";

// Finding, moving, and keys
export {
  findMatch, highlightMatches, fuzzyMatch, fuzzyFilter, LineFilter, type Match, type FuzzyMatch,
} from "./filter.ts";
export {
  Spring, Transition, FixedStep, lerp, easings,
  type SpringOptions, type TransitionOptions, type Easing, type EasingName,
} from "./motion.ts";
export { Keymap, GLOBAL_SCOPE, type Binding, type HelpEntry } from "./keymap.ts";
export {
  emojiImage, emojiPng, artProtocol, artSize, queryCellSize, cellSizeFromEnv, kittyImage, itermImage,
} from "./emoji-art.ts";
export type { ArtProtocol, CellSize, EmojiImageOptions } from "./emoji-art.ts";
export {
  imageSupport, createImageStore, drawImage, drawRichText, drawIcon, iconPng, kittyVirtualImage, kittyDeleteImage,
  placeholderCell, passthrough, inTmux, behindMosh, PLACEHOLDER, OPENICON_PNG_BASE,
} from "./images.ts";
export type { ImageSupport, ImageStore, ImageStoreOptions } from "./images.ts";
export { installEmojiFont, emojiFontStatus, removeEmojiFont, terminalSnippets } from "./fonts.ts";
export type { FontStatus, InstallResult } from "./fonts.ts";

// Graphics
export { BrailleCanvas } from "./graphics/braille.ts";
export {
  PixelCanvas, drawPixels, drawShader, createSprite, drawSprite, Tilemap, Hit, overlaps,
  type PixelImage, type Shader, type Sprite, type Tile, type Body,
} from "./graphics/pixels.ts";
export {
  plot, blit, sparkline, bar, gauge, donut, histogram,
  verticalGlyph, horizontalGlyph, shadeGlyph, bestMode,
  plotPoints, domainOf, drawCanvas, projection,
  worldShapes, countryAt, findCountry, countryBounds, degreesAt,
  WORLD_COUNTRIES, WORLD_X, WORLD_Y,
  type Series, type PlotOptions, type FillMode,
  type Point, type MarkType, type ChartSeries, type AxisOptions, type ChartPlotOptions,
  type Domain, type Shape, type Bounds, type CanvasOptions, type Projection,
  type CountryOutline, type WorldShapeOptions,
} from "./graphics/index.ts";

// Widgets (for drawing straight onto a Surface)
export * as widgets from "./widgets/index.ts";

// Headless rendering + testing
export { renderToScreen, renderToText, renderToAnsi, renderToHtml, renderFrames } from "./testing.ts";
export { createTestApp, type TestApp, type TestAppOptions } from "./test-app.ts";
export type { RenderedScreen, RenderOptions, CellSnapshot } from "./testing.ts";
