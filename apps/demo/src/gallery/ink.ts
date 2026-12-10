/**
 * Ink in water, on paper.
 *
 * Stable fluids: everything asks where it was a moment ago and takes what was
 * there, and then the flow is corrected until nothing piles up anywhere. The
 * flow is worked out on a grid half as fine as the ink it carries, since ink
 * has edges and water does not. Inks take color out of the paper rather than
 * adding any, so where two meet they darken as real ones do.
 */
import { drawPixels, PixelCanvas, type Color } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

/** How strongly each ink takes red, green and blue out of the paper: indigo, vermilion, jade. */
const INKS = [[2.6, 1.75, 0.55], [0.22, 2.0, 2.3], [2.2, 0.6, 1.25]] as const;
const PAPER = [244, 236, 220] as const;
/** Passes over the pressure. More make the swirls rounder, and cost more. */
const PASSES = 14;

interface Stir { x: number; y: number; dx: number; dy: number; ink: number; color: number }

const byte = (v: number): number => (v > 255 ? 255 : v < 0 ? 0 : v | 0);
const pack = (r: number, g: number, b: number): Color => 0x1000000 | (byte(r) << 16) | (byte(g) << 8) | byte(b);

/** Read between the points of a grid. */
function sample(grid: Float32Array, width: number, height: number, x: number, y: number): number {
  const cx = x < 0 ? 0 : x > width - 1.001 ? width - 1.001 : x;
  const cy = y < 0 ? 0 : y > height - 1.001 ? height - 1.001 : y;
  const ix = cx | 0;
  const iy = cy | 0;
  const fx = cx - ix;
  const i = iy * width + ix;
  const top = grid[i] + (grid[i + 1] - grid[i]) * fx;
  const low = grid[i + width] + (grid[i + width + 1] - grid[i + width]) * fx;
  return top + (low - top) * (cy - iy);
}

class Fluid {
  /** The size of the ink, in pixels, and of the flow. */
  readonly width: number;
  readonly height: number;
  readonly gw: number;
  readonly gh: number;
  inks: Float32Array[];
  private spare: Float32Array[];
  private u: Float32Array;
  private v: Float32Array;
  private u2: Float32Array;
  private v2: Float32Array;
  private curl: Float32Array;
  private pressure: Float32Array;
  private spread: Float32Array;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.gw = Math.max(3, width >> 1);
    this.gh = Math.max(3, height >> 1);
    const pixels = (): Float32Array => new Float32Array(width * height);
    const cells = (): Float32Array => new Float32Array(this.gw * this.gh);
    this.inks = INKS.map(pixels);
    this.spare = INKS.map(pixels);
    [this.u, this.v, this.u2, this.v2] = [cells(), cells(), cells(), cells()];
    [this.curl, this.pressure, this.spread] = [cells(), cells(), cells()];
  }

  clear(): void {
    for (const ink of this.inks) ink.fill(0);
  }

  /** Push the water at a place, and leave ink there. Pixels, and pixels a second. */
  stir({ x, y, dx, dy, ink, color }: Stir, radius: number): void {
    this.dab(this.u, this.gw, this.gh, x / 2, y / 2, radius / 2, dx / 2);
    this.dab(this.v, this.gw, this.gh, x / 2, y / 2, radius / 2, dy / 2);
    if (ink > 0) this.dab(this.inks[color], this.width, this.height, x, y, radius * 0.8, ink);
  }

  private dab(grid: Float32Array, width: number, height: number, x: number, y: number, radius: number, amount: number): void {
    const reach = radius * 2.5;
    for (let py = Math.max(0, Math.floor(y - reach)); py < Math.min(height, y + reach); py++) {
      for (let px = Math.max(0, Math.floor(x - reach)); px < Math.min(width, x + reach); px++) {
        const d = ((px - x) ** 2 + (py - y) ** 2) / (radius * radius);
        grid[py * width + px] += amount * Math.exp(-d);
      }
    }
  }

  step(seconds: number): void {
    this.swirl(seconds);
    this.carryFlow(seconds);
    this.settle();
    this.carryInk(seconds);
  }

  /** A coarse grid loses its small whirls. Spin them back up where they are. */
  private swirl(seconds: number): void {
    const { gw, gh, u, v, curl } = this;
    for (let y = 1; y < gh - 1; y++) {
      for (let i = y * gw + 1; i < y * gw + gw - 1; i++) curl[i] = (v[i + 1] - v[i - 1] - u[i + gw] + u[i - gw]) / 2;
    }
    for (let y = 2; y < gh - 2; y++) {
      for (let i = y * gw + 2; i < y * gw + gw - 2; i++) {
        const nx = Math.abs(curl[i + 1]) - Math.abs(curl[i - 1]);
        const ny = Math.abs(curl[i + gw]) - Math.abs(curl[i - gw]);
        const push = (curl[i] * 5 * seconds) / (Math.hypot(nx, ny) + 1e-3);
        u[i] += ny * push;
        v[i] -= nx * push;
      }
    }
  }

  private carryFlow(seconds: number): void {
    const { gw, gh, u, v, u2, v2 } = this;
    const keep = Math.exp(-0.5 * seconds);
    for (let y = 1; y < gh - 1; y++) {
      for (let x = 1; x < gw - 1; x++) {
        const i = y * gw + x;
        const fromX = x - u[i] * seconds;
        const fromY = y - v[i] * seconds;
        u2[i] = sample(u, gw, gh, fromX, fromY) * keep;
        v2[i] = sample(v, gw, gh, fromX, fromY) * keep;
      }
    }
    [this.u, this.u2, this.v, this.v2] = [u2, u, v2, v];
  }

  /** Find the pressure that stops water piling up anywhere, and let it push. */
  private settle(): void {
    const { gw, gh, u, v, pressure, spread } = this;
    for (let y = 1; y < gh - 1; y++) {
      for (let i = y * gw + 1; i < y * gw + gw - 1; i++) spread[i] = (u[i + 1] - u[i - 1] + v[i + gw] - v[i - gw]) / 2;
    }
    for (let pass = 0; pass < PASSES; pass++) {
      for (let y = 1; y < gh - 1; y++) {
        for (let i = y * gw + 1; i < y * gw + gw - 1; i++) {
          const want = (pressure[i - 1] + pressure[i + 1] + pressure[i - gw] + pressure[i + gw] - spread[i]) / 4;
          // A little past the answer, which gets there sooner.
          pressure[i] += (want - pressure[i]) * 1.5;
        }
      }
    }
    for (let y = 1; y < gh - 1; y++) {
      for (let i = y * gw + 1; i < y * gw + gw - 1; i++) {
        u[i] -= (pressure[i + 1] - pressure[i - 1]) / 2;
        v[i] -= (pressure[i + gw] - pressure[i - gw]) / 2;
      }
    }
  }

  private carryInk(seconds: number): void {
    const { width, height, gw, gh, u, v } = this;
    const keep = Math.exp(-0.1 * seconds);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const fromX = x - sample(u, gw, gh, x / 2, y / 2) * 2 * seconds;
        const fromY = y - sample(v, gw, gh, x / 2, y / 2) * 2 * seconds;
        for (let n = 0; n < INKS.length; n++) this.spare[n][i] = sample(this.inks[n], width, height, fromX, fromY) * keep;
      }
    }
    [this.inks, this.spare] = [this.spare, this.inks];
  }
}

function create(random: () => number): Running {
  let canvas = new PixelCanvas(0, 0);
  let fluid = new Fluid(0, 0);
  let paper = new Float32Array(0);
  let color = 0;
  let pointer: { x: number; y: number } | null = null;
  /** Seconds since anyone touched it. Left alone, it stirs itself. */
  let idle = 99;
  const stirs: Stir[] = [];
  const brushes = [0, 1].map((n) => ({ phase: n * 2.4 + random() * 6, pace: 0.7 + random() * 0.25, x: -1, y: -1, color: n }));

  const resize = (width: number, height: number): void => {
    if (canvas.width === width && canvas.height === height) return;
    canvas = new PixelCanvas(width, height);
    fluid = new Fluid(width, height);
    // Fibers: long and faint, mostly lying one way, and no straight line among them.
    paper = Float32Array.from({ length: width * height }, (_, i) => {
      const x = i % width;
      const y = Math.floor(i / width);
      const fiber = Math.sin(x * 0.35 + Math.sin(y * 1.7) * 2.2) * Math.sin(y * 2.1 + x * 0.07);
      const edge = ((x / width) * 2 - 1) ** 6 + ((y / height) * 2 - 1) ** 6;
      return 1 + fiber * 0.008 + (random() - 0.5) * 0.02 - edge * 0.07;
    });
  };

  /** Brushes that nobody is holding, on paths that never quite repeat. */
  const paintAlone = (seconds: number, time: number): void => {
    for (const brush of brushes) {
      const t = time * brush.pace + brush.phase;
      const x = canvas.width * (0.5 + 0.36 * Math.sin(t) + 0.08 * Math.sin(t * 2.7));
      const y = canvas.height * (0.5 + 0.3 * Math.sin(t * 1.31 + 1) + 0.1 * Math.cos(t * 2.3));
      const stroke = Math.floor(t / 2.2);
      // On for part of the way and off for the rest: a brush is lifted to be dipped.
      const down = t / 2.2 - stroke < 0.65;
      if (brush.x >= 0) stirs.push({
        x, y, dx: (x - brush.x) * 5, dy: (y - brush.y) * 5, ink: down ? seconds * 8 : 0, color: (stroke + brush.color) % INKS.length,
      });
      brush.x = x;
      brush.y = y;
    }
  };

  const touch = (x: number, y: number, ink: number): void => {
    const at = { x: x + 0.5, y: y * 2 + 1 };
    idle = 0;
    // Laid all along the way: a quick hand skips cells.
    const from = pointer ?? at;
    const steps = Math.min(40, 1 + Math.floor(Math.hypot(at.x - from.x, at.y - from.y) / 2));
    for (let n = 1; n <= steps; n++) stirs.push({
      x: from.x + ((at.x - from.x) * n) / steps, y: from.y + ((at.y - from.y) * n) / steps,
      dx: ((at.x - from.x) * 5) / steps, dy: ((at.y - from.y) * 5) / steps, ink, color,
    });
    pointer = at;
  };

  const drawInk = (): void => {
    const [a, b, c] = fluid.inks;
    const [[ar, ag, ab], [br, bg, bb], [cr, cg, cb]] = INKS;
    // Thin ink sits back and thick ink comes forward, which draws its edge.
    const body = (d: number): number => (d * d) / (d + 0.12);
    for (let i = 0; i < canvas.data.length; i++) {
      const p = paper[i];
      const da = body(a[i]);
      const db = body(b[i]);
      const dc = body(c[i]);
      canvas.data[i] = pack(
        PAPER[0] * p * Math.exp(-(da * ar + db * br + dc * cr)),
        PAPER[1] * p * Math.exp(-(da * ag + db * bg + dc * cg)),
        PAPER[2] * p * Math.exp(-(da * ab + db * bb + dc * cb)),
      );
    }
  };

  return {
    update(seconds, { width, height, time }) {
      resize(width, height * 2);
      idle += seconds;
      if (idle > 4) paintAlone(seconds, time);
      const radius = Math.max(1.5, Math.min(width, height * 2) * 0.045);
      for (const stir of stirs.splice(0)) fluid.stir(stir, radius);
      if (seconds > 0) fluid.step(seconds);
    },
    key(event) {
      if (event.key === "space") color = (color + 1) % INKS.length;
      else if (event.key === "c") fluid.clear();
      else return false;
      idle = 0;
      return true;
    },
    draw({ ui }) {
      ui.draw((s) => {
        resize(s.width, s.height * 2);
        drawInk();
        drawPixels(s, canvas);
        ui.ctx.hit({
          rect: s.hitRect(),
          onHover: (x, y) => touch(x, y, 0.02),
          onClick: (x, y) => {
            pointer = null;
            touch(x, y, 1.3);
          },
          onDrag: (x, y) => touch(x, y, 0.22),
        });
      });
    },
  };
}

export const ink: Piece = {
  name: "ink",
  title: "Ink",
  about: "Three inks in water, over paper. Put your hand in it.",
  hints: "drag paint  hover stir  space next ink  c clean paper",
  create,
};
