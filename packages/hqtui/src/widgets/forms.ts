/**
 * The controls a form needs beyond a button and a text field: a slider, a list
 * of choices, a text area, and anything that scrolls.
 *
 * Each is a drawing plus a pure function from a key to a new state, the way the
 * text field and the emoji picker already work: the app owns the state.
 */
import type { Surface } from "../surface.ts";
import { Attr } from "../buffer.ts";
import type { Color } from "../color.ts";
import type { KeyEvent } from "../input.ts";
import { elevate } from "../theme.ts";
import { fit, stringWidth, truncate } from "../unicode.ts";
import { fitSpans, type SpanLine } from "../richtext.ts";
import { editText, insertText, type TextEditState } from "../text-edit.ts";
import { drawScrollbar, resolveOffset } from "./table.ts";

// ------------------------------------------------------------------- slider

export interface SliderRange {
  /** Default 0. */
  min?: number;
  /** Default 100. */
  max?: number;
  /** Default 1. */
  step?: number;
}

export interface SliderOptions extends SliderRange {
  value: number;
  label?: string;
  focused?: boolean;
  disabled?: boolean;
  color?: Color;
  /** The number at the end. Default the value itself; return "" to hide it. */
  format?: (value: number) => string;
}

function sliderRange(range: SliderRange): { min: number; max: number; step: number } {
  const min = range.min ?? 0;
  return { min, max: Math.max(min, range.max ?? 100), step: range.step && range.step > 0 ? range.step : 1 };
}

/** The nearest value a slider can rest on. */
export function sliderSnap(value: number, range: SliderRange): number {
  const { min, max, step } = sliderRange(range);
  const snapped = min + Math.floor((value - min) / step + 0.5) * step;
  // Tenths added up one at a time drift, and 0.30000000000000004 is not a label.
  return Math.max(min, Math.min(max, Number(snapped.toFixed(10))));
}

/** Arrows by a step, PageUp/PageDown by ten, Home and End to the ends. */
export function sliderKey(value: number, event: KeyEvent, range: SliderRange = {}): number | undefined {
  const { min, max, step } = sliderRange(range);
  switch (event.key) {
    case "left": case "down": return sliderSnap(value - step, range);
    case "right": case "up": return sliderSnap(value + step, range);
    case "pagedown": return sliderSnap(value - step * 10, range);
    case "pageup": return sliderSnap(value + step * 10, range);
    case "home": return min;
    case "end": return max;
  }
  return undefined;
}

interface SliderTrack {
  x: number;
  width: number;
  text: string;
}

function sliderTrack(width: number, options: SliderOptions): SliderTrack {
  const { min, max } = sliderRange(options);
  const format = options.format ?? ((v: number) => String(v));
  const label = options.label ? stringWidth(options.label) + 1 : 0;
  // Wide enough for either end, so the track does not change size as it moves.
  const room = Math.max(stringWidth(format(min)), stringWidth(format(max)));
  const x = Math.min(label, width);
  return { x, width: Math.max(0, width - x - (room > 0 ? room + 1 : 0)), text: room > 0 ? fit(format(options.value), room, "right") : "" };
}

/** The value under a column, for clicks and drags. */
export function sliderValueAt(x: number, width: number, options: SliderOptions): number {
  const track = sliderTrack(width, options);
  const { min, max } = sliderRange(options);
  const t = track.width > 1 ? (x - track.x) / (track.width - 1) : 0;
  return sliderSnap(min + Math.max(0, Math.min(1, t)) * (max - min), options);
}

/** `label ━━━━━●────── 42` */
export function drawSlider(surface: Surface, options: SliderOptions): void {
  if (surface.empty) return;
  const theme = surface.theme;
  const { min, max } = sliderRange(options);
  const track = sliderTrack(surface.width, options);
  const color = options.disabled ? theme.muted : options.color ?? (options.focused ? theme.borderFocused : theme.primary);
  if (options.label) surface.text(0, 0, options.label, { fg: options.focused ? theme.foreground : theme.muted });
  const ratio = max > min ? Math.max(0, Math.min(1, (options.value - min) / (max - min))) : 0;
  const knob = Math.floor(ratio * Math.max(0, track.width - 1) + 0.5);
  for (let x = 0; x < track.width; x++) {
    surface.char(track.x + x, 0, x === knob ? "●" : x < knob ? "━" : "─", {
      fg: x <= knob ? color : theme.border,
      attrs: x === knob && options.focused ? Attr.Bold : 0,
    });
  }
  if (track.text) surface.text(track.x + track.width + 1, 0, track.text, { fg: options.disabled ? theme.muted : theme.foreground });
}

// ------------------------------------------------------------------ choices

export interface Choice {
  label: string;
  /** Shown after the label, muted. */
  hint?: string;
  disabled?: boolean;
}

export interface ChoiceState {
  /** The highlighted choice. */
  index: number;
  /** What is chosen, in the order it was chosen. */
  chosen: number[];
  /** Letters typed so far to jump to a label. */
  typed?: string;
}

export interface ChoiceOptions {
  /** Any number of them, rather than exactly one. */
  multiple?: boolean;
  /** Going past the end comes back at the start. Default true. */
  loop?: boolean;
}

function choose(state: ChoiceState, index: number, multiple: boolean): ChoiceState {
  if (!multiple) return { index, chosen: [index] };
  const chosen = state.chosen.includes(index) ? state.chosen.filter((i) => i !== index) : [...state.chosen, index];
  return { index, chosen };
}

/**
 * Apply one key. Radio buttons choose as the arrows move, as they do
 * everywhere; checkboxes wait for Space. Letters jump to the label they start.
 */
export function choiceKey(
  state: ChoiceState, event: KeyEvent, items: readonly Choice[], options: ChoiceOptions = {},
): ChoiceState | undefined {
  const multiple = options.multiple ?? false;
  const step = (from: number, by: number): ChoiceState => {
    let index = from;
    for (let i = 0; i < items.length; i++) {
      index += by;
      if (options.loop ?? true) index = ((index % items.length) + items.length) % items.length;
      if (index < 0 || index >= items.length) return { ...state, typed: "" };
      if (!items[index].disabled) return multiple ? { ...state, index, typed: "" } : choose(state, index, false);
    }
    return { ...state, typed: "" };
  };
  switch (event.key) {
    case "up": return step(state.index, -1);
    case "down": return step(state.index, 1);
    case "home": return step(-1, 1);
    case "end": return step(items.length, -1);
    case "space": return items[state.index] && !items[state.index].disabled ? choose(state, state.index, multiple) : state;
  }
  if (multiple && event.key === "ctrl+a") {
    const all = items.flatMap((item, i) => (item.disabled ? [] : [i]));
    return { ...state, chosen: state.chosen.length === all.length ? [] : all };
  }
  if (event.ctrl || event.alt || !event.char) return undefined;
  // "d" then "e" looks for "de"; if nothing starts that way, "e" starts over.
  for (const typed of [(state.typed ?? "") + event.char, event.char]) {
    const wanted = typed.toLowerCase();
    const from = typed.length > 1 ? state.index : state.index + 1;
    for (let i = 0; i < items.length; i++) {
      const index = (from + i) % items.length;
      if (items[index].disabled || !items[index].label.toLowerCase().startsWith(wanted)) continue;
      return multiple ? { ...state, index, typed } : { ...choose(state, index, false), typed };
    }
  }
  return { ...state, typed: "" };
}

/** A click on choice `index`. */
export function choiceClick(state: ChoiceState, index: number, items: readonly Choice[], options: ChoiceOptions = {}): ChoiceState {
  return items[index] && !items[index].disabled ? choose(state, index, options.multiple ?? false) : state;
}

export interface ChoicesOptions extends ChoiceOptions {
  items: readonly Choice[];
  state: ChoiceState;
  focused?: boolean;
  color?: Color;
}

/** Which choice is on the first row, so a click can be turned back into one. */
export function choicesOffset(height: number, options: ChoicesOptions): number {
  return resolveOffset(0, options.state.index, height, options.items.length, true);
}

/** Radio buttons, or checkboxes when `multiple`. */
export function drawChoices(surface: Surface, options: ChoicesOptions): void {
  if (surface.empty) return;
  const theme = surface.theme;
  const color = options.color ?? theme.success;
  const offset = choicesOffset(surface.height, options);
  for (let y = 0; y < surface.height; y++) {
    const index = offset + y;
    const item = options.items[index];
    if (!item) break;
    const chosen = options.state.chosen.includes(index);
    const current = (options.focused ?? false) && options.state.index === index;
    const bg = current ? theme.selection : undefined;
    if (current) surface.fillRect(0, y, surface.width, 1, { bg });
    const glyph = options.multiple ? (chosen ? "[✓]" : "[ ]") : chosen ? "(●)" : "( )";
    surface.text(0, y, glyph, { fg: item.disabled ? theme.border : chosen ? color : theme.muted, bg });
    const x = 4 + surface.text(4, y, truncate(item.label, Math.max(0, surface.width - 4)), {
      fg: item.disabled ? theme.border : current ? theme.selectionText : theme.foreground,
      bg,
      attrs: current ? Attr.Bold : 0,
    });
    if (item.hint) surface.text(x + 2, y, truncate(item.hint, Math.max(0, surface.width - x - 2)), { fg: theme.muted, bg });
  }
}

// ---------------------------------------------------------------- text area

interface AreaRow {
  /** String indices of the row in the value. */
  start: number;
  end: number;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Characters with their length in the string. `graphemes` drops what cannot be
 * drawn, so adding up what it returns would lose count of where it is.
 */
function* clusters(text: string): Generator<{ length: number; width: number }> {
  for (const { segment } of segmenter.segment(text)) yield { length: segment.length, width: stringWidth(segment) };
}

/** The value as rows of at most `width` columns, broken after spaces. */
export function textAreaRows(value: string, width: number): AreaRow[] {
  const rows: AreaRow[] = [];
  let lineStart = 0;
  for (const line of value.split("\n")) {
    let start = 0;
    let at = 0;
    let columns = 0;
    let breakAt = -1;
    for (const { length, width: w } of clusters(line)) {
      if (columns + w > width && at > start) {
        const cut = breakAt > start ? breakAt : at;
        rows.push({ start: lineStart + start, end: lineStart + cut });
        start = cut;
        breakAt = -1;
        columns = stringWidth(line.slice(cut, at));
      }
      at += length;
      columns += w;
      if (/\s/.test(line.slice(at - length, at))) breakAt = at;
    }
    rows.push({ start: lineStart + start, end: lineStart + line.length });
    lineStart += line.length + 1;
  }
  return rows;
}

function rowOf(rows: AreaRow[], cursor: number): number {
  // The last row that starts at or before it: a caret at a soft wrap belongs to
  // the start of the next row, where the next letter will go.
  let found = 0;
  rows.forEach((row, i) => {
    if (row.start <= cursor) found = i;
  });
  return found;
}

/** Type or paste several lines. */
export function insertLines(state: TextEditState, text: string): TextEditState {
  return text.replace(/\r\n?/g, "\n").split("\n").reduce((s, line, i) => {
    const at = i === 0 ? s : { value: `${s.value.slice(0, s.cursor)}\n${s.value.slice(s.cursor)}`, cursor: s.cursor + 1 };
    return insertText(at, line);
  }, state);
}

/**
 * Apply one key to a text area `width` columns wide. Everything a text field
 * understands works on the line the caret is on; Enter starts a new one, and up
 * and down move by what is on the screen rather than by what was typed.
 * Undefined when the key is not an editing key.
 */
export function editTextArea(state: TextEditState, event: KeyEvent, width: number): TextEditState | undefined {
  const { value } = state;
  const cursor = Math.max(0, Math.min(state.cursor, value.length));
  switch (event.key) {
    case "enter": return insertLines({ value, cursor }, "\n");
    case "ctrl+home": return { value, cursor: 0 };
    case "ctrl+end": return { value, cursor: value.length };
    case "up": case "down": case "pageup": case "pagedown": {
      const rows = textAreaRows(value, width);
      const from = rowOf(rows, cursor);
      const by = event.key === "up" ? -1 : event.key === "down" ? 1 : event.key === "pageup" ? -10 : 10;
      const to = Math.max(0, Math.min(rows.length - 1, from + by));
      if (to === from) return { value, cursor: by < 0 ? 0 : value.length };
      const column = stringWidth(value.slice(rows[from].start, cursor));
      const row = rows[to];
      let columns = 0;
      let index = row.start;
      for (const { length, width: w } of clusters(value.slice(row.start, row.end))) {
        if (columns + w > column) break;
        columns += w;
        index += length;
      }
      // The end of a wrapped row is the start of the next, so stop one short.
      if (index === row.end && rows[to + 1]?.start === row.end && index > row.start) {
        const before = editText({ value: value.slice(row.start, row.end), cursor: row.end - row.start }, { ...event, key: "left" });
        index = row.start + (before?.cursor ?? 0);
      }
      return { value, cursor: index };
    }
  }
  // A negative start reads as 0, which would find a newline the caret is before.
  const start = cursor === 0 ? 0 : value.lastIndexOf("\n", cursor - 1) + 1;
  const newline = value.indexOf("\n", cursor);
  const end = newline < 0 ? value.length : newline;
  if (cursor === start && start > 0) {
    if (event.key === "left") return { value, cursor: cursor - 1 };
    if (event.key === "backspace" || event.key === "ctrl+h") return { value: value.slice(0, cursor - 1) + value.slice(cursor), cursor: cursor - 1 };
  }
  if (cursor === end && end < value.length) {
    if (event.key === "right") return { value, cursor: cursor + 1 };
    if (event.key === "delete" || event.key === "ctrl+d" || event.key === "ctrl+k") return { value: value.slice(0, cursor) + value.slice(cursor + 1), cursor };
  }
  const line = editText({ value: value.slice(start, end), cursor: cursor - start }, event);
  return line && { value: value.slice(0, start) + line.value + value.slice(end), cursor: start + line.cursor };
}

export interface TextAreaOptions {
  value: string;
  /** Caret, as a string index; defaults to the end. */
  cursor?: number;
  placeholder?: string;
  focused?: boolean;
  color?: Color;
}

/** Columns of text in a text area drawn `width` wide, which is what `editTextArea` wants. */
export function textAreaWidth(width: number): number {
  // A column of padding each side, and the scrollbar.
  return Math.max(1, width - 3);
}

export function drawTextArea(surface: Surface, options: TextAreaOptions): void {
  if (surface.empty) return;
  const theme = surface.theme;
  const bg = elevate(theme, options.focused ? 0.1 : 0.05);
  surface.fillRect(0, 0, surface.width, surface.height, { bg });
  const width = textAreaWidth(surface.width);
  const cursor = Math.max(0, Math.min(options.cursor ?? options.value.length, options.value.length));
  const rows = textAreaRows(options.value, width);
  const caret = rowOf(rows, cursor);
  const offset = resolveOffset(0, caret, surface.height, rows.length, true);
  if (options.value === "" && options.placeholder) {
    surface.text(1, 0, truncate(options.placeholder, width), { fg: theme.muted, bg });
  }
  for (let y = 0; y < surface.height; y++) {
    const row = rows[offset + y];
    if (!row) break;
    surface.text(1, y, options.value.slice(row.start, row.end), { fg: theme.foreground, bg, ellipsis: false });
  }
  if (rows.length > surface.height) drawScrollbar(surface, surface.width - 1, 0, surface.height, rows.length, offset);
  if (options.focused) {
    const x = 1 + stringWidth(options.value.slice(rows[caret].start, cursor));
    surface.styleRect(Math.min(x, surface.width - 1), caret - offset, 1, 1, { bg: options.color ?? theme.cursor, fg: theme.background });
  }
}

// ------------------------------------------------------------- scroll area

export interface ScrollAreaOptions {
  lines: readonly (string | SpanLine)[];
  /** The first line shown, or lines back from the end when `stickToEnd`. Default 0. */
  offset?: number;
  /** Stay at the newest line as lines are added, the way a chat does. */
  stickToEnd?: boolean;
  /** Default true. */
  scrollbar?: boolean;
  fg?: Color;
}

/** Lines that are already wrapped, and a window onto them. Only what shows is drawn. */
export function drawScrollArea(surface: Surface, options: ScrollAreaOptions): void {
  if (surface.empty) return;
  const total = options.lines.length;
  const most = Math.max(0, total - surface.height);
  const offset = Math.max(0, Math.min(most, Math.floor(options.offset ?? 0)));
  const start = options.stickToEnd ? most - offset : offset;
  const bar = (options.scrollbar ?? true) && total > surface.height;
  const width = surface.width - (bar ? 1 : 0);
  const style = { fg: options.fg ?? surface.theme.foreground };
  for (let y = 0; y < surface.height; y++) {
    const line = options.lines[start + y];
    if (line === undefined) break;
    surface.spans(0, y, fitSpans(typeof line === "string" ? [{ text: line }] : line, width), style);
  }
  if (bar) drawScrollbar(surface, surface.width - 1, 0, surface.height, total, start);
}
