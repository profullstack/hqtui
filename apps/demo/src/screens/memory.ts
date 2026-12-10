// Derived from ram, https://github.com/cesarferreira/ram
// Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
import type { Color, Container, Size, Surface, Theme } from "@profullstack/hqtui";
import { mix, seriesColor } from "@profullstack/hqtui";
import { focusPane, pane, panelGap, scrollPane, type DemoState, type Pane } from "../state.ts";
import { bytes, num, percent } from "../format.ts";
import {
  CHART_SPAN, CRIT, HIGH, HOT, LAG, TREND_SPAN, loadOf, signedGib, type AppRow, type Load, type MemoryTracker,
} from "../memory.ts";

const GIB = 1024 ** 3;
const SPARK = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
/** A cell whose left n eighths are one color and the rest another. */
const EIGHTHS = [" ", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"];
/** Apps with a segment of their own in the stacked bar; the rest are "other". */
const SEGMENTS = 10;
const SPARK_WIDTH = 8;
const BAR_WIDTH = 16;
/** The bottom of the chart, as a share of memory: an idle machine is not at 0. */
const CHART_FLOOR = 0.2;

function loadColor(theme: Theme, load: Load): Color {
  return load === "crit" ? theme.danger : load === "high" ? theme.warning : theme.success;
}

/** Twelve distinguishable colors from a theme that defines six. */
function appColor(theme: Theme, row: AppRow): Color {
  if (row.group) return theme.muted;
  const color = seriesColor(theme, row.color);
  return row.color % (theme.graph.length * 2) >= theme.graph.length ? mix(color, theme.background, 0.45) : color;
}

/** Growing fast enough to have raised an event. */
function hot(row: AppRow): boolean {
  return !row.group && row.delta > HOT;
}

/** Moving enough to be worth a number in the delta column. */
function moving(row: AppRow): boolean {
  return !row.group && Math.abs(row.delta) >= 0.1 * GIB;
}

/**
 * Keep the cursor on the app it was put on. Rows trade places as apps grow, and
 * a cursor that stayed on a row number would inspect a different app each time.
 */
function followApp(state: DemoState, p: Pane, names: string[]): void {
  const cursor = state.memoryCursor;
  // Anything that moved the pane since the last frame was the user choosing.
  if (p.selected !== cursor.index) cursor.name = cursor.order[p.selected] ?? names[p.selected] ?? "";
  const found = names.indexOf(cursor.name);
  if (found < 0) cursor.name = names[0] ?? "";
  cursor.index = Math.max(0, found);
  cursor.order = names;
  p.selected = cursor.index;
}

function sparkline(tracker: MemoryTracker, name: string, time: number): string {
  const step = TREND_SPAN / SPARK_WIDTH;
  const values: number[] = [];
  for (let i = SPARK_WIDTH - 1; i >= 0; i--) values.push(tracker.bytes(name, time - i * step));
  const low = Math.min(...values);
  // A wiggle of a few MiB is noise, and stretching it to full height lies.
  const range = Math.max(Math.max(...values) - low, 0.05 * GIB);
  return values.map((v) => SPARK[Math.min(7, Math.floor(((v - low) / range) * 8))]).join("");
}

/** The whole machine as one bar: each app, "other", "system", then what is free. */
function drawStack(surface: Surface, rows: AppRow[], total: number, theme: Theme): void {
  const w = surface.width;
  const apps = rows.filter((row) => !row.group);
  const segments: { value: number; color: Color }[] = apps.slice(0, SEGMENTS).map((row) => ({
    value: row.bytes,
    color: hot(row) ? theme.warning : appColor(theme, row),
  }));
  segments.push({ value: apps.slice(SEGMENTS).reduce((sum, row) => sum + row.bytes, 0), color: theme.border });
  segments.push({ value: rows.find((row) => row.group)?.bytes ?? 0, color: theme.muted });

  // Where each segment ends, in eighths of a column, which is as fine as a
  // terminal can draw an edge.
  const ends: number[] = [];
  let sum = 0;
  for (const segment of segments) {
    sum += segment.value;
    ends.push(Math.min(w * 8, Math.floor((sum / Math.max(1, total)) * w * 8 + 0.5)));
  }
  const colorAt = (eighth: number): Color => {
    const i = ends.findIndex((end) => eighth < end);
    return i < 0 ? theme.background : segments[i].color;
  };
  for (let x = 0; x < w; x++) {
    const left = colorAt(x * 8);
    let edge = 8;
    for (let e = 1; e < 8; e++) {
      if (colorAt(x * 8 + e) !== left) {
        edge = e;
        break;
      }
    }
    const right = edge === 8 ? left : colorAt(x * 8 + edge);
    // Free memory: a dotted floor, so the bar's empty end still reads as bar.
    const free = edge === 8 && left === theme.background;
    for (let y = 0; y < Math.min(2, surface.height); y++) {
      if (free) surface.char(x, y, y === 1 && x % 2 === 0 ? "·" : " ", { fg: theme.muted });
      else surface.char(x, y, EIGHTHS[edge], { fg: left, bg: right });
    }
  }
  if (surface.height < 3) return;
  for (const [ratio, label, color] of [[HIGH, "high", theme.warning], [CRIT, "crit", theme.danger]] as const) {
    const x = Math.floor(ratio * w + 0.5) - 1;
    surface.text(x - 5, 2, label, { fg: theme.muted });
    surface.text(x, 2, "▲", { fg: color });
  }
}

/** Memory in use over the last CHART_SPAN seconds, amber and red past the marks. */
function drawChart(surface: Surface, tracker: MemoryTracker, time: number, theme: Theme): void {
  const gutter = 5;
  const w = surface.width - gutter;
  const h = surface.height - 1;
  if (w < 8 || h < 3) return;
  const units = h * 2;
  const level = (ratio: number): number => ((ratio - CHART_FLOOR) / (1 - CHART_FLOOR)) * units;
  const step = CHART_SPAN / w;
  // Snapped to whole columns, so the curve scrolls rather than shimmering.
  const newest = Math.floor(time / step) * step;
  const mark = h - 1 - Math.floor(level(HIGH) / 2);
  for (let x = 0; x < w; x++) {
    const ratio = tracker.used(newest - (w - 1 - x) * step) / Math.max(1, tracker.total);
    const color = loadColor(theme, loadOf(ratio));
    const fill = mix(theme.background, color, 0.22);
    // Half-cells filled: the last of them is the line, the rest its shade.
    const top = Math.max(1, Math.min(units, Math.floor(level(ratio))));
    for (let y = 0; y < h; y++) {
      const below = (h - 1 - y) * 2;
      if (below + 2 < top) surface.char(gutter + x, y, "█", { fg: fill });
      else if (below + 2 === top) surface.char(gutter + x, y, "▀", { fg: color, bg: fill });
      else if (below + 1 === top) surface.char(gutter + x, y, "▄", { fg: color });
      else if (y === mark && x % 2 === 0) surface.char(gutter + x, y, "╌", { fg: theme.muted });
    }
  }
  surface.text(0, 0, "100%", { fg: theme.muted });
  surface.text(0, mark, " 85%", { fg: theme.muted });
  surface.text(0, h - 1, " 20%", { fg: theme.muted });
  surface.text(gutter, h, `-${CHART_SPAN}s`, { fg: theme.muted });
  surface.text(gutter + w - 3, h, "now", { fg: theme.muted });
}

function appsPanel(ui: Container, state: DemoState, theme: Theme, all: AppRow[], used: number, size: { width?: Size; size?: Size }): void {
  const filter = state.filter.toLowerCase();
  const rows = filter ? all.filter((row) => row.name.toLowerCase().includes(filter)) : all;
  const tracker = state.memory;
  const time = state.memoryNow - LAG;
  const share = (row: AppRow): number => row.bytes / Math.max(1, used);
  ui.panel({
    title: "Apps by memory",
    subtitle: filter ? `filter: ${state.filter}` : `${all.filter((row) => !row.group).length} apps`,
    borderColor: theme.primary,
    ...size,
  }, (p) => {
    const list = pane(state, "memory.apps", rows.length);
    followApp(state, list, rows.map((row) => row.name));
    const largest = Math.max(1, ...rows.map((row) => row.bytes));
    const wide = p.width >= 64;
    p.table<AppRow>({
      rows,
      selected: list.selected,
      offset: list.offset,
      followSelection: true,
      scrollbar: true,
      size: "1fr",
      onScroll: (delta) => scrollPane(list, delta),
      onFocus: () => focusPane(state, "memory.apps"),
      onSelectRow: (row) => { list.selected = list.offset + row; },
      columns: [
        { key: "color", title: " ", width: 1, render: () => "■", color: (row) => appColor(theme, row) },
        { key: "name", title: "App", width: "1fr", min: 8, color: (row) => (row.group ? theme.muted : theme.foreground) },
        ...(wide ? [{
          key: "bar",
          title: "",
          width: BAR_WIDTH,
          render: (row: AppRow) => "━".repeat(Math.floor((row.bytes / largest) * BAR_WIDTH + 0.5)),
          color: (row: AppRow) => (hot(row) ? theme.warning : appColor(theme, row)),
        }] : []),
        { key: "bytes", title: "Used", width: 10, align: "right", render: (row) => bytes(row.bytes), color: (row) => (hot(row) ? theme.warning : theme.foreground) },
        { key: "share", title: "Share", width: 5, align: "right", render: (row) => percent(share(row)), color: theme.muted },
        ...(wide ? [{
          key: "spark",
          title: `Last ${TREND_SPAN}s`,
          width: SPARK_WIDTH,
          render: (row: AppRow) => (row.group ? "" : sparkline(tracker, row.name, time)),
          color: (row: AppRow) => (hot(row) ? theme.warning : theme.muted),
        }] : []),
        {
          key: "delta",
          title: "±GiB",
          width: 7,
          align: "right",
          render: (row) => (moving(row) ? `${row.delta > 0 ? "▲" : "▼"} ${signedGib(row.delta)}` : "·"),
          color: (row) => (!moving(row) ? theme.muted : row.delta > 0 ? theme.warning : theme.success),
        },
      ],
    });

    const app = rows[list.selected];
    if (!app || p.height < 12) return;
    p.divider({ label: "inspect" });
    const held = `${bytes(app.bytes)} · ${percent(share(app))} of used`;
    if (app.group) {
      p.text(`${app.name} · ${held}`, { fg: theme.foreground, bold: true, size: 1 });
      p.text("Not held by any one process: the kernel and its drivers.", { fg: theme.muted, size: 1 });
      return;
    }
    p.text(`${app.name} · ${app.processes} ${app.processes === 1 ? "process" : "processes"} · ${held}`, {
      fg: theme.foreground, bold: true, size: 1,
    });
    // One runaway process reads differently from two dozen ordinary ones.
    const runaway = app.processes > 1 && app.largest / Math.max(1, app.bytes) > 0.45;
    p.text(`Largest   ${app.processes > 1 ? "one process holds" : "a single process ·"} ${bytes(app.largest)}`, {
      fg: runaway ? theme.warning : theme.muted, size: 1,
    });
    p.text(moving(app)
      ? `Trend     ${app.delta > 0 ? "growing" : "shrinking"} · ${signedGib(app.delta)} GiB in ${TREND_SPAN} s`
      : "Trend     steady",
      { fg: !moving(app) ? theme.muted : app.delta > 0 ? theme.warning : theme.success, size: 1 });
  });
}

function eventsPanel(ui: Container, state: DemoState, theme: Theme, size: Size): void {
  const events = state.memory.events;
  ui.panel({ title: "Events", size, borderColor: theme.secondary }, (p) => {
    if (events.length === 0) {
      p.label("All quiet.");
      return;
    }
    const log = pane(state, "memory.events", events.length, "log");
    p.log({
      entries: events.map((event) => ({
        time: event.clock,
        // New lines type themselves in.
        message: [...event.text].slice(0, Math.max(1, Math.floor((state.memoryNow - event.born) * 40))).join(""),
        color: event.kind === "up" ? theme.warning : event.kind === "down" ? theme.success : loadColor(theme, event.kind),
      })),
      fromEnd: log.offset,
      scrollbar: true,
      onScroll: (delta) => scrollPane(log, -delta),
      onFocus: () => focusPane(state, "memory.events"),
    });
  });
}

/** Which app is eating the memory, and which one is growing right now. */
export function memoryScreen(ui: Container, state: DemoState, theme: Theme): void {
  const gap = panelGap(state);
  const tracker = state.memory;
  const time = state.memoryNow - LAG;
  const used = tracker.used(time);
  const total = tracker.total;
  const ratio = used / Math.max(1, total);
  const load = loadOf(ratio);
  const color = loadColor(theme, load);
  const rows = tracker.rows(time);
  const top = rows[0]?.group ? undefined : rows[0];
  // Blinks while there is something to look at.
  const lit = load === "nominal" || Math.floor(state.memoryNow * 2) % 2 === 0;

  ui.row({ size: 3, gap }, (row) => {
    row.panel({ title: "Used" }, (p) => {
      p.text(`${num(used / GIB)} of ${num(total / GIB, 0)} GiB`, { fg: theme.foreground, bold: true });
    });
    row.panel({ title: "Free" }, (p) => {
      p.text(`${num(Math.max(0, total - used) / GIB)} GiB`, { fg: theme.accent });
    });
    row.panel({ title: "Load", borderColor: color }, (p) => {
      p.text(`${lit ? "●" : "○"} ${load.toUpperCase()} ${percent(ratio)}`, { fg: color, bold: true });
    });
    row.panel({ title: "Top app" }, (p) => {
      p.text(top ? `${top.name} ${percent(top.bytes / Math.max(1, used))}` : "-", { fg: theme.primary });
    });
  });

  ui.panel({ title: "In use, by app", subtitle: bytes(total, 0), size: 5 }, (p) => {
    p.draw((surface) => drawStack(surface, rows, total, theme));
  });

  if (ui.width >= 110) {
    ui.row({ size: "1fr", gap }, (row) => {
      appsPanel(row, state, theme, rows, used, { width: "1.7fr" });
      row.column({ width: "1fr", gap, bordered: true }, (column) => {
        column.panel({ title: `Last ${CHART_SPAN} seconds`, size: "1fr", borderColor: color }, (p) => {
          p.draw((surface) => drawChart(surface, tracker, time, theme));
        });
        eventsPanel(column, state, theme, ui.height >= 34 ? 9 : 6);
      });
    });
    return;
  }
  appsPanel(ui, state, theme, rows, used, { size: "1fr" });
  if (ui.height >= 24) eventsPanel(ui, state, theme, 6);
}
