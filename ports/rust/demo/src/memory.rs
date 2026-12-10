//! Derived from ram, https://github.com/cesarferreira/ram
//! Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
//!
//! Which app is eating the memory, and which is growing right now.
//! Direct native port of apps/demo/src/memory.ts.
//!
//! Derived from ram by Cesar Ferreira (MIT),
//! https://github.com/cesarferreira/ram. This file is the model alone, with no
//! drawing and no clock of its own: every time is passed in, so a recorded
//! trace renders the same frame in every language the demo is ported to.
use crate::dashboard::fixed;
use std::collections::{BTreeMap, BTreeSet};

/// Every process of one app, added up.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AppMemory {
    pub name: String,
    pub bytes: f64,
    pub processes: usize,
    /// What its largest single process holds.
    pub largest: f64,
}

#[derive(Clone, Debug, Default)]
pub struct MemorySnapshot {
    pub total: f64,
    pub used: f64,
    pub apps: Vec<AppMemory>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Load {
    Nominal,
    High,
    Crit,
}
impl Load {
    pub fn name(self) -> &'static str {
        match self {
            Load::Nominal => "nominal",
            Load::High => "high",
            Load::Crit => "crit",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventKind {
    Up,
    Down,
    Load(Load),
}

#[derive(Clone, Debug)]
pub struct MemoryEvent {
    /// Tracker time, for the typing-in effect.
    pub born: f64,
    pub clock: String,
    pub kind: EventKind,
    pub text: String,
}

pub const GIB: f64 = 1073741824.;
pub const HIGH: f64 = 0.85;
pub const CRIT: f64 = 0.95;
/// Seconds the delta column and the sparklines look back.
pub const TREND_SPAN: f64 = 4.;
/// Seconds the chart reaches back.
pub const CHART_SPAN: f64 = 20.;
/// Growth over `TREND_SPAN` that counts as an event.
pub const HOT: f64 = 0.5 * GIB;
/// The screen is drawn this far behind the newest sample, so there is always a
/// sample on both sides to interpolate between: the bars glide instead of
/// stepping once a second, with no animation state to keep.
pub const LAG: f64 = 1.;
const KEEP: f64 = 30.;
const MAX_EVENTS: usize = 100;
pub const SYSTEM: &str = "system";

pub fn load_of(ratio: f64) -> Load {
    if ratio >= CRIT {
        Load::Crit
    } else if ratio >= HIGH {
        Load::High
    } else {
        Load::Nominal
    }
}

/// The outermost `.app` bundle an executable sits in. Only the executable
/// counts: a bundle named in a later argument is a file being opened, not the
/// app doing the opening.
fn bundle(command: &str) -> Option<&str> {
    if !command.starts_with('/') {
        return None;
    }
    command.match_indices(".app/Contents/").find_map(|(end, _)| {
        let start = command[..end].rfind('/')? + 1;
        // Beyond " -" or " /" the command line is arguments.
        let path = &command[1..start];
        let argument = path.contains(" -") || path.contains(" /") || path.contains('\n');
        (start < end && !argument).then(|| &command[start..end])
    })
}

/// The app a process belongs to. On macOS that is the outermost `.app` bundle
/// its executable sits in, so Chrome's helpers count as Chrome; elsewhere it is
/// the name the process table already shows.
pub fn app_name(name: &str, command: &str) -> String {
    let app = bundle(command).unwrap_or(name);
    // Login shells ("-zsh"), titles ("nginx: worker"), and names the kernel cut
    // short mid-title ("next-server (v1") or a runtime added to ("node-MainThread").
    let app = app.strip_prefix('-').unwrap_or(app);
    let app = app.strip_suffix(':').unwrap_or(app);
    let app = app.split(" (").next().unwrap_or(app);
    let app = app.strip_suffix("-MainThread").unwrap_or(app);
    [app, name, "-"]
        .into_iter()
        .find(|v| !v.is_empty())
        .unwrap_or("-")
        .into()
}

/// One process, as a collector reads it.
#[derive(Clone, Debug, Default)]
pub struct ProcessMemory {
    pub name: String,
    pub command: String,
    /// Resident bytes.
    pub rss: f64,
    /// How much of `rss` it shares with other processes, zero if unknown.
    pub shared: f64,
}

/// Processes grouped into apps. Kernel threads hold nothing and are left out.
///
/// What an app's processes share is counted once, not once each. Resident size
/// alone has every postgres backend holding all of shared_buffers, and 500 of
/// them holding several times the memory in the machine.
pub fn group_apps(processes: &[ProcessMemory]) -> Vec<AppMemory> {
    let mut apps: BTreeMap<String, (AppMemory, f64)> = BTreeMap::new();
    for p in processes.iter().filter(|p| p.rss > 0.) {
        let key = app_name(&p.name, &p.command);
        let (app, shared) = apps.entry(key.clone()).or_default();
        app.name = key;
        app.bytes += (p.rss - p.shared).max(0.);
        app.processes += 1;
        app.largest = app.largest.max(p.rss);
        *shared = shared.max(p.shared.min(p.rss));
    }
    let mut out: Vec<_> = apps
        .into_values()
        .map(|(mut app, shared)| {
            app.bytes += shared;
            app
        })
        .collect();
    out.sort_by(|a, b| by_size((a.bytes, &a.name), (b.bytes, &b.name)));
    out
}

fn by_size(a: (f64, &str), b: (f64, &str)) -> std::cmp::Ordering {
    b.0.total_cmp(&a.0).then_with(|| a.1.cmp(b.1))
}

struct Sample {
    time: f64,
    used: f64,
    apps: BTreeMap<String, AppMemory>,
}

/// One line of the list, as it stood at some moment.
#[derive(Clone, Debug)]
pub struct AppRow {
    pub name: String,
    pub bytes: f64,
    pub processes: usize,
    pub largest: f64,
    /// Grown (or shrunk) over the last `TREND_SPAN` seconds.
    pub delta: f64,
    /// Order first seen in, so an app keeps its color when its rank changes.
    pub color: usize,
    /// "system": memory in use that no process accounts for.
    pub group: bool,
}

struct Move {
    /// Which event it raised, counted over every event ever logged.
    event: usize,
    /// The largest amount seen so far.
    amount: f64,
}

#[derive(Default)]
pub struct MemoryTracker {
    pub total: f64,
    pub events: Vec<MemoryEvent>,
    /// Events already pushed out of the log, so a move can still find its own.
    dropped: usize,
    samples: Vec<Sample>,
    colors: BTreeMap<String, usize>,
    /// Apps in the middle of a move.
    moves: BTreeMap<String, Move>,
    load: Option<Load>,
}
impl MemoryTracker {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn reset(&mut self) {
        *self = Self {
            total: self.total,
            ..Default::default()
        };
    }
    /// Take a reading at `time` seconds. `clock` is what the event log shows.
    pub fn record(&mut self, time: f64, snapshot: &MemorySnapshot, clock: &str) {
        self.total = snapshot.total;
        let mut sorted: Vec<_> = snapshot.apps.iter().collect();
        sorted.sort_by(|a, b| by_size((a.bytes, &a.name), (b.bytes, &b.name)));
        let mut apps = BTreeMap::new();
        let mut held = 0.;
        for app in sorted {
            apps.insert(app.name.clone(), app.clone());
            held += app.bytes;
            let next = self.colors.len();
            self.colors.entry(app.name.clone()).or_insert(next);
        }
        // Shared pages count once per process in RSS, so apps can add up to
        // more than is in use; then nothing is left over for the system row.
        apps.insert(
            SYSTEM.into(),
            AppMemory {
                name: SYSTEM.into(),
                bytes: (snapshot.used - held).max(0.),
                ..Default::default()
            },
        );
        self.samples.push(Sample {
            time,
            used: snapshot.used,
            apps,
        });
        while self.samples.len() > 2 && self.samples[1].time < time - KEEP {
            self.samples.remove(0);
        }
        self.watch(time, clock);
    }
    fn at(&self, time: f64, read: impl Fn(&Sample) -> f64) -> f64 {
        let s = &self.samples;
        let Some(first) = s.first() else { return 0. };
        let Some(i) = s.iter().rposition(|sample| sample.time <= time) else {
            return read(first);
        };
        let from = read(&s[i]);
        match s.get(i + 1) {
            Some(next) => {
                from + (read(next) - from)
                    * ((time - s[i].time) / (next.time - s[i].time).max(0.001))
            }
            None => from,
        }
    }
    pub fn used(&self, time: f64) -> f64 {
        self.at(time, |s| s.used)
    }
    pub fn bytes(&self, name: &str, time: f64) -> f64 {
        self.at(time, |s| s.apps.get(name).map_or(0., |a| a.bytes))
    }
    pub fn delta(&self, name: &str, time: f64) -> f64 {
        self.bytes(name, time) - self.bytes(name, time - TREND_SPAN)
    }
    /// Every app, largest first, then "system".
    pub fn rows(&self, time: f64) -> Vec<AppRow> {
        let Some(last) = self.samples.last() else {
            return vec![];
        };
        let mut rows: Vec<_> = last
            .apps
            .values()
            .map(|app| AppRow {
                name: app.name.clone(),
                bytes: self.bytes(&app.name, time),
                processes: app.processes,
                largest: self.at(time, |s| s.apps.get(&app.name).map_or(0., |a| a.largest)),
                delta: self.delta(&app.name, time),
                color: self.colors.get(&app.name).copied().unwrap_or(0),
                group: app.name == SYSTEM,
            })
            .collect();
        rows.sort_by(|a, b| {
            a.group
                .cmp(&b.group)
                .then_with(|| by_size((a.bytes, &a.name), (b.bytes, &b.name)))
        });
        rows
    }
    /// Log an app once per move past `HOT`, and every change of load.
    fn watch(&mut self, time: f64, clock: &str) {
        let Some(last) = self.samples.last() else {
            return;
        };
        let load = load_of(last.used / self.total.max(1.));
        // An app that has just quit is not in the newest sample, and quitting
        // is the biggest drop there is, so the samples still in view count too.
        let mut names: BTreeSet<String> = last.apps.keys().cloned().collect();
        for s in self.samples.iter().filter(|s| s.time >= time - TREND_SPAN) {
            for name in s.apps.keys() {
                if !names.contains(name) {
                    names.insert(name.clone());
                }
            }
        }
        names.remove(SYSTEM);
        for name in names {
            let delta = self.delta(&name, time);
            let Some(previous) = self.moves.get_mut(&name) else {
                if delta.abs() <= HOT {
                    continue;
                }
                let event = self.dropped + self.events.len();
                self.push(MemoryEvent {
                    born: time,
                    clock: clock.into(),
                    kind: if delta > 0. {
                        EventKind::Up
                    } else {
                        EventKind::Down
                    },
                    text: moved(&name, delta),
                });
                let amount = delta;
                self.moves.insert(name, Move { event, amount });
                continue;
            };
            if delta.signum() == previous.amount.signum() && delta.abs() > previous.amount.abs() {
                previous.amount = delta;
                let index = previous.event.checked_sub(self.dropped);
                if let Some(event) = index.and_then(|i| self.events.get_mut(i)) {
                    event.text = moved(&name, delta);
                }
            }
        }
        // Every move, not just the apps above: one that quit drops out of the
        // samples in view and would otherwise stay "moving" forever.
        let over: Vec<_> = self
            .moves
            .keys()
            .filter(|name| self.delta(name, time).abs() < HOT * 0.4)
            .cloned()
            .collect();
        for name in over {
            self.moves.remove(&name);
        }
        if let Some(old) = self.load.filter(|old| *old != load) {
            self.push(MemoryEvent {
                born: time,
                clock: clock.into(),
                kind: EventKind::Load(load),
                text: format!("● load {} → {}", old.name(), load.name()),
            });
        }
        self.load = Some(load);
    }
    fn push(&mut self, event: MemoryEvent) {
        self.events.push(event);
        if self.events.len() > MAX_EVENTS {
            self.events.remove(0);
            self.dropped += 1;
        }
    }
}

fn moved(name: &str, delta: f64) -> String {
    format!(
        "{} {name} {} GiB",
        if delta > 0. { "▲" } else { "▼" },
        signed_gib(delta)
    )
}
pub fn signed_gib(bytes: f64) -> String {
    format!(
        "{}{}",
        if bytes < 0. { "-" } else { "+" },
        fixed(bytes.abs() / GIB, 1)
    )
}

// ---------------------------------------------------------------- scenario

struct Script {
    name: &'static str,
    gib: f64,
    largest: f64,
    processes: usize,
    /// When it starts, how many seconds it takes, and the GiB it adds.
    spikes: &'static [(f64, f64, f64)],
}
const fn script(
    name: &'static str,
    gib: f64,
    largest: f64,
    processes: usize,
    spikes: &'static [(f64, f64, f64)],
) -> Script {
    Script {
        name,
        gib,
        largest,
        processes,
        spikes,
    }
}
const SCENARIO: [Script; 11] = [
    script("chrome", 3.4, 0.7, 24, &[(5., 1.4, 2.3), (26., 1.1, -2.3)]),
    script("docker", 2.0, 1.4, 9, &[]),
    script("code", 1.9, 0.7, 17, &[]),
    script("postgres", 1.4, 0.5, 12, &[]),
    script("rust-analyzer", 0.9, 0.9, 1, &[]),
    script("slack", 0.7, 0.3, 6, &[]),
    script("figma", 0.6, 0.4, 5, &[]),
    script("claude", 0.6, 0.3, 7, &[]),
    script("node", 0.5, 0.2, 4, &[(16., 2.2, 0.9), (34., 1.6, -0.9)]),
    script("redis-server", 0.4, 0.4, 1, &[]),
    script("spotify", 0.3, 0.2, 4, &[]),
];
const SCENARIO_TOTAL: f64 = 18.;
const SCENARIO_SYSTEM: f64 = 1.5;
/// Every spike has been undone by now, so the script can start over unseen.
pub const SCENARIO_SECONDS: f64 = 45.;

fn ease(p: f64) -> f64 {
    if p < 0.5 {
        4. * p.powi(3)
    } else {
        1. - (-2. * p + 2.).powi(3) / 2.
    }
}

/// A scripted 18 GiB machine: chrome balloons at 5 s and the load goes high,
/// node follows at 16 s and it goes crit, then both give it back. Drives `--sim`.
pub fn scenario(seconds: f64) -> MemorySnapshot {
    let t = seconds % SCENARIO_SECONDS;
    let round = |v: f64| (v + 0.5).floor();
    let apps: Vec<_> = SCENARIO
        .iter()
        .enumerate()
        .map(|(i, app)| {
            let mut grown = 0.;
            for (at, duration, amount) in app.spikes {
                grown += amount * ease(((t - at) / duration).clamp(0., 1.));
            }
            let wobble = app.gib * 0.008 * (seconds * 1.3 + i as f64 * 1.37).sin();
            AppMemory {
                name: app.name.into(),
                bytes: round((app.gib + grown + wobble) * GIB),
                processes: app.processes,
                largest: round((app.largest + grown) * GIB),
            }
        })
        .collect();
    let held: f64 = apps.iter().map(|app| app.bytes).sum();
    MemorySnapshot {
        total: SCENARIO_TOTAL * GIB,
        used: held + SCENARIO_SYSTEM * GIB,
        apps,
    }
}

/// A tracker already `seconds` into the scenario, for stills.
pub fn scenario_tracker(seconds: f64, step: f64) -> MemoryTracker {
    let mut tracker = MemoryTracker::new();
    for t in (0..).map(|i| i as f64 * step) {
        if t > seconds {
            break;
        }
        let clock = format!("12:00:{:02}", t.floor() as u64 % 60);
        tracker.record(t, &scenario(t), &clock);
    }
    tracker
}

#[cfg(test)]
mod tests {
    use super::*;
    fn app(name: &str, gib: f64) -> AppMemory {
        grouped(name, gib * GIB, 1, gib * GIB)
    }
    fn process(name: &str, command: &str, rss: f64, shared: f64) -> ProcessMemory {
        ProcessMemory {
            name: name.into(),
            command: command.into(),
            rss,
            shared,
        }
    }
    fn grouped(name: &str, bytes: f64, processes: usize, largest: f64) -> AppMemory {
        AppMemory {
            name: name.into(),
            bytes,
            processes,
            largest,
        }
    }
    #[test]
    fn processes_group_into_apps() {
        let chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
        let helper = "/Applications/Google Chrome.app/Contents/Frameworks/X.app/Contents/MacOS/Helper --type=renderer";
        assert_eq!(
            group_apps(&[
                process("Google", chrome, 100., 0.),
                process("Helper", helper, 300., 0.),
                process("node", "node a.js", 50., 0.),
                process("[kthreadd]", "[kthreadd]", 0., 0.),
            ]),
            vec![
                grouped("Google Chrome", 400., 2, 300.),
                grouped("node", 50., 1, 50.)
            ]
        );
    }
    #[test]
    fn shared_memory_counts_once() {
        let backend = |rss| process("postgres", "postgres", rss, 800.);
        assert_eq!(
            group_apps(&[backend(900.), backend(900.), backend(1000.)]),
            vec![grouped("postgres", 100. + 100. + 200. + 800., 3, 1000.)]
        );
    }
    #[test]
    fn app_names() {
        for (name, command, expected) in [
            ("vim", "vim /Applications/Foo.app/Contents/Info.plist", "vim"),
            (
                "vim",
                "/usr/bin/vim /Applications/Foo.app/Contents/Info.plist",
                "vim",
            ),
            ("nginx:", "nginx: worker process", "nginx"),
            ("-zsh", "-zsh", "zsh"),
            ("next-server (v1", "next-server (v16.4.3)", "next-server"),
            ("node-MainThread", "node a.js", "node"),
            ("(sd-pam)", "(sd-pam)", "(sd-pam)"),
        ] {
            assert_eq!(app_name(name, command), expected);
        }
    }
    #[test]
    fn growth_is_logged_once() {
        let tracker = scenario_tracker(20., 1.);
        assert_eq!(
            tracker.events.iter().map(|e| e.kind).collect::<Vec<_>>(),
            vec![
                EventKind::Up,
                EventKind::Load(Load::High),
                EventKind::Up,
                EventKind::Load(Load::Crit)
            ]
        );
        let text = tracker.events[0].text.as_str();
        assert!(
            ["▲ chrome +2.2 GiB", "▲ chrome +2.3 GiB"].contains(&text),
            "{text}"
        );
        assert_eq!(tracker.events[1].text, "● load nominal → high");
    }
    #[test]
    fn quitting_is_logged_as_shrinking_and_can_happen_again() {
        let mut tracker = MemoryTracker::new();
        let mut run = |seconds: std::ops::Range<u32>, apps: Vec<AppMemory>| {
            for t in seconds {
                let snapshot = MemorySnapshot {
                    total: 32. * GIB,
                    used: 8. * GIB,
                    apps: apps.clone(),
                };
                tracker.record(t as f64, &snapshot, "");
            }
        };
        run(0..5, vec![app("ffmpeg", 2.), app("sh", 1.)]);
        run(5..15, vec![app("sh", 1.)]);
        run(15..20, vec![app("ffmpeg", 2.), app("sh", 1.)]);
        let texts: Vec<_> = tracker.events.iter().map(|e| e.text.as_str()).collect();
        assert_eq!(texts, vec!["▼ ffmpeg -2.0 GiB", "▲ ffmpeg +2.0 GiB"]);
    }
    #[test]
    fn readings_interpolate_and_history_is_bounded() {
        let mut tracker = MemoryTracker::new();
        let reading = |used| MemorySnapshot {
            total: 8. * GIB,
            used,
            apps: vec![app("a", 3.), app("b", 3.)],
        };
        tracker.record(0., &reading(2. * GIB), "");
        tracker.record(2., &reading(4. * GIB), "");
        assert_eq!(tracker.used(1.), 3. * GIB);
        assert_eq!(tracker.used(-5.), 2. * GIB);
        assert_eq!(tracker.used(99.), 4. * GIB);
        let rows = tracker.rows(2.);
        let names: Vec<_> = rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, vec!["a", "b", "system"]);
        assert_eq!(rows[2].bytes, 0., "apps add up to more than is in use");
        for t in 3..500 {
            tracker.record(t as f64, &reading(t as f64), "");
        }
        assert_eq!(tracker.used(0.), 468.);
    }
}
