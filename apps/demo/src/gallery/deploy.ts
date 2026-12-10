/** A deploy command that lives below the prompt, and leaves a tidy transcript behind. */
import {
  Attr, choiceKey, editText, insertText, widgets,
  type Choice, type ChoiceState, type Color, type SpanLine, type Surface, type TextEditState, type Theme,
} from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

interface Step {
  name: string;
  seconds: number;
  /** What it says while it runs, and once it has. */
  doing: string;
  did: string;
}

type Stage = "where" | "options" | "note" | "running" | "finished";

const ROWS = 14;
const PLACES: Choice[] = [
  { label: "staging", hint: "staging.example.com" },
  { label: "production", hint: "example.com, 9 nodes" },
  { label: "preview", hint: "a link of its own" },
];
const ADDRESSES = ["https://staging.example.com", "https://example.com", "https://pr-164.preview.example.com"];
const OPTIONS: Choice[] = [
  { label: "migrate the database", hint: "2 pending" },
  { label: "warm the cache" },
  { label: "tell the team" },
];
const ANSWERS = ["migrate", "warm cache", "tell team"];
/** How long the summary stands before the command hands the prompt back. */
const LINGER = 0.5;

function plan(options: number[], random: () => number): Step[] {
  const took = (least: number, most: number): number => least + random() * (most - least);
  const steps: Step[] = [
    { name: "Build", seconds: took(1.6, 2.4), doing: "bundling 412 modules", did: "412 modules, 1.8 MB" },
    { name: "Upload", seconds: took(0.9, 1.5), doing: "sending what changed", did: "37 files changed" },
  ];
  if (options.includes(0)) steps.push({ name: "Migrate", seconds: took(0.7, 1.2), doing: "0031_orders_index", did: "2 migrations" });
  steps.push({ name: "Roll out", seconds: took(1.8, 2.6), doing: "replacing nodes one by one", did: "9 of 9 healthy" });
  if (options.includes(1)) steps.push({ name: "Warm", seconds: took(0.6, 1), doing: "asking for popular pages", did: "240 pages" });
  if (options.includes(2)) steps.push({ name: "Tell", seconds: 0.4, doing: "posting to #ship", did: "posted to #ship" });
  return steps;
}

function create(random: () => number): Running {
  const build = Math.floor(random() * 0xfffffff).toString(16).padStart(7, "0");
  let stage: Stage = "where";
  let place: ChoiceState = { index: 0, chosen: [0] };
  let options: ChoiceState = { index: 0, chosen: [1] };
  let note: TextEditState = { value: "", cursor: 0 };
  let steps: Step[] = [];
  let step = 0;
  /** Seconds into the step that is running, or since everything finished. */
  let spent = 0;
  let clock = 0;
  let drawn = false;

  const start = (): void => {
    steps = plan(options.chosen, random);
    stage = "running";
    step = 0;
    spent = 0;
  };
  const enter = (): void => {
    if (stage === "where") stage = "options";
    else if (stage === "options") stage = "note";
    else if (stage === "note") start();
  };
  const goBack = (): void => {
    if (stage === "options") stage = "where";
    else if (stage === "note") stage = "options";
  };

  const write = (s: Surface, y: number, line: SpanLine): void => {
    if (y < s.height) s.spans(0, y, line);
  };
  const answered = (theme: Theme, label: string, value: string): SpanLine =>
    [{ text: "│ ", fg: theme.border }, { text: label.padEnd(9), fg: theme.muted }, { text: value, fg: theme.foreground }];
  const asking = (theme: Theme, text: string): SpanLine =>
    [{ text: "◆ ", fg: theme.primary }, { text, fg: theme.foreground, bold: true }];
  const choiceLines = (theme: Theme, items: Choice[], state: ChoiceState, multiple: boolean): SpanLine[] => items.map((item, i) => {
    const on = state.chosen.includes(i);
    const here = state.index === i;
    return [
      { text: here ? "❯ " : "  ", fg: theme.primary },
      { text: multiple ? (on ? "☑ " : "☐ ") : on ? "● " : "○ ", fg: on ? theme.success : theme.muted },
      { text: item.label, fg: here ? theme.foreground : theme.muted, bold: here },
      { text: item.hint ? `  ${item.hint}` : "", fg: theme.muted },
    ];
  });
  const stepLine = (theme: Theme, one: Step, i: number): SpanLine => {
    const state = stage === "finished" || i < step ? "done" : i === step ? "now" : "later";
    const marks: Record<string, [string, Color]> = {
      done: ["✓", theme.success], now: [widgets.spinnerFrame(clock * 1000, widgets.SPINNER_FRAMES.dots), theme.accent], later: ["·", theme.border],
    };
    const [mark, fg] = marks[state];
    const seconds = state === "done" ? one.seconds : spent;
    return [
      { text: `${mark} `, fg },
      { text: one.name.padEnd(9), fg: state === "later" ? theme.muted : theme.foreground, bold: state === "now" },
      { text: state === "later" ? "" : `${seconds.toFixed(1)}s  `.padStart(8), fg: theme.muted },
      { text: state === "done" ? one.did : state === "now" ? one.doing : "", fg: theme.muted },
    ];
  };
  const bar = (theme: Theme): SpanLine => {
    const total = steps.reduce((sum, one) => sum + one.seconds, 0);
    const past = steps.slice(0, step).reduce((sum, one) => sum + one.seconds, 0) + spent;
    const full = Math.min(32, Math.round((past / total) * 32));
    return [{ text: "━".repeat(full), fg: theme.primary }, { text: "─".repeat(32 - full), fg: theme.border }, { text: `  ${Math.min(99, Math.floor((past / total) * 100))}%`, fg: theme.muted }];
  };
  const hint = (theme: Theme, text: string): SpanLine => [{ text: `  ${text}`, fg: theme.muted }];

  /** Everything there is to say, top to bottom. The last frame is the transcript. */
  const lines = (theme: Theme): SpanLine[] => {
    const out: SpanLine[] = [[{ text: "deploy ", fg: theme.title, attrs: Attr.Bold }, { text: `storefront@${build}`, fg: theme.muted }]];
    if (stage === "where") {
      return [...out, [], asking(theme, "Where to?"), ...choiceLines(theme, PLACES, place, false), [], hint(theme, "↑↓ choose  enter next")];
    }
    out.push(answered(theme, "to", PLACES[place.index].label));
    if (stage === "options") {
      return [...out, [], asking(theme, "Anything else?"), ...choiceLines(theme, OPTIONS, options, true), [], hint(theme, "space tick  enter next  ← back")];
    }
    const extras = ANSWERS.filter((_, i) => options.chosen.includes(i));
    out.push(answered(theme, "with", extras.join(", ") || "nothing extra"));
    if (stage === "note") {
      const at = note.value.slice(note.cursor, note.cursor + 1) || " ";
      return [...out, [], asking(theme, "What changed?"), [
        { text: "❯ ", fg: theme.primary },
        ...(note.value === "" ? [{ text: " ", fg: theme.background, bg: theme.cursor }, { text: "a note for the log", fg: theme.muted }] : [
          { text: note.value.slice(0, note.cursor), fg: theme.foreground },
          { text: at, fg: theme.background, bg: theme.cursor },
          { text: note.value.slice(note.cursor + 1), fg: theme.foreground },
        ]),
      ], [], hint(theme, "enter deploy  ↑ back")];
    }
    if (note.value.trim()) out.push(answered(theme, "note", note.value.trim()));
    out.push(...steps.map((one, i) => stepLine(theme, one, i)));
    if (stage === "running") return [...out, [], bar(theme)];
    const total = steps.reduce((sum, one) => sum + one.seconds, 0);
    return [...out, [], [{ text: "Live ", fg: theme.success, bold: true }, { text: ADDRESSES[place.index], fg: theme.accent, underline: true }, { text: `  in ${total.toFixed(1)}s`, fg: theme.muted }]];
  };

  return {
    update(seconds) {
      clock += seconds;
      if (stage === "finished") spent += seconds;
      if (stage !== "running") return;
      spent += seconds;
      for (; step < steps.length && spent >= steps[step].seconds; step++) spent -= steps[step].seconds;
      if (step < steps.length) return;
      stage = "finished";
      spent = 0;
    },
    key(event) {
      if (event.key === "escape") return false;
      if (event.key === "enter") enter();
      else if (stage === "where") place = choiceKey(place, event, PLACES) ?? place;
      else if (stage === "options") {
        if (event.key === "left") goBack();
        else options = choiceKey(options, event, OPTIONS, { multiple: true }) ?? options;
      } else if (event.key === "up") goBack();
      else if (stage === "note") note = editText(note, event) ?? note;
      // Letters, q among them, are for the prompts and never mean quit.
      return true;
    },
    paste(text) {
      if (stage === "note") note = insertText(note, text);
    },
    // Not until somebody has seen the summary: it is what stays on the screen.
    done: () => stage === "finished" && drawn && spent >= LINGER,
    draw({ ui, theme }) {
      ui.draw((s) => {
        lines(theme).slice(0, ROWS).forEach((line, y) => write(s.sub(1, 0, Math.max(0, s.width - 1), s.height), y, line));
        drawn = stage === "finished";
        ui.ctx.hit({ rect: s.hitRect() });
      });
    },
  };
}

export const deploy: Piece = {
  name: "deploy",
  title: "Deploy",
  about: "A command that asks, works and reports below the prompt, then gets out of the way.",
  hints: "↑↓ choose  space tick  enter next",
  inline: ROWS,
  create,
};
