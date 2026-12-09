import { createApp, resolveTheme, type App } from "@profullstack/hqtui";
import type { Piece, Running } from "./types.ts";
import { PIECES } from "./index.ts";

export interface GalleryOptions {
  theme: string;
  fps: number;
  seed: number;
}

/** Same seed, same picture. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The most one update may cover, however long the frame before it took. */
const LONGEST_STEP = 0.1;

export function findPiece(name: string): Piece | undefined {
  return PIECES.find((piece) => piece.name === name.toLowerCase());
}

/** Run one piece, or the list of them all when `name` is "gallery". */
export async function runGallery(name: string, options: GalleryOptions): Promise<void> {
  const only = findPiece(name);
  const app: App = await createApp({
    theme: resolveTheme(options.theme),
    fps: options.fps,
    alwaysRender: true,
    title: only ? `hqtui ${only.name}` : "hqtui gallery",
    quitKeys: ["ctrl+c"],
    // Tab is a key like any other here: pieces decide what it does.
    focusNavigation: false,
    keyRelease: true,
    ...(only?.inline ? { viewport: { mode: "inline" as const, height: only.inline }, mouse: false, paintBackground: false } : {}),
  });

  let piece: Piece | undefined;
  let running: Running | undefined;
  let selected = 0;
  let time = 0;
  let last = 0;

  const open = (next: Piece): void => {
    piece = next;
    running = next.create(seeded(options.seed));
    time = 0;
    last = performance.now();
  };
  const back = (): void => {
    if (only || !piece) app.quit();
    piece = undefined;
    running = undefined;
  };
  if (only) open(only);

  app.on("key", (event) => {
    if (event.key === "ctrl+c") return;
    if (running) {
      if (!running.key?.(event) && (event.key === "escape" || event.key === "q")) back();
      return;
    }
    if (event.key === "up" || event.key === "k") selected = (selected + PIECES.length - 1) % PIECES.length;
    else if (event.key === "down" || event.key === "j") selected = (selected + 1) % PIECES.length;
    else if (event.key === "home") selected = 0;
    else if (event.key === "end") selected = PIECES.length - 1;
    else if (event.key === "enter" || event.key === "space") open(PIECES[selected]);
    else if (event.key === "escape" || event.key === "q") app.quit();
  });
  app.on("paste", (event) => running?.paste?.(event.text));

  app.render(({ ui, theme, width, height }) => {
    if (!running || !piece) {
      ui.row({ size: 1 }, (row) => row.text(" hqtui gallery", { fg: theme.title, bold: true }));
      ui.panel({ title: `${PIECES.length} pieces`, size: "1fr", borderColor: theme.primary }, (p) => {
        p.table({
          rows: PIECES,
          selected,
          followSelection: true,
          header: false,
          gap: 2,
          onScroll: (delta) => { selected = Math.max(0, Math.min(PIECES.length - 1, selected + delta)); },
          onSelectRow: (row) => { if (row < PIECES.length) selected = row; },
          onActivateRow: (row) => { if (PIECES[row]) open(PIECES[row]); },
          columns: [
            { key: "name", width: 12, color: theme.primary },
            { key: "about", color: theme.foreground },
            { key: "hints", color: theme.muted },
          ],
        });
      });
      ui.statusBar({
        items: [
          { key: "↑↓", label: "Choose" },
          { key: "Enter", label: "Open", onPress: () => open(PIECES[selected]) },
          { key: "q", label: "Quit", onPress: () => app.quit() },
        ],
        right: [{ label: `hqtui-demo ${PIECES[selected]?.name ?? ""}` }],
      });
      return;
    }

    const now = performance.now();
    const seconds = Math.min(LONGEST_STEP, (now - last) / 1000);
    last = now;
    time += seconds;
    const frame = { width, height: piece.inline ? Math.min(height, piece.inline) : height - 1, time, held: (key: string) => app.held(key) };
    running.update?.(seconds, frame);
    const drawing = running;
    ui.column({ size: frame.height }, (body) => drawing.draw({ ui: body, theme, ...frame }));
    if (!piece.inline) {
      ui.text(` ${piece.title}   ${piece.hints ? `${piece.hints}   ` : ""}esc ${only ? "quit" : "back"}`, { fg: theme.muted, size: 1 });
    }
    if (running.done?.()) back();
  });

  await app.start();
}
