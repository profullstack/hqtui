import type { Container, Surface, Theme } from "@profullstack/hqtui";
import { mix } from "@profullstack/hqtui";
import {
  bigStep, followPick, heading, headline, LEVELS, LEVEL_WORDS, matching, outlook, percentOf, size, span, timeOfDay,
  usedPercent, watchedMs, type App, type LogLine, type Memory, type Stratum,
} from "../memory/model.ts";
import { focusPane, pane, panelGap, scrollPane, type DemoState } from "../state.ts";

/** The table columns used here. */
interface AppColumn {
  key: string;
  title: string;
  width: number;
  align?: "right";
  color?: number | ((app: App) => number);
  render?: (app: App) => string;
}

const BOLD = 1;
/** Eighths of a cell, for bars that grow to the right and for ones that grow up. */
const RIGHTWARD = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"];
const UPWARD = [" ", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
const SHARE_WIDTH = 10;
const LEAN_REACH = 5;
const SPARK_WIDTH = 16;
/** Readings to one column of a spark. */
const SPARK_STRIDE = 4;

/** Which app is using the memory, and is it growing? */
export function memoryScreen(ui: Container, state: DemoState, theme: Theme): void {
  const tall = ui.height >= 24;
  // Settled before anything is drawn, because every panel shows which app it is.
  const rows = matching(state.memory, state.filter);
  const cursor = pane(state, "memory.apps", rows.length);
  cursor.selected = followPick(state.memory, rows, cursor.selected);
  machinePanel(ui, state, theme, tall);
  if (tall && ui.width >= 100) wideBody(ui, state, theme);
  else smallBody(ui, state, theme, tall);
}

/** History and the picked app above, the list and the log below. */
function wideBody(ui: Container, state: DemoState, theme: Theme): void {
  const gap = panelGap(state);
  const upper = Math.max(10, Math.floor(((ui.height - 6) * 2) / 5));
  const logWidth = Math.max(44, Math.min(60, Math.floor((ui.width * 2) / 5)));
  ui.row({ size: upper, gap, bordered: true }, (row) => {
    layersPanel(row, state, theme);
    pickedPanel(row, state, theme, 38);
  });
  ui.row({ size: "1fr", gap, bordered: true }, (row) => {
    appsPanel(row, state, theme);
    logPanel(row, state, theme, logWidth);
  });
}

/** Two columns: what there is on the left, what has been happening on the right. */
function smallBody(ui: Container, state: DemoState, theme: Theme, tall: boolean): void {
  const gap = panelGap(state);
  const right = Math.floor((ui.width * 2) / 5);
  const upper = Math.max(5, Math.floor((ui.height - 5) / 2));
  ui.row({ size: "1fr", gap, bordered: true }, (row) => {
    row.column({ width: "1fr", bordered: true }, (column) => {
      appsPanel(column, state, theme);
      if (tall) pickedPanel(column, state, theme, 9);
    });
    row.column({ width: right, bordered: true }, (column) => {
      layersPanel(column, state, theme, upper);
      logPanel(column, state, theme);
    });
  });
}

// -------------------------------------------------------------------- colors

function levelColor(theme: Theme, level: number): number {
  return [theme.success, theme.accent, theme.warning, theme.danger][level];
}

/** Growing is the thing to worry about, so it is the warm color. */
function changeColor(theme: Theme, memory: Memory, app: App): number {
  const way = heading(app);
  if (way > 0) return app.change >= bigStep(memory) ? theme.danger : theme.warning;
  return way < 0 ? theme.success : theme.muted;
}

/** The color an app has everywhere on the screen, or muted when it is too small to have one. */
function appColor(theme: Theme, memory: Memory, name: string): number {
  const slot = memory.slots.indexOf(name);
  return slot < 0 ? theme.muted : theme.graph[slot % theme.graph.length];
}

/** Everything that is not one of the colored apps. */
function restColor(theme: Theme): number {
  return mix(theme.background, theme.muted, 0.45);
}

// ------------------------------------------------------------------- machine

function machinePanel(ui: Container, state: DemoState, theme: Theme, tall: boolean): void {
  const memory = state.memory;
  const ready = memory.count > 0;
  const color = ready ? levelColor(theme, memory.level) : theme.muted;
  ui.panel({
    title: "Memory",
    subtitle: ready ? LEVEL_WORDS[memory.level] : "",
    subtitleColor: color,
    borderColor: color,
    footer: state.source.startsWith("simulated") ? "an invented night at an observatory · r starts it over" : "",
    size: tall ? 6 : 5,
  }, (p) => {
    const said = headline(memory);
    const mood = said.mood > 0 ? theme.warning : said.mood < 0 ? theme.success : theme.foreground;
    p.text(said.text, { fg: mood, bold: true, size: 1 });
    p.draw((s) => drawRibbon(s, memory, theme), { size: tall ? 2 : 1 });
    p.draw((s) => drawTotals(s, memory, theme), { size: 1 });
  });
}

interface Segment {
  label: string;
  kib: number;
  color: number;
  free: boolean;
}

/** The whole machine, cut up: the colored apps, everything else, and what is free. */
function segments(memory: Memory, theme: Theme): Segment[] {
  const out: Segment[] = [];
  let held = 0;
  for (const app of memory.apps) {
    if (!memory.slots.includes(app.name)) continue;
    out.push({ label: app.name, kib: app.kib, color: appColor(theme, memory, app.name), free: false });
    held += app.kib;
  }
  out.push({ label: "the rest", kib: Math.max(0, memory.usedKib - held), color: restColor(theme), free: false });
  out.push({ label: "free", kib: Math.max(0, memory.totalKib - memory.usedKib), color: theme.background, free: true });
  return out;
}

function drawRibbon(s: Surface, memory: Memory, theme: Theme): void {
  if (memory.count === 0) return;
  const parts = segments(memory, theme);
  const whole = Math.max(1, parts.reduce((sum, part) => sum + part.kib, 0));
  let before = 0;
  for (const part of parts) {
    const x = Math.floor((before * s.width) / whole);
    before += part.kib;
    drawSegment(s, part, x, Math.floor((before * s.width) / whole) - x, theme);
  }
}

function drawSegment(s: Surface, part: Segment, x: number, width: number, theme: Theme): void {
  const bg = part.color;
  if (part.free) s.fillRect(x, 0, width, s.height, { fg: theme.border, bg }, "·".codePointAt(0));
  else s.fillRect(x, 0, width, s.height, { bg });
  // Too narrow for a few letters of the name is better left as plain color.
  if (width < 6) return;
  const fg = part.free ? theme.muted : part.label === "the rest" ? theme.foreground : theme.background;
  const style = { fg, bg, attrs: BOLD, maxWidth: width - 2 };
  s.text(x + 1, 0, part.label, style);
  if (s.height > 1) s.text(x + 1, 1, size(part.kib), { ...style, attrs: 0 });
}

function drawTotals(s: Surface, memory: Memory, theme: Theme): void {
  if (memory.count === 0) return;
  const color = levelColor(theme, memory.level);
  let x = s.text(0, 0, `${usedPercent(memory)}% full`, { fg: color, attrs: BOLD });
  x += s.text(x, 0, `, ${LEVEL_WORDS[memory.level]}`, { fg: color });
  const free = size(Math.max(0, memory.totalKib - memory.usedKib));
  x += s.text(x, 0, `   ${size(memory.usedKib)} used of ${size(memory.totalKib)}, ${free} free`, { fg: theme.foreground });
  const soon = outlook(memory);
  if (soon && x + soon.length + 3 <= s.width) s.text(s.width - soon.length, 0, soon, { fg: theme.warning });
}

// -------------------------------------------------------------------- layers

function layersPanel(ui: Container, state: DemoState, theme: Theme, height?: number): void {
  const memory = state.memory;
  ui.panel({
    title: "Layers",
    subtitle: memory.picked,
    subtitleColor: appColor(theme, memory, memory.picked),
    borderColor: theme.primary,
    size: height ?? "1fr",
  }, (p) => {
    p.draw((s) => {
      drawTightLine(s, theme);
      drawLayers(s, memory, theme);
    });
  });
}

/** Where "tight" begins. The layers are drawn over it, so it shows until they reach it. */
function drawTightLine(s: Surface, theme: Theme): void {
  const y = Math.floor((s.height * (1000 - LEVELS[1])) / 1000);
  for (let x = 0; x < s.width; x += 3) s.char(x, y, "·", { fg: theme.muted });
  s.text(0, y, `${LEVEL_WORDS[2]} `, { fg: theme.muted });
}

/** One color for each slot and one for the rest. The picked app stays bright. */
function layerColors(memory: Memory, theme: Theme): number[] {
  const lit = memory.slots.indexOf(memory.picked);
  const colors = memory.slots.map((_, i) => {
    const full = theme.graph[i % theme.graph.length];
    return lit < 0 || lit === i ? full : mix(theme.background, full, 0.55);
  });
  return [...colors, restColor(theme)];
}

/**
 * Memory over time, like rock strata: one column to a reading, newest on the
 * right, and two pixels to a cell. The apps keep their place in the pile, so
 * one that grows is a layer that gets thicker.
 */
function drawLayers(s: Surface, memory: Memory, theme: Theme): void {
  const colors = layerColors(memory, theme);
  const first = memory.strata.length - s.width;
  for (let x = 0; x < s.width; x++) {
    const stratum = memory.strata[first + x];
    if (!stratum) continue;
    const tops = layerTops(stratum, s.height * 2);
    const color = (pixel: number) => colors[ownedLayer(memory, stratum, layerAt(tops, pixel))];
    for (let y = 0; y < s.height; y++) {
      const pixel = (s.height - 1 - y) * 2;
      drawPixelPair(s, x, y, color(pixel + 1), color(pixel), theme);
    }
  }
}

/** The pixel at which each layer ends, counting up from the floor. */
function layerTops(stratum: Stratum, height: number): number[] {
  const filled = Math.min(height, Math.floor((stratum.usedKib * height) / stratum.totalKib));
  const held = stratum.bands.reduce((sum, kib) => sum + kib, 0);
  // Apps can hold file pages the machine counts as free, so they may add up to more than is used.
  const whole = Math.max(1, stratum.usedKib, held);
  let below = 0;
  const tops = stratum.bands.map((kib) => {
    below += kib;
    return Math.floor((below * filled) / whole);
  });
  return [...tops, filled];
}

/** The layer a pixel is in, or -1 for the free space above them all. */
function layerAt(tops: number[], pixel: number): number {
  return tops.findIndex((top) => pixel < top);
}

/** A layer whose color has since gone to another app joins the rest, rather than look like that app. */
function ownedLayer(memory: Memory, stratum: Stratum, layer: number): number {
  if (layer < 0 || layer >= memory.slots.length) return layer;
  const owner = memory.slots[layer];
  return owner === "" || owner === stratum.owners[layer] ? layer : memory.slots.length;
}

/** A cell with a color in each half, either of which may be missing. */
function drawPixelPair(
  s: Surface, x: number, y: number, upper: number | undefined, lower: number | undefined, theme: Theme,
): void {
  if (lower === undefined) return;
  if (upper === undefined) s.char(x, y, "▄", { fg: lower, bg: theme.background });
  else s.char(x, y, upper === lower ? "█" : "▀", { fg: upper, bg: lower });
}

// ---------------------------------------------------------------------- apps

function appsPanel(ui: Container, state: DemoState, theme: Theme): void {
  const memory = state.memory;
  const rows = matching(memory, state.filter);
  const running = rows.reduce((sum, app) => sum + app.processes, 0);
  ui.panel({
    title: "Apps",
    subtitle: state.filter ? `filter: ${state.filter}` : `${rows.length} apps, ${running} processes`,
    borderColor: theme.accent,
    size: "1fr",
  }, (p) => {
    const cursor = pane(state, "memory.apps", rows.length);
    cursor.offset = windowStart(cursor.offset, cursor.selected, p.height - 1, rows.length);
    if (rows.length === 0) {
      p.label(state.filter ? "No app has that in its name." : "Waiting for the first reading.");
      return;
    }
    p.table({
      rows,
      columns: columnsFor(p.width, memory, rows, theme),
      selected: cursor.selected,
      offset: cursor.offset,
      scrollbar: true,
      onScroll: (delta) => scrollPane(cursor, delta),
      onFocus: () => focusPane(state, "memory.apps"),
      onSelectRow: (row) => { cursor.selected = cursor.offset + row; },
    });
  });
}

/** The first row on screen: as near to where it was as keeps the selection in view. */
function windowStart(offset: number, selected: number, capacity: number, total: number): number {
  const last = Math.max(0, total - Math.max(1, capacity));
  const lowest = Math.max(0, selected - Math.max(1, capacity) + 1);
  return Math.min(last, Math.max(lowest, Math.min(offset, selected)));
}

/** As many columns as there is room for. The name takes whatever the rest leave. */
function columnsFor(width: number, memory: Memory, rows: App[], theme: Theme): AppColumn[] {
  const biggest = rows[0].kib;
  const furthest = rows.reduce((most, app) => Math.max(most, Math.abs(app.change)), 1);
  const color = (app: App) => appColor(theme, memory, app.name);
  const moved = (app: App) => changeColor(theme, memory, app);
  const columns: AppColumn[] = [
    { key: "chip", title: "", width: 1, color, render: () => "█" },
    { key: "name", title: "App", width: 8 },
    { key: "processes", title: "Procs", width: 5, align: "right", color: theme.muted },
    { key: "kib", title: "Memory", width: 8, align: "right", render: (app) => size(app.kib) },
  ];
  if (width >= 88) columns.push({ key: "share", title: "", width: SHARE_WIDTH, color, render: (app) => shareBar(app.kib, biggest) });
  columns.push({ key: "change", title: `in ${span(watchedMs(memory))}`, width: 10, align: "right", color: moved, render: changeText });
  if (width >= 58) columns.push({ key: "lean", title: " less│more ", width: 11, color: moved, render: (app) => leanBar(app, furthest) });
  if (width >= 88) columns.push({ key: "spark", title: "Lately", width: SPARK_WIDTH, color, render: (app) => spark(app, memory.count) });
  // Every column has a gap after it, and the scrollbar has the last cell.
  const others = columns.reduce((sum, column) => sum + column.width + 1, 1) - columns[1].width;
  columns[1].width = Math.max(4, width - others);
  return columns;
}

function shareBar(kib: number, biggest: number): string {
  const eighths = Math.floor((kib * SHARE_WIDTH * 8) / Math.max(1, biggest));
  return "█".repeat(Math.floor(eighths / 8)) + RIGHTWARD[eighths % 8];
}

function changeText(app: App): string {
  const way = heading(app);
  if (way === 0) return "steady";
  return `${way > 0 ? "▲" : "▼"} ${size(Math.abs(app.change))}`;
}

/** A bar that leans right for growing and left for shrinking, the furthest mover filling its side. */
function leanBar(app: App, furthest: number): string {
  const way = heading(app);
  const reach = way === 0 ? 0 : Math.max(1, Math.floor((Math.abs(app.change) * LEAN_REACH) / furthest));
  const bar = "━".repeat(reach);
  return way < 0 ? `${bar.padStart(LEAN_REACH)}│` : `${" ".repeat(LEAN_REACH)}│${bar}`;
}

/**
 * The lowest value worth drawing. Never above three quarters of the highest,
 * or an app that is hardly moving would look as busy as one that is.
 */
function floorOf(values: number[], highest: number): number {
  return Math.min(Math.floor((highest * 3) / 4), ...values);
}

function spark(app: App, count: number): string {
  const sampled = sampleTrail(app.trail, count);
  const highest = Math.max(1, ...sampled);
  const lowest = floorOf(sampled, highest);
  const glyphs = sampled.map((kib) => UPWARD[1 + Math.floor(((kib - lowest) * 7) / (highest - lowest))]);
  return glyphs.join("").padStart(SPARK_WIDTH);
}

/**
 * The last value of each run of four readings. Runs are counted from the very
 * first reading, so a column does not change once it is drawn.
 */
function sampleTrail(trail: number[], count: number): number[] {
  const out: number[] = [];
  const last = Math.floor((count - 1) / SPARK_STRIDE);
  for (let i = 0; i < trail.length; i++) {
    const column = Math.floor((count - trail.length + i) / SPARK_STRIDE) - last + SPARK_WIDTH - 1;
    if (column < 0) continue;
    const isLast = i === trail.length - 1;
    if (isLast || (count - trail.length + i) % SPARK_STRIDE === SPARK_STRIDE - 1) out.push(trail[i]);
  }
  return out;
}

// -------------------------------------------------------------------- picked

function pickedPanel(ui: Container, state: DemoState, theme: Theme, extent: number): void {
  const memory = state.memory;
  const app = memory.apps.find((one) => one.name === memory.picked);
  const color = appColor(theme, memory, memory.picked);
  ui.panel({
    title: app ? app.name : "No app picked",
    titleColor: app ? color : theme.muted,
    subtitle: app ? ["shrinking", "steady", "growing"][heading(app) + 1] : "",
    subtitleColor: app ? changeColor(theme, memory, app) : theme.muted,
    borderColor: theme.secondary,
    size: extent,
  }, (p) => {
    if (!app) return;
    p.keyValues(facts(memory, app, theme), { spread: true });
    p.draw((s) => drawHills(s, app.trail, color));
  });
}

function facts(memory: Memory, app: App, theme: Theme): { label: string; value: string; color: number }[] {
  const rows = [
    { label: "Memory", value: `${size(app.kib)}, ${percentOf(app.kib, memory.totalKib)}% of it all`, color: theme.foreground },
    { label: `In ${span(watchedMs(memory))}`, value: changeText(app), color: changeColor(theme, memory, app) },
    { label: "Range", value: `${size(app.least)} to ${size(app.most)}`, color: theme.foreground },
    { label: "Processes", value: String(app.processes), color: theme.foreground },
  ];
  const twice = app.resident - app.kib;
  if (twice >= 1024) rows.push({ label: "Shared", value: `${size(twice)}, counted once`, color: theme.muted });
  return rows;
}

/** An app's own history, one column to a reading, newest on the right. */
function drawHills(s: Surface, trail: number[], color: number): void {
  if (s.height < 1 || s.width < 1) return;
  const values = trail.slice(-s.width);
  const highest = Math.max(1, ...values);
  const lowest = floorOf(values, highest);
  values.forEach((kib, i) => {
    const eighths = 1 + Math.floor(((kib - lowest) * (s.height * 8 - 1)) / (highest - lowest));
    drawHill(s, s.width - values.length + i, eighths, color);
  });
}

function drawHill(s: Surface, x: number, eighths: number, color: number): void {
  for (let up = 0; up * 8 < eighths; up++) {
    s.char(x, s.height - 1 - up, UPWARD[Math.min(8, eighths - up * 8)], { fg: color });
  }
}

// ----------------------------------------------------------------------- log

function logPanel(ui: Container, state: DemoState, theme: Theme, width?: number): void {
  const log = state.memory.log;
  ui.panel({
    title: "Noticed",
    subtitle: log.length ? String(log.length) : "",
    borderColor: theme.warning,
    size: width ?? "1fr",
  }, (p) => {
    const cursor = pane(state, "memory.log", log.length, "log");
    if (log.length === 0) {
      p.label("Nothing worth a mention yet.");
      return;
    }
    p.draw((s) => {
      p.ctx.hit({
        rect: s.hitRect(),
        onScroll: (delta) => { cursor.offset = Math.max(0, Math.min(log.length - 1, cursor.offset - delta)); },
        onClick: () => focusPane(state, "memory.log"),
      });
      drawLog(s, log, cursor.offset, theme);
    });
  });
}

/** Newest at the bottom, the way a log reads, scrolled back by `back` lines. */
function drawLog(s: Surface, log: LogLine[], back: number, theme: Theme): void {
  const start = Math.max(0, log.length - s.height - back);
  log.slice(start, start + s.height).forEach((line, y) => {
    const [glyph, color] = logStyle(line.kind, theme);
    const x = s.text(0, y, `${timeOfDay(line.at, line.zone)} `, { fg: theme.muted });
    s.text(x, y, `${glyph} ${line.text}`, { fg: color });
  });
}

function logStyle(kind: LogLine["kind"], theme: Theme): [string, number] {
  switch (kind) {
    case "up": return ["▲", theme.warning];
    case "down": return ["▼", theme.success];
    case "gone": return ["×", theme.accent];
    case "tight": return ["!", theme.warning];
    case "full": return ["!", theme.danger];
    default: return ["✓", theme.success];
  }
}
