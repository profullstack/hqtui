/** vercel-labs/tui side of benchmarks/README.md (the npm package "tui", tui-sdk.dev).
 *   bun vercel-tui.ts [iterations]         JSON lines, on Bun (Node 24+ works too)
 *   ./vercel-tui-native --native [iters]   the same file compiled by scriptc (build-native.sh)
 *   bun vercel-tui.ts --show               print the scene as plain text
 *
 * Core workloads: tui's public setCell + createRenderer().render(), which diffs
 * against (and keeps) its own copy of the previous frame.
 * Scene workloads: tui's app loop (createTestApp, the same loop runApp drives,
 * with no terminal) redraws a view of drawBox + Table, and the renderer encodes
 * the frame, which is what runApp does per frame.
 *
 * This file also has to compile with scriptc, so it sticks to plain TypeScript.
 */
import { readFileSync } from "node:fs";
import {
  createCells, createRenderer, createStyles, createTestApp, defaultTheme, drawBox, fill, setCell, Table,
  type Frame, type TableRow, type Theme,
} from "tui";

const width = 200, height = 50, cellCount = width * height;
const args = process.argv.slice(2);
const native = args.includes("--native");
const show = args.includes("--show");

// The hqtui "dark" theme's colors, so both sides emit comparable SGR.
const BG = "#05070a", FG = "#c6d0db", BORDER = "#243040", TITLE = "#7ee2ff", PRIMARY = "#58a6ff";

function baseRows(): TableRow[] {
  const out: TableRow[] = [];
  for (let i = 0; i < 60; i++) {
    out.push({
      value: String(1000 + i),
      cells: [String(1000 + i), `process-${i}`, ((i % 100) / 2).toFixed(1), ((i % 40) / 3).toFixed(1)],
    });
  }
  return out;
}

let rows: TableRow[] = baseRows();

function view(frame: Frame) {
  const base = frame.styles.style({ fg: FG, bg: BG });
  fill(frame.cells, frame.rect, base);
  const inside = drawBox(frame.cells, frame.rect, {
    title: "Processes",
    style: frame.styles.style({ fg: BORDER, bg: BG }),
    titleStyle: frame.styles.style({ fg: TITLE, bg: BG, bold: true }),
  });
  Table.Root(
    frame,
    {
      id: "processes",
      columns: [
        { label: "PID", width: 8, align: "right" },
        { label: "Name" },
        { label: "CPU%", width: 7, align: "right" },
        { label: "MEM%", width: 7, align: "right" },
      ],
      rows,
      style: { fg: FG, bg: BG },
    },
    (root) => Table.Content(root, inside),
  );
}

// The table takes the focus and would draw its current row inverse; the other
// libraries draw no selection, so neither does this.
const theme: Theme = {
  ...defaultTheme,
  highlight: { fg: FG, bg: BG },
  heading: { fg: PRIMARY, bg: BG, bold: true },
  muted: {},
};

function makeApp() {
  return createTestApp({ columns: width, rows: height, view, theme });
}

function version(): string {
  const found = /"version":\s*"([^"]+)"/.exec(readFileSync("node_modules/tui/package.json", "utf8"));
  return found ? found[1] : "";
}

function scriptcVersion(): string {
  const found = /"version":\s*"([^"]+)"/.exec(readFileSync("node_modules/scriptc/package.json", "utf8"));
  return found ? found[1] : "";
}

function main() {
  const iterations = args.length > 0 ? Number(args[args.length - 1]) : 2000;
  if (!Number.isInteger(iterations) || iterations < 100) throw new Error("iterations must be an integer >= 100");
  const sceneIterations = Math.max(100, Math.floor(iterations / 4));
  const library = native ? "vercel-labs/tui (native)" : "vercel-labs/tui";
  let runtime = "";
  if (native) runtime = `scriptc ${scriptcVersion()}`;
  else {
    const bun = process.versions.bun;
    runtime = bun ? `bun ${bun}` : `node ${process.version}`;
  }
  const libraryVersion = version();
  function emit(workload: string, n: number, ms: number, bytes: number, note: string) {
    console.log(JSON.stringify({
      language: "typescript", library, library_version: libraryVersion, runtime, workload, width, height,
      iterations: n, ns_per_frame: (ms * 1e6) / n, bytes_per_frame: bytes / n, note,
    }));
  }

  for (const workload of ["unchanged", "sparse", "full"]) {
    const styles = createStyles();
    const renderer = createRenderer(styles, { colors: "truecolor" });
    const cells = createCells(width, height);
    const style = styles.style({ fg: "#58a6ff", bg: BG });
    const sparse = workload === "sparse";
    const count = workload === "unchanged" ? 0 : sparse ? 100 : cellCount;
    let bytes = 0, start = 0;
    for (let tick = -100; tick < iterations; tick++) {
      if (tick === 0) start = performance.now();
      for (let i = 0; i < count; i++) {
        const pos = sparse ? (i * 97) % cellCount : i;
        setCell(cells, pos % width, Math.floor(pos / width), 65 + ((tick + 100 + i) % 26), style);
      }
      const out = renderer.render(cells); // the first call is a full repaint
      if (tick >= 0) bytes += out.length;
    }
    emit(`core.${workload}`, iterations, performance.now() - start, bytes, workload === "unchanged"
      ? "every frame is wrapped in synchronized output and hides the cursor, even with nothing to draw"
      : "");
  }

  for (const update of [false, true]) {
    rows = baseRows();
    const app = makeApp();
    const renderer = createRenderer(app.frame.styles, { colors: "truecolor" });
    let bytes = 0, start = 0;
    for (let tick = -100; tick < sceneIterations; tick++) {
      if (tick === 0) start = performance.now();
      const t = tick + 100;
      if (update) {
        const row = rows[t % 60];
        const cells = row.cells;
        rows[t % 60] = { value: row.value, cells: [cells[0], cells[1], (((t * 7) % 1000) / 10).toFixed(1), cells[3]] };
      } else {
        renderer.invalidate();
      }
      app.frame.redraw();
      app.settle();
      const out = renderer.render(app.frame.cells);
      if (tick >= 0) bytes += out.length;
    }
    emit(update ? "scene.update" : "scene.full", sceneIterations, performance.now() - start, bytes,
      update ? "drawBox + Table redrawn by tui's app loop, diffed by its renderer" : "drawBox + Table redrawn by tui's app loop; the renderer is invalidated each tick, so every cell is sent");
  }
}

if (show) console.log(makeApp().screen().join("\n"));
else main();
