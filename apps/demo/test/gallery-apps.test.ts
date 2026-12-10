import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToScreen, type RenderedScreen } from "@profullstack/hqtui/testing";
import type { KeyEvent } from "@profullstack/hqtui";
import type { Piece } from "../src/gallery/types.ts";
import { seeded } from "../src/gallery/run.ts";
import { assistant } from "../src/gallery/assistant.ts";
import { deploy } from "../src/gallery/deploy.ts";
import { desktop } from "../src/gallery/desktop.ts";
import { finder } from "../src/gallery/finder.ts";
import { graph } from "../src/gallery/graph.ts";
import { logs } from "../src/gallery/logs.ts";
import { ridgeline } from "../src/gallery/ridgeline.ts";
import { rollout } from "../src/gallery/rollout.ts";
import { trace } from "../src/gallery/trace.ts";

/** A piece being used: time passes when told to, and keys are pressed by name. */
function use(piece: Piece, width = 120, height = 36) {
  const running = piece.create(seeded(3));
  let time = 0;
  const held = (): boolean => false;
  const self = {
    running,
    screen: undefined as unknown as RenderedScreen,
    wait(seconds: number) {
      for (let i = 0; i < Math.max(1, Math.round(seconds * 30)); i++) {
        time += 1 / 30;
        const frame = { width, height, time, held };
        running.update?.(1 / 30, frame);
        self.screen = renderToScreen(({ ui, theme }) => running.draw({ ui, theme, ...frame }), { width, height });
      }
      return self.screen;
    },
    press(key: string): boolean {
      const char = key.length === 1 ? key : key === "space" ? " " : undefined;
      const event: KeyEvent = { type: "key", key, name: key, char, ctrl: false, alt: false, shift: false, raw: "" };
      return running.key?.(event) ?? false;
    },
    type(text: string) {
      for (const char of text) assert.ok(self.press(char === " " ? "space" : char), `it used "${char}"`);
    },
  };
  self.wait(1 / 30);
  return self;
}

for (const piece of [desktop, graph, rollout, ridgeline, trace, assistant, logs, finder, deploy]) {
  test(`${piece.name} keeps going at any size`, () => {
    for (const [width, height] of [[1, 1], [2, 2], [10, 5], [60, 20], [200, 60]]) use(piece, width, height).wait(4);
  });

  test(`${piece.name} lets escape through`, () => {
    assert.equal(use(piece).press("escape"), false);
  });
}

for (const piece of [assistant, logs, finder]) {
  test(`${piece.name} types letters, q among them, rather than quitting`, () => {
    const app = use(piece);
    app.type("quick");
    assert.ok(app.wait(0.1).contains("quick"));
  });
}

test("desktop brings the window that was clicked to the front", () => {
  const app = use(desktop, 100, 28);
  const screen = app.wait(3);
  assert.ok(screen.contains("Fix the flaky test"), "the notes can be read from the start");
  const at = screen.find("Today")!;
  screen.click(at.x, at.y);
  assert.match(app.wait(0.1).line(0), /◆\s+Notes/);
});

test("desktop drags a window by its title bar", () => {
  const app = use(desktop);
  const screen = app.wait(3);
  const at = screen.find("Clock")!;
  screen.drag(at.x, at.y, at.x + 20, at.y + 6);
  app.press("tab");
  const now = app.wait(2);
  let y = 1;
  while (!now.line(y).includes("Clock")) y++;
  assert.equal(y, at.y + 6);
});

test("graph says what a package would rebuild", () => {
  const app = use(graph);
  const at = app.wait(4).find(" tokens ")!;
  app.screen.hover(at.x + 2, at.y);
  assert.match(app.wait(0.1).line(0), /tokens\s+change it and \d+ rebuild/);
});

test("rollout rolls back when told to", () => {
  const app = use(rollout);
  app.wait(5);
  assert.ok(app.press("r"));
  assert.ok(app.wait(0.1).contains("health check failed"));
  assert.ok(app.wait(3).contains("rolling back"));
});

test("ridgeline reads the axis under the pointer", () => {
  const app = use(ridgeline);
  app.screen.hover(60, 20);
  assert.ok(app.wait(0.1).contains("% slower"));
});

test("trace names the span under the pointer", () => {
  const app = use(trace);
  const at = app.screen.find("verify session")!;
  app.screen.hover(at.x, at.y);
  const screen = app.wait(0.1);
  assert.ok(screen.contains("scope checkout:write"));
  assert.ok(screen.contains("of its own 11.0 ms"));
});

test("trace zooms at the pointer and drags to pan", () => {
  const app = use(trace);
  const ruler = (): string => app.wait(1).line(2);
  const whole = ruler();
  app.screen.hover(80, 10);
  app.screen.scroll(80, 10, -1);
  app.screen.scroll(80, 10, -1);
  const zoomed = ruler();
  assert.notEqual(zoomed, whole);
  app.screen.drag(80, 10, 60, 10);
  assert.notEqual(ruler(), zoomed);
  app.press("0");
  assert.equal(ruler(), whole);
});

test("logs show only what the filter asks for", () => {
  const app = use(logs);
  app.wait(2);
  app.type("status:2xx path:/api");
  const lines = app.wait(0.5).text().split("\n").slice(2).filter((line) => line.trim() !== "");
  assert.ok(lines.length > 5);
  for (const line of lines) {
    assert.match(line, /\s2\d\d\s/);
    assert.ok(line.includes("/api"));
  }
});

test("logs hold still while scrolled back, and follow again from the end", () => {
  const app = use(logs);
  app.screen.scroll(40, 12, -1);
  const line = app.wait(0.1).line(10);
  const later = app.wait(3);
  assert.equal(later.line(10), line);
  assert.ok(later.contains("new"));
  app.press("end");
  assert.ok(app.wait(0.1).contains("live"));
});

test("finder narrows on every key and widens on backspace", () => {
  const app = use(finder);
  app.type("paymfo");
  const screen = app.wait(0.5);
  assert.ok(screen.contains("PaymentForm"));
  const count = (): number => Number(/([\d,]+) of 12,000/.exec(app.wait(0.5).text())![1].replace(",", ""));
  const narrow = count();
  app.press("backspace");
  app.press("backspace");
  assert.ok(count() > narrow);
});

test("finder finds the same things typed quickly or slowly", () => {
  const quick = use(finder);
  const slow = use(finder);
  for (const char of "cartrow") {
    quick.press(char);
    slow.press(char);
    slow.wait(0.3);
  }
  const total = (app: typeof quick): string => /[\d,]+ of 12,000/.exec(app.wait(1).text())![0];
  assert.equal(total(quick), total(slow));
});

test("finder opens what is chosen", () => {
  const app = use(finder);
  app.type("order");
  app.press("down");
  app.press("enter");
  assert.match(app.wait(0.3).text(), /(Opened|Ran) /);
});

test("assistant asks its own question, answers it and offers more", () => {
  const app = use(assistant);
  assert.ok(app.wait(4.5).contains("read_trace"));
  assert.ok(app.wait(8).contains("one query for"));
  app.press("down");
  app.press("enter");
  assert.ok(app.wait(6).contains("turns away"), "the second choice was asked");
});

test("assistant owns up when it does not know", () => {
  const app = use(assistant);
  app.type("sing a song");
  app.press("enter");
  assert.ok(app.wait(4).contains("not a model"));
});

test("assistant takes a click on a choice", () => {
  const app = use(assistant);
  const at = app.wait(12).find("Is it safe to ship?")!;
  app.screen.click(at.x, at.y);
  assert.ok(app.wait(5).contains("With the usual care") || app.screen.contains("with the usual care"));
});

test("deploy asks, works and is done once the summary has been seen", () => {
  const app = use(deploy, 80, deploy.inline!);
  app.press("down");
  assert.ok(app.press("q"));
  app.press("enter");
  app.press("enter");
  app.wait(0.1);
  app.type("quiet fix");
  app.press("enter");
  app.wait(0.1);
  assert.equal(app.running.done?.(), false);
  const screen = app.wait(14);
  assert.equal(app.running.done?.(), true);
  for (const said of ["production", "warm cache", "quiet fix", "9 of 9 healthy", "Live https://example.com"]) {
    assert.ok(screen.contains(said), said);
  }
  assert.ok(!/choose|enter/.test(screen.text()), "no hints are left in the transcript");
});
