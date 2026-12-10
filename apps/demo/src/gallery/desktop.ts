/** Four windows on a desktop: overlapping, raised by a click, dragged by the title bar. */
import {
  Attr, BrailleCanvas, drawPixels, mix, PixelCanvas, rgb, Spring, type Color, type KeyEvent, type Surface, type Theme,
} from "@profullstack/hqtui";
import type { Frame, Piece, Running } from "./types.ts";

interface Win {
  title: string;
  width: number;
  height: number;
  /** Where it rests, 0-1 of the room there is, so a resize keeps the arrangement. */
  x: number;
  y: number;
  sx: Spring;
  sy: Spring;
  paint: (surface: Surface, time: number) => void;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const BLACK = rgb(0, 0, 0);
/** The desktop's own clock starts here, so the same second always looks the same. */
const START = 10 * 3600 + 8 * 60 + 36;
const TASKS = ["Water the ferns", "Fix the flaky test", "Call the print shop", "Ship it", "Nap"];

const SESSION: [string, string[]][] = [
  ["uptime", ["10:08 up 41 days, load 0.42 0.38 0.31"]],
  ["git log --oneline -3", ["4daf7f1 key release events", "cad0255 memory screen in Zig", "24a7852 springs and pixels"]],
  ["bun test", ["✓ motion   24 passed", "✓ filter   31 passed", "✓ pixels   18 passed", "73 passed in 0.6s"]],
  ["fortune", ["Simple things should be simple,", "complex things should be possible."]],
];

function clockText(time: number): string {
  const t = Math.floor(START + time);
  return [(t / 3600) % 24, (t / 60) % 60, t % 60].map((n) => String(Math.floor(n)).padStart(2, "0")).join(":");
}

function paintClock(s: Surface, time: number): void {
  const { theme } = s;
  const rows = Math.min(s.height - 2, Math.floor(s.width / 2) - 1);
  if (rows < 3) {
    s.textAligned(0, clockText(time), "center", { fg: theme.foreground });
    return;
  }
  const face = new BrailleCanvas(rows * 2, rows);
  const hands = new BrailleCanvas(rows * 2, rows);
  const second = new BrailleCanvas(rows * 2, rows);
  const r = rows * 2 - 1;
  const c = r + 0.5;
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2;
    for (let d = i % 5 === 0 ? r * 0.84 : r; d <= r; d += 0.5) face.pixel(c + Math.sin(a) * d, c - Math.cos(a) * d);
  }
  const hand = (on: BrailleCanvas, turns: number, length: number, wide: number): void => {
    const a = turns * Math.PI * 2;
    const x = Math.sin(a) * r * length;
    const y = -Math.cos(a) * r * length;
    for (const side of [-wide, wide]) {
      const ox = Math.cos(a) * side;
      const oy = Math.sin(a) * side;
      on.line(c + ox, c + oy, c + x + ox, c + y + oy);
    }
  };
  const t = START + time;
  hand(hands, t / 43200, 0.5, 0.5);
  hand(hands, t / 3600, 0.76, 0.5);
  hand(second, t / 60, 0.86, 0);
  const left = Math.floor((s.width - rows * 2) / 2);
  const layers: [BrailleCanvas, Color][] = [[face, theme.muted], [second, theme.danger], [hands, theme.foreground]];
  for (const [canvas, fg] of layers) {
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < rows * 2; x++) {
        const value = canvas.cell(x, y);
        if (value) s.char(left + x, y + 1, value, { fg });
      }
    }
  }
  s.textAligned(s.height - 1, clockText(time), "center", { fg: theme.muted });
}

interface ShellLine {
  text: string;
  prompt: boolean;
  caret: boolean;
}

/** Where the session has got to, worked out from the clock alone. */
function shellLines(time: number): ShellLine[] {
  const lines: ShellLine[] = [];
  let left = time + 3;
  for (let i = 0; left > 0; i++) {
    const [command, output] = SESSION[i % SESSION.length];
    const typed = Math.min(command.length, Math.floor(left * 16));
    left -= command.length / 16 + 0.35;
    lines.push({ text: command.slice(0, typed), prompt: true, caret: left <= 0 });
    if (left <= 0) return lines;
    for (const text of output.slice(0, 1 + Math.floor(left / 0.14))) lines.push({ text, prompt: false, caret: false });
    left -= 3.2;
  }
  lines.push({ text: "", prompt: true, caret: true });
  return lines;
}

function paintTerminal(s: Surface, time: number): void {
  const { theme } = s;
  s.fill({ bg: mix(theme.background, BLACK, theme.dark ? 0.35 : 0) });
  const lines = shellLines(time);
  lines.slice(Math.max(0, lines.length - s.height + 1)).forEach((line, y) => {
    let x = 1;
    if (line.prompt) x += s.text(x, y, "~ ❯ ", { fg: theme.primary });
    x += s.text(x, y, line.text, { fg: line.prompt ? theme.foreground : line.text.startsWith("✓") ? theme.success : theme.muted });
    if (line.caret && Math.floor(time * 2) % 2 === 0) s.char(x, y, "▋", { fg: theme.cursor });
  });
}

/** Evening over the sea, painted fresh every frame. */
function paintPicture(s: Surface, time: number): void {
  const canvas = new PixelCanvas(s.width, s.height * 2);
  const { width: w, height: h } = canvas;
  const horizon = Math.floor(h * 0.6);
  const sunX = w * 0.62;
  const sunY = horizon - h * 0.12;
  const radius = h * 0.2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let color: Color;
      if (y < horizon) {
        const t = y / Math.max(1, horizon);
        color = t < 0.5 ? mix(rgb(43, 27, 94), rgb(196, 66, 120), t * 2) : mix(rgb(196, 66, 120), rgb(255, 160, 92), t * 2 - 1);
        const d = Math.hypot(x + 0.5 - sunX, y + 0.5 - sunY);
        color = d < radius ? rgb(255, 238, 176) : mix(rgb(255, 206, 130), color, Math.min(1, (d - radius) / (h * 0.3)));
        const ridge = (Math.sin(x * 0.16 + 0.6) * 0.5 + Math.sin(x * 0.37) * 0.28) * h * 0.22;
        if (x < w * 0.45 && y >= horizon - ridge) color = rgb(62, 28, 84);
      } else {
        const t = (y - horizon) / Math.max(1, h - horizon);
        color = mix(rgb(150, 62, 112), rgb(22, 18, 58), t);
        // The sun's road on the water widens towards us and never stays still.
        const reach = radius * (0.5 + t) + Math.sin(y * 2.1 + time * 2.4) * 1.6;
        const glint = Math.sin(y * 1.7 - time * 3 + x * 0.35) > 0.1;
        if (Math.abs(x - sunX) < reach && glint) color = mix(color, rgb(255, 205, 130), 0.75 - t * 0.4);
      }
      canvas.data[y * w + x] = color;
    }
  }
  drawPixels(s, canvas);
}

function wallpaper(width: number, height: number, theme: Theme): PixelCanvas {
  const canvas = new PixelCanvas(width, height);
  const strength = theme.dark ? 1 : 0.7;
  const top = mix(theme.background, theme.primary, 0.1 * strength);
  const low = mix(theme.background, theme.secondary, 0.42 * strength);
  for (let x = 0; x < width; x++) {
    const u = x / Math.max(1, height);
    for (let y = 0; y < height; y++) {
      const v = y / Math.max(1, height);
      let color = mix(top, low, v);
      // Dunes, nearest last.
      for (let i = 0; i < 4; i++) {
        const crest = 0.5 + i * 0.13 + Math.sin(u * (1.5 + i * 0.35) + i * 2.2) * 0.085 + Math.sin(u * (3.4 - i * 0.4) + i) * 0.03;
        if (v <= crest) continue;
        const sand = mix(theme.background, i % 2 ? theme.primary : theme.accent, (0.34 - i * 0.07) * strength);
        color = mix(sand, theme.background, Math.min(0.75, (v - crest) * 2));
      }
      canvas.data[y * width + x] = color;
    }
  }
  return canvas;
}

/** Darken what is already there: the shadow of something about to be drawn. */
function shade(s: Surface, x: number, y: number, width: number, height: number, amount: number): void {
  const { buffer, clip } = s;
  const x1 = Math.min(clip.x + clip.width, s.rect.x + x + width);
  const y1 = Math.min(clip.y + clip.height, s.rect.y + y + height);
  for (let cy = Math.max(clip.y, s.rect.y + y); cy < y1; cy++) {
    for (let cx = Math.max(clip.x, s.rect.x + x); cx < x1; cx++) {
      const i = buffer.index(cx, cy);
      buffer.fg[i] = mix(buffer.fg[i], BLACK, amount);
      buffer.bg[i] = mix(buffer.bg[i], BLACK, amount);
    }
  }
}

function create(): Running {
  const done = new Set([0]);
  const paintNotes = (s: Surface): void => {
    const bg = rgb(255, 236, 160);
    s.fill({ bg });
    s.text(2, 1, "Today", { fg: rgb(160, 80, 16), bg, attrs: Attr.Bold });
    TASKS.forEach((task, i) => {
      const ticked = done.has(i);
      s.text(2, 3 + i, `${ticked ? "☑" : "☐"} ${task}`, { fg: ticked ? rgb(140, 118, 66) : rgb(64, 50, 22), bg, attrs: ticked ? Attr.Strike : 0 });
    });
  };
  /** Each window starts below the screen and springs up into place. */
  const open = (title: string, width: number, height: number, x: number, y: number, paint: Win["paint"]): Win => ({
    title, width, height, x, y, paint,
    sx: new Spring(x, { stiffness: 420, damping: 34, precision: 0.0005 }),
    sy: new Spring(1.5, { stiffness: 150, damping: 19, precision: 0.0005 }).to(y),
  });
  // Back to front: the last is the one on top.
  const windows = [
    open("Picture", 46, 17, 0.88, 0.1, paintPicture),
    open("Clock", 27, 13, 0.06, 0.12, paintClock),
    open("Notes", 27, 11, 0.97, 0.94, paintNotes),
    open("Terminal", 48, 12, 0.2, 0.94, paintTerminal),
  ];
  let width = 0;
  let height = 0;
  let grab: { win: Win; dx: number; dy: number } | null = null;
  let paper: { canvas: PixelCanvas; theme: Theme } | null = null;

  const sizeOf = (win: Win): { w: number; h: number; roomX: number; roomY: number } => {
    const w = Math.min(win.width, Math.max(4, width - 6));
    const h = Math.min(win.height, Math.max(3, height - 4));
    return { w, h, roomX: Math.max(1, width - w), roomY: Math.max(1, height - 1 - h) };
  };
  const boxOf = (win: Win): Box => {
    const { w, h, roomX, roomY } = sizeOf(win);
    return { x: Math.round(win.sx.value * roomX), y: 1 + Math.round(win.sy.value * roomY), width: w, height: h };
  };
  const moveTo = (win: Win, x: number, y: number): void => {
    const { roomX, roomY } = sizeOf(win);
    win.x = Math.max(0, Math.min(1, x / roomX));
    win.y = Math.max(0, Math.min(1, (y - 1) / roomY));
    win.sx.to(win.x);
    win.sy.to(win.y);
  };
  const raise = (win: Win): void => {
    windows.splice(windows.indexOf(win), 1);
    windows.push(win);
  };
  const at = (x: number, y: number): Win | undefined => windows.findLast((win) => {
    const box = boxOf(win);
    return x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height;
  });
  const press = (x: number, y: number): void => {
    const win = at(x, y);
    if (!win) return;
    raise(win);
    const task = y - boxOf(win).y - 4;
    if (win.title === "Notes" && task >= 0 && task < TASKS.length && !done.delete(task)) done.add(task);
  };
  const drag = (x: number, y: number, phase: string): void => {
    if (phase === "start") {
      const win = at(x, y);
      const box = win && boxOf(win);
      grab = win && box && y === box.y ? { win, dx: x - box.x, dy: 0 } : null;
    } else if (grab) moveTo(grab.win, x - grab.dx, y - grab.dy);
    if (phase === "end") grab = null;
  };

  const drawWindow = (s: Surface, win: Win, top: boolean, frame: Frame): void => {
    const { theme } = frame;
    const box = boxOf(win);
    shade(s, box.x + 2, box.y + 1, box.width, box.height, top ? 0.5 : 0.32);
    const bg = top ? mix(theme.surface, theme.primary, 0.34) : mix(theme.surface, theme.foreground, 0.13);
    const out = s.sub(box.x, box.y, box.width, box.height);
    out.fill({ bg: theme.surface, fg: theme.foreground });
    out.fillRect(0, 0, box.width, 1, { bg });
    out.textAligned(0, win.title, "center", { bg, fg: top ? theme.foreground : mix(theme.muted, theme.foreground, 0.3), attrs: top ? Attr.Bold : 0 });
    [theme.danger, theme.warning, theme.success].forEach((color, i) =>
      out.char(1 + i * 2, 0, "●", { bg, fg: top ? color : mix(bg, theme.foreground, 0.28) }));
    win.paint(out.sub(0, 1, box.width, box.height - 1), frame.time);
  };

  const drawMenu = (s: Surface, time: number): void => {
    const { theme } = s;
    const bg = mix(theme.surface, theme.foreground, 0.06);
    s.fillRect(0, 0, s.width, 1, { bg });
    s.spans(1, 0, [
      { text: "◆  ", fg: theme.primary },
      { text: windows[windows.length - 1].title, bold: true, fg: theme.foreground },
      { text: "   File   Edit   View", fg: theme.muted },
    ], { bg });
    if (s.width > 40) s.text(s.width - 7, 0, clockText(time).slice(0, 5), { fg: theme.foreground, bg });
  };

  return {
    update(seconds) {
      for (const win of windows) {
        win.sx.update(seconds);
        win.sy.update(seconds);
      }
    },
    key(event: KeyEvent) {
      const win = windows[windows.length - 1];
      if (event.key === "tab") {
        raise(windows[0]);
        return true;
      }
      const by = { left: [-2, 0], right: [2, 0], up: [0, -1], down: [0, 1] }[event.key];
      if (!by || width === 0) return false;
      const { roomX, roomY } = sizeOf(win);
      moveTo(win, win.x * roomX + by[0], 1 + win.y * roomY + by[1]);
      return true;
    },
    draw(frame) {
      const { ui, theme } = frame;
      ui.draw((s) => {
        width = s.width;
        height = s.height;
        if (!paper || paper.canvas.width !== s.width || paper.canvas.height !== s.height * 2 || paper.theme !== theme) {
          paper = { canvas: wallpaper(s.width, s.height * 2, theme), theme };
        }
        drawPixels(s, paper.canvas);
        windows.forEach((win, i) => drawWindow(s, win, i === windows.length - 1, frame));
        drawMenu(s, frame.time);
        ui.ctx.hit({ rect: s.hitRect(), onClick: press, onDrag: drag });
      });
    },
  };
}

export const desktop: Piece = {
  name: "desktop",
  title: "Desktop",
  about: "Four windows that overlap, come forward and glide when dragged.",
  hints: "click raise  drag title bar  tab next  ↑↓←→ move",
  create,
};
