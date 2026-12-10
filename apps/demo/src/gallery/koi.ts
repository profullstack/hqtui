/**
 * A koi pond, from above.
 *
 * Each fish is a head with a chain of joints dragged behind it, so it bends
 * because it turned and not because anything animates the bend. The ripples
 * are a real wave simulation, and only their slope is drawn: that is the part
 * of a wave that catches the light.
 */
import { drawPixels, PixelCanvas, type Color } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

type Rgb = readonly [red: number, green: number, blue: number];

const JOINTS = 10;
const FISH = 8;
/** How wide a body is at each joint, nose first. */
const GIRTH = [0.5, 0.86, 1, 1.02, 0.96, 0.84, 0.68, 0.5, 0.34, 0.26];

interface Fish {
  x: Float32Array;
  y: Float32Array;
  heading: number;
  speed: number;
  /** Where it is in the beat of its tail. */
  beat: number;
  /** A clock of its own, so they do not all turn together. */
  mood: number;
  size: number;
  body: Rgb;
  patch: Rgb;
  spots: { along: number; aside: number; size: number }[];
}
interface Food { x: number; y: number; age: number }
interface Pad { x: number; y: number; radius: number; notch: number; flower: boolean; sway: number }

const WHITE: Rgb = [246, 240, 228];
const RED: Rgb = [240, 76, 36];
const BLACK: Rgb = [38, 36, 42];
const DRESS: readonly (readonly [body: Rgb, patch: Rgb])[] = [
  [WHITE, RED], [[255, 142, 34], [255, 190, 80]], [WHITE, BLACK], [[250, 200, 70], [255, 232, 160]],
  [RED, WHITE], [[150, 176, 200], [222, 92, 50]], [BLACK, RED], [WHITE, [255, 128, 40]],
];
/** Where the lily pads lie, as shares of the pond: around the banks, out of the way. */
const PADS = [[0.05, 0.14], [0.16, 0.02], [0.94, 0.84], [0.83, 0.99], [0.99, 0.6], [0.02, 0.92], [0.63, 0.02]];

const byte = (v: number): number => (v > 255 ? 255 : v < 0 ? 0 : v | 0);
const pack = (r: number, g: number, b: number): Color => 0x1000000 | (byte(r) << 16) | (byte(g) << 8) | byte(b);
/** The short way round from one angle to another. */
const turn = (from: number, to: number): number => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** A soft-edged stroke that tapers from one end to the other. */
function stroke(canvas: PixelCanvas, x0: number, y0: number, x1: number, y1: number, r0: number, r1: number, color: Color, alpha: number): void {
  const most = Math.max(r0, r1) + 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const long = dx * dx + dy * dy || 1;
  for (let y = Math.floor(Math.min(y0, y1) - most); y <= Math.max(y0, y1) + most; y++) {
    for (let x = Math.floor(Math.min(x0, x1) - most); x <= Math.max(x0, x1) + most; x++) {
      const px = x + 0.5 - x0;
      const py = y + 0.5 - y0;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / long));
      const cover = r0 + (r1 - r0) * t + 0.5 - Math.hypot(px - dx * t, py - dy * t);
      if (cover > 0) canvas.set(x, y, color, Math.min(1, cover) * alpha);
    }
  }
}

/** Every pixel finds the nearest place on the spine: how far along it is, and how far to one side. */
function drawBody(canvas: PixelCanvas, fish: Fish, xs: Float32Array, ys: Float32Array, r: number): void {
  const x1 = Math.max(...xs) + r;
  const y1 = Math.max(...ys) + r;
  for (let y = Math.floor(Math.min(...ys) - r); y <= y1; y++) {
    for (let x = Math.floor(Math.min(...xs) - r); x <= x1; x++) {
      let best = 0;
      let along = 0;
      let aside = 0;
      for (let i = 0; i < JOINTS - 1; i++) {
        const dx = xs[i + 1] - xs[i];
        const dy = ys[i + 1] - ys[i];
        const px = x + 0.5 - xs[i];
        const py = y + 0.5 - ys[i];
        const long = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / long));
        const cover = (GIRTH[i] + (GIRTH[i + 1] - GIRTH[i]) * t) * r + 0.45 - Math.hypot(px - dx * t, py - dy * t);
        if (cover <= best) continue;
        best = cover;
        along = i + t;
        aside = (px * dy - py * dx) / Math.sqrt(long) / r;
      }
      if (best <= 0) continue;
      const spotted = fish.spots.some((spot) => Math.hypot((along - spot.along) / 1.3, aside - spot.aside) < spot.size);
      const [cr, cg, cb] = spotted ? fish.patch : fish.body;
      // Rounded: darker down the sides, with a shine along the back.
      const shade = 1.06 - 0.42 * aside * aside;
      canvas.set(x, y, pack(cr * shade, cg * shade, cb * shade), Math.min(1, best));
    }
  }
}

function drawFish(canvas: PixelCanvas, fish: Fish, unit: number): void {
  const { x, y } = fish;
  const r = unit * fish.size * 2.5;
  const xs = new Float32Array(JOINTS);
  const ys = new Float32Array(JOINTS);
  for (let i = 0; i < JOINTS; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(JOINTS - 1, i + 1);
    const square = Math.atan2(y[b] - y[a], x[b] - x[a]) + Math.PI / 2;
    // The wave that runs down the body, bigger towards the tail.
    const bend = Math.sin(fish.beat - i * 0.65) * (i / JOINTS) ** 1.5 * r * 1.1;
    xs[i] = x[i] + Math.cos(square) * bend;
    ys[i] = y[i] + Math.sin(square) * bend;
  }
  const end = JOINTS - 1;
  const ahead = Math.atan2(ys[0] - ys[2], xs[0] - xs[2]);
  const behind = Math.atan2(ys[end] - ys[end - 2], xs[end] - xs[end - 2]);
  const swing = Math.cos(fish.beat - 6) * 0.4;
  const fin = pack(fish.body[0] * 0.92, fish.body[1] * 0.92, fish.body[2] * 0.92);
  for (const way of [-1, 1]) {
    const tail = behind + way * 0.42 + swing;
    stroke(canvas, xs[end], ys[end], xs[end] + Math.cos(tail) * r * 2.3, ys[end] + Math.sin(tail) * r * 2.3, r * 0.3, r * 0.55, fin, 0.62);
    const paddle = ahead + way * (2.1 + Math.sin(fish.beat * 0.6) * 0.25);
    stroke(canvas, xs[2], ys[2], xs[2] + Math.cos(paddle) * r * 2.1, ys[2] + Math.sin(paddle) * r * 2.1, r * 0.3, r * 0.5, fin, 0.55);
  }
  drawBody(canvas, fish, xs, ys, r);
}

function drawPad(canvas: PixelCanvas, pad: Pad, unit: number, time: number): void {
  const r = pad.radius * unit;
  const x = pad.x + Math.sin(time * 0.3 + pad.sway) * 0.6;
  const y = pad.y + Math.cos(time * 0.25 + pad.sway) * 0.6;
  const notch = pad.notch + Math.sin(time * 0.2 + pad.sway) * 0.12;
  for (const shadow of [1, 0]) {
    const cx = x + shadow * 1.8 * unit;
    const cy = y + shadow * 1.8 * unit;
    for (let py = Math.floor(cy - r - 1); py <= cy + r + 1; py++) {
      for (let px = Math.floor(cx - r - 1); px <= cx + r + 1; px++) {
        const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
        const angle = Math.atan2(py + 0.5 - cy, px + 0.5 - cx);
        const cover = Math.min(1, r + 0.5 - d);
        if (cover <= 0 || Math.abs(turn(angle, notch)) < 0.3) continue;
        const vein = Math.cos((angle - notch) * 9) > 0.8 ? 16 : 0;
        const tone = 0.66 + 0.3 * (d / r) - (d > r - 1 ? 0.2 : 0);
        if (shadow) canvas.set(px, py, pack(3, 26, 30), cover * 0.45);
        else canvas.set(px, py, pack((62 + vein) * tone, (142 + vein) * tone, (66 + vein / 2) * tone), cover);
      }
    }
  }
  if (!pad.flower) return;
  for (let i = 0; i < 6; i++) {
    const a = notch + (i / 6) * Math.PI * 2;
    stroke(canvas, x, y, x + Math.cos(a) * r * 0.5, y + Math.sin(a) * r * 0.5, r * 0.15, r * 0.11, i % 2 ? pack(255, 206, 226) : pack(246, 164, 200), 1);
  }
  canvas.disc(x, y, Math.max(0.8, r * 0.15), pack(255, 222, 110));
}

function create(random: () => number): Running {
  let canvas = new PixelCanvas(0, 0);
  /** How much of the light each pixel of the bottom gives back. */
  let floor = new Float32Array(0);
  let now = new Float32Array(0);
  let before = new Float32Array(0);
  /** The size of everything, in pixels: 1 on a pond of about 120 by 72. */
  let unit = 1;
  let clock = 0;
  let food: Food[] = [];
  const fishes: Fish[] = [];
  const pads: Pad[] = [];
  const drops: { x: number; y: number }[] = [];

  const stock = (width: number, height: number): void => {
    for (let n = 0; n < FISH; n++) {
      const x = width * (0.15 + random() * 0.7);
      const y = height * (0.2 + random() * 0.6);
      const heading = random() * Math.PI * 2;
      const [body, patch] = DRESS[n];
      const spots: Fish["spots"] = [];
      for (let along = 1; along < 8; along += 2 + random() * 1.5) spots.push({ along, aside: random() * 1.4 - 0.7, size: 0.7 + random() * 0.6 });
      const joints = (start: number, step: number): Float32Array => Float32Array.from({ length: JOINTS }, (_, i) => start - step * i * 2);
      fishes.push({
        x: joints(x, Math.cos(heading)), y: joints(y, Math.sin(heading)),
        heading, speed: 5, beat: random() * 6, mood: random() * 20, size: 0.85 + random() * 0.4, body, patch, spots,
      });
    }
    PADS.forEach(([px, py], n) => pads.push({
      x: px * width, y: py * height, radius: 6 + random() * 4, notch: random() * 6, flower: n % 3 === 0, sway: random() * 6,
    }));
  };

  const resize = (width: number, height: number): void => {
    if (canvas.width === width && canvas.height === height) return;
    const across = width / Math.max(1, canvas.width);
    const down = height / Math.max(1, canvas.height);
    canvas = new PixelCanvas(width, height);
    unit = Math.max(0.5, Math.sqrt(width * height) / 92);
    now = new Float32Array(width * height);
    before = new Float32Array(width * height);
    // Stones on the bottom, and the banks in shadow.
    floor = Float32Array.from({ length: width * height }, (_, i) => {
      const x = i % width;
      const y = Math.floor(i / width);
      const stone = Math.sin(x * 0.9 + Math.sin(y * 0.7) * 3) * Math.sin(y * 1.1 + Math.sin(x * 0.5) * 3);
      const bank = ((x / width) * 2 - 1) ** 4 + ((y / height) * 2 - 1) ** 4;
      return (1 - 0.4 * bank) * (1 + stone * 0.06);
    });
    if (fishes.length === 0) return stock(width, height);
    for (const thing of [...food, ...pads]) {
      thing.x *= across;
      thing.y *= down;
    }
    for (const { x, y } of fishes) for (let i = 0; i < JOINTS; i++) {
      x[i] *= across;
      y[i] *= down;
    }
  };

  const splash = (x: number, y: number, push: number): void => {
    const { width, height } = canvas;
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 2 || py < 2 || px >= width - 2 || py >= height - 2) return;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) now[(py + dy) * width + px + dx] += push / (1 + dx * dx + dy * dy);
  };

  /** One step of the wave equation: every point is pulled towards its neighbors. */
  const ripple = (): void => {
    const { width, height } = canvas;
    for (let y = 1; y < height - 1; y++) {
      for (let i = y * width + 1; i < y * width + width - 1; i++) {
        const pull = (now[i - 1] + now[i + 1] + now[i - width] + now[i + width]) * 0.25 - now[i];
        before[i] = now[i] + (now[i] - before[i]) * 0.985 + pull * 0.4;
        before[i] *= 0.994;
      }
    }
    [now, before] = [before, now];
  };

  const feed = (x: number, y: number): void => {
    splash(x, y, -6);
    for (let i = 0; i < 6; i++) {
      const a = random() * Math.PI * 2;
      const d = random() * 12 * unit;
      food.push({ x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, age: 0 });
    }
    food.splice(0, food.length - 60);
  };

  const nearestFood = (x: number, y: number): Food | undefined => {
    let best: Food | undefined;
    let least = 55 * unit;
    for (const bit of food) {
      const d = Math.hypot(bit.x - x, bit.y - y);
      if (d >= least) continue;
      least = d;
      best = bit;
    }
    return best;
  };

  /** Which way a fish with nothing to eat would like to go. */
  const wander = (fish: Fish, time: number): number => {
    const { width, height } = canvas;
    const x = fish.x[0];
    const y = fish.y[0];
    let want = fish.heading + Math.sin(time * 0.35 + fish.mood) * 0.5 + Math.sin(time * 0.13 + fish.mood * 3) * 0.4;
    const edge = 11 * unit;
    const wall = Math.max(edge - x, x - width + edge, edge - y, y - height + edge);
    // Back to the middle, harder the nearer the bank is.
    if (wall > 0) want = fish.heading + turn(fish.heading, Math.atan2(height / 2 - y, width / 2 - x)) * Math.min(1, wall / edge + 0.3);
    for (const other of fishes) {
      const dx = x - other.x[0];
      const dy = y - other.y[0];
      const near = 1 - Math.hypot(dx, dy) / (9 * unit);
      if (other !== fish && near > 0) want += turn(want, Math.atan2(dy, dx)) * 0.5 * near;
    }
    return want;
  };

  const swim = (fish: Fish, seconds: number, time: number): void => {
    const { x, y } = fish;
    const bit = nearestFood(x[0], y[0]);
    const want = bit ? Math.atan2(bit.y - y[0], bit.x - x[0]) : wander(fish, time);
    const pace = (bit ? 24 : 6 + 2.5 * Math.sin(time * 0.4 + fish.mood * 2)) * unit;
    const agile = (bit ? 4.2 : 1.6) * seconds;
    fish.heading += Math.max(-agile, Math.min(agile, turn(fish.heading, want)));
    fish.speed += (pace - fish.speed) * Math.min(1, seconds * 2.5);
    fish.beat += seconds * (2.5 + (fish.speed / unit) * 0.5);
    x[0] = Math.max(0, Math.min(canvas.width, x[0] + Math.cos(fish.heading) * fish.speed * seconds));
    y[0] = Math.max(0, Math.min(canvas.height, y[0] + Math.sin(fish.heading) * fish.speed * seconds));
    // Hungry or not, two of them cannot be in one place.
    for (const other of fishes) {
      const dx = x[0] - other.x[2];
      const dy = y[0] - other.y[2];
      const d = Math.hypot(dx, dy) || 1;
      if (other === fish || d > 8 * unit) continue;
      x[0] += (dx / d) * 10 * unit * seconds;
      y[0] += (dy / d) * 10 * unit * seconds;
    }
    if (bit && Math.hypot(bit.x - x[0], bit.y - y[0]) < 2.2 * unit) {
      food.splice(food.indexOf(bit), 1);
      splash(bit.x, bit.y, -3);
    }
    // Each joint follows the one ahead of it, at a fixed distance.
    const gap = fish.size * 2 * unit;
    for (let i = 1; i < JOINTS; i++) {
      const dx = x[i] - x[i - 1];
      const dy = y[i] - y[i - 1];
      const d = Math.hypot(dx, dy) || 1;
      x[i] = x[i - 1] + (dx / d) * gap;
      y[i] = y[i - 1] + (dy / d) * gap;
    }
  };

  // --------------------------------------------------------------- picture

  const drawWater = (time: number): void => {
    const { data, width, height } = canvas;
    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const x = px / unit;
        const y = py / unit;
        // Two bent waves, crossing. The bright net is where either is near zero.
        const a = Math.sin(x * 0.15 + time * 0.5 + 1.7 * Math.sin(y * 0.12 + time * 0.31));
        const b = Math.sin(y * 0.19 - time * 0.42 + 1.7 * Math.sin(x * 0.1 - time * 0.27));
        const net = 1 - Math.min(Math.abs(a), Math.abs(b));
        const glow = net * net * net * net * net * 13;
        const f = floor[py * width + px];
        data[py * width + px] = pack((12 + glow) * f, (62 + glow * 1.5) * f, (70 + glow * 1.2) * f);
      }
    }
  };

  const drawShadow = ({ x, y, size }: Fish): void => {
    const r = unit * size * 2.3;
    const off = 2.6 * unit;
    for (let i = 0; i < JOINTS - 2; i += 2) {
      stroke(canvas, x[i] + off, y[i] + off, x[i + 2] + off, y[i + 2] + off, GIRTH[i] * r, GIRTH[i + 2] * r, pack(4, 26, 32), 0.34);
    }
  };

  /** Ripples: the slopes that face the sun are bright, and the ones that face away are dark. */
  const drawRipples = (): void => {
    const { data, width, height } = canvas;
    for (let y = 1; y < height - 1; y++) {
      for (let i = y * width + 1; i < y * width + width - 1; i++) {
        const slope = now[i + 1] - now[i - 1] + now[i + width] - now[i - width];
        if (slope < 0.02 && slope > -0.02) continue;
        const add = Math.max(-30, Math.min(80, slope * 60));
        data[i] = pack(((data[i] >> 16) & 255) + add * 0.9, ((data[i] >> 8) & 255) + add, (data[i] & 255) + add);
      }
    }
  };

  return {
    update(seconds, { width, height, time }) {
      resize(width, height * 2);
      if (width < 2 || height < 2) return;
      for (const at of drops.splice(0)) feed(at.x * width, at.y * height * 2);
      for (const fish of fishes) swim(fish, seconds, time);
      for (const bit of food) bit.age += seconds;
      food = food.filter((bit) => bit.age < 30);
      // Now and then, an insect touches the water.
      if (random() < seconds * 0.6) splash(random() * width, random() * height * 2, -2);
      for (clock = Math.min(0.1, clock + seconds); clock >= 1 / 60; clock -= 1 / 60) ripple();
    },
    key(event) {
      if (event.key !== "space") return false;
      drops.push({ x: 0.2 + random() * 0.6, y: 0.2 + random() * 0.6 });
      return true;
    },
    draw({ ui, time }) {
      ui.draw((s) => {
        resize(s.width, s.height * 2);
        drawWater(time);
        fishes.forEach(drawShadow);
        for (const fish of fishes) drawFish(canvas, fish, unit);
        for (const bit of food) canvas.disc(bit.x, bit.y, 0.8, pack(226, 176, 104));
        drawRipples();
        for (const pad of pads) drawPad(canvas, pad, unit, time);
        drawPixels(s, canvas);
        ui.ctx.hit({
          rect: s.hitRect(),
          onClick: (x, y) => drops.push({ x: (x + 0.5) / s.width, y: (y + 0.5) / s.height }),
        });
      });
    },
  };
}

export const koi: Piece = {
  name: "koi",
  title: "Koi",
  about: "Eight koi under the lilies, and they know what a click means.",
  hints: "click or space drop food",
  create,
};
