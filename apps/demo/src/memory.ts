// Derived from ram, https://github.com/cesarferreira/ram
// Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
/**
 * Which app is eating the memory, and which is growing right now.
 *
 * Derived from ram by Cesar Ferreira (MIT),
 * https://github.com/cesarferreira/ram. This file is the model alone, with no
 * drawing and no clock of its own: every time is passed in, so a recorded trace
 * renders the same frame in every language the demo is ported to.
 */

/** Every process of one app, added up. */
export interface AppMemory {
  name: string;
  bytes: number;
  processes: number;
  /** What its largest single process holds. */
  largest: number;
}

export interface MemorySnapshot {
  total: number;
  used: number;
  apps: AppMemory[];
}

export type Load = "nominal" | "high" | "crit";

export interface MemoryEvent {
  /** Tracker time, for the typing-in effect. */
  born: number;
  clock: string;
  kind: "up" | "down" | Load;
  text: string;
}

const GIB = 1024 ** 3;
export const HIGH = 0.85;
export const CRIT = 0.95;
/** Seconds the delta column and the sparklines look back. */
export const TREND_SPAN = 4;
/** Seconds the chart reaches back. */
export const CHART_SPAN = 20;
/** Growth over TREND_SPAN that counts as an event. */
export const HOT = 0.5 * GIB;
/**
 * The screen is drawn this far behind the newest sample, so there is always a
 * sample on both sides to interpolate between: the bars glide instead of
 * stepping once a second, with no animation state to keep.
 */
export const LAG = 1;
const KEEP = 30;
const MAX_EVENTS = 100;
export const SYSTEM = "system";

export function loadOf(ratio: number): Load {
  return ratio >= CRIT ? "crit" : ratio >= HIGH ? "high" : "nominal";
}

/**
 * The app a process belongs to. On macOS that is the outermost `.app` bundle
 * its executable sits in, so Chrome's helpers count as Chrome; elsewhere it is
 * the name the process table already shows.
 */
export function appName(name: string, command: string): string {
  // Only the executable counts: a bundle named in a later argument is a file
  // being opened, not the app doing the opening.
  const bundle = /^\/(?:(?! -| \/).)*?([^/]+)\.app\/Contents\//.exec(command);
  const app = bundle ? bundle[1] : name;
  // Login shells ("-zsh"), titles ("nginx: worker"), and names the kernel cut
  // short mid-title ("next-server (v1") or a runtime added to ("node-MainThread").
  return app.replace(/^-/, "").replace(/:$/, "").replace(/ \(.*$/, "").replace(/-MainThread$/, "") || name || "-";
}

/** One process, as a collector reads it. */
export interface ProcessMemory {
  name: string;
  command: string;
  /** Resident bytes. */
  rss: number;
  /** How much of `rss` it shares with other processes, where that is known. */
  shared?: number;
}

/**
 * Processes grouped into apps. Kernel threads hold nothing and are left out.
 *
 * What an app's processes share is counted once, not once each. Resident size
 * alone has every postgres backend holding all of shared_buffers, and 500 of
 * them holding several times the memory in the machine.
 */
export function groupApps(processes: Iterable<ProcessMemory>): AppMemory[] {
  const apps = new Map<string, AppMemory>();
  const sharedBy = new Map<string, number>();
  for (const { name, command, rss, shared = 0 } of processes) {
    if (!(rss > 0)) continue;
    const key = appName(name, command);
    const app = apps.get(key) ?? { name: key, bytes: 0, processes: 0, largest: 0 };
    app.bytes += Math.max(0, rss - shared);
    app.processes++;
    app.largest = Math.max(app.largest, rss);
    apps.set(key, app);
    sharedBy.set(key, Math.max(sharedBy.get(key) ?? 0, Math.min(shared, rss)));
  }
  for (const app of apps.values()) app.bytes += sharedBy.get(app.name) ?? 0;
  return [...apps.values()].sort(bySize);
}

function bySize(a: { name: string; bytes: number }, b: { name: string; bytes: number }): number {
  return b.bytes - a.bytes || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

interface Sample {
  time: number;
  used: number;
  apps: Map<string, AppMemory>;
}

/** One line of the list, as it stood at some moment. */
export interface AppRow extends AppMemory {
  /** Grown (or shrunk) over the last TREND_SPAN seconds. */
  delta: number;
  /** Order first seen in, so an app keeps its color when its rank changes. */
  color: number;
  /** "system": memory in use that no process accounts for. */
  group: boolean;
}

export class MemoryTracker {
  total = 0;
  events: MemoryEvent[] = [];
  private samples: Sample[] = [];
  private colors = new Map<string, number>();
  /** Apps in the middle of a move, with the largest amount seen so far. */
  private moves = new Map<string, { event: MemoryEvent; amount: number }>();
  private load: Load | null = null;

  reset(): void {
    this.samples = [];
    this.events = [];
    this.moves.clear();
    this.colors.clear();
    this.load = null;
  }

  /** Take a reading at `time` seconds. `clock` is what the event log shows. */
  record(time: number, snapshot: MemorySnapshot, clock: string): void {
    this.total = snapshot.total;
    const apps = new Map<string, AppMemory>();
    let held = 0;
    // Copied, because collectors reuse their sample object between refreshes.
    for (const app of [...snapshot.apps].sort(bySize)) {
      apps.set(app.name, { ...app });
      held += app.bytes;
      if (!this.colors.has(app.name)) this.colors.set(app.name, this.colors.size);
    }
    // Shared pages count once per process in RSS, so apps can add up to more
    // than is in use; then nothing is left over for the system row.
    apps.set(SYSTEM, { name: SYSTEM, bytes: Math.max(0, snapshot.used - held), processes: 0, largest: 0 });
    this.samples.push({ time, used: snapshot.used, apps });
    while (this.samples.length > 2 && this.samples[1].time < time - KEEP) this.samples.shift();
    this.watch(time, clock);
  }

  private at(time: number, read: (sample: Sample) => number): number {
    const s = this.samples;
    if (s.length === 0) return 0;
    if (time <= s[0].time) return read(s[0]);
    for (let i = s.length - 1; i >= 0; i--) {
      if (s[i].time > time) continue;
      const next = s[i + 1];
      if (!next) return read(s[i]);
      const from = read(s[i]);
      return from + (read(next) - from) * ((time - s[i].time) / Math.max(0.001, next.time - s[i].time));
    }
    return read(s[0]);
  }

  used(time: number): number {
    return this.at(time, (s) => s.used);
  }

  bytes(name: string, time: number): number {
    return this.at(time, (s) => s.apps.get(name)?.bytes ?? 0);
  }

  delta(name: string, time: number): number {
    return this.bytes(name, time) - this.bytes(name, time - TREND_SPAN);
  }

  /** Every app, largest first, then "system". */
  rows(time: number): AppRow[] {
    const last = this.samples[this.samples.length - 1];
    if (!last) return [];
    const rows: AppRow[] = [];
    for (const app of last.apps.values()) {
      rows.push({
        name: app.name,
        bytes: this.bytes(app.name, time),
        processes: app.processes,
        largest: this.at(time, (s) => s.apps.get(app.name)?.largest ?? 0),
        delta: this.delta(app.name, time),
        color: this.colors.get(app.name) ?? 0,
        group: app.name === SYSTEM,
      });
    }
    return rows.sort((a, b) => Number(a.group) - Number(b.group) || bySize(a, b));
  }

  /** Log an app once per move past HOT, and every change of load. */
  private watch(time: number, clock: string): void {
    const last = this.samples[this.samples.length - 1];
    // An app that has just quit is not in the newest sample, and quitting is
    // the biggest drop there is, so the samples still in view count too.
    const names = new Set(last.apps.keys());
    for (const s of this.samples) if (s.time >= time - TREND_SPAN) for (const name of s.apps.keys()) names.add(name);
    names.delete(SYSTEM);
    for (const name of [...names].sort((a, b) => (a < b ? -1 : 1))) {
      const delta = this.delta(name, time);
      const move = this.moves.get(name);
      if (!move) {
        if (Math.abs(delta) <= HOT) continue;
        const event: MemoryEvent = { born: time, clock, kind: delta > 0 ? "up" : "down", text: moved(name, delta) };
        this.moves.set(name, { event, amount: delta });
        this.push(event);
        continue;
      }
      if (Math.sign(delta) === Math.sign(move.amount) && Math.abs(delta) > Math.abs(move.amount)) {
        move.amount = delta;
        move.event.text = moved(name, delta);
      }
    }
    // Every move, not just the apps above: one that quit drops out of the
    // samples in view and would otherwise stay "moving" forever.
    for (const name of [...this.moves.keys()]) {
      if (Math.abs(this.delta(name, time)) < HOT * 0.4) this.moves.delete(name);
    }
    const load = loadOf(last.used / Math.max(1, this.total));
    if (this.load !== null && load !== this.load) {
      this.push({ born: time, clock, kind: load, text: `● load ${this.load} → ${load}` });
    }
    this.load = load;
  }

  private push(event: MemoryEvent): void {
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.shift();
  }
}

function moved(name: string, delta: number): string {
  return `${delta > 0 ? "▲" : "▼"} ${name} ${signedGib(delta)} GiB`;
}

export function signedGib(bytes: number): string {
  return `${bytes < 0 ? "-" : "+"}${(Math.abs(bytes) / GIB).toFixed(1)}`;
}

// ---------------------------------------------------------------- scenario

/** [name, GiB, GiB in the largest process, processes, [[at, seconds, GiB], ...]] */
const SCENARIO: [string, number, number, number, [number, number, number][]][] = [
  ["chrome", 3.4, 0.7, 24, [[5, 1.4, 2.3], [26, 1.1, -2.3]]],
  ["docker", 2.0, 1.4, 9, []],
  ["code", 1.9, 0.7, 17, []],
  ["postgres", 1.4, 0.5, 12, []],
  ["rust-analyzer", 0.9, 0.9, 1, []],
  ["slack", 0.7, 0.3, 6, []],
  ["figma", 0.6, 0.4, 5, []],
  ["claude", 0.6, 0.3, 7, []],
  ["node", 0.5, 0.2, 4, [[16, 2.2, 0.9], [34, 1.6, -0.9]]],
  ["redis-server", 0.4, 0.4, 1, []],
  ["spotify", 0.3, 0.2, 4, []],
];
const SCENARIO_TOTAL = 18;
const SCENARIO_SYSTEM = 1.5;
/** Every spike has been undone by now, so the script can start over unseen. */
export const SCENARIO_SECONDS = 45;

function ease(p: number): number {
  return p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;
}

/**
 * A scripted 18 GiB machine: chrome balloons at 5 s and the load goes high, node
 * follows at 16 s and it goes crit, then both give it back. Drives `--sim`.
 */
export function scenario(seconds: number): MemorySnapshot {
  const t = seconds % SCENARIO_SECONDS;
  const apps = SCENARIO.map(([name, base, largest, processes, spikes], i): AppMemory => {
    let grown = 0;
    for (const [at, duration, amount] of spikes) grown += amount * ease(Math.max(0, Math.min(1, (t - at) / duration)));
    const wobble = base * 0.008 * Math.sin(seconds * 1.3 + i * 1.37);
    return {
      name,
      bytes: Math.round((base + grown + wobble) * GIB),
      processes,
      largest: Math.round((largest + grown) * GIB),
    };
  });
  const held = apps.reduce((sum, app) => sum + app.bytes, 0);
  return { total: SCENARIO_TOTAL * GIB, used: held + SCENARIO_SYSTEM * GIB, apps };
}

/** A tracker already `seconds` into the scenario, for stills. */
export function scenarioTracker(seconds: number, step = 0.5): MemoryTracker {
  const tracker = new MemoryTracker();
  for (let i = 0; i * step <= seconds; i++) {
    const t = i * step;
    tracker.record(t, scenario(t), `12:00:${String(Math.floor(t) % 60).padStart(2, "0")}`);
  }
  return tracker;
}
