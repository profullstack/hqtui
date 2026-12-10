/** A live request log: follow it, scroll back through it, or narrow it as you type. */
import {
  Attr, editText, elevate, highlightMatches, insertText, mix, type Color, type SpanLine, type Surface, type TextEditState, type Theme,
} from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

interface Entry {
  at: number;
  time: string;
  status: number;
  method: string;
  path: string;
  ms: number;
  region: string;
  /** Everything a plain word may match. */
  text: string;
}

interface Term {
  field: string;
  value: string;
}

const KEPT = 4000;
/** Seconds of traffic in the little chart. */
const CHART = 48;
const PATHS = [
  "/api/orders", "/api/orders/{id}", "/api/cart", "/api/cart/items", "/api/search?q={w}", "/api/users/{id}", "/api/login",
  "/", "/pricing", "/docs/install", "/assets/app.{id}.js", "/webhooks/billing", "/healthz",
];
const WORDS = ["teapot", "lamp", "desk", "kettle", "rug"];
const REGIONS = ["iad1", "fra1", "sfo1", "sin1"];
const LEVELS = "▁▂▃▄▅▆▇█";

function pick<T>(items: readonly T[], random: () => number): T {
  return items[Math.floor(random() * items.length)];
}

/** The log's own clock, so the same second always reads the same. */
function stamp(at: number): string {
  const t = 14 * 3600 + 2 * 60 + at;
  const two = (n: number): string => String(Math.floor(n)).padStart(2, "0");
  return `${two((t / 3600) % 24)}:${two((t / 60) % 60)}:${two(t % 60)}.${String(Math.floor((t % 1) * 1000)).padStart(3, "0")}`;
}

function parse(query: string): Term[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean).map((word) => {
    const found = /^(status|path|method|region|ms):(.*)$/.exec(word);
    return found ? { field: found[1], value: found[2] } : { field: "", value: word };
  });
}

function passes(entry: Entry, { field, value }: Term): boolean {
  // "status:" with nothing after it yet is a filter being typed, not an answer.
  if (value === "") return true;
  switch (field) {
    case "status": return new RegExp(`^${value.replace(/[^0-9x]/g, "").replace(/x/g, "\\d")}`).test(String(entry.status));
    case "path": return entry.path.toLowerCase().includes(value);
    case "method": return entry.method.toLowerCase().startsWith(value);
    case "region": return entry.region.startsWith(value);
    case "ms": {
      const limit = Number.parseFloat(value.replace(/^[<>]/, ""));
      return Number.isNaN(limit) || (value[0] === "<" ? entry.ms < limit : entry.ms > limit);
    }
    default: return entry.text.includes(value);
  }
}

function statusColor(theme: Theme, status: number): Color {
  return status >= 500 ? theme.danger : status >= 400 ? theme.warning : status >= 300 ? theme.accent : theme.success;
}

function create(random: () => number): Running {
  let clock = 0;
  let next = 0;
  let storm = 0;
  let field: TextEditState = { value: "", cursor: 0 };
  let terms: Term[] = [];
  const entries: Entry[] = [];
  let shown: Entry[] = [];
  /** Lines back from the newest, or 0 to follow. */
  let back = 0;
  let unseen = 0;
  let paused = false;
  let view = 1;
  /** Requests and failures a second, a ring of them. */
  const counts = new Uint16Array(CHART);
  const failed = new Uint16Array(CHART);
  let second = 0;

  const status = (): number => {
    const r = random();
    const bad = storm > 0 ? 0.35 : 0.02;
    if (r < bad) return pick([500, 502, 503], random);
    if (r < bad + 0.06) return pick([400, 401, 404, 404, 429], random);
    return r < bad + 0.12 ? pick([301, 304], random) : r < bad + 0.2 ? 201 : 200;
  };
  const passesAll = (entry: Entry): boolean => terms.every((term) => passes(entry, term));
  const scroll = (by: number): void => {
    back = Math.max(0, Math.min(Math.max(0, shown.length - view), back + by));
    if (back === 0) unseen = 0;
  };
  const add = (at: number): void => {
    const code = status();
    const method = pick(["GET", "GET", "GET", "GET", "POST", "PUT", "DELETE"], random);
    const path = pick(PATHS, random).replace("{id}", String(1000 + Math.floor(random() * 9000))).replace("{w}", pick(WORDS, random));
    const ms = Math.round((code >= 500 ? 400 : 6) + (random() ** 5) * 900 + random() * 60);
    const region = pick(REGIONS, random);
    const time = stamp(at);
    const entry = { at, time, status: code, method, path, ms, region, text: `${time} ${code} ${method} ${path} ${region}`.toLowerCase() };
    entries.push(entry);
    if (Math.floor(at) !== second) {
      second = Math.floor(at);
      counts[((second % CHART) + CHART) % CHART] = 0;
      failed[((second % CHART) + CHART) % CHART] = 0;
    }
    counts[((second % CHART) + CHART) % CHART]++;
    if (code >= 500) failed[((second % CHART) + CHART) % CHART]++;
    if (!passesAll(entry)) return;
    shown.push(entry);
    // Somebody reading further back must not have the page move under them.
    if (back > 0 || paused) {
      back++;
      unseen++;
    }
  };
  const trim = (): void => {
    if (entries.length < KEPT + 500) return;
    const gone = entries.splice(0, entries.length - KEPT);
    const last = gone[gone.length - 1].at;
    shown = shown.filter((entry) => entry.at > last);
    back = Math.min(back, Math.max(0, shown.length - view));
  };
  const setField = (to: TextEditState): void => {
    const changed = to.value !== field.value;
    field = to;
    if (!changed) return;
    terms = parse(field.value);
    shown = entries.filter(passesAll);
    back = 0;
    unseen = 0;
  };

  // Enough to fill the screen and the chart before anybody looks.
  for (let at = -CHART; at < 0; at += 0.05 + random() * 0.22) add(at);

  const spans = (text: string, fg: Color, names: string[], theme: Theme, attrs = 0): SpanLine => {
    // What a plain word found, or the filter for this very column.
    const value = terms.find((term) => names.includes(term.field) && term.value && text.toLowerCase().includes(term.value.replace(/x/g, "")))?.value ?? "";
    const found = value.replace(/^[<>]/, "").replace(/x+$/, "");
    return highlightMatches(text, found, { fg: theme.background, bg: theme.warning }, { fg, attrs });
  };
  const drawRow = (s: Surface, y: number, entry: Entry): void => {
    const { theme } = s;
    const color = statusColor(theme, entry.status);
    const fresh = Math.max(0, 1 - (clock - entry.at) / 0.7);
    const bad = entry.status >= 500;
    const bg = mix(theme.background, color, (bad ? 0.1 : 0) + fresh * 0.16);
    s.fillRect(0, y, s.width, 1, { bg });
    const wide = s.width >= 80;
    let x = 1;
    s.spans(x, y, spans(wide ? entry.time : entry.time.slice(0, 8), theme.muted, [""], theme), { bg });
    x += wide ? 14 : 10;
    s.spans(x, y, spans(String(entry.status), color, ["", "status"], theme, Attr.Bold), { bg });
    x += 5;
    s.spans(x, y, spans(entry.method.padEnd(6), mix(theme.muted, theme.foreground, 0.4), ["", "method"], theme), { bg });
    x += 8;
    const tail = wide ? 26 : 9;
    s.spans(x, y, spans(entry.path, bad ? color : theme.foreground, ["", "path"], theme), { bg, maxWidth: s.width - x - tail });
    const right = s.width - tail;
    const slow = entry.ms > 600 ? theme.danger : entry.ms > 250 ? theme.warning : theme.muted;
    s.text(right, y, `${entry.ms} ms`.padStart(8), { fg: slow, bg });
    if (!wide) return;
    const bar = Math.max(1, Math.round(Math.min(1, entry.ms / 1200) * 8));
    for (let i = 0; i < bar; i++) s.char(right + 10 + i, y, "▬", { fg: slow, bg });
    s.spans(right + 20, y, spans(entry.region, theme.muted, ["", "region"], theme), { bg });
  };
  const drawChart = (s: Surface): void => {
    const { theme } = s;
    const n = Math.min(CHART, s.width);
    for (let i = 0; i < n; i++) {
      const at = (((second - n + 1 + i) % CHART) + CHART) % CHART;
      const level = LEVELS[Math.min(7, Math.floor(counts[at] / 2))];
      s.char(s.width - n + i, 0, counts[at] ? level : " ", { fg: failed[at] > 1 ? theme.danger : mix(theme.background, theme.primary, 0.75) });
    }
  };
  const drawFilter = (s: Surface, time: number): void => {
    const { theme } = s;
    const bg = elevate(theme, 0.08);
    s.fill({ bg });
    s.text(1, 0, "❯", { fg: theme.primary, bg });
    const room = Math.max(1, s.width - 22);
    if (field.value === "") s.text(4, 0, "status:500 path:/api ms:>250 or any word", { fg: theme.muted, bg, maxWidth: room });
    let x = 3;
    for (const part of field.value.split(/(\s+)/)) {
      const named = /^(status|path|method|region|ms):/.exec(part)?.[0] ?? "";
      x += s.spans(x, 0, [{ text: named, fg: theme.accent }, { text: part.slice(named.length), fg: theme.foreground }], { bg, maxWidth: room - x });
    }
    if (time % 1 < 0.6) s.char(Math.min(room, 3 + field.cursor), 0, "▏", { fg: theme.cursor, bg });
    const count = field.value ? `${shown.length} of ${entries.length}` : `${entries.length} requests`;
    s.text(Math.max(0, s.width - count.length - 1), 0, count, { fg: theme.muted, bg });
  };
  const drawList = (s: Surface): void => {
    const { theme } = s;
    view = Math.max(1, s.height);
    back = Math.min(back, Math.max(0, shown.length - view));
    const start = Math.max(0, shown.length - view - back);
    for (let y = 0; y < s.height && shown[start + y]; y++) drawRow(s, y, shown[start + y]);
    if (shown.length === 0) s.textAligned(Math.floor(s.height / 2), "nothing matches yet", "center", { fg: theme.muted });
    if (back === 0 || s.height < 3) return;
    const pill = unseen > 0 ? ` ↓ ${unseen} new ` : " ↓ end to follow ";
    s.text(Math.max(0, (s.width - pill.length) >> 1), s.height - 1, pill, { fg: theme.background, bg: theme.primary, attrs: Attr.Bold });
  };

  return {
    update(seconds) {
      if (seconds <= 0) return;
      clock += seconds;
      storm = Math.max(0, storm - seconds);
      if (storm === 0 && random() < seconds / 14) storm = 2.5;
      for (; next <= clock; next += 0.04 + random() * (storm > 0 ? 0.1 : 0.26)) add(next);
      trim();
    },
    key(event) {
      if (event.key === "up") scroll(1);
      else if (event.key === "down") scroll(-1);
      else if (event.key === "pageup") scroll(view - 1);
      else if (event.key === "pagedown") scroll(1 - view);
      else if (event.key === "end" && back > 0) scroll(-shown.length);
      else if (event.key === "tab") {
        paused = !paused;
        if (!paused) scroll(-shown.length);
      } else {
        // Escape is not an editing key, so it is left to mean leave.
        const to = editText(field, event);
        if (!to) return false;
        setField(to);
      }
      return true;
    },
    paste(text) { setField(insertText(field, text)); },
    draw({ ui, theme, time }) {
      ui.draw((s) => {
        s.spans(1, 0, [{ text: "requests", fg: theme.title, bold: true },
          { text: paused ? "  paused" : back > 0 ? "  scrolled back" : "  ● live", fg: paused || back > 0 ? theme.warning : theme.success }]);
        drawChart(s.sub(26, 0, Math.max(0, s.width - 27), 1));
        drawFilter(s.sub(0, 1, s.width, 1), time);
        drawList(s.sub(0, 2, s.width, Math.max(0, s.height - 2)));
        const start = { back: 0, y: 0 };
        ui.ctx.hit({
          rect: s.hitRect(),
          onScroll: (delta) => scroll(-delta * 3),
          onDrag: (_x, y, phase) => {
            if (phase === "start") Object.assign(start, { back, y });
            else scroll(start.back + y - start.y - back);
          },
        });
      });
    },
  };
}

export const logs: Piece = {
  name: "logs",
  title: "Request log",
  about: "A live request log you filter by typing: status:500 path:/api ms:>250.",
  hints: "type to filter  wheel scroll  end follow  tab pause",
  create,
};
