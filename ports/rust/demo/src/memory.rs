//! What the memory screen knows, ported from apps/demo/src/memory/model.ts:
//! readings go in, rows, sentences and log lines come out. There is no clock
//! and no randomness in here, and every quantity is a whole number of KiB or
//! milliseconds, so one recorded trace gives the same answers in every port.
use std::collections::HashMap;

/// One app at one moment: every process of one program, added up.
#[derive(Clone, Debug, PartialEq)]
pub struct AppReading {
    pub name: String,
    /// Memory it holds, with pages its processes share counted once where the
    /// platform can tell.
    pub kib: i64,
    pub processes: i64,
    /// What its processes report one by one, shared pages counted every time.
    pub resident: i64,
}

/// The machine at one moment.
#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    /// Milliseconds since the epoch.
    pub at: i64,
    /// Minutes east of UTC, for writing `at` as local time.
    pub zone: i64,
    pub total_kib: i64,
    pub used_kib: i64,
    pub apps: Vec<AppReading>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Up,
    Down,
    Gone,
    Tight,
    Full,
    Calm,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LogLine {
    pub at: i64,
    pub zone: i64,
    pub kind: Kind,
    pub text: String,
}

/// One app moving a lot in one direction, which is one line in the log however
/// long it lasts.
#[derive(Clone, Debug, PartialEq)]
struct Swing {
    direction: i64,
    from: i64,
    from_at: i64,
    best: i64,
    /// The size at which it last made real progress, and when.
    mark: i64,
    mark_at: i64,
    /// Which line of everything ever logged is about this. The log forgets its
    /// oldest lines, so a plain index would drift.
    line: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct App {
    pub name: String,
    pub kib: i64,
    pub processes: i64,
    pub resident: i64,
    /// Recent sizes, oldest first. The last one belongs to the newest reading.
    pub trail: Vec<i64>,
    /// It was not there when watching began, so all of it is growth.
    opened: bool,
    /// The extremes since it last settled, which a swing is measured from.
    low: i64,
    low_at: i64,
    high: i64,
    high_at: i64,
    /// The extremes since it was first seen.
    pub most: i64,
    pub least: i64,
    /// Change over the last minute, or since it was first seen.
    pub change: i64,
    swing: Option<Swing>,
}

/// One column of the history picture.
#[derive(Clone, Debug, PartialEq)]
pub struct Stratum {
    pub used_kib: i64,
    pub total_kib: i64,
    /// The size of the app in each color slot, zero for an empty slot.
    pub bands: [i64; SLOTS],
    /// Whose colors they were then. A color can pass to another app later.
    pub owners: [String; SLOTS],
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Memory {
    pub zone: i64,
    pub total_kib: i64,
    pub used_kib: i64,
    /// When each recent reading was taken, oldest first.
    pub times: Vec<i64>,
    /// How many readings there have been in all.
    pub count: usize,
    /// Biggest first.
    pub apps: Vec<App>,
    pub strata: Vec<Stratum>,
    /// Which app owns each color, "" for none.
    pub slots: [String; SLOTS],
    /// 0 roomy, 1 filling up, 2 tight, 3 nearly full.
    pub level: usize,
    pub log: Vec<LogLine>,
    /// Lines ever logged, including those since dropped.
    logged: usize,
    /// The app the user chose, by name, so it survives reordering.
    pub picked: String,
    /// The names on screen and the row that was lit, as of the last frame.
    listed: Vec<String>,
    lit: usize,
}

/// How far back "growing" looks.
const WINDOW_MS: i64 = 60_000;
/// Filling up further off than this is not worth a worry yet.
const SOON_MS: i64 = 900_000;
/// A swing is over once it has gone this long without getting anywhere.
const QUIET_MS: i64 = 20_000;
/// Readings kept, which is also the widest the history picture gets.
const KEPT: usize = 240;
const LOG_KEPT: usize = 200;
pub const SLOTS: usize = 6;
/// An app keeps its color until it falls out of the biggest eight...
const SLOT_KEEPERS: usize = 8;
/// ...or one of the biggest five needs it.
const SLOT_TAKERS: usize = 5;
/// Per mille of the machine at which it fills up, gets tight, and is nearly full.
pub const LEVELS: [i64; 3] = [700, 850, 940];
/// A level is only left this far below where it began, so it cannot flicker.
const SLACK: i64 = 30;
pub const LEVEL_WORDS: [&str; 4] = ["roomy", "filling up", "tight", "nearly full"];

fn keep<T>(list: &mut Vec<T>, item: T, limit: usize) {
    list.push(item);
    if list.len() > limit {
        list.remove(0);
    }
}

impl App {
    fn new(entry: &AppReading, at: i64, opened: bool) -> App {
        let start = if opened { 0 } else { entry.kib };
        App {
            name: entry.name.clone(),
            kib: entry.kib,
            processes: 0,
            resident: 0,
            trail: vec![],
            opened,
            low: start,
            low_at: at,
            high: start,
            high_at: at,
            most: entry.kib,
            least: entry.kib,
            change: 0,
            swing: None,
        }
    }

    /// 1 growing, -1 shrinking, 0 steady: small wobbles are not news.
    pub fn heading(&self) -> i64 {
        let floor = (self.kib / 20).clamp(16_384, 131_072);
        if self.change >= floor {
            1
        } else if self.change <= -floor {
            -1
        } else {
            0
        }
    }

    fn settle(&mut self, from: i64, at: i64) {
        self.swing = None;
        (self.low, self.high) = (from, from);
        (self.low_at, self.high_at) = (at, at);
    }
}

impl Memory {
    /// Put one reading in. The same reading twice, or an empty one, changes
    /// nothing.
    pub fn observe(&mut self, reading: &Reading) {
        if reading.total_kib <= 0 || reading.apps.is_empty() {
            return;
        }
        if self.count > 0 && reading.at == self.newest() {
            return;
        }
        self.zone = reading.zone;
        self.total_kib = reading.total_kib;
        self.used_kib = reading.used_kib;
        self.count += 1;
        keep(&mut self.times, reading.at, KEPT);
        self.observe_apps(reading);
        self.assign_slots();
        let stratum = self.stratum();
        keep(&mut self.strata, stratum, KEPT);
        self.observe_level();
    }

    fn newest(&self) -> i64 {
        self.times.last().copied().unwrap_or(0)
    }

    /// How much change counts as "a lot" here: a fortieth of the machine,
    /// within reason.
    pub fn big_step(&self) -> i64 {
        (self.total_kib / 40).clamp(65_536, 1_048_576)
    }

    fn observe_apps(&mut self, reading: &Reading) {
        let old = std::mem::take(&mut self.apps);
        let places: HashMap<String, usize> =
            old.iter().enumerate().map(|(i, app)| (app.name.clone(), i)).collect();
        let mut before: Vec<Option<App>> = old.into_iter().map(Some).collect();
        let mut now = vec![];
        for entry in &reading.apps {
            let known = places.get(&entry.name).and_then(|&i| before[i].take());
            let mut app = known.unwrap_or_else(|| App::new(entry, reading.at, self.count > 1));
            self.update_app(&mut app, entry, reading.at);
            now.push(app);
        }
        // Whatever is left was there last time and is not now.
        for app in before.into_iter().flatten() {
            if app.kib >= self.big_step() {
                self.say(Kind::Gone, format!("{} quit holding {}", app.name, size(app.kib)));
            }
        }
        // UTF-8 sorts by code point, the one order every language agrees on.
        now.sort_by(|a, b| b.kib.cmp(&a.kib).then_with(|| a.name.cmp(&b.name)));
        self.apps = now;
    }

    fn update_app(&mut self, app: &mut App, entry: &AppReading, at: i64) {
        app.kib = entry.kib;
        app.processes = entry.processes;
        app.resident = entry.resident;
        app.most = app.most.max(app.kib);
        app.least = app.least.min(app.kib);
        keep(&mut app.trail, app.kib, KEPT);
        app.change = self.change_of(app);
        self.follow_swing(app, at);
    }

    /// Size now, less size a minute ago, or less the oldest size known.
    fn change_of(&self, app: &App) -> i64 {
        match self.minute_ago(app.trail.len()) {
            Some(base) => app.kib - app.trail[base],
            None if app.opened => app.kib,
            None => app.kib - app.trail[0],
        }
    }

    /// In a list of `length` recent values, the index of the one a minute old.
    fn minute_ago(&self, length: usize) -> Option<usize> {
        let shift = self.times.len() - length;
        (0..length).rev().find(|i| self.newest() - self.times[i + shift] >= WINDOW_MS)
    }

    /// "the last minute", or however much of one there has been.
    fn lately(&self) -> String {
        let watched = self.watched_ms();
        if watched >= WINDOW_MS {
            "the last minute".into()
        } else {
            format!("the last {}", span(watched))
        }
    }

    /// How long the change column covers: a minute, or less at the start.
    pub fn watched_ms(&self) -> i64 {
        let first = self.times.first().copied().unwrap_or(0);
        (self.newest() - first).clamp(0, WINDOW_MS)
    }

    // ------------------------------------------------------------ happenings

    /// Log a line, and say which of all the lines ever logged it was.
    fn say(&mut self, kind: Kind, text: String) -> usize {
        let line = LogLine { at: self.newest(), zone: self.zone, kind, text };
        keep(&mut self.log, line, LOG_KEPT);
        self.logged += 1;
        self.logged - 1
    }

    fn follow_swing(&mut self, app: &mut App, at: i64) {
        if app.swing.is_some() {
            self.continue_swing(app, at);
        }
        if app.swing.is_some() {
            return;
        }
        if app.kib < app.low {
            (app.low, app.low_at) = (app.kib, at);
        }
        if app.kib > app.high {
            (app.high, app.high_at) = (app.kib, at);
        }
        let step = self.big_step();
        if app.kib - app.low >= step {
            self.start_swing(app, 1, app.low, app.low_at, at);
        } else if app.high - app.kib >= step {
            self.start_swing(app, -1, app.high, app.high_at, at);
        }
    }

    fn start_swing(&mut self, app: &mut App, direction: i64, from: i64, from_at: i64, at: i64) {
        let kind = if direction > 0 { Kind::Up } else { Kind::Down };
        let mut swing =
            Swing { direction, from, from_at, best: app.kib, mark: app.kib, mark_at: at, line: 0 };
        swing.line = self.say(kind, swing_text(&app.name, &swing, at));
        app.swing = Some(swing);
    }

    fn continue_swing(&mut self, app: &mut App, at: i64) {
        let step = self.big_step();
        let Some(swing) = &mut app.swing else { return };
        let ahead = (app.kib - swing.best) * swing.direction;
        if ahead > 0 {
            swing.best = app.kib;
            let dropped = self.logged - self.log.len();
            if let Some(line) = swing.line.checked_sub(dropped).and_then(|i| self.log.get_mut(i)) {
                line.text = swing_text(&app.name, swing, at);
            }
        }
        if (app.kib - swing.mark) * swing.direction >= step / 8 {
            swing.mark = app.kib;
            swing.mark_at = at;
        }
        // Turning round starts again from the far end; running out of steam,
        // from here.
        let (far, stalled) = (swing.best, at - swing.mark_at >= QUIET_MS);
        if -ahead >= step {
            app.settle(far, at);
        } else if stalled {
            app.settle(app.kib, at);
        }
    }

    fn reached(&self, slack: i64) -> usize {
        let mille = self.used_kib * 1000 / self.total_kib;
        LEVELS.iter().filter(|start| mille >= **start - slack).count()
    }

    fn observe_level(&mut self) {
        let was = self.level;
        let now = self.reached(0).max(was.min(self.reached(SLACK)));
        self.level = now;
        let used = format!("{}% used", self.used_percent());
        if now > was && now >= 2 {
            let kind = if now == 3 { Kind::Full } else { Kind::Tight };
            self.say(kind, format!("Memory is {}, {used}", LEVEL_WORDS[now]));
        } else if now < was && now == 2 {
            self.say(Kind::Tight, format!("Memory is easing, {used}"));
        } else if now < 2 && was >= 2 {
            self.say(Kind::Calm, format!("Memory has recovered, {used}"));
        }
    }

    // ---------------------------------------------------------------- colors

    fn assign_slots(&mut self) {
        let keepers: Vec<&String> =
            self.apps.iter().take(SLOT_KEEPERS).map(|app| &app.name).collect();
        for slot in &mut self.slots {
            if !keepers.contains(&&*slot) {
                slot.clear();
            }
        }
        for (rank, name) in keepers.iter().take(SLOTS).enumerate() {
            if self.slots.contains(*name) {
                continue;
            }
            let mut slot = self.slots.iter().position(String::is_empty);
            if slot.is_none() && rank < SLOT_TAKERS {
                slot = Some(smallest_owner(&self.slots, &keepers));
            }
            if let Some(slot) = slot {
                self.slots[slot] = name.to_string();
            }
        }
    }

    fn stratum(&self) -> Stratum {
        let size = |name: &String| {
            self.apps.iter().find(|app| app.name == *name).map_or(0, |app| app.kib)
        };
        Stratum {
            used_kib: self.used_kib,
            total_kib: self.total_kib,
            bands: std::array::from_fn(|i| size(&self.slots[i])),
            owners: self.slots.clone(),
        }
    }

    // ---------------------------------------------------------- what to show

    /// The apps whose name contains the filter, biggest first.
    pub fn matching(&self, filter: &str) -> Vec<&App> {
        let wanted = filter.to_lowercase();
        self.apps.iter().filter(|app| app.name.to_lowercase().contains(&wanted)).collect()
    }

    /// Work out which row is lit. If the arrows or a click moved the cursor
    /// since the last frame, it moved over the list as it was then, so that is
    /// the list that says which app was meant. Otherwise the cursor follows
    /// the app.
    pub fn follow_pick(&mut self, filter: &str, cursor: usize) -> usize {
        if cursor != self.lit {
            if let Some(name) = self.listed.get(cursor) {
                self.picked = name.clone();
            }
        }
        let rows: Vec<String> = self.matching(filter).iter().map(|app| app.name.clone()).collect();
        let found = rows.iter().position(|name| *name == self.picked);
        let row = found.unwrap_or_else(|| self.lit.min(rows.len().saturating_sub(1)));
        // Filtered out is not forgotten; only an app that has quit loses its
        // place.
        let alive = self.apps.iter().any(|app| app.name == self.picked);
        if let (false, Some(name)) = (alive, rows.get(row)) {
            self.picked = name.clone();
        }
        self.listed = rows;
        self.lit = row;
        row
    }

    /// The app moving the most in one direction, if any is.
    fn mover(&self, direction: i64) -> Option<&App> {
        let mut found: Option<&App> = None;
        for app in self.apps.iter().filter(|app| app.heading() == direction) {
            if found.map_or(true, |best| app.change * direction > best.change * direction) {
                found = Some(app);
            }
        }
        found
    }

    /// The answer to "which app is using my memory, and is it growing?", in a
    /// sentence, and which way the mood goes.
    pub fn headline(&self) -> (String, i64) {
        let Some(top) = self.apps.first() else {
            return ("Waiting for the first reading.".into(), 0);
        };
        let when = format!("in {}", self.lately());
        if let Some(grower) = self.mover(1) {
            let lead = if std::ptr::eq(grower, top) {
                "is the biggest and still growing"
            } else {
                "is growing"
            };
            return (format!("{} {lead}: up {} {when}.", grower.name, size(grower.change)), 1);
        }
        let biggest = format!("{} is the biggest at {}.", top.name, size(top.kib));
        if let Some(app) = self.mover(-1) {
            return (format!("{biggest} {} gave back {} {when}.", app.name, size(-app.change)), -1);
        }
        (format!("{biggest} Nothing is growing."), 0)
    }

    /// When the machine would fill if it carried on like this, or "" if it
    /// would not soon.
    pub fn outlook(&self) -> String {
        let Some(base) = self.minute_ago(self.strata.len()) else {
            return String::new();
        };
        let rise = self.used_kib - self.strata[base].used_kib;
        if rise <= 0 || rise < self.total_kib / 100 {
            return String::new();
        }
        let elapsed = self.newest() - self.times[base];
        let left = (self.total_kib - self.used_kib) * elapsed / rise;
        if left > SOON_MS {
            return String::new();
        }
        // Nobody can say to the second, until it is seconds.
        let about = if left < 60_000 { left } else { left / 60_000 * 60_000 };
        format!("full in about {} at this pace", span(about))
    }

    pub fn used_percent(&self) -> i64 {
        percent_of(self.used_kib, self.total_kib)
    }
}

fn swing_text(name: &str, swing: &Swing, at: i64) -> String {
    let now = size(swing.best);
    if swing.from == 0 {
        return format!("{name} opened, now {now}");
    }
    let moved = size((swing.best - swing.from).abs());
    let verb = if swing.direction > 0 { "grew" } else { "gave back" };
    format!("{name} {verb} {moved} in {}, now {now}", span(at - swing.from_at))
}

/// The slot whose owner comes last in the list.
fn smallest_owner(slots: &[String], ranked: &[&String]) -> usize {
    let rank = |slot: usize| ranked.iter().position(|name| **name == slots[slot]);
    let mut found = 0;
    for slot in 0..slots.len() {
        if rank(slot) > rank(found) {
            found = slot;
        }
    }
    found
}

/// A whole percentage, rounded half up.
pub fn percent_of(part: i64, whole: i64) -> i64 {
    if whole > 0 {
        (part * 200 + whole) / (whole * 2)
    } else {
        0
    }
}

// ---------------------------------------------------------------------- words

const GIB: i64 = 1_048_576;

/// KiB as people say it: "512 KiB", "312 MiB", "2.1 GiB".
pub fn size(kib: i64) -> String {
    if kib < 1024 {
        return format!("{kib} KiB");
    }
    let mib = (kib + 512) / 1024;
    if mib < 1024 {
        return format!("{mib} MiB");
    }
    let gib = tenths(kib, GIB);
    if gib < 10_240 {
        format!("{} GiB", decimal(gib))
    } else {
        format!("{} TiB", decimal(tenths(kib, GIB * 1024)))
    }
}

/// `kib` in tenths of a unit, rounded half up.
fn tenths(kib: i64, unit: i64) -> i64 {
    (kib * 10 + unit / 2) / unit
}

fn decimal(value: i64) -> String {
    format!("{}.{}", value / 10, value % 10)
}

/// Milliseconds as "40s", "4m", "4m 5s" or "2h 3m".
pub fn span(ms: i64) -> String {
    let seconds = (ms / 1000).max(0);
    let minutes = seconds / 60;
    if seconds < 60 {
        format!("{seconds}s")
    } else if minutes >= 60 {
        format!("{}h {}m", minutes / 60, minutes % 60)
    } else if seconds % 60 == 0 {
        format!("{minutes}m")
    } else {
        format!("{minutes}m {}s", seconds % 60)
    }
}

/// A moment as local "hh:mm:ss".
pub fn time_of_day(at: i64, zone: i64) -> String {
    let seconds = (at + zone * 60_000) / 1000 % 86_400;
    format!("{:02}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60)
}
