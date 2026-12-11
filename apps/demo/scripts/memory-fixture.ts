/**
 * The memory screen's conformance fixture: one recorded trace of readings, and
 * what the screen draws at several moments along it. A port feeds the first
 * `readings` of the trace to its own model, sets `picked`, `filter`, `logBack`
 * (the log pane's offset) and `source`, draws one frame, and must get the same cells.
 */
import { renderToScreen, type RenderedScreen } from "@profullstack/hqtui/testing";
import { createMemory, observe, type Reading } from "../src/memory/model.ts";
import { NIGHT, storyReading } from "../src/memory/story.ts";
import { memoryScreen } from "../src/screens/memory.ts";
import { createState, pane } from "../src/state.ts";
import { baseSample } from "../src/system/common.ts";

/** What the screen depends on besides the readings. */
interface Moment {
  readings: number;
  picked: string;
  filter: string;
  logBack: number;
  source: string;
}

export interface MemoryCase extends Moment {
  width: number;
  height: number;
  theme: string;
  collapsed: boolean;
  text: string;
  hashes: number[];
}

export interface MemoryFixture {
  trace: Reading[];
  cases: MemoryCase[];
}

const MOMENTS: Moment[] = [
  { readings: 0, picked: "", filter: "", logBack: 0, source: "linux /proc" },
  { readings: 25, picked: "", filter: "", logBack: 0, source: "linux /proc" },
  { readings: 112, picked: "moonphase", filter: "", logBack: 0, source: "simulated" },
  { readings: 221, picked: "starmap", filter: "AR", logBack: 4, source: "simulated" },
  // Past the end of the night, so every list that is cut to a length has been.
  { readings: 300, picked: "stacker", filter: "", logBack: 0, source: "simulated" },
];
const SIZES = [[80, 30], [120, 40], [168, 46], [200, 60]];
const THEMES = ["dark", "dracula", "nord"];

/** FNV-1a over every cell of each row: glyph, colors and attributes. */
export function hashRows(frame: RenderedScreen, width: number, height: number): number[] {
  const hashes: number[] = [];
  for (let y = 0; y < height; y++) {
    let h = 2166136261;
    const add = (v: number) => { h = Math.imul(h ^ v, 16777619) >>> 0; };
    for (let x = 0; x < width; x++) {
      const c = frame.cell(x, y);
      for (const b of new TextEncoder().encode(c.char)) add(b);
      add(0);
      for (const v of [c.fg, c.bg, c.attrs]) for (let i = 0; i < 4; i++) add((v >>> (i * 8)) & 255);
    }
    hashes.push(h);
  }
  return hashes;
}

function draw(trace: Reading[], moment: Moment, width: number, height: number, theme: string, collapsed: boolean): MemoryCase {
  const state = createState(baseSample(), moment.source, []);
  state.screen = "memory";
  state.collapsed = collapsed;
  state.filter = moment.filter;
  state.memory = createMemory();
  for (const reading of trace.slice(0, moment.readings)) observe(state.memory, reading);
  state.memory.picked = moment.picked;
  pane(state, "memory.apps", 0);
  pane(state, "memory.log", state.memory.log.length, "log").offset = moment.logBack;
  const frame = renderToScreen(
    ({ ui, theme }) => memoryScreen(ui, state, theme),
    { width, height, theme, collapseBorders: collapsed },
  );
  return { ...moment, width, height, theme, collapsed, text: frame.text(), hashes: hashRows(frame, width, height) };
}

export function memoryFixture(): MemoryFixture {
  const trace = Array.from({ length: NIGHT + 60 }, (_, step) => storyReading(step));
  const cases: MemoryCase[] = [];
  for (const moment of MOMENTS) {
    for (const theme of THEMES) {
      for (const [width, height] of SIZES) {
        for (const collapsed of [false, true]) cases.push(draw(trace, moment, width, height, theme, collapsed));
      }
    }
  }
  return { trace, cases };
}

/** One reading or case to a line, so a difference in the file says which one changed. */
export function fixtureText(fixture: MemoryFixture): string {
  const lines = (items: unknown[]) => items.map((item) => JSON.stringify(item)).join(",\n");
  return `{"trace":[\n${lines(fixture.trace)}\n],"cases":[\n${lines(fixture.cases)}\n]}\n`;
}
