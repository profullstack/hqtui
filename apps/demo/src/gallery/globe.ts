/**
 * The Earth, turning, and a deploy going out around it.
 *
 * Every pixel of the disc is a ray that hits the ball at one place. Which place
 * only changes when the ball is tilted, so it is worked out once and kept, and
 * turning it is adding to a longitude.
 */
import { Attr, drawPixels, mix, PixelCanvas, WORLD_COUNTRIES, type Color, type Surface, type Theme } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

type Vec = [x: number, y: number, z: number];

/** The atlas: three quarters of a degree to a texel, as wide as the Earth is round. */
const ACROSS = 480;
const DOWN = 240;
const RAD = Math.PI / 180;
/** Where the sun is, from where you sit: up and to the left. */
const SUN: Vec = [-0.64, 0.4, 0.656];
const ORIGIN = { lon: -122.4, lat: 37.8 };

interface Region {
  code: string; place: string; lon: number; lat: number; base: number;
  /** Seconds until its copy arrives, then counting on below zero. */
  arrives: number;
  trip: number;
  version: number;
  ms: number;
}
const REGIONS: readonly [code: string, place: string, lon: number, lat: number, ms: number][] = [
  ["iad", "Virginia", -77.4, 39, 62], ["gru", "São Paulo", -46.6, -23.5, 176], ["fra", "Frankfurt", 8.7, 50.1, 144],
  ["jnb", "Johannesburg", 28, -26.2, 268], ["sin", "Singapore", 103.8, 1.35, 171], ["syd", "Sydney", 151.2, -33.9, 139],
];
/** Where people leave the lights on: longitude, latitude, and how many of them there are. */
const CITIES: readonly (readonly [lon: number, lat: number, size: number])[] = [
  [-74, 40.7, 9], [-87.6, 41.9, 6], [-118, 34, 7], [-122, 37.5, 4], [-95, 30, 5], [-84, 34, 4], [-80, 26, 4], [-99, 19, 6], [-112, 33, 2],
  [-46, -23, 7], [-58, -34, 4], [-77, -12, 2], [-74, 4.6, 3], [-38, -9, 3], [0, 51.5, 8], [2.3, 48.8, 6], [8, 50.5, 9], [12, 43, 6], [-4, 40, 5],
  [20, 52, 5], [37.6, 55.7, 6], [30, 50, 3], [29, 41, 4], [31, 30, 6], [51, 35.7, 3], [46, 24, 2], [55, 25, 3], [3.4, 6.5, 4], [28, -26, 4],
  [37, -1, 2], [77, 28.6, 9], [73, 19, 7], [88, 23, 7], [78, 14, 6], [67, 25, 3], [100, 14, 4], [104, 1.5, 3], [107, -6.5, 6], [121, 14.6, 3],
  [114, 23, 8], [121, 31, 9], [116, 39, 8], [105, 30, 5], [127, 37, 6], [139.7, 35.7, 9], [135, 34.7, 5], [151, -33.8, 3], [145, -37.8, 3],
];

const byte = (v: number): number => (v > 255 ? 255 : v < 0 ? 0 : v | 0);
const pack = (r: number, g: number, b: number): Color => 0x1000000 | (byte(r) << 16) | (byte(g) << 8) | byte(b);

function hash(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth noise that meets itself after `cells` across, as the world does. */
function noise(x: number, y: number, cells: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const at = (dx: number, dy: number): number => hash((ix + dx) % cells, iy + dy);
  const top = at(0, 0) + (at(1, 0) - at(0, 0)) * u;
  return top + (at(0, 1) + (at(1, 1) - at(0, 1)) * u - top) * v;
}

function rough(x: number, y: number, cells: number): number {
  let sum = 0;
  for (let octave = 0, share = 0.5; octave < 4; octave++, share /= 2) {
    const k = cells << octave;
    sum += share * noise((x / ACROSS) * k, (y / ACROSS) * k + octave * 17, k);
  }
  return sum;
}

// ------------------------------------------------------------------- atlas

interface Atlas { land: Uint8Array; ground: Uint8Array; lights: Float32Array; clouds: Float32Array }

/** Fill one outline, row by row: far quicker than asking of every texel which country it is in. */
function fillRing(land: Uint8Array, ring: readonly number[]): void {
  const crossings: number[] = [];
  for (let row = 0; row < DOWN; row++) {
    const lat = 90 - ((row + 0.5) * 180) / DOWN;
    crossings.length = 0;
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length;
      if (ring[i + 1] > lat === ring[j + 1] > lat) continue;
      crossings.push(ring[i] + ((lat - ring[i + 1]) / (ring[j + 1] - ring[i + 1])) * (ring[j] - ring[i]));
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const from = Math.max(0, Math.round(((crossings[i] + 180) / 360) * ACROSS));
      const to = Math.min(ACROSS, Math.round(((crossings[i + 1] + 180) / 360) * ACROSS));
      if (to > from) land.fill(1, row * ACROSS + from, row * ACROSS + to);
    }
  }
}

/** Simplified borders leave slivers of sea between neighbors. A texel with land on two sides is land. */
function closeSeams(land: Uint8Array): Uint8Array {
  return land.map((here, i) => here || (land[i - 1] & land[i + 1]) | (land[i - ACROSS] & land[i + ACROSS]));
}

function groundColor(x: number, y: number): Vec {
  const lat = 90 - ((y + 0.5) * 180) / DOWN;
  const lon = (x / ACROSS) * 360 - 180;
  const wild = rough(x, y, 24);
  if (lat < -62 || lat > 72 + wild * 8 || (lon > -58 && lon < -18 && lat > 61)) return [226, 236, 244];
  const sahara = lon > -18 && lon < 75 && lat > 13 && lat < 33;
  const outback = lon > 114 && lon < 144 && lat > -31 && lat < -19;
  const steppe = lon > 55 && lon < 112 && lat > 36 && lat < 47;
  if ((sahara || outback || steppe) && wild > 0.36) return [196 + wild * 50, 158 + wild * 40, 96 + wild * 30];
  const cold = Math.max(0, Math.abs(lat) - 48) / 30;
  return [44 + wild * 90 + cold * 60, 98 + wild * 64 + cold * 20, 40 + wild * 40 + cold * 60];
}

function drawAtlas(): Atlas {
  let land = new Uint8Array(ACROSS * DOWN);
  for (const country of WORLD_COUNTRIES) for (const ring of country.rings) fillRing(land, ring);
  land = new Uint8Array(closeSeams(closeSeams(land)));
  const ground = new Uint8Array(land.length * 3);
  const clouds = new Float32Array(land.length);
  for (let i = 0; i < land.length; i++) {
    const x = i % ACROSS;
    const y = Math.floor(i / ACROSS);
    if (land[i]) ground.set(groundColor(x, y), i * 3);
    clouds[i] = Math.max(0, Math.min(0.85, (rough(x, y * 1.7 + 300, 10) - 0.5) * 4.2));
  }
  const lights = new Float32Array(land.length);
  CITIES.forEach(([lon, lat, size], n) => {
    for (let i = 0; i < size * 22; i++) {
      const away = 8 * hash(n * 99 + i, 1) ** 2.2;
      const way = hash(n * 99 + i, 2) * Math.PI * 2;
      const x = Math.floor(((lon + 180 + (Math.cos(way) * away) / Math.cos(lat * RAD)) / 360) * ACROSS);
      const at = Math.floor(((90 - lat + Math.sin(way) * away) / 180) * DOWN) * ACROSS + x;
      if (land[at]) lights[at] = Math.min(1.2, lights[at] + 0.35 + hash(at, 3) * 0.4);
    }
  });
  return { land, ground, lights, clouds };
}

// ----------------------------------------------------------------- the view

function toVec(lon: number, lat: number): Vec {
  return [Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD), Math.cos(lat * RAD) * Math.cos(lon * RAD)];
}

/** Everything about the disc that stays put while the ball turns under it. */
class Disc {
  canvas: PixelCanvas;
  cx: number;
  cy: number;
  radius: number;
  tilt: number;
  /** The canvas before the ball is drawn: stars, and the glow of the air. */
  sky: Uint32Array;
  pixel: number[] = [];
  row: number[] = [];
  lon: number[] = [];
  sun: number[] = [];
  shine: number[] = [];
  rim: number[] = [];
  cover: number[] = [];

  constructor(width: number, height: number, panel: number, tilt: number) {
    this.canvas = new PixelCanvas(width, height);
    this.cx = (width - panel) / 2;
    this.cy = height / 2;
    this.radius = Math.min((width - panel) * 0.44, height * 0.43);
    this.tilt = tilt;
    this.sky = new Uint32Array(width * height);
    for (let i = 0; i < this.sky.length; i++) this.trace(i, i % width, Math.floor(i / width));
  }

  private trace(i: number, x: number, y: number): void {
    const nx = (x + 0.5 - this.cx) / this.radius;
    const ny = (this.cy - y - 0.5) / this.radius;
    const d = Math.hypot(nx, ny) || 1e-6;
    const star = x < this.cx * 2 && hash(x, y) < 0.007 ? 20 + hash(y, x) * 90 : 0;
    // The air, lit on the side the sun is.
    const facing = Math.max(0, 0.45 + (nx * SUN[0] + ny * SUN[1]) / d);
    const air = Math.exp(-Math.max(0, d - 1) * 13) * facing;
    this.sky[i] = pack(4 + star + air * 60, 6 + star + air * 120, 14 + star + air * 210);
    const edge = this.radius * (1 - d) + 0.5;
    if (edge <= 0) return;
    const nz = Math.sqrt(Math.max(0, 1 - d * d));
    const up = ny * Math.cos(this.tilt) + nz * Math.sin(this.tilt);
    const out = nz * Math.cos(this.tilt) - ny * Math.sin(this.tilt);
    this.pixel.push(i);
    this.row.push(Math.min(DOWN - 1, Math.floor((0.5 - Math.asin(Math.max(-1, Math.min(1, up))) / Math.PI) * DOWN)));
    this.lon.push((Math.atan2(nx, out) / (Math.PI * 2)) * ACROSS);
    const sun = nx * SUN[0] + ny * SUN[1] + nz * SUN[2];
    this.sun.push(sun);
    this.shine.push(Math.max(0, 2 * sun * nz - SUN[2]) ** 34);
    this.rim.push((1 - nz) ** 2.5 * facing);
    this.cover.push(Math.min(1, edge));
  }

  /** Where a point at this height over the ground is seen, or null if the ball is in the way. */
  place([x, y, z]: Vec, turn: number): { x: number; y: number; z: number } | null {
    const px = x * Math.cos(turn) - z * Math.sin(turn);
    const pz = x * Math.sin(turn) + z * Math.cos(turn);
    const ny = y * Math.cos(this.tilt) - pz * Math.sin(this.tilt);
    const nz = y * Math.sin(this.tilt) + pz * Math.cos(this.tilt);
    if (nz < 0 && px * px + ny * ny < 1) return null;
    return { x: this.cx + px * this.radius, y: this.cy - ny * this.radius, z: nz };
  }

  draw(atlas: Atlas, turn: number, time: number): void {
    const { data } = this.canvas;
    data.set(this.sky);
    const spin = (turn / (Math.PI * 2) + 10.5) * ACROSS;
    const wind = time * 0.9;
    for (let n = 0; n < this.pixel.length; n++) {
      const row = this.row[n] * ACROSS;
      const at = row + (Math.floor(this.lon[n] + spin) % ACROSS);
      const cloud = atlas.clouds[row + (Math.floor(this.lon[n] + spin + wind) % ACROSS)];
      const sun = this.sun[n];
      const day = sun <= -0.12 ? 0.06 : 0.06 + Math.min(1, (sun + 0.12) * 1.35);
      const dry = atlas.land[at] === 1;
      let r = dry ? atlas.ground[at * 3] : 12;
      let g = dry ? atlas.ground[at * 3 + 1] : 52;
      let b = dry ? atlas.ground[at * 3 + 2] : 112;
      r += (246 - r) * cloud;
      g += (248 - g) * cloud;
      b += (252 - b) * cloud;
      const gleam = dry ? 0 : this.shine[n] * (1 - cloud) * 120;
      // Reddest at the edge of night, where the light comes through the most air.
      const dusk = Math.max(0, 1 - Math.abs(sun - 0.02) * 7) * 26;
      const night = Math.max(0, Math.min(1, 0.6 - sun * 4)) * atlas.lights[at] * (1 - cloud * 0.6) * 255;
      const rim = this.rim[n];
      const color = pack(
        r * day + gleam + dusk + night + rim * 70,
        g * day + gleam + dusk * 0.4 + night * 0.76 + rim * 130,
        b * day + gleam + night * 0.4 + rim * 215 + (1 - day) * 16,
      );
      const i = this.pixel[n];
      data[i] = this.cover[n] >= 1 ? color : mix(data[i], color, this.cover[n]);
    }
  }
}

let shared: Atlas | undefined;

function create(random: () => number): Running {
  let disc = new Disc(0, 0, 0, 0);
  /** The longitude facing you, in radians. */
  let turn = -60 * RAD;
  let tilt = 20 * RAD;
  let spin = 0;
  let grip: { x: number; y: number } | null = null;
  let version = 118;
  let next = 1;
  const regions: Region[] = REGIONS.map(([code, place, lon, lat, ms]) => ({ code, place, lon, lat, base: ms, ms, arrives: -99, trip: 1, version }));

  const deploy = (): void => {
    version++;
    next = 15;
    regions.forEach((region, i) => {
      region.trip = 1 + region.base / 190 + random() * 0.3;
      region.arrives = region.trip + i * 0.4;
    });
  };

  const panelFor = (width: number): number => (width >= 56 ? 27 : 0);
  const resize = (width: number, height: number): void => {
    if (disc.canvas.width !== width || disc.canvas.height !== height || Math.abs(disc.tilt - tilt) > 0.01) {
      disc = new Disc(width, height, panelFor(width), tilt);
    }
  };

  /** A great circle, lifted off the ground in the middle. */
  const drawArc = (theme: Theme, region: Region): void => {
    const done = 1 - region.arrives / region.trip;
    if (done <= 0 || region.arrives < -2.5) return;
    const a = toVec(ORIGIN.lon, ORIGIN.lat);
    const b = toVec(region.lon, region.lat);
    const angle = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
    const steps = Math.ceil(disc.radius * (1 + angle) * 1.4);
    const fade = region.arrives > 0 ? 1 : 1 + region.arrives / 2.5;
    for (let n = 0; n <= steps; n++) {
      const t = n / steps;
      if (t > done) break;
      const high = (1 + Math.sin(t * Math.PI) * 0.1 * angle) / Math.sin(angle);
      const ka = Math.sin((1 - t) * angle) * high;
      const kb = Math.sin(t * angle) * high;
      const at = disc.place([a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb], turn);
      if (at) disc.canvas.add(at.x, at.y, theme.accent, (0.24 + 0.9 * Math.exp((t - done) * 9)) * fade);
    }
  };

  /** A light where the region is, and a ring going out from it as its copy lands. */
  const drawPin = (theme: Theme, region: Region): void => {
    const at = disc.place(toVec(region.lon, region.lat), turn);
    if (!at) return;
    const color = region.version === version ? theme.success : theme.warning;
    const age = -region.arrives;
    for (let n = 0; n < 40 && age > 0 && age < 1.2; n++) {
      const a = (n / 40) * Math.PI * 2;
      disc.canvas.add(at.x + Math.cos(a) * (1 + age * 7), at.y + Math.sin(a) * (1 + age * 7), color, 1 - age / 1.2);
    }
    disc.canvas.disc(at.x, at.y, 1.1, color);
  };

  const drawName = (s: Surface, region: Region): void => {
    const at = disc.place(toVec(region.lon, region.lat), turn);
    if (at && at.z > 0.3) s.text(Math.floor(at.x) + 2, Math.floor(at.y / 2), region.code, { fg: pack(255, 255, 255), attrs: Attr.Bold });
  };

  const drawList = (s: Surface): void => {
    const { theme } = s;
    const live = regions.filter((region) => region.version === version).length;
    s.spans(0, 0, [{ text: `v${version}`, fg: theme.title, bold: true }, { text: live === regions.length ? "  live everywhere" : `  ${live} of ${regions.length} regions`, fg: theme.muted }]);
    const pitch = s.height >= 15 ? 2 : 1;
    regions.forEach((region, i) => {
      const y = 2 + i * pitch;
      const there = region.version === version;
      s.text(0, y, there ? "●" : "○", { fg: there ? theme.success : theme.warning });
      s.text(2, y, region.code, { fg: theme.foreground, attrs: Attr.Bold });
      const done = Math.max(0, Math.min(1, 1 - region.arrives / region.trip));
      if (there) {
        s.text(6, y, region.place, { fg: theme.muted });
        const color = region.ms < 100 ? theme.success : region.ms < 200 ? theme.warning : theme.danger;
        s.text(19, y, `${Math.round(region.ms)} ms`.padStart(6), { fg: color });
      } else for (let x = 0; x < 19; x++) s.char(6 + x, y, x < done * 19 ? "━" : "─", { fg: x < done * 19 ? theme.accent : theme.border });
    });
  };

  return {
    update(seconds) {
      next -= seconds;
      if (next <= 0) deploy();
      for (const region of regions) {
        region.arrives = Math.max(-99, region.arrives - seconds);
        if (region.arrives <= 0) region.version = version;
        region.ms += (region.base + (random() - 0.5) * region.base * 0.3 - region.ms) * Math.min(1, seconds * 1.5);
      }
      if (grip) return;
      turn += (spin + 0.12) * seconds;
      spin *= Math.exp(-2 * seconds);
    },
    key(event) {
      if (event.key === "space") deploy();
      else if (event.key === "left") spin -= 1;
      else if (event.key === "right") spin += 1;
      else return false;
      return true;
    },
    draw({ ui, theme, time }) {
      ui.draw((s) => {
        resize(s.width, s.height * 2);
        shared ??= drawAtlas();
        disc.draw(shared, turn, time);
        for (const region of regions) drawArc(theme, region);
        for (const region of regions) drawPin(theme, region);
        drawPixels(s, disc.canvas);
        for (const region of regions) drawName(s, region);
        const panel = panelFor(s.width);
        const tall = Math.min(s.height, s.height >= 24 ? 15 : 9);
        if (panel) drawList(s.sub(s.width - panel, Math.floor((s.height - tall) / 2), panel, tall));
        ui.ctx.hit({
          rect: s.hitRect(),
          onDrag: (x, y, phase) => {
            if (phase === "start") grip = { x, y };
            if (!grip) return;
            const dx = (grip.x - x) / Math.max(1, disc.radius);
            const dy = ((y - grip.y) * 2) / Math.max(1, disc.radius);
            turn += dx;
            tilt = Math.max(-1, Math.min(1, tilt + dy));
            // Let go while it is moving, and it keeps going.
            if (dx !== 0) spin = Math.max(-3, Math.min(3, dx * 8));
            grip = phase === "end" ? null : { x, y };
          },
          onClick: () => { spin = 0; },
        });
      });
    },
  };
}

export const globe: Piece = {
  name: "globe",
  title: "Globe",
  about: "The Earth by day and by night, and a deploy landing in six regions.",
  hints: "drag spin  space deploy",
  create,
};
