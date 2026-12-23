//! Unsaved editor edits live only in the webview (`src/state/drafts.ts`). The
//! webview reports how many files have them; before Spectra quits, closes its
//! main window or restarts for an update, it asks whether to discard them.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use tauri::{AppHandle, Manager, Runtime, State, Window, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[derive(Default)]
pub struct Unsaved {
    /// Files with unsaved edits, as the webview last reported.
    files: AtomicU32,
    /// The person chose to discard them for the close in progress.
    discarding: AtomicBool,
    /// A question is on screen: a second close or quit waits for its answer.
    asking: AtomicBool,
}

/// The webview reports how many files now have unsaved edits.
#[tauri::command]
pub fn set_unsaved(state: State<'_, Unsaved>, files: u32) {
    state.files.store(files, Ordering::SeqCst);
}

/// How many files have unsaved edits, as the webview last reported.
pub fn files<R: Runtime>(app: &AppHandle<R>) -> u32 {
    app.state::<Unsaved>().files.load(Ordering::SeqCst)
}

/// Why an update is not installed now, if files have unsaved edits.
pub fn blocks_update(files: u32) -> Option<String> {
    (files > 0).then(|| {
        format!(
            "{files} file{} unsaved changes in the editor. Installing an update closes Spectra, so save or discard them first.",
            if files == 1 { " has" } else { "s have" }
        )
    })
}

/// Message for the question, or None when nothing is unsaved.
pub fn question(files: u32, action: &str) -> Option<String> {
    match files {
        0 => None,
        1 => Some(format!(
            "1 file has unsaved changes in the editor. {action} and discard them?"
        )),
        n => Some(format!(
            "{n} files have unsaved changes in the editor. {action} and discard them?"
        )),
    }
}

/// Whether Spectra may go ahead and lose unsaved edits: true when there are
/// none, or the person chose to discard them. Blocking: call it off the main
/// thread. While another question is open, answers false.
pub fn may_discard<R: Runtime>(app: &AppHandle<R>, action: &str, confirm: &str) -> bool {
    let state = app.state::<Unsaved>();
    let Some(text) = question(state.files.load(Ordering::SeqCst), action) else {
        return true;
    };
    if state.asking.swap(true, Ordering::SeqCst) {
        return false;
    }
    let yes = app
        .dialog()
        .message(text)
        .title("Unsaved changes")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            confirm.into(),
            "Keep editing".into(),
        ))
        .blocking_show();
    state.asking.store(false, Ordering::SeqCst);
    yes
}

/// The main window's close button, when it would really close (not hide to the
/// tray): hold the close while unsaved edits are asked about. Returns whether
/// it held the close.
pub fn on_event<R: Runtime>(w: &Window<R>, event: &WindowEvent) -> bool {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return false;
    };
    let state = w.state::<Unsaved>();
    if w.label() != "main"
        || crate::background::hides_on_close(w)
        || state.discarding.load(Ordering::SeqCst)
        || state.files.load(Ordering::SeqCst) == 0
    {
        return false;
    }
    api.prevent_close();
    let app = w.app_handle().clone();
    let w = w.clone();
    std::thread::spawn(move || {
        if may_discard(&app, "Close Spectra", "Discard and close") {
            app.state::<Unsaved>()
                .discarding
                .store(true, Ordering::SeqCst);
            let _ = w.close();
        }
    });
    true
}

#[cfg(test)]
mod tests {
    use super::question;

    #[test]
    fn nothing_unsaved_asks_nothing() {
        assert_eq!(question(0, "Quit Spectra"), None);
    }

    #[test]
    fn an_update_waits_for_unsaved_edits() {
        assert_eq!(super::blocks_update(0), None);
        assert!(super::blocks_update(1)
            .unwrap()
            .starts_with("1 file has unsaved changes"));
        assert!(super::blocks_update(2)
            .unwrap()
            .starts_with("2 files have unsaved changes"));
    }

    #[test]
    fn the_question_counts_the_files() {
        assert_eq!(
            question(1, "Quit Spectra").unwrap(),
            "1 file has unsaved changes in the editor. Quit Spectra and discard them?"
        );
        assert!(question(3, "Restart for the update")
            .unwrap()
            .starts_with("3 files have"));
    }
}
