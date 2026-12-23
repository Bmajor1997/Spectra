//! A checkpoint of Guardian's audit journal in the operating system's key
//! store, so a rewrite of the journal is detectable.
//!
//! The journal's receipts are SHA-256 linked, and the latest hash is written
//! next to them. Someone who can write those files can still replace them all
//! with a different, self-consistent chain, or restore an older copy. The
//! checkpoint (the record count and the hash there) is kept somewhere else: the
//! OS key store (Windows Credential Manager, macOS Keychain, the Secret Service
//! on Linux). Each check confirms that the chain on disk still passes through
//! the checkpoint, then moves the checkpoint forward.
//!
//! This makes a rewrite detectable, not impossible: a program running as the
//! same user can usually write the key store too. A mismatch is reported and
//! the checkpoint is not overwritten until the developer accepts the journal
//! as it is now.

use super::journal::{Checkpoint, Journal, Passes};
use serde::Serialize;

/// Where the checkpoint is kept.
pub trait KeyStore: Send {
    /// The store's name, for the developer ("Windows Credential Manager").
    fn name(&self) -> &'static str;
    /// The saved value, or `None` if there is none.
    fn get(&self) -> Result<Option<String>, String>;
    fn set(&self, value: &str) -> Result<(), String>;
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum State {
    /// Not checked yet in this launch.
    Unchecked,
    /// No checkpoint can be kept or read: tamper evidence relies on the files alone.
    Unavailable { reason: String },
    /// The chain passes through the checkpoint, which now marks `records`.
    Matches { records: u64 },
    /// The chain does not pass through the checkpoint.
    Mismatch { reason: String, records: u64 },
}

/// The journal as seen while it is held: its current point and how it
/// compares with the given checkpoint (`None` when none was given).
pub type Look = (Option<Checkpoint>, Option<Passes>);

pub struct Anchor {
    store: Option<Box<dyn KeyStore>>,
    state: State,
    /// A checkpoint was read or written in this launch, so a missing one was removed.
    seen: bool,
}

impl Anchor {
    pub fn new(store: Option<Box<dyn KeyStore>>) -> Self {
        Self {
            store,
            state: State::Unchecked,
            seen: false,
        }
    }

    pub fn state(&self) -> &State {
        &self.state
    }

    pub fn store_name(&self) -> Option<&'static str> {
        self.store.as_ref().map(|s| s.name())
    }

    /// Check the journal against the stored checkpoint and, when it matches,
    /// move the checkpoint to the journal's current point. `look` opens the
    /// journal (verifying its chain) and compares it with a checkpoint. Returns
    /// true when this check found a mismatch. A mismatch stays, unchecked and
    /// unchanged, until the developer accepts the journal: a key store that is
    /// briefly unavailable must not hide it, nor report it twice.
    pub fn refresh(
        &mut self,
        look: impl FnOnce(Option<&Checkpoint>) -> Result<Look, String>,
    ) -> bool {
        if matches!(self.state, State::Mismatch { .. }) {
            return false;
        }
        self.state = self.check(look);
        matches!(self.state, State::Mismatch { .. })
    }

    fn check(&mut self, look: impl FnOnce(Option<&Checkpoint>) -> Result<Look, String>) -> State {
        let Some(store) = &self.store else {
            return State::Unavailable {
                reason: "No supported key store on this system".into(),
            };
        };
        let stored = match store.get() {
            Ok(v) => v,
            Err(reason) => return State::Unavailable { reason },
        };
        let parsed = stored.as_deref().map(Checkpoint::decode);
        let (current, passes) = match look(parsed.as_ref().and_then(Option::as_ref)) {
            Ok(v) => v,
            // The files changed under Spectra while it ran, or fail their own
            // chain: that is the tampering the checkpoint is for.
            Err(e) if Journal::is_tampering(&e) => {
                return State::Mismatch {
                    reason: format!(
                        "The journal files fail their own checks ({e}): they were changed outside Spectra. Restart Spectra after restoring them."
                    ),
                    records: 0,
                }
            }
            Err(e) => {
                return State::Unavailable {
                    reason: format!("The journal could not be read: {e}"),
                }
            }
        };
        let Some(current) = current else {
            return State::Unchecked;
        };
        let mismatch = |reason: String, records| State::Mismatch { reason, records };
        match (parsed, passes) {
            (None, _) if self.seen => mismatch(
                format!("The checkpoint was removed from {}.", store.name()),
                0,
            ),
            (None, _) => self.write(&current),
            (Some(None), _) => mismatch(
                format!("The checkpoint in {} cannot be read.", store.name()),
                0,
            ),
            (Some(Some(cp)), Some(Passes::Yes)) => {
                self.seen = true;
                if cp == current {
                    State::Matches {
                        records: cp.records,
                    }
                } else {
                    self.write(&current)
                }
            }
            (Some(Some(cp)), Some(Passes::Shorter)) => {
                self.seen = true;
                mismatch(
                    format!(
                        "The journal has {} receipts, fewer than the {} at the checkpoint: receipts were removed or an older copy was restored.",
                        current.records, cp.records
                    ),
                    cp.records,
                )
            }
            (Some(Some(cp)), _) => {
                self.seen = true;
                mismatch(
                    format!(
                        "Receipt {} differs from the checkpoint: the journal was rewritten.",
                        cp.records
                    ),
                    cp.records,
                )
            }
        }
    }

    fn write(&mut self, current: &Checkpoint) -> State {
        let Some(store) = &self.store else {
            return State::Unchecked;
        };
        match store.set(&current.encode()) {
            Ok(()) => {
                self.seen = true;
                State::Matches {
                    records: current.records,
                }
            }
            Err(reason) => State::Unavailable {
                reason: format!("The checkpoint could not be saved: {reason}"),
            },
        }
    }

    /// The developer accepted the journal as it is now: checkpoint it.
    pub fn accept(&mut self, current: &Checkpoint) {
        self.state = self.write(current);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct Memory(Arc<Mutex<Option<String>>>, Arc<Mutex<bool>>);

    impl KeyStore for Memory {
        fn name(&self) -> &'static str {
            "the test key store"
        }
        fn get(&self) -> Result<Option<String>, String> {
            if *self.1.lock().unwrap() {
                return Err("locked".into());
            }
            Ok(self.0.lock().unwrap().clone())
        }
        fn set(&self, value: &str) -> Result<(), String> {
            *self.0.lock().unwrap() = Some(value.to_owned());
            Ok(())
        }
    }

    fn check(a: &mut Anchor, dir: &std::path::Path) -> bool {
        a.refresh(|cp| {
            let mut j = Journal::default();
            let passes = j.open_at(dir, cp)?;
            Ok((j.current(), passes))
        })
    }

    fn journal(dir: &std::path::Path, events: &[&'static str]) {
        let mut j = Journal::default();
        j.open(dir).unwrap();
        for e in events {
            j.append(e, "subject").unwrap();
        }
    }

    #[test]
    fn the_checkpoint_follows_the_journal_while_it_only_grows() {
        let dir = tempfile::tempdir().unwrap();
        let store = Memory::default();
        let mut a = Anchor::new(Some(Box::new(store.clone())));
        journal(dir.path(), &["blocked"]);
        assert!(!check(&mut a, dir.path()));
        assert_eq!(a.state(), &State::Matches { records: 2 });
        journal(dir.path(), &["blocked", "approved"]);
        check(&mut a, dir.path());
        assert_eq!(a.state(), &State::Matches { records: 4 });
        let saved = Checkpoint::decode(&store.0.lock().unwrap().clone().unwrap()).unwrap();
        assert_eq!(saved.records, 4);
        // A new launch, with the same key store: still matches.
        let mut next = Anchor::new(Some(Box::new(store)));
        check(&mut next, dir.path());
        assert_eq!(next.state(), &State::Matches { records: 4 });
    }

    #[test]
    fn a_journal_rewritten_with_its_head_file_is_detected() {
        let dir = tempfile::tempdir().unwrap();
        let store = Memory::default();
        journal(dir.path(), &["blocked", "approved"]);
        let mut a = Anchor::new(Some(Box::new(store.clone())));
        check(&mut a, dir.path());
        // Someone replaces the log and its head file with a different chain of
        // the same length that verifies on its own.
        for f in ["guardian-v1.log", "guardian-v2.head"] {
            fs::remove_file(dir.path().join(f)).unwrap();
        }
        journal(dir.path(), &["denied", "denied"]);
        let mut next = Anchor::new(Some(Box::new(store.clone())));
        assert!(
            check(&mut next, dir.path()),
            "a new mismatch is reported once"
        );
        assert!(
            matches!(next.state(), State::Mismatch { reason, .. } if reason.contains("rewritten"))
        );
        // It is not overwritten by later checks, so it stays reported.
        assert!(!check(&mut next, dir.path()));
        assert!(matches!(next.state(), State::Mismatch { .. }));
        // Until the developer accepts the journal as it is.
        let mut j = Journal::default();
        j.open(dir.path()).unwrap();
        next.accept(&j.current().unwrap());
        assert!(matches!(next.state(), State::Matches { .. }));
        check(&mut next, dir.path());
        assert!(matches!(next.state(), State::Matches { .. }));
    }

    #[test]
    fn an_older_copy_restored_or_a_removed_checkpoint_is_detected() {
        let dir = tempfile::tempdir().unwrap();
        let old = tempfile::tempdir().unwrap();
        journal(dir.path(), &["blocked"]);
        for f in ["guardian-v1.log", "guardian-v2.head"] {
            fs::copy(dir.path().join(f), old.path().join(f)).unwrap();
        }
        let store = Memory::default();
        journal(dir.path(), &["denied", "denied"]);
        let mut a = Anchor::new(Some(Box::new(store.clone())));
        check(&mut a, dir.path());
        // The older, shorter copy is put back.
        for f in ["guardian-v1.log", "guardian-v2.head"] {
            fs::copy(old.path().join(f), dir.path().join(f)).unwrap();
        }
        let mut next = Anchor::new(Some(Box::new(store.clone())));
        check(&mut next, dir.path());
        assert!(matches!(next.state(), State::Mismatch { reason, .. } if reason.contains("fewer")));
        // The checkpoint itself deleted during a launch.
        let fresh = tempfile::tempdir().unwrap();
        journal(fresh.path(), &["blocked"]);
        let store = Memory::default();
        let mut a = Anchor::new(Some(Box::new(store.clone())));
        check(&mut a, fresh.path());
        *store.0.lock().unwrap() = None;
        check(&mut a, fresh.path());
        assert!(matches!(a.state(), State::Mismatch { reason, .. } if reason.contains("removed")));
        // A value that is not a checkpoint (seen by a new launch: a mismatch
        // already reported stays as it was).
        *store.0.lock().unwrap() = Some("spectra-audit-1 x y".into());
        let mut b = Anchor::new(Some(Box::new(store.clone())));
        check(&mut b, fresh.path());
        assert!(
            matches!(b.state(), State::Mismatch { reason, .. } if reason.contains("cannot be read"))
        );
    }

    #[test]
    fn a_mismatch_stays_while_the_key_store_is_briefly_unavailable() {
        let dir = tempfile::tempdir().unwrap();
        let old = tempfile::tempdir().unwrap();
        journal(dir.path(), &["blocked"]);
        for f in ["guardian-v1.log", "guardian-v2.head"] {
            fs::copy(dir.path().join(f), old.path().join(f)).unwrap();
        }
        journal(dir.path(), &["denied"]);
        let store = Memory::default();
        let mut a = Anchor::new(Some(Box::new(store.clone())));
        check(&mut a, dir.path());
        for f in ["guardian-v1.log", "guardian-v2.head"] {
            fs::copy(old.path().join(f), dir.path().join(f)).unwrap();
        }
        assert!(check(&mut a, dir.path()));
        let reported = a.state().clone();
        // The key store locks: the warning neither goes away nor repeats.
        *store.1.lock().unwrap() = true;
        assert!(!check(&mut a, dir.path()));
        assert_eq!(a.state(), &reported);
        *store.1.lock().unwrap() = false;
        assert!(!check(&mut a, dir.path()), "reported once");
        assert_eq!(a.state(), &reported);
    }

    #[test]
    fn journal_files_that_fail_their_own_checks_are_a_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        journal(dir.path(), &["blocked", "approved"]);
        let mut a = Anchor::new(Some(Box::new(Memory::default())));
        check(&mut a, dir.path());
        let log = dir.path().join("guardian-v1.log");
        let text = fs::read_to_string(&log).unwrap();
        fs::write(&log, text.replacen("approved", "denied", 1)).unwrap();
        assert!(check(&mut a, dir.path()));
        assert!(
            matches!(a.state(), State::Mismatch { reason, .. } if reason.contains("fail their own checks"))
        );
        // A journal that cannot be read for now is not tampering.
        assert!(!Journal::is_tampering("Cannot open audit log"));
    }

    #[test]
    fn without_a_key_store_the_state_says_so() {
        let dir = tempfile::tempdir().unwrap();
        journal(dir.path(), &["blocked"]);
        let mut none = Anchor::new(None);
        check(&mut none, dir.path());
        assert!(matches!(none.state(), State::Unavailable { .. }));
        let store = Memory::default();
        *store.1.lock().unwrap() = true;
        let mut locked = Anchor::new(Some(Box::new(store)));
        check(&mut locked, dir.path());
        assert_eq!(
            locked.state(),
            &State::Unavailable {
                reason: "locked".into()
            }
        );
    }
}
