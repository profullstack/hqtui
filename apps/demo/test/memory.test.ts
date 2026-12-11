import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderToScreen } from "@profullstack/hqtui/testing";
import { themeList } from "@profullstack/hqtui";
import {
  compareNames, createMemory, followPick, heading, headline, matching, observe, outlook, percentOf, size, span,
  timeOfDay, type Memory,
} from "../src/memory/model.ts";
import { NIGHT, storyMemory, storyReading } from "../src/memory/story.ts";
import { memoryScreen } from "../src/screens/memory.ts";
import { createState, moveSelection, SCREENS, SCREEN_KEYS, type DemoState } from "../src/state.ts";
import { baseSample } from "../src/system/common.ts";
import { fixtureText, memoryFixture } from "../scripts/memory-fixture.ts";

const MIB = 1024;
const GIB = 1024 * MIB;

/** One reading of a 16 GiB machine: seconds, GiB used, and MiB for each app. */
function feed(memory: Memory, seconds: number, usedGib: number, apps: Record<string, number>): void {
  observe(memory, {
    at: seconds * 1000,
    zone: 0,
    totalKib: 16 * GIB,
    usedKib: Math.round(usedGib * GIB),
    apps: Object.entries(apps).map(([name, mib]) => ({ name, kib: mib * MIB, processes: 1, resident: mib * MIB })),
  });
}

function demoState(memory: Memory, source = "simulated"): DemoState {
  const state = createState(baseSample(), source, []);
  state.screen = "memory";
  state.memory = memory;
  return state;
}

function frame(state: DemoState, width = 120, height = 40, theme = "dark") {
  return renderToScreen(({ ui, theme }) => memoryScreen(ui, state, theme), {
    width, height, theme, collapseBorders: state.collapsed,
  });
}

const said = (memory: Memory) => memory.log.map((line) => line.text);

// --------------------------------------------------------------------- model

test("apps are listed biggest first, and ties go by code point", () => {
  const memory = createMemory();
  feed(memory, 0, 4, { b: 100, small: 10, "\u{1F600}": 100, "～": 100, a: 100 });
  assert.deepEqual(memory.apps.map((app) => app.name), ["a", "b", "～", "\u{1F600}", "small"]);
  assert.ok(compareNames("ab", "abc") < 0);
});

test("growth is measured over the last minute, not since the start", () => {
  const memory = createMemory();
  for (let t = 0; t <= 200; t += 10) feed(memory, t, 4, { app: 1000 + t });
  assert.equal(memory.apps[0].change, 60 * MIB);
  assert.equal(heading(memory.apps[0]), 1);
});

test("a small wobble is steady", () => {
  const memory = createMemory();
  feed(memory, 0, 4, { app: 4000 });
  feed(memory, 10, 4, { app: 4100 });
  assert.equal(heading(memory.apps[0]), 0);
  assert.match(headline(memory).text, /Nothing is growing/);
});

test("an app that opens later is all growth", () => {
  const memory = createMemory();
  feed(memory, 0, 4, { old: 900 });
  feed(memory, 2, 5, { old: 900, young: 800 });
  assert.equal(memory.apps[1].change, 800 * MIB);
  assert.deepEqual(said(memory), ["young opened, now 800 MiB"]);
});

test("a long climb is one line in the log, however many readings it takes", () => {
  const memory = createMemory();
  for (let t = 0; t <= 100; t += 2) feed(memory, t, 4, { app: 1000 + t * 40 });
  assert.deepEqual(said(memory), ["app grew 3.9 GiB in 1m 40s, now 4.9 GiB"]);
  assert.equal(memory.log[0].kind, "up");
});

test("a climb, a rest and another climb are two", () => {
  const memory = createMemory();
  let mib = 1000;
  for (let t = 0; t <= 20; t += 2) feed(memory, t, 4, { app: (mib += 100) });
  for (let t = 22; t <= 60; t += 2) feed(memory, t, 4, { app: mib });
  for (let t = 62; t <= 80; t += 2) feed(memory, t, 4, { app: (mib += 100) });
  assert.equal(memory.log.length, 2);
});

test("turning round from growing to shrinking is noticed", () => {
  const memory = createMemory();
  for (let t = 0; t <= 10; t++) feed(memory, t, 4, { app: 1000 + t * 100 });
  for (let t = 11; t <= 20; t++) feed(memory, t, 4, { app: 2000 - (t - 10) * 150 });
  assert.deepEqual(memory.log.map((line) => line.kind), ["up", "down"]);
});

test("an app that quits holding a lot is logged, a small one is not", () => {
  const memory = createMemory();
  feed(memory, 0, 4, { big: 2000, small: 20, other: 5 });
  feed(memory, 2, 4, { other: 5 });
  assert.deepEqual(said(memory), ["big quit holding 2.0 GiB"]);
});

test("the machine getting tight and recovering is logged once each, without flicker", () => {
  const memory = createMemory();
  const used = [8, 13.7, 13.5, 13.7, 13.5, 15.2, 14.9, 14, 12, 8];
  used.forEach((gib, i) => feed(memory, i * 2, gib, { app: 100 }));
  assert.deepEqual(said(memory), [
    "Memory is tight, 86% used", "Memory is nearly full, 95% used",
    "Memory is easing, 88% used", "Memory has recovered, 75% used",
  ]);
});

test("the same reading twice, or an empty one, changes nothing", () => {
  const memory = createMemory();
  feed(memory, 0, 4, { app: 100 });
  const before = JSON.stringify(memory);
  feed(memory, 0, 4, { app: 100 });
  feed(memory, 2, 4, {});
  assert.equal(JSON.stringify(memory), before);
});

test("the outlook only speaks up when memory is really running out", () => {
  const memory = createMemory();
  for (let t = 0; t <= 60; t += 2) feed(memory, t, 8 + t / 30, { app: 100 });
  assert.equal(outlook(memory), "full in about 3m at this pace");
  const calm = createMemory();
  for (let t = 0; t <= 60; t += 2) feed(calm, t, 8, { app: 100 });
  assert.equal(outlook(calm), "");
});

test("an app keeps its color when the order changes", () => {
  const memory = createMemory();
  feed(memory, 0, 4, { a: 900, b: 800, c: 700 });
  feed(memory, 2, 4, { a: 100, b: 800, c: 900 });
  assert.deepEqual(memory.slots.slice(0, 3), ["a", "b", "c"]);
});

test("a big newcomer takes the color of the smallest app that has one", () => {
  const memory = createMemory();
  feed(memory, 0, 4, { a: 600, b: 500, c: 400, d: 300, e: 200, f: 100 });
  feed(memory, 2, 4, { a: 600, b: 500, c: 400, d: 300, e: 200, f: 100, new: 900 });
  assert.ok(memory.slots.includes("new"));
  assert.ok(!memory.slots.includes("f"));
});

test("sizes, times and percentages", () => {
  assert.equal(size(0), "0 KiB");
  assert.equal(size(1023.0), "1023 KiB");
  assert.equal(size(312 * MIB), "312 MiB");
  assert.equal(size(GIB - 1), "1.0 GiB");
  assert.equal(size(2.1 * GIB), "2.1 GiB");
  assert.equal(size(1536 * GIB), "1.5 TiB");
  assert.equal(span(59_999), "59s");
  assert.equal(span(60_000), "1m");
  assert.equal(span(3_723_000), "1h 2m");
  assert.equal(timeOfDay(3_600_000, -30), "00:30:00");
  assert.equal(timeOfDay(90_061_000, 0), "01:01:01");
  assert.equal(percentOf(1, 200), 1);
  assert.equal(percentOf(1, 0), 0);
});

// --------------------------------------------------------------------- picks

test("the pick stays on its app while the list reorders", () => {
  const memory = createMemory();
  feed(memory, 0, 4, { a: 300, b: 200, c: 100 });
  assert.equal(followPick(memory, memory.apps, 0), 0);
  assert.equal(followPick(memory, memory.apps, 1), 1);
  assert.equal(memory.picked, "b");
  feed(memory, 2, 4, { a: 300, b: 50, c: 100 });
  assert.equal(followPick(memory, memory.apps, 1), 2);
  assert.equal(memory.picked, "b");
});

test("a filter hides the pick without forgetting it, and quitting gives it up", () => {
  const memory = createMemory();
  feed(memory, 0, 4, { alpha: 300, beta: 200 });
  followPick(memory, memory.apps, 0);
  followPick(memory, matching(memory, "BET"), 0);
  assert.equal(memory.picked, "alpha");
  assert.equal(followPick(memory, memory.apps, 0), 0);
  feed(memory, 2, 4, { beta: 200, gamma: 100 });
  followPick(memory, memory.apps, 0);
  assert.equal(memory.picked, "beta");
});

test("arrows move the pick on screen, and a click lands on the row under it", () => {
  const state = demoState(storyMemory(60));
  frame(state);
  assert.equal(state.memory.picked, "stacker");
  moveSelection(state, 1);
  frame(state);
  assert.equal(state.memory.picked, "skycam");
  const screen = frame(state);
  const at = screen.find("weathervane");
  assert.ok(at);
  assert.ok(screen.click(at.x, at.y));
  frame(state);
  assert.equal(state.memory.picked, "weathervane");
});

// --------------------------------------------------------------------- story

test("the story loops, stays inside its machine, and gets tight on the way", () => {
  const memory = createMemory();
  for (let step = 0; step < NIGHT * 2; step++) {
    const reading = storyReading(step);
    assert.ok(reading.usedKib < reading.totalKib);
    observe(memory, reading);
  }
  assert.deepEqual(storyReading(7).apps, storyReading(NIGHT + 7).apps);
  const kinds = new Set(memory.log.map((line) => line.kind));
  for (const kind of ["up", "down", "gone", "tight", "full", "calm"] as const) assert.ok(kinds.has(kind), kind);
});

// -------------------------------------------------------------------- screen

test("memory is the last screen and m is its key", () => {
  assert.equal(SCREENS[SCREENS.length - 1], "memory");
  assert.equal(SCREEN_KEYS.memory, "m");
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  assert.match(main, /case "m": state\.screen = "memory"/);
  assert.match(main, /Go to Memory/);
});

test("it draws in every theme, at every size, in both border modes, without throwing", () => {
  const memories = [createMemory(), storyMemory(1), storyMemory(112)];
  for (const { name } of themeList) {
    for (const [width, height] of [[2, 2], [10, 4], [40, 12], [80, 16], [100, 24], [200, 60]]) {
      for (const memory of memories) {
        for (const collapsed of [false, true]) {
          const state = demoState(memory);
          state.collapsed = collapsed;
          frame(state, width, height, name);
        }
      }
    }
  }
});

test("at 80 by 20 the answer, the list, the picture and the log are all there", () => {
  const text = frame(demoState(storyMemory(112)), 80, 16).text();
  for (const part of ["aurora is growing", "stacker", "Layers", "Noticed", "% full, nearly full"]) {
    assert.ok(text.includes(part), part);
  }
});

test("the filter narrows the list and says so when nothing matches", () => {
  const state = demoState(storyMemory(60));
  state.filter = "SKY";
  const text = frame(state).text();
  assert.match(text, /filter: SKY/);
  assert.match(text, /1 skycam|█ skycam/);
  assert.doesNotMatch(text, /teatimer/);
  state.filter = "zzz";
  assert.match(frame(state).text(), /No app has that in its name/);
});

test("with nothing read yet it says so, and invents nothing", () => {
  const text = frame(demoState(createMemory(), "linux /proc")).text();
  assert.match(text, /Waiting for the first reading/);
  assert.doesNotMatch(text, /invented|GiB|%/);
});

test("the conformance fixture is what the screen draws today", () => {
  const file = new URL("../../../ports/conformance/fixtures/demo-memory.json", import.meta.url);
  // Not assert.equal on the whole text: a failure would print megabytes.
  // Git may check it out with Windows line endings.
  const saved = readFileSync(file, "utf8").split(/\r?\n/);
  const now = fixtureText(memoryFixture()).split("\n");
  const at = now.findIndex((line, i) => line !== saved[i]);
  assert.equal(saved.length, now.length);
  assert.equal(at, -1, `line ${at + 1} differs; run bun apps/demo/scripts/native-parity.ts`);
});
