import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentServer } from "../src/agent.ts";
import { createTestApp } from "../src/test-app.ts";

test("an MCP client drives a running app", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "hq-"));
  const before = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = dir;
  let count = 0;
  const app = createTestApp(({ ui }) => ui.button({ label: "Add", onPress: () => { count++; } }), { width: 20, height: 3 });
  const socketDir = join(dir, "hqtui-agent");
  // What an app that crashed leaves behind.
  const server = agentServer({ name: "counter", version: "1.2.3" });
  await server.listen(app.app);
  writeFileSync(join(socketDir, "counter-999999.sock"), "");
  assert.equal(statSync(socketDir).mode & 0o777, 0o700);

  const program = `import { agentServer } from ${JSON.stringify(new URL("../src/agent.ts", import.meta.url).href)};
await agentServer({ name: "counter", version: "1.2.3" }).serve(["mcp"]);`;
  const child = spawn(process.execPath, process.versions.bun ? ["-e", program] : ["--experimental-strip-types", "--input-type=module", "-e", program], { stdio: ["pipe", "pipe", "inherit"], env: process.env });
  try {
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    const call = (id: number, method: string, params: object = {}) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    call(1, "initialize", { protocolVersion: "2025-06-18" });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    call(2, "tools/list");
    call(3, "tools/call", { name: "act", arguments: { steps: [{ action: "click", ref: "button:Add" }] } });
    call(4, "tools/call", { name: "nope" });
    call(5, "nope");
    child.stdin.write("not json\n");
    child.stdin.end();
    assert.equal(await new Promise((resolve) => child.on("close", resolve)), 0);
    const replies = out.trim().split("\n").map((line) => JSON.parse(line));
    const reply = (id: number | null) => replies.find((r) => r.id === id);
    assert.equal(replies.length, 6);
    assert.deepEqual(reply(1).result.serverInfo, { name: "counter", version: "1.2.3" });
    assert.deepEqual(reply(2).result.tools.map((t: { name: string }) => t.name), ["snapshot", "act"]);
    assert.equal(reply(3).result.isError, false, JSON.stringify(reply(3)));
    assert.equal(count, 1);
    assert.equal(reply(4).error.code, -32602);
    assert.equal(reply(5).error.code, -32601);
    assert.equal(reply(null).error.code, -32700);
  } finally {
    child.kill();
    app.app.stop();
    if (before === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = before;
  }
  assert.ok(!readdirSync(socketDir).includes(`counter-${process.pid}.sock`));
  assert.equal(await agentServer({ name: "counter" }).serve(["files"]), false);
  assert.throws(() => agentServer({ name: "../x" }));
});
