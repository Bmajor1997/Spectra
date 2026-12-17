//! Repository boundary enforcement.
//!
//! Every path that crosses the IPC boundary is repository-relative and is
//! resolved here before any filesystem access. Resolution rejects absolute
//! paths, `..` traversal, Windows drive/UNC prefixes, NUL bytes and symlinks
//! that escape the repository root.

use std::path::{Component, Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum PathError {
    #[error("path must be relative to the repository")]
    Absolute,
    #[error("path traversal is not permitted")]
    Traversal,
    #[error("path contains invalid characters")]
    Invalid,
    #[error("path resolves outside the repository")]
    OutsideRoot,
    #[error("path does not exist")]
    NotFound,
}

/// Validate a repository-relative path lexically and return its normalised
/// `/`-separated form. Does not touch the filesystem.
pub fn normalize_rel(rel: &str) -> Result<String, PathError> {
    if rel.contains('\0') {
        return Err(PathError::Invalid);
    }
    // Treat both separators uniformly so Windows-style input is validated too.
    let unified = rel.replace('\\', "/");
    if unified.starts_with('/') || unified.starts_with("//") {
        return Err(PathError::Absolute);
    }
    // Reject drive prefixes like `C:` anywhere in the first component.
    if let Some(first) = unified.split('/').next() {
        if first.len() >= 2 && first.as_bytes()[1] == b':' {
            return Err(PathError::Absolute);
        }
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in unified.split('/') {
        match part {
            "" | "." => continue,
            ".." => return Err(PathError::Traversal),
            p => parts.push(p),
        }
    }
    Ok(parts.join("/"))
}

/// Resolve a repository-relative path to a canonical absolute path that is
/// guaranteed to lie within `root` (after following symlinks).
pub fn resolve_within(root: &Path, rel: &str) -> Result<PathBuf, PathError> {
    let norm = normalize_rel(rel)?;
    let canon_root = root.canonicalize().map_err(|_| PathError::NotFound)?;
    let mut candidate = canon_root.clone();
    for c in Path::new(&norm).components() {
        match c {
            Component::Normal(s) => candidate.push(s),
            _ => return Err(PathError::Traversal),
        }
    }
    let resolved = candidate.canonicalize().map_err(|_| PathError::NotFound)?;
    if !resolved.starts_with(&canon_root) {
        return Err(PathError::OutsideRoot);
    }
    Ok(resolved)
}

/// Convert an absolute path inside `root` into the normalised relative form.
pub fn to_rel(root: &Path, abs: &Path) -> Option<String> {
    let rel = abs.strip_prefix(root).ok()?;
    let mut out = Vec::new();
    for c in rel.components() {
        match c {
            Component::Normal(s) => out.push(s.to_string_lossy().into_owned()),
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(out.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal_and_absolute() {
        assert_eq!(normalize_rel("../etc/passwd"), Err(PathError::Traversal));
        assert_eq!(normalize_rel("src/../../x"), Err(PathError::Traversal));
        assert_eq!(normalize_rel("/etc/passwd"), Err(PathError::Absolute));
        assert_eq!(normalize_rel("\\\\server\\share"), Err(PathError::Absolute));
        assert_eq!(normalize_rel("C:\\Windows"), Err(PathError::Absolute));
        assert_eq!(normalize_rel("a\0b"), Err(PathError::Invalid));
    }

    #[test]
    fn normalizes_separators() {
        assert_eq!(normalize_rel("src\\a\\b.rs").unwrap(), "src/a/b.rs");
        assert_eq!(normalize_rel("./src//a/./b.rs").unwrap(), "src/a/b.rs");
        assert_eq!(normalize_rel("").unwrap(), "");
    }

    #[test]
    fn resolves_inside_root() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("src/a.txt"), "x").unwrap();
        let p = resolve_within(dir.path(), "src/a.txt").unwrap();
        assert!(p.ends_with("src/a.txt"));
        assert_eq!(
            resolve_within(dir.path(), "src/missing"),
            Err(PathError::NotFound)
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escape() {
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret"), "s").unwrap();
        let dir = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret"), dir.path().join("link")).unwrap();
        assert_eq!(
            resolve_within(dir.path(), "link"),
            Err(PathError::OutsideRoot)
        );
    }
}
