import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bundleName, groupApps, linuxName, linuxProcesses, parseMacProcesses, parseStatus, parseWindowsProcesses, takeReading,
} from "../src/system/apps.ts";

function status(name: string, anon: number, file: number, shmem: number): string {
  return `Name:\t${name}\nState:\tS (sleeping)\nVmRSS:\t  ${anon + file + shmem} kB\nRssAnon:\t  ${anon} kB\n` +
    `RssFile:\t  ${file} kB\nRssShmem:\t  ${shmem} kB\nThreads:\t1\n`;
}

test("500 database workers are not 500 databases", () => {
  const workers = Array.from({ length: 500 }, () => parseStatus(status("postgres", 4000, 20_000, 8_000_000), "postgres: worker\0"));
  const [app] = groupApps(workers.filter((p) => p !== null));
  assert.equal(app.name, "postgres");
  assert.equal(app.processes, 500);
  assert.equal(app.kib, 500 * 4000 + 20_000 + 8_000_000);
  assert.equal(app.resident, 500 * 8_024_000);
});

test("kernel threads hold no memory and are left out", () => {
  assert.equal(parseStatus("Name:\tkworker/0:1\nState:\tI (idle)\n", ""), null);
});

test("an old kernel that does not split resident memory still counts", () => {
  assert.deepEqual(parseStatus("Name:\tvim\nVmRSS:\t 900 kB\n", "vim\0"), { name: "vim", own: 900, file: 0, shared: 0 });
});

test("Linux programs are named by what was run", () => {
  assert.equal(linuxName("chrome", "/opt/google/chrome/chrome --type=renderer --foo"), "chrome");
  assert.equal(linuxName("postgres", "postgres: checkpointer "), "postgres");
  assert.equal(linuxName("nginx", "nginx: worker process\0"), "nginx");
  assert.equal(linuxName("zsh", "-zsh\0"), "zsh");
  assert.equal(linuxName("slack", "/proc/self/exe\0--type=utility\0"), "slack");
  assert.equal(linuxName("Web Content", "Web\0"), "Web Content");
  assert.equal(linuxName("bash", ""), "bash");
  assert.equal(linuxName("next-server (v1", "next-server (v16.2.0)\0"), "next-server");
});

test("macOS helpers belong to the application that ships them", () => {
  const chrome = "/Applications/Google Chrome.app/Contents/";
  assert.equal(bundleName(`${chrome}MacOS/Google Chrome`), "Google Chrome");
  assert.equal(
    bundleName(`${chrome}Frameworks/X.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper --type=gpu`),
    "Google Chrome",
  );
  assert.equal(bundleName("/usr/bin/open /Applications/Foo.app/Contents/x"), undefined);
  assert.equal(bundleName("/usr/libexec/trustd"), undefined);
});

test("macOS processes are read from ps", () => {
  const text = [
    "  PID    RSS ARGS",
    "  501  20480 /Applications/Notes.app/Contents/MacOS/Notes",
    "  502  10240 /Applications/Notes.app/Contents/PlugIns/Share.appex/Contents/MacOS/Share",
    "  503   4096 /usr/libexec/trustd --agent",
    "  504      0 (gone)",
  ].join("\n");
  const apps = groupApps(parseMacProcesses(text, new Map([[503, "trustd"]])));
  assert.deepEqual(apps.map((a) => [a.name, a.kib, a.processes]), [["Notes", 30_720, 2], ["trustd", 4096, 1]]);
});

test("Windows processes are read from Get-Process", () => {
  const apps = groupApps(parseWindowsProcesses([
    { ProcessName: "Idle", WorkingSet64: 0 },
    { ProcessName: "msedge", WorkingSet64: 3_221_225_472 },
    { ProcessName: "msedge", WorkingSet64: 1024 },
    {},
  ]));
  assert.deepEqual(apps.map((a) => [a.name, a.kib, a.processes]), [["msedge", 3_145_729, 2]]);
});

test("no processes is no reading, rather than an empty machine", () => {
  assert.equal(takeReading([], { total: 1024, used: 10 }), undefined);
  assert.equal(takeReading([{ name: "a", own: 1, file: 0, shared: 0 }], { total: 0, used: 0 }), undefined);
});

test("on Linux this very process is in the list", { skip: process.platform !== "linux" }, async () => {
  const found = await linuxProcesses();
  assert.ok(found.length > 1);
  assert.ok(found.every((p) => p.own >= 0 && p.name.length > 0));
});
