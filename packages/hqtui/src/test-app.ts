/**
 * A whole app with no terminal: press keys, click, and read the screen back.
 *
 *   const app = createTestApp(view, { width: 40, height: 10 });
 *   app.press("down");
 *   app.type("hello");
 *   assert.ok(app.contains("hello"));
 *
 * `renderToScreen` draws one frame of a view. This runs the real `App`, so
 * focus, dialogs, context menus and key handlers behave as they do for a user.
 * Everything is synchronous: when a call returns, its effects are on the screen.
 */
import { App, type AppOptions, type RenderFn } from "./app.ts";
import type { ViewNode } from "./ui.ts";
import { CONTINUATION, cellText, stringWidth } from "./unicode.ts";
import type { CellSnapshot } from "./testing.ts";
import {
  clickAt, dragBetween, hoverAt, pasteText, pressKey, scrollAt, screenLines, typeText, type MouseButton,
} from "./drive.ts";

export interface TestAppOptions extends Omit<AppOptions, "input" | "output" | "viewport"> {
  /** Default 80. */
  width?: number;
  /** Default 24. */
  height?: number;
}

export interface TestApp {
  /** The app itself, for `on("key")`, `setTheme` and the rest. */
  readonly app: App;
  /** Press keys, each written as bindings are: "down", "ctrl+s", "x". */
  press(...keys: string[]): void;
  /** Type text a key at a time. */
  type(text: string): void;
  paste(text: string): void;
  click(x: number, y: number, options?: { button?: MouseButton; clicks?: number }): void;
  /** Click the first place `text` appears. Throws when it is not on the screen. */
  clickText(text: string): void;
  drag(x: number, y: number, toX: number, toY: number): void;
  /** Turn the wheel: down is positive. */
  scroll(x: number, y: number, delta: number): void;
  hover(x: number, y: number): void;
  resize(width: number, height: number): void;
  /** Move the clock on and draw a frame. */
  advance(ms: number): void;
  /** Draw a frame, for state that changed outside the app. */
  redraw(): void;
  /** The screen as text, without trailing spaces. */
  screen(): string;
  line(y: number): string;
  /** The cell where `text` starts, or null. */
  find(text: string): { x: number; y: number } | null;
  contains(text: string): boolean;
  cell(x: number, y: number): CellSnapshot;
  /** The controls on the screen. */
  nodes(): readonly ViewNode[];
  /** What the app copied to the clipboard, oldest first. */
  copied: string[];
  /** True once the app quit. */
  readonly exited: boolean;
}

export function createTestApp(view: RenderFn, options: TestAppOptions = {}): TestApp {
  const { width = 80, height = 24, ...rest } = options;
  const copied: string[] = [];
  const output = { columns: width, rows: height, isTTY: true, write: () => true, on() {}, off() {} };
  const input = { isTTY: false, on() {}, off() {}, resume() {}, pause() {} };
  const app = new App({
    clipboard: (text) => { copied.push(text); },
    ...rest,
    input: input as unknown as NodeJS.ReadStream,
    output: output as unknown as NodeJS.WriteStream,
    installExitHandlers: false,
    // The same screen on a laptop and in CI.
    capabilities: { tty: true, colors: "truecolor", unicode: true, braille: true, mouse: true, synchronizedOutput: false, ...rest.capabilities },
  });
  let exited = false;
  app.on("exit", () => { exited = true; });
  // Running, without `start`: no timer, so nothing happens unless the test does it.
  app["running"] = true;
  app["startedAt"] = Date.now();
  app.render(view);
  app.settle();

  const live = (): void => {
    if (exited) throw new Error("The app has quit.");
  };
  const redraw = (): void => {
    app.invalidate();
    app.settle();
  };
  const find = (text: string): { x: number; y: number } | null => {
    for (let y = 0; y < app.height; y++) {
      const row = app.frameBuffer.rowText(y);
      const at = row.indexOf(text);
      // A column is not a string index once something on the row is wide.
      if (at >= 0) return { x: stringWidth(row.slice(0, at)), y };
    }
    return null;
  };

  return {
    app,
    copied,
    get exited() { return exited; },
    press(...keys) {
      for (const key of keys) {
        live();
        pressKey(app, key);
      }
    },
    type(text) { live(); typeText(app, text); },
    paste(text) { live(); pasteText(app, text); },
    click(x, y, { button, clicks } = {}) { live(); clickAt(app, x, y, button, clicks); },
    clickText(text) {
      live();
      const at = find(text);
      if (!at) throw new Error(`"${text}" is not on the screen:\n${screenLines(app).join("\n")}`);
      clickAt(app, at.x, at.y);
    },
    drag(x, y, toX, toY) { live(); dragBetween(app, x, y, toX, toY); },
    scroll(x, y, delta) { live(); scrollAt(app, x, y, delta); },
    hover(x, y) { live(); hoverAt(app, x, y); },
    resize(columns, rows) {
      output.columns = columns;
      output.rows = rows;
      app["emit"]("resize", { width: columns, height: rows });
      redraw();
    },
    advance(ms) {
      app["startedAt"] -= ms;
      redraw();
    },
    redraw,
    screen: () => screenLines(app).join("\n"),
    line: (y) => screenLines(app)[y] ?? "",
    find,
    contains: (text) => find(text) !== null,
    cell(x, y) {
      const buffer = app.frameBuffer;
      const i = buffer.index(x, y);
      const value = buffer.chars[i];
      return {
        char: value === CONTINUATION ? "" : cellText(value),
        fg: buffer.fg[i], bg: buffer.bg[i], attrs: buffer.attrs[i],
      };
    },
    nodes: () => app.nodes,
  };
}
