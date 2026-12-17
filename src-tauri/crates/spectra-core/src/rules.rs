//! Inclusion and exclusion rules for repository indexing.
//!
//! Defaults exclude dependency directories, caches, build artefacts and VCS
//! internals. `.gitignore` files are honoured. Users can add extra exclude
//! globs and re-include specific paths with `!`-prefixed globs.

use serde::{Deserialize, Serialize};

/// Directory names that are never descended into by default.
pub const DEFAULT_EXCLUDED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "bower_components",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".parcel-cache",
    ".cache",
    ".gradle",
    ".idea",
    ".vs",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".tox",
    ".venv",
    "venv",
    "coverage",
    ".nyc_output",
    "Pods",
    "DerivedData",
    "vendor",
    ".terraform",
];

/// File globs excluded by default (generated or binary noise).
pub const DEFAULT_EXCLUDED_FILES: &[&str] = &[
    "*.min.js",
    "*.min.css",
    "*.map",
    "*.pyc",
    "*.class",
    "*.o",
    "*.obj",
    "*.dll",
    "*.exe",
    "*.so",
    "*.dylib",
    "*.lock",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    ".DS_Store",
    "Thumbs.db",
    // In a linked worktree or submodule `.git` is a file pointing at the real
    // git directory; it is version-control metadata, not repository content.
    "/.git",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct IndexRules {
    /// Additional gitignore-style globs to exclude.
    pub exclude: Vec<String>,
    /// Globs to re-include even if a default rule excludes them.
    pub include: Vec<String>,
    /// Honour `.gitignore`, `.ignore` and global git excludes.
    pub respect_gitignore: Option<bool>,
    /// Include dotfiles such as `.github/` and `.env.example`.
    pub include_hidden: Option<bool>,
}

impl IndexRules {
    pub fn respect_gitignore(&self) -> bool {
        self.respect_gitignore.unwrap_or(true)
    }
    pub fn include_hidden(&self) -> bool {
        self.include_hidden.unwrap_or(true)
    }
}

pub fn is_default_excluded_dir(name: &str) -> bool {
    DEFAULT_EXCLUDED_DIRS.contains(&name)
}
