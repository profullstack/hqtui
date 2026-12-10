/** One slow request, span by span, under a lens you can zoom and drag. */
import { Attr, elevate, mix, seriesColor, Spring, type Color, type Surface, type Theme } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

interface Span {
  depth: number;
  service: string;
  name: string;
  /** Milliseconds from the start of the request. */
  start: number;
  length: number;
  detail: string;
  error?: boolean;
}

/** Depth, service, name, start, length, and what there is to say about it. */
const SPANS: Span[] = ([
  [0, "web", "POST /checkout", 0, 842, "status 200  user 8812  region iad1"],
  [1, "web", "parse body", 3, 9, "bytes 4192  json"],
  [1, "auth", "verify session", 14, 58, "token ok  scope checkout:write"],
  [2, "cache", "GET session:8812", 18, 6, "redis  miss"],
  [2, "db", "SELECT sessions", 26, 41, "rows 1  index sessions_pkey"],
  [1, "cart", "load cart", 76, 212, "items 7  currency USD"],
  [2, "db", "SELECT cart_items", 80, 33, "rows 7  index cart_items_cart_id"],
  [2, "db", "SELECT products (1 of 7)", 116, 24, "rows 1  one query per item"],
  [2, "db", "SELECT products (2 of 7)", 140, 22, "rows 1  one query per item"],
  [2, "db", "SELECT products (3 of 7)", 163, 25, "rows 1  one query per item"],
  [2, "db", "SELECT products (4 of 7)", 188, 23, "rows 1  one query per item"],
  [2, "db", "SELECT products (5 of 7)", 212, 24, "rows 1  one query per item"],
  [2, "db", "SELECT products (6 of 7)", 236, 22, "rows 1  one query per item"],
  [2, "db", "SELECT products (7 of 7)", 259, 25, "rows 1  one query per item"],
  [1, "tax", "quote tax", 292, 96, "jurisdiction CA  rate 9.25%"],
  [1, "ship", "quote shipping", 294, 134, "carriers 3  cheapest $6.20"],
  [2, "ship", "GET rates.example/v2", 299, 124, "status 200  dns 4 ms  tls 19 ms"],
  [1, "pay", "charge card", 432, 338, "amount $184.07  attempts 2"],
  [2, "pay", "POST charges (try 1)", 438, 104, "status 503  retry after 60 ms", true],
  [2, "pay", "back off", 542, 61, "jitter 1 ms"],
  [2, "pay", "POST charges (try 2)", 603, 159, "status 201  network approved"],
  [1, "db", "INSERT orders", 773, 37, "rows 1  wal 2 kB"],
  [1, "mail", "enqueue receipt", 811, 8, "queue receipts  depth 14"],
  [1, "web", "render", 820, 19, "bytes 18204  gzip"],
] as [number, string, string, number, number, string, boolean?][]).map(([depth, service, name, start, length, detail, error]) =>
  ({ depth, service, name, start, length, detail, error }));

const SERVICES = [...new Set(SPANS.map((span) => span.service))];
const TOTAL = SPANS[0].length;
/** The closest the lens gets, in milliseconds. */
const CLOSEST = 8;
/** Seconds a replay of the request takes, and the pause before the next. */
const REPLAY = 5;
const REST = 1.5;
/** Left-hand eighths: how much of a cell is covered, from its left edge. */
const EIGHTHS = " ▏▎▍▌▋▊▉█";

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
const ms = (value: number): string => (value >= 100 ? `${Math.round(value)} ms` : `${value.toFixed(1)} ms`);

/** Time not spent waiting for a child. */
function selfTime(index: number): number {
  const span = SPANS[index];
  let covered = 0;
  let until = span.start;
  for (let i = index + 1; i < SPANS.length && SPANS[i].depth > span.depth; i++) {
    const child = SPANS[i];
    if (child.depth !== span.depth + 1) continue;
    const end = Math.min(span.start + span.length, child.start + child.length);
    covered += Math.max(0, end - Math.max(until, child.start));
    until = Math.max(until, end);
  }
  return span.length - covered;
}

/** A round number of milliseconds between ruler marks at least `cells` apart. */
function tickEvery(perCell: number, cells: number): number {
  const least = perCell * cells;
  const ten = 10 ** Math.floor(Math.log10(least));
  return [1, 2, 5, 10].map((n) => n * ten).find((n) => n >= least) ?? ten * 10;
}

function create(): Running {
  const from = new Spring(0, { stiffness: 260, damping: 30, precision: 0.02 });
  const to = new Spring(TOTAL, { stiffness: 260, damping: 30, precision: 0.02 });
  let hovered = -1;
  let pointer = { x: -1, y: -1 };
  let grab: { x: number; y: number; from: number; to: number; top: number } | null = null;
  let top = 0;
  /** How the last frame was laid out, for turning the pointer back into time. */
  let left = 0;
  let width = 1;
  let rows = 1;

  const look = (a: number, b: number): void => {
    const span = clamp(b - a, CLOSEST, TOTAL);
    const start = clamp(a, 0, TOTAL - span);
    from.to(start);
    to.to(start + span);
  };
  const timeAt = (x: number): number => from.target + ((x - left) / width) * (to.target - from.target);
  const zoom = (by: number, at: number): void => {
    const span = to.target - from.target;
    const next = clamp(span * by, CLOSEST, TOTAL);
    // Whatever is under the pointer stays under it.
    const share = clamp((at - from.target) / span, 0, 1);
    look(at - share * next, at - share * next + next);
  };
  const pan = (share: number): void => {
    const by = (to.target - from.target) * share;
    look(from.target + by, to.target + by);
  };
  const scrollTo = (row: number): void => { top = clamp(row, 0, Math.max(0, SPANS.length - rows)); };
  const point = (x: number, y: number): void => {
    pointer = { x, y };
    const row = y - 3;
    hovered = row >= 0 && row < rows && SPANS[row + top] ? row + top : -1;
  };
  const drag = (x: number, y: number, phase: string): void => {
    if (phase === "start") grab = { x, y, from: from.target, to: to.target, top };
    else if (grab) {
      const by = ((grab.x - x) / width) * (grab.to - grab.from);
      const start = clamp(grab.from + by, 0, TOTAL - (grab.to - grab.from));
      // The page follows the hand, without the spring's lag.
      from.set(start);
      to.set(start + grab.to - grab.from);
      scrollTo(grab.top + grab.y - y);
    }
    if (phase === "end") grab = null;
  };

  const column = (at: number): number => left + ((at - from.value) / (to.value - from.value)) * width;
  const colorOf = (theme: Theme, span: Span): Color => (span.error ? theme.danger : seriesColor(theme, SERVICES.indexOf(span.service)));

  /** The whole request in one row, with the part the lens shows lit. */
  const drawOverview = (s: Surface): void => {
    const { theme } = s;
    for (let x = 0; x < width; x++) {
      const at = ((x + 0.5) / width) * TOTAL;
      const span = SPANS.findLast((one) => at >= one.start && at < one.start + one.length) ?? SPANS[0];
      const inside = at >= from.value && at <= to.value;
      s.char(left + x, 0, "▄", { fg: inside ? colorOf(theme, span) : mix(theme.background, colorOf(theme, span), 0.28) });
    }
  };
  const drawRuler = (s: Surface): void => {
    const { theme } = s;
    const every = tickEvery((to.value - from.value) / width, 12);
    for (let at = Math.ceil(from.value / every) * every; at <= to.value; at += every) {
      const x = Math.floor(column(at));
      for (let y = 2; y < 3 + rows; y++) s.char(x, y, "│", { fg: elevate(theme, 0.1) });
      const text = `${Number(at.toFixed(1))}ms`;
      if (x + text.length < s.width) s.text(x, 2, text, { fg: theme.muted });
    }
  };
  const drawBar = (s: Surface, y: number, span: Span, lit: boolean, play: number): void => {
    const { theme } = s;
    // Everything grows out of the left on the first pass.
    const x0 = Math.max(left, column(span.start));
    const x1 = Math.min(left + width, Math.max(column(span.start) + 0.25, column(span.start + span.length)));
    if (x1 <= x0) return;
    const active = play >= span.start && play < span.start + span.length;
    const color = mix(theme.background, colorOf(theme, span), lit ? 1 : active ? 0.9 : 0.58);
    const first = Math.floor(x0);
    for (let x = first; x < x1; x++) {
      const cover = Math.min(1, x1 - x);
      if (x === first && x0 - x > 0.06) {
        // The eighths only fill from the left, so the left edge is the empty part drawn over a full cell.
        const bg = s.buffer.bg[s.buffer.index(s.rect.x + x, s.rect.y + y)];
        s.char(x, y, EIGHTHS[Math.max(1, Math.round((x0 - x) * 8))], { fg: bg, bg: color });
      } else s.char(x, y, EIGHTHS[Math.max(1, Math.round(cover * 8))], { fg: color });
    }
    const text = ms(span.length);
    const after = Math.ceil(x1) + 1;
    if (after + text.length <= s.width) s.text(after, y, text, { fg: lit ? theme.foreground : theme.muted });
    else if (x1 - x0 > text.length + 2) s.text(Math.ceil(x0) + 1, y, text, { fg: theme.background, bg: color });
  };
  const drawRows = (s: Surface, play: number): void => {
    const { theme } = s;
    for (let y = 0; y < rows; y++) {
      const span = SPANS[top + y];
      if (!span) break;
      const lit = top + y === hovered;
      if (lit) s.styleRect(0, 3 + y, s.width, 1, { bg: elevate(theme, 0.09) });
      s.char(1, 3 + y, "▎", { fg: colorOf(theme, span) });
      s.text(3 + span.depth * 2, 3 + y, span.name, {
        fg: lit ? theme.foreground : span.error ? theme.danger : mix(theme.muted, theme.foreground, 0.55),
        attrs: lit ? Attr.Bold : 0, maxWidth: Math.max(1, left - 5 - span.depth * 2),
      });
      drawBar(s, 3 + y, span, lit, play);
    }
  };
  const drawPlayhead = (s: Surface, at: number): void => {
    const x = Math.floor(column(at));
    if (at > TOTAL || x < left || x >= left + width) return;
    for (let y = 3; y < 3 + rows; y++) {
      const i = s.buffer.index(s.rect.x + x, s.rect.y + y);
      if (s.buffer.chars[i] === 32 || s.buffer.chars[i] === 0) s.char(x, y, "╎", { fg: s.theme.accent });
    }
  };
  const drawDetails = (s: Surface): void => {
    const { theme } = s;
    s.fill({ bg: elevate(theme, 0.05) });
    const span = SPANS[hovered];
    if (!span) {
      s.spans(2, 1, SERVICES.flatMap((service, i) => [{ text: "■ ", fg: seriesColor(theme, i) }, { text: `${service}   `, fg: theme.muted }]));
      return;
    }
    s.spans(2, 0, [{ text: span.service, fg: colorOf(theme, span), bold: true }, { text: `  ${span.name}`, fg: theme.foreground, bold: true }, { text: span.error ? "  failed" : "", fg: theme.danger }]);
    s.spans(2, 1, [["took", ms(span.length)], ["of its own", ms(selfTime(hovered))], ["began at", ms(span.start)], ["share", `${((span.length / TOTAL) * 100).toFixed(0)}%`]]
      .flatMap(([label, value]) => [{ text: `${label} `, fg: theme.muted }, { text: `${value}   `, fg: theme.foreground }]));
    s.text(2, 2, span.detail, { fg: theme.muted });
  };

  return {
    update(seconds) {
      from.update(seconds);
      to.update(seconds);
    },
    key(event) {
      const row = event.key === "up" ? -1 : event.key === "down" ? 1 : 0;
      const middle = pointer.x >= left ? timeAt(pointer.x) : (from.target + to.target) / 2;
      if (row) {
        hovered = clamp(hovered + row, 0, SPANS.length - 1);
        scrollTo(clamp(top, hovered - rows + 1, hovered));
      } else if (event.key === "left") pan(-0.2);
      else if (event.key === "right") pan(0.2);
      else if (event.char === "+" || event.char === "=") zoom(0.7, middle);
      else if (event.char === "-") zoom(1 / 0.7, middle);
      else if (event.key === "enter" && SPANS[hovered]) look(SPANS[hovered].start - SPANS[hovered].length * 0.1, SPANS[hovered].start + SPANS[hovered].length * 1.1);
      else if (event.key === "0" || event.key === "home") look(0, TOTAL);
      else return false;
      return true;
    },
    draw({ ui, theme, time }) {
      ui.draw((s) => {
        left = s.width >= 90 ? 32 : Math.min(25, s.width >> 1);
        width = Math.max(1, s.width - left - 1);
        rows = clamp(s.height - 7, 1, SPANS.length);
        scrollTo(top);
        const play = ((time % (REPLAY + REST)) / REPLAY) * TOTAL;
        s.spans(1, 0, [{ text: "POST /checkout", fg: theme.title, bold: true }, { text: `  ${TOTAL} ms`, fg: theme.warning }], { maxWidth: left - 2 });
        drawOverview(s);
        drawRuler(s);
        drawPlayhead(s, play);
        drawRows(s, play);
        drawDetails(s.sub(0, s.height - 3, s.width, 3));
        ui.ctx.hit({
          rect: s.hitRect(),
          onHover: point,
          onClick: point,
          onDrag: drag,
          onScroll: (delta) => zoom(delta < 0 ? 0.8 : 1.25, pointer.x >= left ? timeAt(pointer.x) : (from.target + to.target) / 2),
        });
      });
    },
  };
}

export const trace: Piece = {
  name: "trace",
  title: "Trace",
  about: "One slow request on a timeline: zoom in at the pointer and find out why.",
  hints: "wheel zoom  drag pan  hover details  enter fit  0 all",
  create,
};
