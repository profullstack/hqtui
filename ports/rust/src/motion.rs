//! Movement: springs, timed transitions and a fixed-rate clock.
//!
//! None of these own a timer. They are numbers that move when you call
//! `update` with the seconds that have passed, so an app decides when to draw
//! and a test decides what time it is.
//!
//! ```
//! use hqtui::motion::Spring;
//!
//! let mut x = Spring::new(0.0);
//! x.to(10.0);
//! while x.moving() {
//!     x.update(1.0 / 30.0);
//! }
//! assert_eq!(x.value, 10.0);
//! ```

/// The number `t` of the way from one to the other.
pub fn lerp(from: f64, to: f64, t: f64) -> f64 {
    from + (to - from) * t
}

/// How a [`Transition`] spends its time.
#[derive(Clone, Copy, Debug, Default)]
pub enum Easing {
    Linear,
    /// Slow to start.
    EaseIn,
    /// Slow to stop.
    #[default]
    EaseOut,
    EaseInOut,
    /// Your own: 0 in is 0 out, and 1 in is 1 out.
    Custom(fn(f64) -> f64),
}

impl Easing {
    /// How far along it is when `t` of the time has passed, both 0-1.
    pub fn at(self, t: f64) -> f64 {
        match self {
            Easing::Linear => t,
            Easing::EaseIn => t * t * t,
            Easing::EaseOut => 1.0 - (1.0 - t) * (1.0 - t) * (1.0 - t),
            Easing::EaseInOut if t < 0.5 => 4.0 * t * t * t,
            Easing::EaseInOut => {
                let left = 2.0 - 2.0 * t;
                1.0 - left * left * left / 2.0
            }
            Easing::Custom(f) => f(t),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct SpringOptions {
    /// How hard it pulls. Default 170.
    pub stiffness: f64,
    /// How quickly it stops swinging. Default 26, which barely overshoots.
    pub damping: f64,
    pub mass: f64,
    /// Closer and slower than this and it has arrived. Default 0.01.
    pub precision: f64,
}

impl Default for SpringOptions {
    fn default() -> SpringOptions {
        SpringOptions { stiffness: 170.0, damping: 26.0, mass: 1.0, precision: 0.01 }
    }
}

/// A value on a spring. Unlike a transition it keeps its speed when the target
/// changes halfway, which is why a highlight chasing a held arrow key glides
/// instead of stuttering.
#[derive(Clone, Debug, Default)]
pub struct Spring {
    pub value: f64,
    pub target: f64,
    pub velocity: f64,
    options: SpringOptions,
}

impl Spring {
    pub fn new(value: f64) -> Spring {
        Spring::with_options(value, SpringOptions::default())
    }

    pub fn with_options(value: f64, options: SpringOptions) -> Spring {
        Spring { value, target: value, velocity: 0.0, options }
    }

    pub fn moving(&self) -> bool {
        self.value != self.target || self.velocity != 0.0
    }

    /// Head for `target`.
    pub fn to(&mut self, target: f64) -> &mut Spring {
        self.target = target;
        self
    }

    /// Jump there, with no motion.
    pub fn set(&mut self, value: f64) -> &mut Spring {
        self.value = value;
        self.target = value;
        self.velocity = 0.0;
        self
    }

    /// Advance by `seconds`, and return the new value.
    pub fn update(&mut self, seconds: f64) -> f64 {
        let SpringOptions { stiffness, damping, mass, precision } = self.options;
        // A stalled app (a suspended laptop, a breakpoint) must not simulate
        // the whole gap: a second is longer than any spring worth looking at.
        let mut left = seconds.max(0.0).min(1.0);
        while left > 0.0 && self.moving() {
            // Small fixed steps. One step the length of a slow frame overshoots
            // further than it started from, and a stiff spring never settles.
            let step = left.min(1.0 / 240.0);
            let force = -stiffness * (self.value - self.target) - damping * self.velocity;
            self.velocity += force / mass * step;
            self.value += self.velocity * step;
            left -= step;
            if (self.value - self.target).abs() < precision && self.velocity.abs() < precision {
                self.set(self.target);
            }
        }
        self.value
    }
}

#[derive(Clone, Copy, Debug)]
pub struct TransitionOptions {
    /// Seconds. Default 0.25.
    pub duration: f64,
    pub easing: Easing,
}

impl Default for TransitionOptions {
    fn default() -> TransitionOptions {
        TransitionOptions { duration: 0.25, easing: Easing::default() }
    }
}

/// A value that takes a fixed time to get where it is going.
#[derive(Clone, Debug, Default)]
pub struct Transition {
    pub value: f64,
    pub target: f64,
    from: f64,
    elapsed: f64,
    options: TransitionOptions,
}

impl Transition {
    pub fn new(value: f64) -> Transition {
        Transition::with_options(value, TransitionOptions::default())
    }

    pub fn with_options(value: f64, options: TransitionOptions) -> Transition {
        Transition { value, target: value, from: value, elapsed: 0.0, options }
    }

    pub fn moving(&self) -> bool {
        self.value != self.target
    }

    /// Head for `target`. Asking for the one it is already heading for changes
    /// nothing.
    pub fn to(&mut self, target: f64) -> &mut Transition {
        if target != self.target {
            self.from = self.value;
            self.target = target;
            self.elapsed = 0.0;
        }
        self
    }

    /// Jump there, with no motion.
    pub fn set(&mut self, value: f64) -> &mut Transition {
        self.value = value;
        self.target = value;
        self.from = value;
        self
    }

    /// Advance by `seconds`, and return the new value.
    pub fn update(&mut self, seconds: f64) -> f64 {
        if !self.moving() {
            return self.value;
        }
        self.elapsed += seconds.max(0.0);
        let TransitionOptions { duration, easing } = self.options;
        let t = if duration > 0.0 { (self.elapsed / duration).min(1.0) } else { 1.0 };
        self.value =
            if t >= 1.0 { self.target } else { lerp(self.from, self.target, easing.at(t)) };
        self.value
    }
}

/// Ticks at a fixed rate whatever the frame rate is, which is what keeps a
/// game's physics the same over SSH at 15 fps as on a laptop at 60.
#[derive(Clone, Debug)]
pub struct FixedStep {
    left: f64,
    most: f64,
    step: f64,
}

impl FixedStep {
    /// `rate` ticks a second, catching up a quarter of a second at most.
    pub fn new(rate: f64) -> FixedStep {
        FixedStep { left: 0.0, most: 0.25, step: 1.0 / rate }
    }

    /// Caps the seconds caught up in one go, so a stall is skipped rather than
    /// replayed.
    pub fn most(mut self, seconds: f64) -> FixedStep {
        self.most = seconds;
        self
    }

    /// Seconds in a tick.
    pub fn step(&self) -> f64 {
        self.step
    }

    /// Runs `tick` once for every step that has come due, with the seconds in
    /// one. Returns how far into the next this frame falls, 0-1, for [`lerp`].
    pub fn update(&mut self, seconds: f64, mut tick: impl FnMut(f64)) -> f64 {
        self.left += seconds.max(0.0).min(self.most);
        while self.left >= self.step {
            self.left -= self.step;
            tick(self.step);
        }
        self.left / self.step
    }

    pub fn reset(&mut self) {
        self.left = 0.0;
    }
}
