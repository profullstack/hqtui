/**
 * Fireworks over a bay.
 *
 * Sparks do not draw themselves: they leave light in a buffer that fades, and
 * the sky is drawn from that. The fade is what makes a trail, so a spark needs
 * no memory of where it has been. The water copies the finished sky.
 */
import { drawPixels, PixelCanvas, type Color } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

type Rgb = readonly [red: number, green: number, blue: number];

interface Rocket { fromX: number; toX: number; toY: number; t: number; seconds: number }
interface Flash { x: number; y: number; color: Rgb; age: number }

/** Sparks in the air at once, at most. */
const MOST = 3000;
const GOLD: Rgb = [255, 190, 92];
const WHITE: Rgb = [255, 246, 224];
/** Shells, and what is at the heart of each. */
const COLORS: readonly (readonly [shell: Rgb, heart: Rgb])[] = [
  [[255, 72, 96], [255, 214, 120]],
  [[84, 160, 255], [236, 244, 255]],
  [[92, 255, 150], [240, 255, 170]],
  [[206, 104, 255], [120, 226, 255]],
  [[255, 138, 48], [255, 240, 190]],
  [[64, 232, 226], [255, 120, 200]],
];
const KINDS = ["peony", "ring", "willow", "palm", "crackle"] as const;
/** What is at a pixel of the sky: nothing, or something standing in front of it. */
const OPEN = 0;
const WALL = 1;
const LAMP = 2;

const byte = (v: number): number => (v > 255 ? 255 : v | 0);
const pack = (r: number, g: number, b: number): Color => 0x1000000 | (byte(r) << 16) | (byte(g) << 8) | byte(b);

// ----------------------------------------------------------------- scenery

interface Scene { width: number; horizon: number; base: Uint8Array; kind: Uint8Array }

function put(scene: Scene, x: number, y: number, color: Rgb, kind: number): void {
  if (x < 0 || y < 0 || x >= scene.width || y >= scene.horizon) return;
  const i = y * scene.width + x;
  scene.base.set(color, i * 3);
  scene.kind[i] = kind;
}

function paintSky(scene: Scene, dice: () => number): void {
  const { width, horizon } = scene;
  for (let y = 0; y < horizon; y++) {
    const t = (y / horizon) ** 1.7;
    for (let x = 0; x < width; x++) {
      const star = y < horizon * 0.75 && dice() < 0.007 ? 40 + dice() * 130 : 0;
      put(scene, x, y, [5 + t * 44 + star, 7 + t * 23 + star, 22 + t * 48 + star], OPEN);
    }
  }
}

function paintCity(scene: Scene, dice: () => number, tall: number, wall: Rgb, lit: number): void {
  const { width, horizon } = scene;
  const step = Math.max(3, Math.floor(horizon / 10));
  for (let x = 0; x < width;) {
    const wide = step + Math.floor(dice() * step);
    // Two downtowns, and low houses everywhere else.
    const at = x / width;
    const town = Math.exp(-(((at - 0.27) / 0.16) ** 2)) + 0.62 * Math.exp(-(((at - 0.9) / 0.09) ** 2));
    const high = Math.max(2, Math.floor(horizon * (0.05 + town * tall * (0.5 + dice() * 0.9))));
    const top = horizon - high;
    for (let bx = x; bx < x + wide - 1; bx++) {
      for (let y = top; y < horizon; y++) {
        const window = (bx - x) % 2 === 1 && bx < x + wide - 2 && (horizon - y) % 2 === 1 && y > top;
        const warm = dice();
        if (window && dice() < lit) put(scene, bx, y, [150 + warm * 80, 116 + warm * 50, 60 + warm * 40], LAMP);
        else put(scene, bx, y, wall, WALL);
      }
    }
    if (high > horizon * 0.28) {
      const mast = x + (wide >> 1);
      const tip = top - Math.floor(high * 0.2);
      for (let y = tip; y < top; y++) put(scene, mast, y, wall, WALL);
      put(scene, mast, tip - 1, [230, 50, 50], LAMP);
    }
    x += wide;
  }
}

function paintBridge(scene: Scene): void {
  const { width, horizon } = scene;
  const deck = horizon - Math.max(2, Math.floor(horizon * 0.07));
  const top = horizon - Math.max(5, Math.floor(horizon * 0.32));
  const towers = [0.51, 0.71];
  for (let x = Math.floor(width * 0.41); x < width * 0.81; x++) {
    const nearest = Math.min(...towers.map((tower) => Math.abs(x / width - tower)));
    const slack = 1 - Math.min(1, nearest / 0.1);
    const cable = Math.round(top + (deck - top) * (1 - slack * slack));
    if (x % 3 === 0) for (let y = cable; y < deck; y++) put(scene, x, y, [44, 34, 58], WALL);
    put(scene, x, cable, [116, 84, 88], WALL);
    put(scene, x, deck, x % 4 === 0 ? [255, 214, 140] : [92, 48, 52], x % 4 === 0 ? LAMP : WALL);
  }
  for (const tower of towers) for (let y = top - 1; y < horizon; y++) put(scene, Math.floor(width * tower), y, [150, 58, 52], WALL);
}

function paintScene(width: number, horizon: number, seed: number): Scene {
  const scene = { width, horizon, base: new Uint8Array(width * horizon * 3), kind: new Uint8Array(width * horizon) };
  // Dice of its own, so resizing the window does not change the show.
  let state = seed;
  const dice = (): number => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) / 0x7fffff;
  };
  paintSky(scene, dice);
  paintCity(scene, dice, 0.36, [26, 28, 56], 0.1);
  paintBridge(scene);
  paintCity(scene, dice, 0.24, [8, 9, 20], 0.36);
  return scene;
}

// -------------------------------------------------------------------- show

function create(random: () => number): Running {
  const seed = Math.floor(random() * 1e6);
  let canvas = new PixelCanvas(0, 0);
  let scene = paintScene(0, 0, seed);
  let light = new Float32Array(0);
  let count = 0;
  const [sx, sy, vx, vy, age, life, fall, twinkle] = Array.from({ length: 8 }, () => new Float32Array(MOST));
  const tint = new Float32Array(MOST * 3);
  const glow = [0, 0, 0];
  let rockets: Rocket[] = [];
  let flashes: Flash[] = [];
  let wait = 0;
  /** Launches asked for since the last update: a place in the sky, or anywhere. */
  const asked: ({ x: number; y: number } | null)[] = [];

  const resize = (width: number, height: number): void => {
    if (canvas.width === width && canvas.height === height) return;
    canvas = new PixelCanvas(width, height);
    scene = paintScene(width, Math.floor(height * 0.72), seed);
    light = new Float32Array(scene.base.length);
    count = 0;
    rockets = [];
  };

  /** Leave light here, shared out between the four pixels it falls across. */
  const shine = (x: number, y: number, r: number, g: number, b: number, bright: number): void => {
    const left = Math.floor(x - 0.5);
    const top = Math.floor(y - 0.5);
    const fx = x - 0.5 - left;
    const fy = y - 0.5 - top;
    for (let k = 0; k < 4; k++) {
      const px = left + (k & 1);
      const py = top + (k >> 1);
      if (px < 0 || py < 0 || px >= scene.width || py >= scene.horizon) continue;
      const share = Math.min(1, 1.25 * (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy)) * bright;
      const i = (py * scene.width + px) * 3;
      // The brighter of the two, not their sum: a slow spark must not burn white.
      if (r * share > light[i]) light[i] = r * share;
      if (g * share > light[i + 1]) light[i + 1] = g * share;
      if (b * share > light[i + 2]) light[i + 2] = b * share;
    }
  };

  /** `dx` and `dy` are how far it would get. Drag stops it there, so its speed follows from that. */
  const spark = (x: number, y: number, dx: number, dy: number, color: Rgb, lasts: number, weight: number, flickers: boolean): void => {
    if (count >= MOST) return;
    const i = count++;
    sx[i] = x;
    sy[i] = y;
    vx[i] = dx * 1.8;
    vy[i] = dy * 1.8;
    age[i] = 0;
    life[i] = lasts;
    fall[i] = weight * scene.horizon;
    twinkle[i] = flickers ? 1 : 0;
    tint.set(color, i * 3);
  };

  /** Sparks thrown evenly over a sphere, seen from the side. */
  const ball = (x: number, y: number, reach: number, sparks: number, color: Rgb, lasts: number, weight: number, flickers = false): void => {
    const turn = random() * 6;
    for (let i = 0; i < sparks; i++) {
      const up = 1 - (2 * (i + 0.5)) / sparks;
      const out = Math.sqrt(1 - up * up) * Math.cos(i * 2.39996 + turn);
      const push = reach * (0.92 + random() * 0.16);
      spark(x, y, out * push, up * push, color, lasts * (0.75 + random() * 0.4), weight, flickers);
    }
  };

  const ring = (x: number, y: number, reach: number, color: Rgb): void => {
    const tilt = 0.3 + random() * 0.5;
    const turn = random() * Math.PI;
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      const along = Math.cos(a) * reach;
      const across = Math.sin(a) * reach * tilt;
      spark(x, y, along * Math.cos(turn) - across * Math.sin(turn), along * Math.sin(turn) + across * Math.cos(turn), color, 1.5, 0.1, false);
    }
  };

  const burst = (x: number, y: number): void => {
    const kind = KINDS[Math.floor(random() * KINDS.length)];
    const [shell, heart] = COLORS[Math.floor(random() * COLORS.length)];
    const color = kind === "willow" || kind === "palm" ? GOLD : shell;
    const reach = Math.min(scene.horizon, scene.width * 0.6) * (0.32 + random() * 0.14);
    flashes.push({ x, y, color, age: 0 });
    for (let i = 0; i < 3; i++) glow[i] += color[i] * 0.5;
    if (kind === "willow") return ball(x, y, reach, 90, color, 3, 0.2, true);
    if (kind === "crackle") return ball(x, y, reach, 130, color, 1.7, 0.12, true);
    if (kind === "ring") ring(x, y, reach * 1.15, color);
    else if (kind === "palm") ball(x, y, reach * 1.1, 18, color, 2, 0.22);
    else ball(x, y, reach, 130, color, 1.6, 0.12);
    ball(x, y, reach * 0.5, 44, heart, 1.2, 0.1);
  };

  const launch = (at: { x: number; y: number } | null): void => {
    const toX = scene.width * (at ? at.x : 0.12 + random() * 0.76);
    const toY = scene.horizon * (at ? Math.min(0.8, at.y) : 0.16 + random() * 0.32);
    rockets.push({ fromX: toX + (random() - 0.5) * scene.width * 0.12, toX, toY, t: 0, seconds: 0.75 + random() * 0.4 });
  };

  const fly = (seconds: number): void => {
    for (const rocket of rockets) {
      rocket.t = Math.min(1, rocket.t + seconds / rocket.seconds);
      // Fast off the ground and nearly still at the top, which is when it goes.
      const rise = 1 - (1 - rocket.t) ** 2;
      const x = rocket.fromX + (rocket.toX - rocket.fromX) * rise + Math.sin(rocket.t * 40) * 0.3;
      shine(x, scene.horizon - (scene.horizon - rocket.toY) * rise, ...GOLD, 0.9);
      if (rocket.t >= 1) burst(rocket.toX, rocket.toY);
    }
    rockets = rockets.filter((rocket) => rocket.t < 1);
  };

  /** The last spark takes the place of a dead one. */
  const drop = (i: number): void => {
    const last = --count;
    for (const list of [sx, sy, vx, vy, age, life, fall, twinkle]) list[i] = list[last];
    tint.copyWithin(i * 3, last * 3, last * 3 + 3);
  };

  const burn = (seconds: number): void => {
    const drag = Math.exp(-1.8 * seconds);
    for (let i = count - 1; i >= 0; i--) {
      age[i] += seconds;
      if (age[i] >= life[i]) {
        drop(i);
        continue;
      }
      vx[i] *= drag;
      vy[i] = vy[i] * drag + fall[i] * seconds;
      const left = 1 - age[i] / life[i];
      const flicker = twinkle[i] === 1 && left < 0.6;
      const bright = Math.min(1.15, left * 2.2) * (flicker ? (random() < 0.45 ? 1.2 : 0.15) : 1);
      const white = flicker ? 0.6 : age[i] < 0.12 ? 0.7 : 0;
      const r = tint[i * 3] + (WHITE[0] - tint[i * 3]) * white;
      const g = tint[i * 3 + 1] + (WHITE[1] - tint[i * 3 + 1]) * white;
      const b = tint[i * 3 + 2] + (WHITE[2] - tint[i * 3 + 2]) * white;
      const dx = vx[i] * seconds;
      const dy = vy[i] * seconds;
      // A fast spark crosses several pixels in a frame, and lights them all.
      const steps = Math.min(8, 1 + Math.floor(Math.abs(dx) + Math.abs(dy)));
      for (let n = 1; n <= steps; n++) shine(sx[i] + (dx * n) / steps, sy[i] + (dy * n) / steps, r, g, b, bright);
      sx[i] += dx;
      sy[i] += dy;
    }
  };

  // --------------------------------------------------------------- picture

  const drawAir = (time: number): void => {
    const { base, kind } = scene;
    for (let i = 0; i < kind.length; i++) {
      const c = i * 3;
      const lamp = kind[i] === LAMP;
      // A burst lights the haze everywhere a little, and the buildings more.
      const haze = lamp ? 0 : kind[i] === WALL ? 0.14 : 0.05;
      const star = kind[i] === OPEN && base[c] > 60 ? 0.75 + 0.25 * Math.sin(time * 2 + i) : 1;
      const open = kind[i] === OPEN ? 1 : 0;
      canvas.data[i] = pack(
        base[c] * star + glow[0] * haze + light[c] * open,
        base[c + 1] * star + glow[1] * haze + light[c + 1] * open,
        base[c + 2] * star + glow[2] * haze + light[c + 2] * open,
      );
    }
    flashes.forEach(drawFlash);
  };

  /** The round glow in the air as a shell goes off. */
  const drawFlash = (flash: Flash): void => {
    const reach = scene.horizon * 0.55;
    const power = 0.4 * (1 - flash.age / 0.6) ** 2;
    const { data, width } = canvas;
    const [r, g, b] = flash.color;
    for (let y = Math.max(0, Math.floor(flash.y - reach)); y < Math.min(scene.horizon, flash.y + reach); y++) {
      for (let x = Math.max(0, Math.floor(flash.x - reach)); x < Math.min(width, flash.x + reach); x++) {
        const i = y * width + x;
        const near = 1 - Math.hypot(x - flash.x, y - flash.y) / reach;
        if (near <= 0 || scene.kind[i] !== OPEN) continue;
        const add = power * near * near;
        const under = data[i];
        data[i] = pack(((under >> 16) & 255) + r * add, ((under >> 8) & 255) + g * add, (under & 255) + b * add);
      }
    }
  };

  /** The sky upside down, squeezed so the bursts fit in it, and shaken sideways. */
  const drawWater = (time: number): void => {
    const { data, width, height } = canvas;
    const { horizon } = scene;
    const deep = height - horizon;
    for (let row = 0; row < deep && horizon > 0; row++) {
      const near = (row + 0.5) / deep;
      const keep = 0.72 - near * 0.2;
      for (let x = 0; x < width; x++) {
        const swell = Math.sin(row * 1.9 - time * 2.6 + Math.sin(x * 0.11 + time * 0.8) * 1.6);
        const from = Math.max(0, Math.min(horizon - 1, horizon - 1 - Math.floor(row * 2.1 + swell * (0.4 + near))));
        const at = Math.max(0, Math.min(width - 1, Math.floor(x + swell * (0.6 + near * 3))));
        const sky = data[from * width + at];
        const glint = Math.sin(x * 0.7 + row * 2.3 + time * 3) * Math.sin(x * 0.23 - time * 1.7 + row) > 0.88 ? 20 : 0;
        data[(horizon + row) * width + x] = pack(
          ((sky >> 16) & 255) * keep + 2 + glint,
          ((sky >> 8) & 255) * keep + 5 + glint,
          (sky & 255) * keep + 14 + glint,
        );
      }
    }
  };

  return {
    update(seconds, { width, height }) {
      resize(width, height * 2);
      const fade = Math.exp(-2.1 * seconds);
      for (let i = 0; i < light.length; i++) light[i] *= fade;
      for (let i = 0; i < 3; i++) glow[i] *= Math.exp(-2.6 * seconds);
      asked.forEach(launch);
      asked.length = 0;
      wait -= seconds;
      if (wait <= 0) {
        launch(null);
        wait = random() < 0.25 ? 0.15 : 0.5 + random() * 0.9;
      }
      fly(seconds);
      burn(seconds);
      for (const flash of flashes) flash.age += seconds;
      flashes = flashes.filter((flash) => flash.age < 0.6);
    },
    key(event) {
      if (event.key !== "space") return false;
      asked.push(null);
      return true;
    },
    draw({ ui, time }) {
      ui.draw((s) => {
        resize(s.width, s.height * 2);
        drawAir(time);
        drawWater(time);
        drawPixels(s, canvas);
        ui.ctx.hit({
          rect: s.hitRect(),
          onClick: (x, y) => asked.push({ x: (x + 0.5) / s.width, y: (y * 2 + 1) / Math.max(1, scene.horizon) }),
        });
      });
    },
  };
}

export const fireworks: Piece = {
  name: "fireworks",
  title: "Fireworks",
  about: "A show over the bay at night, and over again in the water.",
  hints: "click or space launch one",
  create,
};
