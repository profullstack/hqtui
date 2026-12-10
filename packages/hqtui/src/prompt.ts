/**
 * Questions in the shell, for command-line tools that are not a whole app.
 *
 *   import { confirm, select, spinner, text } from "@profullstack/hqtui/prompt";
 *
 *   const name = await text({ message: "Project name", placeholder: "my-app" });
 *   if (name === null) process.exit(130);          // Ctrl+C or Escape
 *   const busy = spinner({ message: "Installing" });
 *   await install();
 *   busy.stop("Installed");
 *
 * Each question is drawn below the cursor and leaves one line behind: what was
 * asked and what was answered. `null` means the question was cancelled.
 *
 * Pass `output: process.stderr` to keep stdout clean for a pipe.
 */
import { detectCapabilities } from "./capabilities.ts";
import { InputParser, type KeyEvent, type PasteEvent, type InputEvent } from "./input.ts";
import { editText, insertText, type TextEditState } from "./text-edit.ts";
import { findMatch } from "./filter.ts";
import { graphemes, stringWidth, stripUnsafe, truncate } from "./unicode.ts";

export interface PromptOptions {
  message: string;
  input?: NodeJS.ReadStream;
  output?: NodeJS.WriteStream;
}

// ------------------------------------------------------------- the terminal

interface Look {
  color: boolean;
  unicode: boolean;
}

function lookOf(output: NodeJS.WriteStream): Look {
  const caps = detectCapabilities({}, process.env, output);
  return { color: caps.colors !== "none", unicode: caps.unicode };
}

const paint = (look: Look, code: string, text: string): string => (look.color && text ? `\x1b[${code}m${text}\x1b[0m` : text);
const accent = (look: Look, text: string) => paint(look, "36", text);
const strong = (look: Look, text: string) => paint(look, "1", text);
const dim = (look: Look, text: string) => paint(look, "2", text);
const good = (look: Look, text: string) => paint(look, "32", text);
const bad = (look: Look, text: string) => paint(look, "31", text);

/** One line, and nothing in it that steers the terminal. */
const clean = (text: string): string => stripUnsafe(text.replace(/[\r\n\t]+/g, " "));

/** A line, as pieces to be styled once it is known how much of it fits. */
type Piece = readonly [text: string, style?: (look: Look, text: string) => string];

function layLine(pieces: readonly Piece[], width: number, look: Look): string {
  let room = width;
  let out = "";
  for (const [raw, style] of pieces) {
    if (room <= 0) break;
    const text = truncate(clean(raw), room);
    room -= stringWidth(text);
    out += style ? style(look, text) : text;
  }
  return out;
}

/** Rows below the cursor that are redrawn in place. */
class LiveRows {
  private rows = 0;
  readonly look: Look;
  private hidden = false;
  private show = (): void => { this.output.write("\x1b[?25h"); };

  readonly output: NodeJS.WriteStream;

  constructor(output: NodeJS.WriteStream) {
    this.output = output;
    this.look = lookOf(output);
  }

  get tty(): boolean {
    return Boolean(this.output.isTTY);
  }

  draw(lines: readonly (readonly Piece[])[]): void {
    if (!this.tty) return;
    const columns = this.output.columns || 80;
    // More rows than the screen has cannot be walked back up over.
    const fitting = lines.slice(0, Math.max(1, (this.output.rows || 24) - 1));
    // One short of the edge: a line that reaches it may wrap onto two rows.
    const text = fitting.map((line) => layLine(line, columns - 1, this.look)).join("\r\n");
    let out = this.home();
    if (!this.hidden) {
      this.hidden = true;
      out += "\x1b[?25l";
      process.on("exit", this.show);
    }
    this.output.write(out + text);
    this.rows = fitting.length;
  }

  /** Replace the rows with one that stays. */
  finish(line: readonly Piece[]): void {
    const columns = this.tty ? this.output.columns || 80 : Infinity;
    this.output.write(this.home() + layLine(line, columns - 1, this.look) + "\n" + this.release());
    this.rows = 0;
  }

  /** Back to the first row, with everything below it gone. */
  private home(): string {
    if (this.rows === 0) return "";
    return (this.rows > 1 ? `\x1b[${this.rows - 1}A` : "") + "\r\x1b[0J";
  }

  private release(): string {
    if (!this.hidden) return "";
    this.hidden = false;
    process.off("exit", this.show);
    return "\x1b[?25h";
  }
}

// ------------------------------------------------------------------- input

/** What was typed ahead belongs to the next question, so it outlives this one. */
interface Keyboard {
  parser: InputParser;
  waiting: InputEvent[];
  ended: boolean;
}

const keyboards = new WeakMap<NodeJS.ReadStream, Keyboard>();

type Typed = KeyEvent | PasteEvent;

/** Hand events to `take` until it returns an answer. Cancelled, or out of input, is null. */
function readUntil<T>(input: NodeJS.ReadStream, take: (event: Typed) => { answer: T } | undefined): Promise<T | null> {
  let keyboard = keyboards.get(input);
  if (!keyboard) keyboards.set(input, (keyboard = { parser: new InputParser(), waiting: [], ended: false }));
  const { parser, waiting } = keyboard;
  const state = keyboard;

  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const wasRaw = Boolean(input.isRaw);

    const finish = (answer: T | null): void => {
      clearTimeout(timer);
      input.off("data", onData);
      input.off("end", onEnd);
      if (input.isTTY) input.setRawMode(wasRaw);
      input.pause();
      resolve(answer);
    };
    /** True once the question is answered. */
    const drain = (): boolean => {
      for (let event = waiting.shift(); event; event = waiting.shift()) {
        if (event.type !== "key" && event.type !== "paste") continue;
        if (event.type === "key" && (event.key === "ctrl+c" || event.key === "escape")) {
          waiting.length = 0;
          finish(null);
          return true;
        }
        let result: { answer: T } | undefined;
        try {
          result = take(event);
        } catch (error) {
          finish(null);
          reject(error);
          return true;
        }
        if (result) {
          finish(result.answer);
          return true;
        }
      }
      if (state.ended) {
        finish(null);
        return true;
      }
      return false;
    };
    const onData = (chunk: Buffer | string): void => {
      clearTimeout(timer);
      waiting.push(...parser.parse(typeof chunk === "string" ? chunk : chunk.toString("utf8")));
      if (drain()) return;
      if (parser.hasPending) {
        timer = setTimeout(() => {
          waiting.push(...parser.flush());
          drain();
        }, 30);
      }
    };
    const onEnd = (): void => {
      state.ended = true;
      waiting.push(...parser.flush());
      drain();
    };

    if (input.readableEnded || input.destroyed) state.ended = true;
    if (drain()) return;
    input.setEncoding("utf8");
    if (input.isTTY) input.setRawMode(true);
    input.on("data", onData);
    input.on("end", onEnd);
    input.resume();
  });
}

async function ask<T>(
  options: PromptOptions,
  lines: (look: Look) => readonly (readonly Piece[])[],
  take: (event: Typed) => { answer: T } | undefined,
  describe: (answer: T) => string,
): Promise<T | null> {
  const rows = new LiveRows(options.output ?? process.stdout);
  const input = options.input ?? process.stdin;
  const redraw = (): void => rows.draw(lines(rows.look));
  redraw();
  rows.output.on("resize", redraw);
  let answer: T | null = null;
  try {
    answer = await readUntil<T>(input, (event) => {
      const result = take(event);
      if (!result) redraw();
      return result;
    });
  } finally {
    rows.output.off("resize", redraw);
    const mark: Piece = answer === null ? [rows.look.unicode ? "✗ " : "x ", bad] : [rows.look.unicode ? "✓ " : "* ", good];
    rows.finish([mark, [options.message, strong], ["  "], [answer === null ? "cancelled" : describe(answer), dim]]);
  }
  return answer;
}

const question = (message: string): Piece[] => [["? ", accent], [message, strong]];
const errorLine = (error: string): Piece[][] => (error ? [[["  "], [error, bad]]] : []);

// --------------------------------------------------------------- questions

export interface TextPromptOptions extends PromptOptions {
  placeholder?: string;
  /** Already there to edit. */
  initial?: string;
  /** Show dots, here and in the answer left behind. */
  password?: boolean;
  /** A complaint about the answer, or nothing when it will do. */
  validate?: (value: string) => string | undefined;
}

/** The field, scrolled so the caret is in view, as pieces with the caret inverse. */
function fieldPieces(field: TextEditState, password: boolean, width: number): Piece[] {
  const mask = (text: string) => (password ? "•".repeat(graphemes(text).length) : clean(text));
  const rest = field.value.slice(field.cursor);
  const under = rest === "" ? " " : [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(rest)][0].segment;
  let before = mask(field.value.slice(0, field.cursor));
  if (stringWidth(before) > width - 2) {
    const kept: string[] = [];
    let room = Math.max(0, width - 3);
    for (const { segment } of [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(before)].reverse()) {
      room -= stringWidth(segment);
      if (room < 0) break;
      kept.push(segment);
    }
    before = `…${kept.reverse().join("")}`;
  }
  return [[before], [rest === "" ? " " : mask(under), (look, text) => (look.color ? `\x1b[7m${text}\x1b[0m` : text)], [mask(rest.slice(under.length))]];
}

const inverse = (look: Look, text: string): string => (look.color ? `\x1b[7m${text}\x1b[0m` : text);

/** Ask for a line of text. */
export function text(options: TextPromptOptions): Promise<string | null> {
  const { password = false, placeholder = "" } = options;
  let field: TextEditState = { value: options.initial ?? "", cursor: (options.initial ?? "").length };
  let error = "";
  return ask<string>(
    options,
    () => {
      const width = (options.output ?? process.stdout).columns || 80;
      const line: Piece[] = field.value === "" && placeholder
        ? [[" ", inverse], [placeholder, dim]]
        : fieldPieces(field, password, width - 3);
      return [question(options.message), [["> ", accent], ...line], ...errorLine(error)];
    },
    (event) => {
      if (event.type === "key" && event.key === "enter") {
        error = options.validate?.(field.value) ?? "";
        return error ? undefined : { answer: field.value };
      }
      const next = event.type === "paste" ? insertText(field, event.text) : editText(field, event);
      if (next) {
        field = next;
        error = "";
      }
      return undefined;
    },
    (answer) => (password ? "\u2022".repeat(8) : answer),
  );
}

export interface PromptItem<T> {
  value: T;
  label: string;
  /** Shown after the label, muted. */
  hint?: string;
  disabled?: boolean;
}

export interface SelectPromptOptions<T> extends PromptOptions {
  items: readonly PromptItem<T>[];
  /** Where the highlight starts. */
  initial?: T;
  /** Items shown at once. Default 8. */
  visible?: number;
}

/** A list narrowed by typing, with a highlight that skips what cannot be chosen. */
class Choosing<T> {
  query = "";
  /** Index into `items`. -1 when nothing matches. */
  at = -1;
  readonly items: readonly PromptItem<T>[];
  private visible: number;
  private top = 0;

  constructor(items: readonly PromptItem<T>[], visible: number, initial: number) {
    this.items = items;
    this.visible = Math.max(1, visible);
    this.at = items[initial] && !items[initial].disabled ? initial : this.first();
  }

  private matches(): number[] {
    return this.items.flatMap((item, i) => (this.query === "" || findMatch(item.label, this.query) ? [i] : []));
  }

  private first(): number {
    return this.matches().find((i) => !this.items[i].disabled) ?? -1;
  }

  search(query: string): void {
    this.query = query;
    if (!this.matches().includes(this.at)) this.at = this.first();
  }

  move(by: number): void {
    const able = this.matches().filter((i) => !this.items[i].disabled);
    if (able.length === 0) return;
    this.at = able[(able.indexOf(this.at) + by + able.length) % able.length];
  }

  /** Keys both kinds of list share. True when it was one. */
  key(event: KeyEvent): boolean {
    switch (event.key) {
      case "up": this.move(-1); return true;
      case "down": case "tab": this.move(1); return true;
      case "backspace": this.search([...this.query].slice(0, -1).join("")); return true;
    }
    if (event.ctrl || event.alt || !event.char || event.name === "space" && this.query === "") return false;
    this.search(this.query + event.char);
    return true;
  }

  lines(mark: (index: number) => Piece | undefined, look: Look): Piece[][] {
    const rows = this.matches();
    if (rows.length === 0) return [[["  Nothing matches", dim]]];
    const cursor = Math.max(0, rows.indexOf(this.at));
    this.top = Math.max(0, Math.min(this.top, rows.length - this.visible));
    if (cursor < this.top) this.top = cursor;
    if (cursor >= this.top + this.visible) this.top = cursor - this.visible + 1;
    const out: Piece[][] = rows.slice(this.top, this.top + this.visible).map((i) => {
      const item = this.items[i];
      const here = i === this.at;
      const box = mark(i);
      return [
        [here ? (look.unicode ? "\u276f " : "> ") : "  ", accent],
        ...(box ? [box] : []),
        [item.label, item.disabled ? dim : here ? accent : undefined],
        ...(item.hint ? [[`  ${item.hint}`, dim] as Piece] : []),
      ];
    });
    const hidden = rows.length - out.length;
    if (hidden > 0) out.push([[`  ${hidden} more`, dim]]);
    return out;
  }
}

const searching = (query: string): Piece[] => (query ? [[`  ${query}`, accent]] : []);

/** Pick one. Typing narrows the list. */
export function select<T>(options: SelectPromptOptions<T>): Promise<T | null> {
  const { items } = options;
  const list = new Choosing(items, options.visible ?? 8, items.findIndex((item) => item.value === options.initial));
  return ask<PromptItem<T>>(
    options,
    (look) => [[...question(options.message), ...searching(list.query)], ...list.lines(() => undefined, look)],
    (event) => {
      if (event.type === "paste") return undefined;
      if (event.key === "enter") return list.at >= 0 ? { answer: items[list.at] } : undefined;
      list.key(event);
      return undefined;
    },
    (item) => item.label,
  ).then((item) => (item === null ? null : item.value));
}

export interface MultiselectPromptOptions<T> extends Omit<SelectPromptOptions<T>, "initial"> {
  /** Checked to begin with. */
  initial?: readonly T[];
  /** Refuse an empty answer. */
  required?: boolean;
}

/** Pick any number: Space checks, Ctrl+A checks them all. */
export function multiselect<T>(options: MultiselectPromptOptions<T>): Promise<T[] | null> {
  const { items } = options;
  const list = new Choosing(items, options.visible ?? 8, -1);
  const chosen = new Set<number>(items.flatMap((item, i) => (options.initial?.includes(item.value) ? [i] : [])));
  let error = "";
  return ask<PromptItem<T>[]>(
    options,
    (look) => [
      [...question(options.message), ...searching(list.query)],
      ...list.lines((i) => [chosen.has(i) ? (look.unicode ? "\u25c9 " : "[x] ") : (look.unicode ? "\u25ef " : "[ ] "), chosen.has(i) ? good : dim], look),
      [["  Space to choose, Enter when done", dim]],
      ...errorLine(error),
    ],
    (event) => {
      if (event.type === "paste") return undefined;
      error = "";
      if (event.key === "enter") {
        if (options.required && chosen.size === 0) {
          error = "Choose at least one";
          return undefined;
        }
        return { answer: items.filter((_, i) => chosen.has(i)) };
      }
      if (event.key === "space") {
        if (list.at >= 0 && !chosen.delete(list.at)) chosen.add(list.at);
      } else if (event.key === "ctrl+a") {
        const able = items.flatMap((item, i) => (item.disabled ? [] : [i]));
        const all = able.every((i) => chosen.has(i));
        for (const i of able) all ? chosen.delete(i) : chosen.add(i);
      } else list.key(event);
      return undefined;
    },
    (picked) => picked.map((item) => item.label).join(", ") || "none",
  ).then((picked) => picked && picked.map((item) => item.value));
}

export interface ConfirmPromptOptions extends PromptOptions {
  /** What Enter says. Default true. */
  initial?: boolean;
}

/** Yes or no. A `y` inside a paste is not an answer. */
export function confirm(options: ConfirmPromptOptions): Promise<boolean | null> {
  let yes = options.initial ?? true;
  return ask<boolean>(
    options,
    () => [[...question(options.message), ["  "], ["Yes", yes ? inverse : dim], [" / ", dim], ["No", yes ? dim : inverse]]],
    (event) => {
      if (event.type === "paste") return undefined;
      switch (event.key.toLowerCase()) {
        case "y": return { answer: true };
        case "n": return { answer: false };
        case "enter": return { answer: yes };
        case "left": case "right": case "tab": yes = !yes;
      }
      return undefined;
    },
    (answer) => (answer ? "yes" : "no"),
  );
}

// ---------------------------------------------------------------- progress

export interface WorkOptions {
  message: string;
  output?: NodeJS.WriteStream;
}

export interface Spinner {
  /** Say something else. */
  update(message: string): void;
  /** It worked. */
  stop(message?: string): void;
  /** It did not. */
  fail(message?: string): void;
}

const SPINNING = ["\u280b", "\u2819", "\u2839", "\u2838", "\u283c", "\u2834", "\u2826", "\u2827", "\u2807", "\u280f"];

function work(options: WorkOptions, line: (message: string, look: Look) => readonly Piece[], every: number): Spinner & { draw(): void } {
  const rows = new LiveRows(options.output ?? process.stdout);
  let { message } = options;
  let done = false;
  const draw = (): void => { if (!done) rows.draw([line(message, rows.look)]); };
  const timer = every > 0 && rows.tty ? setInterval(draw, every) : undefined;
  timer?.unref();
  const end = (mark: Piece, last: string): void => {
    if (done) return;
    done = true;
    clearInterval(timer);
    rows.finish([mark, [last]]);
  };
  draw();
  return {
    draw,
    update(next) { message = next; draw(); },
    stop(last = message) { end([rows.look.unicode ? "\u2713 " : "* ", good], last); },
    fail(last = message) { end([rows.look.unicode ? "\u2717 " : "x ", bad], last); },
  };
}

/** Something is happening. Where the output is not a terminal, only the last line is written. */
export function spinner(options: WorkOptions): Spinner {
  let frame = 0;
  const { update, stop, fail } = work(options, (message, look) => {
    const glyph = look.unicode ? SPINNING[frame++ % SPINNING.length] : "-\\|/"[frame++ % 4];
    return [[`${glyph} `, accent], [message]];
  }, 80);
  return { update, stop, fail };
}

export interface ProgressOptions extends WorkOptions {
  /** What `set` counts to. Default 1. */
  total?: number;
}

export interface Progress extends Spinner {
  /** How far along, out of `total`. */
  set(value: number, message?: string): void;
}

/** How far along something is. */
export function progress(options: ProgressOptions): Progress {
  const total = options.total && options.total > 0 ? options.total : 1;
  let ratio = 0;
  const { draw, update, stop, fail } = work(options, (message, look) => {
    const full = Math.round(ratio * 20);
    const [on, off] = look.unicode ? ["\u2501", "\u2500"] : ["#", "-"];
    return [[on.repeat(full), accent], [off.repeat(20 - full), dim], [` ${String(Math.round(ratio * 100)).padStart(3)}%  `], [message]];
  }, 0);
  return {
    update, stop, fail,
    set(value, message) {
      ratio = Math.max(0, Math.min(1, Number.isFinite(value) ? value / total : 0));
      if (message === undefined) draw();
      else update(message);
    },
  };
}
