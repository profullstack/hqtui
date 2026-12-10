import type { Surface, BorderStyle, Align, BoxOptions, Sides } from "./surface.ts";
import type { Style } from "./buffer.ts";
import type { Color } from "./color.ts";
import type { Theme } from "./theme.ts";
import type { Capabilities } from "./capabilities.ts";
import type { KeyEvent } from "./input.ts";
import type { EmojiInfo } from "./emoji.ts";
import {
  type Constraint, type Justify, type Rect, type Padding, type Size, inset, stack, solve, isEmpty,
} from "./layout.ts";
import { stringWidth, wrap } from "./unicode.ts";
import { isRich, toSpanLines, wrapRich, type RichText } from "./richtext.ts";
import { BrailleCanvas } from "./graphics/braille.ts";
import { drawCanvas, type CanvasOptions } from "./graphics/canvas.ts";
import { PixelCanvas, drawPixels, drawShader, type PixelImage, type Shader } from "./graphics/pixels.ts";
import { markdownLines } from "./markdown-view.ts";
import type { CountryOutline } from "./graphics/world.ts";
import * as W from "./widgets/index.ts";
import { MarkdownSummary } from "./markdown.ts";
import { resolveSides } from "./surface.ts";

export type MarkdownCopy = boolean | string | (() => string);

export interface HitRegion {
  rect: Rect;
  /**
   * A press inside the region, in coordinates relative to it. `clicks` is 1
   * for a click and 2 for the second press of a double-click; the app always
   * supplies it, and a test that calls the handler by hand may leave it out.
   */
  onClick?: (x: number, y: number, button: string, clicks?: number) => void;
  onScroll?: (delta: number) => void;
  onHover?: (x: number, y: number) => void;
  /**
   * The left button went down in here and is being dragged. The region keeps
   * the pointer until it is let go, wherever it goes meanwhile, so `x` and `y`
   * (relative to the region) can be negative or past its edges.
   */
  onDrag?: (x: number, y: number, phase: "start" | "move" | "end") => void;
  /**
   * A right-click inside the region, relative to it. A right press goes to the
   * topmost region under the pointer that has one of these, so a menu on a
   * whole pane still opens over a table inside it that only handles left
   * clicks. A region with only this handler is transparent to every other
   * event: a left click falls through it to whatever it covers.
   */
  onContextMenu?: (x: number, y: number) => void;
  /**
   * Registered by a modal overlay. The search for a context menu stops here,
   * so a right-click on a dialog never opens a menu belonging to the screen
   * behind it. The app sets this; widgets do not need to.
   */
  overlay?: boolean;
}

/** What a hit-test needs to know about a mouse event. */
export interface HitEvent {
  action: "press" | "release" | "move" | "drag" | "scroll";
  x: number;
  y: number;
  button: string;
  scroll: number;
  clicks: number;
}

/**
 * Hand a mouse event to the region under it. Later regions are drawn on top,
 * so they are tested first, and the first one that contains the point takes
 * the event whether or not it has a handler for it: a dialog with no click
 * handler still stops the click reaching what it covers. Returns whether any
 * region took it.
 */
export function dispatchHit(regions: readonly HitRegion[], event: HitEvent): boolean {
  const inside = (r: Rect) => event.x >= r.x && event.y >= r.y && event.x < r.x + r.width && event.y < r.y + r.height;
  if (event.action === "press" && event.button === "right") {
    for (let i = regions.length - 1; i >= 0; i--) {
      const hit = regions[i];
      if (!inside(hit.rect)) continue;
      if (hit.onContextMenu) {
        hit.onContextMenu(event.x - hit.rect.x, event.y - hit.rect.y);
        return true;
      }
      if (hit.overlay) break;
    }
  }
  for (let i = regions.length - 1; i >= 0; i--) {
    const hit = regions[i];
    const r = hit.rect;
    if (!inside(r)) continue;
    // A menu-only region is a layer for right-clicks and nothing else.
    if (hit.onContextMenu && !hit.onClick && !hit.onScroll && !hit.onHover && !hit.onDrag && !hit.overlay) continue;
    if (event.action === "scroll") hit.onScroll?.(event.scroll);
    else if (event.action === "press") hit.onClick?.(event.x - r.x, event.y - r.y, event.button, event.clicks);
    else if (event.action === "move") hit.onHover?.(event.x - r.x, event.y - r.y);
    return true;
  }
  return false;
}

/**
 * `dispatchHit`, plus drags: remembers which region the button went down in and
 * sends it every move until the button comes up.
 */
export class PointerCapture {
  private held: HitRegion | null = null;

  dispatch(regions: readonly HitRegion[], event: HitEvent): boolean {
    if (this.held && (event.action === "drag" || event.action === "release")) {
      const { rect, onDrag } = this.held;
      const phase = event.action === "drag" ? "move" : "end";
      if (phase === "end") this.held = null;
      onDrag?.(event.x - rect.x, event.y - rect.y, phase);
      return true;
    }
    if (event.action !== "press") return dispatchHit(regions, event);
    this.held = null;
    const taken = dispatchHit(regions, event);
    if (event.button !== "left") return taken;
    // The region that took the press, by the same rule: the topmost one under
    // it, menus aside.
    for (let i = regions.length - 1; i >= 0; i--) {
      const { rect, onDrag, onClick, onScroll, onHover, onContextMenu, overlay } = regions[i];
      if (event.x < rect.x || event.y < rect.y || event.x >= rect.x + rect.width || event.y >= rect.y + rect.height) continue;
      if (onContextMenu && !onClick && !onScroll && !onHover && !onDrag && !overlay) continue;
      if (onDrag) {
        this.held = regions[i];
        onDrag(event.x - rect.x, event.y - rect.y, "start");
      }
      break;
    }
    return taken;
  }
}

/** How long two presses on the same cell may be apart and still count as one double-click. */
export const DOUBLE_CLICK_MS = 400;

/**
 * How many clicks a press makes, given the press before it: 2 when it lands
 * on the same row, within a cell either way, inside the double-click window.
 * Terminal cells are wide enough that a hand does not slip a whole column
 * between presses, but it does slip a pixel, which is why the row is exact
 * and the column is not.
 */
export function countClicks(
  previous: { at: number; x: number; y: number; button: string; clicks: number } | null,
  press: { at: number; x: number; y: number; button: string },
): number {
  if (!previous) return 1;
  if (previous.button !== press.button || previous.y !== press.y) return 1;
  if (Math.abs(previous.x - press.x) > 1) return 1;
  if (press.at - previous.at > DOUBLE_CLICK_MS) return 1;
  return previous.clicks + 1;
}

export interface FocusRegistration {
  index: number;
  focused: boolean;
}

export interface OverlayOptions {
  /** Give this overlay its own keyboard focus, excluding background controls. */
  modal?: boolean;
  onDismiss?: () => void;
  onKey?: (event: KeyEvent) => void;
}

/** Per-frame services the builder needs from the app. */
export interface RenderContext {
  theme: Theme;
  capabilities: Capabilities;
  width: number;
  height: number;
  /** Frames drawn since start. */
  frame: number;
  /** Milliseconds since the app started. */
  elapsed: number;
  focusIndex: number;
  /**
   * Merge the borders of adjacent panels into shared lines, the way CSS
   * collapses table borders. Off unless the app asks for it, because it
   * changes every layout that has two panels side by side.
   */
  collapseBorders: boolean;
  /**
   * The app was started with `reducedMotion`: widgets that drive their own
   * redraws (the spinner) draw a still frame and ask for nothing more.
   */
  reducedMotion: boolean;
  registerFocus(action?: () => void, consumeKey?: boolean): FocusRegistration;
  /** Opt in to summary copy controls on panels throughout this view. */
  copyMarkdown?: boolean;
  /** Context included in automatic exports, e.g. host, range and source. */
  markdownContext?: string;
  copyText?: (text: string | (() => string)) => void;
  hit(region: HitRegion): void;
  /** Say what a control is, for a test or an agent reading the screen. Absent where nobody asks. */
  describe?(node: ViewNode): void;
  overlay(draw: (root: Surface) => void, options?: OverlayOptions): void;
  invalidate(): void;
  /**
   * Open a context menu at a screen point. The app keeps it open across
   * frames, handles its keys and pointer, and closes it when an item is
   * chosen or it is dismissed. Absent where nothing can be opened (scrollback).
   */
  openContextMenu?(menu: OpenContextMenu): void;
}

/** A control on the screen, as a test or an agent sees it. */
export interface ViewNode {
  role: "button" | "checkbox" | "slider" | "choices" | "textarea" | "textinput" | "select" | "tabs" | "list" | "table";
  label: string;
  /** What it holds. A password reads as "[redacted]". */
  value?: string;
  /** What it offers: tabs, choices, rows on the screen or off it. */
  items?: string[];
  /** Screen cells. */
  rect: Rect;
  /** Its place in the Tab order, when it has one. */
  focus?: number;
  focused?: boolean;
  disabled?: boolean;
}

/** A context menu the app holds open: where, and what is in it. */
export interface OpenContextMenu {
  /** Screen column. */
  x: number;
  /** Screen row. */
  y: number;
  items: W.ContextMenuItem[];
  /** Highlighted item; -1 or absent highlights nothing until the pointer or a key moves it. */
  selected?: number;
}

/** What a right-click on a tab offers. Every default appears only when its callback is given. */
export interface TabsMenuOptions {
  /** Close one tab: "Close tab" in the menu, and a middle-click on the tab. */
  onClose?: (index: number) => void;
  /** "Close all but this tab". Disabled while there is only one tab. */
  onCloseOthers?: (index: number) => void;
  /** "Close all tabs". */
  onCloseAll?: () => void;
  /**
   * Extra items, listed above the close actions with a rule between, e.g.
   * "Reload from disk". A function receives the right-clicked tab's index.
   */
  menu?: W.ContextMenuItem[] | ((index: number) => W.ContextMenuItem[]);
}

/** The menu a right-click on tab `index` opens. Exported for apps that draw their own tabs. */
export function tabMenuItems(index: number, count: number, options: TabsMenuOptions): W.ContextMenuItem[] {
  const extra = typeof options.menu === "function" ? options.menu(index) : options.menu ?? [];
  const close: W.ContextMenuItem[] = [];
  const { onClose, onCloseOthers, onCloseAll } = options;
  if (onClose) close.push({ label: "Close tab", hint: "middle-click", onSelect: () => onClose(index) });
  if (onCloseOthers) {
    close.push({ label: "Close all but this tab", disabled: count < 2, onSelect: () => onCloseOthers(index) });
  }
  if (onCloseAll) close.push({ label: "Close all tabs", onSelect: () => onCloseAll() });
  return extra.length && close.length ? [...extra, W.MENU_SEPARATOR, ...close] : [...extra, ...close];
}

/** Mouse behaviour shared by every scrollable widget. */
export interface DataGridHandlers {
  /** Wheel over the grid. `delta` is -1 up, 1 down. */
  onScroll?: (delta: number) => void;
  /** Click on a body cell: its position in the displayed order, and its column (-1 on the gutter). */
  onSelectCell?: (row: number, column: number) => void;
  /** Double-click on a body cell, after `onSelectCell` for the same press. */
  onActivateCell?: (row: number, column: number) => void;
  /** Click on a column title. */
  onHeaderClick?: (column: number) => void;
  onFocus?: () => void;
}

export interface ScrollHandlers {
  /** Wheel over this widget. `delta` is -1 up, 1 down. */
  onScroll?: (delta: number) => void;
  /** Click on a visible row, counted from the first body row. */
  onSelectRow?: (visibleRow: number) => void;
  /**
   * Double-click on a visible row. Fires after `onSelectRow` for the same
   * press, so a directory is selected and then opened, the way a file manager
   * does it.
   */
  onActivateRow?: (visibleRow: number) => void;
  /** Click anywhere on the widget, including its header. */
  onFocus?: () => void;
  /**
   * The mouse moved over a visible row, counted from the first body row, or
   * over the header (`null`). Pair it with the widget's `hovered` option to
   * light the row up. The widget only hears about the pointer while it is
   * inside; clear the hover from the app's own `mouse` listener when a move
   * arrives that no row claimed.
   */
  onHoverRow?: (visibleRow: number | null) => void;
}

interface Child {
  constraint: Constraint;
  draw: (surface: Surface) => void;
  /**
   * True when this child draws a border of its own. Only bordered siblings
   * collapse into each other: a table pressed against a panel edge should not
   * grow junctions out of its rows.
   */
  bordered?: boolean;
}

export interface ContainerOptions {
  gap?: number;
  /**
   * Where space left over by the children goes. Defaults to "start", which is
   * what every layout did before this existed, and is inert unless the
   * children actually leave slack.
   */
  justify?: Justify;
  padding?: Padding;
  /** Size along the parent's main axis. */
  size?: Size;
  width?: Size;
  height?: Size;
  min?: number;
  max?: number;
  background?: Color;
  /**
   * Treat this container's own edges as panel borders when collapsing.
   *
   * Collapsing merges a seam only where two bordered siblings meet, and a row
   * or column is not itself bordered -- so wrapping a stack of panels in a
   * column, which is the only way to put a stack beside one tall panel, used to
   * make the seam down the middle of the screen the one seam that could never
   * merge. Set this on such a wrapper and its edges join in.
   *
   * It is a declaration rather than something inferred, because the children
   * are built only once the layout has been solved and the seam has to be
   * known before that. True only if every child is a panel filling the
   * container across the seam; otherwise a neighbour's border lands on content.
   */
  bordered?: boolean;
}

export interface PanelOptions extends ContainerOptions {
  /** true exports summary widgets; a string/callback supplies custom Markdown. */
  copyMarkdown?: MarkdownCopy;
  title?: string;
  titleAlign?: Align;
  titleColor?: Color;
  subtitle?: string;
  subtitleColor?: Color;
  footer?: string;
  border?: BorderStyle;
  borderColor?: Color;
  /**
   * Which edges of the panel to draw. Defaults to all four. Use it for chrome
   * that is not a box: a header rule, a sidebar rail, a footer that should not
   * look boxed in.
   */
  sides?: Sides;
  /** Draws the focused border color and joins the Tab order. */
  focusable?: boolean;
  focused?: boolean;
  scroll?: number;
  /**
   * A click anywhere on the panel that no child claimed: the border, the
   * title row, the padding, the empty space below a short list. Coordinates
   * are relative to the panel's outer rect, so `y === 0` is the title row.
   * The usual use is focusing the pane a click landed in.
   */
  onClick?: (x: number, y: number, button: string, clicks: number) => void;
}

export interface GridOptions extends ContainerOptions {
  columns?: Size[] | number;
  rows?: Size[] | number;
}

export interface CellOptions {
  colSpan?: number;
  rowSpan?: number;
}

/**
 * The builder. Every container collects its children first, then solves the
 * layout once and draws — which is why `"1fr"` works without a retained tree.
 */
export class Container {
  private summary?: MarkdownSummary;
  readonly surface: Surface;
  readonly ctx: RenderContext;
  readonly direction: "row" | "column";
  private children: Child[] = [];
  private gap: number;
  private justify: Justify;
  private inner: Surface;

  constructor(
    surface: Surface,
    ctx: RenderContext,
    direction: "row" | "column" = "column",
    options: ContainerOptions = {},
    summary?: MarkdownSummary,
  ) {
    this.summary = summary;
    this.surface = surface;
    this.ctx = ctx;
    this.direction = direction;
    this.gap = options.gap ?? 0;
    this.justify = options.justify ?? "start";
    this.inner = options.padding ? surface.inset(options.padding) : surface;
    if (options.background !== undefined) surface.fill({ bg: options.background });
  }

  get theme(): Theme {
    return this.surface.theme;
  }
  get width(): number {
    return this.inner.width;
  }
  get height(): number {
    return this.inner.height;
  }
  /** Width available to a child laid out along the main axis. */
  private get crossWidth(): number {
    return this.direction === "column" ? this.inner.width : this.inner.height;
  }

  private add(
    draw: (surface: Surface) => void,
    constraint: Constraint = {},
    bordered = false,
  ): this {
    this.children.push({ draw, constraint, bordered });
    return this;
  }

  /**
   * The gap at each seam. Ordinarily one number repeated, but where collapsing
   * is on and two bordered siblings meet with no gap between them, the seam is
   * minus one so their borders land in the same column and merge.
   */
  private seams(): number | number[] {
    if (!this.ctx.collapseBorders || this.gap !== 0 || this.children.length < 2) return this.gap;
    return this.children
      .slice(0, -1)
      .map((child, i) => (child.bordered && this.children[i + 1]?.bordered ? -1 : this.gap));
  }

  /**
   * Constraint for a widget that uses `min` and/or `max` as a *data* domain
   * rather than a layout bound, so the solver never reads them as one.
   *
   * Reading them as layout constraints meant `max: 0` on an empty queue or an
   * unprobed disk deleted the widget outright, and pinning a graph's y-axis
   * with `min: 30` reserved thirty rows and evicted its siblings.
   *
   * Only the keys a widget actually declares are stripped. `gauge`, `meters`
   * and `heatBar` declare neither, so for them these can only ever have meant
   * the layout bound, and taking it away silently broke sizes that worked.
   */
  private sizeOfData(
    o: ContainerOptions | undefined,
    fallback: Size,
    strip: "max" | "min-max",
    intrinsic?: number,
  ): Constraint {
    if (!o) return this.sizeOf(o, fallback, intrinsic);
    const shadowed = strip === "min-max" ? { ...o, min: undefined, max: undefined } : { ...o, max: undefined };
    return this.sizeOf(shadowed, fallback, intrinsic);
  }

  private sizeOf(o: ContainerOptions | undefined, fallback: Size, intrinsic?: number): Constraint {
    const explicit = o?.size ?? (this.direction === "column" ? o?.height : o?.width);
    if (explicit !== undefined) return { size: explicit, min: o?.min, max: o?.max, intrinsic };
    // Intrinsic sizes describe height. Along a row, a widget takes the space it is given.
    const size = this.direction === "row" ? "fill" : fallback;
    return { size, min: o?.min, max: o?.max, intrinsic };
  }

  /** Solve and draw. Called automatically for you by the app and by parents. */
  flush(): void {
    if (this.children.length === 0 || isEmpty(this.inner.rect)) return;
    const rects = stack(
      this.inner.rect,
      this.children.map((c) => c.constraint),
      this.direction,
      this.seams(),
      this.justify,
    );
    this.children.forEach((child, i) => {
      const rect = rects[i];
      if (!rect || isEmpty(rect)) return;
      child.draw(this.inner.region(rect));
    });
    this.children.length = 0;
  }

  // ---------------------------------------------------------------- layout

  /** A horizontal container. Children default to equal shares. */
  row(options: ContainerOptions = {}, build?: (row: Container) => void): this {
    const summary = this.summary?.child();
    return this.add((surface) => {
      const container = new Container(surface, this.ctx, "row", options, summary);
      build?.(container);
      container.flush();
    }, this.sizeOf(options, "fill"), options.bordered ?? false);
  }

  /** A vertical container. */
  column(options: ContainerOptions = {}, build?: (column: Container) => void): this {
    const summary = this.summary?.child();
    return this.add((surface) => {
      const container = new Container(surface, this.ctx, "column", options, summary);
      build?.(container);
      container.flush();
    }, this.sizeOf(options, "fill"), options.bordered ?? false);
  }

  /**
   * A CSS-ish grid. Children are placed in order and may span cells:
   *
   *   ui.grid({ columns: ["2fr", "1fr"], rows: [12, "1fr"] }, g => {
   *     g.panel({ title: "CPU" });
   *     g.panel({ title: "Memory", colSpan: 2 });
   *   });
   */
  grid(options: GridOptions = {}, build?: (grid: GridContainer) => void): this {
    const summary = this.summary?.child();
    return this.add((surface) => {
      const container = new GridContainer(surface, this.ctx, options, summary);
      build?.(container);
      container.flush();
    }, this.sizeOf(options, "fill"), options.bordered ?? false);
  }

  /** A bordered panel. The callback receives its interior as a column. */
  panel(options: PanelOptions = {}, build?: (panel: Container) => void): this {
    const focus = options.focusable ? this.ctx.registerFocus() : undefined;
    const copy = options.copyMarkdown ?? this.ctx.copyMarkdown ?? false;
    const summary = options.copyMarkdown !== false && (copy || this.summary) ? new MarkdownSummary() : undefined;
    if (summary) this.summary?.add(() => summary.body() ? summary.document(options.title, options.subtitle, undefined, options.footer) : "");
    return this.add((surface) => {
      // Registered before the children draw, so a table inside the panel is
      // tested first and the panel only answers for the cells nothing else did.
      if (options.onClick) {
        const onClick = options.onClick;
        this.ctx.hit({ rect: surface.hitRect(), onClick: (x, y, button, clicks = 1) => onClick(x, y, button, clicks) });
      }
      const focused = options.focused ?? focus?.focused ?? false;
      const canCopy = copy !== false && !!this.ctx.copyText && surface.width >= 9
        && (options.border ?? "rounded") !== "none" && resolveSides(options.sides).top;
      const copyWidth = surface.width >= 18 ? 6 : 3;
      const boxOptions: BoxOptions = {
        title: options.title,
        titleAlign: options.titleAlign,
        titleColor: options.titleColor,
        subtitle: options.subtitle,
        subtitleColor: options.subtitleColor,
        titleRightPadding: canCopy ? copyWidth + 2 : 0,
        footer: options.footer,
        border: options.border ?? "rounded",
        ...(options.sides === undefined ? {} : { sides: options.sides }),
        borderColor: options.borderColor ?? (focused ? this.theme.borderFocused : this.theme.border),
        bg: options.background,
        collapse: this.ctx.collapseBorders,
      };
      const interior = surface.box(boxOptions);
      const container = new Container(interior, this.ctx, "column", {
        gap: options.gap,
        padding: options.padding ?? [0, 1],
      }, summary);
      build?.(container);
      container.flush();
      // Tables, logs and raw row widgets do not contribute to this summary.
      // No empty icon on a data-only pane. Custom Markdown can describe it.
      if (canCopy && (copy !== true || summary?.body())) {
        const action = () => this.ctx.copyText?.(() => typeof copy === "function" ? copy()
          : typeof copy === "string" ? copy
          : summary!.document(options.title, options.subtitle, this.ctx.markdownContext, options.footer));
        const copyFocus = this.ctx.registerFocus(action, true);
        const target = surface.sub(surface.width - copyWidth - 2, 0, copyWidth, 1);
        const glyph = this.ctx.capabilities.unicode ? "⧉" : "C";
        W.drawButton(target, { label: copyWidth === 6 ? `${glyph} MD` : glyph, variant: "ghost", focused: copyFocus.focused });
        this.ctx.hit({ rect: target.hitRect(), onClick: (_x, _y, button) => { if (button === "left") action(); } });
      } else if (canCopy) {
        surface.box({ ...boxOptions, titleRightPadding: 0, fill: false });
      }
    }, this.sizeOf(options, "fill"), (options.border ?? "rounded") !== "none");
  }

  /** A panel without a border — a grouping box that costs no rows. */
  box(options: PanelOptions = {}, build?: (box: Container) => void): this {
    return this.panel({ ...options, border: options.border ?? "none" }, build);
  }

  /** Blank space. */
  spacer(size: Size = "fill"): this {
    return this.add(() => {}, { size });
  }

  /** A horizontal rule, optionally labelled. */
  divider(options: W.DividerOptions & ContainerOptions = {}): this {
    return this.add((s) => W.drawDivider(s, options), this.sizeOf(options, "auto", 1));
  }

  // ------------------------------------------------------------------ text

  /**
   * A line, a paragraph, or styled spans:
   *
   *   ui.text("plain");
   *   ui.text([{ text: "ERROR ", fg: theme.danger, bold: true }, { text: reason }]);
   *
   * The intrinsic height is measured the same way for both, so a styled
   * paragraph reserves the rows it will actually occupy once wrapped.
   */
  text(content: RichText, options: W.TextOptions & ContainerOptions = {}): this {
    this.summary?.text(content);
    const lines = isRich(content)
      ? (options.wrap ? wrapRich(content, this.crossWidth) : toSpanLines(content)).length
      : (options.wrap ? wrap(content, this.crossWidth).length : content.split("\n").length);
    return this.add((s) => W.drawText(s, content, options), this.sizeOf(options, "auto", lines));
  }

  /** Muted secondary text. */
  label(content: RichText, options: W.TextOptions & ContainerOptions = {}): this {
    return this.text(content, { fg: this.theme.muted, ...options });
  }

  /** Bold heading in the theme's title color. */
  heading(content: RichText, options: W.TextOptions & ContainerOptions = {}): this {
    return this.text(content, { fg: this.theme.title, bold: true, ...options });
  }

  badge(options: W.BadgeOptions & ContainerOptions): this {
    this.summary?.text(options.text);
    return this.add((s) => W.drawBadge(s, options), this.sizeOf(options, "auto", 1));
  }

  /**
   * A busy indicator that animates on its own. The frame comes from the app
   * clock, and while the spinner is active the container asks for another
   * frame after this one, so the caller never runs a timer. Pass
   * `active: false` when the work is done and the line settles on a tick.
   */
  spinner(options: Omit<W.SpinnerOptions, "elapsed"> & { elapsed?: number } & ContainerOptions): this {
    if (options.label) this.summary?.values([{ label: "Status", value: options.label }]);
    // Under reducedMotion the glyph holds its first frame and the app is not
    // asked to redraw: the line still says "busy", it just does not move.
    const still = this.ctx.reducedMotion;
    if ((options.active ?? true) && !still) this.ctx.invalidate();
    const elapsed = still ? 0 : (options.elapsed ?? this.ctx.elapsed);
    // A terminal without Unicode gets the ASCII set and a plain done mark.
    const unicode = this.ctx.capabilities.unicode;
    const frames = options.frames ?? (unicode ? "dots" : "ascii");
    const doneGlyph = options.doneGlyph ?? (unicode ? "✓" : "*");
    return this.add((s) => W.drawSpinner(s, { ...options, elapsed, frames, doneGlyph }), this.sizeOf(options, "auto", 1));
  }

  /** Aligned label/value pairs. */
  keyValues(rows: W.KeyValueRow[], options: Omit<W.KeyValueOptions, "rows"> & ContainerOptions = {}): this {
    this.summary?.values(rows);
    return this.add((s) => W.drawKeyValues(s, { ...options, rows }), this.sizeOf(options, "auto", rows.length));
  }

  // ------------------------------------------------------------------ data

  /**
   * Mouse handlers turn a widget into its own scroll region: the wheel acts on
   * whatever is under the pointer, rather than on one list per screen.
   */
  table<Row>(options: W.TableOptions<Row> & ContainerOptions & ScrollHandlers): this {
    const intrinsic = options.rows.length + (options.header === false ? 0 : 1);
    return this.add((s) => {
      W.drawTable(s, options);
      this.ctx.describe?.({
        role: "table", label: options.columns.map((c) => c.title ?? c.key).join(", "),
        value: options.selected !== undefined && options.selected >= 0 ? `row ${options.selected} of ${options.rows.length}` : `${options.rows.length} rows`,
        rect: s.hitRect(),
      });
      this.attachScroll(s, options, options.header === false ? 0 : 1);
    }, this.sizeOf(options, "fill", intrinsic));
  }

  /**
   * A data grid (widgets/data-grid.ts): cells that scroll on both axes under
   * a cell cursor. Clicks are reported as cells, in the displayed order, so a
   * sorted or filtered view needs no translating; a header click names the
   * column, which is where a sort toggle goes.
   */
  dataGrid(options: W.DataGridOptions & ContainerOptions & DataGridHandlers): this {
    return this.add((s) => {
      const frame = W.drawDataGrid(s, options);
      const { onScroll, onSelectCell, onActivateCell, onHeaderClick, onFocus } = options;
      if (!onScroll && !onSelectCell && !onActivateCell && !onHeaderClick && !onFocus) return;
      this.ctx.hit({
        rect: s.hitRect(),
        onScroll: onScroll ? (delta) => onScroll(delta) : undefined,
        onClick: (x, y, _button, clicks = 1) => {
          onFocus?.();
          const column = W.dataGridCellAt(frame, x);
          if (y === 0) {
            if (column >= 0) onHeaderClick?.(column);
            return;
          }
          const row = frame.rowOffset + y - 1;
          if (row >= frame.total) return;
          onSelectCell?.(row, column);
          if (clicks >= 2) onActivateCell?.(row, column);
        },
      });
    }, this.sizeOf(options, "fill", (options.order?.length ?? options.rows.length) + 1));
  }

  list(options: W.ListOptions & ContainerOptions & ScrollHandlers): this {
    return this.add((s) => {
      W.drawList(s, options);
      if (this.ctx.describe) {
        const items = options.items.map((item) => (typeof item === "string" ? item : item.label));
        this.ctx.describe({ role: "list", label: "", value: items[options.selected ?? -1], items, rect: s.hitRect() });
      }
      this.attachScroll(s, options);
    }, this.sizeOf(options, "fill", options.items.length));
  }

  /**
   * A scrollbar over state you own, for anything that scrolls and is not a
   * table: a wrapped paragraph, a canvas, a `draw()` of your own.
   *
   * The wheel and a click on the track both arrive as `onScroll`, so the same
   * handler that drives the content drives the bar. A click reports the delta
   * that would land the thumb where you clicked, which makes the bar a way to
   * move rather than a picture of where you are.
   */
  scrollbar(options: W.ScrollbarOptions & ContainerOptions & ScrollHandlers): this {
    const vertical = W.isVertical(options.orientation ?? "right");
    return this.add((s) => {
      W.drawScrollbarWidget(s, options);
      if (!options.onScroll && !options.onFocus) return;
      const track = vertical ? s.height : s.width;
      this.ctx.hit({
        rect: s.hitRect(),
        onScroll: options.onScroll ? (delta) => options.onScroll?.(delta) : undefined,
        onClick: (x, y) => {
          options.onFocus?.();
          const at = W.offsetForPosition(vertical ? y : x, track, options.total, options.viewport);
          options.onScroll?.(at - options.offset);
        },
      });
      // A bar is one cell across its short axis; along its long one it takes
      // whatever it is given.
    }, this.sizeOf(options, vertical ? "fill" : 1, vertical ? undefined : 1));
  }

  tree(options: W.TreeOptions & ContainerOptions & ScrollHandlers): this {
    return this.add((s) => {
      W.drawTree(s, options);
      this.attachScroll(s, options);
    }, this.sizeOf(options, "fill"));
  }

  /** Register the widget's rect so the wheel and clicks reach it. */
  private attachScroll(surface: Surface, handlers: ScrollHandlers, headerRows = 0): void {
    if (
      !handlers.onScroll && !handlers.onSelectRow && !handlers.onActivateRow && !handlers.onFocus && !handlers.onHoverRow
    ) return;
    this.ctx.hit({
      rect: surface.hitRect(),
      onScroll: handlers.onScroll ? (delta) => handlers.onScroll?.(delta) : undefined,
      onHover: handlers.onHoverRow ? (_x, y) => handlers.onHoverRow?.(y >= headerRows ? y - headerRows : null) : undefined,
      onClick: (_x, y, _button, clicks = 1) => {
        handlers.onFocus?.();
        // Row 0 is the header when there is one; clicks there only focus.
        if (y < headerRows) return;
        handlers.onSelectRow?.(y - headerRows);
        if (clicks >= 2) handlers.onActivateRow?.(y - headerRows);
      },
    });
  }

  log(options: W.LogOptions & ContainerOptions & ScrollHandlers): this {
    return this.add((s) => {
      W.drawLog(s, options);
      this.attachScroll(s, options);
    }, this.sizeOf(options, "fill", options.entries.length));
  }

  // --------------------------------------------------------------- metrics

  /** `label ████████░░░ 42%` */
  meter(options: W.MeterOptions & ContainerOptions): this {
    this.summary?.values([{ label: options.label ?? "Value", value: options.text ?? `${Math.round((options.max ? options.value / options.max : options.value) * 100)}%` }]);
    return this.add((s) => W.drawMeter(s, options), this.sizeOfData(options, "auto", "max", 1));
  }

  /** A stack or grid of meters. */
  meters(items: W.MetersOptions["items"], options: Omit<W.MetersOptions, "items"> & ContainerOptions = {}): this {
    this.summary?.values(items.map((item) => ({ label: item.label ?? "Value", value: item.text ?? `${Math.round((item.max ? item.value / item.max : item.value) * 100)}%` })));
    const columns = Math.max(1, options.columns ?? 1);
    const rows = Math.ceil(items.length / columns);
    return this.add((s) => W.drawMeters(s, { ...options, items }), this.sizeOf(options, "auto", rows));
  }

  progress(options: W.ProgressOptions & ContainerOptions): this {
    this.summary?.values([{ label: options.label ?? "Progress", value: options.showCount ? `${options.value}/${options.max ?? 1}` : `${Math.round(options.value / (options.max ?? 1) * 100)}%` }]);
    return this.add((s) => W.drawProgress(s, options), this.sizeOfData(options, "auto", "max", 1));
  }

  /** Braille line/area graph. Fills the space it is given. */
  graph(options: W.GraphOptions & ContainerOptions): this {
    for (const series of options.series ?? [{ values: options.values ?? [] }]) {
      this.summary?.series(series.values, series.label, options.axisFormat);
    }
    return this.add((s) => W.drawGraph(s, options), this.sizeOfData(options, "fill", "min-max"));
  }

  /**
   * A chart of arbitrary (x, y) data, with a domain on both axes.
   *
   * `graph` plots a history buffer, one sample per column. Use this when the
   * data has its own x values: two series of different lengths then line up,
   * and a point lands where its x says it does.
   */
  chart(options: W.ChartOptions & ContainerOptions): this {
    return this.add((s) => W.drawChart(s, options), this.sizeOfData(options, "fill", "min-max"));
  }

  /**
   * Reset a region so an overlay can own it.
   *
   * Anything drawn into a region without clearing it first shows whatever was
   * underneath through the cells it does not touch.
   */
  clear(options: W.ClearOptions & ContainerOptions = {}): this {
    return this.add((s) => W.drawClear(s, options), this.sizeOf(options, "fill"));
  }

  /** Flood a region with one repeated symbol and style. */
  fill(options: W.FillOptions & ContainerOptions = {}): this {
    return this.add((s) => W.drawFill(s, options), this.sizeOf(options, "fill"));
  }

  /**
   * A month as a grid, with per-day styling.
   *
   * Sized to the month it shows: a month spans four, five or six week rows
   * depending on where its first day falls, and reserving five leaves some
   * months a row short and others a blank row long.
   */
  calendar(options: W.CalendarOptions & ContainerOptions): this {
    const height = W.calendarHeight(options);
    return this.add((s) => W.drawCalendar(s, options), this.sizeOf(options, height, height));
  }

  /** A filled area graph — `graph` with `fill` on. */
  areaGraph(options: W.GraphOptions & ContainerOptions): this {
    return this.graph({ fill: true, ...options });
  }

  /** Several series on one set of axes. */
  multiGraph(series: W.GraphOptions["series"], options: Omit<W.GraphOptions, "series"> & ContainerOptions = {}): this {
    return this.graph({ ...options, series });
  }

  sparkline(options: W.SparklineOptions & ContainerOptions): this {
    if (options.text) this.summary?.values([{ label: options.label ?? "Value", value: options.text }]);
    else this.summary?.series(options.values, options.label);
    return this.add((s) => W.drawSparklineWidget(s, options), this.sizeOfData(options, "auto", "min-max", 1));
  }

  histogram(options: W.ColumnsOptions & ContainerOptions): this {
    return this.add((s) => W.drawColumns(s, options), this.sizeOfData(options, "fill", "max"));
  }

  /** A semicircular dial. Wants at least 9x5. */
  gauge(options: W.GaugeOptions & ContainerOptions): this {
    this.summary?.values([{ label: "Gauge", value: options.label ?? `${Math.round(options.value * 100)}%` }]);
    return this.add((s) => W.drawGauge(s, options), this.sizeOf(options, "fill"));
  }

  donut(options: W.DonutOptions & ContainerOptions): this {
    return this.add((s) => W.drawDonut(s, options), this.sizeOf(options, "fill"));
  }

  /** Segmented temperature-style bar. */
  heatBar(options: W.HeatBarOptions & ContainerOptions): this {
    return this.add((s) => W.drawHeatBar(s, options), this.sizeOf(options, "auto", 1));
  }

  // ---------------------------------------------------------------- inputs

  /** A compact copy-as-Markdown button for a status strip or custom pane. */
  copyButton(options: ContainerOptions & { markdown: string | (() => string); label?: string }): this {
    const action = () => this.ctx.copyText?.(options.markdown);
    const focus = this.ctx.registerFocus(action, true);
    const label = options.label ?? (this.ctx.capabilities.unicode ? "⧉ MD" : "C MD");
    return this.add((surface) => {
      W.drawButton(surface, { label, focused: focus.focused, variant: "ghost", disabled: !this.ctx.copyText });
      this.ctx.hit({ rect: surface.hitRect(), onClick: (_x, _y, button) => { if (button === "left") action(); } });
    }, this.sizeOf({ ...options, width: options.width ?? stringWidth(label) + 2 }, "auto", 1));
  }

  /** A button. Pass `onPress` and it joins the Tab order automatically. */
  button(options: W.ButtonOptions & ContainerOptions & { onPress?: () => void }): this {
    const focus = this.ctx.registerFocus(options.onPress);
    return this.add((s) => {
      W.drawButton(s, { ...options, focused: options.focused ?? focus.focused });
      this.ctx.describe?.({ role: "button", label: options.label, rect: s.hitRect(), focus: focus.index, focused: focus.focused, disabled: options.disabled });
      this.ctx.hit({ rect: s.hitRect(), onClick: () => options.onPress?.() });
    }, this.sizeOf(options, "auto", 1));
  }

  /** A row of buttons, sized to their labels. */
  buttons(
    items: (W.ButtonOptions & { onPress?: () => void })[],
    options: ContainerOptions & { align?: Align } = {},
  ): this {
    return this.row({ ...options, size: options.size ?? 1 }, (row) => {
      if (options.align === "right") row.spacer("fill");
      items.forEach((item) => {
        row.button({ ...item, width: stringWidth(item.label) + 2, size: stringWidth(item.label) + 2 });
        row.spacer(2);
      });
      if (options.align !== "right") row.spacer("fill");
    });
  }

  checkbox(options: W.CheckboxOptions & ContainerOptions & { onToggle?: () => void }): this {
    const focus = this.ctx.registerFocus(options.onToggle);
    return this.add((s) => {
      W.drawCheckbox(s, { ...options, focused: options.focused ?? focus.focused });
      this.ctx.describe?.({ role: "checkbox", label: options.label ?? "", value: String(options.checked), rect: s.hitRect(), focus: focus.index, focused: focus.focused });
      this.ctx.hit({ rect: s.hitRect(), onClick: () => options.onToggle?.() });
    }, this.sizeOf(options, "auto", 1));
  }

  /** `label ━━━●─── 42`, set by a click or a drag. Feed keys through `sliderKey`. */
  slider(options: W.SliderOptions & ContainerOptions & { onChange?: (value: number) => void }): this {
    const focus = this.ctx.registerFocus();
    this.summary?.values([{ label: options.label ?? "Value", value: String(options.value) }]);
    return this.add((s) => {
      W.drawSlider(s, { ...options, focused: options.focused ?? focus.focused });
      this.ctx.describe?.({ role: "slider", label: options.label ?? "", value: String(options.value), rect: s.hitRect(), focus: focus.index, focused: focus.focused, disabled: options.disabled });
      const { onChange } = options;
      if (!onChange || options.disabled) return;
      this.ctx.hit({
        rect: s.hitRect(),
        onDrag: (x, _y, phase) => { if (phase !== "end") onChange(W.sliderValueAt(x, s.width, options)); },
      });
    }, this.sizeOfData(options, "auto", "min-max", 1));
  }

  /** Radio buttons, or checkboxes with `multiple`. Feed keys through `choiceKey`. */
  choices(options: W.ChoicesOptions & ContainerOptions & { onChange?: (state: W.ChoiceState) => void }): this {
    const focus = this.ctx.registerFocus();
    return this.add((s) => {
      W.drawChoices(s, { ...options, focused: options.focused ?? focus.focused });
      this.ctx.describe?.({
        role: "choices", label: "", items: options.items.map((item) => item.label),
        value: options.state.chosen.map((i) => options.items[i]?.label ?? "").join(", "),
        rect: s.hitRect(), focus: focus.index, focused: focus.focused,
      });
      const { onChange } = options;
      if (!onChange) return;
      const offset = W.choicesOffset(s.height, options);
      this.ctx.hit({
        rect: s.hitRect(),
        onClick: (_x, y) => onChange(W.choiceClick(options.state, offset + y, options.items, options)),
      });
    }, this.sizeOf(options, "auto", options.items.length));
  }

  /** Several lines of text with a caret. Feed keys through `editTextArea`. */
  textArea(options: W.TextAreaOptions & ContainerOptions): this {
    const focus = this.ctx.registerFocus();
    return this.add(
      (s) => {
        W.drawTextArea(s, { ...options, focused: options.focused ?? focus.focused });
        this.ctx.describe?.({ role: "textarea", label: "", value: options.value, rect: s.hitRect(), focus: focus.index, focused: focus.focused });
      },
      this.sizeOf(options, "fill"),
    );
  }

  /** Markdown, scrolled by `offset` lines, or pinned to its end with `stickToEnd`. */
  markdown(source: string, options: Omit<W.ScrollAreaOptions, "lines"> & ContainerOptions & ScrollHandlers = {}): this {
    this.summary?.add(source);
    return this.add((s) => {
      // A column short of the edge, so a scrollbar never covers the last letter.
      W.drawScrollArea(s, { ...options, lines: markdownLines(source, Math.max(1, s.width - 1), this.theme) });
      this.attachScroll(s, options);
    }, this.sizeOf(options, "fill"));
  }

  /** A window onto lines you have wrapped yourself. */
  scrollArea(options: W.ScrollAreaOptions & ContainerOptions & ScrollHandlers): this {
    return this.add((s) => {
      W.drawScrollArea(s, options);
      this.attachScroll(s, options);
    }, this.sizeOf(options, "fill", options.lines.length));
  }

  select(options: W.SelectOptions & ContainerOptions & { onOpen?: () => void }): this {
    const focus = this.ctx.registerFocus(options.onOpen);
    return this.add((s) => {
      W.drawSelect(s, { ...options, focused: options.focused ?? focus.focused });
      this.ctx.describe?.({ role: "select", label: "", value: options.value, items: options.options, rect: s.hitRect(), focus: focus.index, focused: focus.focused });
      this.ctx.hit({ rect: s.hitRect(), onClick: () => options.onOpen?.() });
    }, this.sizeOf(options, "auto", options.open ? (options.options?.length ?? 0) + 1 : 1));
  }

  textInput(options: W.TextInputOptions & ContainerOptions): this {
    const focus = this.ctx.registerFocus();
    return this.add(
      (s) => {
        W.drawTextInput(s, { ...options, focused: options.focused ?? focus.focused });
        this.ctx.describe?.({
          role: "textinput", label: options.label ?? options.placeholder ?? "", value: options.password ? "[redacted]" : options.value,
          rect: s.hitRect(), focus: focus.index, focused: focus.focused,
        });
      },
      this.sizeOf(options, "auto", 1),
    );
  }

  /**
   * A row of tabs. With `onClose`, `onCloseOthers`, `onCloseAll` or `menu`, a
   * right-click on a tab opens a context menu of those actions, and with
   * `onClose` a middle-click closes the tab outright, the way a browser does.
   */
  tabs(options: W.TabsOptions & ContainerOptions & TabsMenuOptions & { onSelect?: (index: number) => void }): this {
    return this.add((s) => {
      W.drawTabs(s, options);
      this.ctx.describe?.({ role: "tabs", label: "", value: options.tabs[options.active], items: options.tabs, rect: s.hitRect() });
      const hasMenu = !!(options.onClose || options.onCloseOthers || options.onCloseAll || options.menu);
      if (!options.onSelect && !hasMenu) return;
      const r = s.hitRect();
      // drawTabs offsets the row for center/right alignment; match it.
      const total = options.tabs.reduce((a, t) => a + stringWidth(t) + 4, 0);
      let x = options.align === "center" ? Math.max(0, Math.floor((s.width - total) / 2))
        : options.align === "right" ? Math.max(0, s.width - total) : 0;
      options.tabs.forEach((tab, i) => {
        const w = stringWidth(tab) + 4;
        const rect = { x: r.x + x, y: r.y, width: Math.max(0, Math.min(w, r.width - x)), height: 1 };
        x += w;
        if (rect.width <= 0) return;
        this.ctx.hit({
          rect,
          onClick: (_x, _y, button) => {
            if (button === "middle") {
              options.onClose?.(i);
              return;
            }
            options.onSelect?.(i);
          },
          onContextMenu: hasMenu
            ? (cx) => {
              const items = tabMenuItems(i, options.tabs.length, options);
              // Open just under the tab, at the column that was clicked.
              if (items.length) this.ctx.openContextMenu?.({ x: rect.x + cx, y: rect.y + 1, items });
            }
            : undefined,
        });
      });
    }, this.sizeOf(options, "auto", 1));
  }

  /**
   * A column whose right-click opens a context menu, for any content: a pane,
   * a list, a canvas. A tab or another area inside it with a menu of its own
   * takes precedence; left clicks pass straight through to what is inside.
   * `menu` may be a function of the click, relative to the area.
   */
  contextArea(
    options: ContainerOptions & { menu: W.ContextMenuItem[] | ((x: number, y: number) => W.ContextMenuItem[]) },
    build?: (area: Container) => void,
  ): this {
    const summary = this.summary?.child();
    return this.add((surface) => {
      const r = surface.hitRect();
      // Registered before the children, so anything inside with its own menu is on top.
      this.ctx.hit({
        rect: r,
        onContextMenu: (x, y) => {
          const items = typeof options.menu === "function" ? options.menu(x, y) : options.menu;
          if (items.length) this.ctx.openContextMenu?.({ x: r.x + x, y: r.y + y, items });
        },
      });
      const container = new Container(surface, this.ctx, "column", options, summary);
      build?.(container);
      container.flush();
    }, this.sizeOf(options, "fill"), options.bordered ?? false);
  }

  statusBar(options: W.StatusBarOptions & ContainerOptions): this {
    return this.add((s) => {
      const spans = W.drawStatusBar(s, options);
      const origin = s.hitRect();
      for (const span of spans) {
        if (!span.item.onPress || span.width <= 0) continue;
        this.ctx.hit({
          rect: { x: origin.x + span.x, y: origin.y, width: span.width, height: 1 },
          onClick: () => span.item.onPress?.(),
        });
      }
    }, this.sizeOf(options, "auto", 1));
  }

  // -------------------------------------------------------------- overlays

  /** A centred dialog. Tab/arrows move focus; Enter/Space activate; Esc dismisses. */
  modal(options: W.ModalOptions & { copyMarkdown?: MarkdownCopy }, build?: (modal: Container) => void): this {
    this.ctx.overlay((root) => {
      const copy = options.copyMarkdown ?? this.ctx.copyMarkdown ?? false;
      const summary = new MarkdownSummary();
      if (options.message) summary.text(options.message);
      const canCopy = copy !== false && !!this.ctx.copyText && Math.min(options.width ?? 60, root.width - 4) >= 18;
      const buttons = options.buttons?.map((button) => {
        if (!button.onPress) return button;
        const focus = this.ctx.registerFocus(button.onPress);
        return { ...button, focused: button.focused ?? focus.focused };
      });
      const inner = W.drawModal(root, { ...options, buttons, titleRightPadding: canCopy ? 8 : 0 });
      // The whole screen belongs to the dialog while it is up. The backdrop
      // takes every click outside it (and dismisses, if asked to), the dialog
      // takes every click inside it, and only then do the buttons and whatever
      // the caller builds inside claim their own cells on top.
      this.ctx.hit({ rect: root.hitRect(), onClick: () => options.onDismiss?.() });
      const interior = inner.hitRect();
      this.ctx.hit({
        rect: { x: interior.x - 1, y: interior.y - 1, width: interior.width + 2, height: interior.height + 2 },
      });
      if (options.buttons?.length) {
        const rects = W.modalButtonLayout(inner, options.buttons);
        options.buttons.forEach((button, i) => {
          if (!button.onPress) return;
          const rect = rects[i];
          this.ctx.hit({
            rect: { x: interior.x + rect.x, y: interior.y + rect.y, width: rect.width, height: 1 },
            onClick: () => button.onPress?.(),
          });
        });
      }
      if (build) {
        const container = new Container(inner, this.ctx, "column", { padding: [1, 1] }, summary);
        build(container);
        container.flush();
      }
      if (canCopy && (copy !== true || summary.body())) {
        const action = () => this.ctx.copyText?.(() => typeof copy === "function" ? copy()
          : typeof copy === "string" ? copy : summary.document(options.title, undefined, this.ctx.markdownContext));
        const focus = this.ctx.registerFocus(action, true);
        const target = root.region({ x: interior.x + interior.width - 7, y: interior.y - 1, width: 6, height: 1 });
        W.drawButton(target, { label: this.ctx.capabilities.unicode ? "⧉ MD" : "C MD", variant: "ghost", focused: focus.focused });
        this.ctx.hit({ rect: target.hitRect(), onClick: (_x, _y, button) => { if (button === "left") action(); } });
      }
    }, { modal: true, onDismiss: options.onDismiss, onKey: options.onKey });
    return this;
  }

  commandPalette(options: W.CommandPaletteOptions): this {
    this.ctx.overlay((root) => W.drawCommandPalette(root, options));
    return this;
  }

  /**
   * The OpenEmoji picker as a modal popover. Keys go through emojiPickerKey();
   * the mouse picks (click), switches groups (click a tab), scrolls the grid
   * and highlights on hover. Clicking outside, or Escape, closes it.
   */
  emojiPicker(options: W.EmojiPickerOptions & {
    onChange: (state: W.EmojiPickerState) => void;
    onPick: (emoji: EmojiInfo) => void;
    onClose: () => void;
  }): this {
    let layout: W.EmojiPickerLayout | undefined;
    const sizes = () => ({ recent: options.recent, columns: layout?.columns ?? options.columns, rows: layout?.rows ?? options.rows });
    this.ctx.overlay((root) => {
      layout = W.drawEmojiPicker(root, options);
      const at = layout;
      this.ctx.hit({ rect: root.hitRect(), onClick: () => options.onClose() });
      this.ctx.hit({ rect: at.box });
      for (const { rect, tab } of at.tabs) {
        this.ctx.hit({ rect, onClick: () => options.onChange({ ...options.state, tab, query: "", index: 0, offset: 0 }) });
      }
      const items = () => W.emojiPickerItems(options.state, options.recent);
      this.ctx.hit({
        rect: at.grid,
        onClick: (x, y) => {
          const e = items()[W.emojiPickerIndexAt(options.state, at, x, y)];
          if (e) options.onPick(e);
        },
        onHover: (x, y) => {
          const index = W.emojiPickerIndexAt(options.state, at, x, y);
          if (index >= 0 && index < items().length && index !== options.state.index) options.onChange({ ...options.state, index });
        },
        onScroll: (delta) => {
          const lastOffset = Math.max(0, Math.ceil(items().length / at.columns) - at.rows);
          const offset = Math.max(0, Math.min(options.state.offset + delta, lastOffset));
          options.onChange({ ...options.state, offset, index: Math.max(options.state.index, offset * at.columns) });
        },
      });
    }, {
      modal: true,
      onDismiss: options.onClose,
      onKey: (event) => {
        const result = W.emojiPickerKey(options.state, event, sizes());
        if (result.close) options.onClose();
        else if (result.picked) options.onPick(result.picked);
        else options.onChange(result.state);
      },
    });
    return this;
  }

  /**
   * A context menu whose state you own, drawn as a modal overlay: you keep
   * `selected` and whether it is open, the way the emoji picker works. Most
   * apps want `ui.contextArea` or the menu on `ui.tabs` instead, which open
   * one the app keeps for you.
   *
   * Keys: Up/Down move, Enter chooses, Escape closes. The pointer highlights
   * on hover and chooses on click; a click anywhere outside closes it.
   */
  contextMenu(options: W.ContextMenuOptions & {
    /** An item was chosen. Close the menu here; `item.onSelect` is not called for you. */
    onSelect: (index: number, item: W.ContextMenuItem) => void;
    onClose: () => void;
    /** The highlight moved, by key or by hover. */
    onChange?: (selected: number) => void;
  }): this {
    const choose = (index: number) => {
      const item = options.items[index];
      if (item && !item.separator && !item.disabled) options.onSelect(index, item);
    };
    this.ctx.overlay((root) => {
      const layout = W.drawContextMenu(root, options);
      this.ctx.hit({ rect: root.hitRect(), onClick: () => options.onClose() });
      this.ctx.hit({ rect: layout.box });
      for (const { index, rect } of layout.rows) {
        const item = options.items[index];
        if (item.separator || item.disabled) continue;
        this.ctx.hit({
          rect,
          onClick: (_x, _y, button) => { if (button === "left" || button === "right") choose(index); },
          onHover: () => { if (index !== options.selected) options.onChange?.(index); },
        });
      }
    }, {
      modal: true,
      onDismiss: options.onClose,
      onKey: (event) => {
        const result = W.contextMenuKey(options.items, options.selected ?? -1, event);
        if (result.close) options.onClose();
        else if (result.activate !== undefined) choose(result.activate);
        else if (result.selected !== (options.selected ?? -1)) options.onChange?.(result.selected);
      },
    });
    return this;
  }

  tooltip(options: W.TooltipOptions): this {
    this.ctx.overlay((root) => W.drawTooltip(root, options));
    return this;
  }

  // --------------------------------------------------------- escape hatches

  /** Draw straight onto the framebuffer region. Nothing is off limits. */
  draw(fn: (surface: Surface) => void, options: ContainerOptions = {}): this {
    return this.add(fn, this.sizeOf(options, "fill"));
  }

  /**
   * A canvas drawn in your own coordinates rather than in pixels.
   *
   * `canvas` hands you the pixel grid and leaves the unit conversion to you,
   * which means a drawing written for one panel size is wrong in the next.
   * This takes bounds and shapes placed inside them, and y goes up.
   */
  shapes(options: CanvasOptions & ContainerOptions): this {
    return this.add((s) => drawCanvas(s, options), this.sizeOf(options, "fill"));
  }

  /**
   * A world map, and the country under whatever gets clicked.
   *
   * The click is answered by turning the cell back into degrees and testing it
   * against the outlines, so the answer is the country actually under the
   * cursor. Bounding boxes would be cheaper and wrong: Russia's covers most of
   * the northern hemisphere and Chile's covers Argentina.
   */
  worldMap(
    options: W.WorldMapOptions & ContainerOptions & {
      onSelect?: (country: CountryOutline | undefined) => void;
      onHover?: (country: CountryOutline | undefined) => void;
    } = {},
  ): this {
    return this.add((s) => {
      W.drawWorldMap(s, options);
      if (!options.onSelect && !options.onHover) return;
      const at = (x: number, y: number) =>
        W.countryAtCell(x, y, s.width, s.height, options);
      this.ctx.hit({
        rect: s.hitRect(),
        onClick: options.onSelect ? (x, y) => options.onSelect?.(at(x, y)) : undefined,
        onHover: options.onHover ? (x, y) => options.onHover?.(at(x, y)) : undefined,
      });
    }, this.sizeOf(options, "fill"));
  }

  /** Full-color pixels, two to a cell, sized to the region. */
  pixels(fn: (canvas: PixelCanvas) => void, options: ContainerOptions = {}): this {
    return this.add((s) => {
      const canvas = new PixelCanvas(s.width, s.height * 2);
      fn(canvas);
      drawPixels(s, canvas);
    }, this.sizeOf(options, "fill"));
  }

  /**
   * A color for every pixel, from a function of where it is and the seconds
   * since the app started. It keeps asking for frames, unless the app was
   * started with `reducedMotion`; pass `time` to run the clock yourself.
   */
  shader(shader: Shader, options: ContainerOptions & { time?: number } = {}): this {
    const still = this.ctx.reducedMotion;
    if (options.time === undefined && !still) this.ctx.invalidate();
    const time = options.time ?? (still ? 0 : this.ctx.elapsed / 1000);
    return this.add((s) => drawShader(s, time, shader), this.sizeOf(options, "fill"));
  }

  /** A picture, scaled to fit with its shape kept. Works in any truecolor terminal. */
  image(image: PixelImage, options: ContainerOptions = {}): this {
    return this.pixels((canvas) => canvas.image(image), options);
  }

  /** A Braille pixel canvas sized to the region, blitted when you are done. */
  canvas(
    fn: (canvas: BrailleCanvas, surface: Surface) => void,
    options: ContainerOptions & { color?: Color } = {},
  ): this {
    return this.add((surface) => {
      const canvas = new BrailleCanvas(surface.width, surface.height);
      fn(canvas, surface);
      const color = options.color ?? this.theme.accent;
      for (let row = 0; row < canvas.rows; row++) {
        for (let col = 0; col < canvas.cols; col++) {
          const value = canvas.cell(col, row);
          if (value !== 0) surface.char(col, row, value, { fg: color });
        }
      }
    }, this.sizeOf(options, "fill"));
  }

  /**
   * Pick a layout by available width:
   *   ui.responsive({ 120: wide, 80: medium, 0: compact });
   */
  responsive(breakpoints: Record<number, (ui: Container) => void>): this {
    const widths = Object.keys(breakpoints)
      .map(Number)
      .sort((a, b) => b - a);
    const chosen = widths.find((w) => this.width >= w) ?? widths[widths.length - 1];
    breakpoints[chosen]?.(this);
    return this;
  }

  /** Run `build` only when the container is at least this wide. */
  when(condition: boolean, build: (ui: Container) => void): this {
    if (condition) build(this);
    return this;
  }
}

/** Grid placement with spans. Cells are filled row-major. */
export class GridContainer {
  private summary?: MarkdownSummary;
  private surface: Surface;
  private ctx: RenderContext;
  private options: GridOptions;
  private cells: {
    options: PanelOptions & CellOptions;
    draw: (surface: Surface) => void;
    bordered: boolean;
  }[] = [];

  constructor(surface: Surface, ctx: RenderContext, options: GridOptions, summary?: MarkdownSummary) {
    this.summary = summary;
    this.surface = options.padding ? surface.inset(options.padding) : surface;
    this.ctx = ctx;
    this.options = options;
  }

  get theme(): Theme {
    return this.surface.theme;
  }

  private track(spec: Size[] | number | undefined, fallback: number): Size[] {
    if (Array.isArray(spec)) return spec;
    const count = spec ?? fallback;
    return new Array(Math.max(1, count)).fill("1fr");
  }

  private push(
    options: PanelOptions & CellOptions,
    draw: (surface: Surface) => void,
    bordered = false,
  ): this {
    this.cells.push({ options, draw, bordered });
    return this;
  }

  /**
   * The gap between tracks, minus one where the whole grid is panels and
   * collapsing is on, so neighbouring borders land in the same column and
   * merge. A grid is one pair of track sizes rather than a list of siblings,
   * so this is all or nothing: a single cell that is not a panel would have a
   * neighbour's border drawn across its content.
   */
  private seam(): number {
    const gap = this.options.gap ?? 0;
    if (!this.ctx.collapseBorders || gap !== 0 || this.cells.length < 2) return gap;
    return this.cells.every((cell) => cell.bordered) ? -1 : gap;
  }

  /** A panel occupying the next free cell (or several, with colSpan/rowSpan). */
  panel(options: PanelOptions & CellOptions = {}, build?: (panel: Container) => void): this {
    const summary = this.summary?.child();
    return this.push(options, (surface) => {
      const container = new Container(surface, this.ctx, "column", {}, summary);
      container.panel(options, build);
      container.flush();
    }, (options.border ?? "rounded") !== "none");
  }

  cell(options: CellOptions & ContainerOptions = {}, build?: (cell: Container) => void): this {
    const summary = this.summary?.child();
    return this.push(options, (surface) => {
      const container = new Container(surface, this.ctx, "column", options, summary);
      build?.(container);
      container.flush();
    }, options.bordered ?? false);
  }

  row(options: CellOptions & ContainerOptions = {}, build?: (row: Container) => void): this {
    const summary = this.summary?.child();
    return this.push(options, (surface) => {
      const container = new Container(surface, this.ctx, "row", options, summary);
      build?.(container);
      container.flush();
    }, options.bordered ?? false);
  }

  flush(): void {
    if (this.cells.length === 0 || isEmpty(this.surface.rect)) return;
    const gap = this.seam();
    const columnSpec = this.track(this.options.columns, Math.min(this.cells.length, 3));
    const rowCount = Array.isArray(this.options.rows)
      ? this.options.rows.length
      : (this.options.rows ?? Math.ceil(this.cells.length / columnSpec.length));
    const rowSpec = this.track(this.options.rows, rowCount);

    const colWidths = solve(this.surface.width, columnSpec.map((size) => ({ size })), gap);
    const rowHeights = solve(this.surface.height, rowSpec.map((size) => ({ size })), gap);

    const occupied = new Set<string>();
    let cursor = 0;

    for (const cell of this.cells) {
      // Clamp to the grid. A span wider than the track count can never satisfy
      // `col + colSpan <= colWidths.length`, so the placement loop below used to
      // burn the shared cursor to exhaustion — dropping this cell and every one
      // after it. A responsive layout collapsing to one column made a
      // full-width `colSpan: 2` header blank the whole grid.
      const colSpan = Math.min(Math.max(1, cell.options.colSpan ?? 1), colWidths.length);
      const rowSpan = Math.min(Math.max(1, cell.options.rowSpan ?? 1), rowHeights.length);

      // Find the next free slot that fits the span. The cursor is shared across
      // cells, so a cell that cannot be placed must hand it back — otherwise it
      // burns the cursor to exhaustion and every later cell disappears too.
      let placed = false;
      const searchFrom = cursor;
      while (!placed && cursor < colWidths.length * rowHeights.length + colWidths.length) {
        const col = cursor % colWidths.length;
        const row = Math.floor(cursor / colWidths.length);
        if (row >= rowHeights.length) break;
        let free = col + colSpan <= colWidths.length;
        if (free) {
          for (let r = row; r < row + rowSpan && free; r++) {
            for (let c = col; c < col + colSpan && free; c++) {
              if (occupied.has(`${c},${r}`)) free = false;
            }
          }
        }
        if (!free) {
          cursor++;
          continue;
        }
        for (let r = row; r < row + rowSpan; r++) {
          for (let c = col; c < col + colSpan; c++) occupied.add(`${c},${r}`);
        }

        let x = this.surface.rect.x;
        for (let c = 0; c < col; c++) x += colWidths[c] + gap;
        let y = this.surface.rect.y;
        for (let r = 0; r < row; r++) y += rowHeights[r] + gap;
        let width = 0;
        for (let c = col; c < col + colSpan && c < colWidths.length; c++) width += colWidths[c] + gap;
        width = Math.max(0, width - gap);
        let height = 0;
        for (let r = row; r < row + rowSpan && r < rowHeights.length; r++) height += rowHeights[r] + gap;
        height = Math.max(0, height - gap);

        const rect: Rect = { x, y, width, height };
        if (!isEmpty(rect)) cell.draw(this.surface.region(rect));
        placed = true;
        cursor++;
      }
      if (!placed) cursor = searchFrom;
    }
    this.cells.length = 0;
  }
}
