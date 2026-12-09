/**
 * hqtui vs the usual TUI library in each language. The data is written by
 * `bun benchmarks/run.ts` (repo root) into content/benchmarks.json, so a rerun
 * plus a deploy is all it takes to refresh hqtui.com/benchmark.
 */
import data from "@/content/benchmarks.json";

export interface BenchRow {
  language: string;
  library: string;
  library_version?: string;
  runtime?: string;
  workload: string;
  ns_per_frame: number | null;
  bytes_per_frame: number | null;
  note?: string;
}

export interface Machine {
  cpu: string;
  cores: number;
  platform: string;
  arch: string;
  memory_gb: number;
  date: string;
  iterations: number;
  trials: number;
}

export const machine = data.machine as Machine;
export const rows = data.results as BenchRow[];

export const WORKLOADS: { id: string; label: string; detail: string }[] = [
  { id: "core.unchanged", label: "Idle frame", detail: "nothing changed: the cost of finding nothing to do" },
  { id: "core.sparse", label: "Sparse update", detail: "100 of 10,000 cells change: a clock, a spinner" },
  { id: "core.full", label: "Full update", detail: "every cell changes every frame" },
  { id: "scene.full", label: "Scene, full draw", detail: "panel + 60-row table built from widgets and fully encoded" },
  { id: "scene.update", label: "Scene, one row changes", detail: "rebuild the scene, send only what changed" },
];

const LABELS: Record<string, string> = {
  typescript: "TypeScript", rust: "Rust", go: "Go", python: "Python", zig: "Zig", c: "C", cpp: "C++",
  nim: "Nim", ruby: "Ruby", php: "PHP", perl: "Perl", cobol: "COBOL",
};
export const languageLabel = (id: string) => LABELS[id] ?? id;

export interface Comparison {
  workload: string;
  hqtui?: BenchRow;
  other?: BenchRow;
  /** other / hqtui; > 1 means hqtui is faster. */
  speedup: number | null;
}

export interface LanguageResult {
  language: string;
  hqtui?: BenchRow;
  others: string[];
  comparisons: Comparison[];
}

const isHq = (r: BenchRow) => r.library.startsWith("hqtui");

export function byLanguage(): LanguageResult[] {
  const order = ["typescript", "rust", "go", "python", "zig", "c", "cpp", "nim", "ruby", "php", "perl"];
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  const languages = [...new Set(rows.map((r) => r.language))].sort((a, b) => rank(a) - rank(b));
  return languages.map((language) => {
    const mine = rows.filter((r) => r.language === language);
    const others = [...new Set(mine.filter((r) => !isHq(r)).map((r) => r.library))];
    const comparisons: Comparison[] = [];
    for (const other of others) {
      for (const { id } of WORKLOADS) {
        const hq = mine.find((r) => isHq(r) && r.workload === id);
        const ot = mine.find((r) => r.library === other && r.workload === id);
        if (!hq && !ot) continue;
        const speedup = hq?.ns_per_frame && ot?.ns_per_frame ? ot.ns_per_frame / hq.ns_per_frame : null;
        comparisons.push({ workload: id, hqtui: hq, other: ot, speedup });
      }
    }
    return { language, hqtui: mine.find(isHq), others, comparisons };
  });
}

/** Head-to-head counts across every workload both libraries could run. */
export function summary() {
  const all = byLanguage().flatMap((l) => l.comparisons).filter((c) => c.speedup != null);
  const wins = all.filter((c) => (c.speedup ?? 0) > 1).length;
  const competitors = [...new Set(rows.filter((r) => !isHq(r)).map((r) => r.library.replace(/ \(native\)$/, "")))];
  const sorted = all.map((c) => c.speedup!).sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  return { wins, total: all.length, competitors, languages: byLanguage().length, median };
}

export function formatTime(ns: number | null | undefined): string {
  if (ns == null) return "n/a";
  if (ns >= 1e6) return `${(ns / 1e6).toFixed(2)} ms`;
  if (ns >= 1e3) return `${(ns / 1e3).toFixed(1)} µs`;
  return `${Math.round(ns)} ns`;
}

export function formatBytes(b: number | null | undefined): string {
  if (b == null) return "n/a";
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KiB`;
  return `${Math.round(b)} B`;
}
