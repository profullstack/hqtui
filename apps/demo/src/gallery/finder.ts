/** Twelve thousand things, and the one you want in three letters. */
import {
  Attr, editText, elevate, fuzzyMatch, insertText, mix, Spring, type SpanLine, type Surface, type TextEditState, type Theme,
} from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

interface Item {
  text: string;
  command: boolean;
  /** Which letters it contains, a bit each: most misses are found out from this alone. */
  letters: number;
  seed: number;
}

interface Found {
  item: Item;
  score: number;
  indices: number[];
}

const COUNT = 12_000;
/** The most results worth sorting: nobody scrolls past this, they type. */
const MOST = 300;
/** Items read per key and per frame, so neither takes long enough to notice. */
const SLICE = 3000;
const AREAS = ["apps/web", "apps/admin", "apps/mobile", "packages/ui", "packages/core", "packages/auth", "packages/billing", "services/api", "services/worker", "tools/cli"];
const PLACES = ["components", "hooks", "routes", "lib", "models", "views", "utils", "queries", "jobs", "styles", "tests"];
const SUBJECTS = ["Account", "Address", "Avatar", "Button", "Calendar", "Cart", "Chart", "Checkout", "Coupon", "Dialog", "Editor", "Export", "Feed", "Filter", "Image", "Inbox", "Invoice", "Layout", "Login", "Menu", "Message", "Order", "Payment", "Profile", "Refund", "Report", "Search", "Session", "Shipping", "Table", "Theme", "Upload"];
const PARTS = ["Form", "List", "Panel", "Row", "Store", "Service", "Client", "Page", "Card", "Helper", "Schema", "Worker"];
const ENDINGS = [".ts", ".tsx", ".test.ts", ".css", ".md", ".sql"];
const VERBS = ["Open", "Close", "Toggle", "Restart", "Format", "Rename", "Export", "Find in", "Go to", "Run"];
const THINGS = ["Terminal", "Sidebar", "File", "Symbol", "Branch", "Workspace", "Test Suite", "Language Server", "Theme", "Word Wrap", "Minimap", "Debugger", "Task", "Panel", "Git Log", "Extension"];
const KEYWORDS = /^(import|from|export|function|const|return|type|if|for|await|async|select|where|order|by)$/i;

function lettersOf(text: string): number {
  let bits = 0;
  for (const unit of text.toLowerCase()) {
    const code = unit.charCodeAt(0) - 97;
    if (code >= 0 && code < 26) bits |= 1 << code;
  }
  return bits;
}

function generate(random: () => number): Item[] {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  const names = new Set<string>();
  const commands = VERBS.flatMap((verb) => THINGS.map((thing) => `${verb} ${thing}`));
  while (names.size < COUNT - commands.length) {
    const subject = pick(SUBJECTS);
    names.add(`${pick(AREAS)}/${pick(PLACES)}/${random() < 0.5 ? `${pick(SUBJECTS).toLowerCase()}/` : ""}${subject}${pick(PARTS)}${pick(ENDINGS)}`);
  }
  // Files first, since they are opened most, and a command once in a while so an
  // empty query shows there are both.
  const out: Item[] = [];
  for (const text of names) {
    if (out.length % 5 === 4 && commands.length > 0) out.push(itemOf(commands.splice(Math.floor(random() * commands.length), 1)[0], true, random()));
    out.push(itemOf(text, false, random()));
  }
  return out;
}

function itemOf(text: string, command: boolean, seed: number): Item {
  return { text, command, letters: lettersOf(text), seed: Math.floor(seed * 1e6) };
}

/** A made-up file, the same one every time. */
function contents({ text, seed }: Item): string[] {
  const name = text.slice(text.lastIndexOf("/") + 1).split(".")[0];
  const other = SUBJECTS[seed % SUBJECTS.length];
  const part = PARTS[seed % PARTS.length];
  const small = name[0].toLowerCase() + name.slice(1);
  if (text.endsWith(".css")) {
    return [`.${small} {`, "  display: grid;", `  gap: ${4 + (seed % 5) * 2}px;`, "  color: var(--foreground);", "}", "", `.${small}:hover {`, "  color: var(--accent);", "}"];
  }
  if (text.endsWith(".md")) return [`# ${name}`, "", `How the ${other.toLowerCase()} ${part.toLowerCase()} works, and why.`, "", "## Use", "", `1. Import \`${name}\``, "2. Give it an id", "3. That is all"];
  if (text.endsWith(".sql")) return [`-- ${name}`, "select id, total, created_at", `from ${other.toLowerCase()}s`, `where total > ${seed % 900}`, "order by created_at desc", `limit ${10 + (seed % 9) * 10};`];
  if (text.includes(".test.")) {
    return ["import { test, expect } from \"bun:test\";", `import { ${small} } from "./${name}";`, "", `test("a ${other.toLowerCase()} is kept", async () => {`, `  const found = await ${small}(${seed % 100});`, `  expect(found.id).toBe(${seed % 100});`, "});"];
  }
  return [
    `import { ${other}${part} } from "../lib/${other.toLowerCase()}";`, "", `/** The ${part.toLowerCase()} behind every ${other.toLowerCase()}. */`,
    `export async function ${small}(id: number) {`, `  const ${other.toLowerCase()} = await ${other}${part}.find(id);`, `  if (!${other.toLowerCase()}) return null;`, "",
    `  // Never more than ${2 + (seed % 7)} tries.`, `  for (let i = 0; i < ${2 + (seed % 7)}; i++) {`, `    if (await ${other.toLowerCase()}.ready()) break;`, "  }", `  return ${other.toLowerCase()};`, "}", "",
    `export const LIMIT = ${seed % 1000};`,
  ];
}

/** Just enough coloring to read as code. */
function colored(line: string, theme: Theme): SpanLine {
  if (/^\s*(\/\/|\/\*|--|#)/.test(line)) return [{ text: line, fg: theme.muted }];
  return line.split(/("[^"]*"|`[^`]*`|\w+)/).filter(Boolean).map((text) => ({
    text,
    fg: /^["`]/.test(text) ? theme.success : /^\d/.test(text) ? theme.warning : KEYWORDS.test(text) ? theme.secondary : /^[A-Z]/.test(text) ? theme.accent : theme.foreground,
  }));
}

function create(random: () => number): Running {
  const items = generate(random);
  let field: TextEditState = { value: "", cursor: 0 };
  /** What is being searched, how far it has got, and what has matched, which is all a longer query need read. */
  let pool = items;
  let scanned = items.length;
  let matched = items;
  let results: Found[] = items.slice(0, MOST).map((item) => ({ item, score: 0, indices: [] }));
  let selected = 0;
  let top = 0;
  let rows = 1;
  let opened = "";
  let openedFor = 0;
  const glide = new Spring(0, { stiffness: 520, damping: 40 });

  /** Read another slice of the pool: all of it in one key would be felt. */
  const scan = (): void => {
    const end = Math.min(pool.length, scanned + SLICE);
    if (scanned === end) return;
    const query = field.value.trim();
    const letters = lettersOf(query);
    const found = results;
    for (; scanned < end; scanned++) {
      const item = pool[scanned];
      if ((item.letters & letters) !== letters) continue;
      const match = fuzzyMatch(item.text, query);
      if (!match) continue;
      matched.push(item);
      found.push({ item, score: match.score, indices: match.indices });
    }
    // A stable sort, so equal scores stay in the order they came.
    results = found.sort((a, b) => b.score - a.score).slice(0, MOST);
  };
  /** Start over, from `from`: everything the query could possibly match. */
  const search = (from: Item[]): void => {
    pool = from;
    matched = [];
    scanned = 0;
    results = [];
    selected = 0;
    top = 0;
    glide.set(0);
    scan();
  };
  const edit = (to: TextEditState): void => {
    const before = field.value.trim();
    field = to;
    const after = field.value.trim();
    if (after === before) return;
    // A capital makes no difference to fuzzyMatch, so longer is always narrower.
    search(before !== "" && after.startsWith(before) ? [...matched, ...pool.slice(scanned)] : items);
  };
  const select = (to: number): void => {
    selected = Math.max(0, Math.min(results.length - 1, to));
    top = Math.max(selected - rows + 1, Math.min(top, selected));
    glide.to(selected);
  };
  const open = (): void => {
    const item = results[selected]?.item;
    if (!item) return;
    opened = `${item.command ? "Ran" : "Opened"} ${item.text}`;
    openedFor = 2.2;
  };

  const resultLine = (theme: Theme, { item, indices }: Found, current: boolean): SpanLine => {
    const slash = item.text.lastIndexOf("/");
    const lit = new Set(indices);
    const out: SpanLine = [];
    for (let i = 0; i < item.text.length; i++) {
      const on = lit.has(i);
      const fg = on ? theme.warning : i > slash ? (current ? theme.selectionText : theme.foreground) : theme.muted;
      const attrs = on ? Attr.Bold : 0;
      const last = out[out.length - 1];
      if (last && last.fg === fg && last.attrs === attrs) last.text += item.text[i];
      else out.push({ text: item.text[i], fg, attrs });
    }
    return out;
  };
  const drawResults = (s: Surface): void => {
    const { theme } = s;
    rows = Math.max(1, s.height);
    select(selected);
    if (results.length === 0) return s.textAligned(Math.floor(s.height / 2), "nothing by that name", "center", { fg: theme.muted });
    // The highlight slides, so the eye keeps hold of it.
    const bar = Math.round(Math.max(top, Math.min(top + rows - 1, glide.value))) - top;
    s.fillRect(0, bar, s.width, 1, { bg: theme.selection });
    s.char(0, bar, "▌", { fg: theme.primary, bg: theme.selection });
    for (let y = 0; y < rows && results[top + y]; y++) {
      const found = results[top + y];
      const bg = y === bar ? theme.selection : undefined;
      s.text(2, y, found.item.command ? "❯" : "·", { fg: found.item.command ? theme.accent : theme.muted, bg });
      s.spans(4, y, resultLine(theme, found, y === bar), { bg, maxWidth: s.width - 5 });
    }
  };
  const drawPreview = (s: Surface): void => {
    const { theme } = s;
    for (let y = 0; y < s.height; y++) s.char(0, y, "│", { fg: theme.border });
    const item = results[selected]?.item;
    if (!item) return;
    const name = item.text.slice(item.text.lastIndexOf("/") + 1);
    s.text(2, 0, name, { fg: theme.title, attrs: Attr.Bold });
    if (item.command) {
      s.text(2, 2, "Command", { fg: theme.muted });
      s.spans(2, 4, [{ text: ` ctrl+${"abdefghklmnprstw"[item.seed % 16]} `, fg: theme.background, bg: theme.accent }, { text: "  from anywhere", fg: theme.muted }]);
      return;
    }
    s.text(2, 1, `${((item.seed % 9000) / 1000 + 0.4).toFixed(1)} kB, ${1 + (item.seed % 27)} days ago`, { fg: theme.muted });
    contents(item).slice(0, Math.max(0, s.height - 3)).forEach((line, i) => {
      s.text(2, 3 + i, String(i + 1).padStart(2), { fg: mix(theme.background, theme.muted, 0.6) });
      s.spans(5, 3 + i, colored(line, theme));
    });
  };
  const drawField = (s: Surface, time: number): void => {
    const { theme } = s;
    const count = field.value.trim() ? `${matched.length.toLocaleString("en")} of ${COUNT.toLocaleString("en")}` : `${COUNT.toLocaleString("en")} files and commands`;
    s.text(1, 0, "❯", { fg: theme.primary, attrs: Attr.Bold });
    s.text(3, 0, field.value || "Find anything", { fg: field.value ? theme.foreground : theme.muted, maxWidth: s.width - count.length - 5 });
    if (time % 1 < 0.6) s.styleRect(3 + field.cursor, 0, 1, 1, { bg: theme.cursor, fg: theme.background });
    s.text(s.width - count.length - 1, 0, count, { fg: theme.muted });
  };

  return {
    update(seconds) {
      scan();
      glide.update(seconds);
      openedFor = Math.max(0, openedFor - seconds);
    },
    key(event) {
      if (event.key === "up") select(selected - 1);
      else if (event.key === "down") select(selected + 1);
      else if (event.key === "pageup") select(selected - rows);
      else if (event.key === "pagedown") select(selected + rows);
      else if (event.key === "enter") open();
      else {
        const to = editText(field, event);
        if (!to) return false;
        edit(to);
      }
      return true;
    },
    paste(text) { edit(insertText(field, text)); },
    draw({ ui, theme, time }) {
      ui.draw((s) => {
        ui.ctx.hit({ rect: s.hitRect(), onScroll: (delta) => select(selected + delta) });
        const width = Math.min(s.width, 116);
        const height = Math.min(s.height, 34);
        const pane = s.sub((s.width - width) >> 1, (s.height - height) >> 1, width, height);
        const inner = pane.box({ borderColor: theme.primary, bg: theme.surface, footer: openedFor > 0 ? opened : undefined, footerColor: theme.success });
        if (inner.empty) return;
        drawField(inner.sub(0, 0, inner.width, 1), time);
        inner.hline(0, 1, inner.width, "─", { fg: elevate(theme, 0.14) });
        const body = Math.max(0, inner.height - 2);
        const side = inner.width >= 80 ? Math.floor(inner.width * 0.42) : 0;
        const list = inner.sub(0, 2, inner.width - side, body);
        drawResults(list);
        if (side) drawPreview(inner.sub(inner.width - side, 2, side, body));
        ui.ctx.hit({
          rect: list.hitRect(),
          onScroll: (delta) => select(selected + delta),
          onClick: (_x, y, _button, clicks = 1) => {
            if (!results[top + y]) return;
            select(top + y);
            if (clicks > 1) open();
          },
        });
      });
    },
  };
}

export const finder: Piece = {
  name: "finder",
  title: "Finder",
  about: "A command palette over 12,000 files and commands, searched on every key.",
  hints: "type to search  ↑↓ choose  enter open",
  create,
};
