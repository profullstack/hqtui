import { FrameBuffer } from "./buffer.ts";
import { Encoder, encodeRows } from "./diff.ts";
import { ansi } from "./ansi.ts";
import { Terminal, type TerminalOptions, emergencyRestore } from "./terminal.ts";
import type { Capabilities } from "./capabilities.ts";
import { type Theme, type ThemeName, resolveTheme, themes } from "./theme.ts";
import { Surface, createSurface } from "./surface.ts";
import {
  Container, countClicks, PointerCapture,
  type RenderContext, type HitRegion, type FocusRegistration, type OverlayOptions, type OpenContextMenu, type ViewNode,
} from "./ui.ts";
import type { InputEvent, KeyEvent, KeyUpEvent, MouseEvent, PasteEvent, FocusEvent } from "./input.ts";
import { matchKey } from "./input.ts";
import { clipboardSequence } from "./markdown.ts";
import { truncate, stringWidth } from "./unicode.ts";

export interface AppOptions extends TerminalOptions {
  /** Add Markdown copy icons to summary panes. Data rows are excluded. */
  copyMarkdown?: boolean;
  /** Fresh context attached to summaries each frame, e.g. host and period. */
  markdownContext?: string | (() => string);
  /** Override OSC 52 clipboard delivery, e.g. for a browser terminal. */
  clipboard?: (text: string) => void | Promise<void>;
  /** Theme object or built-in name. Defaults to the dark theme. */
  theme?: Theme | ThemeName | string;
  /** Cap on frames per second. Default 30, or 15 over SSH. */
  fps?: number;
  /** Frame cap when an SSH session is detected. Default 15. */
  remoteFps?: number;
  /** Redraw every tick instead of only when invalidated. Default false. */
  alwaysRender?: boolean;
  /** Keys that quit. Default ctrl+c and q. Pass [] to handle quitting yourself. */
  quitKeys?: string[];
  /** Tab/Shift+Tab move focus. Default true. */
  focusNavigation?: boolean;
  /** Paint the theme background across the whole screen. Default true. */
  paintBackground?: boolean;
  /**
   * Merge the borders of adjacent panels into shared lines, the way CSS
   * collapses table borders. Default false, because it changes every layout
   * with two panels side by side; turn it on once, for the whole screen.
   */
  collapseBorders?: boolean;
  /** Drain color, for accessibility or NO_COLOR. */
  monochrome?: boolean;
  /** Skip animation-driven redraws. */
  reducedMotion?: boolean;
}

export interface RenderArgs {
  ui: Container;
  theme: Theme;
  capabilities: Capabilities;
  width: number;
  height: number;
  frame: number;
  /** Milliseconds since start. */
  elapsed: number;
  focus: number;
  app: App;
}

export type RenderFn = (args: RenderArgs) => void;

export interface FrameStats {
  frame: number;
  /** Time spent building + diffing + writing, in milliseconds. */
  renderMs: number;
  changedCells: number;
  dirtyRows: number;
  bytes: number;
  fps: number;
  /** The whole screen was redrawn (resize, forced repaint), not just a diff. */
  repainted: boolean;
}

type EventMap = {
  key: KeyEvent;
  keyup: KeyUpEvent;
  mouse: MouseEvent;
  paste: PasteEvent;
  focus: FocusEvent;
  resize: { width: number; height: number };
  frame: FrameStats;
  exit: void;
};

/**
 * The application: owns the terminal, both framebuffers, the scheduler and the
 * event loop. Everything else in the library is reachable from here.
 */
export class App {
  readonly terminal: Terminal;
  readonly capabilities: Capabilities;
  theme: Theme;

  private current: FrameBuffer;
  private previous: FrameBuffer;

  /** What is on screen now (the last frame written). Read-only by convention. */
  get frameBuffer(): FrameBuffer {
    return this.previous;
  }

  /** True when frames are drawn relative to an inline viewport, not the whole screen. */
  get inline(): boolean {
    return this.encoder.relative;
  }
  private encoder: Encoder;
  private renderFn: RenderFn = () => {};
  private options: AppOptions;
  private listeners = new Map<keyof EventMap, Set<(value: never) => void>>();

  private running = false;
  private dirty = true;
  private forceRepaint = true;
  private timer: NodeJS.Timeout | null = null;
  private startedAt = 0;
  private frameCount = 0;
  private lastFrameAt = 0;
  private exitResolve: (() => void) | null = null;
  /** Terminal subscriptions, released on stop so a restart does not double them. */
  private subscriptions: (() => void)[] = [];

  private focusIndex = 0;
  private focusCount = 0;
  private focusActions: (() => void)[] = [];
  private focusConsumesKey: boolean[] = [];
  private focusEngaged = false;
  private copyNotice: { text: string; failed: boolean } | null = null;
  private copyTimer: NodeJS.Timeout | null = null;
  private hits: HitRegion[] = [];
  private described: ViewNode[] = [];
  private wantsNodes = false;
  private overlays: { draw: (root: Surface) => void; options?: OverlayOptions }[] = [];
  private modal: OverlayOptions | undefined;
  private backgroundFocusIndex = 0;
  /** The context menu held open across frames, if any. One at a time, as on a desktop. */
  private menu: OpenContextMenu | null = null;
  private lastStats: FrameStats = { frame: 0, renderMs: 0, changedCells: 0, dirtyRows: 0, bytes: 0, fps: 0, repainted: false };

  constructor(options: AppOptions = {}) {
    this.options = options;
    this.terminal = new Terminal(options);
    this.capabilities = this.terminal.capabilities;
    this.theme = resolveTheme(options.theme);

    const rect = this.terminal.viewportRect();
    this.current = new FrameBuffer(rect.width, rect.height);
    this.previous = new FrameBuffer(rect.width, rect.height);
    this.encoder = new Encoder({
      colors: this.capabilities.colors,
      monochrome: options.monochrome ?? this.capabilities.colors === "none",
      origin: { x: rect.x, y: rect.y },
      relative: this.terminal.viewport.mode === "inline",
    });
  }

  get width(): number {
    return this.current.width;
  }
  get height(): number {
    return this.current.height;
  }
  /** Stats for the most recent frame. */
  get stats(): FrameStats {
    return this.lastStats;
  }

  /** Copy a user-requested summary. OSC 52 requires terminal clipboard support. */
  async copyToClipboard(value: string | (() => string)): Promise<void> {
    try {
      const text = typeof value === "function" ? value() : value;
      if (this.options.clipboard) await this.options.clipboard(text);
      else {
        if (!this.capabilities.tty) throw new Error("Clipboard needs an interactive terminal.");
        this.terminal.write(clipboardSequence(text, !!process.env.TMUX));
      }
      this.copyNotice = { text: this.options.clipboard ? "Markdown copied" : "Markdown copy sent", failed: false };
    } catch (error) {
      this.copyNotice = { text: `Copy failed: ${error instanceof Error ? error.message : String(error)}`, failed: true };
    }
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => { this.copyNotice = null; this.copyTimer = null; this.invalidate(); }, 3000);
    this.copyTimer.unref?.();
    this.invalidate();
  }

  /** Register the view. Called on every frame; keep it pure and cheap. */
  render(fn: RenderFn): this {
    this.renderFn = fn;
    this.dirty = true;
    return this;
  }

  /** Ask for a redraw. The scheduler coalesces repeated calls into one frame. */
  invalidate(): void {
    this.dirty = true;
  }

  /** Force a full repaint, e.g. after another process wrote to the terminal. */
  redraw(): void {
    this.forceRepaint = true;
    this.dirty = true;
  }

  setTheme(theme: Theme | ThemeName | string): this {
    this.theme = resolveTheme(theme);
    this.redraw();
    return this;
  }

  /** Whether adjacent panel borders are being merged. */
  get collapseBorders(): boolean {
    return this.options.collapseBorders ?? false;
  }

  /**
   * Turn collapsed borders on or off while running, so a keybinding can show
   * what the flag does. It changes the layout, not just the glyphs, so this
   * forces a full repaint rather than a diff against the old geometry.
   */
  setCollapseBorders(value: boolean): this {
    this.options = { ...this.options, collapseBorders: value };
    this.redraw();
    return this;
  }

  on<K extends keyof EventMap>(event: K, listener: (value: EventMap[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as (value: never) => void);
    return () => set!.delete(listener as (value: never) => void);
  }

  private emit<K extends keyof EventMap>(event: K, value: EventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of set) (listener as (v: EventMap[K]) => void)(value);
  }

  /** Move keyboard focus. Wraps around. */
  focusNext(delta = 1): void {
    if (this.focusCount === 0) return;
    this.focusIndex = this.focusConsumesKey.some(Boolean) && !this.focusEngaged && !this.modal
      ? delta < 0 ? this.focusCount - 1 : 0
      : (this.focusIndex + delta + this.focusCount) % this.focusCount;
    this.focusEngaged = true;
    this.dirty = true;
  }

  /**
   * Open a context menu at a screen point, replacing any that is open. It
   * stays up across frames until an item is chosen (its `onSelect` runs after
   * the menu closes), Escape is pressed, or the pointer clicks outside it.
   * `ui.tabs` and `ui.contextArea` call this on a right-click.
   */
  openContextMenu(menu: OpenContextMenu): void {
    this.menu = { ...menu, selected: menu.selected ?? -1 };
    this.invalidate();
  }

  /** Close the open context menu, if there is one. */
  closeContextMenu(): void {
    if (!this.menu) return;
    this.menu = null;
    this.invalidate();
  }

  /** The open context menu, or null. */
  get contextMenu(): Readonly<OpenContextMenu> | null {
    return this.menu;
  }

  /** Activate the focused control, as Enter does. */
  activateFocused(): void {
    this.focusActions[this.focusIndex]?.();
    this.dirty = true;
  }

  /**
   * Write `height` rows into the terminal's scrollback, above the live view.
   *
   * This is what an inline app is for. The live rows stay where they are and
   * keep redrawing; what you pass here scrolls away above them and is still
   * there when the process exits, which is how `npm`, `cargo` and every
   * installer behave and what the alternate screen can never do.
   *
   *   app.insertBefore(1, ui => ui.text("compiled in 1.2s", { fg: theme.success }));
   *
   * It is a no-op for a fullscreen or fixed viewport, where there is no "above"
   * to write into -- the app owns every row it can see.
   */
  insertBefore(height: number, draw: (ui: Container) => void): void {
    if (this.terminal.viewport.mode !== "inline" || height <= 0) return;
    const width = this.current.width;
    if (width <= 0) return;

    const buffer = new FrameBuffer(width, height);
    // No background: these lines join the user's terminal, and a block of
    // theme colour across their scrollback is not ours to paint.
    buffer.clear(undefined, this.theme.foreground);
    const surface = createSurface(buffer, this.theme);
    const container = new Container(surface, this.scrollbackContext(), "column");
    draw(container);
    container.flush();

    this.terminal.insertBefore(encodeRows(buffer, {
      colors: this.capabilities.colors,
      monochrome: this.options.monochrome ?? this.capabilities.colors === "none",
    }));
    // Everything below the anchor is now whatever the terminal shifted there.
    this.forceRepaint = true;
    this.dirty = true;
    this.frame();
  }

  /**
   * A render context for lines that are printed once and never redrawn.
   *
   * Scrollback is not interactive: it cannot take focus, a click cannot reach
   * it, and nothing about it can ask for another frame -- by the time anyone
   * looks, it has scrolled away.
   */
  private scrollbackContext(): RenderContext {
    return {
      theme: this.theme,
      capabilities: this.capabilities,
      width: this.current.width,
      height: 0,
      frame: this.frameCount,
      elapsed: Date.now() - this.startedAt,
      focusIndex: -1,
      collapseBorders: this.options.collapseBorders ?? false,
      reducedMotion: this.options.reducedMotion ?? false,
      registerFocus: () => ({ index: -1, focused: false }),
      hit: () => {},
      overlay: () => {},
      invalidate: () => {},
    };
  }

  /** Start the loop. Resolves when the app exits. */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();
    this.terminal.enter();

    // Kept so `stop()` can release them. `Terminal.restore()` detaches from the
    // stream but keeps its listener sets, so discarding these meant a second
    // `start()` handled every keystroke twice, and again for every restart.
    // If an exit handler tears the terminal down and hands the decision to the
    // host, the render loop must not keep drawing into the restored shell.
    this.subscriptions.push(this.terminal.onTeardown(() => this.stop()));
    this.subscriptions.push(this.terminal.onInput((event) => this.handleInput(event)));
    this.subscriptions.push(this.terminal.onResizeEvent(() => {
      const rect = this.terminal.viewportRect();
      this.current.resize(rect.width, rect.height);
      this.previous.resize(rect.width, rect.height);
      this.encoder.origin = { x: rect.x, y: rect.y };
      this.forceRepaint = true;
      this.dirty = true;
      this.emit("resize", { width: rect.width, height: rect.height });
      this.frame();
    }));

    const fps = this.targetFps();
    const interval = Math.max(8, Math.floor(1000 / fps));
    this.frame();
    this.timer = setInterval(() => {
      if (this.options.alwaysRender || this.dirty) this.frame();
    }, interval);
    this.timer.unref?.();

    await new Promise<void>((resolve) => {
      this.exitResolve = resolve;
    });
  }

  private targetFps(): number {
    const base = this.options.fps ?? 30;
    if (this.capabilities.ssh) return Math.min(base, this.options.remoteFps ?? 15);
    return base;
  }

  /** Stop the loop and restore the terminal. */
  stop(): void {
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = null;
    this.copyNotice = null;
    if (!this.running) return;
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const off of this.subscriptions) off();
    this.subscriptions = [];
    this.terminal.restore();
    this.emit("exit", undefined);
    this.exitResolve?.();
    this.exitResolve = null;
  }

  /** Alias for `stop()`, matching what users type in their key handlers. */
  quit(): void {
    this.stop();
  }

  /** Keys down now: when they last repeated, and until when to believe it. */
  private down = new Map<string, number>();
  private hearsRelease = false;

  /**
   * Is this key down? Needs `keyRelease` to be exact. In a terminal that cannot
   * say when a key comes up it is guessed from the key repeating, so it reads
   * as held for a moment after it is let go.
   */
  held(name: string): boolean {
    const until = this.down.get(name.toLowerCase());
    return until !== undefined && (this.hearsRelease || Date.now() < until);
  }

  private trackHeld(event: KeyEvent): void {
    const name = event.name.toLowerCase();
    const now = Date.now();
    // Terminals wait about half a second before the first repeat and a few
    // hundredths between the rest.
    const repeating = (this.down.get(name) ?? 0) > now;
    this.down.set(name, now + (repeating ? 150 : 600));
  }

  private handleInput(event: InputEvent): void {
    if (event.type === "keyup") {
      this.hearsRelease = true;
      this.down.delete(event.name.toLowerCase());
      this.emit("keyup", event);
      this.dirty = true;
      return;
    }
    if (event.type === "key") this.trackHeld(event);
    // Letting go of a key in another window is never reported here.
    if (event.type === "focus" && !event.focused) this.down.clear();
    if (event.type === "key") {
      const quitKeys = this.options.quitKeys ?? ["ctrl+c", "q"];
      if (quitKeys.some((k) => matchKey(event, k))) {
        this.emit("key", event);
        this.stop();
        return;
      }
      if (this.options.focusNavigation !== false) {
        if (!this.modal && !["tab", "enter", "space"].includes(event.name)) this.focusEngaged = false;
        if (event.name === "tab") {
          this.focusNext(event.shift ? -1 : 1);
          if (this.modal || this.focusConsumesKey.some(Boolean)) return;
        } else if (this.modal && this.focusCount > 0 && ["left", "right", "up", "down"].includes(event.name)) {
          // Only a dialog with controls to move between takes the arrows; one
          // without (a menu, the emoji picker) gets them through its onKey.
          this.focusNext(event.name === "left" || event.name === "up" ? -1 : 1);
          return;
        } else if (event.name === "enter" || event.name === "space") {
          const copyFocused = this.focusConsumesKey[this.focusIndex];
          const active = !copyFocused || this.focusEngaged || this.modal;
          const consumed = active && (this.modal || copyFocused) && this.focusActions[this.focusIndex];
          if (active) this.activateFocused();
          // A callback may have closed the dialog. Its Enter must not then
          // reach the app's key handler and open it again (or pause a demo).
          if (consumed) return;
        }
      }
      if (this.modal && event.name === "escape" && this.modal.onDismiss) {
        this.modal.onDismiss();
        this.dirty = true;
        return;
      }
      if (this.modal?.onKey) {
        this.modal.onKey(event);
        this.dirty = true;
        return;
      }
      this.emit("key", event);
      this.dirty = true;
      return;
    }
    if (event.type === "mouse") {
      const counted = this.countPress(event);
      this.dispatchMouse(counted);
      this.emit("mouse", counted);
      return;
    }
    if (event.type === "paste") {
      this.emit("paste", event);
      this.dirty = true;
      return;
    }
    this.emit("focus", event);
  }

  /**
   * The controls in the last frame. Asking once is what turns the bookkeeping
   * on, so an app nobody inspects does not pay for it.
   */
  get nodes(): readonly ViewNode[] {
    if (!this.wantsNodes) {
      this.wantsNodes = true;
      this.frame();
    }
    return this.described;
  }

  /** Give a control the keyboard, by its place in the Tab order. */
  focus(index: number): void {
    if (index < 0 || index >= this.focusCount) return;
    this.focusIndex = index;
    this.focusEngaged = true;
    this.dirty = true;
  }

  /** Deliver one event as if the terminal had sent it. What tests and agents press keys with. */
  send(event: InputEvent): void {
    this.handleInput(event);
  }

  /** Draw now if anything changed, until nothing more does. */
  settle(): void {
    // A spinner asks for another frame every frame, so this has to give up.
    for (let i = 0; i < 4 && this.dirty; i++) this.frame();
  }

  private lastPress: { at: number; x: number; y: number; button: string; clicks: number } | null = null;

  /** The parser reports one press at a time; a double-click is two of them close together. */
  private countPress(event: MouseEvent): MouseEvent {
    if (event.action !== "press") return event;
    const press = { at: Date.now(), x: event.x, y: event.y, button: event.button };
    const clicks = countClicks(this.lastPress, press);
    this.lastPress = { ...press, clicks };
    return { ...event, clicks };
  }

  private pointer = new PointerCapture();

  private dispatchMouse(event: MouseEvent): void {
    if (event.action === "press" && !this.modal) this.focusEngaged = false;
    if (this.pointer.dispatch(this.hits, event)) this.dirty = true;
  }

  /** Build one frame and push the difference to the terminal. */
  frame(): FrameStats {
    const started = performance.now();
    this.dirty = false;

    const rect = this.terminal.viewportRect();
    if (rect.width !== this.current.width || rect.height !== this.current.height) {
      this.current.resize(rect.width, rect.height);
      this.previous.resize(rect.width, rect.height);
      this.encoder.origin = { x: rect.x, y: rect.y };
      this.forceRepaint = true;
    }

    this.current.clear(this.options.paintBackground === false ? undefined : this.theme.background, this.theme.foreground);
    this.hits = [];
    this.described = [];
    this.overlays = [];
    this.focusActions = [];
    this.focusConsumesKey = [];
    let focusCursor = 0;
    const wasModal = this.modal !== undefined;
    const modalFocusIndex = this.focusIndex;
    if (wasModal) this.focusIndex = this.backgroundFocusIndex;
    else this.backgroundFocusIndex = this.focusIndex;
    this.modal = undefined;

    const ctx: RenderContext = {
      theme: this.theme,
      capabilities: this.capabilities,
      width: this.current.width,
      height: this.current.height,
      frame: this.frameCount,
      elapsed: Date.now() - this.startedAt,
      focusIndex: this.focusIndex,
      collapseBorders: this.options.collapseBorders ?? false,
      reducedMotion: this.options.reducedMotion ?? false,
      copyMarkdown: this.options.copyMarkdown,
      markdownContext: typeof this.options.markdownContext === "function" ? this.options.markdownContext() : this.options.markdownContext,
      copyText: (text) => { void this.copyToClipboard(text); },
      registerFocus: (action?: () => void, consumeKey = false): FocusRegistration => {
        const index = focusCursor++;
        if (action) this.focusActions[index] = action;
        this.focusConsumesKey[index] = consumeKey;
        return { index, focused: index === this.focusIndex && (!consumeKey || this.focusEngaged || !!this.modal) };
      },
      // Everything a modal overlay registers is marked, so a right-click on a
      // dialog never finds a context menu on the screen behind it.
      hit: (region) => this.hits.push(layered ? { ...region, overlay: true } : region),
      describe: this.wantsNodes ? (node) => this.described.push(node) : undefined,
      overlay: (draw, options) => this.overlays.push({ draw, options }),
      invalidate: () => this.invalidate(),
      openContextMenu: (menu) => this.openContextMenu(menu),
    };
    let layered = false;

    const root = createSurface(this.current, this.theme);
    const container = new Container(root, ctx, "column");
    this.renderFn({
      ui: container,
      theme: this.theme,
      capabilities: this.capabilities,
      width: this.current.width,
      height: this.current.height,
      frame: this.frameCount,
      elapsed: ctx.elapsed,
      focus: this.focusIndex,
      app: this,
    });
    container.flush();
    if (this.menu) {
      // Last, so the menu sits over any dialog that opened it.
      const menu = this.menu;
      container.contextMenu({
        x: menu.x,
        y: menu.y,
        items: menu.items,
        selected: menu.selected,
        onChange: (selected) => { if (this.menu === menu) menu.selected = selected; },
        onClose: () => { if (this.menu === menu) this.closeContextMenu(); },
        onSelect: (_index, item) => {
          if (this.menu === menu) this.closeContextMenu();
          item.onSelect?.();
        },
      });
    }
    for (const overlay of this.overlays) {
      if (overlay.options?.modal) {
        layered = true;
        // Nothing behind a dialog can be reached.
        this.described = [];
        // Built-in buttons and custom controls form one focus order. Reset
        // for each modal so only the topmost dialog can receive activation.
        this.focusIndex = wasModal ? modalFocusIndex : 0;
        ctx.focusIndex = this.focusIndex;
        focusCursor = 0;
        this.focusActions = [];
        this.focusConsumesKey = [];
        this.modal = overlay.options;
      }
      overlay.draw(root);
    }

    if (this.copyNotice) {
      const label = truncate(` ${this.copyNotice.text} `, root.width);
      root.text(Math.max(0, root.width - stringWidth(label)), root.height - 1, label, {
        fg: this.copyNotice.failed ? this.theme.danger : this.theme.success,
        bg: this.theme.surface,
      });
    }

    this.focusCount = Math.max(focusCursor, 0);
    if (this.focusCount > 0 && this.focusIndex >= this.focusCount) {
      this.focusIndex = 0;
      // The controls were already painted with the old index. Repaint the
      // new focus even when no further input or metric update arrives.
      this.dirty = true;
    }

    const repainted = this.forceRepaint;
    const result = this.encoder.encode(this.previous, this.current, this.forceRepaint);
    this.forceRepaint = false;

    let output = result.output;
    if (output.length > 0) {
      // An inline viewport measures everything from its own top-left, so the
      // cursor has to be put there before the frame rather than assumed to be
      // wherever the last one finished.
      if (this.encoder.relative) output = ansi.cursorRestore + ansi.cursorSave + "\r" + output;
      if (this.capabilities.synchronizedOutput) output = ansi.beginSync + output + ansi.endSync;
      this.terminal.write(output);
    }
    this.previous.copyFrom(this.current);

    const now = performance.now();
    const stats: FrameStats = {
      frame: this.frameCount++,
      renderMs: now - started,
      changedCells: result.changedCells,
      dirtyRows: result.dirtyRows,
      bytes: output.length,
      fps: this.lastFrameAt ? 1000 / Math.max(1, now - this.lastFrameAt) : 0,
      repainted,
    };
    this.lastFrameAt = now;
    this.lastStats = stats;
    this.emit("frame", stats);
    return stats;
  }
}

/**
 * Create an app. Every option has a sensible default: dark theme, mouse on,
 * 30fps, alternate screen, terminal restored no matter how the process dies.
 *
 *   const app = await createApp();
 *   app.render(({ ui }) => ui.panel({ title: "Hello" }, p => p.text("Hi")));
 *   await app.start();
 */
export async function createApp(options: AppOptions = {}): Promise<App> {
  return new App(options);
}

export { emergencyRestore, themes };
