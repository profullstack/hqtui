import { test } from "node:test";
import assert from "node:assert/strict";
import { rgb } from "../src/color.ts";
import { Hit, PixelCanvas, Tilemap, createSprite, drawSprite, overlaps } from "../src/graphics/pixels.ts";
import { renderToScreen } from "../src/testing.ts";

const RED = rgb(255, 0, 0);
const BLUE = rgb(0, 0, 255);

test("two pixels make a cell", () => {
  const screen = renderToScreen(({ ui }) => {
    ui.pixels((px) => {
      assert.deepEqual([px.width, px.height], [4, 4]);
      px.set(0, 0, RED);
      px.set(0, 1, BLUE);
      px.set(1, 1, BLUE);
      px.set(2, 0, RED);
      px.set(2, 1, RED);
    });
  }, { width: 4, height: 2 });
  assert.deepEqual([screen.cell(0, 0).char, screen.cell(0, 0).fg, screen.cell(0, 0).bg], ["▀", RED, BLUE]);
  assert.deepEqual([screen.cell(1, 0).char, screen.cell(1, 0).fg], ["▄", BLUE]);
  assert.equal(screen.cell(2, 0).bg, RED);
  assert.equal(screen.cell(3, 1).char, " ");
});

test("drawing off the canvas, or nowhere, is harmless", () => {
  const px = new PixelCanvas(4, 4);
  px.set(-1, 99, RED);
  px.line(-1e9, NaN, Infinity, 5, RED);
  px.disc(2, 2, NaN, RED);
  px.disc(2, 2, 1e9, RED);
  px.fillRect(-5, -5, 100, 100, BLUE);
  assert.ok(px.data.every((c) => c === BLUE));
  assert.equal(new PixelCanvas(-3, NaN).data.length, 0);
});

test("light adds up", () => {
  const px = new PixelCanvas(1, 1);
  px.add(0, 0, rgb(200, 10, 0));
  px.add(0, 0, rgb(200, 10, 0));
  assert.equal(px.get(0, 0), rgb(255, 20, 0));
});

test("a picture keeps its shape, and what is transparent stays so", () => {
  const px = new PixelCanvas(8, 4);
  px.image({ width: 2, height: 2, data: new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]) });
  assert.equal(px.get(0, 0), 0, "the sides are empty");
  assert.equal(px.get(2, 0), RED);
  assert.equal(px.get(2, 3), 0, "the transparent corner");
  assert.equal(px.get(5, 3), RED);
});

test("a sprite is drawn from text, and can face the other way", () => {
  const sprite = createSprite(["r ", "rb"], { r: RED, b: BLUE });
  const px = new PixelCanvas(4, 2);
  drawSprite(px, sprite, 0, 0);
  drawSprite(px, sprite, 2, 0, true);
  assert.deepEqual([...px.data], [RED, 0, 0, RED, RED, BLUE, BLUE, RED]);
});

const map = new Tilemap(["#####", "#   #", "# @ #", "#####"], { "#": { solid: true, color: BLUE } }, 8);

test("a body stops at a wall and slides along it", () => {
  const body = { x: 16, y: 10, width: 6, height: 6 };
  assert.equal(map.move(body, 50, 3), Hit.right);
  assert.deepEqual([body.x, body.y], [26, 13]);
  assert.equal(map.move(body, -100, 0), Hit.left);
  assert.equal(body.x, 8);
  assert.equal(map.move(body, 0, 500) & Hit.bottom, Hit.bottom, "fast does not mean through");
  assert.equal(body.y, 18);
  assert.equal(map.move(body, 1, 0), Hit.none, "standing on the floor is not being stuck in it");
});

test("a map knows what is where", () => {
  assert.deepEqual(map.find("@"), [{ column: 2, row: 2 }]);
  assert.equal(map.touches({ x: 14, y: 14, width: 4, height: 4 }, "@"), true);
  assert.deepEqual(map.follow(0, 0, 16, 16), { x: 0, y: 0 });
  assert.deepEqual(map.follow(99, 99, 16, 16), { x: 24, y: 16 });
  assert.deepEqual(map.follow(0, 0, 400, 400), { x: 0, y: 0 });
  assert.equal(overlaps({ x: 0, y: 0, width: 2, height: 2 }, { x: 2, y: 0, width: 2, height: 2 }), false);
});

test("a shader colors every pixel, and stands still when asked to", () => {
  const times: number[] = [];
  renderToScreen(({ ui }) => {
    ui.shader((x, y, time) => {
      times.push(time);
      return rgb(x, y, 0);
    });
  }, { width: 3, height: 2, elapsed: 5000, reducedMotion: true });
  assert.equal(times.length, 12);
  assert.ok(times.every((t) => t === 0));
});
