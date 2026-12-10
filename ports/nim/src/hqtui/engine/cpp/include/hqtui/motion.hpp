#ifndef HQTUI_MOTION_HPP
#define HQTUI_MOTION_HPP
// Movement: springs, timed transitions and a fixed-rate clock.
//
// None of these own a timer. They are numbers that move when you call `update`
// with the seconds that have passed, so an app decides when to draw and a test
// decides what time it is. While one is `moving()`, draw another frame:
//
//   x.to(target);
//   x.update(dt);
#include <algorithm>
#include <cmath>
#include <functional>
#include <utility>

namespace hqtui {
inline double lerp(double from, double to, double t) {
  return from + (to - from) * t;
}

using Easing = double (*)(double);
inline double ease_linear(double t) { return t; }
inline double ease_in(double t) { return t * t * t; }
inline double ease_out(double t) { return 1 - (1 - t) * (1 - t) * (1 - t); }
inline double ease_in_out(double t) {
  return t < .5 ? 4 * t * t * t
                : 1 - ((2 - 2 * t) * (2 - 2 * t) * (2 - 2 * t)) / 2;
}

struct SpringOptions {
  /// How hard it pulls.
  double stiffness = 170;
  /// How quickly it stops swinging. The default barely overshoots.
  double damping = 26;
  double mass = 1;
  /// Closer and slower than this and it has arrived.
  double precision = .01;
};
/// A value on a spring. Unlike a transition it keeps its speed when the target
/// changes halfway, which is why a highlight chasing a held arrow key glides
/// instead of stuttering.
class Spring {
  SpringOptions options_;

public:
  double value, target, velocity = 0;
  explicit Spring(double value = 0, SpringOptions options = {})
      : options_(options), value(value), target(value) {}
  bool moving() const { return value != target || velocity != 0; }
  Spring &to(double to) {
    target = to;
    return *this;
  }
  /// Jump there, with no motion.
  Spring &set(double to) {
    value = target = to;
    velocity = 0;
    return *this;
  }
  /// Advance by `seconds`, and return the new value.
  double update(double seconds) {
    // A stalled app (a suspended laptop, a breakpoint) must not simulate the
    // whole gap: a second is longer than any spring worth looking at.
    double left = std::min(std::max(0., seconds), 1.);
    while (left > 0 && moving()) {
      // Small fixed steps. One step the length of a slow frame overshoots
      // further than it started from, and a stiff spring then never settles.
      double step = std::min(left, 1. / 240);
      double force =
          -options_.stiffness * (value - target) - options_.damping * velocity;
      velocity += force / options_.mass * step;
      value += velocity * step;
      left -= step;
      if (std::abs(value - target) < options_.precision &&
          std::abs(velocity) < options_.precision)
        set(target);
    }
    return value;
  }
};

struct TransitionOptions {
  /// Seconds.
  double duration = .25;
  Easing easing = ease_out;
};
/// A value that takes a fixed time to get where it is going.
class Transition {
  TransitionOptions options_;
  double from_, elapsed_ = 0;

public:
  double value, target;
  explicit Transition(double value = 0, TransitionOptions options = {})
      : options_(options), from_(value), value(value), target(value) {}
  bool moving() const { return value != target; }
  /// Head for `to`. Asking for where it is already heading changes nothing.
  Transition &to(double to) {
    if (to == target)
      return *this;
    from_ = value;
    target = to;
    elapsed_ = 0;
    return *this;
  }
  Transition &set(double to) {
    value = target = from_ = to;
    return *this;
  }
  double update(double seconds) {
    if (!moving())
      return value;
    elapsed_ += std::max(0., seconds);
    double t =
        options_.duration > 0 ? std::min(1., elapsed_ / options_.duration) : 1;
    value = t >= 1 ? target : lerp(from_, target, options_.easing(t));
    return value;
  }
};

/// Runs `tick` at a fixed rate whatever the frame rate is, which is what keeps
/// a game's physics the same over SSH at 15 fps as on a laptop at 60.
class FixedStep {
  std::function<void(double)> tick_;
  double most_, left_ = 0;

public:
  const double step;
  /// `most` caps the seconds caught up in one go, so a stall is skipped rather
  /// than replayed.
  explicit FixedStep(std::function<void(double)> tick, double rate = 60,
                     double most = .25)
      : tick_(std::move(tick)), most_(most), step(1 / rate) {}
  /// Returns how far into the next tick this frame falls, 0-1, for `lerp`.
  double update(double seconds) {
    left_ += std::min(std::max(0., seconds), most_);
    while (left_ >= step) {
      left_ -= step;
      tick_(step);
    }
    return left_ / step;
  }
  void reset() { left_ = 0; }
};
} // namespace hqtui
#endif
