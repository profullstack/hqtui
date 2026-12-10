/**
 * What the memory screen knows: readings go in, rows, sentences and log lines
 * come out. There is no clock and no randomness in here, and every quantity is
 * a whole number of KiB or milliseconds, so one recorded trace gives the same
 * answers in every language this is ported to.
 */

/** One app at one moment: every process of one program, added up. */
export interface AppReading {
  name: string;
  /** Memory it holds, with pages its processes share counted once where the platform can tell. */
  kib: number;
  processes: number;
  /** What its processes report one by one, shared pages counted every time. */
  resident: number;
}

/** The machine at one moment. */
export interface Reading {
  /** Milliseconds since the epoch. */
  at: number;
  /** Minutes east of UTC, for writing `at` as local time. */
  zone: number;
  totalKib: number;
  usedKib: number;
  apps: AppReading[];
}

export interface LogLine {
  at: number;
  zone: number;
  kind: "up" | "down" | "gone" | "tight" | "full" | "calm";
  text: string;
}

/** One app moving a lot in one direction, which is one line in the log however long it lasts. */
interface Swing {
  direction: 1 | -1;
  from: number;
  fromAt: number;
  best: number;
  /** The size at which it last made real progress, and when. */
  mark: number;
  markAt: number;
  line: LogLine;
}

export interface App {
  name: string;
  kib: number;
  processes: number;
  resident: number;
  /** Recent sizes, oldest first. The last one belongs to the newest reading. */
  trail: number[];
  /** It was not there when watching began, so all of it is growth. */
  opened: boolean;
  /** The extremes since it last settled, which a swing is measured from. */
  low: number;
  lowAt: number;
  high: number;
  highAt: number;
  /** The extremes since it was first seen. */
  most: number;
  least: number;
  /** Change over the last minute, or since it was first seen. */
  change: number;
  swing: Swing | null;
}

/** One column of the history picture. */
export interface Stratum {
  usedKib: number;
  totalKib: number;
  /** The size of the app in each color slot, zero for an empty slot. */
  bands: number[];
  /** Whose colors they were then. A color can pass to another app later. */
  owners: string[];
}

export interface Memory {
  zone: number;
  totalKib: number;
  usedKib: number;
  /** When each recent reading was taken, oldest first. */
  times: number[];
  /** How many readings there have been in all. */
  count: number;
  /** Biggest first. */
  apps: App[];
  strata: Stratum[];
  /** Which app owns each color, "" for none. */
  slots: string[];
  /** 0 roomy, 1 filling up, 2 tight, 3 nearly full. */
  level: number;
  log: LogLine[];
  /** The app the user chose, by name, so it survives reordering. */
  picked: string;
  /** The names on screen and the row that was lit, as of the last frame. */
  listed: string[];
  lit: number;
}

/** How far back "growing" looks. */
export const WINDOW_MS = 60_000;
/** Filling up further off than this is not worth a worry yet. */
const SOON_MS = 900_000;
/** A swing is over once it has gone this long without getting anywhere. */
const QUIET_MS = 20_000;
/** Readings kept, which is also the widest the history picture gets. */
export const KEPT = 240;
const LOG_KEPT = 200;
export const SLOTS = 6;
/** An app keeps its color until it falls out of the biggest eight... */
const SLOT_KEEPERS = 8;
/** ...or one of the biggest five needs it. */
const SLOT_TAKERS = 5;
/** Per mille of the machine at which it fills up, gets tight, and is nearly full. */
export const LEVELS = [700, 850, 940];
/** A level is only left this far below where it began, so it cannot flicker. */
const SLACK = 30;
export const LEVEL_WORDS = ["roomy", "filling up", "tight", "nearly full"];

export function createMemory(): Memory {
  return {
    zone: 0, totalKib: 0, usedKib: 0, times: [], count: 0, apps: [], strata: [],
    slots: new Array(SLOTS).fill(""), level: 0, log: [], picked: "", listed: [], lit: 0,
  };
}

/** Put one reading in. The same reading twice, or an empty one, changes nothing. */
export function observe(memory: Memory, reading: Reading): void {
  if (reading.totalKib <= 0 || reading.apps.length === 0) return;
  if (memory.count > 0 && reading.at === newest(memory)) return;
  memory.zone = reading.zone;
  memory.totalKib = reading.totalKib;
  memory.usedKib = reading.usedKib;
  memory.count++;
  keep(memory.times, reading.at, KEPT);
  observeApps(memory, reading);
  assignSlots(memory);
  keep(memory.strata, stratum(memory), KEPT);
  observeLevel(memory);
}

function keep<T>(list: T[], item: T, limit: number): void {
  list.push(item);
  if (list.length > limit) list.shift();
}

function newest(memory: Memory): number {
  return memory.times[memory.times.length - 1];
}

/** How much change counts as "a lot" here: a fortieth of the machine, within reason. */
export function bigStep(memory: Memory): number {
  return Math.max(65_536, Math.min(1_048_576, Math.floor(memory.totalKib / 40)));
}

function observeApps(memory: Memory, reading: Reading): void {
  const before = new Map(memory.apps.map((app) => [app.name, app]));
  const now: App[] = [];
  for (const entry of reading.apps) {
    const app = before.get(entry.name) ?? newApp(entry, reading.at, memory.count > 1);
    before.delete(entry.name);
    updateApp(memory, app, entry, reading.at);
    now.push(app);
  }
  // Whatever is left was there last time and is not now.
  for (const app of memory.apps) if (before.has(app.name)) farewell(memory, app);
  memory.apps = now.sort(bySize);
}

function newApp(entry: AppReading, at: number, opened: boolean): App {
  const start = opened ? 0 : entry.kib;
  return {
    name: entry.name, kib: entry.kib, processes: 0, resident: 0, trail: [], opened,
    low: start, lowAt: at, high: start, highAt: at, most: entry.kib, least: entry.kib, change: 0, swing: null,
  };
}

function updateApp(memory: Memory, app: App, entry: AppReading, at: number): void {
  app.kib = entry.kib;
  app.processes = entry.processes;
  app.resident = entry.resident;
  app.most = Math.max(app.most, app.kib);
  app.least = Math.min(app.least, app.kib);
  keep(app.trail, app.kib, KEPT);
  app.change = changeOf(memory, app);
  followSwing(memory, app, at);
}

/** Size now, less size a minute ago, or less the oldest size known. */
function changeOf(memory: Memory, app: App): number {
  const base = minuteAgo(memory, app.trail.length);
  if (base >= 0) return app.kib - app.trail[base];
  return app.opened ? app.kib : app.kib - app.trail[0];
}

/** In a list of `length` recent values, the index of the one a minute old, or -1 when none is. */
function minuteAgo(memory: Memory, length: number): number {
  const shift = memory.times.length - length;
  for (let i = length - 1; i >= 0; i--) {
    if (newest(memory) - memory.times[i + shift] >= WINDOW_MS) return i;
  }
  return -1;
}

/** "the last minute", or however much of one there has been. */
export function lately(memory: Memory): string {
  const watched = watchedMs(memory);
  return watched >= WINDOW_MS ? "the last minute" : `the last ${span(watched)}`;
}

/** Biggest first; a tie goes by name. */
function bySize(a: App, b: App): number {
  return b.kib - a.kib || compareNames(a.name, b.name);
}

/** A code point at a time, which is the one order every language agrees on. */
export function compareNames(a: string, b: string): number {
  const left = Array.from(a, (c) => c.codePointAt(0) ?? 0);
  const right = Array.from(b, (c) => c.codePointAt(0) ?? 0);
  for (let i = 0; i < left.length && i < right.length; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return left.length - right.length;
}

// ---------------------------------------------------------------- happenings

function say(memory: Memory, kind: LogLine["kind"], text: string): LogLine {
  const line: LogLine = { at: newest(memory), zone: memory.zone, kind, text };
  keep(memory.log, line, LOG_KEPT);
  return line;
}

function farewell(memory: Memory, app: App): void {
  if (app.kib >= bigStep(memory)) say(memory, "gone", `${app.name} quit holding ${size(app.kib)}`);
}

function followSwing(memory: Memory, app: App, at: number): void {
  if (app.swing) continueSwing(memory, app, app.swing, at);
  if (app.swing) return;
  if (app.kib < app.low) { app.low = app.kib; app.lowAt = at; }
  if (app.kib > app.high) { app.high = app.kib; app.highAt = at; }
  const step = bigStep(memory);
  if (app.kib - app.low >= step) startSwing(memory, app, 1, app.low, app.lowAt, at);
  else if (app.high - app.kib >= step) startSwing(memory, app, -1, app.high, app.highAt, at);
}

function startSwing(memory: Memory, app: App, direction: 1 | -1, from: number, fromAt: number, at: number): void {
  const line = say(memory, direction > 0 ? "up" : "down", "");
  app.swing = { direction, from, fromAt, best: app.kib, mark: app.kib, markAt: at, line };
  line.text = swingText(app.name, app.swing, at);
}

function continueSwing(memory: Memory, app: App, swing: Swing, at: number): void {
  const step = bigStep(memory);
  const ahead = (app.kib - swing.best) * swing.direction;
  if (ahead > 0) {
    swing.best = app.kib;
    swing.line.text = swingText(app.name, swing, at);
  }
  if ((app.kib - swing.mark) * swing.direction >= Math.floor(step / 8)) {
    swing.mark = app.kib;
    swing.markAt = at;
  }
  // Turning round starts again from the far end; running out of steam, from here.
  if (-ahead >= step) settle(app, swing.best, at);
  else if (at - swing.markAt >= QUIET_MS) settle(app, app.kib, at);
}

function settle(app: App, from: number, at: number): void {
  app.swing = null;
  app.low = app.high = from;
  app.lowAt = app.highAt = at;
}

function swingText(name: string, swing: Swing, at: number): string {
  const now = size(swing.best);
  if (swing.from === 0) return `${name} opened, now ${now}`;
  const moved = size(Math.abs(swing.best - swing.from));
  const verb = swing.direction > 0 ? "grew" : "gave back";
  return `${name} ${verb} ${moved} in ${span(at - swing.fromAt)}, now ${now}`;
}

function reached(memory: Memory, slack: number): number {
  const mille = Math.floor((memory.usedKib * 1000) / memory.totalKib);
  return LEVELS.filter((start) => mille >= start - slack).length;
}

function observeLevel(memory: Memory): void {
  const was = memory.level;
  const now = Math.max(reached(memory, 0), Math.min(was, reached(memory, SLACK)));
  memory.level = now;
  const used = `${usedPercent(memory)}% used`;
  if (now > was && now >= 2) say(memory, now === 3 ? "full" : "tight", `Memory is ${LEVEL_WORDS[now]}, ${used}`);
  else if (now < was && now === 2) say(memory, "tight", `Memory is easing, ${used}`);
  else if (now < 2 && was >= 2) say(memory, "calm", `Memory has recovered, ${used}`);
}

// -------------------------------------------------------------------- colors

function assignSlots(memory: Memory): void {
  const keepers = memory.apps.slice(0, SLOT_KEEPERS).map((app) => app.name);
  memory.slots = memory.slots.map((name) => (keepers.includes(name) ? name : ""));
  keepers.slice(0, SLOTS).forEach((name, rank) => {
    if (memory.slots.includes(name)) return;
    let slot = memory.slots.indexOf("");
    if (slot < 0 && rank < SLOT_TAKERS) slot = smallestOwner(memory.slots, keepers);
    if (slot >= 0) memory.slots[slot] = name;
  });
}

/** The slot whose owner comes last in the list. */
function smallestOwner(slots: string[], ranked: string[]): number {
  let found = 0;
  slots.forEach((name, i) => {
    if (ranked.indexOf(name) > ranked.indexOf(slots[found])) found = i;
  });
  return found;
}

function stratum(memory: Memory): Stratum {
  const sizes = new Map(memory.apps.map((app) => [app.name, app.kib]));
  return {
    usedKib: memory.usedKib,
    totalKib: memory.totalKib,
    bands: memory.slots.map((name) => sizes.get(name) ?? 0),
    owners: memory.slots,
  };
}

// ------------------------------------------------------------- what to show

/** The apps whose name contains the filter, biggest first. */
export function matching(memory: Memory, filter: string): App[] {
  const wanted = filter.toLowerCase();
  return memory.apps.filter((app) => app.name.toLowerCase().includes(wanted));
}

/** 1 growing, -1 shrinking, 0 steady: small wobbles are not news. */
export function heading(app: App): -1 | 0 | 1 {
  const floor = Math.max(16_384, Math.min(131_072, Math.floor(app.kib / 20)));
  if (app.change >= floor) return 1;
  return app.change <= -floor ? -1 : 0;
}

/** How long the change column covers: a minute, or less at the start. */
export function watchedMs(memory: Memory): number {
  if (memory.times.length === 0) return 0;
  return Math.min(WINDOW_MS, Math.max(0, newest(memory) - memory.times[0]));
}

/**
 * Work out which row is lit. If the arrows or a click moved the cursor since
 * the last frame, it moved over the list as it was then, so that is the list
 * that says which app was meant. Otherwise the cursor follows the app.
 */
export function followPick(memory: Memory, rows: App[], cursor: number): number {
  if (cursor !== memory.lit && cursor >= 0 && cursor < memory.listed.length) memory.picked = memory.listed[cursor];
  let row = rows.findIndex((app) => app.name === memory.picked);
  if (row < 0) {
    row = Math.max(0, Math.min(memory.lit, rows.length - 1));
    // Filtered out is not forgotten; only an app that has quit loses its place.
    const alive = memory.apps.some((app) => app.name === memory.picked);
    if (!alive && rows[row]) memory.picked = rows[row].name;
  }
  memory.listed = rows.map((app) => app.name);
  memory.lit = row;
  return row;
}

export interface Headline {
  text: string;
  mood: -1 | 0 | 1;
}

/** The app moving the most in one direction, if any is. */
function mover(memory: Memory, direction: -1 | 1): App | undefined {
  let found: App | undefined;
  for (const app of memory.apps) {
    if (heading(app) !== direction) continue;
    if (!found || app.change * direction > found.change * direction) found = app;
  }
  return found;
}

/** The answer to "which app is using my memory, and is it growing?", in a sentence. */
export function headline(memory: Memory): Headline {
  const top = memory.apps[0];
  if (!top) return { text: "Waiting for the first reading.", mood: 0 };
  const when = `in ${lately(memory)}`;
  const grower = mover(memory, 1);
  if (grower) {
    const lead = grower === top ? "is the biggest and still growing" : "is growing";
    return { text: `${grower.name} ${lead}: up ${size(grower.change)} ${when}.`, mood: 1 };
  }
  const biggest = `${top.name} is the biggest at ${size(top.kib)}.`;
  const shrinker = mover(memory, -1);
  if (shrinker) return { text: `${biggest} ${shrinker.name} gave back ${size(-shrinker.change)} ${when}.`, mood: -1 };
  return { text: `${biggest} Nothing is growing.`, mood: 0 };
}

/** When the machine would fill if it carried on like this, or "" if it would not soon. */
export function outlook(memory: Memory): string {
  const base = minuteAgo(memory, memory.strata.length);
  if (base < 0) return "";
  const rise = memory.usedKib - memory.strata[base].usedKib;
  if (rise < Math.floor(memory.totalKib / 100)) return "";
  const elapsed = newest(memory) - memory.times[base];
  const left = Math.floor(((memory.totalKib - memory.usedKib) * elapsed) / rise);
  if (left > SOON_MS) return "";
  // Nobody can say to the second, until it is seconds.
  const about = left < 60_000 ? left : Math.floor(left / 60_000) * 60_000;
  return `full in about ${span(about)} at this pace`;
}

export function usedPercent(memory: Memory): number {
  return percentOf(memory.usedKib, memory.totalKib);
}

/** A whole percentage, rounded half up. */
export function percentOf(part: number, whole: number): number {
  return whole > 0 ? Math.floor((part * 200 + whole) / (whole * 2)) : 0;
}

// -------------------------------------------------------------------- words

const GIB = 1_048_576;

/** KiB as people say it: "512 KiB", "312 MiB", "2.1 GiB". */
export function size(kib: number): string {
  if (kib < 1024) return `${kib} KiB`;
  const mib = Math.floor((kib + 512) / 1024);
  if (mib < 1024) return `${mib} MiB`;
  const gib = tenths(kib, GIB);
  return gib < 10_240 ? `${decimal(gib)} GiB` : `${decimal(tenths(kib, GIB * 1024))} TiB`;
}

/** `kib` in tenths of a unit, rounded half up. */
function tenths(kib: number, unit: number): number {
  return Math.floor((kib * 10 + unit / 2) / unit);
}

function decimal(value: number): string {
  return `${Math.floor(value / 10)}.${value % 10}`;
}

/** Milliseconds as "40s", "4m", "4m 5s" or "2h 3m". */
export function span(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
}

/** A moment as local "hh:mm:ss". */
export function timeOfDay(at: number, zone: number): string {
  const seconds = Math.floor((at + zone * 60_000) / 1000) % 86_400;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}
