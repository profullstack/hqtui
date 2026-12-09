/**
 * Build and run every benchmarks/<language>/bench.json suite, serially, and
 * write benchmarks/RESULTS.md + benchmarks/results.json.
 *
 *   bun benchmarks/run.ts                 # every language
 *   bun benchmarks/run.ts rust go         # only these
 *   bun benchmarks/run.ts --iterations 4000 --trials 5 --no-build
 *
 * bench.json:
 *   { "language": "rust",
 *     "build": [["cargo", "build", "--release"]],          // optional, run in the suite dir
 *     "run":   [["./target/release/hqtui-bench"], ["./target/release/ratatui-bench"]] }
 *
 * Every run command gets the iteration count appended and prints JSON lines
 * (see README.md "Output"). Suites run one at a time and the order alternates
 * between trials so no two languages share the CPU. The median of the trials
 * is reported.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { cpus, platform, arch, totalmem, release } from "node:os";
import { dirname, join, resolve } from "node:path";

const here = resolve(import.meta.dirname);
const args = process.argv.slice(2);
const flag = (name: string, fallback: number) => {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  const value = Number(args.splice(i, 2)[1]);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} needs a positive integer`);
  return value;
};
const iterations = flag("--iterations", 2000);
const trials = flag("--trials", 3);
const noBuild = args.includes("--no-build") ? (args.splice(args.indexOf("--no-build"), 1), true) : false;
const only = new Set(args);

interface Suite { language: string; build?: string[][]; run: string[][]; dir: string; order?: number }
interface Row {
  language: string; library: string; library_version?: string; runtime?: string; workload: string;
  width: number; height: number; iterations: number; ns_per_frame: number | null;
  bytes_per_frame: number | null; note?: string;
}

const allSuites: Suite[] = readdirSync(here, { withFileTypes: true })
  .filter(d => d.isDirectory() && existsSync(join(here, d.name, "bench.json")))
  .map(d => ({ ...JSON.parse(readFileSync(join(here, d.name, "bench.json"), "utf8")), dir: join(here, d.name) }))
  .sort((a: Suite, b: Suite) => (a.order ?? 99) - (b.order ?? 99) || a.language.localeCompare(b.language));
const suites = allSuites.filter(s => only.size === 0 || only.has(s.language));

if (suites.length === 0) throw new Error("no suites matched");

const failures: string[] = [];
const runnable: Suite[] = [];
for (const suite of suites) {
  if (noBuild || !suite.build) { runnable.push(suite); continue; }
  let ok = true;
  for (const [cmd, ...rest] of suite.build) {
    process.stderr.write(`build ${suite.language}: ${[cmd, ...rest].join(" ")}\n`);
    const r = spawnSync(cmd, rest, { cwd: suite.dir, stdio: ["ignore", "inherit", "inherit"], timeout: 1_800_000 });
    if (r.status !== 0) { ok = false; failures.push(`${suite.language}: build failed (${[cmd, ...rest].join(" ")})`); break; }
  }
  if (ok) runnable.push(suite);
}

const samples = new Map<string, { row: Row; ns: number[]; bytes: number[] }>();
for (let trial = 0; trial < trials; trial++) {
  const order = trial % 2 ? [...runnable].reverse() : runnable;
  for (const suite of order) {
    for (const [cmd, ...rest] of suite.run) {
      process.stderr.write(`trial ${trial + 1}/${trials} ${suite.language}: ${[cmd, ...rest].join(" ")}\n`);
      const r = spawnSync(cmd, [...rest, String(iterations)], { cwd: suite.dir, encoding: "utf8", timeout: 900_000, maxBuffer: 64 << 20 });
      if (r.status !== 0) {
        failures.push(`${suite.language}: ${[cmd, ...rest].join(" ")} exited ${r.status}: ${(r.stderr || String(r.error ?? "")).trim().slice(-400)}`);
        continue;
      }
      for (const line of r.stdout.split("\n")) {
        if (!line.trim().startsWith("{")) continue;
        const row = JSON.parse(line) as Row;
        const key = `${row.language}\0${row.library}\0${row.workload}`;
        const entry = samples.get(key) ?? { row, ns: [], bytes: [] };
        if (row.ns_per_frame != null) entry.ns.push(row.ns_per_frame);
        if (row.bytes_per_frame != null) entry.bytes.push(row.bytes_per_frame);
        entry.row = row;
        samples.set(key, entry);
      }
    }
  }
}

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const results = [...samples.values()].map(({ row, ns, bytes }) => ({
  ...row, ns_per_frame: median(ns), bytes_per_frame: median(bytes), trials: ns.length,
}));

const machine = {
  cpu: cpus()[0]?.model ?? "unknown", cores: cpus().length, platform: `${platform()} ${release()}`, arch: arch(),
  memory_gb: Math.round(totalmem() / 2 ** 30), date: new Date().toISOString().slice(0, 10), iterations, trials,
};

// Merge with an existing results.json so `run.ts rust` refreshes one language
// without dropping the rest.
const jsonPath = join(here, "results.json");
let merged = results;
if (only.size > 0 && existsSync(jsonPath)) {
  const previous = JSON.parse(readFileSync(jsonPath, "utf8")).results as typeof results;
  const fresh = new Set(results.map(r => r.language));
  merged = [...previous.filter(r => !fresh.has(r.language)), ...results];
}
writeFileSync(jsonPath, JSON.stringify({ machine, results: merged }, null, 2) + "\n");
// hqtui.com/benchmark renders this copy; the web build only sees apps/web.
const webCopy = join(here, "..", "apps", "web", "content", "benchmarks.json");
if (existsSync(dirname(webCopy))) writeFileSync(webCopy, JSON.stringify({ machine, results: merged }, null, 2) + "\n");

const fmtTime = (ns: number | null) =>
  ns == null ? "n/a" : ns >= 1e6 ? `${(ns / 1e6).toFixed(2)} ms` : ns >= 1e3 ? `${(ns / 1e3).toFixed(1)} µs` : `${ns.toFixed(0)} ns`;
const fmtBytes = (b: number | null) => (b == null ? "n/a" : b >= 1024 ? `${(b / 1024).toFixed(1)} KiB` : `${Math.round(b)} B`);
const workloads = ["core.unchanged", "core.sparse", "core.full", "scene.full", "scene.update"];
const languages = [...new Set(merged.map(r => r.language))];
const suiteOrder = new Map(allSuites.map((s, i) => [s.language, i]));
languages.sort((a, b) => (suiteOrder.get(a) ?? 99) - (suiteOrder.get(b) ?? 99) || a.localeCompare(b));

let md = `# Benchmark results\n\nGenerated by \`bun benchmarks/run.ts\`. Workloads and rules: [README.md](README.md).\n\n`;
md += `Machine: ${machine.cpu}, ${machine.cores} threads, ${machine.memory_gb} GB, ${machine.platform} (${machine.arch}). `;
md += `${machine.date}, ${iterations} iterations, median of ${trials} trials. Lower is better for both time and bytes.\n\n`;
md += `Times are per frame. **Bold** marks the faster library for that workload. "x" is how many times slower the other one is.\n\n`;
for (const language of languages) {
  const rows = merged.filter(r => r.language === language);
  const libs = [...new Set(rows.map(r => r.library))].sort((a, b) => (a.startsWith("hqtui") ? -1 : b.startsWith("hqtui") ? 1 : a.localeCompare(b)));
  const describe = (lib: string) => {
    const r = rows.find(x => x.library === lib)!;
    return `${lib}${r.library_version ? ` ${r.library_version}` : ""}${r.runtime ? ` (${r.runtime})` : ""}`;
  };
  md += `## ${language}\n\n${libs.map(describe).join(" vs ")}\n\n`;
  md += `| Workload | ${libs.map(l => `${l} time | ${l} bytes`).join(" | ")} |\n`;
  md += `|---|${libs.map(() => "--:|--:").join("|")}|\n`;
  const notes: string[] = [];
  for (const workload of workloads) {
    const cells = libs.map(lib => rows.find(r => r.library === lib && r.workload === workload));
    if (cells.every(c => !c)) continue;
    const times = cells.map(c => c?.ns_per_frame ?? null);
    const valid = times.filter((t): t is number => t != null);
    const best = valid.length > 1 ? Math.min(...valid) : null;
    md += `| ${workload} | ${cells.map((c, i) => {
      const t = times[i];
      let time = fmtTime(t);
      if (best != null && t != null) time = t === best ? `**${time}**` : `${time} (${(t / best).toFixed(1)}x)`;
      if (c?.note) notes.push(`${libs[i]} ${workload}: ${c.note}`);
      return `${c ? time : "n/a"} | ${fmtBytes(c?.bytes_per_frame ?? null)}`;
    }).join(" | ")} |\n`;
  }
  if (notes.length) md += `\n${notes.map(n => `- ${n}`).join("\n")}\n`;
  md += "\n";
}
const cobol = existsSync(join(here, "..", "ports", "cobol")) && !languages.includes("cobol");
if (cobol) md += `## cobol\n\nNot benchmarked: there is no COBOL TUI library to compare against (GnuCOBOL's SCREEN SECTION is a forms facility, not a renderer), and the COBOL port is an adapter over the C core already measured above.\n\n`;
if (failures.length) md += `## Failures in this run\n\n${failures.map(f => `- ${f}`).join("\n")}\n`;
writeFileSync(join(here, "RESULTS.md"), md);
process.stderr.write(`\nwrote benchmarks/RESULTS.md (${merged.length} rows)${failures.length ? `, ${failures.length} failures` : ""}\n`);
if (failures.length) { for (const f of failures) process.stderr.write(`  ${f}\n`); process.exitCode = 1; }
