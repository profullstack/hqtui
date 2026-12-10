/** A chat that types out Markdown. There is no model: every answer is written below. */
import {
  choiceKey, editTextArea, elevate, fit, insertLines, markdownLines, mix, stringWidth, textAreaWidth, widgets, wrapSpans,
  type Choice, type ChoiceState, type SpanLine, type TextEditState, type Theme,
} from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";

interface Reply {
  /** Any of these in the question brings up this answer. */
  about?: RegExp;
  /** Looked up before answering, with what it found. */
  tool?: { call: string; found: string; seconds: number };
  text: string;
  /** Offered afterwards; choosing one asks it. */
  next: string[];
}

const REPLIES: Reply[] = [
  {
    about: /slow|checkout|why/i,
    tool: { call: "read_trace(\"POST /checkout\", last: \"1h\")", found: "24 spans, 842 ms at p50", seconds: 2.2 },
    text: `Checkout spends most of its time in **two places**:

| Where | Time | Why |
|:--|--:|:--|
| \`pay\` | 338 ms | the first charge fails, and is tried again |
| \`cart\` | 212 ms | one query for *every item* in the cart |

The cart is the easy one. Seven queries can be one:

\`\`\`sql
select * from products
where id = any($1);
\`\`\`

That alone would take about **130 ms** off every order.`,
    next: ["Show me the fix", "What about the retry?", "Is it safe to ship?"],
  },
  {
    about: /fix|show|code/i,
    tool: { call: "edit_file(\"services/cart/load.ts\")", found: "+4 -6, tests pass", seconds: 1.8 },
    text: `Done. The loop is gone:

\`\`\`ts
export async function loadCart(id: string) {
  const items = await db.cartItems(id);
  const ids = items.map((item) => item.productId);
  return join(items, await db.products(ids));
}
\`\`\`

- [x] Same results for 500 recorded carts
- [x] One query instead of seven
- [ ] Deployed`,
    next: ["Is it safe to ship?", "What about the retry?"],
  },
  {
    about: /retry|charge|pay/i,
    tool: { call: "search_logs(\"status:503 path:/charges\")", found: "61 of 2,140 requests", seconds: 1.5 },
    text: `The payment provider turns away **about 3%** of first attempts, then takes the second one.

> A retry is not the problem. Making the customer *wait* for it is.

1. Keep one connection open, which saves a handshake
2. Try again after 20 ms rather than 60
3. Show the order as *processing* straight away`,
    next: ["Show me the fix", "Is it safe to ship?"],
  },
  {
    about: /safe|ship|deploy/i,
    text: `Yes, with the usual care. It reads the same rows in a different way and changes nothing on disk.

1. Ship to **one node**, and watch \`p99\` for ten minutes
2. Then the rest
3. To undo it, \`git revert\` is enough`,
    next: ["Why is checkout slow?", "What about the retry?"],
  },
];
const OTHERWISE: Reply = {
  text: "I only know a few things by heart, because I am a *script* and not a model. Nothing you type leaves this terminal.\n\nTry one of these:",
  next: ["Why is checkout slow?", "Show me the fix", "Is it safe to ship?"],
};
const OPENING = "Why is checkout slow?";
/** Characters a second: of the answer, and of the question that types itself. */
const SPEED = 110;
const TYPING = 22;
const THINKING = 0.9;

interface Message {
  from: "you" | "it";
  text: string;
  tool?: Reply["tool"];
  /** Seconds since it began, while it is still arriving. */
  age: number;
  done: boolean;
  /** The finished lines, and what they were laid out for. */
  lines?: SpanLine[];
  laidOut?: string;
}

function replyTo(question: string): Reply {
  return REPLIES.find((reply) => reply.about?.test(question)) ?? OTHERWISE;
}

function spinner(age: number): string {
  return widgets.spinnerFrame(age * 1000, widgets.SPINNER_FRAMES.dots);
}

function create(): Running {
  const messages: Message[] = [];
  let field: TextEditState = { value: "", cursor: 0 };
  let choices: Choice[] = [];
  let picked: ChoiceState = { index: 0, chosen: [0] };
  /** The opening question types itself, until somebody touches a key. */
  let demo = true;
  let demoFor = -0.8;
  let back = 0;
  let width = 60;

  const answering = (): Message | undefined => messages.findLast((message) => message.from === "it" && !message.done);
  const ask = (question: string): void => {
    const text = question.trim();
    if (text === "" || answering()) return;
    const reply = replyTo(text);
    messages.push({ from: "you", text, age: 0, done: true }, { from: "it", text: reply.text, tool: reply.tool, age: 0, done: false });
    choices = reply.next.map((label) => ({ label }));
    picked = { index: 0, chosen: [0] };
    field = { value: "", cursor: 0 };
    demo = false;
    back = 0;
  };
  /** When the first letter of an answer arrives. */
  const speaksAt = (message: Message): number => THINKING + (message.tool?.seconds ?? 0);
  const choosing = (): boolean => choices.length > 0 && !answering() && messages.length > 0;

  const advance = (seconds: number): void => {
    const message = answering();
    if (message) {
      message.age += seconds;
      if ((message.age - speaksAt(message)) * SPEED >= message.text.length) message.done = true;
    }
    if (!demo) return;
    demoFor += seconds;
    const value = OPENING.slice(0, Math.max(0, Math.floor(demoFor * TYPING)));
    field = { value, cursor: value.length };
    if (demoFor * TYPING > OPENING.length + 8) ask(OPENING);
  };

  /** What you said, in a bubble on the right. */
  const bubble = (message: Message, columns: number, theme: Theme): SpanLine[] => {
    const bg = mix(theme.background, theme.primary, 0.24);
    const most = Math.max(4, Math.floor(columns * 0.75));
    const lines = message.text.split("\n").flatMap((line) => wrapSpans([{ text: line }], most - 2));
    const texts = lines.map((line) => line.map((span) => span.text).join(""));
    const wide = Math.max(...texts.map(stringWidth));
    return texts.map((text) => [{ text: " ".repeat(Math.max(0, columns - wide - 2)) }, { text: ` ${fit(text, wide)} `, fg: theme.foreground, bg }]);
  };
  const answer = (message: Message, columns: number, theme: Theme): SpanLine[] => {
    const out: SpanLine[] = [[{ text: "◆ ", fg: theme.accent }, { text: "Assistant", fg: theme.accent, bold: true }]];
    const { tool, age } = message;
    if (age < THINKING && !message.done) return [...out, [{ text: `${spinner(age)} `, fg: theme.accent }, { text: "thinking", fg: theme.muted }]];
    if (tool) {
      const ran = message.done || age >= speaksAt(message);
      out.push([
        { text: ran ? "✓ " : `${spinner(age)} `, fg: ran ? theme.success : theme.warning },
        { text: tool.call, fg: theme.foreground, bg: elevate(theme, 0.06) },
        { text: ran ? `  ${tool.found}` : `  ${(age - THINKING).toFixed(1)}s`, fg: theme.muted },
      ], []);
      if (!ran) return out;
    }
    const shown = message.done ? message.text : `${message.text.slice(0, Math.floor((age - speaksAt(message)) * SPEED))}▍`;
    return [...out, ...markdownLines(shown, columns, theme)];
  };
  const linesOf = (message: Message, columns: number, theme: Theme): SpanLine[] => {
    if (message.from === "you") return bubble(message, columns, theme);
    if (!message.done) return answer(message, columns, theme);
    // A finished answer never changes, so it is laid out once for each width.
    const key = `${columns} ${theme.name}`;
    if (message.laidOut !== key) {
      message.lines = answer(message, columns, theme);
      message.laidOut = key;
    }
    return message.lines!;
  };
  const transcript = (columns: number, theme: Theme): SpanLine[] => {
    if (messages.length === 0) {
      return [[], [{ text: "◆ ", fg: theme.accent }, { text: "Ask about the checkout.", fg: theme.foreground, bold: true }], [{ text: "  A scripted demo: no model, no network.", fg: theme.muted }]];
    }
    return messages.flatMap((message) => [...linesOf(message, columns, theme), []]);
  };

  return {
    update: advance,
    key(event) {
      if (event.key === "escape") return false;
      if (demo) {
        // The first key is theirs, not the tail of what was typing itself.
        demo = false;
        field = { value: "", cursor: 0 };
      }
      if (event.key === "pageup") back += 8;
      else if (event.key === "pagedown") back = Math.max(0, back - 8);
      else if (event.key === "alt+enter" || event.key === "shift+enter") field = insertLines(field, "\n");
      else if (event.key === "enter") {
        const message = answering();
        if (message) message.done = true;
        else ask(field.value.trim() || (choosing() ? choices[picked.index].label : ""));
      } else if (choosing() && field.value === "" && (event.key === "up" || event.key === "down")) {
        picked = choiceKey(picked, event, choices) ?? picked;
      } else {
        const to = editTextArea(field, event, textAreaWidth(width - 2));
        if (!to) return false;
        field = to;
      }
      return true;
    },
    paste(text) {
      demo = false;
      field = insertLines(field, text);
    },
    draw({ ui, theme, height }) {
      const room = ui.width;
      width = Math.max(1, Math.min(room - 2, 92));
      const side = Math.max(0, (room - width) >> 1);
      ui.row({}, (row) => {
        row.spacer(side);
        row.column({ size: width }, (body) => {
          const lines = transcript(width - 2, theme);
          back = Math.min(back, Math.max(0, lines.length - 3));
          body.scrollArea({ size: "1fr", lines, offset: back, stickToEnd: true, onScroll: (delta) => { back = Math.max(0, back - delta * 2); } });
          if (choosing() && height >= 14) {
            body.choices({
              size: choices.length, items: choices, state: picked, focused: field.value === "", color: theme.accent,
              onChange: (state) => {
                picked = state;
                ask(choices[picked.index].label);
              },
            });
            body.spacer(1);
          }
          if (height < 8) return;
          body.panel({ size: 5, borderColor: answering() ? theme.border : theme.primary, padding: 0, footer: answering() ? "enter skip" : "enter send" }, (panel) => {
            panel.textArea({ value: field.value, cursor: field.cursor, focused: !answering(), placeholder: choosing() ? "or ask something else" : "Ask something" });
          });
        });
        row.spacer("1fr");
      });
    },
  };
}

export const assistant: Piece = {
  name: "assistant",
  title: "Assistant",
  about: "A chat that streams Markdown, runs tools and offers choices. Scripted: there is no model.",
  hints: "type and enter  ↑↓ choose  wheel scroll",
  create,
};
