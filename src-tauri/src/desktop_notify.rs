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
    let mut notice = notify_rust::Notification::new();
    notice.summary(&title).auto_icon();
    if let Some(body) = body {
        notice.body(&body);
    }
    let identifier = &app.config().identifier;
    #[cfg(windows)]
    {
        // Windows knows this name only for an installed app. A build folder borrows PowerShell's.
        let built_here = tauri::utils::platform::current_exe().is_ok_and(|exe| {
            exe.parent()
                .is_some_and(|dir| dir.ends_with("target/debug") || dir.ends_with("target/release"))
        });
        if !built_here {
            notice.app_id(identifier);
        }
    }
    #[cfg(target_os = "macos")]
    let _ = notify_rust::set_application(if tauri::is_dev() {
        "com.apple.Terminal"
    } else {
        identifier
    });
    #[cfg(target_os = "linux")]
    let _ = identifier;
    std::thread::Builder::new()
        .name("notification".into())
        .spawn(move || send(&notice))
        .is_ok()
}

#[cfg(not(target_os = "linux"))]
fn send(notice: &notify_rust::Notification) {
    let _ = notice.show();
}

/// GNOME closes a notification when the connection that sent it ends, so the latest ones keep theirs.
#[cfg(target_os = "linux")]
fn send(notice: &notify_rust::Notification) {
    const KEPT: usize = 8;
    static SHOWN: Mutex<std::collections::VecDeque<notify_rust::NotificationHandle>> =
        Mutex::new(std::collections::VecDeque::new());
    let Ok(handle) = notice.show() else { return };
    let Ok(mut shown) = SHOWN.lock() else { return };
    shown.push_back(handle);
    if shown.len() > KEPT {
        shown.pop_front();
    }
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

    /// Run by the test below in a process of its own, which has a private bus as its session bus.
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "a helper of the next test"]
    fn send_two_notifications() {
        for title in ["first", "second"] {
            let mut notice = notify_rust::Notification::new();
            send(notice.summary(title));
        }
        std::thread::sleep(Duration::from_secs(30));
    }

    /// Against a stand-in notification server: it checks Spectra's calls, not how GNOME draws them.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_notification_keeps_its_connection_while_the_next_one_shows() {
        use gio::glib::{self, prelude::*};
        use std::io::{BufRead, BufReader};
        use std::process::{Child, Command, Stdio};

        const NAME: &str = "org.freedesktop.Notifications";
        const XML: &str = r#"<node><interface name="org.freedesktop.Notifications">
 <method name="Notify"><arg type="s" direction="in"/><arg type="u" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="as" direction="in"/><arg type="a{sv}" direction="in"/><arg type="i" direction="in"/><arg type="u" direction="out"/></method>
</interface></node>"#;
        struct Stopped(Child);
        impl Drop for Stopped {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let Ok(mut daemon) = Command::new("dbus-daemon")
            .args(["--session", "--nofork", "--print-address=1"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map(Stopped)
        else {
            eprintln!("dbus-daemon is not installed: notification test not run");
            return;
        };
        let mut address = String::new();
        BufReader::new(daemon.0.stdout.as_mut().unwrap())
            .read_line(&mut address)
            .unwrap();
        let address = address.trim().to_owned();

        let ctx = glib::MainContext::new();
        ctx.with_thread_default(|| {
            let bus = gio::DBusConnection::for_address_sync(
                &address,
                gio::DBusConnectionFlags::AUTHENTICATION_CLIENT
                    | gio::DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
                None,
                gio::Cancellable::NONE,
            )
            .unwrap();
            let ask = |method: &str, given: glib::Variant| {
                bus.call_sync(
                    Some("org.freedesktop.DBus"),
                    "/org/freedesktop/DBus",
                    "org.freedesktop.DBus",
                    method,
                    Some(&given),
                    None,
                    gio::DBusCallFlags::NONE,
                    5000,
                    gio::Cancellable::NONE,
                )
                .unwrap()
            };
            ask("RequestName", (NAME, 4u32).to_variant());
            let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<(String, String)>::new()));
            let calls = seen.clone();
            let node = gio::DBusNodeInfo::for_xml(XML).unwrap();
            bus.register_object(
                "/org/freedesktop/Notifications",
                &node.lookup_interface(NAME).unwrap(),
            )
            .method_call(move |_, sender, _, _, _, given, call| {
                let title = given.child_value(3).str().unwrap().to_owned();
                calls.borrow_mut().push((sender.unwrap().to_owned(), title));
                let id = calls.borrow().len() as u32;
                call.return_value(Some(&(id,).to_variant()));
            })
            .build()
            .unwrap();

            let _app = Stopped(
                Command::new(std::env::current_exe().unwrap())
                    .args(["--ignored", "send_two_notifications"])
                    .env("DBUS_SESSION_BUS_ADDRESS", &address)
                    .stdout(Stdio::null())
                    .spawn()
                    .unwrap(),
            );
            let end = Instant::now() + Duration::from_secs(20);
            while seen.borrow().len() < 2 && Instant::now() < end {
                ctx.iteration(false);
                std::thread::sleep(Duration::from_millis(10));
            }
            // A dropped connection takes a moment to leave the bus.
            std::thread::sleep(Duration::from_millis(500));
            let seen = seen.borrow();
            let titles: Vec<_> = seen.iter().map(|(_, title)| title.as_str()).collect();
            assert_eq!(titles, ["first", "second"]);
            for (sender, title) in seen.iter() {
                let there = ask("NameHasOwner", (sender.as_str(),).to_variant());
                assert_eq!(there.child_value(0).get(), Some(true), "{title}");
            }
        })
        .unwrap();
    }
}
