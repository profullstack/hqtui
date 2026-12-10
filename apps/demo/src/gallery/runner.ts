/**
 * Running late, down an aisle of servers that does not end.
 *
 * The aisle is a box with no far wall: every pixel is a ray, and which side it
 * meets first, and how far down, says all there is to say about its color.
 * Nothing is stored, so there is no end to it to run out of.
 */
import { Attr, drawPixels, hex, PixelCanvas, Spring, type Color, type Surface } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

type Rgb = readonly [red: number, green: number, blue: number];

/** The aisle, in meters: from the middle to a side, and floor to ceiling. */
const SIDE = 3;
const HIGH = 3.5;
const RACK = 1.7;
/** Where your eyes are: this high, and this far behind the runner. */
const EYE = 2.15;
const BEHIND = 3.8;
const LANE = 1.9;
const DEEP = 1.2;
/** Every so far, the lights are another color. */
const ZONE = 260;
const ZONES: readonly Rgb[] = [[40, 190, 255], [255, 70, 190], [70, 255, 150], [255, 160, 50], [150, 110, 255]];
const LEDS: readonly Rgb[] = [[70, 255, 140], [70, 220, 255], [70, 255, 140], [255, 190, 60], [255, 70, 70]];

interface Thing { x: number; z: number; kind: "crate" | "rack" | "spark" | "orb"; taken?: boolean }
interface Bit { x: number; y: number; vx: number; vy: number; left: number; color: Color }

const byte = (v: number): number => (v > 255 ? 255 : v < 0 ? 0 : v | 0);
const pack = (r: number, g: number, b: number): Color => 0x1000000 | (byte(r) << 16) | (byte(g) << 8) | byte(b);
const fract = (v: number): number => v - Math.floor(v);

function hash(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const tall = (kind: Thing["kind"]): number => (kind === "rack" ? 2 : kind === "spark" ? 1.2 : 1);

function create(random: () => number): Running {
  let canvas = new PixelCanvas(0, 0);
  let focal = 1;
  let middle = 0;
  let horizon = 0;
  const lane = new Spring(0, { stiffness: 260, damping: 24 });
  let want = 0;
  /** Meters run, and meters a second. */
  let run = 0;
  let speed = 9;
  let best = 0;
  let orbs = 0;
  let nextRow = 34;
  /** Seconds since the crash, or -1 while still running. */
  let down = -1;
  let legs = 0;
  let things: Thing[] = [];
  let bits: Bit[] = [];

  const restart = (): void => {
    run = 0;
    speed = 9;
    orbs = 0;
    nextRow = 34;
    down = -1;
    want = 0;
    lane.set(0);
    things = [];
    bits = [];
  };

  const dodge = (way: number): void => {
    if (down >= 0) return;
    want = Math.max(-1, Math.min(1, want + way));
    lane.to(want * LANE);
  };
  const again = (): void => {
    if (down > 0.5) restart();
  };

  /** One row across the aisle, always with a way through it. */
  const block = (): void => {
    const open = Math.floor(random() * 3) - 1;
    const kinds = ["crate", "rack", "spark"] as const;
    const both = random() < Math.min(0.85, 0.35 + run / 900);
    const spare = open === 0 ? (random() < 0.5 ? -1 : 1) : random() < 0.5 ? 0 : -open;
    for (const at of [-1, 0, 1]) {
      if (at === open || (!both && at === spare)) continue;
      things.push({ x: at * LANE, z: nextRow, kind: kinds[Math.floor(random() * 3)] });
    }
    for (let i = -1; i <= 1; i++) things.push({ x: open * LANE, z: nextRow + i * 1.8, kind: "orb" });
    nextRow += 6 + speed * (0.75 + random() * 0.35);
  };

  const burst = (count: number, power: number, colors: Color[]): void => {
    for (let i = 0; i < count; i++) {
      const a = random() * Math.PI * 2;
      const push = power * canvas.height * (0.2 + random());
      bits.push({ x: toX(lane.value, BEHIND), y: toY(0.8, BEHIND), vx: Math.cos(a) * push, vy: Math.sin(a) * push - power * canvas.height * 0.4, left: 0.4 + random() * 0.8, color: colors[i % colors.length] });
    }
  };

  const meet = (thing: Thing): void => {
    const ahead = thing.z - run - BEHIND;
    const near = Math.abs(thing.x - lane.value);
    if (thing.kind === "orb") {
      if (thing.taken || Math.abs(ahead) > 0.7 || near > 0.9) return;
      thing.taken = true;
      orbs++;
      burst(6, 0.35, [hex("#8ff7ff"), hex("#ffffff")]);
    } else if (ahead < 0.35 && ahead > -DEEP && near < 1.15) {
      down = 0;
      best = Math.max(best, run);
      burst(70, 1, [hex("#ffd27a"), hex("#ff7a3c"), hex("#ff4a5a"), hex("#ffffff")]);
    }
  };

  const advance = (seconds: number): void => {
    lane.update(seconds);
    for (const bit of bits) {
      bit.left -= seconds;
      bit.vy += canvas.height * 1.4 * seconds;
      bit.x += bit.vx * seconds;
      bit.y += bit.vy * seconds;
    }
    bits = bits.filter((bit) => bit.left > 0);
    if (down >= 0) {
      down += seconds;
      return;
    }
    speed = Math.min(26, speed + seconds * 0.28);
    run += speed * seconds;
    legs += seconds * (7 + speed * 0.35);
    while (nextRow < run + 90) block();
    things = things.filter((thing) => thing.z > run - 2);
    things.forEach(meet);
  };

  // --------------------------------------------------------------- picture

  const eyeX = (): number => lane.value * 0.6;
  const toX = (x: number, far: number): number => middle + ((x - eyeX()) / far) * focal;
  const toY = (y: number, far: number): number => horizon + ((EYE - y) / far) * focal;
  const fog = (far: number): number => Math.exp(-far * 0.036);

  /** Where the lights are now, on their way from one color to the next. */
  const mood = (z: number): Rgb => {
    const at = Math.max(0, z / ZONE);
    const a = ZONES[Math.floor(at) % ZONES.length];
    const b = ZONES[(Math.floor(at) + 1) % ZONES.length];
    const t = Math.max(0, Math.min(1, (fract(at) - 0.85) / 0.15));
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };

  const drawAisle = (time: number): void => {
    const { data, width, height } = canvas;
    const ex = eyeX();
    const [ar, ag, ab] = mood(run);
    for (let py = 0; py < height; py++) {
      const dy = (py + 0.5 - horizon) / focal;
      const toFlat = dy > 0 ? EYE / dy : (HIGH - EYE) / Math.max(1e-6, -dy);
      for (let px = 0; px < width; px++) {
        const dx = (px + 0.5 - middle) / focal;
        const toWall = dx === 0 ? 999 : (dx > 0 ? SIDE - ex : SIDE + ex) / Math.abs(dx);
        const far = Math.min(toFlat, toWall, 120);
        const z = run + far;
        let r = 10;
        let g = 13;
        let b = 20;
        if (toWall < toFlat) {
          const y = EYE - dy * far;
          const rack = Math.floor(z / RACK);
          const along = z / RACK - rack;
          const slot = Math.floor(y / 0.19);
          if (y > 3.05) [r, g, b] = [9, 11, 17];
          else if (along < 0.07) [r, g, b] = [2, 3, 5];
          else if (along < 0.13) [r, g, b] = [ar * 0.75, ag * 0.75, ab * 0.75];
          else {
            const plate = fract(y / 0.19) < 0.2 ? 8 : 26 + hash(rack, slot) * 18;
            [r, g, b] = [plate * 0.85, plate, plate * 1.3];
            const column = Math.floor(along * 22);
            const id = hash(rack * 31 + (dx > 0 ? 7 : 0), slot * 17 + column);
            // Blinking, each at a speed of its own, and most of them not there.
            if (id > 0.8 && column % 2 === 0 && fract(y / 0.19) >= 0.2 && Math.sin(time * (2 + id * 40) + id * 900) > -0.3) {
              [r, g, b] = LEDS[Math.floor(id * 1000) % LEDS.length];
            }
          }
        } else {
          const x = ex + dx * far;
          const edge = Math.max(0, Math.abs(x) - 1.6) / 1.4;
          const strip = Math.abs(x) < 0.42 && fract(z / 5) < 0.45;
          if (dy > 0) {
            const tile = fract(z / 1.2) < 0.06 || Math.abs(fract(x / 1.2) - 0.5) < 0.03 ? -5 : 0;
            const line = Math.abs(Math.abs(x) - LANE / 2) < 0.045 ? 0.42 : 0;
            const glow = edge * edge * 0.3 + line;
            const lamp = strip ? 26 : 0;
            [r, g, b] = [15 + tile + ar * glow + lamp, 18 + tile + ag * glow + lamp, 26 + tile + ab * glow + lamp];
          } else if (strip) [r, g, b] = [225, 240, 255];
          else {
            const tray = Math.abs(Math.abs(x) - 1.7) < 0.3 ? 16 + fract(z * 2) * 8 : 0;
            [r, g, b] = [10 + tray, 12 + tray, 18 + tray * 1.3];
          }
        }
        const clear = fog(far);
        const haze = (1 - clear) * 0.34;
        data[py * width + px] = pack(r * clear + ar * haze, g * clear + ag * haze, b * clear + ab * haze);
      }
    }
  };

  const faceColor = (kind: Thing["kind"], u: number, v: number, time: number, z: number): Rgb => {
    if (kind === "crate") return v < 0.3 || v > 0.86 ? (fract(u * 4 + v * 1.5) < 0.5 ? [255, 196, 40] : [24, 22, 20]) : fract(u * 3) < 0.08 ? [60, 40, 24] : [132, 92, 52];
    if (kind === "rack") {
      const slot = fract(v * 10);
      if (slot < 0.25 || u < 0.06 || u > 0.94) return [58, 64, 78];
      return hash(Math.floor(u * 9) + Math.floor(z), Math.floor(v * 10)) > 0.72 && Math.sin(time * 14 + v * 60) > 0 ? [255, 66, 66] : [24, 27, 36];
    }
    // Bare wire, and it is live.
    const wire = Math.abs(v - 0.5 - Math.sin(u * 17 + time * 31) * 0.2 - Math.sin(u * 41 - time * 47) * 0.1);
    if (wire < 0.12) return [225, 245, 255];
    if (u < 0.12 || u > 0.88) return [120, 126, 140];
    return wire < 0.3 ? [60, 130, 255] : [14, 22, 52];
  };

  const shade = (px: number, py: number, color: Rgb, far: number, light: number): void => {
    const clear = fog(far);
    const [ar, ag, ab] = mood(run);
    const haze = (1 - clear) * 0.34;
    canvas.set(px, py, pack(color[0] * clear * light + ar * haze, color[1] * clear * light + ag * haze, color[2] * clear * light + ab * haze));
  };

  const drawBox = (thing: Thing, time: number): void => {
    const near = thing.z - run;
    if (near < 0.4) return;
    const high = tall(thing.kind);
    const [x0, x1] = [thing.x - 0.82, thing.x + 0.82];
    const [top, bottom] = [toY(high, near), toY(0, near)];
    // The side of it that faces the middle of the view.
    const edge = x0 > eyeX() ? x0 : x1 < eyeX() ? x1 : null;
    if (edge !== null) {
      const ends = [toX(edge, near), toX(edge, near + DEEP)].sort((a, b) => a - b);
      for (let px = Math.max(0, Math.floor(ends[0])); px <= ends[1] && px < canvas.width; px++) {
        const far = Math.max(near, Math.min(near + DEEP, ((edge - eyeX()) * focal) / (px + 0.5 - middle)));
        const end = toY(0, far);
        for (let py = Math.max(0, Math.floor(toY(high, far))); py < end && py < canvas.height; py++) shade(px, py, [60, 58, 62], far, 0.6);
      }
    }
    for (let py = Math.max(0, Math.floor(toY(high, near + DEEP))); high < EYE && py < top && py < canvas.height; py++) {
      const far = ((EYE - high) * focal) / (py + 0.5 - horizon);
      for (let px = Math.max(0, Math.floor(toX(x0, far))); px < toX(x1, far) && px < canvas.width; px++) shade(px, py, [150, 138, 126], far, 1);
    }
    const left = toX(x0, near);
    const wide = toX(x1, near) - left;
    for (let py = Math.max(0, Math.floor(top)); py < Math.min(canvas.height, bottom); py++) {
      const v = 1 - (py + 0.5 - top) / (bottom - top);
      for (let px = Math.max(0, Math.floor(left)); px < Math.min(canvas.width, left + wide); px++) {
        shade(px, py, faceColor(thing.kind, (px + 0.5 - left) / wide, v, time, thing.z), near, 1.15);
      }
    }
  };

  const drawOrb = (thing: Thing, time: number): void => {
    const far = thing.z - run;
    if (thing.taken || far < 0.8) return;
    const r = (focal * 0.3) / far;
    const x = toX(thing.x, far);
    const y = toY(0.75 + Math.sin(time * 5 + thing.z) * 0.12, far);
    for (let py = Math.floor(y - r); py <= y + r; py++) {
      for (let px = Math.floor(x - r); px <= x + r; px++) {
        const d = Math.hypot(px + 0.5 - x, py + 0.5 - y) / r;
        if (d < 1) canvas.add(px, py, d < 0.4 ? pack(200, 255, 255) : pack(60, 220, 255), (1 - d) * 1.5 * fog(far));
      }
    }
  };

  /** A limb: a line as thick as it needs to be. */
  const limb = (x0: number, y0: number, x1: number, y1: number, r: number, color: Color): void => {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= steps; i++) canvas.disc(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, Math.max(0.7, r), color);
  };

  const drawRunner = (): void => {
    const m = focal / BEHIND;
    const x = toX(lane.value, BEHIND);
    const ground = toY(0, BEHIND);
    const hop = Math.abs(Math.sin(legs)) * 0.1 * m;
    const lean = Math.max(-0.25, Math.min(0.25, lane.velocity * 0.02)) * m;
    for (let px = -0.45 * m; px <= 0.45 * m; px++) for (let py = -0.08 * m; py <= 0.08 * m; py++) {
      if ((px / 0.45) ** 2 + (py / 0.08) ** 2 < m * m) canvas.set(x + px, ground + py, pack(0, 0, 0), 0.55);
    }
    const hip = ground - 0.72 * m - hop;
    const neck = ground - 1.22 * m - hop;
    for (const way of [-1, 1]) {
      const kick = Math.max(0, Math.sin(legs + (way > 0 ? Math.PI : 0)));
      const foot = ground - kick * 0.42 * m;
      const hipX = x + way * 0.11 * m;
      limb(hipX, hip, hipX + way * 0.03 * m, (hip + foot) / 2 - 0.02 * m, 0.1 * m, pack(66, 78, 120));
      limb(hipX + way * 0.03 * m, (hip + foot) / 2, hipX, foot - 0.06 * m, 0.08 * m, pack(52, 62, 100));
      limb(hipX, foot - 0.05 * m, hipX + way * 0.04 * m, foot - 0.03 * m, 0.08 * m, pack(240, 244, 250));
      const elbow = neck + (0.32 - kick * 0.12) * m;
      limb(x + lean + way * 0.24 * m, neck + 0.06 * m, x + lean + way * 0.36 * m, elbow, 0.08 * m, pack(214, 84, 30));
      limb(x + lean + way * 0.36 * m, elbow, x + lean + way * 0.26 * m, elbow + (0.16 - kick * 0.3) * m, 0.065 * m, pack(232, 176, 136));
    }
    limb(x, hip, x + lean, neck + 0.1 * m, 0.2 * m, pack(255, 116, 40));
    limb(x + lean * 0.4, hip - 0.12 * m, x + lean * 0.8, neck + 0.22 * m, 0.11 * m, pack(60, 220, 235));
    canvas.disc(x + lean * 1.3, neck - 0.14 * m, 0.16 * m, pack(58, 36, 30));
    limb(x + lean * 1.3 - 0.12 * m, neck - 0.16 * m, x + lean * 1.3 + 0.12 * m, neck - 0.16 * m, 0.04 * m, pack(255, 90, 90));
  };

  const drawCrash = (): void => {
    const hurt = Math.max(0, 0.55 - down * 0.9) + 0.16;
    for (let i = 0; i < canvas.data.length; i++) {
      const c = canvas.data[i];
      canvas.data[i] = pack(((c >> 16) & 255) * (1 - hurt * 0.5) + 190 * hurt, ((c >> 8) & 255) * (1 - hurt), (c & 255) * (1 - hurt));
    }
  };

  const drawWords = (s: Surface): void => {
    const white = pack(240, 246, 255);
    s.text(2, 1, `${Math.floor(run)} m`, { fg: white, attrs: Attr.Bold });
    s.text(2, 2, `${orbs} packets`, { fg: pack(110, 230, 255) });
    const top = `best ${Math.floor(Math.max(best, run))} m`;
    s.text(s.width - top.length - 2, 1, top, { fg: pack(150, 170, 200) });
    if (down < 0.35) return;
    const lines = ["connection reset", `${Math.floor(run)} m, ${orbs} packets delivered`, "space to run again"];
    const wide = Math.min(s.width, 38);
    const box = s.sub(Math.floor((s.width - wide) / 2), Math.max(0, Math.floor(s.height / 2) - 4), wide, 7);
    box.fill({ bg: pack(16, 10, 16) });
    lines.forEach((line, i) => box.textAligned(1 + i * 2, line, "center", { fg: i === 0 ? pack(255, 110, 110) : i === 1 ? white : pack(150, 160, 180), attrs: i === 0 ? Attr.Bold : 0 }));
  };

  const resize = (width: number, height: number): void => {
    if (canvas.width !== width || canvas.height !== height) canvas = new PixelCanvas(width, height);
    focal = Math.max(1, width * 0.42, height * 0.72);
    const shake = down >= 0 && down < 0.5 ? (0.5 - down) * 7 : 0;
    middle = width / 2 + Math.sin(down * 70) * shake;
    horizon = height * 0.42 + Math.cos(down * 55) * shake + (down < 0 ? Math.sin(legs * 2) * 0.35 : 0);
  };

  return {
    update(seconds, { width, height }) {
      resize(width, height * 2);
      advance(seconds);
    },
    key(event) {
      if (event.key === "left" || event.key === "a") dodge(-1);
      else if (event.key === "right" || event.key === "d") dodge(1);
      else if (event.key === "space" || event.key === "enter") again();
      else return false;
      return true;
    },
    draw({ ui, time }) {
      ui.draw((s) => {
        resize(s.width, s.height * 2);
        drawAisle(time);
        const order = [...things].sort((a, b) => b.z - a.z);
        // Whatever is past the runner is drawn over them.
        const drawThing = (thing: Thing): void => (thing.kind === "orb" ? drawOrb(thing, time) : drawBox(thing, time));
        for (const thing of order) if (thing.z - run >= BEHIND && thing.z - run < 90) drawThing(thing);
        drawRunner();
        for (const thing of order) if (thing.z - run < BEHIND) drawThing(thing);
        for (const bit of bits) canvas.add(bit.x, bit.y, bit.color, Math.min(1, bit.left * 2));
        if (down >= 0) drawCrash();
        drawPixels(s, canvas);
        drawWords(s);
        ui.ctx.hit({
          rect: s.hitRect(),
          onClick: (x) => (down >= 0 ? again() : dodge(x < s.width / 2 ? -1 : 1)),
        });
      });
    },
  };
}

export const runner: Piece = {
  name: "runner",
  title: "Runner",
  about: "Late, and the server aisle does not end. Mind the crates.",
  hints: "←→ or click dodge  space run again",
  create,
};
