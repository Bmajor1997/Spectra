//! Spectra desktop shell.
//!
//! Security model (see docs/SECURITY.md):
//! * The webview never supplies filesystem paths that grant access. A
//!   repository becomes accessible only when the user picks it in a native
//!   dialog (or passes it on the command line); its canonical root is then
//!   registered under an opaque `repoId`.
//! * Every subsequent command names a `repoId` plus a repository-relative
//!   path, which `spectra_core::security` resolves inside the registered root.
//! * Indexing and file IO run off the main thread.

mod registry;
mod window_geometry;

use registry::{Registry, RepoId};
use serde::Serialize;
use spectra_core::{build_scene, source::read_source, IndexOptions, LayoutEngine, Scene};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, thiserror::Error)]
pub enum CommandError {
    #[error("unknown repository")]
    UnknownRepository,
    #[error("{0}")]
    Index(String),
    #[error("{0}")]
    Source(String),
    #[error("internal error")]
    Internal,
}

impl Serialize for CommandError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedRepository {
    pub repo_id: RepoId,
    pub scene: Scene,
}

pub struct AppState {
    registry: Mutex<Registry>,
    initial: Mutex<Option<PathBuf>>,
}

async fn index_root(root: PathBuf) -> Result<Scene, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        build_scene(&root, &IndexOptions::default(), &LayoutEngine::default())
            .map_err(|e| CommandError::Index(e.to_string()))
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

async fn open_root(
    state: &State<'_, AppState>,
    root: PathBuf,
) -> Result<OpenedRepository, CommandError> {
    let scene = index_root(root.clone()).await?;
    let repo_id = state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .register(PathBuf::from(&scene.repo.root))
        .map_err(|e| CommandError::Index(e.to_string()))?;
    Ok(OpenedRepository { repo_id, scene })
}

/// Shows a native folder picker. The chosen folder is the user's explicit
/// authorisation for Spectra to index and read it.
#[tauri::command]
async fn pick_repository(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<OpenedRepository>, CommandError> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title("Open repository")
        .pick_folder(move |p| {
            let _ = tx.send(p);
        });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|_| CommandError::Internal)?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    open_root(&state, path).await.map(Some)
}

/// Opens the repository passed on the command line, once.
#[tauri::command]
async fn initial_repository(
    state: State<'_, AppState>,
) -> Result<Option<OpenedRepository>, CommandError> {
    let initial = state
        .initial
        .lock()
        .map_err(|_| CommandError::Internal)?
        .take();
    match initial {
        Some(p) => open_root(&state, p).await.map(Some),
        None => Ok(None),
    }
}

#[tauri::command]
async fn rescan_repository(
    state: State<'_, AppState>,
    repo_id: RepoId,
) -> Result<Scene, CommandError> {
    let root = state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .root(&repo_id)
        .ok_or(CommandError::UnknownRepository)?;
    index_root(root).await
}

#[tauri::command]
async fn read_source_file(
    state: State<'_, AppState>,
    repo_id: RepoId,
    path: String,
) -> Result<spectra_core::source::SourceFile, CommandError> {
    let root = state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .root(&repo_id)
        .ok_or(CommandError::UnknownRepository)?;
    tauri::async_runtime::spawn_blocking(move || {
        read_source(&root, &path).map_err(|e| CommandError::Source(e.to_string()))
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

pub fn run() {
    let initial = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .filter(|p| p.is_dir());
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            registry: Mutex::new(Registry::default()),
            initial: Mutex::new(initial),
        })
        .invoke_handler(tauri::generate_handler![
            pick_repository,
            initial_repository,
            rescan_repository,
            read_source_file
        ])
        .manage(window_geometry::WindowMemory::default())
        .on_window_event(window_geometry::on_event)
        .setup(|app| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_title("Spectra");
                // The window starts hidden; fit it to the monitor's work area
                // (or restore a still-visible saved placement), then show it.
                window_geometry::apply(&w);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Spectra");
}
