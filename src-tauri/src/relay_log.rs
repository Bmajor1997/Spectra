//! Desktop adapter for the local Relay decision log (see `spectra_core::relay_log`).
//!
//! The webview can read and add decisions only for repositories it opened in
//! this process. Deleting the log needs a native confirmation.
use crate::{registry::RepoId, root_of, AppState, CommandError};
use spectra_core::relay_log::{Entry, Store};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

fn store(app: &AppHandle) -> Result<Store, CommandError> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| CommandError::Internal)?;
    Ok(Store::new(dir.join("relay")))
}

#[tauri::command]
pub async fn relay_log(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    action: String,
    entries: Option<Vec<Entry>>,
) -> Result<Vec<Entry>, CommandError> {
    let root = root_of(&state, &repo_id)?;
    let store = store(&app)?;
    let repo = repo_id.key().to_owned();
    tauri::async_runtime::spawn_blocking(move || match action.as_str() {
        "load" => store.load(&repo),
        "record" => store.record(&repo, entries.unwrap_or_default()).map(|_| Vec::new()),
        "clear" => {
            let ok = app
                .dialog()
                .message(format!(
                    "Delete the saved Relay decision history for {}?\n\nThis removes Spectra's local record only. It does not change the repository, any agent session or the Guardian audit journal.",
                    root.display()
                ))
                .title("Spectra · Relay history")
                .buttons(MessageDialogButtons::OkCancel)
                .blocking_show();
            if !ok {
                return Err("Cancelled".into());
            }
            store.clear(&repo).map(|_| Vec::new())
        }
        _ => Err("Unknown Relay history action".into()),
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}
