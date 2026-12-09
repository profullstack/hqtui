/**
 * Markdown, as lines of styled text.
 *
 * For reading in a terminal rather than for rendering a document: it takes what
 * chat models and READMEs write (headings, emphasis, lists, tasks, quotes,
 * fenced code, tables, rules, links), and a half-arrived message is as valid as
 * a finished one, so a stream can be drawn on every token. HTML is shown as the
 * text it is.
 */
import { Attr } from "./buffer.ts";
import { elevate, type Theme } from "./theme.ts";
import { fitSpans, spanWidth, wrapSpans, type Span, type SpanLine } from "./richtext.ts";
import { cellText, fit, graphemes, stringWidth } from "./unicode.ts";

type SpanStyle = Omit<Span, "text">;

function styled(base: SpanStyle, extra: SpanStyle, attrs = 0): SpanStyle {
  const merged: SpanStyle = { ...base, ...extra };
  const bits = (base.attrs ?? 0) | (extra.attrs ?? 0) | attrs;
  if (bits !== 0) merged.attrs = bits;
  return merged;
}

/** Emphasis and the rest of what happens inside a line. */
export function markdownSpans(text: string, theme: Theme, base: SpanStyle = {}): SpanLine {
  const out: SpanLine = [];
  let plain = "";
  const flush = (): void => {
    if (plain !== "") out.push({ ...base, text: plain });
    plain = "";
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const rest = text.slice(i);
    if (ch === "\\" && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? "")) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === "`") {
      const ticks = /^`+/.exec(rest)![0];
      const close = text.indexOf(ticks, i + ticks.length);
      if (close > 0) {
        flush();
        out.push({ ...styled(base, { fg: theme.accent, bg: elevate(theme, 0.08) }), text: text.slice(i + ticks.length, close) });
        i = close + ticks.length;
        continue;
      }
    }
    const link = /^!?\[([^\]]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)/.exec(rest);
    if (link) {
      flush();
      const label = link[1] || link[2];
      out.push(...markdownSpans(label, theme, styled(base, { fg: theme.primary }, Attr.Underline)));
      // The address has to be readable: a terminal has nowhere to hover.
      if (link[2] && link[2] !== label) out.push({ ...styled(base, { fg: theme.muted }), text: ` (${link[2]})` });
      i += link[0].length;
      continue;
    }
    const mark = /^(\*\*\*|\*\*|__|~~|\*|_)/.exec(rest)?.[1];
    if (mark) {
      const close = closing(text, i + mark.length, mark);
      // snake_case is a name, not emphasis: underscores count only at the edge of a word.
      const inWord = mark[0] === "_" && /\w/.test(text[i - 1] ?? "");
      if (close > 0 && !inWord && !/\s/.test(text[i + mark.length] ?? " ")) {
        flush();
        const attrs = mark === "***" ? Attr.Bold | Attr.Italic
          : mark === "**" || mark === "__" ? Attr.Bold
          : mark === "~~" ? Attr.Strike : Attr.Italic;
        out.push(...markdownSpans(text.slice(i + mark.length, close), theme, styled(base, {}, attrs)));
        i = close + mark.length;
        continue;
      }
      plain += mark;
      i += mark.length;
      continue;
    }
    plain += ch;
    i++;
  }
  flush();
  return out;
}

/** Where an emphasis mark closes: after a letter, and not inside a longer mark. */
function closing(text: string, from: number, mark: string): number {
  for (let at = text.indexOf(mark, from); at >= 0; at = text.indexOf(mark, at + 1)) {
    if (at === from || /\s/.test(text[at - 1]) || text[at - 1] === "\\") continue;
    if (mark.length === 1 && text[at + 1] === mark) {
      at++;
      continue;
    }
    if (mark.length === 1 && text[at - 1] === mark) continue;
    if (mark[0] === "_" && /\w/.test(text[at + mark.length] ?? "")) continue;
    return at;
  }
  return -1;
}

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^`]*)$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  const out: string[] = [];
  let cell = "";
  const body = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && body[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (body[i] === "|") {
      out.push(cell.trim());
      cell = "";
    } else cell += body[i];
  }
  out.push(cell.trim());
  return out;
}

/** A Markdown document as lines `width` columns wide or less. */
export function markdownLines(source: string, width: number, theme: Theme): SpanLine[] {
  if (width <= 0) return [];
  const input = source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const out: SpanLine[] = [];
  const blank = (): void => {
    if (out.length > 0 && out[out.length - 1].length > 0) out.push([]);
  };
  /** Wrap `line` behind a prefix, with the lines after the first under its text. */
  const put = (line: SpanLine, first: SpanLine = [], rest: SpanLine = first): void => {
    const indent = Math.min(spanWidth(first), width - 1);
    const wrapped = wrapSpans(line, Math.max(1, width - indent));
    if (wrapped.length === 0) wrapped.push([]);
    wrapped.forEach((l, i) => out.push([...(i === 0 ? first : rest), ...l]));
  };

  for (let i = 0; i < input.length; i++) {
    const line = input[i];
    if (line.trim() === "") {
      blank();
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const close = new RegExp(`^\\s*${fence[2][0]}{${fence[2].length},}\\s*$`);
      const style: SpanStyle = { fg: theme.foreground, bg: elevate(theme, 0.06) };
      const language = fence[3].trim().split(/\s+/)[0];
      blank();
      if (language) out.push([{ text: language, fg: theme.muted }]);
      // No closing fence means it has not arrived yet, so the rest is code.
      for (i++; i < input.length && !close.test(input[i]); i++) {
        const code = input[i].startsWith(fence[1]) ? input[i].slice(fence[1].length) : input[i];
        for (const part of hardWrap(code, Math.max(1, width - 2))) {
          out.push([{ ...style, text: fit(` ${part}`, width) }]);
        }
      }
      out.push([]);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blank();
      const level = heading[1].length;
      put(markdownSpans(heading[2], theme, {
        fg: level === 1 ? theme.title : level === 2 ? theme.primary : theme.accent,
        attrs: level === 1 ? Attr.Bold | Attr.Underline : Attr.Bold,
      }));
      out.push([]);
      continue;
    }

    if (RULE.test(line)) {
      blank();
      out.push([{ text: "─".repeat(width), fg: theme.border }], []);
      continue;
    }

    if (line.includes("|") && TABLE_RULE.test(input[i + 1] ?? "") && (input[i + 1] ?? "").includes("-")) {
      const rows = [cells(line)];
      const aligns = cells(input[i + 1]).map((c): "left" | "right" | "center" =>
        c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "left");
      for (i += 2; i < input.length && input[i].includes("|") && input[i].trim() !== ""; i++) rows.push(cells(input[i]));
      i--;
      if (out.length > 0) blank();
      out.push(...tableLines(rows, aligns, width, theme), []);
      continue;
    }

    if (/^\s{0,3}>/.test(line)) {
      const quoted: string[] = [];
      for (; i < input.length && /^\s{0,3}>/.test(input[i]); i++) quoted.push(input[i].replace(/^\s{0,3}>\s?/, ""));
      i--;
      const bar: Span = { text: "▌ ", fg: theme.border };
      for (const inner of trimBlank(markdownLines(quoted.join("\n"), Math.max(1, width - 2), theme))) {
        out.push([bar, ...inner.map((span) => ({ ...span, fg: span.fg ?? theme.muted }))]);
      }
      out.push([]);
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      let text = item[3];
      while (i + 1 < input.length && continues(input[i + 1])) text += ` ${input[++i].trim()}`;
      // Nesting by how far it is indented, which is how people write it.
      const depth = Math.min(8, Math.floor(item[1].length / 2));
      const pad: Span[] = depth > 0 ? [{ text: "  ".repeat(depth) }] : [];
      const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
      const done = task !== null && task[1] !== " ";
      const marker = task ? (done ? "☑ " : "☐ ")
        : /^\d/.test(item[2]) ? `${item[2]} ` : `${["•", "◦", "▪"][depth % 3]} `;
      const body = markdownSpans(task ? task[2] : text, theme, done ? { fg: theme.muted, attrs: Attr.Strike } : {});
      put(body,
        [...pad, { text: marker, fg: done ? theme.success : theme.accent }],
        [...pad, { text: " ".repeat(stringWidth(marker)) }]);
      continue;
    }

    let text = line.trim();
    while (i + 1 < input.length && continues(input[i + 1]) && !(input[i + 1].includes("|") && TABLE_RULE.test(input[i + 2] ?? ""))) {
      text += ` ${input[++i].trim()}`;
    }
    put(markdownSpans(text, theme));
  }
  return trimBlank(out);
}

/** Does this line carry on the paragraph above it? */
function continues(line: string): boolean {
  return line.trim() !== "" && !FENCE.test(line) && !HEADING.test(line) && !RULE.test(line) && !ITEM.test(line) && !/^\s{0,3}>/.test(line);
}

function trimBlank(lines: SpanLine[]): SpanLine[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].length === 0) start++;
  while (end > start && lines[end - 1].length === 0) end--;
  return lines.slice(start, end);
}

/** Code keeps its spaces, so it is cut at the edge rather than at words. */
function hardWrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  let columns = 0;
  for (const g of graphemes(text)) {
    if (columns + g.width > width && line !== "") {
      out.push(line);
      line = "";
      columns = 0;
    }
    line += cellText(g.value);
    columns += g.width;
  }
  return [...out, line];
}

function tableLines(rows: string[][], aligns: ("left" | "right" | "center")[], width: number, theme: Theme): SpanLine[] {
  const columns = Math.max(...rows.map((row) => row.length));
  const spans = rows.map((row, r) => Array.from({ length: columns }, (_, c) =>
    markdownSpans(row[c] ?? "", theme, r === 0 ? { attrs: Attr.Bold, fg: theme.title } : {})));
  const widths = Array.from({ length: columns }, (_, c) => Math.max(1, ...spans.map((row) => spanWidth(row[c]))));
  // Too wide: take a column at a time from whichever is widest.
  const room = Math.max(columns, width - columns * 3 - 1);
  while (widths.reduce((a, b) => a + b, 0) > room && Math.max(...widths) > 1) {
    widths[widths.indexOf(Math.max(...widths))]--;
  }
  const edge = (left: string, middle: string, right: string): SpanLine =>
    [{ text: left + widths.map((w) => "─".repeat(w + 2)).join(middle) + right, fg: theme.border }];
  const bar: Span = { text: "│", fg: theme.border };
  const out: SpanLine[] = [edge("┌", "┬", "┐")];
  spans.forEach((row, r) => {
    const wrapped = row.map((cell, c) => wrapSpans(cell, widths[c]));
    const height = Math.max(1, ...wrapped.map((lines) => lines.length));
    for (let y = 0; y < height; y++) {
      const line: SpanLine = [bar];
      wrapped.forEach((lines, c) => line.push({ text: " " }, ...fitSpans(lines[y] ?? [], widths[c], aligns[c] ?? "left"), { text: " " }, bar));
      out.push(line);
    }
    if (r === 0) out.push(edge("├", "┼", "┤"));
  });
  out.push(edge("└", "┴", "┘"));
  return out;
}
