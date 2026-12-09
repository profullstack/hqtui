import { test } from "node:test";
import assert from "node:assert/strict";
import { FixedStep, Spring, Transition, easings } from "../src/motion.ts";

test("a spring arrives, and knows when it has", () => {
  const spring = new Spring(0).to(10);
  for (let i = 0; i < 120; i++) spring.update(1 / 60);
  assert.equal(spring.value, 10);
  assert.equal(spring.moving, false);
});

test("a spring lands in the same place at any frame rate", () => {
  const at = (fps: number) => {
    const spring = new Spring(0).to(100);
    for (let i = 0; i < fps / 5; i++) spring.update(1 / fps);
    return spring.value;
  };
  assert.ok(Math.abs(at(60) - at(15)) < 0.5, `${at(60)} and ${at(15)}`);
});

test("a spring keeps its speed when it is sent somewhere else", () => {
  const spring = new Spring(0).to(10);
  for (let i = 0; i < 6; i++) spring.update(1 / 60);
  const before = spring.velocity;
  spring.to(-10).update(1 / 240);
  assert.ok(before > 0 && spring.velocity > 0);
});

test("a stiff spring survives a stalled app", () => {
  const spring = new Spring(0, { stiffness: 2000, damping: 5 }).to(1);
  for (let i = 0; i < 20; i++) spring.update(3600);
  assert.ok(Number.isFinite(spring.value));
  assert.ok(Math.abs(spring.value - 1) < 2);
});

test("a transition takes exactly its duration", () => {
  const move = new Transition(0, { duration: 1, easing: "linear" }).to(10);
  assert.equal(move.update(0.5), 5);
  assert.equal(move.moving, true);
  assert.equal(move.update(0.5), 10);
  assert.equal(move.moving, false);
});

test("asking a transition for where it is already going does not restart it", () => {
  const move = new Transition(0, { duration: 1, easing: "linear" }).to(10);
  move.update(0.5);
  move.to(10);
  assert.equal(move.update(0.25), 7.5);
});

test("a transition with no duration is a jump", () => {
  assert.equal(new Transition(0, { duration: 0 }).to(3).update(0), 3);
});

test("easings start at 0 and end at 1", () => {
  for (const ease of Object.values(easings)) {
    assert.equal(ease(0), 0);
    assert.equal(ease(1), 1);
  }
});

test("a fixed step ticks at its own rate and does not replay a stall", () => {
  let ticks = 0;
  const clock = new FixedStep(() => { ticks++; }, 60);
  for (let i = 0; i < 10; i++) clock.update(1 / 30);
  assert.ok(ticks === 19 || ticks === 20, String(ticks));
  ticks = 0;
  clock.update(60);
  assert.ok(ticks <= 16, String(ticks));
});
