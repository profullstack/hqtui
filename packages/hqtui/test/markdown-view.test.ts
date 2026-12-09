import { test } from "node:test";
import assert from "node:assert/strict";
import { Attr } from "../src/buffer.ts";
import { markdownLines, markdownSpans } from "../src/markdown-view.ts";
import { spanText, spanWidth } from "../src/richtext.ts";
import { themes } from "../src/theme.ts";
import { renderToScreen } from "../src/testing.ts";

const lines = (source: string, width = 40) => markdownLines(source, width, themes.dark).map((l) => spanText(l).trimEnd());
const spans = (source: string) => markdownSpans(source, themes.dark).map((s) => [s.text, s.attrs ?? 0]);

test("emphasis inside a line", () => {
  assert.deepEqual(spans("a **b** *c* ~~d~~ ***e***"), [
    ["a ", 0], ["b", Attr.Bold], [" ", 0], ["c", Attr.Italic], [" ", 0], ["d", Attr.Strike], [" ", 0], ["e", Attr.Bold | Attr.Italic],
  ]);
  assert.deepEqual(spans("**bold with *both* in it**").map(([t, a]) => [t, a]), [
    ["bold with ", Attr.Bold], ["both", Attr.Bold | Attr.Italic], [" in it", Attr.Bold],
  ]);
});

test("things that look like emphasis and are not", () => {
  for (const text of ["snake_case_name", "2 * 3 * 4", "__init", "a ** b", "\\*literal\\*", "5*"]) {
    const out = markdownSpans(text, themes.dark);
    assert.equal(out.map((s) => s.text).join(""), text.replace(/\\\*/g, "*"));
    assert.ok(out.every((s) => !s.attrs), text);
  }
});

test("code is literal, and a link shows where it goes", () => {
  assert.deepEqual(spans("`a *b*`").map(([t]) => t), ["a *b*"]);
  assert.equal(spans("[docs](https://hqtui.com)").map(([t]) => t).join(""), "docs (https://hqtui.com)");
  assert.equal(spans("<b>x</b>").map(([t]) => t).join(""), "<b>x</b>");
});

test("a document", () => {
  assert.deepEqual(lines("# Title\nSome text\nthat goes on.\n\n- one\n- two\n  - deep\n1. first\n- [x] done\n- [ ] not\n\n> quoted\n\n---"), [
    "Title", "", "Some text that goes on.", "", "• one", "• two", "  ◦ deep", "1. first", "☑ done", "☐ not", "",
    "▌ quoted", "", "─".repeat(40),
  ]);
});

test("long items wrap under their own text", () => {
  assert.deepEqual(lines("- alpha beta gamma delta", 14), ["• alpha beta", "  gamma delta"]);
});

test("code blocks keep their spaces and are cut rather than reflowed", () => {
  const out = lines("```ts\nif (x) {\n  return   1;\n}\n```\nafter", 14);
  assert.deepEqual(out, ["ts", " if (x) {", "   return   1;".slice(0, 13), " ;", " }", "", "after"]);
});

test("a table fits the width it is given", () => {
  const source = "| Name | Size |\n|:--|--:|\n| alpha | 10 |\n| a long name that wraps | 2 |";
  for (const width of [60, 30, 18]) {
    const out = markdownLines(source, width, themes.dark);
    assert.ok(out.every((line) => spanWidth(line) <= width), `at ${width}`);
    assert.match(spanText(out[0]), /^┌.*┐$/);
  }
  assert.match(lines(source, 60)[3], /│ alpha +│ +10 │/);
});

test("half a message is still a message", () => {
  const source = "# Hi\n\nSome **bold** and `code`.\n\n```js\nlet x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n> q";
  for (let n = 0; n <= source.length; n++) {
    for (const line of markdownLines(source.slice(0, n), 20, themes.dark)) {
      assert.ok(spanWidth(line) <= 20, `${n}: ${spanText(line)}`);
    }
  }
});

test("hostile input does not hang", () => {
  const started = Date.now();
  for (const bad of ["*".repeat(3000), "[".repeat(3000), "`".repeat(3001), "_a".repeat(2000), "> ".repeat(300) + "x", "|".repeat(2000) + "\n|-|"]) {
    markdownLines(bad, 40, themes.dark);
  }
  assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
});

test("ui.markdown draws it, and sticks to the end of a stream", () => {
  const source = Array.from({ length: 30 }, (_, i) => `- item ${i}`).join("\n");
  const screen = renderToScreen(({ ui }) => { ui.markdown(source, { stickToEnd: true }); }, { width: 20, height: 5 });
  assert.match(screen.text(), /item 29/);
  assert.doesNotMatch(screen.text(), /item 2\b/);
});
