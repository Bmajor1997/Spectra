//! Closing the main window waits for the webview's pending saves.
//!
//! Some records (Relay decisions) are written shortly after they change. When
//! the window is asked to close, the close is held, the webview is told, and it
//! calls `ready_to_close` once its saves have finished. If it does not answer
//! in time (it is unresponsive or the page never loaded), the window closes
//! anyway, so a stuck page can never keep it open.
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};

/// Emitted to the webview when a close is held for its saves.
pub const CLOSING_EVENT: &str = "spectra://closing";
/// The longest a close waits for the webview.
const WAIT: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Closing {
    /// A close is being held for the webview.
    held: AtomicBool,
    /// The window may close without waiting again.
    done: AtomicBool,
    /// The held close is a quit from the tray: exit the app, not just the window.
    exit: AtomicBool,
    /// How many times the webview has said its saves finished.
    answers: AtomicU64,
}

/// Ask the webview to finish its pending saves and wait until it says so, or
/// until the usual timeout, without closing anything (used before an update
/// replaces Spectra). Blocking: call it off the main thread.
pub fn flush<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<Closing>();
    let before = state.answers.load(Ordering::SeqCst);
    if app.emit_to("main", CLOSING_EVENT, ()).is_err() {
        return;
    }
    let started = std::time::Instant::now();
    while state.answers.load(Ordering::SeqCst) == before && started.elapsed() < WAIT {
        std::thread::sleep(Duration::from_millis(25));
    }
}

pub fn on_event<R: Runtime>(w: &Window<R>, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    let state = w.state::<Closing>();
    // Closing to the tray only hides the window: nothing ends, so nothing waits.
    if w.label() != "main"
        || state.done.load(Ordering::SeqCst)
        || crate::background::glue::hides_on_close(w)
    {
        return;
    }
    api.prevent_close();
    hold(w.app_handle());
}

/// Quit Spectra (from the tray) once the webview's saves have finished, as a
/// close of the main window does.
pub fn quit<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<Closing>();
    state.exit.store(true, Ordering::SeqCst);
    if state.done.load(Ordering::SeqCst) || app.get_webview_window("main").is_none() {
        app.exit(0);
        return;
    }
    hold(app);
}

fn hold<R: Runtime>(app: &AppHandle<R>) {
    // Asked again while held: keep waiting (the timeout still applies).
    if app.state::<Closing>().held.swap(true, Ordering::SeqCst) {
        return;
    }
    if app.emit_to("main", CLOSING_EVENT, ()).is_err() {
        close(app);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(WAIT);
        close(&app);
    });
}

fn close<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<Closing>();
    // Only a held close goes ahead, once: the page cannot close the window on its
    // own, and the timeout after an answer does nothing.
    if !state.held.load(Ordering::SeqCst) || state.done.swap(true, Ordering::SeqCst) {
        return;
    }
    if state.exit.load(Ordering::SeqCst) {
        app.exit(0);
    } else if let Some(w) = app.get_webview_window("main") {
        let _ = w.close();
    }
}

/// The webview's saves have finished: let the held close go ahead.
#[tauri::command]
pub fn ready_to_close<R: Runtime>(app: AppHandle<R>) {
    app.state::<Closing>()
        .answers
        .fetch_add(1, Ordering::SeqCst);
    close(&app);
}
