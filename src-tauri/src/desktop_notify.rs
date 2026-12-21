//! Operating-system notifications for finished agent runs and checks.
//!
//! The webview gets no notification permission: it asks this command, which
//! shows a notification only while the Spectra window is not focused, cleans
//! the text and keeps notifications at least two seconds apart. A notice that
//! arrives sooner is held and shown when the gap ends (several held notices
//! become one summary), so a failure right after a pass is not lost. The
//! in-app list keeps every notice either way.

use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_notification::NotificationExt;

/// When the last notification was shown, and notices held until the gap ends.
#[derive(Default)]
pub struct NotifyGate(Mutex<GateState>);

#[derive(Default)]
struct GateState {
    last: Option<Instant>,
    held: Option<Held>,
}

#[derive(Clone, Debug, PartialEq)]
struct Held {
    title: String,
    body: Option<String>,
    /// Notices held since the last one shown, this one included.
    count: u32,
}

const MIN_GAP: Duration = Duration::from_secs(2);
const MAX_TITLE: usize = 120;
const MAX_BODY: usize = 240;

/// Strip control characters (including newlines) and cap the length.
fn clean(text: &str, max: usize) -> String {
    let flat: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = flat.trim();
    if trimmed.chars().count() <= max {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max - 1).collect();
    out.push('…');
    out
}

enum Decision {
    /// Show now.
    Show,
    /// Held; the caller must schedule a flush after this delay.
    Hold(Duration),
    /// Held behind an already scheduled flush.
    Queued,
}

/// Decide whether a notice can be shown at `now`, holding it otherwise.
fn admit(state: &mut GateState, now: Instant, title: String, body: Option<String>) -> Decision {
    let wait = state
        .last
        .map(|t| MIN_GAP.saturating_sub(now.duration_since(t)))
        .unwrap_or_default();
    if wait.is_zero() && state.held.is_none() {
        state.last = Some(now);
        return Decision::Show;
    }
    let scheduled = state.held.is_some();
    let count = state.held.as_ref().map_or(0, |h| h.count) + 1;
    state.held = Some(Held { title, body, count });
    if scheduled {
        Decision::Queued
    } else {
        Decision::Hold(wait)
    }
}

/// Take the held notices as one notification: the latest notice, or a summary.
fn take_held(state: &mut GateState, now: Instant) -> Option<(String, Option<String>)> {
    let held = state.held.take()?;
    state.last = Some(now);
    Some(if held.count <= 1 {
        (held.title, held.body)
    } else {
        (
            held.title,
            Some(format!(
                "and {} more finished. Open Spectra's notifications to see them all.",
                held.count - 1
            )),
        )
    })
}

fn focused(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(true)
}

fn show(app: &AppHandle, title: String, body: Option<String>) -> bool {
    let mut builder = app.notification().builder().title(title);
    if let Some(body) = body {
        builder = builder.body(body);
    }
    builder.show().is_ok()
}

/// Show a desktop notification while the window is not focused. Returns
/// whether it was shown or held to be shown shortly; false while the window
/// is focused or when the operating system refuses.
#[tauri::command]
pub fn desktop_notify(
    app: AppHandle,
    gate: State<'_, NotifyGate>,
    title: String,
    body: Option<String>,
) -> bool {
    if focused(&app) {
        return false;
    }
    let title = clean(&title, MAX_TITLE);
    if title.is_empty() {
        return false;
    }
    let body = body.map(|b| clean(&b, MAX_BODY)).filter(|b| !b.is_empty());
    let decision = {
        let Ok(mut state) = gate.0.lock() else {
            return false;
        };
        admit(&mut state, Instant::now(), title.clone(), body.clone())
    };
    match decision {
        Decision::Show => show(&app, title, body),
        Decision::Queued => true,
        Decision::Hold(wait) => {
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(wait);
                let gate = app.state::<NotifyGate>();
                let next = gate
                    .0
                    .lock()
                    .ok()
                    .and_then(|mut s| take_held(&mut s, Instant::now()));
                // The user may have come back meanwhile: the in-app list has it.
                if let Some((title, body)) = next.filter(|_| !focused(&app)) {
                    show(&app, title, body);
                }
            });
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_flattens_control_characters_and_caps_length() {
        assert_eq!(clean("  a\nb\tc\u{7}  ", 20), "a b c");
        let long = "x".repeat(200);
        let out = clean(&long, MAX_TITLE);
        assert_eq!(out.chars().count(), MAX_TITLE);
        assert!(out.ends_with('…'));
    }

    #[test]
    fn notices_within_the_gap_are_held_not_dropped() {
        let start = Instant::now();
        let mut s = GateState::default();
        assert!(matches!(
            admit(&mut s, start, "Check passed".into(), None),
            Decision::Show
        ));
        let held = admit(
            &mut s,
            start + Duration::from_millis(500),
            "Check failed".into(),
            Some("exit 1".into()),
        );
        assert!(matches!(held, Decision::Hold(w) if w == Duration::from_millis(1500)));
        assert_eq!(
            take_held(&mut s, start + MIN_GAP),
            Some(("Check failed".to_string(), Some("exit 1".to_string())))
        );
        assert!(take_held(&mut s, start + MIN_GAP).is_none());
    }

    #[test]
    fn several_held_notices_become_one_summary() {
        let start = Instant::now();
        let mut s = GateState::default();
        admit(&mut s, start, "a".into(), None);
        assert!(matches!(
            admit(&mut s, start, "b".into(), None),
            Decision::Hold(_)
        ));
        assert!(matches!(
            admit(&mut s, start, "c".into(), None),
            Decision::Queued
        ));
        let (title, body) = take_held(&mut s, start + MIN_GAP).unwrap();
        assert_eq!(title, "c");
        assert!(body.unwrap().starts_with("and 1 more"));
        // After the gap a new notice shows at once.
        assert!(matches!(
            admit(&mut s, start + MIN_GAP * 2, "d".into(), None),
            Decision::Show
        ));
    }
}
