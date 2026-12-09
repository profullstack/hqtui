import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderToScreen } from "@profullstack/hqtui/testing";
import { createSystemSimulation } from "../src/simulation.ts";
import { createState, focusPane, moveSelection, type DemoState } from "../src/state.ts";
import { MemoryTracker, appName, groupApps, scenario, scenarioTracker, type AppMemory } from "../src/memory.ts";
import { memoryScreen } from "../src/screens/index.ts";

const GIB = 1024 ** 3;
const app = (name: string, gib: number): AppMemory => ({ name, bytes: gib * GIB, processes: 1, largest: gib * GIB });

function stateAt(seconds: number): DemoState {
  const state = createState(createSystemSimulation({ seed: 1 }).current(), "simulated", []);
  state.screen = "memory";
  state.memory = scenarioTracker(seconds);
  state.memoryNow = seconds;
  return state;
}

function draw(state: DemoState, width = 150, height = 40) {
  return renderToScreen(({ ui, theme }) => memoryScreen(ui, state, theme), { width, height });
}

test("processes are grouped into the app they belong to", () => {
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const helper = "/Applications/Google Chrome.app/Contents/Frameworks/X.app/Contents/MacOS/Helper --type=renderer";
  const apps = groupApps([
    { name: "Google", command: chrome, rss: 100 },
    { name: "Helper", command: helper, rss: 300 },
    { name: "node", command: "node a.js", rss: 50 },
    { name: "[kthreadd]", command: "[kthreadd]", rss: 0 },
  ]);
  assert.deepEqual(apps, [
    { name: "Google Chrome", bytes: 400, processes: 2, largest: 300 },
    { name: "node", bytes: 50, processes: 1, largest: 50 },
  ]);
});

test("what an app's processes share is counted once", () => {
  const backend = { name: "postgres", command: "postgres", rss: 900, shared: 800 };
  assert.deepEqual(groupApps([backend, backend, { ...backend, rss: 1000 }]), [
    { name: "postgres", bytes: 100 + 100 + 200 + 800, processes: 3, largest: 1000 },
  ]);
});

test("a bundle in an argument is not the app, and titles and login shells lose their marks", () => {
  assert.equal(appName("vim", "vim /Applications/Foo.app/Contents/Info.plist"), "vim");
  assert.equal(appName("vim", "/usr/bin/vim /Applications/Foo.app/Contents/Info.plist"), "vim");
  assert.equal(appName("nginx:", "nginx: worker process"), "nginx");
  assert.equal(appName("-zsh", "-zsh"), "zsh");
  assert.equal(appName("next-server (v1", "next-server (v16.4.3)"), "next-server");
  assert.equal(appName("node-MainThread", "node a.js"), "node");
  assert.equal(appName("(sd-pam)", "(sd-pam)"), "(sd-pam)");
});

test("a growing app is logged once, with the amount it grew by", () => {
  const { events } = scenarioTracker(20, 1);
  assert.deepEqual(events.map((e) => e.kind), ["up", "high", "up", "crit"]);
  assert.match(events[0].text, /^▲ chrome \+2\.[23] GiB$/);
  assert.equal(events[1].text, "● load nominal → high");
});

test("an app that quits is logged as shrinking, and can be logged again later", () => {
  const tracker = new MemoryTracker();
  const other = app("sh", 1);
  const at = (t: number, apps: AppMemory[]) => tracker.record(t, { total: 32 * GIB, used: 8 * GIB, apps }, "");
  for (let t = 0; t < 5; t++) at(t, [app("ffmpeg", 2), other]);
  for (let t = 5; t < 15; t++) at(t, [other]);
  assert.deepEqual(tracker.events.map((e) => e.text), ["▼ ffmpeg -2.0 GiB"]);
  for (let t = 15; t < 20; t++) at(t, [app("ffmpeg", 2), other]);
  assert.deepEqual(tracker.events.map((e) => e.kind), ["down", "up"]);
});

test("apps that share pages can add up to more than is in use", () => {
  const tracker = new MemoryTracker();
  tracker.record(0, { total: 8 * GIB, used: 3 * GIB, apps: [app("a", 2), app("b", 2)] }, "");
  const rows = tracker.rows(0);
  assert.deepEqual(rows.map((r) => r.name), ["a", "b", "system"]);
  assert.equal(rows[2].bytes, 0);
});

test("readings are interpolated, and history is bounded", () => {
  const tracker = new MemoryTracker();
  tracker.record(0, { total: 8 * GIB, used: 2 * GIB, apps: [] }, "");
  tracker.record(2, { total: 8 * GIB, used: 4 * GIB, apps: [] }, "");
  assert.equal(tracker.used(1), 3 * GIB);
  assert.equal(tracker.used(-5), 2 * GIB);
  assert.equal(tracker.used(99), 4 * GIB);
  for (let t = 3; t < 500; t++) tracker.record(t, { total: 8 * GIB, used: t, apps: [] }, "");
  assert.equal(tracker.used(0), 468, "older than the window reads as the oldest sample kept");
});

test("the script ends where it began", () => {
  const total = (t: number) => scenario(t).used / GIB;
  assert.ok(Math.abs(total(0) - total(44.9)) < 0.2);
});

test("the cursor stays on its app when the ranking changes under it", () => {
  const state = stateAt(1);
  draw(state);
  focusPane(state, "memory.apps");
  moveSelection(state, 8);
  draw(state);
  const name = state.memoryCursor.name;
  state.memory = scenarioTracker(22);
  state.memoryNow = 22;
  assert.equal(name, "node");
  const screen = draw(state);
  assert.equal(state.memoryCursor.name, "node");
  assert.notEqual(state.panes["memory.apps"].selected, 8, "node overtook something");
  assert.match(screen.text(), /node · 4 processes/);
});

test("the screen names the app that is growing", () => {
  const text = draw(stateAt(9)).text();
  assert.match(text, /HIGH 9\d%/);
  assert.match(text, /chrome 3\d%/);
  assert.match(text, /▲ \+2\.\d/);
  assert.match(text, /growing · \+2\.\d GiB in 4 s/);
  assert.match(text, /▲ chrome \+2\.\d GiB/);
});

test("it draws with no data, no match and almost no room", () => {
  const empty = stateAt(1);
  empty.memory = new MemoryTracker();
  assert.match(draw(empty).text(), /All quiet/);
  const filtered = stateAt(1);
  filtered.filter = "nothing-called-this";
  assert.match(draw(filtered).text(), /filter: nothing/);
  for (const [w, h] of [[80, 20], [40, 12], [20, 6], [2, 2]]) draw(stateAt(9), w, h);
});

/** The ports draw this screen from the same trace and must match it cell for cell. */
test("the shared fixture is what this screen draws today", () => {
  const url = new URL("../../../ports/conformance/fixtures/demo-memory.json", import.meta.url);
  const fixture = JSON.parse(readFileSync(url, "utf8"));
  assert.ok(fixture.cases.length > 0);
  for (const c of fixture.cases) {
    const state = createState(createSystemSimulation({ seed: 1 }).current(), "simulated", []);
    state.screen = "memory";
    state.collapsed = c.collapsed;
    state.memoryNow = c.now;
    for (const s of fixture.trace) if (s.time <= c.now) state.memory.record(s.time, s, s.clock);
    const screen = renderToScreen(({ ui, theme }) => memoryScreen(ui, state, theme), {
      width: c.width, height: c.height, theme: c.theme, collapseBorders: c.collapsed,
    });
    assert.equal(screen.text(), c.text, `${c.theme} ${c.width}x${c.height} at ${c.now}s`);
  }
});
