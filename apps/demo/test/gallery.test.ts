import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToScreen } from "@profullstack/hqtui/testing";
import { PIECES } from "../src/gallery/index.ts";
import { seeded } from "../src/gallery/run.ts";
import type { Running } from "../src/gallery/types.ts";

function play(running: Running, width: number, height: number, frames: number) {
  const held = () => false;
  let screen = renderToScreen(() => {}, { width, height });
  for (let i = 1; i <= frames; i++) {
    const frame = { width, height, time: i / 30, held };
    running.update?.(1 / 30, frame);
    screen = renderToScreen(({ ui, theme }) => running.draw({ ui, theme, ...frame }), { width, height });
  }
  return screen;
}

for (const piece of PIECES) {
  test(`${piece.name} runs at any size`, () => {
    for (const [width, height] of [[120, 36], [60, 20], [2, 2]]) play(piece.create(seeded(1)), width, height, 20);
    assert.ok(play(piece.create(seeded(1)), 120, 36, 20).text().trim().length > 40, "it drew something");
  });

  test(`${piece.name} looks the same every time from the same seed`, () => {
    const still = () => play(piece.create(seeded(7)), 80, 24, 30).text().replace(/\d\d:\d\d(:\d\d)?/g, "");
    assert.equal(still(), still());
  });

  test(`${piece.name} answers the mouse`, () => {
    const running = piece.create(seeded(1));
    assert.equal(play(running, 100, 30, 5).drag(50, 15, 60, 18), true);
    play(running, 100, 30, 5);
  });
}

test("no two pieces share a name", () => {
  assert.equal(new Set(PIECES.map((piece) => piece.name)).size, PIECES.length);
});
