import Link from "next/link";
import { Code } from "@/components/site/code";
import { CommandBlock } from "@/components/site/command";
import { SiteFooter, SiteNav } from "@/components/site/nav";
import { Terminal } from "@/components/site/terminal";

import { recordView } from "@/lib/db";
import { Separator } from "@/components/ui/separator";
import { CLONE, LANGUAGES, PORTS } from "@/lib/languages";

export const dynamic = "force-dynamic";

export const metadata = { title: "Docs" };
const TYPESCRIPT = LANGUAGES.find(({ id }) => id === "typescript")!;

const SECTIONS = [
  { id: "languages", label: "Choose a language" },
  ...PORTS.map(({ id, name }) => ({ id, label: `${name} demos` })),
  { id: "install", label: "Install" },
  { id: "first-app", label: "Your first app" },
  { id: "layout", label: "Layout" },
  { id: "widgets", label: "Widgets" },
  { id: "graphics", label: "Graphics" },
  { id: "themes", label: "Themes" },
  { id: "icons", label: "Icons" },
  { id: "emoji", label: "Emoji" },
  { id: "input", label: "Input" },
  { id: "testing", label: "Testing" },
  { id: "prompts", label: "Prompts" },
  { id: "agents", label: "Agents" },
  { id: "escape-hatches", label: "Escape hatches" },
  { id: "performance", label: "Performance" },
  { id: "compatibility", label: "Compatibility" },
];

function H2({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="scroll-mt-20 pt-10 text-2xl font-bold tracking-tight">
      {children}
    </h2>
  );
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 leading-relaxed text-white/60">{children}</p>;
}

export default async function Docs() {
  await recordView("/docs");
  return (
    <div className="min-h-screen bg-background text-foreground">
      <SiteNav />
      <div className="mx-auto flex max-w-7xl gap-10 px-4 py-12 sm:px-6">
        <aside className="sticky top-20 hidden h-fit w-52 shrink-0 lg:block">
          <p className="mb-3 font-mono text-xs uppercase tracking-wide text-white/50">On this page</p>
          <nav className="space-y-1.5 text-sm">
            {SECTIONS.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                className="block text-white/50 transition-colors hover:text-white"
              >
                {section.label}
              </a>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 flex-1">
          <h1 className="text-4xl font-bold tracking-tight">Documentation</h1>
          <P>
            HQTUI builds terminal applications in TypeScript, Rust, Go, Python and Zig,
            with C++ and Tavi dashboards over the shared native rendering core.
            The C++ library API remains experimental.
            Ruby, PHP, Perl and Nim now have experimental bindings to the same native engine.
          </P>

          <H2 id="languages">Choose a language</H2>
          <div className="mt-4 flex flex-wrap gap-3">
            {LANGUAGES.map((language) => (
              <Link key={language.id} href={language.href} className="rounded-lg border border-white/15 px-4 py-2 text-[#5fff87] hover:bg-white/5">{language.name}</Link>
            ))}
          </div>
          <P>
            Rust, Go, Python, Zig, C++ and Tavi demos need no JavaScript runtime.
            Both the vanilla and mise commands below fetch latest main before running.
            They work from any directory and never switch branches, reset, or pull in your checkout.
            The dashboard commands launch interactive demos. Live metrics in the native demos
            currently require Linux; use --sim for generated sample data on other platforms.
            The native demos and bindings use the TypeScript reference layouts,
            including its responsive dashboard, detailed telemetry tabs and widget showcases.
            The Tavi demo replaces the CPU panel with its own metrics and has a separate snapshot test. Live-data availability still depends on the host
            and permissions; full cross-platform collection and interaction parity is not claimed.
            Use 1–9 / 0 or Tab to change screens and q to quit.
            Headless screenshots work without a TTY. Zig requires version 0.16.
          </P>
          <P>
            C++ and Tavi require a C++17 compiler (GCC or Clang) and CMake 3.20+.
            Their mise commands supply pinned CMake. You still need your platform&apos;s
            C/C++ build tools. The interactive C++ terminal supports Linux/macOS;
            live collection and exact 120-frame parity are currently tested on Linux.
            The C-only demo and languages beyond those listed here are not ready yet.
          </P>
          <P>
            Ruby, PHP, Perl and Nim are bindings, not independent renderer ports. Their widget
            APIs submit batched scene updates; the shared ten-screen demo, collectors and
            terminal loop execute inside the calling runtime. They need GCC/Clang, and Ruby,
            PHP and Perl also need CMake.
            Ruby needs Fiddle; Perl needs FFI::Platypus (the launcher installs it into its
            private cache using cpanm if missing). PHP uses a small native adapter built
            with matching php-config/development headers, or FFI when available.
            Nim compiles the engine into the program from source and needs Nim 2.2.4 or newer.
            Mise supplies pinned Ruby/Perl/Nim, prebuilt PHP via its Conda backend, and CMake.
            No system packages or global gems/CPAN modules are installed by the launcher.
          </P>
          <P>
            Linux sensor panels now collect available hwmon temperatures, fans, voltage,
            current and power, plus CPU clocks (including the /proc/cpuinfo fallback for VMs),
            battery and NVIDIA readings. Traffic and Sessions read socket breakdowns,
            login/failed-login history, SSH events and readable HTTP access logs.
            Protocol/direction labels are port-based estimates; HTTP request rates are estimated
            from log growth. No active sessions or unreadable logs can legitimately leave a
            panel empty. These demos do not request elevated privileges or invent real-mode data.
          </P>
          <P>
            Vanilla commands require Git, curl and the language&apos;s installed toolchain
            (Bun for TypeScript), at least as new as the version that revision pins; the launcher
            compares the two before building and names both if yours is older. The <a href="https://mise.jdx.dev/" className="text-[#5fff87] underline underline-offset-4">mise</a>
            alternatives install/use the selected pinned runtime and required build tools without loading project
            hooks. The launcher prints the full Git revision, reuses completed builds for that
            revision, and fails rather than silently launching stale code if fetching fails.
            First builds take longer. Append --sim or --snapshot directly; no extra Cargo/Zig separator is needed.
          </P>
          <P>
            These commands execute our <a href="/demo.sh" className="text-[#5fff87] underline underline-offset-4">launcher script</a>;
            review it first if needed. Sources/builds live under $XDG_CACHE_HOME/hqtui-demo
            (or ~/.cache/hqtui-demo), not your project. Native interactive runs need Linux/macOS terminals.
          </P>
          <div className="mt-6 grid gap-6 xl:grid-cols-2">
            {PORTS.map((port) => (
              <section key={port.id} id={port.id} className="min-w-0 scroll-mt-20">
                <h3 className="text-xl font-bold">{port.name}</h3>
                <p className="mt-2 text-sm text-white/60">{port.description}</p>
                {port.id === "tavi" && (
                  <>
                    <p className="mt-3 text-sm text-white/70">
                      Edit <a className="text-[#5fff87] underline" href="https://github.com/profullstack/hqtui/blob/main/ports/tavi/examples/dashboard.tavi">dashboard.tavi</a> to
                      choose the formulas and labels. HQTUI samples the system and draws each frame.
                      Run the demo with CMake 3.20+ and a C/C++ compiler. Install Tavi 0.2.8 or later to edit and rebuild it.
                    </p>
                    <pre className="mt-3 overflow-x-auto rounded-lg bg-black/40 p-3 text-sm text-[#5fff87]"><code>{`import { cpuPercent, meter } from "hqtui"

print("CPU", meter(cpuPercent(), 100))`}</code></pre>
                    <a href="https://tavi.pit.world/lib#hqtui" className="mt-3 inline-block text-sm text-[#5fff87] underline">Tavi module and examples</a>
                  </>
                )}
                {port.install && (
                  <>
                    <p className="mt-3 text-sm text-white/60">Install the library</p>
                    <CommandBlock className="mt-2" command={port.install} label={`${port.name} install`} />
                  </>
                )}
                <p className="mt-3 text-sm text-white/60">Interactive dashboard</p>
                <CommandBlock className="mt-2" command={port.interactiveDemo} label={`${port.name} demo`} />
                <p className="mt-4 text-sm text-white/60">With mise</p>
                <CommandBlock className="mt-2" command={port.miseDemo} label={`${port.name} · mise`} />
                <p className="mt-4 text-sm text-white/60">Headless screenshot · no terminal required</p>
                <CommandBlock className="mt-2" command={port.snapshotDemo!} label={`${port.name} screenshot`} />
                <a href={`https://github.com/profullstack/hqtui/tree/main/ports/${port.id}`} className="mt-3 inline-block text-sm text-[#5fff87] underline underline-offset-4">{port.name} API, examples and setup</a>
              </section>
            ))}
          </div>
          <P>For development only, you can still clone the monorepo and use its local commands; those do not auto-update:</P>
          <CommandBlock className="mt-4" command={CLONE} label="Developer checkout (optional)" />
          <P>In an updated checkout, mise run demo:cpp updates before running (likewise demo:rust, demo:go, demo:python, demo:zig and demo:typescript). Use demo-local:cpp and the other demo-local tasks to work on your local edits without updating.</P>
          <P>
            <Link href="/blog/native-rust-go-python-zig" className="text-[#5fff87] underline underline-offset-4">Read how the ports share a conformance corpus</Link>.
            The API guide below describes the TypeScript reference implementation.
          </P>

          <H2 id="install">Install TypeScript</H2>
          <P>Try the full ten-screen demo with simulated data, without creating an app:</P>
          <CommandBlock className="mt-3" command={TYPESCRIPT.interactiveDemo} label="TypeScript demo" />
          <CommandBlock className="mt-3" command={TYPESCRIPT.miseDemo} label="TypeScript · mise" />
          <P>Omit <code>--sim</code> to use real system metrics. To build your own app, install the library:</P>
          <Code className="mt-4" code={`bun add @profullstack/hqtui   # Bun is the default runtime
npm  add @profullstack/hqtui   # Node 22.6+ works unchanged`} />
          <P>
            There is also a CLI: <code className="font-mono text-white/80">hqtui doctor</code>{" "}
            reports what your terminal actually supports, and{" "}
            <code className="font-mono text-white/80">hqtui</code> opens a built-in showcase.
            Install it in one line (into ~/.local, no sudo; fetches a private Node if you have no Node 22+):
          </P>
          <CommandBlock className="mt-3" command="curl -fsSL https://hqtui.com/install.sh | sh" label="CLI install" />

          <H2 id="first-app">Your first app</H2>
          <P>
            Everything has a default. <code className="font-mono text-white/80">createApp()</code>{" "}
            sets up the dark theme, truecolor with automatic 256/16-colour fallback, mouse
            tracking, the alternate screen, resize handling and adaptive frame pacing — and it
            restores your terminal on Ctrl+C, SIGTERM, or an uncaught exception.
          </P>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Code
              filename="hello.ts"
              code={`import { createApp } from "@profullstack/hqtui";

const app = await createApp();

app.render(({ ui }) => {
  ui.panel({ title: "Hello" }, (panel) => {
    panel.text("Hello, terminal.");
    panel.label("Press q to quit.");
  });
});

await app.start();`}
            />
            <Terminal shot="hello" bare alt="A hello world panel rendered by HQTUI" />
          </div>
          <P>
            The render callback runs on every frame. Keep it pure: read your state, describe the
            screen, and let the renderer work out what actually changed. Call{" "}
            <code className="font-mono text-white/80">app.invalidate()</code> when your data
            changes and the scheduler coalesces repeated calls into one frame.
          </P>

          <H2 id="layout">Layout</H2>
          <P>
            Containers collect their children first and solve the layout once, which is why{" "}
            <code className="font-mono text-white/80">&quot;1fr&quot;</code> works without a
            retained tree. Sizes may be a number of cells, a percentage, a fraction,{" "}
            <code className="font-mono text-white/80">auto</code>, or{" "}
            <code className="font-mono text-white/80">fill</code>, each with optional{" "}
            <code className="font-mono text-white/80">min</code> and{" "}
            <code className="font-mono text-white/80">max</code>.
          </P>
          <Code
            className="mt-4"
            code={`ui.grid({ columns: ["2fr", "1fr"], rows: [14, "1fr"], gap: 1 }, (grid) => {
  grid.panel({ title: "CPU" });
  grid.panel({ title: "Memory" });
  grid.panel({ title: "Processes", colSpan: 2 });
});

ui.row({ gap: 1 }, (row) => {
  row.panel({ width: 30 });          // fixed
  row.panel({ width: "40%" });       // percentage
  row.panel({ width: "2fr", min: 20 }); // fraction with a floor
});`}
          />
          <P>
            Adjacent panels each draw their own border by default. Turn on{" "}
            <code className="font-mono text-white/80">collapseBorders</code> and neighbours share
            one, the way CSS collapses table borders. It is a whole-screen setting because it
            changes the layout rather than only the glyphs: two panels overlap by the column their
            borders share, and the corners where they meet become junctions. It applies to panels
            only, so a table pressed against a panel edge keeps its own shape. Press{" "}
            <code className="font-mono text-white/80">c</code> in any demo to see it.
          </P>
          <Code
            className="mt-4"
            code={`const app = createApp({ collapseBorders: true });
app.setCollapseBorders(!app.collapseBorders);   // or toggle it while running

// ╭─ CPU ────────┬─ Memory ─────╮   instead of   ╭─ CPU ────────╮╭─ Memory ─────╮
// │ all █████ 62%│ used ██▏  31%│                │ all █████ 62%││ used ██▏  31%│
// ╰──────────────┴──────────────╯                ╰──────────────╯╰──────────────╯`}
          />
          <P>
            Responsive layouts pick a branch by the width actually available, so the same view
            works in a 60-column pane and a 240-column window.
          </P>
          <Code
            className="mt-4"
            code={`ui.responsive({
  150: (wide) => wide.row({ gap: 1 }, (r) => { /* four columns */ }),
  100: (medium) => medium.row({ gap: 1 }, (r) => { /* three columns */ }),
  0: (compact) => compact.column({}, (c) => { /* stacked */ }),
});`}
          />

          <H2 id="widgets">Widgets</H2>
          <P>
            Every widget is a method on the container, sized by the same layout engine and
            themed by the same tokens. Panels, tables, trees, log viewers, key/value lists,
            meters, gauges, donuts, progress bars, sparklines, line and area graphs,
            histograms, heat bars, tabs, status bars, buttons, checkboxes, toggles, radios,
            selects, text inputs, modals, command palettes, tooltips, badges and dividers.
          </P>
          <Terminal className="mt-5" shot="components" title="widgets" alt="The HQTUI widget catalogue" />
          <Code
            className="mt-4"
            code={`p.table({
  rows: processes,
  selected: 3,
  offset,
  scrollbar: true,
  zebra: true,
  columns: [
    { key: "pid", title: "PID", width: 7, align: "right" },
    { key: "name", title: "Name", color: theme.primary },
    { key: "cpu", title: "CPU%", width: 6, align: "right",
      color: (row) => heatColor(theme, row.cpu / 100) },
  ],
});`}
          />

          <H2 id="graphics">Graphics</H2>
          <P>
            Unicode Braille gives every cell a 2×4 pixel matrix, so a 40×10 panel plots at
            80×40 resolution. When the terminal cannot render Braille, the same call degrades
            to block elements and then to ASCII.
          </P>
          <Code
            className="mt-4"
            code={`p.graph({ values: cpu, min: 0, max: 100, fill: true });        // braille
p.graph({ values: cpu, mode: "block", colors: theme.heat });   // block elements
p.graph({ values: cpu, mode: "ascii" });                       // last resort

p.multiGraph([
  { values: read,  color: theme.success, label: "read" },
  { values: write, color: theme.secondary, label: "write" },
], { legend: true, axis: true });`}
          />
          <P>
            Graphs scale to the window that is actually drawn, not the whole history buffer, so
            an old spike never flattens the live line.
          </P>

          <H2 id="themes">Themes</H2>
          <P>
            Nine themes ship in the box and the dark one is the default. A theme is a flat set
            of tokens; override any of them with{" "}
            <code className="font-mono text-white/80">defineTheme()</code>.
          </P>
          <Code
            className="mt-4"
            code={`import { createApp, themes, defineTheme, hex } from "@profullstack/hqtui";

const brand = defineTheme({
  name: "brand",
  primary: hex("#7c5cff"),
  success: hex("#22d3a5"),
  graph: [hex("#7c5cff"), hex("#22d3a5"), hex("#ffb020")],
});

const app = await createApp({ theme: brand });
app.setTheme(themes.nord); // switch at runtime`}
          />

          <H2 id="icons">Icons</H2>
          <P>
            The <a className="underline" href="https://logicsrc.com/openicon">OpenIcon</a> pack is built in and
            on by default: 370 icons, from <code className="font-mono text-white/80">mail</code> and{" "}
            <code className="font-mono text-white/80">git-branch</code> to{" "}
            <code className="font-mono text-white/80">github</code> and{" "}
            <code className="font-mono text-white/80">bluesky</code>. Each has three glyphs, and{" "}
            <code className="font-mono text-white/80">icon()</code> returns the best one this terminal can draw: a
            Nerd Font glyph, a Unicode symbol, or ASCII. Aliases work too, so{" "}
            <code className="font-mono text-white/80">icon(&quot;email&quot;)</code> is{" "}
            <code className="font-mono text-white/80">icon(&quot;mail&quot;)</code>.
          </P>
          <Code
            className="mt-4"
            code={`import { icon, setIconMode } from "@profullstack/hqtui";

ui.text(\`\${icon("mail")} Inbox  \${icon("git-branch")} main\`);
// 󰇰 Inbox   main   with a Nerd Font
// ✉ Inbox  ⎇ main    in a UTF-8 terminal
// @ Inbox  Y main    anywhere else

icon("github", { mode: "ascii" });  // "gh", for this call only
setIconMode("nerd");                 // for the whole app`}
          />
          <P>
            A Nerd Font cannot be detected from inside a terminal, so it is never assumed. Set{" "}
            <code className="font-mono text-white/80">NERD_FONT=1</code>, or{" "}
            <code className="font-mono text-white/80">OPENICON_GLYPHS=nerd|unicode|ascii</code>, or call{" "}
            <code className="font-mono text-white/80">setIconMode()</code>. Otherwise you get Unicode where the
            terminal draws it and ASCII where it does not. An icon Nerd Fonts has no glyph for falls back to Unicode,
            and an unknown name draws nothing. Swap in another OpenIcon set with{" "}
            <code className="font-mono text-white/80">useIconPack(iconPackFrom(json))</code>. The Rust, Go and Python
            ports carry the same table: <code className="font-mono text-white/80">icon(&quot;mail&quot;)</code>,{" "}
            <code className="font-mono text-white/80">hqtui.Icon(&quot;mail&quot;)</code>,{" "}
            <code className="font-mono text-white/80">hqtui.icon(&quot;mail&quot;)</code>.
          </P>

          <H2 id="emoji">Emoji</H2>
          <P>
            The <a className="underline" href="https://logicsrc.com/openemoji">OpenEmoji</a> pack is built in and
            on by default: every standard emoji, 3,963 in Emoji 18.0, with its CLDR name, an{" "}
            <code className="font-mono text-white/80">oe_</code> shortcode and search keywords.{" "}
            <code className="font-mono text-white/80">emoji()</code> is the emoji where the terminal draws emoji and readable text where it
            cannot: an emoticon where one fits, the name in brackets elsewhere.
          </P>
          <Code
            className="mt-4"
            code={`import { emoji, emojify, emojiSearch, setEmojiMode } from "@profullstack/hqtui";

ui.text(\`\${emoji("rocket")} shipped\`);   // 🚀 shipped     [rocket] shipped as text
ui.text(emojify("deploy :tada: :+1:"));   // deploy 🎉 👍    deploy [party popper] +1
emoji("thumbs_up_t3");                     // 👍🏽  skin tones are _t1 … _t5
emojiSearch("lol")[0].char;                // 😂  CLDR keywords
setEmojiMode("text");                      // or HQTUI_EMOJI=emoji|text`}
          />
          <P>
            A name can be the shortcode (<code className="font-mono text-white/80">fire</code>, <code className="font-mono text-white/80">oe_fire</code>,{" "}
            <code className="font-mono text-white/80">:fire:</code>), the CLDR name, a common alias (<code className="font-mono text-white/80">thumbsup</code>,{" "}
            <code className="font-mono text-white/80">+1</code>) or the emoji itself. <code className="font-mono text-white/80">stringWidth</code> counts every emoji as two
            columns, skin tones, flags, keycaps and ZWJ sequences included, so tables and borders stay aligned in
            every port.
          </P>
          <P>
            <strong>Our artwork in your terminal.</strong> A TUI cannot pick the terminal&apos;s font, so{" "}
            <code className="font-mono text-white/80">hqtui fonts install</code> installs the OpenEmoji colour font and makes it the emoji
            fallback: fontconfig on Linux (Alacritty, foot, GNOME Terminal and Konsole follow it; Kitty and WezTerm
            get a one-line snippet) and <code className="font-mono text-white/80">~/Library/Fonts</code> on macOS, where Kitty, WezTerm and iTerm2
            can use it and Terminal.app cannot. <code className="font-mono text-white/80">hqtui fonts status</code> checks it;{" "}
            <code className="font-mono text-white/80">hqtui fonts remove</code> undoes it. Nothing is installed except by that command.
          </P>
          <P>
            <strong>Inline artwork.</strong> With <code className="font-mono text-white/80">HQTUI_EMOJI_ART=1</code>,{" "}
            <code className="font-mono text-white/80">await emojiImage(&quot;rocket&quot;)</code> draws the OpenEmoji PNG two cells wide in
            Kitty and Ghostty (Kitty graphics) and iTerm2 and WezTerm (inline images), picking 128, 256 or 512 px
            at twice the cell height, and falls back to the character everywhere else. In a browser terminal, load{" "}
            <code className="font-mono text-white/80">openemoji.css</code> from the set and add <code className="font-mono text-white/80">OpenEmoji</code> to xterm.js&apos;s{" "}
            <code className="font-mono text-white/80">fontFamily</code>.
          </P>
          <P>
            <strong>HD images inside your app.</strong> <code className="font-mono text-white/80">createImageStore()</code> uploads each
            OpenEmoji or OpenIcon PNG once as a Kitty Unicode-placeholder image, and{" "}
            <code className="font-mono text-white/80">drawRichText()</code> / <code className="font-mono text-white/80">drawIcon()</code> draw
            them as ordinary cells, so redraws, scrolling and tmux keep them. WezTerm and iTerm2 get inline images drawn after
            each frame (<code className="font-mono text-white/80">images.attach(app)</code>). Over SSH or in tmux (with{" "}
            <code className="font-mono text-white/80">allow-passthrough on</code>) set{" "}
            <code className="font-mono text-white/80">HQTUI_IMAGES=1</code> (Kitty/Ghostty) or{" "}
            <code className="font-mono text-white/80">HQTUI_IMAGES=wezterm</code>. Everywhere else it draws the text.
          </P>

          <H2 id="input">Input</H2>
          <P>
            Keys arrive normalized — <code className="font-mono text-white/80">&quot;ctrl+c&quot;</code>,{" "}
            <code className="font-mono text-white/80">&quot;up&quot;</code>,{" "}
            <code className="font-mono text-white/80">&quot;f5&quot;</code>,{" "}
            <code className="font-mono text-white/80">&quot;shift+tab&quot;</code> — never as escape
            sequences. Mouse press, release, drag, move and scroll are decoded from SGR
            reporting, bracketed paste arrives as one event, and Tab traversal works without
            wiring anything up.
          </P>
          <Code
            className="mt-4"
            code={`app.on("key", (event) => {
  if (event.key === "ctrl+k") openPalette();
  if (event.name === "down") selected++;
});

app.on("mouse", (event) => {
  if (event.action === "scroll") offset += event.scroll;
});

// Or let the widgets answer: the row under a click, the key under a click,
// the button under a click. A double-click arrives as clicks: 2.
ui.table({ rows, onSelectRow: select, onActivateRow: open });
ui.statusBar({ items: [{ key: "F1", label: "Help", onPress: showHelp }] });
ui.modal({ title: "Delete?", onDismiss: close,
           buttons: [{ label: "Yes", onPress: confirm }] });

// Controls that take an action join the Tab order automatically.
p.button({ label: "Restart", onPress: () => restart() });`}
          />

          <H2 id="testing">Testing</H2>
          <P>
            The headless renderer draws into an in-memory framebuffer with no TTY, no PTY and no
            escape sequences, then gives you the text, the ANSI, the HTML, or the raw cell grid
            with per-cell colours and attributes.
          </P>
          <Code
            className="mt-4"
            filename="dashboard.test.ts"
            code={`import { renderToScreen, renderToText } from "@profullstack/hqtui";

const screen = renderToScreen(({ ui }) => dashboard(ui, state), {
  width: 120,
  height: 40,
});

expect(screen.contains("CPU")).toBe(true);
expect(screen.find("bun")).toEqual({ x: 10, y: 4 });
expect(screen.cell(0, 4).bg).toBe(theme.selection);
expect(renderToText(view, { width: 40, height: 10 })).toMatchSnapshot();`}
          />
          <P>
            <code className="font-mono text-white/80">renderToHtml()</code> emits the same
            frame as HTML instead of ANSI — the same renderer and the same output, which is what
            makes a rendered frame reviewable in a browser or a pull request.
          </P>

          <P>
            <code className="font-mono text-white/80">createTestApp()</code> runs the whole app, so a
            test can press keys, type, click and read the screen back.
          </P>
          <Code
            className="mt-4"
            filename="app.test.ts"
            code={`import { createTestApp } from "@profullstack/hqtui";

const app = createTestApp(view, { width: 40, height: 10 });
app.press("down", "enter");
app.type("hello");
app.clickText("Save");
expect(app.contains("Saved")).toBe(true);`}
          />

          <H2 id="prompts">Prompts</H2>
          <P>
            For a command-line tool that is not a whole app: questions below the cursor, each
            leaving one line behind. A cancelled question is <code className="font-mono text-white/80">null</code>.
          </P>
          <Code
            className="mt-4"
            filename="setup.ts"
            code={`import { confirm, select, spinner, text } from "@profullstack/hqtui/prompt";

const name = await text({ message: "Project name", placeholder: "my-app" });
if (name === null) process.exit(130); // Ctrl+C or Escape
const busy = spinner({ message: "Installing" });
await install();
busy.stop("Installed");`}
          />

          <H2 id="agents">Agents</H2>
          <P>
            Let an AI agent use your running app over MCP. It listens only on a socket that you
            alone can open, <code className="font-mono text-white/80">allow</code> can refuse any step, and
            password fields read as redacted.
          </P>
          <Code
            className="mt-4"
            filename="files.ts"
            code={`import { createApp } from "@profullstack/hqtui";
import { agentServer } from "@profullstack/hqtui/agent";

const agent = agentServer({ name: "files" });
if (await agent.serve()) process.exit(); // \`files mcp\`
const app = await createApp();
await agent.listen(app);
await app.start();

// Then: claude mcp add files -- files mcp`}
          />

          <H2 id="escape-hatches">Escape hatches</H2>
          <P>
            Nothing is off limits. Draw straight onto the surface you were given, or take a
            Braille canvas and blit it yourself.
          </P>
          <Code
            className="mt-4"
            code={`p.draw((surface) => {
  surface.text(0, 0, "raw access", { fg: theme.accent });
  surface.fillRect(0, 1, surface.width, 1, { bg: theme.selection });
});

p.canvas((canvas) => {
  canvas.circle(canvas.width / 2, canvas.height / 2, 12);
  canvas.line(0, 0, canvas.width, canvas.height);
});`}
          />

          <H2 id="performance">Performance</H2>
          <P>
            The screen is four typed arrays; nothing allocates per cell in a hot path. Frames are
            diffed and only changed runs are written, merged across short clean gaps because
            rewriting five cells costs less than the escape sequence to skip them. A terminal
            pen-state cache means no redundant SGR is ever emitted.
          </P>
          <Code
            className="mt-4"
            code={`# 160x50 (8,000 cells), bun 1.4, linux x64
renderer.frame.unchanged     0.068ms      no output
renderer.frame.1pct          0.140ms      627 bytes/frame
renderer.frame.10pct         0.291ms      2,639 bytes/frame
renderer.frame.100pct        1.409ms      8,341 bytes/frame
widgets.dashboard            0.425ms      6 panels`}
          />

          <H2 id="compatibility">Compatibility</H2>
          <P>
            Tier 1: Linux TTY, SSH, tmux, Kitty, WezTerm, Ghostty, Alacritty, GNOME Terminal,
            Konsole, macOS Terminal, iTerm2 and Windows Terminal. Capability detection covers
            truecolor, Unicode, Braille, mouse, synchronized output, bracketed paste and focus
            events, and every one can be overridden by option or environment variable.
          </P>
          <P>
            <code className="font-mono text-white/80">NO_COLOR</code> is honoured, colours
            quantize automatically to 256 or 16, Braille falls back to blocks and then ASCII,
            and frame rate drops to 15 fps over SSH.
          </P>

          <Separator className="my-10 bg-white/10" />
          <p className="text-sm text-white/50">
            Full API reference in the{" "}
            <a className="text-white/80 underline" href="https://github.com/profullstack/hqtui">
              repository
            </a>
            , and the original product requirements are in{" "}
            <a
              className="text-white/80 underline"
              href="https://github.com/profullstack/hqtui/blob/main/docs/PRD.md"
            >
              docs/PRD.md
            </a>
            . Questions and bugs:{" "}
            <a className="text-white/80 underline" href="https://github.com/profullstack/hqtui/issues">
              open an issue
            </a>
            .
          </p>
          <p className="mt-6">
            <Link href="/" className="text-sm text-white/50 underline hover:text-white">
              ← Back home
            </Link>
          </p>
        </main>
      </div>
      <SiteFooter />
    </div>
  );
}
