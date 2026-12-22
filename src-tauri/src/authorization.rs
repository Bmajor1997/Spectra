//! Guardian's authorization window: Spectra's own approval surface in place of
//! a generic operating-system message box.
//!
//! Each request opens a separate window (`guardian-<id>`) that shows a request
//! built here, in Rust. The main window cannot read, change or answer it:
//!
//! - the decision command accepts an answer only from the window whose label
//!   matches the request; Tauri sets the label of the calling webview, and the
//!   main window has no permission to create windows;
//! - an answer that arrives before the request has been on screen for a moment
//!   is refused, so a click aimed at something else cannot approve it;
//! - closing the window, pressing Escape or letting it expire denies.
//!
//! The enforcement around each decision (Guardian's pause epoch, revision and
//! path checks, the audit journal) stays with the callers in `guardian.rs`.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Mutex,
    },
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

/// How long a request stays open before it is denied as expired.
pub const TTL: Duration = Duration::from_secs(120);
/// Answers sooner than this after the window opens are refused.
const SETTLE: Duration = Duration::from_millis(400);
pub const PREFIX: &str = "guardian-";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Risk {
    Moderate,
    High,
    Critical,
}

/// What the person deciding needs to know, in plain language first; raw paths,
/// revisions and arguments go in `technical`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub title: String,
    pub summary: String,
    /// Who initiated it (the developer, or an agent run through Relay).
    pub initiator: String,
    pub action: String,
    pub why: String,
    pub resources: Vec<String>,
    pub risk: Risk,
    /// Inside or outside a sandbox, and where.
    pub execution: String,
    pub privileges: String,
    pub approve: String,
    pub deny: String,
    /// The Guardian rule that requires this decision.
    pub policy: String,
    /// Untrusted text quoted for review (a prompt, an excerpt), if any.
    pub quote: Option<String>,
    pub technical: Vec<(String, String)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Approved,
    Denied,
    Expired,
    /// The window could not be shown; nothing was approved.
    Unavailable,
}

struct Slot {
    ask: Ask,
    answer: mpsc::Sender<bool>,
    /// When the window first read the request, i.e. when it could be on screen.
    /// Building the window and loading its page can outlast [`SETTLE`], so the
    /// time it was opened says nothing about how long it has been visible.
    shown: Option<Instant>,
    expires: Instant,
}

#[derive(Default)]
pub struct Pending {
    next: AtomicU64,
    map: Mutex<HashMap<u64, Slot>>,
}

fn id_of(label: &str) -> Option<u64> {
    label.strip_prefix(PREFIX)?.parse().ok()
}

impl Pending {
    fn open(&self, ask: Ask) -> (u64, mpsc::Receiver<bool>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (answer, rx) = mpsc::channel();
        let now = Instant::now();
        if let Ok(mut m) = self.map.lock() {
            m.insert(
                id,
                Slot {
                    ask,
                    answer,
                    shown: None,
                    expires: now + TTL,
                },
            );
        }
        (id, rx)
    }

    fn close(&self, id: u64) {
        if let Ok(mut m) = self.map.lock() {
            m.remove(&id);
        }
    }

    /// The request shown in the window with this label.
    fn request(&self, label: &str) -> Result<(Ask, u64), String> {
        let id = id_of(label).ok_or("Not a Guardian window")?;
        let mut m = self.map.lock().map_err(|_| "Guardian unavailable")?;
        let s = m.get_mut(&id).ok_or("Request is no longer open")?;
        let now = Instant::now();
        s.shown.get_or_insert(now);
        let left = s.expires.saturating_duration_since(now);
        Ok((s.ask.clone(), left.as_millis() as u64))
    }

    /// An answer from the window with this label.
    fn decide(&self, label: &str, approve: bool, at: Instant) -> Result<(), String> {
        let id = id_of(label).ok_or("Not a Guardian window")?;
        let m = self.map.lock().map_err(|_| "Guardian unavailable")?;
        let s = m.get(&id).ok_or("Request is no longer open")?;
        if approve
            && s.shown
                .is_none_or(|shown| at.duration_since(shown) < SETTLE)
        {
            return Err("Too soon".into());
        }
        if approve && at >= s.expires {
            return Err("Request expired".into());
        }
        s.answer
            .send(approve)
            .map_err(|_| "Request is no longer open".into())
    }

    /// Closing the window denies (no-op once answered).
    fn dismissed(&self, label: &str) {
        if let Some(s) = id_of(label).and_then(|id| self.map.lock().ok()?.remove(&id)) {
            let _ = s.answer.send(false);
        }
    }
}

fn wait(rx: &mpsc::Receiver<bool>) -> Outcome {
    match rx.recv_timeout(TTL) {
        Ok(true) => Outcome::Approved,
        Ok(false) | Err(mpsc::RecvTimeoutError::Disconnected) => Outcome::Denied,
        Err(mpsc::RecvTimeoutError::Timeout) => Outcome::Expired,
    }
}

/// Show a request in Guardian's window and wait for the decision. Call from a
/// blocking thread, never from the main thread.
pub fn ask(app: &AppHandle, ask: Ask) -> Outcome {
    let pending = app.state::<Pending>();
    let (id, rx) = pending.open(ask.clone());
    let label = format!("{PREFIX}{id}");
    let mut builder =
        WebviewWindowBuilder::new(app, &label, WebviewUrl::App("guardian.html".into()))
            .title(format!("Spectra · Guardian · {}", ask.title))
            .inner_size(560.0, 640.0)
            .min_inner_size(440.0, 420.0)
            .center()
            .focused(true)
            .always_on_top(true)
            .background_color(tauri::window::Color(8, 10, 14, 255));
    if let Some(main) = app.get_webview_window("main") {
        builder = match builder.parent(&main) {
            Ok(b) => b,
            Err(_) => {
                pending.close(id);
                return Outcome::Unavailable;
            }
        };
    }
    let window: WebviewWindow = match builder.build() {
        Ok(w) => w,
        Err(_) => {
            pending.close(id);
            return Outcome::Unavailable;
        }
    };
    let (app2, label2) = (app.clone(), label.clone());
    window.on_window_event(move |e| {
        if matches!(
            e,
            WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
        ) {
            app2.state::<Pending>().dismissed(&label2);
        }
    });
    let outcome = wait(&rx);
    pending.close(id);
    let _ = window.destroy();
    outcome
}

/// A plain notice turned into a request (policy changes, paid requests).
pub fn notice(title: &str, summary: &str, risk: Risk, details: String) -> Ask {
    Ask {
        title: title.into(),
        summary: summary.into(),
        initiator: "You".into(),
        action: summary.into(),
        why: "Guardian asks before this kind of change.".into(),
        resources: vec![],
        risk,
        execution: "Decided by Spectra on this computer.".into(),
        privileges: "Your account's.".into(),
        approve: "The change is made once.".into(),
        deny: "Nothing changes.".into(),
        policy: "Guardian C1: centralized native authorization for sensitive operations.".into(),
        quote: None,
        technical: vec![("Details".into(), details)],
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    ask: Ask,
    expires_in_ms: u64,
}

/// The request for the calling Guardian window.
#[tauri::command]
pub fn guardian_request(
    window: WebviewWindow,
    pending: tauri::State<'_, Pending>,
) -> Result<Shown, String> {
    let (ask, expires_in_ms) = pending.request(window.label())?;
    Ok(Shown { ask, expires_in_ms })
}

/// The decision from the calling Guardian window (refused from any other window).
#[tauri::command]
pub fn guardian_decide(
    window: WebviewWindow,
    pending: tauri::State<'_, Pending>,
    approve: bool,
) -> Result<(), String> {
    pending.decide(window.label(), approve, Instant::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Ask {
        notice("Test", "Do a thing", Risk::High, "x".into())
    }

    #[test]
    fn only_the_matching_window_can_answer() {
        let p = Pending::default();
        let (id, rx) = p.open(sample());
        let later = Instant::now() + SETTLE * 2;
        for label in [
            "main",
            "guardian-",
            "guardian-x",
            "guardian-999",
            "xguardian-1",
        ] {
            assert!(p.decide(label, true, later).is_err(), "{label}");
            assert!(p.request(label).is_err(), "{label}");
        }
        assert!(rx.try_recv().is_err());
        let label = format!("{PREFIX}{id}");
        assert_eq!(p.request(&label).unwrap().0.title, "Test");
        p.decide(&label, true, later).unwrap();
        assert_eq!(wait(&rx), Outcome::Approved);
    }

    #[test]
    fn an_immediate_approval_is_refused_but_denial_is_not() {
        let p = Pending::default();
        let (id, rx) = p.open(sample());
        let label = format!("{PREFIX}{id}");
        // Never shown: not approvable however long it has been open.
        assert!(p.decide(&label, true, Instant::now() + SETTLE).is_err());
        // Opened long ago but only now on screen: still too soon.
        p.request(&label).unwrap();
        assert!(p.decide(&label, true, Instant::now()).is_err());
        p.decide(&label, false, Instant::now()).unwrap();
        assert_eq!(wait(&rx), Outcome::Denied);
    }

    #[test]
    fn closing_denies_and_an_expired_request_cannot_be_approved() {
        let p = Pending::default();
        let (id, rx) = p.open(sample());
        let label = format!("{PREFIX}{id}");
        p.dismissed(&label);
        assert_eq!(wait(&rx), Outcome::Denied);
        assert!(p.decide(&label, true, Instant::now() + SETTLE).is_err());

        let (id, _rx) = p.open(sample());
        let label = format!("{PREFIX}{id}");
        assert!(p.decide(&label, true, Instant::now() + TTL).is_err());
    }

    #[test]
    fn a_closed_request_is_gone() {
        let p = Pending::default();
        let (id, rx) = p.open(sample());
        p.close(id);
        assert!(p.request(&format!("{PREFIX}{id}")).is_err());
        assert_eq!(wait(&rx), Outcome::Denied);
    }
}
