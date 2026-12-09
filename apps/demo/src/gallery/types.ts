import type { Container, KeyEvent, Theme } from "@profullstack/hqtui";

/** What a gallery piece is handed each frame. */
export interface Frame {
  ui: Container;
  theme: Theme;
  /** Cells the piece has to itself. */
  width: number;
  height: number;
  /** Seconds since the piece started. */
  time: number;
  /** Keys held down right now, by name: "w", "left", "space". */
  held: (key: string) => boolean;
}

/** One running copy of a piece, holding its own state. */
export interface Running {
  /** Advance by `seconds`. Called before every draw, with at most 0.1 at a time. */
  update?(seconds: number, frame: Pick<Frame, "width" | "height" | "time" | "held">): void;
  draw(frame: Frame): void;
  /** Return true for a key the piece used. Escape, and q when it is not used, go back. */
  key?(event: KeyEvent): boolean;
  /** Finished: an inline piece that has said all it has to say. */
  done?(): boolean;
  /** Text pasted into the terminal. */
  paste?(text: string): void;
}

export interface Piece {
  name: string;
  title: string;
  /** One sentence for the list. */
  about: string;
  /** What the keys and mouse do, for the hint line: "wasd move  space fire". */
  hints?: string;
  /** Rows to draw below the cursor, rather than taking the whole screen. */
  inline?: number;
  create(random: () => number): Running;
}
