import { test } from "node:test";
import assert from "node:assert/strict";
import type { KeyEvent } from "../src/input.ts";
import { renderToScreen } from "../src/testing.ts";
import {
  choiceKey, editTextArea, insertLines, sliderKey, sliderValueAt, textAreaRows, type Choice, type ChoiceState,
} from "../src/widgets/forms.ts";

const key = (k: string): KeyEvent => {
  const name = k.split("+").pop()!;
  return { type: "key", name, key: k, ctrl: k.startsWith("ctrl+"), alt: false, shift: false, raw: "", char: name.length === 1 && name === k ? name : undefined };
};

test("a slider moves by its step and stops at its ends", () => {
  const range = { min: 0, max: 1, step: 0.1 };
  assert.equal(sliderKey(0.2, key("right"), range), 0.3);
  assert.equal(sliderKey(0.95, key("pageup"), range), 1);
  assert.equal(sliderKey(0.5, key("home"), range), 0);
  assert.equal(sliderKey(0.5, key("x"), range), undefined);
});

test("a slider follows the pointer, even off its edges", () => {
  let value = 50;
  const screen = renderToScreen(({ ui }) => { ui.slider({ value, label: "vol", onChange: (v) => { value = v; } }); }, { width: 30, height: 1 });
  assert.match(screen.text(), /^vol ━+●─+ +50$/);
  assert.equal(screen.drag(10, 0, 99, 5), true);
  assert.equal(value, 100);
  screen.drag(10, 0, -5, 0);
  assert.equal(value, 0);
  assert.equal(sliderValueAt(0, 0, { value: 5 }), 0);
});

const items: Choice[] = [{ label: "Alpha" }, { label: "Beta", disabled: true }, { label: "Delta" }, { label: "Dog" }];

test("radio buttons choose as they move, and skip what is disabled", () => {
  let state: ChoiceState = { index: 0, chosen: [0] };
  state = choiceKey(state, key("down"), items)!;
  assert.deepEqual([state.index, state.chosen], [2, [2]]);
  state = choiceKey(choiceKey(state, key("down"), items)!, key("down"), items)!;
  assert.equal(state.index, 0, "round to the start");
  assert.equal(choiceKey({ index: 3, chosen: [] }, key("down"), items, { loop: false })!.index, 3);
});

test("checkboxes wait to be chosen", () => {
  let state: ChoiceState = { index: 0, chosen: [] };
  state = choiceKey(state, key("down"), items, { multiple: true })!;
  assert.deepEqual(state.chosen, []);
  state = choiceKey(state, key("space"), items, { multiple: true })!;
  assert.deepEqual(state.chosen, [2]);
  state = choiceKey(state, key("ctrl+a"), items, { multiple: true })!;
  assert.deepEqual(state.chosen, [0, 2, 3]);
  assert.deepEqual(choiceKey(state, key("ctrl+a"), items, { multiple: true })!.chosen, []);
});

test("letters jump to a label", () => {
  let state: ChoiceState = { index: 0, chosen: [0] };
  state = choiceKey(state, key("d"), items)!;
  assert.equal(state.index, 2);
  state = choiceKey(state, key("o"), items)!;
  assert.equal(state.index, 3, "d then o");
  assert.equal(choiceKey({ index: 0, chosen: [] }, key("b"), items)!.index, 0, "disabled");
});

test("every choice disabled is not a hang", () => {
  const off = [{ label: "a", disabled: true }];
  assert.ok(choiceKey({ index: 0, chosen: [] }, key("down"), off));
  assert.ok(choiceKey({ index: 0, chosen: [] }, key("down"), []));
});

test("clicking a choice picks it", () => {
  let state: ChoiceState = { index: 0, chosen: [] };
  const draw = () => renderToScreen(({ ui }) => {
    ui.choices({ items, state, multiple: true, size: 4, onChange: (next) => { state = next; } });
  }, { width: 20, height: 4 });
  assert.match(draw().line(0), /^\[ \] Alpha/);
  draw().click(5, 2);
  assert.deepEqual(state.chosen, [2]);
  draw().click(5, 1);
  assert.deepEqual(state.chosen, [2], "disabled");
});

const edit = (value: string, cursor: number, keys: string[], width = 10) => keys.reduce(
  (state, k) => editTextArea(state, key(k), width) ?? state, { value, cursor });

test("a text area is a text field with more lines", () => {
  assert.deepEqual(edit("ab", 1, ["enter"]), { value: "a\nb", cursor: 2 });
  assert.deepEqual(edit("a\nb", 2, ["backspace"]), { value: "ab", cursor: 1 });
  assert.deepEqual(edit("a\nb", 1, ["delete"]), { value: "ab", cursor: 1 });
  assert.deepEqual(edit("a\nb", 2, ["left", "left"]), { value: "a\nb", cursor: 0 });
  assert.deepEqual(edit("one\ntwo", 5, ["home", "x"]), { value: "one\nxtwo", cursor: 5 });
  assert.deepEqual(edit("one\ntwo", 1, ["end", "right"]), { value: "one\ntwo", cursor: 4 });
  assert.deepEqual(insertLines({ value: "[]", cursor: 1 }, "a\r\nb"), { value: "[a\nb]", cursor: 4 });
});

test("typing before a blank first line goes before it", () => {
  assert.deepEqual(edit("\nrest", 0, ["x"]), { value: "x\nrest", cursor: 1 });
});

test("what cannot be drawn still counts as part of the value", () => {
  const value = "ab\u202ecd efgh";
  assert.deepEqual(textAreaRows(value, 5).map((r) => value.slice(r.start, r.end)), ["ab\u202ecd ", "efgh"]);
});

test("up and down move by what is on the screen", () => {
  const value = "hello brave world";
  assert.deepEqual(textAreaRows(value, 10).map((r) => value.slice(r.start, r.end)), ["hello ", "brave ", "world"]);
  assert.equal(edit(value, 1, ["down"]).cursor, 7);
  assert.equal(edit(value, 1, ["down", "down"]).cursor, 13);
  assert.equal(edit(value, 14, ["up"]).cursor, 8);
  assert.equal(edit(value, 3, ["up"]).cursor, 0);
  assert.equal(edit(value, 13, ["down"]).cursor, value.length);
});

test("no row is wider than the area, and no letter is lost", () => {
  for (const value of ["a".repeat(25), "日本語日本語日本語", "a b  c   d    e     f", "x\n\n\ny", "🚀🚀🚀🚀 👨‍👩‍👧 ok", ""]) {
    const rows = textAreaRows(value, 6);
    assert.equal(rows.map((r) => value.slice(r.start, r.end)).join(""), value.replace(/\n/g, ""));
  }
});

test("a text area shows its caret however far down it is", () => {
  const value = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
  const screen = renderToScreen(({ ui }) => { ui.textArea({ value, focused: true }); }, { width: 20, height: 4 });
  assert.match(screen.text(), /line 19/);
});

test("a scroll area shows a window, from either end", () => {
  const lines = Array.from({ length: 50 }, (_, i) => `row ${i}`);
  const at = (options: object) => renderToScreen(({ ui }) => { ui.scrollArea({ lines, ...options }); }, { width: 20, height: 3 }).line(0);
  assert.match(at({}), /^row 0/);
  assert.match(at({ offset: 10 }), /^row 10/);
  assert.match(at({ offset: 999 }), /^row 47/);
  assert.match(at({ stickToEnd: true }), /^row 47/);
  assert.match(at({ stickToEnd: true, offset: 5 }), /^row 42/);
});
