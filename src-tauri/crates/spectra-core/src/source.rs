//! Bounded, boundary-checked source reading for display.

use crate::security::{resolve_within, PathError};
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};

pub const MAX_DISPLAY_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFile {
    pub path: String,
    pub size: u64,
    pub binary: bool,
    pub truncated: bool,
    /// UTF-8 text (lossy). Empty for binary files.
    pub text: String,
    /// Content fingerprint of the bytes on disk; a save must name the
    /// version it was based on, so external changes are never overwritten.
    pub version: String,
    /// Whether the file can be edited in Spectra: complete, valid UTF-8 text,
    /// a regular file (not a symlink) outside `.git`.
    pub editable: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum SourceError {
    #[error(transparent)]
    Path(#[from] PathError),
    #[error("not a regular file")]
    NotAFile,
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("the file changed on disk since it was opened")]
    Conflict { current: String },
    #[error("this file cannot be edited in Spectra ({0})")]
    NotEditable(&'static str),
}

/// FNV-1a over the bytes plus the length, as hex.
fn fingerprint(bytes: &[u8]) -> String {
    format!("{:016x}-{:x}", crate::id::fnv1a64(bytes), bytes.len())
}

fn in_git_dir(rel: &str) -> bool {
    rel.split('/').any(|c| c.eq_ignore_ascii_case(".git"))
}

/// Whether `rel` is, or resolves into, Git's own data. The supplied path is
/// checked, and so is where it really leads: a directory symlink such as
/// `alias -> .git` must not make `alias/config` writable.
fn git_data(root: &Path, rel: &str, abs: &Path) -> bool {
    if in_git_dir(rel) {
        return true;
    }
    let real = root
        .canonicalize()
        .ok()
        .and_then(|r| crate::security::to_rel(&r, abs));
    match real {
        Some(r) => in_git_dir(&r),
        None => true,
    }
}

pub fn read_source(root: &Path, rel: &str) -> Result<SourceFile, SourceError> {
    let abs = resolve_within(root, rel)?;
    let meta = std::fs::metadata(&abs)?;
    if !meta.is_file() {
        return Err(SourceError::NotAFile);
    }
    let size = meta.len();
    let mut buf = Vec::with_capacity(size.min(MAX_DISPLAY_BYTES) as usize);
    std::fs::File::open(&abs)?
        .take(MAX_DISPLAY_BYTES + 1)
        .read_to_end(&mut buf)?;
    // Fingerprint the same overflow byte as source_version, but never display it.
    let version = fingerprint(&buf);
    let truncated = size > MAX_DISPLAY_BYTES || buf.len() as u64 > MAX_DISPLAY_BYTES;
    buf.truncate(MAX_DISPLAY_BYTES as usize);
    let sniff = &buf[..buf.len().min(8192)];
    let binary = sniff.contains(&0);
    let path = crate::security::normalize_rel(rel)?;
    let symlink = std::fs::symlink_metadata(root.join(&path))
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(true);
    let utf8 = std::str::from_utf8(&buf).is_ok();
    Ok(SourceFile {
        editable: !binary && !truncated && utf8 && !symlink && !git_data(root, &path, &abs),
        version,
        path,
        size,
        binary,
        truncated,
        text: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&buf).into_owned()
        },
    })
}

/// Current version of a file (for external-change detection).
pub fn source_version(root: &Path, rel: &str) -> Result<String, SourceError> {
    let abs = resolve_within(root, rel)?;
    let mut buf = Vec::new();
    std::fs::File::open(abs)?
        .take(MAX_DISPLAY_BYTES + 1)
        .read_to_end(&mut buf)?;
    Ok(fingerprint(&buf))
}

/// Save an edit to an existing file, only if it is still at `expected`.
///
/// Never creates files, never follows or replaces symlinks, never writes
/// inside `.git`. The write is atomic (temporary file + rename in the same
/// folder) and keeps the original permissions.
pub fn write_source(
    root: &Path,
    rel: &str,
    text: &str,
    expected: &str,
) -> Result<SourceFile, SourceError> {
    let path = crate::security::normalize_rel(rel)?;
    if crate::guardian::protected(&path) {
        return Err(SourceError::NotEditable("protected configuration"));
    }
    if in_git_dir(&path) {
        return Err(SourceError::NotEditable("inside .git"));
    }
    if text.len() as u64 > MAX_DISPLAY_BYTES {
        return Err(SourceError::NotEditable("larger than 2 MB"));
    }
    let abs = resolve_within(root, &path)?;
    if git_data(root, &path, &abs) {
        return Err(SourceError::NotEditable("inside .git"));
    }
    let mut ancestor = root.to_owned();
    for part in path.split('/') {
        ancestor.push(part);
        let meta = std::fs::symlink_metadata(&ancestor)?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(SourceError::NotEditable("reparse point"));
            }
        }
        if meta.file_type().is_symlink() {
            return Err(SourceError::NotEditable("symbolic link"));
        }
    }
    let link = std::fs::symlink_metadata(root.join(&path))?;
    if link.file_type().is_symlink() {
        return Err(SourceError::NotEditable("symbolic link"));
    }
    if !link.is_file() {
        return Err(SourceError::NotAFile);
    }
    let current = read_source(root, &path)?;
    if !current.editable {
        return Err(SourceError::NotEditable("binary, truncated or not UTF-8"));
    }
    if current.version != expected {
        return Err(SourceError::Conflict {
            current: current.version,
        });
    }
    let dir = abs.parent().ok_or(SourceError::NotAFile)?;
    let name = abs
        .file_name()
        .ok_or(SourceError::NotAFile)?
        .to_string_lossy();
    // The temporary file is created exclusively: an existing entry at a
    // candidate name (a file, or a symlink planted to redirect the write)
    // is never opened, followed or truncated; the next name is tried.
    let (tmp, mut file) = create_temp(dir, &name)?;
    let result = (|| {
        use std::io::Write;
        file.set_permissions(link.permissions())?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, &abs)
    })();
    if result.is_err() {
        // Only ever the file this save created.
        let _ = std::fs::remove_file(&tmp);
    }
    result?;
    read_source(root, &path)
}

/// Create a new, empty temporary file next to the target, refusing any
/// path that already exists (including symlinks, which are not followed).
fn create_temp(dir: &Path, name: &str) -> std::io::Result<(PathBuf, std::fs::File)> {
    let pid = std::process::id();
    for attempt in 0..64u32 {
        let tmp = dir.join(format!(".{name}.spectra-save-{pid}-{attempt}"));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&tmp) {
            Ok(f) => return Ok((tmp, f)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "no free temporary file name",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn save_is_private_from_creation_and_preserves_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let (_, file) = create_temp(dir.path(), "private").unwrap();
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o077, 0);
        let target = dir.path().join("private");
        std::fs::write(&target, "old").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600)).unwrap();
        let version = source_version(dir.path(), "private").unwrap();
        write_source(dir.path(), "private", "new", &version).unwrap();
        assert_eq!(
            std::fs::metadata(target).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn truncated_preview_matches_polled_version() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = vec![b'x'; MAX_DISPLAY_BYTES as usize + 12];
        std::fs::write(dir.path().join("large"), bytes).unwrap();
        let preview = read_source(dir.path(), "large").unwrap();
        assert!(preview.truncated && !preview.editable);
        assert_eq!(preview.text.len(), MAX_DISPLAY_BYTES as usize);
        assert_eq!(
            preview.version,
            source_version(dir.path(), "large").unwrap()
        );
    }

    #[test]
    fn reads_text_and_detects_binary() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a.rs"), "fn main() {}").unwrap();
        std::fs::write(d.path().join("b.bin"), [0u8, 1, 2]).unwrap();
        let a = read_source(d.path(), "a.rs").unwrap();
        assert_eq!(a.text, "fn main() {}");
        assert!(!a.binary);
        let b = read_source(d.path(), "b.bin").unwrap();
        assert!(b.binary);
        assert!(b.text.is_empty());
        assert!(read_source(d.path(), "../etc/passwd").is_err());
        assert!(matches!(
            read_source(d.path(), ""),
            Err(SourceError::NotAFile)
        ));
        assert!(a.editable);
        assert!(!b.editable);
    }

    #[test]
    fn saves_only_from_the_current_version() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().canonicalize().unwrap();
        std::fs::write(root.join("a.ts"), "one\r\n").unwrap();
        let a = read_source(&root, "a.ts").unwrap();
        let saved = write_source(&root, "a.ts", "two\r\n", &a.version).unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("a.ts")).unwrap(),
            "two\r\n"
        );
        assert_ne!(saved.version, a.version);
        assert_eq!(source_version(&root, "a.ts").unwrap(), saved.version);
        // A stale version (someone else changed the file) is refused, and the file is untouched.
        let err = write_source(&root, "a.ts", "three", &a.version).unwrap_err();
        assert!(matches!(err, SourceError::Conflict { ref current } if *current == saved.version));
        assert_eq!(
            std::fs::read_to_string(root.join("a.ts")).unwrap(),
            "two\r\n"
        );
        // No temporary files are left behind.
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
    }

    #[test]
    fn refuses_unsafe_writes() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().canonicalize().unwrap();
        std::fs::create_dir(root.join(".git")).unwrap();
        std::fs::write(root.join(".git").join("config"), "x").unwrap();
        std::fs::write(root.join("bin"), [0u8, 1]).unwrap();
        let v = |p: &str| read_source(&root, p).map(|f| f.version).unwrap_or_default();
        assert!(matches!(
            write_source(&root, ".git/config", "y", &v(".git/config")),
            Err(SourceError::NotEditable(_))
        ));
        assert!(matches!(
            write_source(&root, "bin", "y", &v("bin")),
            Err(SourceError::NotEditable(_))
        ));
        assert!(write_source(&root, "../escape.txt", "y", "").is_err());
        assert!(
            write_source(&root, "new.txt", "y", "").is_err(),
            "never creates files"
        );
        assert!(!root.join("new.txt").exists());
        // A directory symlink into .git does not make Git's data writable.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join(".git"), root.join("alias")).unwrap();
            assert!(!read_source(&root, "alias/config").unwrap().editable);
            assert!(matches!(
                write_source(&root, "alias/config", "y", &v("alias/config")),
                Err(SourceError::NotEditable(_))
            ));
            assert_eq!(
                std::fs::read_to_string(root.join(".git/config")).unwrap(),
                "x"
            );
        }
        #[cfg(unix)]
        {
            std::fs::write(root.join("real.txt"), "r").unwrap();
            std::os::unix::fs::symlink(root.join("real.txt"), root.join("link.txt")).unwrap();
            assert!(!read_source(&root, "link.txt").unwrap().editable);
            assert!(matches!(
                write_source(&root, "link.txt", "y", &v("link.txt")),
                Err(SourceError::NotEditable(_))
            ));
            assert_eq!(std::fs::read_to_string(root.join("real.txt")).unwrap(), "r");
        }
    }

    #[cfg(unix)]
    #[test]
    fn planted_temp_symlinks_are_never_followed() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("repo");
        std::fs::create_dir(&root).unwrap();
        let outside = outer.path().join("outside.txt");
        std::fs::write(&outside, "keep").unwrap();
        std::fs::write(root.join("a.txt"), "old").unwrap();
        // Plant symlinks at the first temporary names a save would try.
        let pid = std::process::id();
        for attempt in 0..3 {
            std::os::unix::fs::symlink(
                &outside,
                root.join(format!(".a.txt.spectra-save-{pid}-{attempt}")),
            )
            .unwrap();
        }
        let v = read_source(&root, "a.txt").unwrap().version;
        let saved = write_source(&root, "a.txt", "new", &v).unwrap();
        assert_eq!(saved.text, "new");
        assert_eq!(
            std::fs::read_to_string(&outside).unwrap(),
            "keep",
            "outside file untouched"
        );
        // The planted entries are left alone (not followed, not deleted).
        for attempt in 0..3 {
            assert!(std::fs::symlink_metadata(
                root.join(format!(".a.txt.spectra-save-{pid}-{attempt}"))
            )
            .is_ok());
        }
        assert!(
            !std::fs::symlink_metadata(root.join(format!(".a.txt.spectra-save-{pid}-3"))).is_ok(),
            "own temp file renamed away"
        );
    }
}
