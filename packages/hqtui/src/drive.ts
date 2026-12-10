/** Working an app from code: what the test app and the agent server both do. */
import type { App } from "./app.ts";
import { parseKey, type MouseEvent } from "./input.ts";

export function pressKey(app: App, key: string): void {
  app.send(parseKey(key));
  app.settle();
}

export function typeText(app: App, text: string): void {
  for (const char of text) {
    app.send(parseKey(char === "\n" || char === "\r" ? "enter" : char === "\t" ? "tab" : char));
    // Each key sees what the one before it did.
    app.settle();
  }
}

export function pasteText(app: App, text: string): void {
  app.send({ type: "paste", text });
  app.settle();
}

export type MouseButton = "left" | "middle" | "right";

function mouse(app: App, action: MouseEvent["action"], x: number, y: number, button: MouseEvent["button"], scroll = 0): void {
  app.send({ type: "mouse", action, button, x, y, scroll, clicks: 1, ctrl: false, alt: false, shift: false });
}

export function clickAt(app: App, x: number, y: number, button: MouseButton = "left", clicks = 1): void {
  for (let i = 0; i < clicks; i++) {
    mouse(app, "press", x, y, button);
    mouse(app, "release", x, y, button);
    app.settle();
  }
}

export function dragBetween(app: App, x: number, y: number, toX: number, toY: number): void {
  mouse(app, "press", x, y, "left");
  app.settle();
  mouse(app, "drag", toX, toY, "left");
  app.settle();
  mouse(app, "release", toX, toY, "left");
  app.settle();
}

export function scrollAt(app: App, x: number, y: number, delta: number): void {
  for (let i = 0; i < Math.abs(delta); i++) mouse(app, "scroll", x, y, "none", Math.sign(delta));
  app.settle();
}

export function hoverAt(app: App, x: number, y: number): void {
  mouse(app, "move", x, y, "none");
  app.settle();
}

/** The screen as text, a string per row, without trailing spaces. */
export function screenLines(app: App): string[] {
  const buffer = app.frameBuffer;
  return Array.from({ length: buffer.height }, (_, y) => buffer.rowText(y).replace(/\s+$/, ""));
}
