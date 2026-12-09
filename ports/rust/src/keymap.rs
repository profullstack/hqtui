//! Named key bindings with scopes, and the help text that comes free with them.
//!
//! ```
//! use hqtui::keymap::{Binding, Keymap};
//!
//! let keys = Keymap::new(vec![
//!     Binding::new(["ctrl+s"], "save").help("Save"),
//!     Binding::new(["x", "delete"], "remove").help("Remove").scope("list"),
//! ]);
//! assert_eq!(keys.help(&["list"])[0].keys, "x/delete");
//! // For each key event: match keys.action(&key, &["list"]) { Some("save") => .. }
//! ```

use std::collections::BTreeSet;
use std::fmt;
use std::rc::Rc;

use crate::input::{match_key, KeyEvent};

pub const GLOBAL_SCOPE: &str = "global";

#[derive(Clone)]
pub struct Binding {
    pub keys: Vec<String>,
    pub action: String,
    /// What it does, for the help. Bindings without it are not listed.
    pub help: Option<String>,
    /// Where it applies. Default "global".
    pub scope: String,
    /// Skipped, and left out of the help, while this returns false.
    pub when: Option<Rc<dyn Fn() -> bool>>,
}

impl Binding {
    pub fn new<I, S>(keys: I, action: impl Into<String>) -> Binding
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        Binding {
            keys: keys.into_iter().map(Into::into).collect(),
            action: action.into(),
            help: None,
            scope: GLOBAL_SCOPE.into(),
            when: None,
        }
    }

    pub fn help(mut self, text: impl Into<String>) -> Binding {
        self.help = Some(text.into());
        self
    }

    pub fn scope(mut self, scope: impl Into<String>) -> Binding {
        self.scope = scope.into();
        self
    }

    pub fn when(mut self, condition: impl Fn() -> bool + 'static) -> Binding {
        self.when = Some(Rc::new(condition));
        self
    }
}

impl fmt::Debug for Binding {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Binding")
            .field("keys", &self.keys)
            .field("action", &self.action)
            .field("scope", &self.scope)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HelpEntry {
    pub keys: String,
    pub help: String,
}

#[derive(Clone, Debug, Default)]
pub struct Keymap {
    bindings: Vec<Binding>,
    disabled: BTreeSet<String>,
}

impl Keymap {
    pub fn new(bindings: Vec<Binding>) -> Keymap {
        Keymap { bindings, disabled: BTreeSet::new() }
    }

    /// The bindings live in `scopes`, innermost scope first.
    fn active(&self, scopes: &[&str]) -> Vec<&Binding> {
        let mut order = scopes.to_vec();
        if !order.contains(&GLOBAL_SCOPE) {
            order.push(GLOBAL_SCOPE);
        }
        order
            .into_iter()
            .filter(|scope| !self.disabled.contains(*scope))
            .flat_map(|scope| self.bindings.iter().filter(move |b| b.scope == scope))
            .filter(|b| b.when.as_ref().map_or(true, |when| when()))
            .collect()
    }

    /// The action for a key. Scopes are tried innermost first, so a list can
    /// take a key its screen also uses. "global" is always tried, last unless
    /// you place it.
    pub fn action(&self, event: &KeyEvent, scopes: &[&str]) -> Option<&str> {
        self.active(scopes)
            .into_iter()
            .find(|b| b.keys.iter().any(|key| match_key(event, key)))
            .map(|b| b.action.as_str())
    }

    /// What the keys do here. A key an inner scope took over is listed once, as
    /// that.
    pub fn help(&self, scopes: &[&str]) -> Vec<HelpEntry> {
        let mut taken = BTreeSet::new();
        let mut out = Vec::new();
        for binding in self.active(scopes) {
            let keys: Vec<&str> =
                binding.keys.iter().map(String::as_str).filter(|key| !taken.contains(key)).collect();
            taken.extend(keys.iter().copied());
            match &binding.help {
                Some(help) if !help.is_empty() && !keys.is_empty() => {
                    out.push(HelpEntry { keys: keys.join("/"), help: help.clone() });
                }
                _ => {}
            }
        }
        out
    }

    /// Switch a whole scope off, e.g. every shortcut while a text field has the
    /// keys.
    pub fn set_scope(&mut self, scope: &str, enabled: bool) {
        if enabled {
            self.disabled.remove(scope);
        } else {
            self.disabled.insert(scope.to_string());
        }
    }
}
