import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "../src/test-app.ts";
import { createAgent } from "../src/agent.ts";
import { parseKey, InputParser } from "../src/input.ts";
import { editText, insertText } from "../src/text-edit.ts";

function form() {
  let count = 0;
  let field = { value: "", cursor: 0 };
  let open = false;
  const app = createTestApp(({ ui }) => {
    ui.text(`日本 count ${count}`);
    ui.button({ label: "Add", onPress: () => { count++; } });
    ui.button({ label: "Off", disabled: true });
    ui.textInput({ label: "Name", value: field.value, cursor: field.cursor });
    ui.textInput({ label: "Key", value: "hunter2", password: true });
    if (open) ui.modal({ title: "Sure?", buttons: [{ label: "Yes", onPress: () => { open = false; } }], onDismiss: () => { open = false; } }, (m) => m.text("really"));
  }, { width: 40, height: 12, quitKeys: ["ctrl+c"] });
  app.app.on("key", (e) => {
    if (e.key === "ctrl+o") open = true;
    else field = editText(field, e) ?? field;
  });
  app.app.on("paste", (e) => { field = insertText(field, e.text); });
  return { app, get count() { return count; }, get open() { return open; } };
}

test("keys, typing, paste and clicks reach the app", () => {
  const f = form();
  f.app.press("enter");
  assert.equal(f.count, 1);
  assert.ok(f.app.contains("count 1"));
  f.app.clickText("Add");
  assert.equal(f.count, 2);
  assert.deepEqual(f.app.find("count"), { x: 5, y: 0 });
  f.app.press("tab", "tab");
  f.app.type("Ab");
  f.app.paste("cd");
  assert.match(f.app.screen(), /Name  Abcd/);
  f.app.press("ctrl+o");
  assert.ok(f.app.contains("really"));
  f.app.press("escape");
  assert.equal(f.open, false);
  f.app.resize(60, 5);
  assert.equal(f.app.app.width, 60);
  f.app.press("ctrl+c");
  assert.equal(f.app.exited, true);
  assert.throws(() => f.app.press("x"), /quit/);
});

test("the app's clock moves only when told", () => {
  const app = createTestApp(({ ui, elapsed }) => ui.text(`t${Math.floor(elapsed / 1000)}`), { width: 10, height: 1 });
  assert.equal(app.screen(), "t0");
  app.advance(5000);
  assert.equal(app.screen(), "t5");
});

test("keys are spelled the way the parser spells them", () => {
  for (const [bytes, key] of [["\x1b[A", "up"], ["\x1b[1;5A", "ctrl+up"], ["\x13", "ctrl+s"], ["x", "x"], ["X", "X"], [" ", "space"], ["+", "+"], ["\x1b[Z", "shift+tab"], ["\x1bx", "alt+x"], ["\r", "enter"]] as const) {
    const real = new InputParser().parse(bytes)[0];
    assert.ok(real.type === "key");
    const ours = parseKey(key);
    assert.deepEqual([ours.key, ours.name, ours.char, ours.ctrl, ours.alt, ours.shift], [real.key, real.name, real.char, real.ctrl, real.alt, real.shift], key);
  }
  assert.throws(() => parseKey("hyper+x"), /Unknown key/);
  assert.throws(() => parseKey("nope"), /Unknown key/);
});

test("an agent reads the controls and uses them", () => {
  const f = form();
  const agent = createAgent(f.app.app, { allow: (step) => step.key !== "ctrl+c" || "ask the user to quit" });
  const { controls, screen } = agent.snapshot();
  assert.deepEqual(controls.map((c) => c.ref), ["button:Add", "button:Off", "textinput:Name", "textinput:Key"]);
  assert.equal(controls[3].value, "[redacted]");
  assert.ok(!JSON.stringify({ controls, screen }).includes("hunter2"));
  const acted = agent.act([
    { action: "click", ref: "button:Add" },
    { action: "focus", ref: "textinput:Name" },
    { action: "type", text: "hi" },
  ]);
  assert.equal(acted.error, undefined);
  assert.equal(f.count, 1);
  assert.equal(acted.snapshot.controls[2].value, "hi");
  assert.equal(acted.snapshot.controls[2].focused, true);
  assert.match(agent.act([{ action: "click", ref: "button:Off" }]).error ?? "", /disabled/);
  assert.match(agent.act([{ action: "press", key: "ctrl+c" }]).error ?? "", /ask the user/);
  assert.match(agent.act([{ action: "click", x: 99, y: 0 }]).error ?? "", /on the screen/);
  assert.match(agent.act([{ action: "click", ref: "button:Gone" }]).error ?? "", /no control/);
  assert.equal(f.app.exited, false);
  f.app.press("ctrl+o");
  assert.ok(!agent.snapshot().controls.some((c) => c.ref === "button:Add"), "behind a dialog");
});
