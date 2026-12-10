import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { confirm, multiselect, progress, select, spinner, text } from "../src/prompt.ts";

function io(tty = true) {
  const input = Object.assign(new PassThrough(), { isTTY: tty, isRaw: false, raw: [] as boolean[], setRawMode(on: boolean) { this.isRaw = on; this.raw.push(on); return this; } });
  const output = Object.assign(new PassThrough(), { isTTY: tty, columns: 40, rows: 20 });
  let out = "";
  output.on("data", (chunk) => { out += chunk; });
  return {
    input, written: () => out,
    options: { input: input as unknown as NodeJS.ReadStream, output: output as unknown as NodeJS.WriteStream },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const plain = (s: string) => s.replace(/\x1b\[[?0-9;]*[a-zA-Z]/g, "");

test("text: edits, validates, and leaves raw mode", async () => {
  const t = io();
  const answer = text({ message: "Name", validate: (v) => (v === "no" ? "Not that" : undefined), ...t.options });
  t.input.write("no\r");
  await tick();
  assert.match(plain(t.written()), /Not that/);
  t.input.write("\x7f\x7fyes\r");
  assert.equal(await answer, "yes");
  assert.deepEqual(t.input.raw, [true, false]);
  assert.match(plain(t.written()), /Name {2}yes\n$/);
  assert.match(t.written(), /\x1b\[\?25h$/);
});

test("what is typed ahead answers the next question", async () => {
  const t = io();
  t.input.write("one\rtwo\ry");
  assert.equal(await text({ message: "A", ...t.options }), "one");
  assert.equal(await text({ message: "B", ...t.options }), "two");
  assert.equal(await confirm({ message: "C", ...t.options }), true);
});

test("cancelled, or out of input, is null", async () => {
  for (const bytes of ["\x03", "\x1b"]) {
    const t = io();
    t.input.write(bytes);
    assert.equal(await text({ message: "A", ...t.options }), null);
  }
  const t = io(false);
  t.input.end("last\n");
  assert.equal(await text({ message: "A", ...t.options }), "last");
  assert.equal(await text({ message: "B", ...t.options }), null);
});

test("a password is never written", async () => {
  const t = io();
  t.input.write("hunter2\r");
  assert.equal(await text({ message: "Key", password: true, ...t.options }), "hunter2");
  assert.ok(!t.written().includes("hunter2"));
});

test("select: skips disabled, finds as you type", async () => {
  const items = ["Apple", "Banana", "Cherry"].map((label, i) => ({ value: i, label, disabled: i === 1 }));
  let t = io();
  t.input.write("\x1b[B\r");
  assert.equal(await select({ message: "Fruit", items, ...t.options }), 2);
  t = io();
  t.input.write("\x1b[A\r");
  assert.equal(await select({ message: "Fruit", items, ...t.options }), 2);
  t = io();
  t.input.write("zzz\r\x7f\x7f\x7fapp\r");
  assert.equal(await select({ message: "Fruit", items, initial: 2, ...t.options }), 0);
});

test("multiselect: space, all, required", async () => {
  const items = ["a", "b", "c"].map((label) => ({ value: label, label }));
  let t = io();
  const answer = multiselect({ message: "Pick", items, required: true, ...t.options });
  t.input.write("\r");
  await tick();
  assert.match(plain(t.written()), /at least one/);
  t.input.write("\x1b[B \x1b[B \r");
  assert.deepEqual(await answer, ["b", "c"]);
  t = io();
  t.input.write("\x01\r");
  assert.deepEqual(await multiselect({ message: "Pick", items, ...t.options }), ["a", "b", "c"]);
});

test("confirm: a pasted y is not an answer", async () => {
  const t = io();
  t.input.write("\x1b[200~y\x1b[201~\x1b[C\r");
  assert.equal(await confirm({ message: "Sure", ...t.options }), false);
});

test("progress writes only its last line to a pipe", async () => {
  const t = io(false);
  const busy = spinner({ message: "Working", output: t.options.output });
  busy.update("Still working");
  busy.stop("Done\x1b[2J");
  busy.fail("twice");
  const bar = progress({ message: "Copying", total: 4, output: t.options.output });
  bar.set(2);
  bar.fail();
  await tick();
  assert.match(t.written(), /^\S Done\[2J\n\S Copying\n$/);
});

test("a long message never wraps", async () => {
  const t = io();
  t.input.write("y");
  await confirm({ message: "日本".repeat(40), ...t.options });
  for (const line of plain(t.written()).split(/[\r\n]+/)) assert.ok([...line].length <= 40);
});
