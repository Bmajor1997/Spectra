//! Updates through Tauri's updater: only in a build that carries the release
//! signing key's public half, only when the developer asks, and only after a
//! confirmation while no agent run is active.
//!
//! The public key and the update address are compiled in from
//! `SPECTRA_UPDATER_PUBKEY` and `SPECTRA_UPDATE_ENDPOINT` (the release workflow
//! sets them). A build without the key has no updates: it says so and never
//! contacts any server. The updater checks each download's signature against
//! the key, and the signed version against the announced one, before
//! installing anything.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::CommandError;

const PUBKEY: Option<&str> = option_env!("SPECTRA_UPDATER_PUBKEY");
const ENDPOINT: Option<&str> = option_env!("SPECTRA_UPDATE_ENDPOINT");
/// GitHub serves the newest published release that is not a pre-release here;
/// drafts and pre-releases are never offered.
const DEFAULT_ENDPOINT: &str =
    "https://github.com/Bmajor1997/Spectra/releases/latest/download/latest.json";
const MAX_NOTES: usize = 2000;

/// The update found by the last check, waiting for the developer to install
/// it, with its verified download once fetched.
#[derive(Default)]
pub struct Pending(Mutex<Option<(Update, Option<Vec<u8>>)>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    /// Whether this build can update itself.
    configured: bool,
    current: String,
    /// Where updates come from (host only), when configured.
    source: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Available {
    version: String,
    /// The release notes as plain text, shortened. They come from the update
    /// server and are shown, never interpreted.
    notes: String,
    date: Option<String>,
}

fn key() -> Option<&'static str> {
    PUBKEY.map(str::trim).filter(|k| !k.is_empty())
}

fn endpoint() -> Result<tauri::Url, String> {
    let text = ENDPOINT
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .unwrap_or(DEFAULT_ENDPOINT);
    let url = tauri::Url::parse(text).map_err(|_| "The update address is not valid".to_string())?;
    if url.scheme() != "https" {
        return Err("Updates are fetched over HTTPS only".into());
    }
    Ok(url)
}

#[tauri::command]
pub fn update_info(app: AppHandle) -> Info {
    Info {
        configured: key().is_some(),
        current: app.package_info().version.to_string(),
        source: key()
            .and_then(|_| endpoint().ok())
            .and_then(|u| u.host_str().map(str::to_owned)),
    }
}

/// Ask the update server whether a newer version exists. Nothing is downloaded.
#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    pending: State<'_, Pending>,
) -> Result<Option<Available>, CommandError> {
    let key = key().ok_or_else(|| {
        CommandError::Agent("This build of Spectra has no update key, so it cannot update itself. Install a newer package instead.".into())
    })?;
    let updater = app
        .updater_builder()
        .pubkey(key)
        .endpoints(vec![endpoint().map_err(CommandError::Agent)?])
        .map(|b| {
            // On Windows the installer ends the process without an Exit event.
            let app = app.clone();
            b.on_before_exit(move || crate::shutdown(&app))
        })
        .and_then(|b| b.build())
        .map_err(|e| CommandError::Agent(format!("Updates are not available: {e}")))?;
    let found = updater
        .check()
        .await
        .map_err(|e| CommandError::Agent(format!("Could not check for updates: {e}")))?;
    let answer = found.as_ref().map(|u| Available {
        version: u.version.clone(),
        notes: plain(u.body.as_deref().unwrap_or("")),
        date: u.date.map(|d| d.date().to_string()),
    });
    *pending.0.lock().map_err(|_| CommandError::Internal)? = found.map(|u| (u, None));
    Ok(answer)
}

/// Download, verify and install the update the last check found, then restart.
/// Refused while an agent run or a check is active, because installing ends
/// Spectra and every process it started, and while files have unsaved editor
/// edits, which would be lost.
#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    pending: State<'_, Pending>,
) -> Result<(), CommandError> {
    if runs_active(&app) {
        return Err(CommandError::Agent(
            "Agent runs or checks are active. Installing an update closes Spectra and ends them: stop them first.".into(),
        ));
    }
    if let Some(why) = crate::unsaved::blocks_update(crate::unsaved::files(&app)) {
        return Err(CommandError::Agent(why));
    }
    let (update, bytes) = pending
        .0
        .lock()
        .map_err(|_| CommandError::Internal)?
        .take()
        .ok_or_else(|| CommandError::Agent("Check for updates first".into()))?;
    let keep = |bytes: Option<Vec<u8>>, update: Update| -> Result<(), CommandError> {
        *pending.0.lock().map_err(|_| CommandError::Internal)? = Some((update, bytes));
        Ok(())
    };
    let (dialog, version) = (app.clone(), update.version.clone());
    let ok = tauri::async_runtime::spawn_blocking(move || {
        dialog
            .dialog()
            .message(format!(
                "Install Spectra {version} and restart?\n\nThe download is checked against Spectra's release signature before it is installed. Spectra closes while it installs; your repositories are not changed."
            ))
            .title("Spectra · Update")
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show()
    })
    .await
    .map_err(|_| CommandError::Internal)?;
    if !ok {
        // Kept, so the developer can install it later without checking again.
        keep(bytes, update)?;
        return Err(CommandError::Agent("Cancelled".into()));
    }
    let bytes = match bytes {
        Some(b) => b,
        None => update
            .download(|_, _| {}, || {})
            .await
            .map_err(|e| CommandError::Agent(format!("The update was not installed: {e}")))?,
    };
    // A run or check started while the dialog was open or the download ran is
    // not ended either; the download is kept for later.
    if runs_active(&app) {
        keep(Some(bytes), update)?;
        return Err(CommandError::Agent(
            "An agent run or check started while the update was prepared. Stop it, then install."
                .into(),
        ));
    }
    // Edits made while the dialog was open or the download ran are kept too.
    if let Some(why) = crate::unsaved::blocks_update(crate::unsaved::files(&app)) {
        keep(Some(bytes), update)?;
        return Err(CommandError::Agent(why));
    }
    // Let the webview finish its pending saves before Spectra is replaced.
    let flushing = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::closing::flush(&flushing))
        .await
        .map_err(|_| CommandError::Internal)?;
    update
        .install(bytes)
        .map_err(|e| CommandError::Agent(format!("The update was not installed: {e}")))?;
    // Exits through Spectra's normal shutdown, then starts the new version.
    app.request_restart();
    Ok(())
}

fn runs_active(app: &AppHandle) -> bool {
    let runs = app.state::<crate::agents::Runs>();
    let children = runs.children.lock().map(|c| !c.is_empty()).unwrap_or(true);
    let cells = runs.cells.lock().map(|c| !c.is_empty()).unwrap_or(true);
    let guarded = runs
        .gate
        .lock()
        .map(|g| g.guardian.any_active())
        .unwrap_or(true);
    let checks = app
        .state::<crate::checks::Checks>()
        .children
        .lock()
        .map(|c| !c.is_empty())
        .unwrap_or(true);
    children || cells || guarded || checks
}

/// Release notes as one block of plain text: control characters removed,
/// at most [`MAX_NOTES`] characters.
fn plain(text: &str) -> String {
    let clean: String = text
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .collect();
    let mut short: String = clean.chars().take(MAX_NOTES).collect();
    if short.len() < clean.len() {
        short.push('…');
    }
    short
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_are_plain_and_short() {
        assert_eq!(plain("Fixes\r\n\u{1b}[31mred\u{7}"), "Fixes\n[31mred");
        let long = "x".repeat(MAX_NOTES + 10);
        assert_eq!(plain(&long).chars().count(), MAX_NOTES + 1);
    }

    #[test]
    fn the_default_source_is_this_repositorys_published_releases() {
        if ENDPOINT.is_none() {
            let url = endpoint().unwrap();
            assert_eq!(url.host_str(), Some("github.com"));
            assert!(url
                .path()
                .ends_with("/releases/latest/download/latest.json"));
        }
    }
}
