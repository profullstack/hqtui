package hqtui

import "math"

// Movement: springs, timed transitions and a fixed-rate clock.
//
// None of these own a timer. They are numbers that move when you call Update
// with the seconds that have passed, so an app decides when to draw and a test
// decides what time it is. While one is Moving, ask for another frame:
//
//	x.To(target)
//	x.Update(dt)
//	if x.Moving() {
//		app.Invalidate()
//	}

// Lerp is the value a fraction t of the way between two others.
func Lerp(from, to, t float64) float64 { return from + (to-from)*t }

// Easing bends a 0-1 fraction of the way through a movement.
type Easing func(t float64) float64

func EaseLinear(t float64) float64 { return t }
func EaseIn(t float64) float64     { return t * t * t }
func EaseOut(t float64) float64    { return 1 - (1-t)*(1-t)*(1-t) }
func EaseInOut(t float64) float64 {
	if t < 0.5 {
		return 4 * t * t * t
	}
	left := 2 - 2*t
	return 1 - left*left*left/2
}

// SpringOptions tune a Spring. Zero fields mean the default.
type SpringOptions struct {
	// Stiffness is how hard it pulls. Default 170.
	Stiffness float64
	// Damping is how quickly it stops swinging. Default 26, which barely
	// overshoots.
	Damping float64
	// Mass defaults to 1.
	Mass float64
	// Precision: closer and slower than this and it has arrived. Default 0.01.
	Precision float64
}

// Spring is a value on a spring. Unlike a transition it keeps its speed when
// the target changes halfway, which is why a highlight chasing a held arrow key
// glides instead of stuttering.
type Spring struct {
	Value    float64
	Target   float64
	Velocity float64
	options  SpringOptions
}

func NewSpring(value float64, o SpringOptions) *Spring {
	fallback := func(field *float64, v float64) {
		if *field == 0 {
			*field = v
		}
	}
	fallback(&o.Stiffness, 170)
	fallback(&o.Damping, 26)
	fallback(&o.Mass, 1)
	fallback(&o.Precision, 0.01)
	return &Spring{Value: value, Target: value, options: o}
}

func (s *Spring) Moving() bool { return s.Value != s.Target || s.Velocity != 0 }

// To heads for target.
func (s *Spring) To(target float64) *Spring {
	s.Target = target
	return s
}

// Set jumps there, with no motion.
func (s *Spring) Set(value float64) *Spring {
	s.Value, s.Target, s.Velocity = value, value, 0
	return s
}

// Update advances by seconds, and returns the new value.
func (s *Spring) Update(seconds float64) float64 {
	// A stalled app (a suspended laptop, a breakpoint) must not simulate the
	// whole gap: a second is longer than any spring worth looking at.
	left := math.Min(math.Max(0, seconds), 1)
	for left > 0 && s.Moving() {
		// Small fixed steps. One step the length of a slow frame overshoots
		// further than it started from, and a stiff spring then never settles.
		step := math.Min(left, 1.0/240)
		force := -s.options.Stiffness*(s.Value-s.Target) - s.options.Damping*s.Velocity
		s.Velocity += force / s.options.Mass * step
		s.Value += s.Velocity * step
		left -= step
		if math.Abs(s.Value-s.Target) < s.options.Precision && math.Abs(s.Velocity) < s.options.Precision {
			s.Set(s.Target)
		}
	}
	return s.Value
}

type TransitionOptions struct {
	// Duration in seconds. Nil means 0.25.
	Duration *float64
	// Easing defaults to EaseOut.
	Easing Easing
}

// Transition is a value that takes a fixed time to get where it is going.
type Transition struct {
	Value    float64
	Target   float64
	from     float64
	elapsed  float64
	duration float64
	easing   Easing
}

func NewTransition(value float64, o TransitionOptions) *Transition {
	t := &Transition{Value: value, Target: value, from: value, duration: 0.25, easing: EaseOut}
	if o.Duration != nil {
		t.duration = *o.Duration
	}
	if o.Easing != nil {
		t.easing = o.Easing
	}
	return t
}

func (t *Transition) Moving() bool { return t.Value != t.Target }

// To heads for target. Asking for the one it is already heading for changes
// nothing.
func (t *Transition) To(target float64) *Transition {
	if target != t.Target {
		t.from, t.Target, t.elapsed = t.Value, target, 0
	}
	return t
}

// Set jumps there, with no motion.
func (t *Transition) Set(value float64) *Transition {
	t.Value, t.Target, t.from = value, value, value
	return t
}

// Update advances by seconds, and returns the new value.
func (t *Transition) Update(seconds float64) float64 {
	if !t.Moving() {
		return t.Value
	}
	t.elapsed += math.Max(0, seconds)
	progress := 1.0
	if t.duration > 0 {
		progress = math.Min(1, t.elapsed/t.duration)
	}
	t.Value = t.Target
	if progress < 1 {
		t.Value = Lerp(t.from, t.Target, t.easing(progress))
	}
	return t.Value
}

// FixedStep runs a tick at a fixed rate whatever the frame rate is, which is
// what keeps a game's physics the same over SSH at 15 fps as on a laptop at 60.
type FixedStep struct {
	// Step is the seconds in one tick.
	Step float64
	left float64
	most float64
	tick func(seconds float64)
}

// NewFixedStep ticks rate times a second (zero means 60). most caps the seconds
// caught up in one go (zero means 0.25), so a stall is skipped rather than
// replayed.
func NewFixedStep(tick func(seconds float64), rate, most float64) *FixedStep {
	if rate <= 0 {
		rate = 60
	}
	if most <= 0 {
		most = 0.25
	}
	return &FixedStep{Step: 1 / rate, most: most, tick: tick}
}

// Update returns how far into the next tick this frame falls, 0-1, for Lerp.
func (f *FixedStep) Update(seconds float64) float64 {
	f.left += math.Min(math.Max(0, seconds), f.most)
	for f.left >= f.Step {
		f.left -= f.Step
		f.tick(f.Step)
	}
	return f.left / f.Step
}

func (f *FixedStep) Reset() { f.left = 0 }
