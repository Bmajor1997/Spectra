//! Star positions on disk, one file per repository (see spectra-core `spatial`).
//! Stored under Spectra's local data folder as `layouts/<hash of the root>.bin`.
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use spectra_core::spatial::{fingerprint, Memory};
use spectra_core::LayoutParams;

static DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn init(local_data: PathBuf) {
    let _ = DIR.set(local_data.join("layouts"));
}

fn file(root: &Path) -> Option<PathBuf> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_owned());
    let key = spectra_core::id::fnv1a64(root.to_string_lossy().as_bytes());
    Some(DIR.get()?.join(format!("{key:016x}.bin")))
}

fn layout() -> u64 {
    fingerprint(&LayoutParams::default())
}

/// The saved positions of a repository; empty if none or unreadable.
pub fn load(root: &Path) -> Memory {
    file(root)
        .and_then(|f| std::fs::read(f).ok())
        .map(|bytes| Memory::decode(&bytes, layout()))
        .unwrap_or_default()
}

/// Save, writing a temporary file and renaming it so a crash never leaves a
/// half-written one. Failure only means the next session lays out afresh.
pub fn save(root: &Path, memory: &Memory) {
    let Some(f) = file(root) else { return };
    if let Some(dir) = f.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = f.with_extension("tmp");
    if std::fs::write(&tmp, memory.encode(layout())).is_ok() {
        let _ = std::fs::rename(&tmp, &f);
    }
}

/// Delete the saved positions of a repository that no longer exists (a removed worktree).
pub fn forget(root: &Path) {
    if let Some(f) = file(root) {
        let _ = std::fs::remove_file(f);
    }
}

/// Days since 1970, the age unit for remembered positions.
pub fn today() -> u32 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| (d.as_secs() / 86_400) as u32)
        .unwrap_or(0)
}
