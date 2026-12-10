/**
 * A storm on the radar.
 *
 * The storm moves all the time, but the screen only finds out about the part
 * of it the beam is passing over. What is drawn everywhere else is what was
 * there up to one turn ago, fading, as on the real thing.
 */
import { Attr, drawPixels, PixelCanvas, type Color, type Surface } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

type Rgb = readonly [red: number, green: number, blue: number];

/** A cell of the storm, in kilometers east and south of the radar. */
interface Cell { x: number; y: number; size: number; power: number; mood: number }
interface Strike { x: number; y: number; age: number; shape: number[] }

const TAU = Math.PI * 2;
/** Seconds for the beam to come round. */
const TURN = 3.6;
/** Kilometers a second, east and south. It is in a hurry, or there would be nothing to see. */
const WIND = { x: 2.1, y: -0.8 };
const RANGES = [60, 100, 160];
const MOST_CELLS = 14;
/** Rain by how hard it bounces the beam back, in dBZ. */
const RAIN: readonly (readonly [dbz: number, color: Rgb])[] = [
  [8, [10, 48, 52]], [20, [24, 120, 92]], [30, [70, 190, 80]], [40, [244, 220, 70]], [48, [250, 140, 40]], [56, [232, 52, 52]], [66, [224, 70, 200]], [76, [255, 235, 255]],
];
const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

const byte = (v: number): number => (v > 255 ? 255 : v < 0 ? 0 : v | 0);
const pack = (r: number, g: number, b: number): Color => 0x1000000 | (byte(r) << 16) | (byte(g) << 8) | byte(b);

/** The colors of the rain, worked out for every whole dBZ. */
const PALETTE: Rgb[] = Array.from({ length: 80 }, (_, dbz): Rgb => {
  const i = RAIN.findIndex(([at]) => at >= dbz);
  if (i <= 0) return i < 0 ? RAIN[RAIN.length - 1][1] : [0, 0, 0];
  const [from, a] = RAIN[i - 1];
  const [to, b] = RAIN[i];
  const t = (dbz - from) / (to - from);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
});

function hash(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const u = (x - ix) ** 2 * (3 - 2 * (x - ix));
  const v = (y - iy) ** 2 * (3 - 2 * (y - iy));
  const top = hash(ix, iy) + (hash(ix + 1, iy) - hash(ix, iy)) * u;
  const low = hash(ix, iy + 1) + (hash(ix + 1, iy + 1) - hash(ix, iy + 1)) * u;
  return top + (low - top) * v;
}

/** Below this is sea: a coast of its own making, and always the same one. */
const ground = (x: number, y: number): number => noise((x + y * 0.6) / 70 + 9.3, (y - x * 0.6) / 70 + 4.1) + noise((x - y) / 22, (x + y) / 22) * 0.3 - 0.68;

const bearing = (x: number, y: number): string => POINTS[Math.round((Math.atan2(x, -y) / TAU) * 8 + 8) % 8];

function create(random: () => number): Running {
  let canvas = new PixelCanvas(0, 0);
  let cx = 0;
  let cy = 0;
  let radius = 0;
  /** Where each pixel is: turns clockwise of north, or -1 off the scope. */
  let turns = new Float32Array(0);
  let echo = new Float32Array(0);
  /** The map and the rings, which do not move. */
  let chart = new Float32Array(0);
  let beam = 0;
  let range = 1;
  let drift = 0;
  let count = 0;
  let last: Strike | undefined;
  let strikes: Strike[] = [];
  // A squall line, lying across the wind.
  const cells: Cell[] = Array.from({ length: 8 }, (_, i) => ({
    x: -62 + i * 9 + (random() - 0.5) * 16, y: 58 - i * 15 + (random() - 0.5) * 12, size: 11 + random() * 9, power: 44 + random() * 18, mood: random() * 9,
  }));

  /** How hard it is raining here, in dBZ. */
  const rain = (x: number, y: number): number => {
    let sum = 0;
    for (const cell of cells) {
      const d = ((x - cell.x) ** 2 + (y - cell.y) ** 2) / (cell.size * cell.size);
      if (d < 16) sum = Math.max(sum, cell.power * (0.62 * Math.exp(-d) + 0.38 * Math.exp(-d * 0.2))) + (d < 2 ? 1.5 * (2 - d) : 0);
    }
    if (sum < 2) return 0;
    const ragged = noise((x - drift * WIND.x) * 0.14 + 50, (y - drift * WIND.y) * 0.14) * 0.6 + noise(x * 0.4 + 90, y * 0.4 - drift) * 0.4;
    return sum * (0.45 + ragged * 1.1);
  };

  const km = (): number => RANGES[range] / Math.max(1, radius);
  const listen = (i: number): void => {
    const x = ((i % canvas.width) + 0.5 - cx) * km();
    const y = (Math.floor(i / canvas.width) + 0.5 - cy) * km();
    echo[i] = rain(x, y);
  };

  const panelFor = (width: number): number => (width >= 60 ? 24 : 0);

  /** What is printed on the glass at a pixel: the coast, the rings, the compass. */
  const print = (i: number): void => {
    const dx = (i % canvas.width) + 0.5 - cx;
    const dy = Math.floor(i / canvas.width) + 0.5 - cy;
    const d = Math.hypot(dx, dy);
    turns[i] = d > radius + 0.5 ? -1 : (Math.atan2(dx, -dy) / TAU + 1) % 1;
    if (turns[i] < 0) return;
    const here = ground(dx * km(), dy * km());
    const coast = here > 0 !== ground((dx + 1) * km(), dy * km()) > 0 || here > 0 !== ground(dx * km(), (dy + 1) * km()) > 0;
    const ring = Math.abs(((d / radius) * 4 + 0.5) % 1 - 0.5) < 2 / radius && d > 3;
    const cross = Math.abs(dx) < 0.6 || Math.abs(dy) < 0.6;
    const tick = d > radius - 2 && Math.abs(((turns[i] * 36 + 0.5) % 1) - 0.5) < 0.1;
    chart[i] = Math.max(coast ? 34 : 0, d > radius - 0.8 ? 60 : ring ? 22 : 0, cross ? 16 : 0, tick ? 50 : 0, here > 0 ? 5 : 0);
  };

  const retune = (): void => {
    for (let i = 0; i < turns.length; i++) {
      print(i);
      if (turns[i] >= 0) listen(i);
    }
  };

  const resize = (width: number, height: number): void => {
    if (canvas.width === width && canvas.height === height) return;
    canvas = new PixelCanvas(width, height);
    cx = (width - panelFor(width)) / 2;
    cy = height / 2;
    radius = Math.max(1, Math.min(cx, cy) - 2);
    turns = new Float32Array(width * height);
    echo = new Float32Array(width * height);
    chart = new Float32Array(width * height);
    retune();
  };

  const grow = (x: number, y: number): void => {
    if (cells.length >= MOST_CELLS) cells.shift();
    cells.push({ x, y, size: 9 + random() * 6, power: 58 + random() * 10, mood: random() * 9 });
  };

  const strike = (cell: Cell): void => {
    const shape = Array.from({ length: 5 }, () => random() - 0.5);
    last = { x: cell.x + (random() - 0.5) * cell.size, y: cell.y + (random() - 0.5) * cell.size, age: 0, shape };
    strikes.push(last);
    count++;
  };

  const blow = (seconds: number): void => {
    drift += seconds;
    const edge = RANGES[range] * 1.25;
    for (const cell of cells) {
      cell.x += WIND.x * seconds;
      cell.y += WIND.y * seconds;
      // Out of one side and in at the other: there is always weather.
      if (cell.x > edge) cell.x -= edge * 2;
      if (cell.y < -edge) cell.y += edge * 2;
      cell.power += Math.sin(drift * 0.4 + cell.mood) * 1.4 * seconds;
      if (cell.power > 50 && random() < seconds * 0.16) strike(cell);
    }
    for (const bolt of strikes) bolt.age += seconds;
    strikes = strikes.filter((bolt) => bolt.age < 1.1);
  };

  const sweep = (seconds: number): void => {
    const moved = seconds / TURN;
    beam = (beam + moved) % 1;
    for (let i = 0; i < turns.length; i++) {
      if (turns[i] >= 0 && (beam - turns[i] + 1) % 1 <= moved + 0.004) listen(i);
    }
  };

  // --------------------------------------------------------------- picture

  const drawScope = (): void => {
    for (let i = 0; i < turns.length; i++) {
      if (turns[i] < 0) {
        canvas.data[i] = 0;
        continue;
      }
      const since = (beam - turns[i] + 1) % 1;
      const glow = Math.exp(-since * 11) * 44;
      const line = chart[i];
      let r = 3 + line * 0.35;
      let g = 15 + line + glow;
      let b = 16 + line * 0.75 + glow * 0.62;
      const dbz = Math.min(79, echo[i] | 0);
      if (dbz >= 8) {
        const [cr, cg, cb] = PALETTE[dbz];
        const fresh = 0.42 + 0.66 * Math.exp(-since * 1.9);
        const thick = Math.min(1, (dbz - 4) / 18);
        r += (cr * fresh - r) * thick;
        g += (cg * fresh - g) * thick + line * 0.4;
        b += (cb * fresh - b) * thick + line * 0.3;
      }
      canvas.data[i] = pack(r, g, b);
    }
    const a = beam * TAU;
    canvas.line(cx, cy, cx + Math.sin(a) * radius, cy - Math.cos(a) * radius, pack(150, 255, 200), 0.75);
  };

  const drawStrike = ({ x, y, age, shape }: Strike): void => {
    const px = cx + x / km();
    const py = cy + y / km();
    if (Math.hypot(px - cx, py - cy) > radius - 2) return;
    const left = 1 - age / 1.1;
    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -6; dx <= 6; dx++) canvas.add(px + dx, py + dy, pack(190, 200, 255), Math.max(0, 1 - Math.hypot(dx, dy) / 6) * left * left * 0.7);
    }
    // It flickers twice, as they do.
    if (age > 0.12 && age < 0.2) return;
    let from = px + shape[0] * 5;
    shape.forEach((bend, n) => {
      const to = px + bend * 4 * (1 - n / 5);
      canvas.line(from, py - 10 + n * 2, to, py - 8 + n * 2, pack(255, 255, 235), left);
      from = to;
    });
  };

  const drawLetters = (s: Surface): void => {
    const fg = pack(90, 190, 150);
    const row = Math.floor(cy / 2);
    s.text(Math.floor(cx), Math.max(0, Math.floor((cy - radius) / 2)), "N", { fg, attrs: Attr.Bold });
    for (const part of [2, 4]) s.text(Math.floor(cx + (radius * part) / 4) - 3, row, String((RANGES[range] * part) / 4), { fg });
  };

  const drawPanel = (s: Surface): void => {
    const { theme } = s;
    let near = cells[0];
    for (const cell of cells) if (Math.hypot(cell.x, cell.y) < Math.hypot(near.x, near.y)) near = cell;
    const far = (x: number, y: number): string => `${Math.round(Math.hypot(x, y))} km ${bearing(x, y)}`;
    const worst = Math.max(...cells.map((cell) => cell.power));
    const rows: [label: string, value: string, color: Color][] = [
      ["range", `${RANGES[range]} km`, theme.foreground],
      ["nearest", far(near.x, near.y), theme.foreground],
      ["heaviest", `${Math.round(worst)} dBZ`, pack(...PALETTE[Math.min(79, Math.round(worst))])],
      ["strikes", String(count), theme.warning],
      ["last", last ? far(last.x, last.y) : "none", last && last.age < 0.5 ? theme.warning : theme.foreground],
    ];
    s.text(0, 0, "storm", { fg: theme.title, attrs: Attr.Bold });
    rows.forEach(([label, value, color], i) => {
      s.text(0, 2 + i, label, { fg: theme.muted });
      s.text(10, 2 + i, value, { fg: color });
    });
    for (let x = 0; x < 20; x++) s.char(x, 8, 32, { bg: pack(...PALETTE[10 + x * 3]) });
    s.text(0, 9, "10", { fg: theme.muted });
    s.text(9, 9, "40", { fg: theme.muted });
    s.text(16, 9, "67", { fg: theme.muted });
  };

  return {
    update(seconds, { width, height }) {
      resize(width, height * 2);
      blow(seconds);
      sweep(seconds);
    },
    key(event) {
      if (event.key === "up" || event.key === "down") {
        range = Math.max(0, Math.min(RANGES.length - 1, range + (event.key === "up" ? 1 : -1)));
        retune();
      } else if (event.key === "space") {
        strike(cells.reduce((worst, cell) => (cell.power > worst.power && Math.hypot(cell.x, cell.y) < RANGES[range] ? cell : worst)));
      } else return false;
      return true;
    },
    draw({ ui }) {
      ui.draw((s) => {
        resize(s.width, s.height * 2);
        drawScope();
        strikes.forEach(drawStrike);
        drawPixels(s, canvas);
        drawLetters(s);
        const panel = panelFor(s.width);
        if (panel) drawPanel(s.sub(s.width - panel + 2, Math.max(0, Math.floor((s.height - 10) / 2)), panel - 2, 10));
        ui.ctx.hit({ rect: s.hitRect(), onClick: (x, y) => grow((x + 0.5 - cx) * km(), (y * 2 + 1 - cy) * km()) });
      });
    },
  };
}

export const radar: Piece = {
  name: "radar",
  title: "Radar",
  about: "A squall line coming in past the coast, one sweep at a time.",
  hints: "click grow a storm  ↑↓ range  space lightning",
  create,
};
