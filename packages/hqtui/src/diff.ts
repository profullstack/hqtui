import { FrameBuffer } from "./buffer.ts";
import { Attr } from "./buffer.ts";
import type { Capabilities } from "./capabilities.ts";
import { DEFAULT_COLOR, type Color, blue, green, grayscale, paletteIndex, red, to16, to256 } from "./color.ts";
import {
  CSI, ESC, bg16, bg256, bgDefault, bgTrue, fg16, fg256, fgDefault, fgTrue, moveDown, moveTo,
  moveToColumn, moveRight, moveUp,
} from "./ansi.ts";
import { CONTINUATION, cellText, cellWidth } from "./unicode.ts";

/**
 * Rewriting up to this many unchanged cells is cheaper than the escape sequence
 * needed to jump over them, so neighbouring dirty spans get merged.
 */
const GAP_MERGE = 5;

interface TerminalState {
  x: number;
  y: number;
  /** False after anything that makes the cursor position unknowable. */
  known: boolean;
  fg: Color;
  bg: Color;
  attrs: number;
}

export interface EncodeResult {
  /** The bytes to hand to stdout. */
  output: string;
  changedCells: number;
  /** Rows that contained at least one change. */
  dirtyRows: number;
}

export interface EncoderOptions {
  colors?: Capabilities["colors"];
  /** Drain all color, keeping attributes. */
  monochrome?: boolean;
  /**
   * Where cell (0, 0) of the buffer sits on the screen. For a viewport that
   * owns a fixed region of somebody else's terminal rather than the whole of
   * one.
   */
  origin?: { x: number; y: number };
  /**
   * Address cells relative to wherever the cursor is when `encode` is called,
   * rather than by absolute screen coordinates.
   *
   * An inline viewport has no absolute coordinates it can trust: it does not
   * know which screen row it starts on, and the terminal can scroll it upwards
   * at any moment without saying so. The caller parks the cursor at the
   * viewport's top-left before each frame and everything is measured from
   * there.
   */
  relative?: boolean;
}

/** Rows compared at a time when looking for something to do. */
const BLOCK = 8;

type Cells = Uint32Array | Uint16Array;

/**
 * The same bytes? Where there is a Buffer this is memcmp, many times faster
 * than a loop. A browser has none and gets the loop.
 */
function sameCells(a: Cells, b: Cells, from: number, to: number): boolean {
  if (typeof Buffer !== "undefined") {
    const size = a.BYTES_PER_ELEMENT;
    const x = Buffer.from(a.buffer as ArrayBuffer, a.byteOffset + from * size, (to - from) * size);
    const y = Buffer.from(b.buffer as ArrayBuffer, b.byteOffset + from * size, (to - from) * size);
    return x.equals(y);
  }
  for (let i = from; i < to; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Turns two framebuffers into the smallest practical stream of escape sequences.
 * It keeps a model of the terminal's current pen so no redundant SGR is emitted.
 */
export class Encoder {
  private state: TerminalState = { x: -1, y: -1, known: false, fg: DEFAULT_COLOR, bg: DEFAULT_COLOR, attrs: 0 };
  private parts: string[] = [];
  /** Plain characters waiting to go out in one piece. */
  private run = new Uint16Array(0);
  /** SGR for a color, kept because a screen uses a handful and repeats them. */
  private fgCache = new Map<Color, string>();
  private bgCache = new Map<Color, string>();
  private cachedColors: Capabilities["colors"] | undefined;
  private cachedMono = false;
  colors: Capabilities["colors"];
  monochrome: boolean;
  /** Screen position of buffer cell (0, 0). Ignored when `relative`. */
  origin: { x: number; y: number };
  relative: boolean;

  constructor(options: EncoderOptions = {}) {
    this.colors = options.colors ?? "truecolor";
    this.monochrome = options.monochrome ?? false;
    this.origin = options.origin ?? { x: 0, y: 0 };
    this.relative = options.relative ?? false;
  }

  /** Forget what we believe about the terminal; the next write re-states everything. */
  invalidateState(): void {
    this.state = { x: -1, y: -1, known: false, fg: DEFAULT_COLOR, bg: DEFAULT_COLOR, attrs: 0 };
    this.parts.push(`${CSI}0m`);
  }

  private fgSeq(c: Color): string {
    if (this.colors === "none") return "";
    if (c === DEFAULT_COLOR) return fgDefault;
    // An explicit palette entry is sent as one: as truecolor it would come out
    // as rgb(0,0,index). Kitty image placeholders rely on the index arriving intact.
    const index = this.monochrome || this.colors === "ansi16" ? undefined : paletteIndex(c);
    if (index !== undefined) return fg256(index);
    const col = this.monochrome ? grayscale(c) : c;
    if (this.colors === "truecolor") return fgTrue(red(col), green(col), blue(col));
    if (this.colors === "ansi256") return fg256(to256(col));
    return fg16(to16(col));
  }

  private bgSeq(c: Color): string {
    if (this.colors === "none") return "";
    if (c === DEFAULT_COLOR) return bgDefault;
    // An explicit palette entry is sent as one: as truecolor it would come out
    // as rgb(0,0,index). Kitty image placeholders rely on the index arriving intact.
    const index = this.monochrome || this.colors === "ansi16" ? undefined : paletteIndex(c);
    if (index !== undefined) return bg256(index);
    const col = this.monochrome ? grayscale(c) : c;
    if (this.colors === "truecolor") return bgTrue(red(col), green(col), blue(col));
    if (this.colors === "ansi256") return bg256(to256(col));
    return bg16(to16(col));
  }

  /** The first `length` characters of the run, as text. */
  private take(length: number): string {
    // In pieces: a call takes only so many arguments.
    if (length <= 4096) return String.fromCharCode.apply(null, this.run.subarray(0, length) as unknown as number[]);
    let out = "";
    for (let i = 0; i < length; i += 4096) {
      out += String.fromCharCode.apply(null, this.run.subarray(i, Math.min(length, i + 4096)) as unknown as number[]);
    }
    return out;
  }

  private cachedFg(c: Color): string {
    let seq = this.fgCache.get(c);
    if (seq === undefined) {
      if (this.fgCache.size >= 1024) this.fgCache.clear();
      this.fgCache.set(c, (seq = this.fgSeq(c)));
    }
    return seq;
  }

  private cachedBg(c: Color): string {
    let seq = this.bgCache.get(c);
    if (seq === undefined) {
      if (this.bgCache.size >= 1024) this.bgCache.clear();
      this.bgCache.set(c, (seq = this.bgSeq(c)));
    }
    return seq;
  }

  private applyStyle(fg: Color, bg: Color, attrs: number): void {
    const s = this.state;
    if (s.fg === fg && s.bg === bg && s.attrs === attrs) return;

    // Attributes can only be added cheaply; removing one means a full reset.
    const removed = s.attrs & ~attrs;
    if (removed !== 0) {
      this.parts.push(`${CSI}0m`);
      s.attrs = 0;
      s.fg = DEFAULT_COLOR;
      s.bg = DEFAULT_COLOR;
    }

    const added = attrs & ~s.attrs;
    if (added !== 0) {
      const codes: number[] = [];
      if (added & Attr.Bold) codes.push(1);
      if (added & Attr.Dim) codes.push(2);
      if (added & Attr.Italic) codes.push(3);
      if (added & Attr.Underline) codes.push(4);
      if (added & Attr.Blink) codes.push(5);
      if (added & Attr.Reverse) codes.push(7);
      if (added & Attr.Strike) codes.push(9);
      if (codes.length) this.parts.push(`${CSI}${codes.join(";")}m`);
      s.attrs = attrs;
    }

    if (s.fg !== fg) {
      this.parts.push(this.cachedFg(fg));
      s.fg = fg;
    }
    if (s.bg !== bg) {
      this.parts.push(this.cachedBg(bg));
      s.bg = bg;
    }
  }

  private moveCursor(x: number, y: number): void {
    const s = this.state;
    // A carriage return goes to column 0 of the screen, not of the viewport,
    // so it is only the same thing when the viewport starts there.
    const home = this.relative ? 0 : this.origin.x;
    if (s.known && s.y === y) {
      if (s.x === x) return;
      if (x > s.x && x - s.x <= 3) {
        // Short hop: cheaper than a full CUP, and never repaints cells.
        this.parts.push(moveRight(x - s.x));
      } else if (x === 0 && home === 0) {
        this.parts.push("\r");
      } else if (this.relative) {
        this.parts.push("\r" + moveRight(x));
      } else {
        this.parts.push(moveToColumn(x + this.origin.x));
      }
    } else if (this.relative) {
      // Relative mode has no absolute coordinate to jump to, so it walks: down
      // or up to the row, then back to the left edge and across. Where the
      // cursor is no longer trusted -- writing a row's last column leaves it in
      // the terminal's pending-wrap limbo -- it goes back to the saved anchor
      // and walks from there, which is exact whatever the terminal did.
      if (s.known) {
        this.parts.push(y > s.y ? moveDown(y - s.y) : moveUp(s.y - y));
      } else {
        // Restore, and re-save: in some terminals DECRC pops the saved
        // position rather than peeking at it, and a second restore against one
        // save sends the cursor home instead. Restoring also brings back the
        // saved pen, which is the default one, so the style model has to admit
        // it no longer knows what is in force.
        this.parts.push(`${ESC}8${ESC}7`, moveDown(y));
        s.fg = DEFAULT_COLOR;
        s.bg = DEFAULT_COLOR;
        s.attrs = 0;
      }
      this.parts.push(x === 0 ? "\r" : "\r" + moveRight(x));
    } else {
      this.parts.push(moveTo(x + this.origin.x, y + this.origin.y));
    }
    s.x = x;
    s.y = y;
    s.known = true;
  }

  /**
   * Encode the difference between `prev` and `next`.
   * Pass `full` to repaint every cell (first frame, resize, or after a redraw request).
   */
  encode(prev: FrameBuffer, next: FrameBuffer, full = false): EncodeResult {
    this.parts.length = 0;
    let changed = 0;
    let dirtyRows = 0;

    const w = next.width;
    const h = next.height;
    const sameSize = prev.width === w && prev.height === h;
    const repaint = full || !sameSize;
    if (repaint) this.invalidateState();
    // The caller parks the cursor at the viewport's top-left before every frame in
    // relative mode, so that is where the walk starts from.
    if (this.relative) {
      this.state.x = 0;
      this.state.y = 0;
      this.state.known = true;
      // Getting there meant a DECRC, which brought the saved pen back with it.
      this.state.fg = DEFAULT_COLOR;
      this.state.bg = DEFAULT_COLOR;
      this.state.attrs = 0;
    }

    const nc = next.chars;
    const nf = next.fg;
    const nb = next.bg;
    const na = next.attrs;
    const pc = prev.chars;
    const pf = prev.fg;
    const pb = prev.bg;
    const pa = prev.attrs;

    if (this.cachedColors !== this.colors || this.cachedMono !== this.monochrome) {
      this.cachedColors = this.colors;
      this.cachedMono = this.monochrome;
      this.fgCache.clear();
      this.bgCache.clear();
    }

    let restyled = true;
    if (this.run.length < w) this.run = new Uint16Array(w);
    const run = this.run;
    for (let y = 0; y < h; y++) {
      const rowStart = y * w;
      if (!repaint && y % BLOCK === 0) {
        const to = Math.min(h, y + BLOCK) * w;
        // Often only the text moved: then the colors need no second look.
        restyled = !(sameCells(nb, pb, rowStart, to)
          && sameCells(nf, pf, rowStart, to) && sameCells(na, pa, rowStart, to));
        if (!restyled && sameCells(nc, pc, rowStart, to)) {
          y += BLOCK - 1;
          continue;
        }
      }
      let x = 0;
      let rowDirty = false;

      while (x < w) {
        const i = rowStart + x;
        const dirty =
          repaint || nc[i] !== pc[i] || (restyled && (nf[i] !== pf[i] || nb[i] !== pb[i] || na[i] !== pa[i]));
        if (!dirty) {
          x++;
          continue;
        }

        // Walk left onto the lead cell if we landed on a wide char's tail.
        let start = x;
        while (start > 0 && nc[rowStart + start] === CONTINUATION) start--;

        // Extend the run while cells are dirty, tolerating short clean gaps.
        let end = start;
        let clean = 0;
        let probe = start;
        if (repaint) {
          end = w - 1;
          probe = w;
        }
        while (probe < w) {
          const j = rowStart + probe;
          const d = repaint || nc[j] !== pc[j] || (restyled && (nf[j] !== pf[j] || nb[j] !== pb[j] || na[j] !== pa[j]));
          if (d) {
            end = probe;
            clean = 0;
            if (!repaint && nc[j] !== CONTINUATION) changed++;
          } else {
            clean++;
            if (clean > GAP_MERGE) break;
          }
          probe++;
        }

        this.moveCursor(start, y);
        const state = this.state;
        let length = 0;
        for (let cx = start; cx <= end; cx++) {
          const j = rowStart + cx;
          const value = nc[j];
          if (value === CONTINUATION) continue; // emitted with its lead cell
          const fg = nf[j];
          const bg = nb[j];
          const attrs = na[j];
          if (fg !== state.fg || bg !== state.bg || attrs !== state.attrs) {
            if (length > 0) this.parts.push(this.take(length));
            length = 0;
            this.applyStyle(fg, bg, attrs);
          }
          if (value < 0x7f) {
            run[length++] = value < 0x20 ? 32 : value;
            state.x++;
          } else {
            if (length > 0) this.parts.push(this.take(length));
            length = 0;
            this.parts.push(cellText(value));
            state.x += value < 0x300 ? 1 : Math.max(1, cellWidth(value));
          }
          // Outside a repaint the scan above already counted.
          if (repaint && (nc[j] !== pc[j] || (nf[j] !== pf[j] || nb[j] !== pb[j] || na[j] !== pa[j]))) changed++;
        }
        if (length > 0) this.parts.push(this.take(length));
        // Writing the final column may have triggered autowrap; stop trusting x.
        if (this.state.x >= w) this.state.known = false;
        rowDirty = true;
        x = end + 1;
      }
      if (rowDirty) dirtyRows++;
    }

    return { output: this.parts.join(""), changedCells: changed, dirtyRows };
  }
}

/**
 * One string per row, styled but never positioned.
 *
 * For output that is printed rather than painted: the lines an inline viewport
 * pushes up into the user's scrollback, which the terminal lays out itself and
 * which must therefore carry no cursor movement at all. Trailing blanks are
 * dropped so a finished line does not paint a bar of background across the
 * width of the terminal, and each row ends by putting the pen back.
 */
export function encodeRows(buffer: FrameBuffer, options: EncoderOptions = {}): string[] {
  const encoder = new Encoder({ ...options, origin: { x: 0, y: 0 }, relative: false });
  const width = buffer.width;
  const row = new FrameBuffer(width, 1);
  const blank = new FrameBuffer(-1, -1);
  const rows: string[] = [];
  for (let y = 0; y < buffer.height; y++) {
    const from = y * width;
    row.chars.set(buffer.chars.subarray(from, from + width));
    row.fg.set(buffer.fg.subarray(from, from + width));
    row.bg.set(buffer.bg.subarray(from, from + width));
    row.attrs.set(buffer.attrs.subarray(from, from + width));
    encoder.invalidateState();
    // The row is encoded as row 0 of a one-row buffer, so the only positioning
    // in it is the jump home. Dropping that leaves the styling, which is all a
    // printed line may carry.
    const line = encoder.encode(blank, row, true).output.replace(`${CSI}1;1H`, "");
    rows.push(line.replace(/[ ]+$/, "") + `${CSI}0m`);
  }
  return rows;
}

/** One-shot encode of a whole buffer, e.g. for `renderToAnsi` in tests. */
export function encodeFull(buffer: FrameBuffer, options: EncoderOptions = {}): string {
  const encoder = new Encoder(options);
  const empty = { ...buffer, width: -1, height: -1 } as FrameBuffer;
  return encoder.encode(empty, buffer, true).output;
}
