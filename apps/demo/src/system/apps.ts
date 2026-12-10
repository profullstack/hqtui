/**
 * Memory by app, from every process on the machine. The parsing is separate
 * from the reading, so each platform's output can be tested on any of them.
 */
import { readFile, readdir } from "node:fs/promises";
import type { AppReading, Reading } from "../memory/model.ts";
import { bestName, processName, processNames, sh } from "./common.ts";

/** One process. Where a platform cannot tell shared pages apart, it all counts as its own. */
export interface ProcessMemory {
  name: string;
  /** KiB nobody else has. */
  own: number;
  /** KiB mapped from files, which other processes of the program usually map too. */
  file: number;
  /** KiB of shared memory, such as a database's buffers. */
  shared: number;
}

/**
 * Add processes up into apps. Resident size counts a shared page once for each
 * process that maps it, so fifty database workers look like fifty databases.
 * Within an app, shared pages count once: as many as the process with the most.
 */
export function groupApps(processes: ProcessMemory[]): AppReading[] {
  const groups = new Map<string, ProcessMemory & { processes: number; resident: number }>();
  for (const p of processes) {
    const group = groups.get(p.name) ?? { name: p.name, own: 0, file: 0, shared: 0, processes: 0, resident: 0 };
    group.own += p.own;
    group.file = Math.max(group.file, p.file);
    group.shared = Math.max(group.shared, p.shared);
    group.processes++;
    group.resident += p.own + p.file + p.shared;
    groups.set(p.name, group);
  }
  return [...groups.values()].map((g) => ({
    name: g.name, kib: g.own + g.file + g.shared, processes: g.processes, resident: g.resident,
  }));
}

/** A reading of now, or undefined when the processes could not be read. */
export function takeReading(processes: ProcessMemory[], memory: { total: number; used: number }): Reading | undefined {
  const apps = groupApps(processes);
  if (apps.length === 0 || !(memory.total > 0)) return undefined;
  const now = new Date();
  return {
    at: now.getTime(),
    zone: -now.getTimezoneOffset(),
    totalKib: Math.round(memory.total / 1024),
    usedKib: Math.max(0, Math.round(memory.used / 1024)),
    apps,
  };
}

// --------------------------------------------------------------------- Linux

function field(status: string, name: string): number | undefined {
  const match = new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(status);
  return match ? Number(match[1]) : undefined;
}

/** A program's name from /proc: its first argument, checked against the kernel's short name for it. */
export function linuxName(comm: string, cmdline: string): string {
  // Programs that rewrite their title leave one long argument: "postgres: writer".
  const title = processName(cmdline.split("\0")[0]).replace(/:$/, "").replace(/^-/, "");
  // "/proc/self/exe" is how a browser starts itself again, and says nothing.
  if (title === "" || title === "exe") return comm;
  // Some titles carry a version, "next-server (v16", which would split one program by release.
  return bestName(comm, title).replace(/ \(.*$/, "");
}

/** One process from /proc/<pid>/status, or null for a kernel thread, which holds no memory of its own. */
export function parseStatus(status: string, cmdline: string): ProcessMemory | null {
  const resident = field(status, "VmRSS");
  if (!resident) return null;
  const name = linuxName(/^Name:\t(.*)$/m.exec(status)?.[1] ?? "-", cmdline);
  const own = field(status, "RssAnon");
  // Kernels before 4.5 do not split it up.
  if (own === undefined) return { name, own: resident, file: 0, shared: 0 };
  return { name, own, file: field(status, "RssFile") ?? 0, shared: field(status, "RssShmem") ?? 0 };
}

async function readLinuxProcess(pid: string): Promise<ProcessMemory | null> {
  try {
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    return parseStatus(status, await readFile(`/proc/${pid}/cmdline`, "utf8"));
  } catch {
    // It exited between being listed and being read.
    return null;
  }
}

export async function linuxProcesses(): Promise<ProcessMemory[]> {
  const entries = await readdir("/proc").catch(() => [] as string[]);
  const found = await Promise.all(entries.filter((name) => /^\d+$/.test(name)).map(readLinuxProcess));
  return found.filter((p) => p !== null);
}

// --------------------------------------------------------------------- macOS

/**
 * The application a command belongs to, if it runs from inside a bundle. The
 * first ".app" in the path is the outermost, so every helper counts as the
 * application that ships it. A space before a slash or a dash means the path
 * has ended and the arguments have begun.
 */
export function bundleName(command: string): string | undefined {
  const match = /^(\/.*?)\.app\/Contents\//.exec(command);
  if (!match || / [/-]/.test(match[1])) return undefined;
  return match[1].split("/").pop();
}

/** Rows of `ps -Ao pid,rss,args`. */
export function parseMacProcesses(text: string, names: Map<number, string>): ProcessMemory[] {
  const out: ProcessMemory[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match || match[2] === "0") continue;
    const name = bundleName(match[3]) ?? bestName(names.get(Number(match[1])), processName(match[3]).replace(/^-/, ""));
    out.push({ name, own: Number(match[2]), file: 0, shared: 0 });
  }
  return out;
}

export async function macProcesses(): Promise<ProcessMemory[]> {
  const [text, names] = await Promise.all([
    sh("ps", ["-Ao", "pid,rss,args"]),
    processNames(["-Ao", "pid,ucomm"]),
  ]);
  return parseMacProcesses(text, names);
}

// ------------------------------------------------------------------- Windows

/** Rows of `Get-Process | Select-Object ProcessName,WorkingSet64`. */
export function parseWindowsProcesses(rows: { ProcessName?: unknown; WorkingSet64?: unknown }[]): ProcessMemory[] {
  const out: ProcessMemory[] = [];
  for (const row of rows) {
    const own = Math.round(Number(row.WorkingSet64) / 1024);
    if (row.ProcessName && own > 0) out.push({ name: String(row.ProcessName), own, file: 0, shared: 0 });
  }
  return out;
}
