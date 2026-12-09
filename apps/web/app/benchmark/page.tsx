import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { CommandBlock } from "@/components/site/command";
import { SiteFooter, SiteNav } from "@/components/site/nav";
import { Badge } from "@/components/ui/badge";
import {
  WORKLOADS, byLanguage, formatBytes, formatTime, languageLabel, machine, summary, type BenchRow,
} from "@/lib/benchmarks";
import { recordView } from "@/lib/db";

export const dynamic = "force-dynamic";

const SOURCE = "https://github.com/profullstack/hqtui/tree/main/benchmarks";

export const metadata: Metadata = {
  title: "Benchmarks: hqtui vs ratatui, Ink, vercel-labs/tui, FTXUI, Rich and more",
  description:
    "hqtui benchmarked against the go-to terminal UI library in every language it ships in: ratatui, Ink, vercel-labs/tui, Lip Gloss, Rich, FTXUI, ncurses, libvaxis, illwill, php-tui and TTY. Same workloads, same machine, reproducible.",
};

const label = (id: string) => WORKLOADS.find((w) => w.id === id)?.label ?? id;
const describe = (r?: BenchRow) =>
  r ? `${r.library}${r.library_version ? ` ${r.library_version}` : ""}${r.runtime ? ` · ${r.runtime}` : ""}` : "";

export default async function Benchmark() {
  await recordView("/benchmark");
  const languages = byLanguage();
  const s = summary();

  return (
    <div className="min-h-screen bg-background text-foreground">
      <SiteNav />
      <main className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <div className="max-w-3xl">
          <Badge variant="secondary" className="mb-4 font-mono text-xs">
            {s.languages} languages · {s.competitors.length} libraries · reproducible
          </Badge>
          <h1 className="text-4xl font-bold tracking-tight">hqtui vs the library you would have used</h1>
          <p className="mt-4 text-lg text-white/60">
            Every hqtui implementation, benchmarked against the terminal UI library people already
            reach for in that language: {s.competitors.join(", ")}. Same workloads, same 200x50
            truecolor screen, same machine, one serial run.
          </p>
          {s.total > 0 && (
            <p className="mt-4 text-lg">
              hqtui is faster in{" "}
              <span className="font-semibold text-[#5fff87]">
                {s.wins} of {s.total}
              </span>{" "}
              head-to-head workloads
              {s.median != null && (
                <>
                  , with a median of{" "}
                  <span className="font-semibold text-[#5fff87]">{s.median.toFixed(1)}x</span> the speed of
                  the other library
                </>
              )}
              .
            </p>
          )}
          <p className="mt-3 font-mono text-xs text-white/45">
            {machine.cpu} · {machine.cores} threads · {machine.platform} · {machine.date} · median of{" "}
            {machine.trials} trials
          </p>
        </div>

        <section className="mt-10 rounded-xl border border-white/10 bg-white/[0.02] p-5">
          <h2 className="text-lg font-semibold">The workloads</h2>
          <ul className="mt-3 grid gap-2 text-sm text-white/65 sm:grid-cols-2">
            {WORKLOADS.map((w) => (
              <li key={w.id}>
                <span className="font-mono text-white/85">{w.label}</span>: {w.detail}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-white/50">
            Output is built in memory, so terminal speed is out of the picture. Bytes matter as much as
            time: a library that emits three times the bytes moves the cost to your terminal and your SSH
            link. Full rules and every caveat are in the{" "}
            <a href={SOURCE} className="text-[#5fff87] underline underline-offset-4">
              benchmark source
            </a>
            .
          </p>
        </section>

        <div className="mt-12 space-y-12">
          {languages.map((lang) => (
            <section key={lang.language} id={lang.language} className="scroll-mt-20">
              <h2 className="text-2xl font-semibold">
                {languageLabel(lang.language)}:{" "}
                <span className="text-white/60">hqtui vs {lang.others.join(", ") || "nothing yet"}</span>
              </h2>
              <p className="mt-1 font-mono text-xs text-white/45">
                {describe(lang.hqtui)}
                {lang.others.map((o) => {
                  const r = lang.comparisons.find((c) => c.other?.library === o)?.other;
                  return <span key={o}> · vs {describe(r)}</span>;
                })}
              </p>
              <div className="mt-4 overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="bg-white/[0.04] text-left font-mono text-xs uppercase tracking-wide text-white/50">
                    <tr>
                      <th className="px-4 py-3">Workload</th>
                      <th className="px-4 py-3 text-right">hqtui</th>
                      <th className="px-4 py-3 text-right">other</th>
                      <th className="px-4 py-3 text-right">hqtui bytes</th>
                      <th className="px-4 py-3 text-right">other bytes</th>
                      <th className="px-4 py-3 text-right">result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lang.comparisons.map((c) => (
                      <tr key={`${c.other?.library}-${c.workload}`} className="border-t border-white/[0.06]">
                        <td className="px-4 py-3 text-white/75">
                          {label(c.workload)}
                          {lang.others.length > 1 && <span className="text-white/40"> vs {c.other?.library}</span>}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">{formatTime(c.hqtui?.ns_per_frame)}</td>
                        <td className="px-4 py-3 text-right font-mono">{formatTime(c.other?.ns_per_frame)}</td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-white/55">{formatBytes(c.hqtui?.bytes_per_frame)}</td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-white/55">{formatBytes(c.other?.bytes_per_frame)}</td>
                        <td className="px-4 py-3 text-right font-mono">
                          {c.speedup == null ? (
                            <span className="text-white/35">n/a</span>
                          ) : c.speedup >= 1 ? (
                            <span className="text-[#5fff87]">{c.speedup.toFixed(1)}x faster</span>
                          ) : (
                            <span className="text-[#ff7b72]">{(1 / c.speedup).toFixed(1)}x slower</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(() => {
                const notes = [...new Set(lang.comparisons.flatMap((c) =>
                  [c.hqtui, c.other].filter((r): r is BenchRow => !!r?.note).map((r) => `${r.library}, ${label(r.workload)}: ${r.note}`),
                ))];
                return notes.length ? (
                  <ul className="mt-3 space-y-1 text-xs text-white/45">
                    {notes.map((n) => <li key={n}>{n}</li>)}
                  </ul>
                ) : null;
              })()}
            </section>
          ))}
          <section id="cobol">
            <h2 className="text-2xl font-semibold">COBOL</h2>
            <p className="mt-2 text-sm text-white/55">
              Not benchmarked: there is no COBOL terminal UI library to compare against, and the COBOL
              port is an adapter over the C core measured above.
            </p>
          </section>
        </div>

        <section className="mt-14 max-w-2xl">
          <h2 className="text-xl font-semibold">Run it yourself</h2>
          <p className="mt-2 text-sm text-white/55">
            Every suite builds its competitor from a pinned version and runs serially, so no two
            languages share the CPU.
          </p>
          <div className="mt-4">
            <CommandBlock command="git clone https://github.com/profullstack/hqtui && cd hqtui && bun benchmarks/run.ts" label="benchmark" />
          </div>
          <Link href={SOURCE} className="mt-4 inline-flex items-center gap-2 text-sm text-[#5fff87] underline underline-offset-4">
            Benchmark source and full results <ArrowRight className="h-4 w-4" />
          </Link>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
