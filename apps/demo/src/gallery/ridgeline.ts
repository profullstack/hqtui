/** Latency, one histogram a moment, marching away from you. */
import { gradient, mix, type Surface } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

const BINS = 96;
/** How many histograms are kept, newest first. */
const KEPT = 72;
/** Seconds between one histogram and the next. */
const EVERY = 0.42;
/** Dots of the braille cell, by column and then row. */
const DOTS = [[0x01, 0x02, 0x04, 0x40], [0x08, 0x10, 0x20, 0x80]];
/** The axis is a log scale from 1 ms to 4 s. */
const DECADES = Math.log10(4000);
const TICKS: [ms: number, label: string][] = [[1, "1ms"], [10, "10ms"], [100, "100ms"], [1000, "1s"]];

const toMs = (u: number): number => 10 ** (u * DECADES);
const label = (ms: number): string => (ms < 10 ? `${ms.toFixed(1)} ms` : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Where a share of the requests have finished, as a position on the axis. */
function percentile(bins: Float32Array, share: number): number {
  let total = 0;
  for (const n of bins) total += n;
  let left = total * share;
  for (let i = 0; i < BINS; i++) {
    left -= bins[i];
    if (left <= 0) return i / (BINS - 1);
  }
  return 1;
}

/** The share of requests slower than a position on the axis. */
function slowerThan(bins: Float32Array, u: number): number {
  let total = 0;
  let slower = 0;
  bins.forEach((n, i) => {
    total += n;
    if (i / (BINS - 1) > u) slower += n;
  });
  return total > 0 ? slower / total : 0;
}

function create(random: () => number): Running {
  let trouble = 0;
  let nextTrouble = 9;
  let born = 0;
  let phase = 0;
  let pointer = -1;

  const histogram = (): Float32Array => {
    const bins = new Float32Array(BINS);
    const t = born++ * 0.19;
    // The cache answers fast, the database slower, and a bad day drags a hump
    // of both out to the right.
    const humps = [
      [0.3 + Math.sin(t * 0.7) * 0.03, 0.04, 0.85 - trouble * 0.45],
      [0.44 + Math.sin(t * 0.43 + 1) * 0.035, 0.065, 0.45 + Math.sin(t) * 0.15],
      [0.56 + trouble * 0.23 + Math.sin(t * 1.3) * 0.02, 0.05 + trouble * 0.02, 0.1 + trouble * 0.95],
    ];
    for (let i = 0; i < BINS; i++) {
      const u = i / (BINS - 1);
      let v = 0;
      for (const [center, spread, weight] of humps) v += weight * Math.exp(-(((u - center) / spread) ** 2) / 2);
      bins[i] = v * (0.8 + random() * 0.4) + random() * 0.02;
    }
    // Enough of a blur to read as a ridge rather than as static.
    for (let i = 1; i < BINS - 1; i++) bins[i] = (bins[i - 1] + bins[i] * 2 + bins[i + 1]) / 4;
    return bins;
  };
  const nextRidge = (): Float32Array => {
    nextTrouble -= EVERY;
    if (nextTrouble <= 0) {
      trouble = 1;
      nextTrouble = 11 + random() * 8;
    }
    trouble *= 0.88;
    return histogram();
  };
  const ridges = Array.from({ length: KEPT }, nextRidge).reverse();
  let p50 = percentile(ridges[0], 0.5);
  let p99 = percentile(ridges[0], 0.99);

  const drawRidges = (s: Surface): void => {
    const { theme } = s;
    const cols = s.width;
    const rows = s.height;
    if (cols < 2 || rows < 2) return;
    const width = cols * 2;
    const height = rows * 4;
    const dots = new Uint8Array(cols * rows);
    const depth = new Float32Array(cols * rows);
    const across = new Float32Array(cols * rows);
    // The highest line in each column so far. Drawing from the front back,
    // whatever falls below it is behind a nearer ridge.
    const horizon = new Int32Array(width).fill(height);
    const count = Math.min(KEPT, Math.max(6, Math.floor(rows * 1.15)));
    for (let r = 0; r < count; r++) {
      const far = (r + phase) / count;
      const scale = 1 / (1 + far * 1.25);
      const ground = height * (0.22 + 0.78 * (1 - far) ** 1.55) - 1;
      // The newest grows out of the floor rather than appearing.
      const tall = height * 0.34 * scale * (r === 0 ? phase : 1);
      const left = (width * (1 - scale ** 0.75)) / 2;
      const span = Math.max(1, width - left * 2 - 1);
      let previous = -1;
      for (let x = Math.ceil(left); x <= left + span && x < width; x++) {
        const u = (x - left) / span;
        const i = Math.min(BINS - 2, Math.floor(u * (BINS - 1)));
        const v = ridges[r][i] + (ridges[r][i + 1] - ridges[r][i]) * (u * (BINS - 1) - i);
        const y = Math.round(ground - v * tall);
        const from = previous < 0 ? y : previous > y ? previous - 1 : Math.min(previous + 1, y);
        for (let d = Math.max(0, Math.min(y, from)); d <= Math.max(y, from) && d < horizon[x]; d++) {
          const c = (d >> 2) * cols + (x >> 1);
          if (dots[c] === 0) {
            depth[c] = far;
            across[c] = u;
          }
          dots[c] |= DOTS[x & 1][d & 3];
        }
        if (y < horizon[x]) horizon[x] = y;
        previous = y;
      }
    }
    const heat = gradient([theme.primary, theme.accent, theme.success, theme.warning, theme.danger]);
    for (let c = 0; c < dots.length; c++) {
      if (dots[c] === 0) continue;
      const fg = mix(theme.background, heat((across[c] - 0.2) / 0.62), Math.max(0.14, 1 - depth[c] * 0.92));
      s.char(c % cols, Math.floor(c / cols), 0x2800 | dots[c], { fg });
    }
  };

  const drawPointer = (s: Surface): void => {
    if (pointer < 0 || pointer >= s.width) return;
    const { theme, buffer, rect } = s;
    for (let y = 3; y < s.height; y++) {
      const under = buffer.chars[buffer.index(rect.x + pointer, rect.y + y)];
      if (under === 32 || under === 0) s.char(pointer, y, "╎", { fg: theme.muted });
    }
    const u = pointer / Math.max(1, s.width - 1);
    const text = ` ${label(toMs(u))}  ${(slowerThan(ridges[0], u) * 100).toFixed(1)}% slower `;
    s.text(Math.max(0, Math.min(s.width - text.length, pointer - (text.length >> 1))), 2, text, { fg: theme.background, bg: theme.primary });
  };

  const drawAxis = (s: Surface): void => {
    for (const [ms, text] of TICKS) {
      const x = Math.round((Math.log10(ms) / DECADES) * (s.width - 1)) - (text.length >> 1);
      s.text(Math.max(1, Math.min(s.width - text.length, x)), 0, text, { fg: s.theme.muted });
    }
  };

  return {
    update(seconds) {
      phase += seconds / EVERY;
      for (; phase >= 1; phase -= 1) {
        ridges.unshift(nextRidge());
        ridges.pop();
      }
      const ease = 1 - Math.exp(-4 * seconds);
      p50 += (percentile(ridges[0], 0.5) - p50) * ease;
      p99 += (percentile(ridges[0], 0.99) - p99) * ease;
    },
    key(event) {
      if (event.key !== "space") return false;
      trouble = 1;
      return true;
    },
    draw({ ui, theme }) {
      ui.draw((s) => {
        const body = s.sub(0, 0, s.width, Math.max(0, s.height - 1));
        drawRidges(body);
        drawPointer(body);
        drawAxis(s.sub(0, s.height - 1, s.width, 1));
        s.spans(2, 0, [
          { text: "request latency", fg: theme.title, bold: true },
          { text: "   p50 ", fg: theme.muted }, { text: label(toMs(p50)).padEnd(7), fg: theme.primary, bold: true },
          { text: "  p99 ", fg: theme.muted }, { text: label(toMs(p99)).padEnd(7), fg: p99 > 0.72 ? theme.danger : theme.success, bold: true },
        ]);
        ui.ctx.hit({
          rect: s.hitRect(),
          onHover: (x) => { pointer = x; },
          onDrag: (x) => { pointer = x; },
        });
      });
    },
  };
}

export const ridgeline: Piece = {
  name: "ridgeline",
  title: "Ridgeline",
  about: "Latency histograms as braille ridges, receding as new ones arrive.",
  hints: "hover read  space slow everything down",
  create,
};
