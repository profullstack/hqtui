/**
 * Vectors for the toolkit: motion, filtering, keymaps, Markdown, pixels and
 * form controls. Separate from generate.ts so that adding to one does not
 * rewrite the other's fixtures.
 *
 *   bun ports/conformance/generate-kit.ts
 *
 * Two conventions keep a fixture readable in every language. A position in a
 * string is given as the text before it, because "index 7" means something
 * different in UTF-16, UTF-8 and code points. Floats are compared to 1e-6.
 */
import { writeFileSync } from "node:fs";
import { FrameBuffer } from "../../packages/hqtui/src/buffer.ts";
import { hex, rgb } from "../../packages/hqtui/src/color.ts";
import { findMatch, fuzzyFilter, fuzzyMatch, highlightMatches, LineFilter } from "../../packages/hqtui/src/filter.ts";
import { createSprite, drawPixels, drawSprite, PixelCanvas, Tilemap, overlaps } from "../../packages/hqtui/src/graphics/pixels.ts";
import type { KeyEvent } from "../../packages/hqtui/src/input.ts";
import { Keymap, type Binding } from "../../packages/hqtui/src/keymap.ts";
import { markdownLines } from "../../packages/hqtui/src/markdown-view.ts";
import { easings, FixedStep, Spring, Transition, type EasingName } from "../../packages/hqtui/src/motion.ts";
import { spanStyle } from "../../packages/hqtui/src/richtext.ts";
import { createSurface, type Surface } from "../../packages/hqtui/src/surface.ts";
import { resolveTheme, themes } from "../../packages/hqtui/src/theme.ts";
import { cellText } from "../../packages/hqtui/src/unicode.ts";
import * as W from "../../packages/hqtui/src/widgets/index.ts";

const theme = themes.dark;

/** A cell as [text, fg, bg, attrs], each row run-length encoded as [count, ...cell]. */
function cells(width: number, height: number, draw: (surface: Surface) => void, name = "dark"): unknown {
  const t = resolveTheme(name);
  const buffer = new FrameBuffer(width, height);
  buffer.clear(t.background, t.foreground);
  draw(createSurface(buffer, t));
  const rows: unknown[][] = [];
  for (let y = 0; y < height; y++) {
    const row: [number, string, number, number, number][] = [];
    for (let x = 0; x < width; x++) {
      const i = buffer.index(x, y);
      const cell = [cellText(buffer.chars[i]), buffer.fg[i], buffer.bg[i], buffer.attrs[i]] as const;
      const last = row[row.length - 1];
      if (last && cell.every((v, k) => last[k + 1] === v)) last[0]++;
      else row.push([1, ...cell]);
    }
    rows.push(row);
  }
  return { width, height, theme: name, rows };
}

const key = (k: string): KeyEvent => {
  const name = k === "+" ? k : k.split("+").pop()!;
  const plain = name === k;
  return {
    type: "key", name, key: k, ctrl: k.startsWith("ctrl+"), alt: k.startsWith("alt+"), shift: k.startsWith("shift+"), raw: "",
    char: plain && [...name].length === 1 ? name : k === "space" ? " " : undefined,
  };
};

// ------------------------------------------------------------------- motion

function motion() {
  const springs = [
    { options: {}, steps: [["to", 10], ["update", 0.1], ["update", 0.1], ["to", -5], ["update", 0.05], ["update", 0.5], ["update", 1]] },
    { options: { stiffness: 400, damping: 8, mass: 2 }, steps: [["to", 1], ["update", 0.016], ["update", 0.016], ["update", 0.3], ["update", 9]] },
    { options: { precision: 1 }, steps: [["to", 100], ["update", 0.2], ["update", 0.2], ["update", 0.4], ["set", 3], ["update", 1], ["update", -1]] },
  ] as { options: object; steps: ["to" | "set" | "update", number][] }[];
  const transitions = [
    ...Object.keys(easings).map((easing) => ({
      options: { duration: 1, easing: easing as EasingName },
      steps: [["to", 10], ["update", 0.25], ["update", 0.25], ["to", 10], ["update", 0.25], ["to", 0], ["update", 0.5], ["update", 2]],
    })),
    { options: { duration: 0 }, steps: [["to", 4], ["update", 0], ["set", 1], ["update", 1]] },
  ] as { options: object; steps: ["to" | "set" | "update", number][] }[];
  const run = (thing: Spring | Transition, steps: ["to" | "set" | "update", number][]) =>
    steps.map(([op, value]) => {
      thing[op](value);
      return { op, value, at: thing.value, moving: thing.moving };
    });
  return {
    easings: Object.entries(easings).map(([name, ease]) => ({ name, at: [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1].map((t) => [t, ease(t)]) })),
    springs: springs.map(({ options, steps }) => ({ options, steps: run(new Spring(0, options), steps) })),
    transitions: transitions.map(({ options, steps }) => ({ options, steps: run(new Transition(0, options), steps) })),
    fixedSteps: [
      { rate: 60, most: 0.25, updates: [0.01, 0.02, 0.1, 5, -1, 0.004] },
      { rate: 10, most: 1, updates: [0.05, 0.06, 0.25, 0.7] },
    ].map(({ rate, most, updates }) => {
      let ticks = 0;
      const clock = new FixedStep(() => { ticks++; }, rate, most);
      return { rate, most, updates: updates.map((seconds) => { const alpha = clock.update(seconds); return { seconds, ticks, alpha }; }) };
    }),
  };
}

// ------------------------------------------------------------------- filter

function filter() {
  const TEXTS = ["src/main.ts", "src/mail/send.ts", "docs/maintain.md", "An Error: ERROR", "fooBar baz", "日本語 text", "", "aaaa", "İstanbul trip"];
  const QUERIES = ["main", "error", "Error", "ERROR", "fb", "本", "a", "aa", "ts", "zz", "", "trip", "src ma"];
  const LINES = Array.from({ length: 200 }, (_, i) => `row ${i} ${i % 7 === 0 ? "Fizz" : "plain"}`);
  return {
    find: TEXTS.flatMap((text) => QUERIES.map((query) => {
      const m = findMatch(text, query);
      return { text, query, match: m && { before: text.slice(0, m.start), matched: text.slice(m.start, m.end) } };
    })),
    highlight: TEXTS.flatMap((text) => ["a", "error", "aa", ""].map((query) => ({
      text, query, spans: highlightMatches(text, query, { bold: true }).map((s) => [s.text, s.bold ?? false]),
    }))),
    fuzzy: TEXTS.flatMap((text) => QUERIES.map((query) => {
      const m = fuzzyMatch(text, query);
      return { text, query, match: m && { score: m.score, before: m.indices.map((i) => text.slice(0, i)) } };
    })),
    fuzzyFilter: QUERIES.map((query) => ({ query, items: TEXTS, out: fuzzyFilter(TEXTS, query) })),
    lines: LINES,
    lineFilter: (() => {
      const f = new LineFilter();
      return ["1", "12", "fizz", "Fizz", "", "row 19"].flatMap((query) => [60, 60, 100].map((budget) => {
        const done = f.update(LINES, query, budget);
        return { query, budget, done, count: f.count, first: f.count ? f.at(0) : null, last: f.count ? f.at(f.count - 1) : null };
      }));
    })(),
  };
}

// ------------------------------------------------------------------- keymap

function keymap() {
  const bindings: Binding[] = [
    { keys: "q", action: "quit", help: "Quit" },
    { keys: ["x", "delete"], action: "remove", help: "Remove", scope: "list" },
    { keys: "q", action: "close", help: "Close", scope: "dialog" },
    { keys: "ctrl+s", action: "save", help: "Save" },
    { keys: ["up", "k"], action: "up", scope: "list" },
    { keys: ["x", "e"], action: "edit", help: "Edit" },
  ];
  const at = (disabled: string[]) => {
    const map = new Keymap(bindings);
    for (const scope of disabled) map.setScope(scope, false);
    return map;
  };
  const cases: { scopes: string[]; disabled: string[] }[] = [
    { scopes: [], disabled: [] }, { scopes: ["list"], disabled: [] }, { scopes: ["dialog", "list"], disabled: [] },
    { scopes: ["list"], disabled: ["global"] }, { scopes: ["global", "list"], disabled: [] }, { scopes: ["nowhere"], disabled: [] },
  ];
  return {
    bindings,
    cases: cases.map(({ scopes, disabled }) => ({
      scopes, disabled,
      matches: ["q", "x", "delete", "ctrl+s", "up", "k", "e", "z"].map((k) => ({ key: k, action: at(disabled).match(key(k), scopes) ?? null })),
      help: at(disabled).help(scopes),
    })),
  };
}

// ----------------------------------------------------------------- markdown

const DOCUMENT = `# A *title* that is long enough to wrap
Some **bold**, *italic*, ~~gone~~, \`code\` and ***both***.
A [link](https://hqtui.com) and <b>html</b> and snake_case and 2 * 3.

## Lists
- one
- two that goes on for long enough to wrap
  carried on
  - deeper
    - deepest
1. first
2) second
- [x] done
- [ ] not done

> quoted **text**
> - with a list

\`\`\`ts
if (x) {
    return "日本語 a long line of code";
}
\`\`\`

| Name | Size | Where |
|:-----|-----:|:-----:|
| alpha | 10 | **here** |
| a name long enough to wrap | 2000 | \\| |

---
The end.`;

function markdown() {
  const SOURCES = [
    DOCUMENT, DOCUMENT.slice(0, 190), DOCUMENT.slice(0, 430), "", "   ", "\n\n\n", "***", "****", "**a", "`a", "``a`b``", "[a](b", "![pic](x.png)",
    "[same](same)", "a\\*b\\*c", "_under_ __strong__ in_word_s", "> > nested", "- a\n\n- b", "```\nunclosed", "~~~\ntildes\n~~~", "#nothing\n####### seven",
    "| a |\n|---|", "a | b\n--|--\n1 | 2 | 3", "tab\there", "#  spaced  ##",
  ];
  return SOURCES.flatMap((source) => [60, 24, 5].map((width) => ({
    source, width, theme: "dark",
    // Every style resolved: [text, fg or 0, bg or 0, attrs].
    lines: markdownLines(source, width, theme).map((line) => line.map((span) => {
      const s = spanStyle(span);
      return [span.text, s.fg ?? 0, s.bg ?? 0, s.attrs ?? 0];
    })),
  })));
}

// ------------------------------------------------------------------- pixels

const RED = hex("#ff4040");
const GREEN = hex("#40ff40");
const BLUE = hex("#4040ff");
const SPRITE = { rows: [" rr ", "rggr", "r b", "rr"], palette: { r: RED, g: GREEN, b: BLUE } };
const MAP = { rows: ["########", "#   .  #", "#  ##  #", "#@     #", "########"], size: 8 };

function pixels() {
  type Op = [string, ...number[]];
  const scenes: { name: string; width: number; height: number; ops: Op[] }[] = [
    { name: "set", width: 6, height: 3, ops: [["set", 0, 0, RED, 1], ["set", 0, 1, BLUE, 1], ["set", 1, 1, GREEN, 1], ["set", 2, 4, RED, 1], ["set", 3, 2, RED, 1], ["set", 3, 3, RED, 1], ["set", -1, 0, RED, 1], ["set", 0.9, 5.2, GREEN, 1]] },
    { name: "alpha", width: 4, height: 2, ops: [["fillRect", 0, 0, 4, 4, BLUE, 1], ["set", 1, 1, RED, 0.5], ["fillRect", 2, 0, 9, 2, GREEN, 0.25], ["set", 0, 3, RED, 0]] },
    { name: "add", width: 4, height: 2, ops: [["add", 0, 0, RED, 1], ["add", 0, 0, RED, 0.5], ["add", 1, 1, BLUE, 0.3], ["fillRect", 2, 2, 2, 2, GREEN, 1], ["add", 2, 2, RED, 0.7]] },
    { name: "line", width: 16, height: 6, ops: [["line", 0, 0, 15, 11, RED, 1], ["line", 15, 0, 0, 5, GREEN, 1], ["line", -4, 8, 20, 6, BLUE, 1], ["line", 3, 3, 3, 3, RED, 1]] },
    { name: "disc", width: 20, height: 8, ops: [["disc", 8, 8, 6, RED, 1], ["disc", 12.5, 6.5, 3.5, GREEN, 0.5], ["disc", 0, 0, 2, BLUE, 1]] },
    { name: "clear", width: 3, height: 2, ops: [["set", 0, 0, RED, 1], ["clear", BLUE], ["set", 1, 1, 0, 1]] },
    { name: "sprite", width: 14, height: 4, ops: [["sprite", 1, 1, 0], ["sprite", 8.5, 2.4, 1], ["sprite", -2, -2, 0]] },
    { name: "map", width: 24, height: 12, ops: [["map", 0, 0], ["sprite", 10, 10, 0]] },
    { name: "map-scrolled", width: 24, height: 12, ops: [["map", 20.5, 13]] },
  ];
  const sprite = createSprite(SPRITE.rows, SPRITE.palette);
  const tiles = { "#": { solid: true, color: BLUE }, ".": { sprite } };
  const image = { width: 3, height: 2, data: [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 128, 10, 20, 30, 255, 0, 0, 0, 0, 200, 100, 50, 255] };
  const moves: { body: [number, number, number, number]; by: [number, number] }[] = [
    { body: [8, 24, 6, 6], by: [3, 0] }, { body: [16, 26, 6, 6], by: [0, 99] }, { body: [16, 26, 6, 6], by: [99, -3] }, { body: [16, 26, 6, 6], by: [-99, -99] },
    { body: [18, 10, 6, 5], by: [2.5, 20.25] }, { body: [18, 8, 6, 6], by: [0, 0] }, { body: [40, 16, 8, 8], by: [-30, 1] },
  ];
  return {
    sprite: SPRITE,
    map: { ...MAP, tiles: [{ char: "#", solid: true, color: BLUE, sprite: false }, { char: ".", solid: false, color: null, sprite: true }] },
    scenes: scenes.map(({ name, width, height, ops }) => ({
      name, ops,
      result: cells(width, height, (surface) => {
        const px = new PixelCanvas(width, height * 2);
        const map = new Tilemap(MAP.rows, tiles, MAP.size);
        for (const [op, ...n] of ops) {
          if (op === "set") px.set(n[0], n[1], n[2], n[3]);
          else if (op === "add") px.add(n[0], n[1], n[2], n[3]);
          else if (op === "fillRect") px.fillRect(n[0], n[1], n[2], n[3], n[4], n[5]);
          else if (op === "line") px.line(n[0], n[1], n[2], n[3], n[4], n[5]);
          else if (op === "disc") px.disc(n[0], n[1], n[2], n[3], n[4]);
          else if (op === "clear") px.clear(n[0]);
          else if (op === "sprite") drawSprite(px, sprite, n[0], n[1], n[2] === 1);
          else if (op === "map") map.draw(px, n[0], n[1]);
        }
        drawPixels(surface, px);
      }),
    })),
    images: [[6, 2], [9, 5], [2, 1], [1, 1]].map(([width, height]) => ({
      image, width, height,
      result: cells(width, height, (surface) => {
        const px = new PixelCanvas(width, height * 2);
        px.image({ ...image, data: new Uint8Array(image.data) });
        drawPixels(surface, px);
      }),
    })),
    /** shader: rgb(x * 10, y * 20, floor(time * 30)) */
    shader: { time: 2, result: cells(5, 2, (surface) => shaderScene(surface)) },
    moves: moves.map(({ body: [x, y, width, height], by }) => {
      const body = { x, y, width, height };
      const hit = new Tilemap(MAP.rows, tiles, MAP.size).move(body, by[0], by[1]);
      return { body: [x, y, width, height], by, hit, x: body.x, y: body.y };
    }),
    find: new Tilemap(MAP.rows, tiles, MAP.size).find("@"),
    follow: [[0, 0], [30, 20], [99, 99]].map(([x, y]) => ({ x, y, width: 20, height: 16, at: new Tilemap(MAP.rows, tiles, MAP.size).follow(x, y, 20, 16) })),
    overlaps: [[0, 0, 2, 2, 1, 1, 2, 2], [0, 0, 2, 2, 2, 0, 2, 2], [0, 0, 9, 9, 3, 3, 1, 1]].map((n) => ({
      a: n.slice(0, 4), b: n.slice(4),
      out: overlaps({ x: n[0], y: n[1], width: n[2], height: n[3] }, { x: n[4], y: n[5], width: n[6], height: n[7] }),
    })),
  };
}

function shaderScene(surface: Surface): void {
  const px = new PixelCanvas(surface.width, surface.height * 2);
  for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) px.set(x, y, rgb(x * 10, y * 20, 60));
  drawPixels(surface, px);
}

// -------------------------------------------------------------------- forms

function forms() {
  const items = [{ label: "Alpha", hint: "first" }, { label: "Beta", disabled: true }, { label: "Delta" }, { label: "Dog" }, { label: "日本語" }];
  const KEYS = ["down", "down", "space", "up", "up", "end", "space", "home", "d", "o", "x", "ctrl+a", "ctrl+a", "enter", "space"];
  const AREAS = ["hello brave world", "one\ntwo\n\nthree", "a".repeat(25), "日本語日本語日本語", "a b  c   d", "", "\n", "🚀🚀🚀🚀 ok"];
  const EDITS: { value: string; before: string; width: number; keys: string[] }[] = [
    { value: "hello brave world", before: "h", width: 10, keys: ["down", "down", "down", "up", "home", "end", "x", "enter", "y", "backspace", "backspace"] },
    { value: "one\ntwo\n\nthree", before: "one\nt", width: 10, keys: ["home", "left", "right", "delete", "backspace", "ctrl+k", "ctrl+k", "down", "pagedown", "ctrl+w", "ctrl+u", "ctrl+home", "ctrl+end", "f5"] },
    { value: "日本語日本語日本語", before: "日本", width: 6, keys: ["down", "down", "up", "right", "left", "space", "delete"] },
    { value: "", before: "", width: 8, keys: ["up", "down", "backspace", "delete", "a", "enter", "b", "up", "up"] },
  ];
  const slider = (o: object) => ({ value: 42, ...o });
  const SLIDERS = [slider({}), slider({ label: "vol", focused: true }), slider({ value: 0, min: -5, max: 5, label: "x" }), slider({ value: 5, max: 5, disabled: true }), slider({ value: 0.3, max: 1, step: 0.1 })];
  return {
    sliderKeys: [{ min: 0, max: 100, step: 1 }, { min: 0, max: 1, step: 0.1 }, { min: -10, max: 10, step: 3 }].flatMap((range) =>
      [range.min, (range.min + range.max) / 2, range.max].map((value) => ({
        range, value,
        out: ["left", "right", "up", "down", "pageup", "pagedown", "home", "end", "x"].map((k) => [k, W.sliderKey(value, key(k), range) ?? null]),
      }))),
    sliders: SLIDERS.flatMap((options) => [30, 12, 3].map((width) => ({
      options, width,
      result: cells(width, 1, (s) => W.drawSlider(s, options)),
      valueAt: [-3, 0, 5, 11, 29, 99].map((x) => [x, W.sliderValueAt(x, width, options)]),
    }))),
    choices: [{ multiple: false }, { multiple: true }, { multiple: true, loop: false }, { multiple: false, loop: false }].map((options) => {
      let state: W.ChoiceState = { index: 0, chosen: [] };
      return {
        items, options,
        steps: KEYS.map((k) => {
          const next = W.choiceKey(state, key(k), items, options);
          state = next ?? state;
          return { key: k, handled: next !== undefined, index: state.index, chosen: state.chosen };
        }),
        clicks: [0, 1, 4, 9].map((index) => ({ index, chosen: W.choiceClick({ index: 0, chosen: [0] }, index, items, options).chosen })),
      };
    }),
    choiceDraws: [true, false].flatMap((multiple) => [true, false].flatMap((focused) => [[24, 5], [24, 2], [9, 5]].map(([width, height]) => {
      const options = { items, multiple, focused, state: { index: 3, chosen: multiple ? [0, 3] : [3] } };
      return { options, offset: W.choicesOffset(height, options), result: cells(width, height, (s) => W.drawChoices(s, options)) };
    }))),
    areaRows: AREAS.flatMap((value) => [10, 6, 1].map((width) => ({ value, width, rows: W.textAreaRows(value, width).map((r) => value.slice(r.start, r.end)) }))),
    areaEdits: EDITS.map(({ value, before, width, keys }) => {
      let state = { value, cursor: before.length };
      return {
        value, before, width,
        steps: keys.map((k) => {
          const next = W.editTextArea(state, key(k), width);
          state = next ?? state;
          return { key: k, handled: next !== undefined, value: state.value, before: state.value.slice(0, state.cursor) };
        }),
      };
    }),
    insert: ["x", "a\nb", "a\r\nb\rc", "\n\n", "tab\tok"].map((text) => {
      const out = W.insertLines({ value: "[]", cursor: 1 }, text);
      return { text, value: out.value, before: out.value.slice(0, out.cursor) };
    }),
    areas: [["", ""], ["hello brave world", "hel"], ["1\n2\n3\n4\n5\n6", "1\n2\n3\n4\n5\n"], ["日本語日本語", "日本語"]].flatMap(([value, before]) =>
      [true, false].map((focused) => ({
        value, before, focused, placeholder: "Say something",
        result: cells(12, 3, (s) => W.drawTextArea(s, { value, cursor: before.length, focused, placeholder: "Say something" })),
      }))),
    scrollAreas: [{}, { offset: 3 }, { offset: 99 }, { stickToEnd: true }, { stickToEnd: true, offset: 2 }, { scrollbar: false }].flatMap((options) => [4, 12].map((height) => {
      const lines = Array.from({ length: 10 }, (_, i) => `line ${i} 日本語 long`);
      return { lines, options, result: cells(12, height, (s) => W.drawScrollArea(s, { lines, ...options })) };
    })),
  };
}

const out = { motion: motion(), filter: filter(), keymap: keymap(), markdown: markdown(), pixels: pixels(), forms: forms() };
// One vector to a line: a diff of it is readable, and it is a third the size.
const text = `{\n${Object.entries(out).map(([name, value]) => `"${name}": ${JSON.stringify(value)}`).join(",\n")}\n}\n`;
writeFileSync(new URL("fixtures/kit.json", import.meta.url), text);
console.log(`kit.json, ${Math.round(text.length / 1024)} KiB`);
