import type { Piece } from "./types.ts";
import { desktop } from "./desktop.ts";
import { graph } from "./graph.ts";

export type { Frame, Piece, Running } from "./types.ts";

/** In the order they are listed. */
export const PIECES: Piece[] = [desktop, graph];
