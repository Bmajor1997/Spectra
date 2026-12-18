//! Repository discovery and indexing.
//!
//! Produces a flat, parent-linked tree of the actual repository contents. The
//! walk never follows symlinks (a symlink is indexed as a leaf and flagged),
//! honours `.gitignore` and the configurable [`IndexRules`], and is bounded by
//! `max_nodes` so pathological trees cannot exhaust memory.

use crate::id::NodeId;
use crate::rules::{is_default_excluded_dir, IndexRules, DEFAULT_EXCLUDED_FILES};
use crate::security::to_rel;
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Root,
    Dir,
    File,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoNode {
    pub id: NodeId,
    /// Index of the parent in [`RepoIndex::nodes`]; `None` for the root.
    pub parent: Option<u32>,
    pub name: String,
    /// Repository-relative path with `/` separators (`""` for the root).
    pub path: String,
    pub kind: NodeKind,
    pub depth: u32,
    /// File size in bytes (0 for directories).
    pub size: u64,
    pub is_symlink: bool,
    pub children: Vec<u32>,
    /// Number of descendant nodes (files + dirs) below this node.
    pub descendants: u32,
    /// Number of descendant files below this node.
    pub files: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoIndex {
    pub root: PathBuf,
    pub name: String,
    pub nodes: Vec<RepoNode>,
    pub truncated: bool,
    pub max_depth: u32,
}

#[derive(Debug, Clone)]
pub struct IndexOptions {
    pub rules: IndexRules,
    pub max_nodes: usize,
}

impl Default for IndexOptions {
    fn default() -> Self {
        Self {
            rules: IndexRules::default(),
            max_nodes: 100_000,
        }
    }
}

#[derive(Debug, Error)]
pub enum IndexError {
    #[error("repository root does not exist or is not a directory")]
    NotADirectory,
    #[error("invalid rule: {0}")]
    InvalidRule(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

fn build_matcher(root: &Path, globs: &[String]) -> Result<Gitignore, IndexError> {
    let mut b = GitignoreBuilder::new(root);
    for g in globs {
        b.add_line(None, g)
            .map_err(|e| IndexError::InvalidRule(e.to_string()))?;
    }
    b.build()
        .map_err(|e| IndexError::InvalidRule(e.to_string()))
}

fn include_ancestors(root: &Path, globs: &[String]) -> Result<Gitignore, IndexError> {
    let mut prefixes = Vec::new();
    for glob in globs {
        let pattern = glob.trim_end().trim_matches('/');
        if pattern.starts_with('!') || pattern.starts_with('#') {
            continue;
        }
        // A slash in a gitignore pattern anchors it to the repository root.
        // Keep the anchor when reducing a path glob to its first component.
        for (end, _) in pattern.match_indices('/') {
            prefixes.push(format!("/{}/", &pattern[..end]));
        }
    }
    build_matcher(root, &prefixes)
}

impl RepoIndex {
    pub fn build(root: &Path, opts: &IndexOptions) -> Result<Self, IndexError> {
        if !root.is_dir() {
            return Err(IndexError::NotADirectory);
        }
        let root = root.canonicalize()?;
        let name = root
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "repository".into());

        let default_files: Vec<String> = DEFAULT_EXCLUDED_FILES
            .iter()
            .map(|s| s.to_string())
            .collect();
        let default_file_matcher = build_matcher(&root, &default_files)?;
        let exclude = build_matcher(&root, &opts.rules.exclude)?;
        let include = build_matcher(&root, &opts.rules.include)?;
        let ancestors = include_ancestors(&root, &opts.rules.include)?;

        let mut walker = WalkBuilder::new(&root);
        walker
            .follow_links(false)
            .hidden(!opts.rules.include_hidden())
            .git_ignore(opts.rules.respect_gitignore())
            .git_global(opts.rules.respect_gitignore())
            .git_exclude(opts.rules.respect_gitignore())
            .ignore(opts.rules.respect_gitignore())
            .parents(false)
            .require_git(false)
            .sort_by_file_name(|a, b| a.cmp(b));
        {
            let root_f = root.clone();
            walker.filter_entry(move |e| {
                let path = e.path();
                if path == root_f {
                    return true;
                }
                let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
                if include
                    .matched_path_or_any_parents(path, is_dir)
                    .is_ignore()
                {
                    return true;
                }
                if exclude
                    .matched_path_or_any_parents(path, is_dir)
                    .is_ignore()
                {
                    return false;
                }
                let beneath_default_exclusion = path
                    .strip_prefix(&root_f)
                    .expect("walker entries are under the repository root")
                    .ancestors()
                    .skip(usize::from(!is_dir))
                    .filter_map(Path::file_name)
                    .any(|name| is_default_excluded_dir(&name.to_string_lossy()));
                if beneath_default_exclusion {
                    // Traverse only the directory routes needed to reach explicit
                    // includes, without admitting unrelated files beside them.
                    return is_dir && ancestors.matched(path, true).is_ignore();
                }
                is_dir || !default_file_matcher.matched(path, false).is_ignore()
            });
        }

        let mut nodes: Vec<RepoNode> = vec![RepoNode {
            id: NodeId::from_rel_path(""),
            parent: None,
            name: name.clone(),
            path: String::new(),
            kind: NodeKind::Root,
            depth: 0,
            size: 0,
            is_symlink: false,
            children: vec![],
            descendants: 0,
            files: 0,
        }];
        let mut by_path: HashMap<String, u32> = HashMap::new();
        by_path.insert(String::new(), 0);
        let mut truncated = false;
        let mut max_depth = 0;

        for entry in walker.build() {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue, // unreadable entries are skipped, not fatal
            };
            if entry.path() == root {
                continue;
            }
            if nodes.len() >= opts.max_nodes {
                truncated = true;
                break;
            }
            let Some(rel) = to_rel(&root, entry.path()) else {
                continue;
            };
            let parent_rel = match rel.rfind('/') {
                Some(i) => rel[..i].to_string(),
                None => String::new(),
            };
            let Some(&parent_idx) = by_path.get(&parent_rel) else {
                continue;
            };
            let ft = entry.file_type();
            let is_symlink = entry.path_is_symlink();
            let is_dir = ft.map(|t| t.is_dir()).unwrap_or(false) && !is_symlink;
            let size = if is_dir {
                0
            } else {
                entry.metadata().map(|m| m.len()).unwrap_or(0)
            };
            let depth = nodes[parent_idx as usize].depth + 1;
            max_depth = max_depth.max(depth);
            let idx = nodes.len() as u32;
            nodes.push(RepoNode {
                id: NodeId::from_rel_path(&rel),
                parent: Some(parent_idx),
                name: entry.file_name().to_string_lossy().into_owned(),
                path: rel.clone(),
                kind: if is_dir {
                    NodeKind::Dir
                } else {
                    NodeKind::File
                },
                depth,
                size,
                is_symlink,
                children: vec![],
                descendants: 0,
                files: 0,
            });
            nodes[parent_idx as usize].children.push(idx);
            if is_dir {
                by_path.insert(rel, idx);
            }
        }

        // Aggregate subtree counts bottom-up (children always follow parents).
        for i in (1..nodes.len()).rev() {
            let (d, f, is_file) = (
                nodes[i].descendants,
                nodes[i].files,
                nodes[i].kind == NodeKind::File,
            );
            let p = nodes[i].parent.unwrap() as usize;
            nodes[p].descendants += d + 1;
            nodes[p].files += f + u32::from(is_file);
        }

        Ok(RepoIndex {
            root,
            name,
            nodes,
            truncated,
            max_depth,
        })
    }

    pub fn find(&self, rel: &str) -> Option<&RepoNode> {
        self.nodes.iter().find(|n| n.path == rel)
    }

    pub fn dir_count(&self) -> usize {
        self.nodes
            .iter()
            .filter(|n| n.kind == NodeKind::Dir)
            .count()
    }

    pub fn file_count(&self) -> usize {
        self.nodes
            .iter()
            .filter(|n| n.kind == NodeKind::File)
            .count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tree(paths: &[&str]) -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        for p in paths {
            let full = d.path().join(p);
            if p.ends_with('/') {
                fs::create_dir_all(&full).unwrap();
            } else {
                fs::create_dir_all(full.parent().unwrap()).unwrap();
                fs::write(&full, b"x").unwrap();
            }
        }
        d
    }

    #[test]
    fn indexes_real_structure_with_counts() {
        let d = tree(&[
            "src/main.rs",
            "src/ui/app.tsx",
            "src/ui/star.tsx",
            "README.md",
            "docs/",
        ]);
        let idx = RepoIndex::build(d.path(), &IndexOptions::default()).unwrap();
        assert_eq!(idx.file_count(), 4);
        assert_eq!(idx.dir_count(), 3);
        assert_eq!(idx.nodes[0].files, 4);
        assert_eq!(idx.nodes[0].descendants, 7);
        let ui = idx.find("src/ui").unwrap();
        assert_eq!(ui.depth, 2);
        assert_eq!(ui.files, 2);
        assert_eq!(idx.max_depth, 3);
    }

    #[test]
    fn worktree_git_pointer_file_is_not_indexed() {
        // A linked worktree has a `.git` *file*; nested ones in content stay.
        let d = tree(&[".git", "src/lib.rs", "vendored/.git"]);
        let idx = RepoIndex::build(d.path(), &IndexOptions::default()).unwrap();
        assert!(idx.find(".git").is_none());
        assert!(idx.find("src/lib.rs").is_some());
    }

    #[test]
    fn excludes_dependencies_caches_and_gitignored() {
        let d = tree(&[
            "src/a.ts",
            "node_modules/pkg/index.js",
            "target/debug/x",
            "dist/bundle.js",
            "app.min.js",
            "secret.log",
            ".gitignore",
        ]);
        fs::write(d.path().join(".gitignore"), "*.log\n").unwrap();
        let idx = RepoIndex::build(d.path(), &IndexOptions::default()).unwrap();
        let paths: Vec<_> = idx.nodes.iter().map(|n| n.path.as_str()).collect();
        assert!(paths.contains(&"src/a.ts"));
        assert!(paths.contains(&".gitignore"));
        for bad in ["node_modules", "target", "dist", "app.min.js", "secret.log"] {
            assert!(!paths.contains(&bad), "{bad} should be excluded");
        }
    }

    #[test]
    fn custom_rules_exclude_and_reinclude() {
        let d = tree(&["src/a.ts", "fixtures/big.json", "vendor/keep/x.go"]);
        let opts = IndexOptions {
            rules: IndexRules {
                exclude: vec!["fixtures/".into()],
                include: vec!["vendor/".into()],
                ..Default::default()
            },
            ..Default::default()
        };
        let idx = RepoIndex::build(d.path(), &opts).unwrap();
        assert!(idx.find("fixtures").is_none());
        assert!(idx.find("vendor/keep/x.go").is_some());
    }

    #[test]
    fn explicit_include_traverses_default_excluded_ancestors() {
        let d = tree(&[
            "vendor/keep/x.go",
            "vendor/skip/y.go",
            "vendor/skip.go",
            "target/cache/keep/a.rs",
            "target/cache/skip/b.rs",
        ]);
        let opts = IndexOptions {
            rules: IndexRules {
                include: vec!["vendor/keep/**".into(), "target/*/keep/**".into()],
                ..Default::default()
            },
            ..Default::default()
        };
        let idx = RepoIndex::build(d.path(), &opts).unwrap();
        for path in ["vendor", "vendor/keep/x.go", "target/cache/keep/a.rs"] {
            assert!(idx.find(path).is_some(), "{path} should be included");
        }
        for path in ["vendor/skip", "vendor/skip.go", "target/cache/skip"] {
            assert!(idx.find(path).is_none(), "{path} should remain excluded");
        }
    }

    #[test]
    fn bounded_by_max_nodes() {
        let names: Vec<String> = (0..50).map(|i| format!("f{i}.txt")).collect();
        let refs: Vec<&str> = names.iter().map(|s| s.as_str()).collect();
        let d = tree(&refs);
        let idx = RepoIndex::build(
            d.path(),
            &IndexOptions {
                max_nodes: 10,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(idx.truncated);
        assert_eq!(idx.nodes.len(), 10);
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_symlinked_directories() {
        let outside = tree(&["a/b/c.txt"]);
        let d = tree(&["src/x.rs"]);
        std::os::unix::fs::symlink(outside.path().join("a"), d.path().join("linked")).unwrap();
        let idx = RepoIndex::build(d.path(), &IndexOptions::default()).unwrap();
        let link = idx.find("linked").unwrap();
        assert!(link.is_symlink);
        assert_eq!(link.kind, NodeKind::File);
        assert!(idx.find("linked/b").is_none());
    }
}
