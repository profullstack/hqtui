/**
 * Movement: springs, timed transitions and a fixed-rate clock.
 *
 * None of these own a timer. They are numbers that move when you call `update`
 * with the seconds that have passed, so an app decides when to draw and a test
 * decides what time it is. While one is `moving`, ask for another frame:
 *
 *   x.to(target);
 *   x.update(dt);
 *   if (x.moving) app.invalidate();
 */

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

export type Easing = (t: number) => number;

export const easings = {
  linear: (t: number) => t,
  easeIn: (t: number) => t * t * t,
  easeOut: (t: number) => 1 - (1 - t) * (1 - t) * (1 - t),
  easeInOut: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - ((2 - 2 * t) * (2 - 2 * t) * (2 - 2 * t)) / 2),
} satisfies Record<string, Easing>;

export type EasingName = keyof typeof easings;

export interface SpringOptions {
  /** How hard it pulls. Default 170. */
  stiffness?: number;
  /** How quickly it stops swinging. Default 26, which barely overshoots. */
  damping?: number;
  mass?: number;
  /** Closer and slower than this and it has arrived. Default 0.01. */
  precision?: number;
}

/**
 * A value on a spring. Unlike a transition it keeps its speed when the target
 * changes halfway, which is why a highlight chasing a held arrow key glides
 * instead of stuttering.
 */
export class Spring {
  value: number;
  target: number;
  velocity = 0;
  private stiffness: number;
  private damping: number;
  private mass: number;
  private precision: number;

  constructor(value = 0, options: SpringOptions = {}) {
    this.value = value;
    this.target = value;
    this.stiffness = options.stiffness ?? 170;
    this.damping = options.damping ?? 26;
    this.mass = options.mass ?? 1;
    this.precision = options.precision ?? 0.01;
  }

  get moving(): boolean {
    return this.value !== this.target || this.velocity !== 0;
  }

  to(target: number): this {
    this.target = target;
    return this;
  }

  /** Jump there, with no motion. */
  set(value: number): this {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    return this;
  }

  /** Advance by `seconds`, and return the new value. */
  update(seconds: number): number {
    // A stalled app (a suspended laptop, a breakpoint) must not simulate the
    // whole gap: a second is longer than any spring worth looking at.
    let left = Math.min(Math.max(0, seconds), 1);
    while (left > 0 && this.moving) {
      // Small fixed steps. One step the length of a slow frame overshoots
      // further than it started from, and a stiff spring then never settles.
      const step = Math.min(left, 1 / 240);
      const force = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
      this.velocity += (force / this.mass) * step;
      this.value += this.velocity * step;
      left -= step;
      if (Math.abs(this.value - this.target) < this.precision && Math.abs(this.velocity) < this.precision) {
        this.set(this.target);
      }
    }
    return this.value;
  }
}

export interface TransitionOptions {
  /** Seconds. Default 0.25. */
  duration?: number;
  easing?: EasingName | Easing;
}

/** A value that takes a fixed time to get where it is going. */
export class Transition {
  value: number;
  target: number;
  private from: number;
  private elapsed = 0;
  private duration: number;
  private easing: Easing;

  constructor(value = 0, options: TransitionOptions = {}) {
    this.value = value;
    this.target = value;
    this.from = value;
    this.duration = options.duration ?? 0.25;
    const easing = options.easing ?? "easeOut";
    this.easing = typeof easing === "function" ? easing : easings[easing];
  }

  get moving(): boolean {
    return this.value !== this.target;
  }

  /** Head for `target`. Asking for the one it is already heading for changes nothing. */
  to(target: number): this {
    if (target === this.target) return this;
    this.from = this.value;
    this.target = target;
    this.elapsed = 0;
    return this;
  }

  set(value: number): this {
    this.value = value;
    this.target = value;
    this.from = value;
    return this;
  }

  update(seconds: number): number {
    if (!this.moving) return this.value;
    this.elapsed += Math.max(0, seconds);
    const t = this.duration > 0 ? Math.min(1, this.elapsed / this.duration) : 1;
    this.value = t >= 1 ? this.target : lerp(this.from, this.target, this.easing(t));
    return this.value;
  }
}

/**
 * Runs `tick` at a fixed rate whatever the frame rate is, which is what keeps a
 * game's physics the same over SSH at 15 fps as on a laptop at 60.
 */
export class FixedStep {
  private left = 0;
  private tick: (seconds: number) => void;
  private most: number;
  readonly step: number;

  /** `most` caps the seconds caught up in one go, so a stall is skipped rather than replayed. */
  constructor(tick: (seconds: number) => void, rate = 60, most = 0.25) {
    this.tick = tick;
    this.most = most;
    this.step = 1 / rate;
  }

  /** Returns how far into the next tick this frame falls, 0-1, for `lerp`. */
  update(seconds: number): number {
    this.left += Math.min(Math.max(0, seconds), this.most);
    while (this.left >= this.step) {
      this.left -= this.step;
      this.tick(this.step);
    }
    return this.left / this.step;
  }

  reset(): void {
    this.left = 0;
  }
}
