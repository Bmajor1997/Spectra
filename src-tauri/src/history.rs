//! Desktop adapter for local conversation history (see `spectra_core::history`).
//!
//! The webview can load and save transcripts only for repositories it opened
//! in this process. Deleting history needs a native confirmation.
use crate::{registry::RepoId, root_of, AppState, CommandError};
use spectra_core::history::{Record, Store};
use std::collections::BTreeMap;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

fn store(app: &AppHandle) -> Result<Store, CommandError> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| CommandError::Internal)?;
    Ok(Store::new(dir.join("history")))
}

#[tauri::command]
pub async fn conversation_history(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    action: String,
    key: Option<String>,
    records: Option<Vec<Record>>,
) -> Result<BTreeMap<String, Vec<Record>>, CommandError> {
    let root = root_of(&state, &repo_id)?;
    let store = store(&app)?;
    let repo = repo_id.key().to_owned();
    tauri::async_runtime::spawn_blocking(move || match action.as_str() {
        "load" => store.load(&repo),
        "save" => {
            let key = key.ok_or("Unknown conversation")?;
            store.save(&repo, &key, records.unwrap_or_default())?;
            Ok(BTreeMap::new())
        }
        "clear" => {
            let ok = app
                .dialog()
                .message(format!(
                    "Delete the saved conversation history for {}?\n\nThis removes Spectra's local copy only. It does not change the repository or any agent's own session data.",
                    root.display()
                ))
                .title("Spectra · Conversation history")
                .buttons(MessageDialogButtons::OkCancel)
                .blocking_show();
            if !ok {
                return Err("Cancelled".into());
            }
            store.clear(&repo)?;
            Ok(BTreeMap::new())
        }
        _ => Err("Unknown history action".into()),
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// Saved notifications (see `spectra_core::notices`). Loading and saving need no
/// confirmation; deleting the saved copy needs a native one.
#[tauri::command]
pub async fn notice_history(
    app: AppHandle,
    action: String,
    notices: Option<Vec<spectra_core::notices::Notice>>,
) -> Result<Vec<spectra_core::notices::Notice>, CommandError> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| CommandError::Internal)?;
    let store = spectra_core::notices::Store::new(dir.join("notices"));
    tauri::async_runtime::spawn_blocking(move || match action.as_str() {
        "load" => store.load(),
        "save" => store.save(notices.unwrap_or_default()).map(|_| Vec::new()),
        "clear" => {
            let ok = app
                .dialog()
                .message(
                    "Clear every notification, including those saved from earlier launches?\n\nThis removes Spectra's local list only. Guardian's audit journal is not changed.",
                )
                .title("Spectra · Notifications")
                .buttons(MessageDialogButtons::OkCancel)
                .blocking_show();
            if !ok {
                return Err("Cancelled".into());
            }
            store.clear().map(|_| Vec::new())
        }
        _ => Err("Unknown notifications action".into()),
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}
