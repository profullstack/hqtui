import type { Piece } from "./types.ts";
import { assistant } from "./assistant.ts";
import { deploy } from "./deploy.ts";
import { desktop } from "./desktop.ts";
import { finder } from "./finder.ts";
import { fireworks } from "./fireworks.ts";
import { globe } from "./globe.ts";
import { graph } from "./graph.ts";
import { ink } from "./ink.ts";
import { koi } from "./koi.ts";
import { logs } from "./logs.ts";
import { radar } from "./radar.ts";
import { ridgeline } from "./ridgeline.ts";
import { rollout } from "./rollout.ts";
import { runner } from "./runner.ts";
import { shooter } from "./shooter.ts";
import { trace } from "./trace.ts";

export type { Frame, Piece, Running } from "./types.ts";

/** In the order they are listed. */
export const PIECES: Piece[] = [desktop, graph, rollout, ridgeline, trace, logs, finder, assistant, deploy, fireworks, koi, globe, ink, radar, shooter, runner];
