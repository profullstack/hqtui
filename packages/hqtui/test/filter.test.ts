import { test } from "node:test";
import assert from "node:assert/strict";
import { LineFilter, findMatch, fuzzyFilter, fuzzyMatch, highlightMatches } from "../src/filter.ts";
import { Keymap } from "../src/keymap.ts";
import type { KeyEvent } from "../src/input.ts";

test("matching ignores case until the query has a capital", () => {
  assert.deepEqual(findMatch("An Error", "error"), { start: 3, end: 8 });
  assert.equal(findMatch("an error", "Error"), null);
  assert.equal(findMatch("anything", ""), null);
});

test("a letter that lowercases to two does not shift what is highlighted", () => {
  assert.deepEqual(findMatch("İstanbul trip", "trip"), { start: 9, end: 13 });
});

test("every match is highlighted and nothing is lost", () => {
  const line = highlightMatches("go to Go", "go", { bold: true });
  assert.deepEqual(line.map((s) => [s.text, s.bold ?? false]), [["go", true], [" to ", false], ["Go", true]]);
});

test("fuzzy matching prefers the start of words and whole runs", () => {
  const files = ["src/domain.ts", "src/mail/send.ts", "src/main.ts", "docs/maintain.md"];
  assert.equal(fuzzyFilter(files, "main")[0], "src/main.ts");
  assert.deepEqual(fuzzyMatch("src/main.ts", "mts")?.indices, [4, 9, 10]);
  assert.equal(fuzzyMatch("abc", "cb"), null);
  assert.deepEqual(fuzzyFilter(files, " "), files);
});

test("a filter reads a slice at a time and finishes", () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}`);
  const filter = new LineFilter();
  assert.equal(filter.update(lines, "99", 400), false);
  assert.equal(filter.update(lines, "99", 400), false);
  assert.equal(filter.update(lines, "99", 400), true);
  assert.equal(filter.count, 19);
  assert.equal(lines[filter.at(0)], "line 99");
});

test("typing more, typing less, and new lines all keep the right answer", () => {
  const lines = Array.from({ length: 300 }, (_, i) => `row ${i}`);
  const filter = new LineFilter();
  const expected = (query: string) => lines.filter((line) => line.includes(query)).length;
  for (const query of ["1", "12", "1", "", "2", "29", "7"]) {
    while (!filter.update(lines, query, 64)) { /* keep reading */ }
    assert.equal(filter.count, query === "" ? lines.length : expected(query), `"${query}"`);
  }
  lines.push("row 777");
  filter.update(lines, "7");
  assert.equal(filter.count, expected("7"));
});

const key = (name: string, ctrl = false): KeyEvent =>
  ({ type: "key", name, key: ctrl ? `ctrl+${name}` : name, ctrl, alt: false, shift: false, raw: "" });

test("an inner scope takes a key before the global one", () => {
  let editing = false;
  const keys = new Keymap([
    { keys: "q", action: "quit", help: "Quit" },
    { keys: ["x", "delete"], action: "remove", help: "Remove", scope: "list" },
    { keys: "q", action: "close", help: "Close", scope: "dialog" },
    { keys: "ctrl+s", action: "save", help: "Save", when: () => editing },
  ]);
  assert.equal(keys.match(key("q")), "quit");
  assert.equal(keys.match(key("q"), ["dialog"]), "close");
  assert.equal(keys.match(key("x")), undefined);
  assert.equal(keys.match(key("delete"), ["list"]), "remove");
  assert.equal(keys.match(key("s", true)), undefined);
  editing = true;
  assert.equal(keys.match(key("s", true)), "save");
  assert.deepEqual(keys.help(["dialog"]), [
    { keys: "q", help: "Close" }, { keys: "ctrl+s", help: "Save" },
  ]);
  keys.setScope("global", false);
  assert.equal(keys.match(key("q")), undefined);
});
