//! Registry of repositories the user has authorised in this session.

use serde::{Deserialize, Serialize};
use spectra_core::id::{fnv1a64, mix64};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RepoId(String);

impl RepoId {
    pub(crate) fn from_key(key: String) -> Self {
        Self(key)
    }
    pub fn key(&self) -> &str {
        &self.0
    }
    /// Stable opaque identity of a canonical repository root.
    pub fn for_root(canon: &Path) -> Self {
        RepoId(format!(
            "r{:016x}",
            mix64(fnv1a64(canon.to_string_lossy().as_bytes()))
        ))
    }
}

#[derive(Debug, Default)]
pub struct Registry {
    roots: HashMap<RepoId, PathBuf>,
}

impl Registry {
    pub fn register(&mut self, root: PathBuf) -> std::io::Result<RepoId> {
        let canon = root.canonicalize()?;
        if !canon.is_dir() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "not a directory",
            ));
        }
        let id = RepoId::for_root(&canon);
        self.roots.insert(id.clone(), canon);
        Ok(id)
    }

    pub fn root(&self, id: &RepoId) -> Option<PathBuf> {
        self.roots.get(id).cloned()
    }

    pub fn all(&self) -> Vec<(RepoId, PathBuf)> {
        self.roots
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect()
    }

    /// Drop a root that no longer exists (a removed worktree).
    pub fn forget(&mut self, id: &RepoId) {
        self.roots.remove(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_ids_resolve_to_nothing() {
        let d = tempfile::tempdir().unwrap();
        let mut r = Registry::default();
        let id = r.register(d.path().to_path_buf()).unwrap();
        assert_eq!(r.root(&id).unwrap(), d.path().canonicalize().unwrap());
        assert!(r.root(&RepoId("r0000000000000000".into())).is_none());
        // Registration is idempotent for the same root.
        assert_eq!(r.register(d.path().to_path_buf()).unwrap(), id);
    }
}
