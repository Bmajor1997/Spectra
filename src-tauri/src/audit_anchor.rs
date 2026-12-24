//! Guardian's audit journal checked against its checkpoint in the OS key store
//! (see `spectra_core::guardian::anchor`): shortly after launch, every minute,
//! whenever Audit History loads and when Spectra exits. A mismatch is journaled
//! once and shown until the developer accepts the journal as it is now.

use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use spectra_core::guardian::anchor::{Anchor, State};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use crate::agents::Runs;
use crate::CommandError;

const EVERY: Duration = Duration::from_secs(60);

/// The key-store checkpoint. Lock order: `anchor` before Guardian's gate.
/// `anchor` is held for a whole key-store round trip, which can be slow (a
/// D-Bus timeout, a Keychain prompt); `last` is held only to copy a result, so
/// the window never waits on the key store.
#[derive(Default)]
pub struct AuditAnchor {
    anchor: Mutex<Option<Anchor>>,
    last: Mutex<Option<AnchorView>>,
}

impl AuditAnchor {
    fn remember(&self, anchor: &Anchor) -> AnchorView {
        let v = AnchorView {
            state: anchor.state().clone(),
            store: anchor.store_name(),
        };
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = Some(v.clone());
        v
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AnchorView {
    #[serde(flatten)]
    state: State,
    /// Where the checkpoint is kept, if this system has a key store.
    store: Option<&'static str>,
}

/// Check the journal against the checkpoint now, and move the checkpoint forward if it matches.
pub fn refresh(app: &AppHandle) -> Option<AnchorView> {
    let dir = app.path().app_local_data_dir().ok()?;
    let holder = app.state::<AuditAnchor>();
    let mut slot = holder.anchor.lock().unwrap_or_else(|e| e.into_inner());
    let anchor = slot.get_or_insert_with(|| Anchor::new(crate::keystore::for_audit(&dir)));
    let runs = app.state::<Runs>();
    let newly = anchor.refresh(|cp| {
        let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
        let journal = &mut gate.guardian.journal;
        let passes = journal.open_at(&dir, cp)?;
        Ok((journal.current(), passes))
    });
    if newly {
        if let State::Mismatch { reason, .. } = anchor.state() {
            if let Ok(mut gate) = runs.gate.lock() {
                let _ = gate
                    .guardian
                    .journal
                    .append("audit-anchor-mismatch", reason);
            }
        }
    }
    Some(holder.remember(anchor))
}

/// The last check's result, without checking again or waiting for a check.
pub fn view(app: &AppHandle) -> Option<AnchorView> {
    app.state::<AuditAnchor>()
        .last
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

/// The last check found that the journal does not match its checkpoint, and nobody accepted that yet.
pub fn mismatched(app: &AppHandle) -> bool {
    view(app).is_some_and(|v| matches!(v.state, State::Mismatch { .. }))
}

/// Spectra is exiting: check once more, but wait for the key store only briefly.
pub fn last_check(app: &AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel();
    let app = app.clone();
    std::thread::spawn(move || {
        refresh(&app);
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(Duration::from_secs(3));
}

/// Check now (Audit History's "Check and reload"), off the main thread.
#[tauri::command]
pub async fn guardian_anchor_check(app: AppHandle) -> Result<Option<AnchorView>, CommandError> {
    tauri::async_runtime::spawn_blocking(move || refresh(&app))
        .await
        .map_err(|_| CommandError::Internal)
}

/// Check shortly after launch, then every minute.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        loop {
            refresh(&app);
            std::thread::sleep(EVERY);
        }
    });
}

/// After a mismatch: checkpoint the journal as it is now, once the developer
/// confirms in a native dialog. Journaled as `audit-anchor-accept`.
#[tauri::command]
pub async fn guardian_anchor_accept(app: AppHandle) -> Result<AnchorView, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "No local audit directory".to_owned())?;
        let mismatched = |a: &Anchor| matches!(a.state(), State::Mismatch { .. });
        let store = {
            let holder = app.state::<AuditAnchor>();
            let slot = holder.anchor.lock().unwrap_or_else(|e| e.into_inner());
            match slot.as_ref() {
                Some(a) if mismatched(a) => a.store_name(),
                _ => return Err("The journal does not differ from its checkpoint".to_owned()),
            }
        };
        // Asked without holding the checkpoint, so checks can go on meanwhile.
        let ok = app
            .dialog()
            .message(format!(
                "Accept Guardian's audit journal as it is now?\n\nThe journal does not match the checkpoint Spectra kept in {}. Accepting saves a new checkpoint, so this difference is no longer reported. Do this only if you know why the journal changed (for example, you restored or deleted it yourself). The acceptance is recorded in the journal.",
                store.unwrap_or("the key store")
            ))
            .title("Spectra · Guardian audit journal")
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show();
        if !ok {
            return Err("Cancelled".to_owned());
        }
        let holder = app.state::<AuditAnchor>();
        let mut slot = holder.anchor.lock().unwrap_or_else(|e| e.into_inner());
        let Some(anchor) = slot.as_mut().filter(|a| mismatched(a)) else {
            return Err("The journal no longer differs from its checkpoint".to_owned());
        };
        let current = {
            let runs = app.state::<Runs>();
            let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            let journal = &mut gate.guardian.journal;
            journal.open(&dir)?;
            journal.append("audit-anchor-accept", "local")?;
            journal.current().ok_or("No audit journal")?
        };
        anchor.accept(&current);
        Ok(holder.remember(anchor))
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}
