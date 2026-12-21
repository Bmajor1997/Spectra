//! Closing the main window waits for the webview's pending saves.
//!
//! Some records (Relay decisions) are written shortly after they change. When
//! the window is asked to close, the close is held, the webview is told, and it
//! calls `ready_to_close` once its saves have finished. If it does not answer
//! in time (it is unresponsive or the page never loaded), the window closes
//! anyway, so a stuck page can never keep it open.
use std::sync::atomic::{AtomicBool, Ordering};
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
}

pub fn on_event<R: Runtime>(w: &Window<R>, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    let state = w.state::<Closing>();
    if w.label() != "main" || state.done.load(Ordering::SeqCst) {
        return;
    }
    api.prevent_close();
    // Asked again while held: keep waiting (the timeout still applies).
    if state.held.swap(true, Ordering::SeqCst) {
        return;
    }
    if w.emit_to("main", CLOSING_EVENT, ()).is_err() {
        close(w.app_handle());
        return;
    }
    let app = w.app_handle().clone();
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
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.close();
    }
}

/// The webview's saves have finished: let the held close go ahead.
#[tauri::command]
pub fn ready_to_close<R: Runtime>(app: AppHandle<R>) {
    close(&app);
}
