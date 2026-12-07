/** hqtui (TypeScript reference) side of benchmarks/README.md. Run with Bun or Node.
 *   bun hqtui.ts [iterations]     JSON lines
 *   bun hqtui.ts --show           print the scene as plain text
 */
import { FrameBuffer } from "../../packages/hqtui/src/buffer.ts";
import { Encoder } from "../../packages/hqtui/src/diff.ts";
import { rgb } from "../../packages/hqtui/src/color.ts";
import { renderToScreen } from "../../packages/hqtui/src/testing.ts";
import pkg from "../../packages/hqtui/package.json" with { type: "json" };

const width = 200, height = 50, cells = width * height;

const columns = [
  { key: "pid", title: "PID", width: 8, align: "right" as const },
  { key: "name", title: "Name" },
  { key: "cpu", title: "CPU%", width: 7, align: "right" as const },
  { key: "mem", title: "MEM%", width: 7, align: "right" as const },
];
type SceneRow = { pid: string; name: string; cpu: string; mem: string };
const baseRows = (): SceneRow[] => Array.from({ length: 60 }, (_, i) => ({
  pid: String(1000 + i), name: `process-${i}`, cpu: ((i % 100) / 2).toFixed(1), mem: ((i % 40) / 3).toFixed(1),
}));
const render = (rows: SceneRow[]) =>
  renderToScreen(({ ui }) => ui.panel({ title: "Processes" }, (p) => p.table({ rows, columns })), { width, height });

if (process.argv.includes("--show")) {
  console.log(render(baseRows()).text());
  process.exit(0);
}

const iterations = Number(process.argv[2] ?? 2000);
if (!Number.isInteger(iterations) || iterations < 100) throw new Error("iterations must be an integer >= 100");
const sceneIterations = Math.max(100, Math.floor(iterations / 4));
const runtime = process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.version}`;
const emit = (workload: string, n: number, ns: number, bytes: number, note = "") =>
  console.log(JSON.stringify({ language: "typescript", library: "hqtui", library_version: pkg.version, runtime,
    workload, width, height, iterations: n, ns_per_frame: ns, bytes_per_frame: bytes, note }));
const utf8 = (s: string) => Buffer.byteLength(s, "utf8");

for (const workload of ["unchanged", "sparse", "full"] as const) {
  const a = new FrameBuffer(width, height), b = new FrameBuffer(width, height);
  const encoder = new Encoder({ colors: "truecolor" });
  const style = { fg: rgb(88, 166, 255), bg: rgb(5, 7, 10), attrs: 0 };
  const count = workload === "unchanged" ? 0 : workload === "sparse" ? 100 : cells;
  let bytes = 0, start = 0;
  for (let tick = -100; tick < iterations; tick++) {
    if (tick === 0) start = performance.now();
    for (let i = 0; i < count; i++) {
      const pos = workload === "sparse" ? i * 97 % cells : i;
      b.setCell(pos % width, Math.floor(pos / width), 65 + (tick + 100 + i) % 26, style);
    }
    const out = encoder.encode(a, b, tick === -100);
    if (tick >= 0) bytes += out.output.length; // ASCII only: length == bytes
    a.copyFrom(b);
  }
  emit(`core.${workload}`, iterations, (performance.now() - start) * 1e6 / iterations, bytes / iterations);
}

{
  const blank = new FrameBuffer(width, height);
  const rows = baseRows();
  let bytes = 0, start = 0;
  for (let tick = -100; tick < sceneIterations; tick++) {
    if (tick === 0) start = performance.now();
    const out = new Encoder({ colors: "truecolor" }).encode(blank, render(rows).buffer, true);
    if (tick >= 0) bytes += utf8(out.output);
  }
  emit("scene.full", sceneIterations, (performance.now() - start) * 1e6 / sceneIterations, bytes / sceneIterations);
}
{
  const rows = baseRows();
  const encoder = new Encoder({ colors: "truecolor" });
  let prev = new FrameBuffer(width, height);
  let bytes = 0, start = 0;
  for (let tick = -100; tick < sceneIterations; tick++) {
    if (tick === 0) start = performance.now();
    const t = tick + 100;
    rows[t % 60].cpu = (((t * 7) % 1000) / 10).toFixed(1);
    const next = render(rows).buffer;
    const out = encoder.encode(prev, next, tick === -100);
    if (tick >= 0) bytes += utf8(out.output);
    prev = next;
  }
  emit("scene.update", sceneIterations, (performance.now() - start) * 1e6 / sceneIterations, bytes / sceneIterations);
}
