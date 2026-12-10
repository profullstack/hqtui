/**
 * A walk through a vault that is not as empty as it should be.
 *
 * One ray a column, stepped from wall to wall across a map of squares. How far
 * each ray got is kept, and it is all that anything else in the room needs to
 * know whether it is hidden behind a wall.
 */
import { Attr, createSprite, drawPixels, hex, PixelCanvas, type Color, type Surface } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

const MAP = [
  "1222131441312221",
  "2......1.......2",
  "2......3.......2",
  "1..22.....22...1",
  "3..2.......2...3",
  "1..............1",
  "1113..1221..3111",
  "2.....2..2.....2",
  "2..............2",
  "1113..1221..3111",
  "1..............1",
  "3..2.......2...3",
  "1..22.....22...1",
  "2......3.......2",
  "2......1.......2",
  "1222131441312221",
];
const DRONES = 6;
const GOLD_SPOTS = [[1.6, 1.6], [13.6, 1.5], [7.6, 7.5], [14.2, 14.2], [1.7, 13.8], [8.5, 13.4], [13.4, 7.6]];
/** Texels to a side of a wall. */
const TEX = 32;
const BULLION = createSprite([
  "      llllll      ",
  "     gggggggd     ",
  "     gggggggd     ",
  "  llllll  llllll  ",
  " gggggggdgggggggd ",
  " gggggggdgggggggd ",
], { l: hex("#ffe9a0"), g: hex("#e0a52c"), d: hex("#8a5a10") });

interface Drone { x: number; y: number; heading: number; hp: number; hurt: number; bob: number; gone: number }
interface Spark { x: number; y: number; z: number; vx: number; vy: number; vz: number; left: number; color: Color }

const byte = (v: number): number => (v > 255 ? 255 : v < 0 ? 0 : v | 0);
const pack = (r: number, g: number, b: number): Color => 0x1000000 | (byte(r) << 16) | (byte(g) << 8) | byte(b);
const wall = (x: number, y: number): boolean => MAP[Math.floor(y)]?.[Math.floor(x)] !== ".";

/** The walls: plate, deposit boxes, a light, and a door you are not getting through. Red, green, blue, and whether it glows. */
function texture(kind: number): Float32Array {
  const out = new Float32Array(TEX * TEX * 4);
  for (let y = 0; y < TEX; y++) {
    for (let x = 0; x < TEX; x++) {
      const grain = ((x * 7 + y * 13) % 5) * 1.6 + ((x * 3) % 4);
      const seam = x === 0 || y === 0 || x === TEX - 1 || y === 15;
      const rivet = (x === 3 || x === 28) && (y === 4 || y === 11 || y === 20 || y === 27);
      let c = seam ? [26, 30, 38] : rivet ? [132, 142, 156] : [70 + grain, 78 + grain, 92 + grain];
      let glows = 0;
      if (kind === 2) {
        const bx = x % 8;
        const by = y % 8;
        c = bx === 0 || by === 0 ? [30, 20, 12] : bx === 1 || by === 1 ? [214, 164, 84] : bx === 5 && (by === 4 || by === 5) ? [34, 22, 10] : [150 + grain * 3, 104 + grain * 2, 48 + grain];
      }
      if (kind === 3 && x > 11 && x < 20) {
        c = x > 13 && x < 18 && y > 3 && y < 28 ? [110, 236, 255] : [30, 48, 60];
        glows = x > 13 && x < 18 && y > 3 && y < 28 ? 1 : 0;
      }
      if (kind === 4) {
        const d = Math.hypot(x - 15.5, y - 15.5);
        const spoke = Math.abs(Math.sin(Math.atan2(y - 15.5, x - 15.5) * 2)) < 0.3;
        if (d < 14.5) c = d > 12.5 ? [196, 148, 62] : d < 7.5 && (d > 5.6 || d < 2 || spoke) ? [236, 196, 104] : [112 + grain, 120 + grain, 132 + grain];
      }
      out.set([...c, glows], (y * TEX + x) * 4);
    }
  }
  return out;
}

function create(random: () => number): Running {
  const textures = [1, 2, 3, 4].map(texture);
  let canvas = new PixelCanvas(0, 0);
  let depth = new Float32Array(0);
  /** Pixels to the screen's plane, which sets how wide the view is. */
  let focal = 1;
  let horizon = 0;
  const me = { x: 2.2, y: 10.5, angle: -0.06 };
  let stride = 0;
  let recoil = 0;
  let flash = 0;
  let cooldown = 0;
  let trigger = false;
  let grip: number | null = null;
  let score = 0;
  let said = "";
  let saidFor = 0;
  let sparks: Spark[] = [];
  const gold = GOLD_SPOTS.map(([x, y]) => ({ x, y, gone: 0 }));

  const place = (drone: Drone): void => {
    for (let tries = 0; tries < 40; tries++) {
      drone.x = 1.5 + Math.floor(random() * 14);
      drone.y = 1.5 + Math.floor(random() * 14);
      if (!wall(drone.x, drone.y) && Math.hypot(drone.x - me.x, drone.y - me.y) > 4) break;
    }
    drone.hp = 2;
    drone.gone = 0;
  };
  const drones: Drone[] = Array.from({ length: DRONES }, () => {
    const drone = { x: 0, y: 0, heading: random() * 6, hp: 2, hurt: 0, bob: random() * 6, gone: 0 };
    place(drone);
    return drone;
  });
  // Two to meet you at the door.
  Object.assign(drones[0], { x: 5.2, y: 10.15 });
  Object.assign(drones[1], { x: 8.6, y: 10.9 });

  const resize = (width: number, height: number): void => {
    if (canvas.width === width && canvas.height === height) return;
    canvas = new PixelCanvas(width, height);
    depth = new Float32Array(width).fill(99);
    focal = Math.max(1, width * 0.55, height * 0.75);
  };

  /** Where a point in the room is on the screen. `z` is how far up the wall, from the middle. */
  const see = (x: number, y: number, z: number): { x: number; y: number; far: number } | null => {
    const dx = x - me.x;
    const dy = y - me.y;
    const far = dx * Math.cos(me.angle) + dy * Math.sin(me.angle);
    if (far < 0.15) return null;
    const side = dy * Math.cos(me.angle) - dx * Math.sin(me.angle);
    return { x: canvas.width / 2 + (side / far) * focal, y: horizon - (z / far) * focal, far };
  };
  const hidden = (x: number, far: number): boolean => !(far < (depth[Math.floor(x)] ?? 0));

  const spray = (x: number, y: number, z: number, count: number, speed: number, colors: Color[]): void => {
    for (let i = 0; i < count; i++) {
      const a = random() * Math.PI * 2;
      const up = random() * 2 - 1;
      const push = speed * (0.3 + random() * 0.7);
      sparks.push({ x, y, z, vx: Math.cos(a) * push, vy: Math.sin(a) * push, vz: up * push, left: 0.4 + random() * 0.5, color: colors[i % colors.length] });
    }
    if (sparks.length > 300) sparks = sparks.slice(-300);
  };

  const say = (text: string): void => {
    said = text;
    saidFor = 1.1;
  };

  const fire = (): void => {
    cooldown = 0.2;
    recoil = 1;
    flash = 1;
    let best: Drone | undefined;
    let nearest = depth[canvas.width >> 1] ?? 0;
    for (const drone of drones) {
      const at = drone.gone > 0 ? null : see(drone.x, drone.y, 0);
      if (!at || at.far > nearest || Math.abs(at.x - canvas.width / 2) > Math.max(2, (focal * 0.22) / at.far)) continue;
      nearest = at.far;
      best = drone;
    }
    const far = best ? nearest - 0.1 : nearest - 0.08;
    spray(me.x + Math.cos(me.angle) * far, me.y + Math.sin(me.angle) * far, 0, 8, 0.8, [pack(255, 230, 150), pack(255, 150, 60)]);
    if (!best) return;
    best.hurt = 1;
    best.hp--;
    score += 25;
    if (best.hp > 0) return;
    best.gone = 3;
    score += 75;
    say("+100");
    spray(best.x, best.y, 0, 46, 1.9, [pack(255, 220, 120), pack(255, 110, 50), pack(150, 160, 180), pack(255, 70, 70)]);
  };

  /** One axis at a time, so that walking into a wall slides along it. */
  const step = (thing: { x: number; y: number }, dx: number, dy: number, room: number): boolean => {
    const free = (x: number, y: number): boolean => !wall(x - room, y - room) && !wall(x + room, y - room) && !wall(x - room, y + room) && !wall(x + room, y + room);
    const across = free(thing.x + dx, thing.y);
    if (across) thing.x += dx;
    const along = free(thing.x, thing.y + dy);
    if (along) thing.y += dy;
    return across && along;
  };

  const walk = (seconds: number, held: (key: string) => boolean): void => {
    const turn = (held("d") || held("right") ? 1 : 0) - (held("a") || held("left") ? 1 : 0);
    const go = (held("w") || held("up") ? 1 : 0) - (held("s") || held("down") ? 1 : 0);
    me.angle += turn * 2.3 * seconds;
    if (go === 0) return;
    step(me, Math.cos(me.angle) * go * 2.6 * seconds, Math.sin(me.angle) * go * 2.6 * seconds, 0.22);
    stride += seconds * 9;
    for (const pile of gold) {
      if (pile.gone > 0 || Math.hypot(pile.x - me.x, pile.y - me.y) > 0.6) continue;
      pile.gone = 20;
      score += 50;
      say("gold +50");
    }
  };

  const hover = (drone: Drone, seconds: number): void => {
    drone.bob += seconds * 2.4;
    drone.hurt = Math.max(0, drone.hurt - seconds * 5);
    if (drone.gone > 0) {
      drone.gone -= seconds;
      if (drone.gone <= 0) place(drone);
      return;
    }
    const dx = me.x - drone.x;
    const dy = me.y - drone.y;
    const far = Math.hypot(dx, dy);
    // Curious, but not enough to come within arm's reach.
    if (far < 6) drone.heading = Math.atan2(dy, dx) + Math.sin(drone.bob * 0.5) * 1.1 + (far < 1.8 ? Math.PI : 0);
    if (!step(drone, Math.cos(drone.heading) * 0.55 * seconds, Math.sin(drone.heading) * 0.55 * seconds, 0.25)) drone.heading += 1.3;
  };

  const settle = (seconds: number): void => {
    cooldown -= seconds;
    recoil *= Math.exp(-9 * seconds);
    flash *= Math.exp(-16 * seconds);
    saidFor -= seconds;
    for (const spark of sparks) {
      spark.left -= seconds;
      spark.vz -= 2.2 * seconds;
      spark.x += spark.vx * seconds;
      spark.y += spark.vy * seconds;
      spark.z = Math.max(-0.48, spark.z + spark.vz * seconds);
    }
    sparks = sparks.filter((spark) => spark.left > 0);
    for (const pile of gold) pile.gone = Math.max(0, pile.gone - seconds);
  };

  // --------------------------------------------------------------- picture

  /** How much light gets here: the room's, which fades, and the gun's, which is close. */
  const lit = (far: number): number => 1.25 / (1 + far * far * 0.05) + (flash * 1.1) / (1 + far * far * 0.4);

  const drawFloors = (): void => {
    const { data, width, height } = canvas;
    const cos = Math.cos(me.angle);
    const sin = Math.sin(me.angle);
    for (let y = 0; y < height; y++) {
      const below = y + 0.5 > horizon;
      const far = (focal * 0.5) / Math.max(0.5, Math.abs(y + 0.5 - horizon));
      const light = lit(far);
      for (let x = 0; x < width; x++) {
        const side = ((x + 0.5 - width / 2) / focal) * far;
        const wx = me.x + cos * far - sin * side;
        const wy = me.y + sin * far + cos * side;
        const fx = wx - Math.floor(wx);
        const fy = wy - Math.floor(wy);
        const ax = Math.abs(fx - 0.5);
        const ay = Math.abs(fy - 0.5);
        const i = y * width + x;
        if (below) {
          // Marble, with gold set in it, polished enough to show the lamps.
          const tile = ((Math.floor(wx * 2) + Math.floor(wy * 2)) & 1) * 8;
          const inlay = ax > 0.475 || ay > 0.475 ? 46 : 0;
          const gleam = Math.max(0, 1 - ax * 3.2) * Math.max(0, 1 - ay * 4.5) * 44;
          data[i] = pack((20 + tile + inlay + gleam) * light, (21 + tile + inlay * 0.72 + gleam * 0.86) * light, (27 + tile + inlay * 0.25 + gleam * 0.6) * light);
        } else if (ax < 0.26 && ay < 0.09) {
          const lamp = Math.min(1, 1.7 / (1 + far * 0.16));
          data[i] = pack(255 * lamp, 232 * lamp, 186 * lamp);
        } else {
          const beam = ax > 0.44 || ay > 0.44 ? 14 : 0;
          data[i] = pack((24 + beam) * light, (26 + beam) * light, (34 + beam) * light);
        }
      }
    }
  };

  const drawColumn = (column: number): void => {
    const { data, width, height } = canvas;
    const slope = (column + 0.5 - width / 2) / focal;
    const dx = Math.cos(me.angle) - Math.sin(me.angle) * slope;
    const dy = Math.sin(me.angle) + Math.cos(me.angle) * slope;
    let mx = Math.floor(me.x);
    let my = Math.floor(me.y);
    const perX = Math.abs(1 / dx);
    const perY = Math.abs(1 / dy);
    let toX = (dx < 0 ? me.x - mx : mx + 1 - me.x) * perX;
    let toY = (dy < 0 ? me.y - my : my + 1 - me.y) * perY;
    let flat = false;
    for (let n = 0; n < 40; n++) {
      flat = toY < toX;
      if (flat) {
        toY += perY;
        my += dy < 0 ? -1 : 1;
      } else {
        toX += perX;
        mx += dx < 0 ? -1 : 1;
      }
      if (wall(mx, my)) break;
    }
    const far = Math.max(0.05, flat ? toY - perY : toX - perX);
    depth[column] = far;
    const along = flat ? me.x + dx * far : me.y + dy * far;
    const u = Math.min(TEX - 1, Math.floor((along - Math.floor(along)) * TEX));
    const tex = textures[Number(MAP[my]?.[mx] ?? 1) - 1];
    // Two of the four sides are in a little shade, or corners would vanish.
    const light = lit(far) * (flat ? 1 : 0.74);
    const tall = focal / far;
    const top = horizon - tall / 2;
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(height, top + tall); y++) {
      const t = (Math.min(TEX - 1, Math.max(0, Math.floor(((y + 0.5 - top) / tall) * TEX))) * TEX + u) * 4;
      const shine = tex[t + 3] > 0 ? Math.max(light, 1.1 / (1 + far * 0.08)) : light;
      data[y * width + column] = pack(tex[t] * shine, tex[t + 1] * shine, tex[t + 2] * shine);
    }
  };

  const drawDrone = (drone: Drone): void => {
    const at = see(drone.x, drone.y, Math.sin(drone.bob) * 0.06);
    if (!at) return;
    const r = (focal * 0.19) / at.far;
    const light = lit(at.far);
    for (let y = Math.floor(at.y - r * 1.5); y <= at.y + r * 1.5; y++) {
      for (let x = Math.max(0, Math.floor(at.x - r * 1.6)); x <= at.x + r * 1.6 && x < canvas.width; x++) {
        if (hidden(x, at.far)) continue;
        const dx = (x + 0.5 - at.x) / r;
        const dy = (y + 0.5 - at.y) / r;
        const d = Math.hypot(dx, dy);
        const wing = Math.abs(dx) > 0.9 && Math.abs(dx) < 1.5 && Math.abs(dy) < 0.32 - Math.abs(dx) * 0.12;
        if (d > 1 && !wing) {
          canvas.add(x, y, pack(255, 40, 30), Math.max(0, 1.5 - d) * 0.34);
          continue;
        }
        const round = wing ? 0.5 : Math.max(0.14, 0.75 - dx * 0.35 - dy * 0.6);
        const eye = Math.hypot(dx, dy * 1.1);
        const hurt = drone.hurt * 190;
        if (eye < 0.18) canvas.set(x, y, pack(255, 240, 220));
        else if (eye < 0.42) canvas.set(x, y, pack(255, 58 + hurt, 44 + hurt));
        else if (eye < 0.54) canvas.set(x, y, pack(34, 20, 24));
        else canvas.set(x, y, pack(168 * round * light + 14 + hurt, 178 * round * light + 14 + hurt, 200 * round * light + 18 + hurt));
      }
    }
  };

  const drawGold = (x: number, y: number): void => {
    const at = see(x, y, -0.5);
    if (!at) return;
    const wide = (focal * 0.5) / at.far;
    const tall = (wide * BULLION.height) / BULLION.width;
    const light = Math.min(1.1, lit(at.far) + 0.25);
    for (let py = Math.max(0, Math.floor(at.y - tall)); py < Math.min(canvas.height, at.y); py++) {
      for (let px = Math.max(0, Math.floor(at.x - wide / 2)); px < Math.min(canvas.width, at.x + wide / 2); px++) {
        const sx = Math.floor(((px + 0.5 - at.x + wide / 2) / wide) * BULLION.width);
        const sy = Math.floor(((py + 0.5 - at.y + tall) / tall) * BULLION.height);
        const color = BULLION.data[sy * BULLION.width + sx] ?? 0;
        if (color === 0 || hidden(px, at.far)) continue;
        canvas.set(px, py, pack(((color >> 16) & 255) * light, ((color >> 8) & 255) * light, (color & 255) * light));
      }
    }
  };

  /** Everything that is not a wall, furthest first. */
  const drawThings = (): void => {
    const things: { far: number; draw: () => void }[] = [];
    const farTo = (x: number, y: number): number => Math.hypot(x - me.x, y - me.y);
    for (const drone of drones) if (drone.gone <= 0) things.push({ far: farTo(drone.x, drone.y), draw: () => drawDrone(drone) });
    for (const pile of gold) if (pile.gone <= 0) things.push({ far: farTo(pile.x, pile.y), draw: () => drawGold(pile.x, pile.y) });
    things.sort((a, b) => b.far - a.far).forEach((thing) => thing.draw());
    for (const spark of sparks) {
      const at = see(spark.x, spark.y, spark.z);
      if (!at || hidden(at.x, at.far)) continue;
      canvas.add(at.x, at.y, spark.color, Math.min(1, spark.left * 3));
      if (focal / at.far > 40) canvas.add(at.x + 1, at.y, spark.color, spark.left);
    }
  };

  const drawGun = (): void => {
    const { width, height } = canvas;
    const g = height / 70;
    const x = width / 2 + Math.sin(stride) * 1.6 * g;
    const y = height - 15 * g + Math.abs(Math.cos(stride)) * 1.5 * g + recoil * 4 * g;
    const bar = (left: number, top: number, wide: number, tall: number, color: Color): void => canvas.fillRect(x + left * g * 1.5, y + top * g, Math.max(1, Math.round(wide * g * 1.5)), Math.ceil(tall * g), color);
    if (flash > 0.2) {
      for (const [size, color] of [[9, pack(255, 120, 40)], [5, pack(255, 210, 110)], [2.6, pack(255, 255, 230)]]) canvas.disc(x, y - 2 * g, size * g * flash, color, 0.75);
    }
    const glow = 1 + flash * 0.8;
    bar(-5, 7, 10, 12, pack(26, 27, 33));
    bar(-3.5, 0, 7, 18, pack(62 * glow, 66 * glow, 76 * glow));
    bar(-3.5, 0, 1, 18, pack(112 * glow, 118 * glow, 130 * glow));
    bar(2.5, 0, 1, 18, pack(36, 38, 46));
    bar(-2, 4, 4, 1, pack(86, 212, 221));
    bar(-2, 7, 4, 1, pack(60, 150, 170));
    bar(-0.5, -2, 1, 2, pack(255, 140, 60));
  };

  const drawMap = (): void => {
    const size = canvas.height >= 100 ? 2 : 1;
    const left = canvas.width - 16 * size - 2;
    if (left < 34 || canvas.height < 30) return;
    const dot = (x: number, y: number, color: Color, alpha = 1): void => canvas.fillRect(left + x * size, 2 + y * size, size, size, color, alpha);
    MAP.forEach((row, y) => [...row].forEach((cell, x) => dot(x, y, cell === "." ? pack(6, 8, 12) : pack(96, 106, 122), cell === "." ? 0.8 : 0.95)));
    for (const pile of gold) if (pile.gone <= 0) dot(Math.floor(pile.x), Math.floor(pile.y), pack(230, 170, 50));
    for (const drone of drones) if (drone.gone <= 0) dot(drone.x, drone.y, pack(255, 64, 54));
    dot(me.x + Math.cos(me.angle) * 1.2, me.y + Math.sin(me.angle) * 1.2, pack(90, 220, 235), 0.6);
    dot(me.x, me.y, pack(255, 255, 255));
  };

  const drawAim = (): void => {
    const x = canvas.width / 2;
    const y = canvas.height / 2;
    const gap = 2 + recoil * 2;
    for (const [dx, dy] of [[-gap, 0], [gap, 0], [0, -gap], [0, gap]]) canvas.add(x + dx, y + dy, pack(120, 255, 220), 0.8);
  };

  const drawWords = (s: Surface): void => {
    s.text(2, 1, String(score).padStart(5, "0"), { fg: pack(255, 220, 130), attrs: Attr.Bold });
    if (saidFor > 0) s.text(Math.max(0, Math.floor((s.width - said.length) / 2)), Math.max(0, Math.floor(s.height / 2) - 4), said, { fg: pack(255, 236, 170), attrs: Attr.Bold });
  };

  return {
    update(seconds, { width, height, held }) {
      resize(width, height * 2);
      walk(seconds, held);
      for (const drone of drones) hover(drone, seconds);
      settle(seconds);
      if ((trigger || held("space")) && cooldown <= 0) fire();
      trigger = false;
    },
    key(event) {
      if (event.key === "space") trigger = true;
      return ["space", "w", "a", "s", "d", "up", "down", "left", "right"].includes(event.key);
    },
    draw({ ui }) {
      ui.draw((s) => {
        resize(s.width, s.height * 2);
        horizon = canvas.height / 2 + Math.sin(stride * 2) * 0.6 + recoil * 1.5;
        drawFloors();
        for (let x = 0; x < canvas.width; x++) drawColumn(x);
        drawThings();
        drawAim();
        drawGun();
        drawMap();
        drawPixels(s, canvas);
        drawWords(s);
        ui.ctx.hit({
          rect: s.hitRect(),
          onClick: () => { trigger = true; },
          onDrag: (x, _y, phase) => {
            if (grip !== null) me.angle += ((x - grip) / Math.max(1, s.width)) * 1.6;
            grip = phase === "end" ? null : x;
          },
        });
      });
    },
  };
}

export const shooter: Piece = {
  name: "shooter",
  title: "Vault",
  about: "Down in the vault with the gold, and the things that guard it.",
  hints: "wasd move  space fire  drag look",
  create,
};
