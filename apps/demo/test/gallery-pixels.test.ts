import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToScreen, type RenderedScreen } from "@profullstack/hqtui/testing";
import type { KeyEvent } from "@profullstack/hqtui";
import { seeded } from "../src/gallery/run.ts";
import type { Piece, Running } from "../src/gallery/types.ts";
import { fireworks } from "../src/gallery/fireworks.ts";
import { globe } from "../src/gallery/globe.ts";
import { ink } from "../src/gallery/ink.ts";
import { koi } from "../src/gallery/koi.ts";
import { radar } from "../src/gallery/radar.ts";
import { shooter } from "../src/gallery/shooter.ts";
import { runner } from "../src/gallery/runner.ts";

const SIZES = [[120, 36], [60, 20], [200, 60], [2, 2], [1, 1], [30, 1]];
const press = (key: string): KeyEvent => ({ type: "key", name: key, key, ctrl: false, alt: false, shift: false, raw: key });

/** A piece being played, one thirtieth of a second at a time. */
class Player {
  running: Running;
  width: number;
  height: number;
  frames = 0;
  down = new Set<string>();

  constructor(piece: Piece, width = 100, height = 30) {
    this.running = piece.create(seeded(3));
    this.width = width;
    this.height = height;
  }

  play(frames: number): RenderedScreen {
    let screen = renderToScreen(() => {}, { width: this.width, height: this.height });
    for (let i = 0; i < frames; i++) {
      const frame = { width: this.width, height: this.height, time: ++this.frames / 30, held: (key: string) => this.down.has(key) };
      this.running.update?.(1 / 30, frame);
      screen = renderToScreen(({ ui, theme }) => this.running.draw({ ui, theme, ...frame }), { width: this.width, height: this.height });
    }
    return screen;
  }
}

/** Every color on the screen, which for a picture is all there is. */
const picture = (screen: RenderedScreen): string => `${screen.text()}${screen.buffer.fg}${screen.buffer.bg}`;

/** Two copies, played alike except that something is done to one of them: do they end up different? */
function differs(piece: Piece, act: (player: Player, screen: RenderedScreen) => void, after = 20, before = 10): boolean {
  const left = alone(piece, before);
  const right = alone(piece, before);
  act(right.player, right.screen);
  return picture(left.player.play(after)) !== picture(right.player.play(after));
}

function alone(piece: Piece, frames: number): { player: Player; screen: RenderedScreen } {
  const player = new Player(piece);
  return { player, screen: player.play(frames) };
}

const PIECES: Piece[] = [fireworks, koi, globe, ink, radar, shooter, runner];

for (const piece of PIECES) {
  test(`${piece.name} draws at any size, and through a resize`, () => {
    const player = new Player(piece);
    for (const [width, height] of SIZES) {
      player.width = width;
      player.height = height;
      player.play(20);
      const fresh = new Player(piece, width, height);
      const screen = fresh.play(5);
      screen.click(0, 0);
      fresh.play(115);
    }
  });

  test(`${piece.name} is the same picture from the same seed`, () => {
    assert.equal(differs(piece, () => {}, 40), false);
  });

  test(`${piece.name} answers the pointer`, () => {
    assert.equal(differs(piece, (_player, screen) => screen.drag(50, 12, 58, 15)), true);
  });

  test(`${piece.name} leaves q and escape to the runner`, () => {
    const { player } = alone(piece, 2);
    for (const key of ["q", "escape"]) assert.equal(player.running.key?.(press(key)) ?? false, false);
  });
}

test("fireworks: space launches one", () => {
  assert.equal(differs(fireworks, (player) => assert.equal(player.running.key?.(press("space")), true)), true);
});

test("koi: the fish come to what is dropped for them", () => {
  const eats = (player: Player, screen: RenderedScreen): void => assert.equal(screen.click(50, 15), true, String(player.frames));
  assert.equal(differs(koi, eats, 60), true);
});

test("globe: space deploys to all six regions, and they all get it", () => {
  const player = new Player(globe);
  player.play(5);
  player.running.key?.(press("space"));
  assert.ok(player.play(20).contains("0 of 6 regions"));
  assert.ok(player.play(160).contains("live everywhere"));
});

test("globe: a drag turns it, and letting go leaves it turning", () => {
  const { player, screen } = alone(globe, 5);
  const before = picture(screen);
  screen.drag(40, 15, 20, 15);
  assert.notEqual(picture(player.play(1)), before);
});

test("ink: a hover stirs it, and c cleans the paper", () => {
  const stir = (_player: Player, screen: RenderedScreen): void => {
    screen.hover(30, 10);
    screen.hover(50, 20);
  };
  assert.equal(differs(ink, stir, 10, 60), true);
  const { player, screen } = alone(ink, 60);
  const colors = new Set(screen.buffer.bg).size;
  assert.equal(player.running.key?.(press("c")), true);
  assert.ok(new Set(player.play(1).buffer.bg).size < colors / 2, "nothing left but paper");
});

test("radar: the arrows change how far it sees, and space brings lightning", () => {
  const player = new Player(radar);
  assert.ok(player.play(2).contains("100 km"));
  player.running.key?.(press("up"));
  assert.ok(player.play(1).contains("160 km"));
  const strikes = (): number => Number(/strikes +(\d+)/.exec(player.play(1).text())?.[1]);
  const before = strikes();
  player.running.key?.(press("space"));
  assert.ok(strikes() > before);
});

test("shooter: held keys walk and turn", () => {
  for (const key of ["w", "s", "a", "d"]) {
    assert.equal(differs(shooter, (player) => player.down.add(key)), true, key);
  }
});

test("shooter: what is shot is worth something", () => {
  const { player } = alone(shooter, 2);
  player.down.add("space");
  // Round and round, firing: something is bound to be in the way.
  player.down.add("d");
  assert.ok(Number(player.play(200).text().match(/\d{5}/)?.[0]) > 0);
});

test("runner: the arrows dodge", () => {
  for (const key of ["left", "right"]) {
    assert.equal(differs(runner, (player) => assert.equal(player.running.key?.(press(key)), true)), true, key);
  }
});

test("runner: standing in the way ends it, and space starts it over", () => {
  const player = new Player(runner);
  let screen = player.play(1);
  for (let i = 0; i < 100 && !screen.contains("connection reset"); i++) screen = player.play(30);
  assert.ok(screen.contains("connection reset"), "nobody runs forever without dodging");
  player.play(30);
  player.running.key?.(press("space"));
  screen = player.play(2);
  assert.equal(screen.contains("connection reset"), false);
  assert.match(screen.line(1), /\b0 m .*best [1-9]/);
});
