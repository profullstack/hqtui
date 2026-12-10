/**
 * Let an AI agent use a running app, over MCP.
 *
 *   import { agentServer } from "@profullstack/hqtui/agent";
 *
 *   const agent = agentServer({ name: "files" });
 *   if (await agent.serve()) process.exit();   // `files mcp`
 *   const app = await createApp();
 *   agent.listen(app);
 *   await app.start();
 *
 * `files mcp` is then an MCP server: `claude mcp add files -- files mcp`. Its
 * two tools reach the app that is running in the user's own terminal.
 * `snapshot` reads the screen and lists the controls; `act` presses keys,
 * types and clicks.
 *
 * Nothing listens unless the app calls `listen`, and then only on a socket in
 * a directory only this user can open. `allow` decides each step before it
 * happens. What the agent sees is what is on the screen, so a secret that
 * must not reach it should not be drawn, except in a `password` field, which
 * reads as "[redacted]".
 */
import { createServer, connect, type Server, type Socket } from "node:net";
import { lstatSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import type { App } from "./app.ts";
import type { ViewNode } from "./ui.ts";
import { clickAt, pasteText, pressKey, screenLines, scrollAt, typeText } from "./drive.ts";

// --------------------------------------------------------- snapshot and act

export interface AgentControl extends Omit<ViewNode, "rect" | "focus"> {
  /** What a step's `ref` takes. */
  ref: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AgentSnapshot {
  width: number;
  height: number;
  screen: string[];
  controls: AgentControl[];
}

export interface AgentStep {
  action: "press" | "type" | "paste" | "click" | "scroll" | "focus";
  /** A control, by its ref. For click, scroll and focus. */
  ref?: string;
  /** A cell, for click and scroll without a ref. */
  x?: number;
  y?: number;
  /** For press: "enter", "ctrl+s", "x". */
  key?: string;
  /** For type and paste. */
  text?: string;
  /** For scroll: down is positive. */
  delta?: number;
  button?: "left" | "right";
  clicks?: number;
}

export interface ActResult {
  /** Steps that happened. */
  done: number;
  /** Why the next one did not. */
  error?: string;
  snapshot: AgentSnapshot;
}

/** Decide a step. False, or a reason as text, refuses it. */
export type Allow = (step: AgentStep, control: ViewNode | undefined) => boolean | string;

export interface AppAgent {
  snapshot(): AgentSnapshot;
  act(steps: readonly AgentStep[]): ActResult;
}

const MAX_STEPS = 100;

/** Refs are the role and label, numbered where two would be the same. */
function withRefs(nodes: readonly ViewNode[]): [string, ViewNode][] {
  const seen = new Map<string, number>();
  return nodes.map((node) => {
    const base = node.label ? `${node.role}:${node.label}` : node.role;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return [n === 1 ? base : `${base}#${n}`, node];
  });
}

/** `snapshot` and `act` for an app in this process, such as one from `createTestApp`. */
export function createAgent(app: App, options: { allow?: Allow } = {}): AppAgent {
  let stopped = false;
  app.on("exit", () => { stopped = true; });

  const snapshot = (): AgentSnapshot => {
    const nodes = withRefs(app.nodes);
    app.settle();
    return {
      width: app.width,
      height: app.height,
      screen: screenLines(app),
      controls: nodes.map(([ref, { rect, focus: _focus, ...node }]) => ({ ref, ...node, ...rect })),
    };
  };

  const step = (wanted: AgentStep): void => {
    if (stopped) throw new Error("the app has quit");
    let node: ViewNode | undefined;
    if (wanted.ref !== undefined) {
      node = withRefs(app.nodes).find(([ref]) => ref === wanted.ref)?.[1];
      if (!node) throw new Error(`no control "${wanted.ref}" on the screen`);
    } else {
      node = app.nodes.find((candidate) => candidate.focused);
    }
    const verdict = options.allow?.(wanted, node) ?? true;
    if (verdict !== true) throw new Error(typeof verdict === "string" ? verdict : `${wanted.action} is not allowed`);
    if (node?.disabled && wanted.ref !== undefined) throw new Error(`"${wanted.ref}" is disabled`);

    const at = (): [number, number] => {
      if (wanted.ref !== undefined && node) {
        const { rect } = node;
        return [rect.x + Math.floor(rect.width / 2), rect.y + Math.floor(rect.height / 2)];
      }
      const { x, y } = wanted;
      if (!Number.isInteger(x) || !Number.isInteger(y) || x! < 0 || y! < 0 || x! >= app.width || y! >= app.height) {
        throw new Error(`${wanted.action} needs a ref, or x and y on the screen`);
      }
      return [x!, y!];
    };
    switch (wanted.action) {
      case "press":
        if (typeof wanted.key !== "string") throw new Error("press needs a key");
        return pressKey(app, wanted.key);
      case "type":
      case "paste":
        if (typeof wanted.text !== "string") throw new Error(`${wanted.action} needs text`);
        return (wanted.action === "type" ? typeText : pasteText)(app, wanted.text);
      case "click":
        return clickAt(app, ...at(), wanted.button === "right" ? "right" : "left", wanted.clicks === 2 ? 2 : 1);
      case "scroll":
        return scrollAt(app, ...at(), Math.max(-100, Math.min(100, Math.trunc(Number(wanted.delta)) || 0)));
      case "focus":
        if (wanted.ref === undefined || node?.focus === undefined) throw new Error("focus needs the ref of a control that takes the keyboard");
        app.focus(node.focus);
        return app.settle();
      default:
        throw new Error(`unknown action "${String(wanted.action)}"`);
    }
  };

  return {
    snapshot,
    act(steps) {
      let done = 0;
      let error: string | undefined;
      if (steps.length > MAX_STEPS) error = `at most ${MAX_STEPS} steps at a time`;
      else {
        for (const wanted of steps) {
          try {
            if (wanted === null || typeof wanted !== "object") throw new Error("a step is an object");
            step(wanted);
            done++;
          } catch (problem) {
            error = `step ${done + 1}: ${problem instanceof Error ? problem.message : String(problem)}`;
            break;
          }
        }
      }
      return { done, ...(error ? { error } : {}), snapshot: snapshot() };
    },
  };
}

/** The two tools, described for a model. */
export const agentTools = [
  {
    name: "snapshot",
    description: "Read the running terminal app: its screen as text, and the controls on it with a ref for each.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "act",
    description: "Use the running terminal app: run steps in order, stopping at the first that fails, then read the screen again. Take a snapshot first.",
    inputSchema: {
      type: "object",
      required: ["steps"],
      additionalProperties: false,
      properties: {
        steps: {
          type: "array",
          maxItems: MAX_STEPS,
          items: {
            type: "object",
            required: ["action"],
            properties: {
              action: { type: "string", enum: ["press", "type", "paste", "click", "scroll", "focus"] },
              ref: { type: "string", description: "A control's ref, for click, scroll and focus" },
              x: { type: "integer", description: "Column, for click and scroll without a ref" },
              y: { type: "integer", description: "Row, for click and scroll without a ref" },
              key: { type: "string", description: 'For press: "enter", "down", "ctrl+s", "x"' },
              text: { type: "string", description: "For type and paste" },
              delta: { type: "integer", description: "For scroll: rows, down is positive" },
              button: { type: "string", enum: ["left", "right"] },
              clicks: { type: "integer", enum: [1, 2] },
            },
          },
        },
      },
    },
  },
] as const;

// ------------------------------------------------------------------ socket

const MAX_LINE = 1 << 20;

/** Call `take` with each line that arrives. A line with no end in sight closes the stream. */
function onLines(stream: Socket | NodeJS.ReadStream, take: (line: string) => void): void {
  let buffered = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: Buffer | string) => {
    buffered += chunk.toString();
    for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
      const line = buffered.slice(0, end).trim();
      buffered = buffered.slice(end + 1);
      if (line) take(line);
    }
    if (buffered.length > MAX_LINE) stream.destroy();
  });
}

/** A directory that is this user's alone, made if need be. */
function privateDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  const uid = process.getuid?.();
  if (!stat.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0))) {
    throw new Error(`${dir} must be a directory only you can open`);
  }
  return dir;
}

const windows = process.platform === "win32";

function socketDir(): string {
  return join(process.env.XDG_RUNTIME_DIR || join(homedir(), ".cache"), "hqtui-agent");
}

/** Where apps called `name` are listening, newest first. */
function findSockets(name: string): string[] {
  if (windows) return [pipeName(name)];
  const dir = privateDir(socketDir());
  return readdirSync(dir)
    .filter((file) => file.startsWith(`${name}-`) && /^\d+\.sock$/.test(file.slice(name.length + 1)))
    .flatMap((file) => {
      const path = join(dir, file);
      try {
        return [{ path, at: statSync(path).mtimeMs }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at)
    .map(({ path }) => path);
}

const pipeName = (name: string): string => `\\\\.\\pipe\\hqtui-agent-${userInfo().username}-${name}`;

interface Request {
  tool: string;
  steps?: AgentStep[];
}

/** Ask the running app, and hang up. */
async function askApp(name: string, request: Request): Promise<unknown> {
  for (const path of findSockets(name)) {
    try {
      return await new Promise((resolve, reject) => {
        const socket = connect(path);
        const timer = setTimeout(() => socket.destroy(new Error("the app did not answer")), 10_000);
        socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
        socket.on("error", reject);
        socket.on("close", () => {
          clearTimeout(timer);
          reject(new Error("the app hung up"));
        });
        onLines(socket, (line) => {
          resolve(JSON.parse(line));
          socket.end();
        });
      });
    } catch (error) {
      // Left by an app that died without tidying up.
      if ((error as NodeJS.ErrnoException).code !== "ECONNREFUSED" && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!windows) {
        try { unlinkSync(path); } catch { /* somebody else tidied first */ }
      }
    }
  }
  throw new Error(`${name} is not running. Ask the user to start it in a terminal.`);
}

// ------------------------------------------------------------------ server

export interface AgentServerOptions {
  /** The command people run. Letters, digits, dots, dashes and underscores. */
  name: string;
  version?: string;
  allow?: Allow;
}

export interface AgentServer {
  /** With `mcp` as the first argument: serve MCP on stdin and stdout until it closes, then true. */
  serve(argv?: readonly string[]): Promise<boolean>;
  /** Let agents reach this app until it exits. Resolves once they can. */
  listen(app: App): Promise<void>;
}

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export function agentServer(options: AgentServerOptions): AgentServer {
  const { name } = options;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`"${name}" cannot name an agent server`);

  async function listen(app: App): Promise<void> {
    const agent = createAgent(app, options);
    const path = windows ? pipeName(name) : join(privateDir(socketDir()), `${name}-${process.pid}.sock`);
    if (!windows) {
      try { unlinkSync(path); } catch { /* nothing left over */ }
    }
    const server: Server = createServer((socket) => {
      socket.on("error", () => {});
      onLines(socket, (line) => {
        let reply: unknown;
        try {
          const request = JSON.parse(line) as Request;
          reply = request.tool === "act"
            ? agent.act(Array.isArray(request.steps) ? request.steps : [])
            : agent.snapshot();
        } catch (error) {
          reply = { error: error instanceof Error ? error.message : String(error) };
        }
        socket.write(`${JSON.stringify(reply)}\n`);
      });
    });
    const tidy = (): void => {
      if (windows) return;
      try { unlinkSync(path); } catch { /* already gone */ }
    };
    app.on("exit", () => {
      server.close();
      tidy();
      process.off("exit", tidy);
    });
    process.on("exit", tidy);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
    // An agent that might call is no reason to keep the app alive.
    server.unref();
  }

  async function answer(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "initialize": {
        const wanted = String(params.protocolVersion ?? "");
        return {
          protocolVersion: PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name, version: options.version ?? "0.0.0" },
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: agentTools };
      case "tools/call": {
        const tool = String(params.name ?? "");
        if (!agentTools.some((known) => known.name === tool)) throw Object.assign(new Error(`Unknown tool: ${tool}`), { rpc: -32602 });
        const args = (params.arguments ?? {}) as { steps?: AgentStep[] };
        try {
          const result = await askApp(name, { tool, steps: args.steps }) as { error?: string };
          return { content: [{ type: "text", text: JSON.stringify(result) }], isError: Boolean(result.error) };
        } catch (error) {
          return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
        }
      }
    }
    throw Object.assign(new Error(`Method not found: ${method}`), { rpc: -32601 });
  }

  async function serve(argv: readonly string[] = process.argv.slice(2)): Promise<boolean> {
    if (argv[0] !== "mcp") return false;
    const send = (message: object): void => { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`); };
    // One at a time, so two acts never interleave.
    let turn: Promise<void> = Promise.resolve();
    onLines(process.stdin, (line) => {
      let message: { id?: string | number | null; method?: string; params?: Record<string, unknown> };
      try {
        message = JSON.parse(line);
      } catch {
        send({ id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }
      if (message === null || typeof message !== "object" || typeof message.method !== "string") {
        send({ id: null, error: { code: -32600, message: "Invalid request" } });
        return;
      }
      // A notification expects no answer.
      if (message.id === undefined || message.id === null) return;
      const { id, method, params } = message;
      turn = turn.then(async () => {
        try {
          send({ id, result: await answer(method, params ?? {}) });
        } catch (error) {
          send({ id, error: { code: (error as { rpc?: number }).rpc ?? -32603, message: (error as Error).message } });
        }
      });
    });
    await new Promise<void>((resolve) => {
      process.stdin.once("end", resolve);
      process.stdin.once("close", resolve);
    });
    await turn;
    return true;
  }

  return { serve, listen };
}
