/** A rolling deploy across nine nodes, seen from above and to one side. */
import { darken, drawPixels, lighten, mix, PixelCanvas, Spring, type Color, type Surface, type Theme } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

const NODES = 9;
const PODS = 4;
/** Nodes being worked on at once, and how long each half of a pod's swap takes. */
const SURGE = 2;
const DRAIN = 0.55;
const START = 0.8;
/** Where each pod stands on its node, as a share of the node's side. */
const SPOTS = [[0.08, 0.08], [0.54, 0.08], [0.08, 0.54], [0.54, 0.54]];
const POD = 0.38;

interface Pod {
  version: number;
  state: "up" | "drain" | "start";
  /** Seconds in this state. */
  age: number;
  /** 0 flat on the node, 1 standing. Past 1 as it lands. */
  height: Spring;
}

interface Node {
  pods: Pod[];
  lift: Spring;
}

type Point = [x: number, y: number];

/** Fill a convex shape, row by row. */
function polygon(canvas: PixelCanvas, points: Point[], color: Color): void {
  let top = Infinity;
  let bottom = -Infinity;
  for (const [, y] of points) {
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const { data, width } = canvas;
  for (let y = Math.max(0, Math.ceil(top - 0.5)); y < Math.min(canvas.height, bottom - 0.5); y++) {
    let from = Infinity;
    let to = -Infinity;
    for (let i = 0; i < points.length; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[(i + 1) % points.length];
      if (ay === by || y + 0.5 < Math.min(ay, by) || y + 0.5 > Math.max(ay, by)) continue;
      const x = ax + ((y + 0.5 - ay) / (by - ay)) * (bx - ax);
      from = Math.min(from, x);
      to = Math.max(to, x);
    }
    const x0 = Math.max(0, Math.round(from));
    const x1 = Math.min(width, Math.round(to));
    if (x1 > x0) data.fill(color, y * width + x0, y * width + x1);
  }
}

/** Turns places on the floor into pixels. */
interface View {
  x: number;
  y: number;
  /** Half the width of one floor unit, in pixels. */
  unit: number;
}

/** A block standing on the floor at (gx, gy), `z` pixels up. */
function block(canvas: PixelCanvas, view: View, gx: number, gy: number, side: number, z: number, tall: number, color: Color): void {
  const at = (x: number, y: number, up: number): Point => [view.x + (x - y) * view.unit, view.y + ((x + y) * view.unit) / 2 - up];
  const far = gx + side;
  const near = gy + side;
  polygon(canvas, [at(gx, near, z), at(far, near, z), at(far, near, z + tall), at(gx, near, z + tall)], darken(color, 0.25));
  polygon(canvas, [at(far, near, z), at(far, gy, z), at(far, gy, z + tall), at(far, near, z + tall)], darken(color, 0.48));
  polygon(canvas, [at(gx, gy, z + tall), at(far, gy, z + tall), at(far, near, z + tall), at(gx, near, z + tall)], lighten(color, 0.12));
}

function versionColor(theme: Theme, version: number): Color {
  const colors = [theme.primary, theme.secondary, theme.accent, theme.success];
  return colors[version % colors.length];
}

function create(random: () => number): Running {
  const nodes: Node[] = Array.from({ length: NODES }, () => ({
    lift: new Spring(0, { stiffness: 120, damping: 16 }),
    pods: Array.from({ length: PODS }, (): Pod => ({ version: 41, state: "up", age: 0, height: new Spring(1, { stiffness: 190, damping: 13 }) })),
  }));
  let from = 41;
  let to = 42;
  /** One in three deploys is a bad one, and is caught on this many pods. */
  let failsAt = 0;
  let deploys = 0;
  let phase: "rolling" | "failed" | "done" = "rolling";
  let backing = false;
  let wait = 0;
  let paused = false;
  const all = nodes.flatMap((node) => node.pods);

  const updated = (): number => all.filter((pod) => pod.version === to && pod.state === "up").length;
  const begin = (): void => {
    from = to;
    to = from + 1;
    deploys++;
    failsAt = deploys % 3 === 1 ? 9 + Math.floor(random() * 10) : 0;
    backing = false;
    phase = "rolling";
  };
  const rollBack = (): void => {
    if (phase !== "rolling" || backing || updated() === 0) return;
    phase = "failed";
    wait = 1.6;
  };

  const movePod = (pod: Pod, seconds: number): void => {
    pod.height.update(seconds);
    pod.age += seconds;
    if (pod.state === "drain" && pod.age > DRAIN) {
      pod.version = to;
      pod.state = "start";
      pod.age = 0;
    } else if (pod.state === "start") {
      // It stands up a moment after its place is free, and bounces once.
      if (pod.age > START * 0.35) pod.height.to(1);
      if (pod.age > START) pod.state = "up";
    }
  };
  /** Take the next pod down on each node whose turn it is. */
  const roll = (): void => {
    const pending = nodes.filter((node) => node.pods.some((pod) => pod.version !== to || pod.state !== "up"));
    for (const node of pending.slice(0, SURGE)) {
      if (node.pods.some((pod) => pod.state !== "up")) continue;
      const next = node.pods.find((pod) => pod.version !== to);
      if (!next) continue;
      next.state = "drain";
      next.age = 0;
      next.height.to(0);
    }
    if (failsAt > 0 && !backing && updated() >= failsAt) rollBack();
    if (pending.length === 0) {
      phase = "done";
      wait = 3;
    }
  };
  const busy = (node: Node): boolean => node.pods.some((pod) => pod.state !== "up");

  const advance = (seconds: number): void => {
    for (const pod of all) movePod(pod, seconds);
    nodes.forEach((node) => node.lift.to(busy(node) ? 1 : 0).update(seconds));
    if (phase === "rolling") return roll();
    wait -= seconds;
    if (wait > 0) return;
    if (phase === "done") return begin();
    // Everything already moved goes back to where it came from.
    [from, to] = [to, from];
    backing = true;
    phase = "rolling";
  };

  const podColor = (theme: Theme, pod: Pod, time: number): Color => {
    const color = versionColor(theme, pod.version);
    if (phase === "failed" && pod.version === to) return mix(color, theme.danger, 0.65 + Math.sin(time * 12) * 0.35);
    if (pod.state === "drain") return mix(color, theme.muted, Math.min(1, pod.age / DRAIN));
    if (pod.state === "start") return mix(theme.warning, color, Math.max(0, pod.age / START - 0.4) / 0.6);
    return color;
  };

  const drawCluster = (s: Surface, time: number): void => {
    const { theme } = s;
    const canvas = new PixelCanvas(s.width, s.height * 2);
    const pitch = 1.22;
    const floor = pitch * 2 + 1;
    const unit = Math.min(canvas.width / (floor * 2 + 0.4), canvas.height / (floor + 1.35));
    if (unit < 1.5) return;
    const view: View = { x: canvas.width / 2, y: (canvas.height - floor * unit) / 2 + unit * 0.42, unit };
    for (let gx = 0; gx < 3; gx++) {
      for (let gy = 0; gy < 3; gy++) {
        const node = nodes[gy * 3 + gx];
        const x = gx * pitch;
        const y = gy * pitch;
        const z = node.lift.value * unit * 0.14;
        const slab = mix(theme.surface, busy(node) ? theme.warning : theme.foreground, busy(node) ? 0.42 : 0.2);
        block(canvas, view, x + 0.04, y + 0.04, 1, -unit * 0.16, 0.5, mix(theme.background, theme.foreground, 0.03));
        block(canvas, view, x, y, 1, z - unit * 0.12, unit * 0.14, slab);
        node.pods.forEach((pod, i) => {
          const tall = Math.max(0, pod.height.value) * unit * 0.46;
          if (tall > 0.6) block(canvas, view, x + SPOTS[i][0], y + SPOTS[i][1], POD, z + unit * 0.02, tall, podColor(theme, pod, time));
        });
      }
    }
    drawPixels(s, canvas);
  };

  const drawNodes = (s: Surface, time: number): void => {
    const { theme } = s;
    nodes.forEach((node, i) => {
      const working = busy(node);
      s.text(0, i * 2, `node-${i + 1}`, { fg: working ? theme.foreground : theme.muted });
      node.pods.forEach((pod, n) => s.text(8 + n * 3, i * 2, pod.state === "drain" ? "▁▁" : pod.state === "start" ? "▄▄" : "██", { fg: podColor(theme, pod, time) }));
      s.text(21, i * 2, working ? "draining" : `v${node.pods[0].version}`, { fg: working ? theme.warning : theme.muted });
    });
  };

  const status = (theme: Theme): [text: string, color: Color] => {
    if (paused) return ["paused", theme.muted];
    if (phase === "failed") return ["health check failed", theme.danger];
    if (phase === "done") return [backing ? `back on v${to}` : `v${to} is live`, theme.success];
    return backing ? [`rolling back to v${to}`, theme.warning] : [`rolling out v${to}`, theme.foreground];
  };

  const drawProgress = (s: Surface): void => {
    const { theme } = s;
    const [text, color] = status(theme);
    const count = `${updated()}/${all.length} pods`;
    const x = s.spans(2, 0, [{ text: `v${from}`, fg: versionColor(theme, from) }, { text: " → ", fg: theme.muted }, { text: `v${to}`, fg: versionColor(theme, to), bold: true }, { text: `  ${text}`, fg: color }]) + 4;
    s.text(Math.max(0, s.width - count.length - 2), 0, count, { fg: theme.muted });
    const room = s.width - x - count.length - 4;
    const full = (updated() / all.length) * room;
    for (let i = 0; i < room; i++) s.char(x + i, 0, i < full ? "━" : "─", { fg: i < full ? (phase === "failed" ? theme.danger : versionColor(theme, to)) : theme.border });
  };

  return {
    update(seconds) {
      if (!paused) advance(seconds);
    },
    key(event) {
      if (event.key === "space") paused = !paused;
      else if (event.key === "r") rollBack();
      else return false;
      return true;
    },
    draw({ ui, time }) {
      ui.draw((s) => {
        const side = s.width >= 100 && s.height >= 22 ? 32 : 0;
        drawCluster(s.sub(0, 0, s.width - side, Math.max(0, s.height - 1)), time);
        if (side) drawNodes(s.sub(s.width - side, Math.floor((s.height - 18) / 2), side, 18), time);
        drawProgress(s.sub(0, s.height - 1, s.width, 1));
        // A click on the cluster is the red button.
        ui.ctx.hit({ rect: s.hitRect(), onClick: (_x, _y, button) => { if (button === "left") rollBack(); } });
      });
    },
  };
}

export const rollout: Piece = {
  name: "rollout",
  title: "Rollout",
  about: "A rolling deploy across nine nodes, pod by pod, and now and then back again.",
  hints: "r roll back  space pause",
  create,
};
