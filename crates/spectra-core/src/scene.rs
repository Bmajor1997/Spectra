//! The scene: the serialisable model the spatial renderer consumes.

use crate::git::{ChangeKind, GitState};
use crate::index::{IndexOptions, NodeKind, RepoIndex};
use crate::layout::{bounds, LayoutEngine};
use serde::Serialize;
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
    pub stats: SceneStats,
}

pub const SCENE_SCHEMA: u32 = 1;

pub fn build_scene(
    root: &Path,
    opts: &IndexOptions,
    engine: &LayoutEngine,
) -> Result<Scene, crate::index::IndexError> {
    let t0 = std::time::Instant::now();
    let index = RepoIndex::build(root, opts)?;
    let t1 = std::time::Instant::now();
    let pos = engine.layout(&index);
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
    let changed = nodes.iter().filter(|n| n.change.is_some()).count();
    let (_, _, radius) = bounds(&pos);

    Ok(Scene {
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
    })
}
