/**
 * Full-color pixels, two to a cell.
 *
 * A half block paints its top half in the foreground and its bottom half in the
 * background, so a cell is two roughly square pixels of any color. Braille gets
 * eight dots from the same cell but only one color for all of them: use that
 * for lines, and this for pictures.
 */
import type { Surface } from "../surface.ts";
import { type Color, mix, rgb } from "../color.ts";

const UPPER_HALF = 0x2580;
const SPACE = 0x20;

/** RGBA bytes, four per pixel, top row first. */
export interface PixelImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

export class PixelCanvas {
  readonly width: number;
  readonly height: number;
  /** One color per pixel, row by row. 0 is transparent. */
  readonly data: Uint32Array;

  /** `height` is in pixels: twice the rows it will cover. */
  constructor(width: number, height: number) {
    this.width = Math.max(0, Math.floor(width));
    this.height = Math.max(0, Math.floor(height));
    this.data = new Uint32Array(this.width * this.height);
  }

  clear(color: Color = 0): void {
    this.data.fill(color);
  }

  get(x: number, y: number): Color {
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return 0;
    return this.data[py * this.width + px];
  }

  /** Set one pixel. Off the canvas is ignored; `alpha` under 1 mixes with what is there. */
  set(x: number, y: number, color: Color, alpha = 1): void {
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height || alpha <= 0) return;
    const i = py * this.width + px;
    this.data[i] = alpha >= 1 || this.data[i] === 0 ? color : mix(this.data[i], color, alpha);
  }

  /** Add light: what sparks and beams do, rather than covering what is behind them. */
  add(x: number, y: number, color: Color, amount = 1): void {
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return;
    const i = py * this.width + px;
    const under = this.data[i];
    this.data[i] = rgb(
      Math.min(255, ((under >> 16) & 255) + Math.floor(((color >> 16) & 255) * amount)),
      Math.min(255, ((under >> 8) & 255) + Math.floor(((color >> 8) & 255) * amount)),
      Math.min(255, (under & 255) + Math.floor((color & 255) * amount)),
    );
  }

  fillRect(x: number, y: number, width: number, height: number, color: Color, alpha = 1): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x) + Math.floor(width));
    const y1 = Math.min(this.height, Math.floor(y) + Math.floor(height));
    for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) this.set(px, py, color, alpha);
  }

  line(x0: number, y0: number, x1: number, y1: number, color: Color, alpha = 1): void {
    if (![x0, y0, x1, y1].every(Number.isFinite)) return;
    const steps = Math.max(Math.abs(Math.floor(x1) - Math.floor(x0)), Math.abs(Math.floor(y1) - Math.floor(y0)));
    // A coordinate that ran away must not draw for a minute, off the screen.
    if (steps > (this.width + this.height) * 8) return;
    for (let i = 0; i <= steps; i++) {
      const t = steps === 0 ? 0 : i / steps;
      this.set(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, color, alpha);
    }
  }

  /** A filled disc. */
  disc(cx: number, cy: number, radius: number, color: Color, alpha = 1): void {
    if (!(radius >= 0)) return;
    const y1 = Math.min(this.height - 1, Math.floor(cy + radius));
    const x1 = Math.min(this.width - 1, Math.floor(cx + radius));
    for (let y = Math.max(0, Math.floor(cy - radius)); y <= y1; y++) {
      for (let x = Math.max(0, Math.floor(cx - radius)); x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= radius * radius) this.set(x, y, color, alpha);
      }
    }
  }

  /** Copy a picture on, scaled to fit inside the rectangle with its shape kept. */
  image(image: PixelImage, x = 0, y = 0, width = this.width, height = this.height): void {
    if (image.width <= 0 || image.height <= 0) return;
    const scale = Math.min(width / image.width, height / image.height);
    const w = Math.max(1, Math.floor(image.width * scale));
    const h = Math.max(1, Math.floor(image.height * scale));
    const left = Math.floor(x + (width - w) / 2);
    const top = Math.floor(y + (height - h) / 2);
    for (let py = 0; py < h; py++) {
      // Averaged over the source pixels each one covers: picking a single one
      // turns a shrunk photo into noise.
      const sy0 = Math.floor((py * image.height) / h);
      const sy1 = Math.max(sy0 + 1, Math.floor(((py + 1) * image.height) / h));
      for (let px = 0; px < w; px++) {
        const sx0 = Math.floor((px * image.width) / w);
        const sx1 = Math.max(sx0 + 1, Math.floor(((px + 1) * image.width) / w));
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let sy = sy0; sy < sy1; sy++) {
          for (let sx = sx0; sx < sx1; sx++) {
            const i = (sy * image.width + sx) * 4;
            const alpha = image.data[i + 3];
            r += image.data[i] * alpha;
            g += image.data[i + 1] * alpha;
            b += image.data[i + 2] * alpha;
            a += alpha;
          }
        }
        if (a === 0) continue;
        const color = rgb(Math.floor(r / a), Math.floor(g / a), Math.floor(b / a));
        this.set(left + px, top + py, color, a / (255 * (sy1 - sy0) * (sx1 - sx0)));
      }
    }
  }
}

/** Put a canvas on the screen. Transparent pixels leave the cell's background alone. */
export function drawPixels(surface: Surface, canvas: PixelCanvas, x = 0, y = 0): void {
  for (let row = 0; row * 2 < canvas.height; row++) {
    for (let col = 0; col < canvas.width; col++) {
      const top = canvas.data[row * 2 * canvas.width + col];
      const below = row * 2 + 1 < canvas.height ? canvas.data[(row * 2 + 1) * canvas.width + col] : 0;
      if (top === 0 && below === 0) continue;
      if (top === below) surface.char(x + col, y + row, SPACE, { bg: top });
      // A lower half block, rather than an upper one over a background that
      // would have to be guessed.
      else if (top === 0) surface.char(x + col, y + row, 0x2584, { fg: below });
      else surface.char(x + col, y + row, UPPER_HALF, below === 0 ? { fg: top } : { fg: top, bg: below });
    }
  }
}

/** A color for every pixel, from a function of where it is and when. */
export type Shader = (x: number, y: number, time: number, width: number, height: number) => Color;

export function drawShader(surface: Surface, time: number, shader: Shader): void {
  const canvas = new PixelCanvas(surface.width, surface.height * 2);
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      canvas.data[y * canvas.width + x] = shader(x, y, time, canvas.width, canvas.height);
    }
  }
  drawPixels(surface, canvas);
}

// ------------------------------------------------------------------- sprites

export interface Sprite {
  width: number;
  height: number;
  /** Row by row; 0 is transparent. */
  data: Color[];
}

/**
 * Pixel art from text: each character is looked up in the palette, and one that
 * is not in it (a space, usually) is transparent.
 */
export function createSprite(rows: string[], palette: Record<string, Color>): Sprite {
  const width = Math.max(0, ...rows.map((row) => row.length));
  const data: Color[] = [];
  for (const row of rows) for (let x = 0; x < width; x++) data.push(palette[row[x]] ?? 0);
  return { width, height: rows.length, data };
}

export function drawSprite(canvas: PixelCanvas, sprite: Sprite, x: number, y: number, flip = false): void {
  const left = Math.floor(x + 0.5);
  const top = Math.floor(y + 0.5);
  for (let sy = 0; sy < sprite.height; sy++) {
    for (let sx = 0; sx < sprite.width; sx++) {
      const color = sprite.data[sy * sprite.width + (flip ? sprite.width - 1 - sx : sx)];
      if (color !== 0) canvas.set(left + sx, top + sy, color);
    }
  }
}

// -------------------------------------------------------------------- tilemap

export interface Tile {
  /** Drawn in every cell of the tile's kind. Without one the tile is empty. */
  color?: Color;
  sprite?: Sprite;
  solid?: boolean;
}

/** A box in pixels, for things that move. */
export interface Body {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Which sides of a body ran into something. */
export const Hit = { none: 0, left: 1, right: 2, top: 4, bottom: 8 } as const;

export class Tilemap {
  readonly columns: number;
  readonly rows: number;
  readonly tiles: Record<string, Tile>;
  /** Pixels to a side. */
  readonly size: number;
  private cells: string[][];

  /** A map drawn as text, one character to a tile, `size` pixels to a side. */
  constructor(rows: string[], tiles: Record<string, Tile>, size = 8) {
    this.tiles = tiles;
    this.size = size;
    this.rows = rows.length;
    this.columns = Math.max(0, ...rows.map((row) => row.length));
    this.cells = rows.map((row) => row.padEnd(this.columns, " ").split(""));
  }

  get(column: number, row: number): string {
    return this.cells[row]?.[column] ?? " ";
  }

  set(column: number, row: number, tile: string): void {
    if (this.cells[row]?.[column] !== undefined) this.cells[row][column] = tile;
  }

  /** Every place a tile appears, for spawning what the map marks. */
  find(tile: string): { column: number; row: number }[] {
    const out: { column: number; row: number }[] = [];
    this.cells.forEach((cells, row) => cells.forEach((cell, column) => {
      if (cell === tile) out.push({ column, row });
    }));
    return out;
  }

  solid(column: number, row: number): boolean {
    return this.tiles[this.get(column, row)]?.solid ?? false;
  }

  /** Whether a body overlaps any tile of this kind. */
  touches(body: Body, tile: string): boolean {
    return this.over(body, (column, row) => this.get(column, row) === tile);
  }

  private over(body: Body, test: (column: number, row: number) => boolean): boolean {
    const x1 = Math.ceil((body.x + body.width) / this.size);
    const y1 = Math.ceil((body.y + body.height) / this.size);
    for (let row = Math.floor(body.y / this.size); row < y1; row++) {
      for (let column = Math.floor(body.x / this.size); column < x1; column++) {
        if (test(column, row)) return true;
      }
    }
    return false;
  }

  /**
   * Move a body, stopping it at solid tiles. One axis at a time, so running
   * into a wall while falling slides down it. Returns the sides it hit.
   */
  move(body: Body, dx: number, dy: number): number {
    let hit: number = Hit.none;
    const solid = (): boolean => this.over(body, (column, row) => this.solid(column, row));
    // In steps no longer than a tile, or something fast passes through a wall.
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / this.size));
    const { x, y } = body;
    for (let i = 0; i < steps; i++) {
      if (dx !== 0 && !(hit & (Hit.left | Hit.right))) {
        body.x = x + (dx * (i + 1)) / steps;
        if (solid()) {
          body.x = dx > 0
            ? Math.ceil((body.x + body.width) / this.size - 1) * this.size - body.width
            : (Math.floor(body.x / this.size) + 1) * this.size;
          hit |= dx > 0 ? Hit.right : Hit.left;
        }
      }
      if (dy !== 0 && !(hit & (Hit.top | Hit.bottom))) {
        body.y = y + (dy * (i + 1)) / steps;
        if (solid()) {
          body.y = dy > 0
            ? Math.ceil((body.y + body.height) / this.size - 1) * this.size - body.height
            : (Math.floor(body.y / this.size) + 1) * this.size;
          hit |= dy > 0 ? Hit.bottom : Hit.top;
        }
      }
    }
    return hit;
  }

  /** Draw what the camera can see. `x` and `y` are the canvas's top-left on the map. */
  draw(canvas: PixelCanvas, x = 0, y = 0): void {
    const ox = Math.floor(x + 0.5);
    const oy = Math.floor(y + 0.5);
    for (let row = Math.floor(oy / this.size); row * this.size < oy + canvas.height; row++) {
      for (let column = Math.floor(ox / this.size); column * this.size < ox + canvas.width; column++) {
        const tile = this.tiles[this.get(column, row)];
        if (!tile) continue;
        const left = column * this.size - ox;
        const top = row * this.size - oy;
        if (tile.color !== undefined) canvas.fillRect(left, top, this.size, this.size, tile.color);
        if (tile.sprite) drawSprite(canvas, tile.sprite, left, top);
      }
    }
  }

  /** Where to put a view so a point is in the middle of it, without showing past the edges. */
  follow(x: number, y: number, width: number, height: number): { x: number; y: number } {
    const clamp = (value: number, most: number): number => Math.max(0, Math.min(value, Math.max(0, most)));
    return {
      x: clamp(x - width / 2, this.columns * this.size - width),
      y: clamp(y - height / 2, this.rows * this.size - height),
    };
  }
}

/** Do two bodies overlap? */
export function overlaps(a: Body, b: Body): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
