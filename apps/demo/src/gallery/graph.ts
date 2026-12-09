/** A monorepo's packages, held apart by charge and together by springs. */
import { Attr, BrailleCanvas, mix, seriesColor, type Color, type Surface, type Theme } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

/** What each depends on. The group says which shelf of the repo it is on. */
const PACKAGES: [name: string, group: number, deps: string][] = [
  ["web", 0, "ui auth api-client analytics search"], ["admin", 0, "ui auth api-client charts"],
  ["mobile", 0, "ui-native auth api-client"], ["docs", 0, "ui markdown"], ["cli", 0, "api-client config logger"],
  ["api", 1, "auth db billing queue logger"], ["worker", 1, "queue db email logger"], ["cron", 1, "queue billing"],
  ["gateway", 1, "auth logger config"],
  ["ui", 2, "theme icons utils"], ["ui-native", 2, "theme icons"], ["charts", 2, "theme utils"], ["markdown", 2, "utils"],
  ["theme", 2, "tokens"], ["icons", 2, "tokens"], ["tokens", 2, ""],
  ["auth", 3, "db crypto types"], ["billing", 3, "db email types"], ["email", 3, "markdown config"], ["search", 3, "api-client utils"],
  ["analytics", 3, "types utils"], ["api-client", 3, "types utils"],
  ["db", 4, "config types"], ["queue", 4, "config types"], ["crypto", 4, "types"], ["logger", 4, "config"],
  ["config", 4, "types"], ["utils", 4, "types"], ["types", 4, ""],
];

interface Node {
  name: string;
  group: number;
  /** In braille dots from the middle of the canvas, which are the same size both ways. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 0 asleep, 0.5 at rest, 1 lit. */
  light: number;
  goal: number;
}

const NAMES = PACKAGES.map(([name]) => name);
const EDGES: [from: number, to: number][] = PACKAGES.flatMap(([, , deps], from) =>
  deps.split(" ").filter(Boolean).map((dep): [number, number] => [from, NAMES.indexOf(dep)]));

/** Everything that would have to be rebuilt if this package changed, itself included. */
function dependents(of: number): Set<number> {
  const out = new Set([of]);
  // A set visits what is added to it on the way round.
  for (const i of out) for (const [from, to] of EDGES) if (to === i) out.add(from);
  return out;
}

const clamp = (value: number, most: number): number => Math.max(-most, Math.min(most, value));

function create(random: () => number): Running {
  const nodes: Node[] = PACKAGES.map(([name, group], i) => {
    const a = (i / PACKAGES.length) * Math.PI * 2;
    const r = 12 + random() * 22;
    return { name, group, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0, light: 0, goal: 0.5 };
  });
  let spanX = 240;
  let spanY = 140;
  let hovered = -1;
  let held = -1;
  let lit = new Set<number>();

  const focus = (i: number): void => {
    if (i === hovered) return;
    hovered = i;
    lit = i < 0 ? new Set() : dependents(i);
    nodes.forEach((node, n) => { node.goal = i < 0 ? 0.5 : lit.has(n) ? 1 : 0.12; });
  };
  const chipOf = (node: Node): { x: number; y: number; width: number } => {
    const width = node.name.length + 2;
    return { x: Math.round((node.x + spanX / 2 - width) / 2), y: Math.floor((node.y + spanY / 2) / 4), width };
  };
  const at = (x: number, y: number): number => nodes.findLastIndex((node) => {
    const chip = chipOf(node);
    return y === chip.y && x >= chip.x && x < chip.x + chip.width;
  });

  const repel = (a: Node, b: Node, charge: number, dt: number): void => {
    const dx = a.x - b.x || 0.1;
    const dy = a.y - b.y || 0.1;
    const d2 = Math.max(36, dx * dx + dy * dy);
    const f = charge / d2 / Math.sqrt(d2);
    // Names are wide and one line tall: two that would collide part up and down.
    const close = Math.abs(dx) < a.name.length + b.name.length + 8 && Math.abs(dy) < 8;
    const fx = dx * f * dt;
    const fy = (dy * f + (close ? Math.sign(dy) * 420 : 0)) * dt;
    a.vx += fx;
    a.vy += fy;
    b.vx -= fx;
    b.vy -= fy;
  };
  const pull = (a: Node, b: Node, rest: number, dt: number): void => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    const f = ((d - rest) / d) * 7 * dt;
    a.vx += dx * f;
    a.vy += dy * f;
    b.vx -= dx * f;
    b.vy -= dy * f;
  };
  /** One step of the physics, sized so the settled graph fills what it is given. */
  const step = (dt: number): void => {
    const rest = Math.sqrt((spanX * spanY) / nodes.length);
    const charge = rest * rest * rest * 34;
    nodes.forEach((a, i) => {
      for (let j = i + 1; j < nodes.length; j++) repel(a, nodes[j], charge, dt);
      // A weaker pull along the longer side, so the graph takes the screen's shape.
      a.vx -= a.x * 16 * Math.min(1, (spanY / spanX) ** 1.4) * dt;
      a.vy -= a.y * 16 * Math.min(1, (spanX / spanY) ** 1.4) * dt;
    });
    for (const [from, to] of EDGES) pull(nodes[from], nodes[to], rest, dt);
    const drag = Math.exp(-4.5 * dt);
    const edgeY = Math.max(0, spanY / 2 - 6);
    nodes.forEach((node, i) => {
      node.vx = i === held ? 0 : clamp(node.vx * drag, 900);
      node.vy = i === held ? 0 : clamp(node.vy * drag, 900);
      node.x = clamp(node.x + node.vx * dt, Math.max(0, spanX / 2 - node.name.length - 5));
      // Clear of the title at the top.
      node.y = Math.max(8 - edgeY, clamp(node.y + node.vy * dt, edgeY));
    });
  };

  const drawEdges = (s: Surface, theme: Theme, time: number): void => {
    const quiet = new BrailleCanvas(s.width, s.height);
    const bright = new BrailleCanvas(s.width, s.height);
    const sparks = new BrailleCanvas(s.width, s.height);
    EDGES.forEach(([from, to], i) => {
      const on = hovered >= 0 && lit.has(from) && lit.has(to);
      const ax = nodes[from].x + spanX / 2;
      const ay = nodes[from].y + spanY / 2;
      const bx = nodes[to].x + spanX / 2;
      const by = nodes[to].y + spanY / 2;
      (on ? bright : quiet).line(ax, ay, bx, by);
      if (hovered >= 0 && !on) return;
      // A change travels from the package out to whatever uses it.
      const t = (time * (on ? 0.8 : 0.25) + i * 0.381) % 1;
      for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) sparks.pixel(bx + (ax - bx) * t + ox, by + (ay - by) * t + oy);
    });
    const dim = mix(theme.background, theme.muted, hovered >= 0 ? 0.3 : 0.7);
    const layers: [BrailleCanvas, Color][] = [[quiet, dim], [bright, theme.accent], [sparks, hovered >= 0 ? theme.foreground : theme.primary]];
    for (const [canvas, fg] of layers) {
      for (let y = 0; y < s.height; y++) {
        for (let x = 0; x < s.width; x++) {
          const value = canvas.cell(x, y);
          if (value) s.char(x, y, value, { fg });
        }
      }
    }
  };

  const drawNode = (s: Surface, theme: Theme, node: Node, main: boolean): void => {
    const chip = chipOf(node);
    const color = seriesColor(theme, node.group);
    const bg = main ? color : mix(theme.background, color, 0.06 + node.light * 0.26);
    const fg = main ? theme.background : mix(bg, mix(color, theme.foreground, Math.max(0, node.light - 0.5)), 0.3 + Math.min(0.7, node.light * 1.4));
    s.text(chip.x, chip.y, ` ${node.name} `, { fg, bg, attrs: node.light > 0.6 ? Attr.Bold : 0, ellipsis: false });
  };

  const title = (theme: Theme): string => {
    if (hovered < 0) return `${nodes.length} packages  ${EDGES.length} links`;
    const others = lit.size - 1;
    return others === 0 ? "nothing depends on it" : `change it and ${others} rebuild${others === 1 ? "s" : ""}`;
  };

  return {
    update(seconds, frame) {
      spanX = Math.max(2, frame.width * 2);
      spanY = Math.max(4, frame.height * 4);
      const steps = Math.max(1, Math.ceil(Math.min(seconds, 0.1) * 60));
      for (let i = 0; i < steps; i++) step(Math.min(seconds, 0.1) / steps);
      for (const node of nodes) node.light += (node.goal - node.light) * (1 - Math.exp(-10 * seconds));
    },
    key(event) {
      if (event.key === "space") {
        for (const node of nodes) {
          node.vx += (random() - 0.5) * 900;
          node.vy += (random() - 0.5) * 900;
        }
        return true;
      }
      const by = { tab: 1, right: 1, down: 1, "shift+tab": -1, left: -1, up: -1 }[event.key];
      if (!by) return false;
      focus(hovered < 0 ? (by > 0 ? 0 : nodes.length - 1) : (hovered + by + nodes.length) % nodes.length);
      return true;
    },
    draw({ ui, theme, time }) {
      ui.draw((s) => {
        spanX = Math.max(2, s.width * 2);
        spanY = Math.max(4, s.height * 4);
        drawEdges(s, theme, time);
        nodes.forEach((node) => drawNode(s, theme, node, false));
        for (const i of [hovered, held]) if (i >= 0) drawNode(s, theme, nodes[i], true);
        s.spans(1, 0, [
          { text: ` ${hovered < 0 ? "monorepo" : nodes[hovered].name}`, fg: theme.title, bold: true },
          { text: `  ${title(theme)} `, fg: hovered < 0 ? theme.muted : theme.accent },
        ], { bg: theme.background });
        ui.ctx.hit({
          rect: s.hitRect(),
          onHover: (x, y) => focus(at(x, y)),
          onClick: (x, y) => focus(at(x, y)),
          onDrag: (x, y, phase) => {
            if (phase === "start") held = at(x, y);
            else if (held >= 0) {
              nodes[held].x = x * 2 + 1 - spanX / 2;
              nodes[held].y = y * 4 + 2 - spanY / 2;
            }
            if (phase === "end") held = -1;
          },
        });
      });
    },
  };
}

export const graph: Piece = {
  name: "graph",
  title: "Dependency graph",
  about: "A monorepo's packages on springs: drag one, or hover to see what it would rebuild.",
  hints: "drag a package  hover dependents  tab next  space shake",
  create,
};
