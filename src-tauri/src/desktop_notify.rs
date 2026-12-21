//! Operating-system notifications for finished agent runs and checks.
//!
//! The webview gets no notification permission: it asks this command, which
//! shows a notification only while the Spectra window is not focused, cleans
//! the text and limits how often one can appear. The in-app list keeps every
//! notice either way.

use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_notification::NotificationExt;

/// Time of the last notification shown.
#[derive(Default)]
pub struct NotifyGate(Mutex<Option<Instant>>);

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

/// Whether enough time has passed since the last notification; records `now` if so.
fn admit(last: &mut Option<Instant>, now: Instant) -> bool {
    if last.is_some_and(|t| now.duration_since(t) < MIN_GAP) {
        return false;
    }
    *last = Some(now);
    true
}

/// Show a desktop notification. Returns whether one was shown: not while the
/// window is focused, not within two seconds of the previous one, and not when
/// the operating system refuses.
#[tauri::command]
pub fn desktop_notify(
    app: AppHandle,
    gate: State<'_, NotifyGate>,
    title: String,
    body: Option<String>,
) -> bool {
    let focused = app
        .get_webview_window("main")
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(true);
    if focused {
        return false;
    }
    let title = clean(&title, MAX_TITLE);
    if title.is_empty() {
        return false;
    }
    {
        let Ok(mut last) = gate.0.lock() else {
            return false;
        };
        if !admit(&mut last, Instant::now()) {
            return false;
        }
    }
    let mut builder = app.notification().builder().title(title);
    if let Some(body) = body.map(|b| clean(&b, MAX_BODY)).filter(|b| !b.is_empty()) {
        builder = builder.body(body);
    }
    builder.show().is_ok()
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
    fn admit_spaces_notifications_out() {
        let start = Instant::now();
        let mut last = None;
        assert!(admit(&mut last, start));
        assert!(!admit(&mut last, start + Duration::from_millis(500)));
        assert!(admit(&mut last, start + MIN_GAP));
    }
}
