/**
 * The invented machine behind `--sim`: the night shift at a small observatory.
 *
 * `stacker` adds up photographs until there is hardly any memory left, just as
 * `aurora` opens. It saves its work and lets go. Then `moonphase` leaks, slowly
 * enough to miss, until it dies, and `archiver` tidies up at dawn.
 */
import { createMemory, observe, type AppReading, type Memory, type Reading } from "./model.ts";

/** Readings in one night; after the last it is dusk again. */
export const NIGHT = 240;
/** Readings already taken when the curtain goes up, so the picture is not blank. */
export const PRELUDE = 40;
/** How often the demo plays a reading. Each covers two seconds, so the night passes four times too fast. */
export const PLAY_MS = 500;
const STEP_MS = 2000;
/** 22:15, when it gets properly dark. */
const DUSK_MS = 80_100_000;
const TOTAL_MIB = 32_768;
/** The kernel and everything else that is not an app. */
const SYSTEM_MIB = 2_300;

interface Part {
  name: string;
  processes: number;
  /** MiB each extra process shares with the first, which must not be counted again. */
  shared: number;
  /** [step, MiB] pairs. The size runs straight from one to the next; outside them it is not running. */
  script: [number, number][];
}

const CAST: Part[] = [
  {
    name: "stacker", processes: 9, shared: 40,
    script: [[0, 1300], [40, 1300], [104, 11400], [116, 11900], [126, 3000], [160, 1400], [239, 1300]],
  },
  { name: "skycam", processes: 1, shared: 0, script: [[0, 2900], [239, 2900]] },
  { name: "starmap", processes: 3, shared: 210, script: [[0, 2600], [239, 2600]] },
  { name: "moonphase", processes: 17, shared: 90, script: [[0, 2400], [60, 2600], [140, 3900], [184, 6200]] },
  { name: "moonphase", processes: 4, shared: 90, script: [[192, 700], [214, 2400], [239, 2400]] },
  { name: "logbook", processes: 48, shared: 900, script: [[0, 2200], [239, 2200]] },
  { name: "aurora", processes: 4, shared: 120, script: [[82, 700], [90, 4300], [150, 4200], [205, 3600]] },
  { name: "archiver", processes: 2, shared: 10, script: [[196, 200], [212, 2700], [232, 1500]] },
  { name: "nightradio", processes: 1, shared: 0, script: [[0, 480], [239, 480]] },
  { name: "domekeeper", processes: 1, shared: 0, script: [[0, 340], [239, 340]] },
  { name: "weathervane", processes: 2, shared: 12, script: [[0, 210], [239, 210]] },
  { name: "shell", processes: 6, shared: 4, script: [[0, 120], [239, 120]] },
  { name: "teatimer", processes: 1, shared: 0, script: [[0, 64], [239, 64]] },
];

/** The size of a part at a step, in MiB, or -1 when it is not running. */
function scripted(script: [number, number][], step: number): number {
  for (let i = 1; i < script.length; i++) {
    const [from, before] = script[i - 1];
    const [to, after] = script[i];
    if (step < from || step > to) continue;
    return before + Math.trunc(((after - before) * (step - from)) / (to - from));
  }
  return -1;
}

/** A wobble of up to one percent, because nothing real sits perfectly still. */
function wobble(mib: number, step: number, part: number): number {
  return Math.floor((mib * ((step * (5 + 2 * part)) % 9)) / 800);
}

function play(part: Part, index: number, step: number): AppReading | null {
  const base = scripted(part.script, step);
  if (base < 0) return null;
  // The camera fills a buffer and empties it, over and over.
  const buffer = part.name === "skycam" ? (step % 24) * 20 : 0;
  const mib = base + buffer + wobble(base, step, index);
  return {
    name: part.name,
    kib: mib * 1024,
    processes: part.processes,
    resident: (mib + part.shared * (part.processes - 1)) * 1024,
  };
}

/** Reading number `step` of the story, which loops forever. */
export function storyReading(step: number): Reading {
  const apps = CAST.map((part, i) => play(part, i, step % NIGHT)).filter((app) => app !== null);
  const held = apps.reduce((sum, app) => sum + app.kib, 0);
  return {
    at: DUSK_MS + step * STEP_MS,
    zone: 0,
    totalKib: TOTAL_MIB * 1024,
    usedKib: held + SYSTEM_MIB * 1024,
    apps,
  };
}

/** The story from the beginning: `steps` readings already in. */
export function storyMemory(steps: number): Memory {
  const memory = createMemory();
  for (let step = 0; step < steps; step++) observe(memory, storyReading(step));
  return memory;
}
