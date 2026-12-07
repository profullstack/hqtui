/** Ink side of benchmarks/README.md. Run with Bun.
 *   bun ink.tsx [iterations]     JSON lines
 *   bun ink.tsx --show           print the scene as plain text
 *
 * scene.full   renderToString() (Ink's own synchronous string renderer: a fresh
 *              React root, reconcile, Yoga layout, output) every tick.
 * scene.update one render() instance on an in-memory fake TTY, rerender()ed with
 *              the changed rows each tick. Legacy (non-concurrent) mode makes
 *              rerender synchronous; maxFps is raised and the loop idles 3 ms
 *              (untimed) between ticks so the throttle's leading edge fires on
 *              every tick, and every tick is checked to have written its frame
 *              inside rerender(). The clock covers only rerender(). Measured with Ink's
 *              incrementalRendering (its line differ) on, which is Ink's best
 *              case; the default whole-frame mode is measured too and reported
 *              in the note.
 */
// Ink colors through chalk, which decides its color level from the real
// stdout when first imported. Under the runner stdout is a pipe, which would
// silently drop every color, so force truecolor before Ink loads.
process.env.FORCE_COLOR = "3";
const { render, renderToString, Box, Text } = await import("ink");
const React = await import("react");
const { Writable, Readable } = await import("node:stream");
const inkPkg = (await import("ink/package.json", { with: { type: "json" } })).default;

const width = 200, height = 50;

// The hqtui "dark" theme's colors, so both sides emit comparable SGR.
const BG = "#05070a", FG = "#c6d0db", BORDER = "#243040", TITLE = "#7ee2ff", PRIMARY = "#58a6ff";

type SceneRow = { pid: string; name: string; cpu: string; mem: string };
const baseRows = (): SceneRow[] => Array.from({ length: 60 }, (_, i) => ({
  pid: String(1000 + i), name: `process-${i}`, cpu: ((i % 100) / 2).toFixed(1), mem: ((i % 40) / 3).toFixed(1),
}));

// Ink has no table widget: a row of Boxes per line, right-aligned fixed widths
// 8/7/7 with a one-column gap, Name taking the rest.
function Line({ cells, bold, color }: { cells: string[]; bold?: boolean; color: string }) {
  const t = (s: string) => <Text bold={bold} color={color} backgroundColor={BG} wrap="truncate">{s}</Text>;
  return (
    <Box flexShrink={0} height={1}>
      <Box width={8} flexShrink={0} justifyContent="flex-end">{t(cells[0])}</Box>
      <Box flexGrow={1} marginLeft={1}>{t(cells[1])}</Box>
      <Box width={7} flexShrink={0} marginLeft={1} justifyContent="flex-end">{t(cells[2])}</Box>
      <Box width={7} flexShrink={0} marginLeft={1} justifyContent="flex-end">{t(cells[3])}</Box>
    </Box>
  );
}

function Scene({ rows }: { rows: SceneRow[] }) {
  return (
    <Box borderStyle="round" borderColor={BORDER} borderBackgroundColor={BG} backgroundColor={BG}
      flexDirection="column" width={width} height={height} paddingX={1} overflow="hidden">
      <Box flexShrink={0} height={1}><Text bold color={TITLE} backgroundColor={BG}>Processes</Text></Box>
      <Line cells={["PID", "Name", "CPU%", "MEM%"]} bold color={PRIMARY} />
      {rows.map((r) => <Line key={r.pid} cells={[r.pid, r.name, r.cpu, r.mem]} color={FG} />)}
    </Box>
  );
}

const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

if (process.argv.includes("--show")) {
  console.log(strip(renderToString(<Scene rows={baseRows()} />, { columns: width })));
  process.exit(0);
}

const iterations = Number(process.argv[2] ?? 2000);
if (!Number.isInteger(iterations) || iterations < 100) throw new Error("iterations must be an integer >= 100");
const sceneIterations = Math.max(100, Math.floor(iterations / 4));
const runtime = process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.version}`;
const emit = (workload: string, n: number, ns: number | null, bytes: number | null, note = "") =>
  console.log(JSON.stringify({ language: "typescript", library: "ink", library_version: inkPkg.version, runtime,
    workload, width, height, iterations: n, ns_per_frame: ns, bytes_per_frame: bytes, note }));
const utf8 = (s: string) => Buffer.byteLength(s, "utf8");
const truecolor = (s: string) => /\x1b\[[0-9;]*38;2;/.test(s);

for (const w of ["unchanged", "sparse", "full"]) {
  emit(`core.${w}`, iterations, null, null, "Ink has no cell-addressable buffer: components render to a string");
}

{
  const rows = baseRows();
  let bytes = 0, start = 0;
  for (let tick = -100; tick < sceneIterations; tick++) {
    if (tick === 0) start = performance.now();
    const out = renderToString(<Scene rows={rows} />, { columns: width });
    if (tick === -100 && !truecolor(out)) throw new Error("Ink emitted no truecolor SGR: chalk color level is not 3");
    if (tick >= 0) bytes += utf8(out);
  }
  emit("scene.full", sceneIterations, (performance.now() - start) * 1e6 / sceneIterations, bytes / sceneIterations,
    "Ink has no border titles: title on the first inner line; bytes are the frame string, with no cursor positioning");
}

/** A fake TTY: Ink treats it as a 200x50 interactive terminal, writes go to memory. */
class FakeTTY extends Writable {
  isTTY = true; columns = width; rows = height; bytes = 0; writes = 0;
  _write(chunk: Buffer | string, _enc: string, cb: () => void) {
    this.bytes += typeof chunk === "string" ? utf8(chunk) : chunk.length; this.writes++; cb();
  }
  // Ink writes synchronously through stream.write(); count there so a tick's
  // bytes are known before the next one starts, not after the stream drains.
  write(chunk: any, enc?: any, cb?: any): boolean {
    this.bytes += typeof chunk === "string" ? utf8(chunk) : chunk.length; this.writes++;
    if (typeof enc === "function") enc(); else if (typeof cb === "function") cb();
    return true;
  }
}
class FakeStdin extends Readable {
  isTTY = false;
  _read() {}
}

const visibleRows = height - 2 /* border */ - 1 /* title */ - 1 /* header */;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function sceneUpdate(incrementalRendering: boolean) {
  const stdout = new FakeTTY();
  const rows = baseRows();
  const instance = render(<Scene rows={rows.slice()} />, {
    stdout: stdout as unknown as NodeJS.WriteStream, stdin: new FakeStdin() as unknown as NodeJS.ReadStream,
    stderr: new FakeTTY() as unknown as NodeJS.WriteStream,
    interactive: true, patchConsole: false, exitOnCtrlC: false, incrementalRendering, maxFps: 1_000_000,
  });
  let bytes = 0, elapsed = 0, missed = 0;
  for (let tick = -100; tick < sceneIterations; tick++) {
    // Let Ink's throttle timers expire (outside the clock) so this tick's
    // frame goes out on the throttle's leading edge, inside rerender().
    await sleep(3);
    const t0 = performance.now();
    const t = tick + 100;
    const cpu = (((t * 7) % 1000) / 10).toFixed(1), changed = rows[t % 60].cpu !== cpu;
    rows[t % 60] = { ...rows[t % 60], cpu };
    const before = stdout.bytes, writesBefore = stdout.writes;
    instance.rerender(<Scene rows={rows.slice()} />);
    const t1 = performance.now();
    // Rows 46..59 are clipped by the panel, so a change there (or a value that
    // did not change) leaves the frame identical and Ink rightly writes
    // nothing. A visible change must write.
    if (changed && t % 60 < visibleRows && stdout.writes === writesBefore) missed++;
    if (tick >= 0) { bytes += stdout.bytes - before; elapsed += t1 - t0; }
  }
  const ns = elapsed * 1e6 / sceneIterations;
  instance.unmount();
  if (missed > 0) throw new Error(`Ink deferred ${missed} frames past rerender(): the measurement would miss output`);
  return { ns, bytes: bytes / sceneIterations };
}

{
  const plain = await sceneUpdate(false);
  const incremental = await sceneUpdate(true);
  const fmt = (ns: number) => `${(ns / 1e3).toFixed(1)} us`;
  emit("scene.update", sceneIterations, incremental.ns, incremental.bytes,
    `render() + rerender() on a fake 200x50 TTY with incrementalRendering: true; time is the synchronous rerender() (reconcile, layout, output, write) summed per tick, with a 3 ms idle gap between ticks (untimed) so Ink's 30 fps throttle, raised via maxFps, never defers a frame (Ink's line differ: unchanged lines are skipped, changed lines rewritten from their first difference); ` +
    `Ink's default mode erases and rewrites the whole frame: ${fmt(plain.ns)}, ${Math.round(plain.bytes)} B per frame`);
}
process.exit(0);
