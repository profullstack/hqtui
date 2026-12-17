<p align="center">
  <img src="./assets/logo.png" alt="HQTUI — High Quality Terminal UI" width="560">
</p>
<p align="center"><strong>High Quality Terminal UI</strong><br>
btop-grade dashboards with a one-import API, dark by default, zero runtime dependencies.<br>
TypeScript, Rust, Go, Python, Zig, C++, Tavi, Ruby, PHP, Perl and Nim.</p>
<p align="center">
  <a href="https://hqtui.com">hqtui.com</a> ·
  <a href="https://www.npmjs.com/package/@profullstack/hqtui">npm</a> ·
  <a href="https://hqtui.com/docs">docs</a> ·
  <a href="https://bbs.hqtui.com/">discussions</a>
</p>
<p align="center">
  <a href="https://pwamart.com/apps/hqtui"><img src="https://pwamart.com/badges/get-it-on-pwamart.svg" alt="Get HQTUI on pwamart" width="135" height="40"></a>
</p>
<p align="center">
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node-%E2%89%A5%2022.6-5FA04E?logo=nodedotjs&logoColor=white" alt="Node 22.6 or newer"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/Bun-%E2%89%A5%201.1-000000?logo=bun&logoColor=white" alt="Bun 1.1 or newer"></a>
  <a href="https://deno.com"><img src="https://img.shields.io/badge/Deno-2.x-000000?logo=deno&logoColor=white" alt="Deno 2"></a>
</p>
<p align="center">
  <a href="ports/rust/"><img src="https://img.shields.io/badge/Rust-port-000000?logo=rust&logoColor=white" alt="Rust port"></a>
  <a href="ports/go/"><img src="https://img.shields.io/badge/Go-port-00ADD8?logo=go&logoColor=white" alt="Go port"></a>
  <a href="ports/python/"><img src="https://img.shields.io/badge/Python-port-3776AB?logo=python&logoColor=white" alt="Python port"></a>
  <a href="ports/zig/"><img src="https://img.shields.io/badge/Zig-port-F7A41D?logo=zig&logoColor=white" alt="Zig port"></a>
  <a href="ports/cpp/"><img src="https://img.shields.io/badge/C%2B%2B-demo-00599C?logo=cplusplus&logoColor=white" alt="C++ demo"></a>
  <a href="ports/bindings/"><img src="https://img.shields.io/badge/Ruby-bindings-CC342D?logo=ruby&logoColor=white" alt="Ruby bindings"></a>
  <a href="ports/bindings/"><img src="https://img.shields.io/badge/PHP-bindings-777BB4?logo=php&logoColor=white" alt="PHP bindings"></a>
  <a href="ports/nim/"><img src="https://img.shields.io/badge/Nim-bindings-FFE953?logo=nim&logoColor=black" alt="Nim bindings"></a>
  <a href="ports/bindings/"><img src="https://img.shields.io/badge/Perl-bindings-39457E?logo=perl&logoColor=white" alt="Perl bindings"></a>
</p>

![HQTUI dashboard](./assets/screens/dashboard.png)

<p align="center"><em>Every screenshot on this page is a real frame from <code>hqtui-demo</code>, captured at 2x.</em></p>

Run it yourself on whichever runtime you already have:

```bash
bunx @profullstack/hqtui-demo                    # Bun
npx  @profullstack/hqtui-demo                    # Node 22.6+
deno run -A npm:@profullstack/hqtui-demo         # Deno 2
```

The same ten-screen demo runs natively in eight other languages, one command
each and no checkout: see [See it running](#see-it-running).

Add `--sim` to any of them for a deterministic simulation instead of your real machine.

---

## Why

Terminal apps do not have to look like 1990s ncurses software. HQTUI owns the terminal
directly — ANSI/VT sequences, a typed-array framebuffer, differential rendering, Braille
graphics and truecolor — so a dashboard can look and feel like a modern desktop app
while starting instantly and running fine over SSH.

No ncurses. No browser DOM. No React. No native addon. No network access. Ever.

## Install

The `hqtui` CLI (widget showcase, `hqtui doctor`, the emoji font installer) in
one line. It installs into `~/.local`, never asks for sudo, and fetches a private
Node if this machine has no Node 22+:

```sh
curl -fsSL https://hqtui.com/install.sh | sh
```

Run it again to update; remove with `sh ~/.local/share/hqtui/uninstall.sh`.

To build an app, add the library to your project:

```bash
bun  add @profullstack/hqtui        # Bun is the default runtime
npm  add @profullstack/hqtui        # Node 22.6+ works too
deno add npm:@profullstack/hqtui    # Deno 2
```

The API below is the TypeScript reference implementation. Rust, Go, Python, Zig,
C++, Ruby, PHP, Perl and Nim each have their own idiomatic API over the same
rendering model: see [Other languages](#other-languages).

## Hello, terminal

```ts
import { createApp } from "@profullstack/hqtui";

const app = await createApp();

app.render(({ ui }) => {
  ui.panel({ title: "Hello" }, (panel) => {
    panel.text("Hello, terminal.");
  });
});

await app.start();
```

That is the whole API surface you need to start. `createApp()` already gives you a dark
theme, truecolor with automatic 256/16-colour fallback, mouse tracking, the alternate
screen, resize handling, 30fps adaptive rendering (15 over SSH), and a terminal that is
restored no matter how the process dies — Ctrl+C, SIGTERM, or an uncaught exception.

## A real dashboard

```ts
import { createApp } from "@profullstack/hqtui";

const app = await createApp({ fps: 30 });

app.render(({ ui, theme }) => {
  ui.grid({ columns: ["2fr", "1fr"], rows: [14, "1fr"], gap: 1 }, (grid) => {
    grid.panel({ title: "CPU" }, (p) => {
      p.graph({ values: cpuHistory, min: 0, max: 100, fill: true });
      p.meters(cores.map((value, i) => ({ label: `P${i}`, value })), { columns: 2 });
    });

    grid.panel({ title: "Memory" }, (p) => {
      p.meter({ label: "Used", value: 0.42, text: "6.7 GiB" });
      p.keyValues([{ label: "Cached", value: "4.0 GiB" }]);
    });

    grid.panel({ title: "Processes", colSpan: 2 }, (p) => {
      p.table({
        rows: processes,
        columns: [
          { key: "pid", title: "PID", width: 7, align: "right" },
          { key: "name", title: "Name" },
          { key: "cpu", title: "CPU%", width: 6, align: "right" },
        ],
      });
    });
  });
});

await app.start();
```

## Copy summaries as Markdown

Enable copy icons for summary panes throughout an app:

```ts
const app = await createApp({
  copyMarkdown: true,
  markdownContext: () => `Host: ${hostname}\nReporting period: ${period}`,
});

app.render(({ ui }) => {
  ui.panel({ title: "Status" }, (p) => {
    p.keyValues([{ label: "Connection", value: "Ready" }]);
  });
  ui.copyButton({ markdown: () => "## Status\n\nReady\n", width: 6 });
});
```

Click **⧉ MD**, or Tab / Shift+Tab to focus a control and Enter / Space to copy.
Other navigation keys return focus to the app. ASCII terminals display `C MD`;
narrow panes show only the icon. A short notice confirms the clipboard request.

Automatic exports include the pane title, subtitle, context, text, labeled values,
meters, progress, and graph summaries (latest/min/max/sample count). Values are
captured before wrapping and clipping. Tables, lists, logs, trees, input fields,
and raw drawing callbacks are excluded. Panels containing only data rows have no
copy icon. Layout branches that the app does not build cannot be exported.

Set `copyMarkdown: true` on one panel or modal to enable it individually,
`copyMarkdown: false` to exclude it (including from parent exports), or provide
a Markdown string/callback for a custom summary. `ui.copyButton()` places the
same control in a status strip or custom layout. Custom Markdown is copied as
provided; `markdownText(value)` escapes plain values for interpolation.

The default clipboard writer uses OSC 52 through the terminal, including over
SSH, and wraps the sequence for tmux. Terminal clipboard support must be enabled;
“Markdown copy sent” confirms delivery of the request, since terminals do not
acknowledge clipboard writes. Oversized exports fail explicitly instead of being
truncated. Supply `clipboard: (text) => ...` on `createApp()` to use another writer.
No shell command is run. `renderToScreen()` records copies in `screen.copied` for
interaction tests without changing the clipboard.

## See it running

Ten screens. Real metrics on Linux, macOS and Windows, with no native dependencies.

From npm, on any JavaScript runtime you already have:

```bash
bunx @profullstack/hqtui-demo                    # Bun
npx  @profullstack/hqtui-demo                    # Node 22.6+
deno run -A npm:@profullstack/hqtui-demo         # Deno 2
```

Every language runs that same demo through one launcher. It fetches current
`main` into a private cache, prints the exact commit it built, and leaves your
checkout alone. It is a shell script from the internet, so
[read it first](https://hqtui.com/demo.sh):

```bash
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system typescript
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system rust
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system go
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system python
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system zig
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system cpp
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system ruby
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system php
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system perl
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system nim
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system tavi
```

`--system` uses the toolchain you already have installed. Swap it for `--mise`
and the launcher supplies a pinned one instead, so nothing but `mise` has to be
on the box. Demo arguments pass straight through: `--sim` for a deterministic
simulation, `--snapshot` for headless text where there is no TTY, and
`--screen traffic` to open on one tab.

From a checkout, `mise run demo:<language>` is the same thing, and
`mise run demo-local:<language>` runs your local edits without updating first.
Or run the examples directly:

```bash
bun apps/demo/src/main.ts                            # TypeScript
cd ports/rust   && cargo run --example dashboard     # Rust
cd ports/go     && go run ./examples/dashboard       # Go
cd ports/python && python examples/dashboard.py      # Python
cd ports/zig    && zig build run-dashboard           # Zig
```

C++, Ruby, PHP and Perl build a native library first; their READMEs have the
CMake invocation. Nim compiles the engine into the program itself:
`nim c -r ports/nim/examples/dashboard.nim`.

### Traffic — every protocol in and out of the host

![Traffic screen](https://raw.githubusercontent.com/profullstack/hqtui/main/assets/screens/traffic.png)

Live sockets grouped by protocol, TCP/UDP/ICMP counters with retransmit rate, HTTP
request tracking parsed from nginx/apache access logs (req/s, status mix, top paths,
WebSocket upgrades), and sshd authentication events from the journal.

### Network — interfaces, connections, listening ports

![Network screen](https://raw.githubusercontent.com/profullstack/hqtui/main/assets/screens/network.png)

### Sessions — who is on the box, and who tried

![Sessions screen](https://raw.githubusercontent.com/profullstack/hqtui/main/assets/screens/sessions.png)

Active sessions from `who`, login history from wtmp, failed attempts from btmp, and a
process state breakdown.

### Services — units, containers, kernel, filesystems

![Services screen](https://raw.githubusercontent.com/profullstack/hqtui/main/assets/screens/services.png)

systemd units with failures first, docker containers, kernel counters (context
switches, interrupts, forks, entropy, open file descriptors) and filesystems with
inode usage.

### Components — every widget in the library

![Components screen](https://raw.githubusercontent.com/profullstack/hqtui/main/assets/screens/components.png)

### Themes

![Themes screen](https://raw.githubusercontent.com/profullstack/hqtui/main/assets/screens/themes.png)

Nothing above needs root. Running with `sudo` additionally unlocks socket process
names, failed logins, HTTP access logs, per-process I/O and the full journal — the
demo tells you which of those it could not read.

## Icons and emoji, built in

370 icons and 3,963 emoji ship with HQTUI and are on by default. Each draws the
best thing your terminal can show: a Nerd Font glyph, a Unicode symbol, or plain
ASCII, so a status bar never turns into boxes over SSH.

### OpenIcon: 370 icons ([the spec](https://logicsrc.com/openicon))

| `icon()` | Nerd Font | Unicode | ASCII |
|---|---|---|---|
| `"mail"` | U+F01F0 | ✉ | `@` |
| `"phone"` | U+F0DF0 | ☎ | `tel` |
| `"link"` | U+F0339 | 🔗 | `~` |
| `"search"` | U+F0349 | 🔍 | `?` |
| `"settings"` | U+F0493 | ⚙ | `*` |
| `"terminal"` | U+F018D | ⌨ | `>_` |
| `"git-branch"` | U+F418 | ⎇ | `Y` |
| `"bell"` | U+F009C | 🔔 | `(!)` |
| `"github"` | U+F02A4 | 🐙 | `gh` |

Every icon also comes as an SVG in two styles, Simple (line) and HQ (full
colour). The HQ set:

<p align="center">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/mail.webp" alt="mail" title="mail" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/phone.webp" alt="phone" title="phone" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/link.webp" alt="link" title="link" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/search.webp" alt="search" title="search" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/settings.webp" alt="settings" title="settings" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/terminal.webp" alt="terminal" title="terminal" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/git-branch.webp" alt="git-branch" title="git-branch" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/bell.webp" alt="bell" title="bell" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/calendar.webp" alt="calendar" title="calendar" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/lock.webp" alt="lock" title="lock" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/icon/hq/discord.svg" alt="discord" title="discord" width="40" height="40">
</p>

### OpenEmoji: 3,963 emoji ([the spec](https://logicsrc.com/openemoji))

<p align="center">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f600.webp" alt="😀" title="grinning face" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f602.webp" alt="😂" title="face with tears of joy" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f60d.webp" alt="😍" title="smiling face with heart-eyes" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f914.webp" alt="🤔" title="thinking face" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f525.webp" alt="🔥" title="fire" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/2764-fe0f.webp" alt="❤️" title="red heart" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f44d.webp" alt="👍" title="thumbs up" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f680.webp" alt="🚀" title="rocket" width="40" height="40">
  <br>
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f4a1.webp" alt="💡" title="light bulb" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f389.webp" alt="🎉" title="party popper" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f4af.webp" alt="💯" title="hundred points" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f440.webp" alt="👀" title="eyes" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/2705.webp" alt="✅" title="check mark button" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/26a0-fe0f.webp" alt="⚠️" title="warning" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f431.webp" alt="🐱" title="cat face" width="40" height="40">
  <img src="https://raw.githubusercontent.com/profullstack/hqtui/main/apps/web/public/open/emoji/1f1ef-1f1f5.webp" alt="🇯🇵" title="flag: Japan" width="40" height="40">
</p>

| `emoji()` | emoji mode | text mode |
|---|---|---|
| `"fire"` | 🔥 | `[fire]` |
| `"smile"` | 😄 | `:D` |
| `"heart"` | ❤️ | `<3` |
| `"+1"` | 👍 | `+1` |

Put the OpenEmoji artwork in the terminal itself: install the colour font and
point fontconfig, Kitty or WezTerm at it. Kitty, Ghostty, iTerm2 and WezTerm can
also draw the high-resolution PNGs inline.

```sh
bunx @profullstack/hqtui fonts install
```

### One import

```ts
import { icon, emoji, emojify } from "@profullstack/hqtui";

icon("mail");      // the Nerd Font glyph, "✉" in Unicode, "@" in ASCII
icon("github");    // brands too: Nerd glyph, "🐙", "gh"

emoji("rocket");   // "🚀", or "[rocket]" where emoji cannot render
emoji("+1");       // aliases and shortcodes: "👍"
emojify("ship it :oe_rocket: :fire:");
```

Both sets follow open specifications on LogicSRC, so a set someone else draws
works with the same calls. The same functions exist in the Go, Python and Rust
ports. Modes, environment variables and the font installer are covered in the
[package README](packages/hqtui/README.md#icons).

- [All 370 icons](https://logicsrc.com/openicon#gallery): search, filter, Simple and HQ, Nerd/Unicode/ASCII views
- [All 3,963 emoji](https://logicsrc.com/openemoji/catalog): search, skin tones, and install packs for 22 networks
- The sets: [profullstack/openicon](https://github.com/profullstack/openicon), [profullstack/openemoji](https://github.com/profullstack/openemoji)

## What is in the box

| | |
|---|---|
| **Layout** | rows, columns, grid with spans, `"40%"`, `"2fr"`, `auto`, min/max, padding, gaps, clipping, responsive breakpoints |
| **Widgets** | panel, table, tree, list, log viewer, key/values, meter, gauge, donut, progress, sparkline, line/area/multi-series graph, histogram, heat bar, tabs, status bar, button, checkbox, toggle, radio, select, text input, modal, command palette, context menu, tooltip, badge, spinner, divider |
| **Graphics** | Braille canvas (2×4 pixels per cell), block/half-block/quadrant/ASCII modes, gradients, software alpha blending |
| **Color** | 24-bit truecolor, automatic 256 and 16-colour quantization, `NO_COLOR`, monochrome and high-contrast modes |
| **Icons and emoji** | 370 OpenIcon icons (`icon()`: Nerd Font, Unicode or ASCII) and 3,963 OpenEmoji emoji (`emoji()`, `emojify()`, `emojiSearch()`), on by default |
| **Themes** | dark (default), dracula, nord, tokyo night, gruvbox, matrix, monochrome, high contrast, light — plus `defineTheme()` |
| **Input** | normalized keys with modifiers, SGR mouse (click, double-click, drag, scroll, move) delivered per widget — rows, status bar keys, dialog buttons and panels all take a click — bracketed paste, focus events, Tab focus traversal |
| **Testing** | headless renderer: `renderToText`, `renderToScreen`, `renderToAnsi`, `renderToHtml` — no TTY required |

## Testing your TUI

Terminal apps are usually untestable. Here they are not:

```ts
import { renderToScreen } from "@profullstack/hqtui";

const screen = renderToScreen(({ ui }) => ui.panel({ title: "CPU" }, (p) => p.text("72%")), {
  width: 40,
  height: 6,
});

expect(screen.contains("72%")).toBe(true);
expect(screen.cell(2, 0).fg).toBe(theme.title);
```

## Performance

The screen is one grid of cells in four typed arrays — no object is allocated per cell.
Each frame is diffed against the previous one and only the changed runs are written,
with a model of the terminal's pen so no redundant escape sequence is emitted.

Changing `CPU 72%` to `CPU 73%` writes a single character, not a screen.

```bash
bun run bench
```

```text
160x50 (8,000 cells) · bun 1.4 · linux x64
renderer.frame.unchanged     0.068ms     no output written
renderer.frame.1pct          0.140ms     627 bytes/frame
renderer.frame.10pct         0.291ms     2,639 bytes/frame
renderer.frame.100pct        1.409ms     8,341 bytes/frame
widgets.dashboard            0.425ms     6 panels, layout + widgets + diff
```

## Repository

```
packages/hqtui   the library
apps/demo        the reference dashboard (real + simulated data)
apps/web         hqtui.com
examples/        small, focused programs
ports/           Rust, Go, Python, Zig, C, C++ and the Ruby/PHP/Perl/Nim bindings
docs/            the original PRD
```

## Other languages

hqtui is not a TypeScript library that grew wrappers. Nine languages run the
same ten screens, and they stay honest against each other through a shared
corpus of golden fixtures — thirteen groups, roughly nine thousand reference
cells. The same widget arguments must produce the same cells, the same colors
and the same escape bytes, byte for byte.

| Language | What it is | Runtime deps | Docs |
|---|---|---|---|
| TypeScript | the reference implementation | none | [packages/hqtui](packages/hqtui/) |
| [Rust](ports/rust/) | native port | standard library only | [README](ports/rust/README.md) |
| [Go](ports/go/) | native port | standard library only | [README](ports/go/README.md) |
| [Python](ports/python/) | native port | standard library only | [README](ports/python/README.md) |
| [Zig](ports/zig/) | native port | standard library only | [README](ports/zig/README.md) |
| [Tavi](ports/tavi/) | native dashboard panel with compiled formulas and HQTUI widgets | CMake and C/C++ | [README](ports/tavi/README.md) |
| [C++](ports/cpp/) | native demo on the C core; library API experimental | none | [README](ports/cpp/README.md) |
| [Ruby](ports/bindings/) | binding over the shared C ABI | the native engine | [README](ports/bindings/README.md) |
| [PHP](ports/bindings/) | binding over the shared C ABI | the native engine | [README](ports/bindings/README.md) |
| [Nim](ports/nim/) | binding over the shared C ABI, engine compiled in; `nimble install https://github.com/profullstack/hqtui?subdir=ports/nim` | none (vendored engine) | [README](ports/nim/README.md) |
| [Perl](ports/bindings/) | binding over the shared C ABI | the native engine | [README](ports/bindings/README.md) |

The four native ports are ports, not bindings: no Node is in the picture at
runtime or at build time, and each is idiomatic in its own language rather than
a transliteration. The C11 core in [ports/c](ports/c/) is still in development
and has no demo of its own yet.

[ports/README.md](ports/README.md) has the details, and
[ports/TARGETS.md](ports/TARGETS.md) is the scored list of which language is
next.

## Discussions

Questions, showcases and bug reports have a home at
**[bbs.hqtui.com](https://bbs.hqtui.com/)** — a board running
[tsbb](https://github.com/profullstack/tsbb), themed to match this project. It
serves no client-side JavaScript, and `tsbb-tui` reads and posts to it from a
terminal, which felt like the right place for a terminal UI library to hold its
conversations.

## Runtimes

For the TypeScript implementation, Bun is the default. Node 22.6+ runs everything unchanged (it strips TypeScript natively).
Deno 2 runs the library and the demo through its npm compatibility layer (`deno run -A`);
it is exercised by hand rather than in CI. Tested on Linux, macOS and Windows Terminal; degrades
gracefully on limited terminals (no mouse, quantized color, ASCII instead of Braille).

## License

MIT.
