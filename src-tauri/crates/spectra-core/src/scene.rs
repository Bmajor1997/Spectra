//! The scene: the serialisable model the spatial renderer consumes.

use crate::git::{ChangeKind, GitState};
use crate::id::NodeId;
use crate::index::{IndexOptions, NodeKind, RepoIndex};
use crate::layout::{bounds, LayoutEngine, Vec3};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneNode {
    /// 64-bit stable id as 16 hex chars (JS numbers cannot hold u64).
    pub id: String,
    pub parent: Option<u32>,
    pub name: String,
    pub path: String,
    pub kind: NodeKind,
    pub depth: u32,
    pub size: u64,
    pub files: u32,
    pub descendants: u32,
    pub children: Vec<u32>,
    pub pos: [f32; 3],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change: Option<ChangeKind>,
    /// Number of changed files in this subtree (directories only).
    pub changed_below: u32,
    pub is_symlink: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub name: String,
    pub root: String,
    pub is_git: bool,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub worktrees: Vec<crate::git::Worktree>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneStats {
    pub dirs: usize,
    pub files: usize,
    pub max_depth: u32,
    pub changed: usize,
    pub truncated: bool,
    pub radius: f32,
    pub index_ms: f64,
    pub layout_ms: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    pub schema: u32,
    pub repo: RepoInfo,
    pub nodes: Vec<SceneNode>,
    /// Uncommitted changes with no star: tracked deletions, and changes to
    /// files excluded from the index. Counted in `stats.changed` and in the
    /// nearest existing ancestor's `changed_below`.
    pub unindexed_changes: Vec<UnindexedChange>,
    pub stats: SceneStats,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnindexedChange {
    pub path: String,
    pub change: ChangeKind,
    /// Index of the nearest existing ancestor node.
    pub anchor: u32,
}

pub const SCENE_SCHEMA: u32 = 1;

pub fn build_scene(
    root: &Path,
    opts: &IndexOptions,
    engine: &LayoutEngine,
) -> Result<Scene, crate::index::IndexError> {
    build_scene_with(root, opts, engine, &HashMap::new()).map(|(scene, _)| scene)
}

/// Positions of a scene's nodes by stable id, to pass back as `known`.
pub type Positions = HashMap<NodeId, Vec3>;

/// Like [`build_scene`], but every node already in `known` keeps its
/// position (a rescan after files changed). Also returns the new positions.
pub fn build_scene_with(
    root: &Path,
    opts: &IndexOptions,
    engine: &LayoutEngine,
    known: &Positions,
) -> Result<(Scene, Positions), crate::index::IndexError> {
    let t0 = std::time::Instant::now();
    let index = RepoIndex::build(root, opts)?;
    let t1 = std::time::Instant::now();
    let pos = engine.layout_incremental(&index, known);
    let positions: Positions = index
        .nodes
        .iter()
        .map(|n| n.id)
        .zip(pos.iter().copied())
        .collect();
    let t2 = std::time::Instant::now();
    let git = GitState::read(&index.root);

    let mut nodes: Vec<SceneNode> = index
        .nodes
        .iter()
        .zip(pos.iter())
        .map(|(n, p)| SceneNode {
            id: n.id.to_hex(),
            parent: n.parent,
            name: n.name.clone(),
            path: n.path.clone(),
            kind: n.kind,
            depth: n.depth,
            size: n.size,
            files: n.files,
            descendants: n.descendants,
            children: n.children.clone(),
            pos: p.0,
            change: if n.kind == NodeKind::File {
                git.changes.get(&n.path).copied()
            } else {
                None
            },
            changed_below: 0,
            is_symlink: n.is_symlink,
        })
        .collect();
    for i in (1..nodes.len()).rev() {
        let add = nodes[i].changed_below + u32::from(nodes[i].change.is_some());
        let p = nodes[i].parent.unwrap() as usize;
        nodes[p].changed_below += add;
    }

    // Changes that have no file star (e.g. deleted files no longer on disk)
    // must not disappear from the summaries.
    let by_path: HashMap<&str, u32> = index
        .nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.path.as_str(), i as u32))
        .collect();
    let mut unindexed_changes = Vec::new();
    for (path, kind) in &git.changes {
        if let Some(&i) = by_path.get(path.as_str()) {
            if nodes[i as usize].kind == NodeKind::File {
                continue;
            }
        }
        let mut anchor = 0u32;
        let mut prefix = path.as_str();
        while let Some(cut) = prefix.rfind('/') {
            prefix = &prefix[..cut];
            if let Some(&i) = by_path.get(prefix) {
                anchor = i;
                break;
            }
        }
        let mut a = Some(anchor);
        while let Some(i) = a {
            nodes[i as usize].changed_below += 1;
            a = nodes[i as usize].parent;
        }
        unindexed_changes.push(UnindexedChange {
            path: path.clone(),
            change: *kind,
            anchor,
        });
    }
    let changed = nodes.iter().filter(|n| n.change.is_some()).count() + unindexed_changes.len();
    let (_, _, radius) = bounds(&pos);

    let scene = Scene {
        schema: SCENE_SCHEMA,
        repo: RepoInfo {
            name: index.name.clone(),
            root: index.root.to_string_lossy().into_owned(),
            is_git: git.is_repo,
            branch: git.branch.clone(),
            head: git.head.clone(),
            worktrees: git.worktrees.clone(),
        },
        stats: SceneStats {
            dirs: index.dir_count(),
            files: index.file_count(),
            max_depth: index.max_depth,
            changed,
            truncated: index.truncated,
            radius,
            index_ms: (t1 - t0).as_secs_f64() * 1e3,
            layout_ms: (t2 - t1).as_secs_f64() * 1e3,
        },
        nodes,
        unindexed_changes,
    };
    Ok((scene, positions))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &Path, args: &[&str]) -> bool {
        Command::new("git")
            .arg("-C")
            .arg(dir)
            .args([
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }

    #[test]
    fn deleted_files_are_counted_as_uncommitted_changes() {
        let d = tempfile::tempdir().unwrap();
        if !git(d.path(), &["init", "-q"]) {
            eprintln!("git unavailable; skipping");
            return;
        }
        std::fs::create_dir_all(d.path().join("src/deep")).unwrap();
        std::fs::write(d.path().join("src/keep.rs"), "a").unwrap();
        std::fs::write(d.path().join("src/gone.rs"), "b").unwrap();
        std::fs::write(d.path().join("src/deep/gone.rs"), "c").unwrap();
        assert!(git(d.path(), &["add", "-A"]));
        assert!(git(d.path(), &["commit", "-q", "-m", "init"]));
        std::fs::remove_file(d.path().join("src/gone.rs")).unwrap();
        std::fs::remove_dir_all(d.path().join("src/deep")).unwrap();

        let scene =
            build_scene(d.path(), &IndexOptions::default(), &LayoutEngine::default()).unwrap();
        assert_eq!(
            scene.stats.changed, 2,
            "deletion-only repository must not look clean"
        );
        assert_eq!(scene.nodes[0].changed_below, 2);
        let src = scene.nodes.iter().position(|n| n.path == "src").unwrap();
        assert_eq!(scene.nodes[src].changed_below, 2);
        assert!(scene
            .unindexed_changes
            .iter()
            .all(|c| c.change == ChangeKind::Deleted && c.anchor as usize == src));
    }

    #[test]
    fn rescan_keeps_existing_stars_in_place() {
        let d = tempfile::tempdir().unwrap();
        for f in ["src/a.rs", "src/b.rs", "docs/readme.md"] {
            let p = d.path().join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        }
        let (opts, engine) = (IndexOptions::default(), LayoutEngine::default());
        let (before, known) =
            build_scene_with(d.path(), &opts, &engine, &Positions::new()).unwrap();
        for f in ["src/c.rs", "src/new/d.rs", "zzz/e.rs"] {
            let p = d.path().join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "y").unwrap();
        }
        let (after, _) = build_scene_with(d.path(), &opts, &engine, &known).unwrap();
        assert_eq!(after.nodes.len(), before.nodes.len() + 5);
        for n in &before.nodes {
            let m = after.nodes.iter().find(|m| m.path == n.path).unwrap();
            assert_eq!(m.pos, n.pos, "{} moved", n.path);
        }
    }
}
