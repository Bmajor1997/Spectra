//! Bounded, boundary-checked source reading for display.

use crate::security::{resolve_within, PathError};
use serde::Serialize;
use std::io::Read;
use std::path::Path;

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
    rel.split('/').any(|c| c == ".git")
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
        .take(MAX_DISPLAY_BYTES)
        .read_to_end(&mut buf)?;
    let sniff = &buf[..buf.len().min(8192)];
    let binary = sniff.contains(&0);
    let truncated = size > MAX_DISPLAY_BYTES;
    let path = crate::security::normalize_rel(rel)?;
    let symlink = std::fs::symlink_metadata(root.join(&path))
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(true);
    let utf8 = std::str::from_utf8(&buf).is_ok();
    Ok(SourceFile {
        editable: !binary && !truncated && utf8 && !symlink && !in_git_dir(&path),
        version: fingerprint(&buf),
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
    if in_git_dir(&path) {
        return Err(SourceError::NotEditable("inside .git"));
    }
    if text.len() as u64 > MAX_DISPLAY_BYTES {
        return Err(SourceError::NotEditable("larger than 2 MB"));
    }
    let abs = resolve_within(root, &path)?;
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
    let tmp = dir.join(format!(".{name}.spectra-save-{}", std::process::id()));
    let result = (|| {
        std::fs::write(&tmp, text.as_bytes())?;
        std::fs::set_permissions(&tmp, link.permissions())?;
        std::fs::rename(&tmp, &abs)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result?;
    read_source(root, &path)
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
