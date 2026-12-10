//! Movement: springs, timed transitions and a fixed-rate clock.
//!
//! None of these own a timer. They are numbers that move when you call `update`
//! with the seconds that have passed, so an app decides when to draw and a test
//! decides what time it is.

const std = @import("std");

pub fn lerp(from: f64, to: f64, t: f64) f64 {
    return from + (to - from) * t;
}

pub const Easing = *const fn (t: f64) f64;

pub const easings = struct {
    pub fn linear(t: f64) f64 {
        return t;
    }
    pub fn easeIn(t: f64) f64 {
        return t * t * t;
    }
    pub fn easeOut(t: f64) f64 {
        return 1 - (1 - t) * (1 - t) * (1 - t);
    }
    pub fn easeInOut(t: f64) f64 {
        const rest = 2 - 2 * t;
        return if (t < 0.5) 4 * t * t * t else 1 - rest * rest * rest / 2;
    }

    /// An easing by its name, for config files.
    pub fn named(name: []const u8) ?Easing {
        const all = .{ "linear", "easeIn", "easeOut", "easeInOut" };
        inline for (all) |each| {
            if (std.mem.eql(u8, name, each)) return &@field(easings, each);
        }
        return null;
    }
};

pub const SpringOptions = struct {
    /// How hard it pulls.
    stiffness: f64 = 170,
    /// How quickly it stops swinging. The default barely overshoots.
    damping: f64 = 26,
    mass: f64 = 1,
    /// Closer and slower than this and it has arrived.
    precision: f64 = 0.01,
};

/// A value on a spring. Unlike a transition it keeps its speed when the target
/// changes halfway, which is why a highlight chasing a held arrow key glides
/// instead of stuttering.
pub const Spring = struct {
    value: f64 = 0,
    target: f64 = 0,
    velocity: f64 = 0,
    options: SpringOptions = .{},

    pub fn init(value: f64, options: SpringOptions) Spring {
        return .{ .value = value, .target = value, .options = options };
    }

    pub fn moving(self: Spring) bool {
        return self.value != self.target or self.velocity != 0;
    }

    pub fn to(self: *Spring, target: f64) void {
        self.target = target;
    }

    /// Jump there, with no motion.
    pub fn set(self: *Spring, value: f64) void {
        self.value = value;
        self.target = value;
        self.velocity = 0;
    }

    /// Advance by `seconds`, and return the new value.
    pub fn update(self: *Spring, seconds: f64) f64 {
        const o = self.options;
        // A stalled app (a suspended laptop, a breakpoint) must not simulate
        // the whole gap: a second is longer than any spring worth looking at.
        var left = @min(@max(0, seconds), 1);
        while (left > 0 and self.moving()) {
            // Small fixed steps. One step the length of a slow frame overshoots
            // further than it started from, and a stiff spring never settles.
            const step = @min(left, 1.0 / 240.0);
            const force = -o.stiffness * (self.value - self.target) - o.damping * self.velocity;
            self.velocity += force / o.mass * step;
            self.value += self.velocity * step;
            left -= step;
            if (@abs(self.value - self.target) < o.precision and @abs(self.velocity) < o.precision) {
                self.set(self.target);
            }
        }
        return self.value;
    }
};

pub const TransitionOptions = struct {
    /// Seconds.
    duration: f64 = 0.25,
    easing: Easing = easings.easeOut,
};

/// A value that takes a fixed time to get where it is going.
pub const Transition = struct {
    value: f64 = 0,
    target: f64 = 0,
    from: f64 = 0,
    elapsed: f64 = 0,
    options: TransitionOptions = .{},

    pub fn init(value: f64, options: TransitionOptions) Transition {
        return .{ .value = value, .target = value, .from = value, .options = options };
    }

    pub fn moving(self: Transition) bool {
        return self.value != self.target;
    }

    /// Head for `target`. Asking for the one it is already heading for changes
    /// nothing.
    pub fn to(self: *Transition, target: f64) void {
        if (target == self.target) return;
        self.from = self.value;
        self.target = target;
        self.elapsed = 0;
    }

    /// Jump there, with no motion.
    pub fn set(self: *Transition, value: f64) void {
        self.value = value;
        self.target = value;
        self.from = value;
    }

    /// Advance by `seconds`, and return the new value.
    pub fn update(self: *Transition, seconds: f64) f64 {
        if (!self.moving()) return self.value;
        const o = self.options;
        self.elapsed += @max(0, seconds);
        const t = if (o.duration > 0) @min(1, self.elapsed / o.duration) else 1;
        self.value = if (t >= 1) self.target else lerp(self.from, self.target, o.easing(t));
        return self.value;
    }
};

/// Runs a tick at a fixed rate whatever the frame rate is, which is what keeps
/// a game's physics the same over SSH at 15 fps as on a laptop at 60.
pub const FixedStep = struct {
    /// Seconds in one tick.
    step: f64 = 1.0 / 60.0,
    /// Seconds caught up in one go at most, so a stall is skipped, not replayed.
    most: f64 = 0.25,
    left: f64 = 0,

    pub fn init(ticks_per_second: f64) FixedStep {
        return .{ .step = 1 / ticks_per_second };
    }

    /// Call `tick(ctx, step)` as often as `seconds` calls for. Returns how far
    /// into the next tick this frame falls, 0-1, for `lerp`.
    pub fn update(
        self: *FixedStep,
        seconds: f64,
        ctx: anytype,
        comptime tick: fn (@TypeOf(ctx), f64) void,
    ) f64 {
        self.left += @min(@max(0, seconds), self.most);
        while (self.left >= self.step) {
            self.left -= self.step;
            tick(ctx, self.step);
        }
        return self.left / self.step;
    }

    pub fn reset(self: *FixedStep) void {
        self.left = 0;
    }
};
