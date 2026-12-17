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
}

#[derive(Debug, thiserror::Error)]
pub enum SourceError {
    #[error(transparent)]
    Path(#[from] PathError),
    #[error("not a regular file")]
    NotAFile,
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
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
    Ok(SourceFile {
        path: crate::security::normalize_rel(rel)?,
        size,
        binary,
        truncated: size > MAX_DISPLAY_BYTES,
        text: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&buf).into_owned()
        },
    })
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
    }
}
