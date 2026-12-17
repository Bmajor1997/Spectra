//! Deterministic hierarchical 3D layout.
//!
//! The geometry is generated from the actual repository tree:
//!
//! 1. **Hierarchical placement.** Each child is placed relative to its parent
//!    along a direction sampled from a cone around the parent's own outward
//!    axis. Direction and distance come from the child's stable [`NodeId`]
//!    (not its index among siblings), so adding a sibling does not reshuffle
//!    existing stars. Directory distance grows with the size of its subtree,
//!    so large repositories produce expansive environments and small ones
//!    stay compact. A small fraction of children take long-range offsets to
//!    give the organic mix of tight clusters and wide separations.
//! 2. **Relaxation.** A bounded number of iterations of collision avoidance
//!    (spatial-hash accelerated) plus a spring that pulls every node back
//!    towards its hierarchical target, which preserves structure while
//!    removing overlaps.
//! 3. **Incremental mode.** Given previously known positions, existing nodes
//!    are held fixed and only new nodes are placed and relaxed, so the scene
//!    grows without rebuilding.

use crate::id::NodeId;
use crate::index::{NodeKind, RepoIndex};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ops::{Add, Sub};

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Vec3(pub [f32; 3]);

impl Add for Vec3 {
    type Output = Vec3;
    fn add(self, o: Vec3) -> Vec3 {
        Vec3([self.0[0] + o.0[0], self.0[1] + o.0[1], self.0[2] + o.0[2]])
    }
}

impl Sub for Vec3 {
    type Output = Vec3;
    fn sub(self, o: Vec3) -> Vec3 {
        Vec3([self.0[0] - o.0[0], self.0[1] - o.0[1], self.0[2] - o.0[2]])
    }
}

impl Vec3 {
    pub const ZERO: Vec3 = Vec3([0.0; 3]);
    pub fn new(x: f32, y: f32, z: f32) -> Self {
        Vec3([x, y, z])
    }
    pub fn scale(self, s: f32) -> Vec3 {
        Vec3([self.0[0] * s, self.0[1] * s, self.0[2] * s])
    }
    pub fn dot(self, o: Vec3) -> f32 {
        self.0[0] * o.0[0] + self.0[1] * o.0[1] + self.0[2] * o.0[2]
    }
    pub fn cross(self, o: Vec3) -> Vec3 {
        let (a, b) = (self.0, o.0);
        Vec3([
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ])
    }
    pub fn len(self) -> f32 {
        self.dot(self).sqrt()
    }
    pub fn normalized(self) -> Vec3 {
        let l = self.len();
        if l < 1e-6 {
            Vec3([0.0, 1.0, 0.0])
        } else {
            self.scale(1.0 / l)
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LayoutParams {
    pub dir_distance: f32,
    pub file_distance: f32,
    /// Growth of directory distance with log(subtree size).
    pub subtree_growth: f32,
    /// Per-depth attenuation of directory distance.
    pub depth_falloff: f32,
    pub dir_cone_deg: f32,
    pub file_cone_deg: f32,
    /// Probability that a child takes a long-range offset.
    pub long_jump_chance: f32,
    pub long_jump_scale: f32,
    pub dir_radius: f32,
    pub file_radius: f32,
    pub relax_iterations: u32,
    pub spring: f32,
}

impl Default for LayoutParams {
    fn default() -> Self {
        Self {
            dir_distance: 7.0,
            file_distance: 2.4,
            subtree_growth: 0.42,
            depth_falloff: 0.8,
            dir_cone_deg: 72.0,
            file_cone_deg: 110.0,
            long_jump_chance: 0.09,
            long_jump_scale: 1.85,
            dir_radius: 1.1,
            file_radius: 0.55,
            relax_iterations: 24,
            spring: 0.18,
        }
    }
}

#[derive(Default)]
pub struct LayoutEngine {
    pub params: LayoutParams,
}

const SALT_DIR_U: u64 = 1;
const SALT_DIR_V: u64 = 2;
const SALT_DIST: u64 = 3;
const SALT_JUMP: u64 = 4;
const SALT_ROOT_AXIS: u64 = 5;

fn orthonormal_basis(n: Vec3) -> (Vec3, Vec3) {
    let helper = if n.0[1].abs() < 0.9 {
        Vec3::new(0.0, 1.0, 0.0)
    } else {
        Vec3::new(1.0, 0.0, 0.0)
    };
    let t = helper.cross(n).normalized();
    let b = n.cross(t);
    (t, b)
}

/// Direction sampled uniformly on a spherical cap of half-angle `cone` around `axis`.
fn cone_dir(axis: Vec3, cone_rad: f32, u: f32, v: f32) -> Vec3 {
    let cos_max = cone_rad.cos();
    let cos_t = 1.0 - u * (1.0 - cos_max);
    let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
    let phi = v * std::f32::consts::TAU;
    let (t, b) = orthonormal_basis(axis);
    t.scale(sin_t * phi.cos())
        .add(b.scale(sin_t * phi.sin()))
        .add(axis.scale(cos_t))
        .normalized()
}

impl LayoutEngine {
    pub fn new(params: LayoutParams) -> Self {
        Self { params }
    }

    fn radius(&self, kind: NodeKind) -> f32 {
        match kind {
            NodeKind::File => self.params.file_radius,
            _ => self.params.dir_radius,
        }
    }

    /// Hierarchical target offset of node `i` from its parent, given the
    /// parent's outward axis.
    fn target_offset(
        &self,
        index: &RepoIndex,
        i: usize,
        parent_axis: Vec3,
        parent_is_root: bool,
    ) -> Vec3 {
        let p = &self.params;
        let n = &index.nodes[i];
        let id: NodeId = n.id;
        let (u, v) = (id.unit(SALT_DIR_U) as f32, id.unit(SALT_DIR_V) as f32);
        let du = id.unit(SALT_DIST) as f32;
        let jump = id.unit(SALT_JUMP) as f32;
        let dir = if parent_is_root {
            // Root children spread over the whole sphere.
            cone_dir(parent_axis, std::f32::consts::PI, u, v)
        } else {
            let cone = if n.kind == NodeKind::File {
                p.file_cone_deg
            } else {
                p.dir_cone_deg
            };
            cone_dir(parent_axis, cone.to_radians(), u, v)
        };
        let mut dist = match n.kind {
            NodeKind::File => {
                let siblings = index.nodes[n.parent.unwrap() as usize].children.len() as f32;
                // Files in crowded folders form a wider cloud.
                p.file_distance * (0.55 + 0.9 * du) * (1.0 + 0.12 * siblings.sqrt())
            }
            _ => {
                let growth = 1.0 + p.subtree_growth * ((1 + n.descendants) as f32).ln();
                let falloff = p
                    .depth_falloff
                    .powi(n.depth.saturating_sub(1) as i32)
                    .max(0.35);
                p.dir_distance * (0.7 + 0.6 * du) * growth * falloff
            }
        };
        if jump < p.long_jump_chance {
            dist *= p.long_jump_scale;
        }
        dir.scale(dist)
    }

    /// Full deterministic layout for an index. Positions are indexed like
    /// `index.nodes`.
    pub fn layout(&self, index: &RepoIndex) -> Vec<Vec3> {
        self.layout_incremental(index, &HashMap::new())
    }

    /// Layout that keeps every node present in `known` exactly where it was
    /// and places/relaxes only the new nodes.
    pub fn layout_incremental(
        &self,
        index: &RepoIndex,
        known: &HashMap<NodeId, Vec3>,
    ) -> Vec<Vec3> {
        let count = index.nodes.len();
        let mut pos = vec![Vec3::ZERO; count];
        let mut axis = vec![Vec3::new(0.0, 1.0, 0.0); count];
        let mut target = vec![Vec3::ZERO; count];
        let mut fixed = vec![false; count];

        if count == 0 {
            return pos;
        }
        let root_id = index.nodes[0].id;
        axis[0] = cone_dir(
            Vec3::new(0.0, 1.0, 0.0),
            std::f32::consts::PI,
            root_id.unit(SALT_ROOT_AXIS) as f32,
            root_id.unit(SALT_ROOT_AXIS + 1) as f32,
        );
        if let Some(k) = known.get(&root_id) {
            pos[0] = *k;
        }
        fixed[0] = true;

        // Parents always precede children in the index, so one pass suffices.
        for i in 1..count {
            let parent = index.nodes[i].parent.unwrap() as usize;
            let parent_is_root = parent == 0;
            let off = self.target_offset(index, i, axis[parent], parent_is_root);
            target[i] = off;
            if let Some(k) = known.get(&index.nodes[i].id) {
                pos[i] = *k;
                fixed[i] = true;
            } else {
                pos[i] = pos[parent].add(off);
            }
            let out = pos[i].sub(pos[parent]);
            axis[i] = if out.len() > 1e-4 {
                out.normalized()
            } else {
                off.normalized()
            };
        }

        if fixed.iter().all(|f| *f) {
            return pos;
        }
        self.relax(index, &mut pos, &target, &fixed);
        pos
    }

    fn relax(&self, index: &RepoIndex, pos: &mut [Vec3], target: &[Vec3], fixed: &[bool]) {
        let count = pos.len();
        let cell = 2.0 * self.params.dir_radius;
        let key = |v: Vec3| -> (i32, i32, i32) {
            (
                (v.0[0] / cell).floor() as i32,
                (v.0[1] / cell).floor() as i32,
                (v.0[2] / cell).floor() as i32,
            )
        };
        let radii: Vec<f32> = index.nodes.iter().map(|n| self.radius(n.kind)).collect();

        for _ in 0..self.params.relax_iterations {
            let mut grid: HashMap<(i32, i32, i32), Vec<u32>> = HashMap::with_capacity(count);
            for (i, p) in pos.iter().enumerate() {
                grid.entry(key(*p)).or_default().push(i as u32);
            }
            let mut delta = vec![Vec3::ZERO; count];
            for i in 0..count {
                let (cx, cy, cz) = key(pos[i]);
                for dx in -1..=1 {
                    for dy in -1..=1 {
                        for dz in -1..=1 {
                            let Some(bucket) = grid.get(&(cx + dx, cy + dy, cz + dz)) else {
                                continue;
                            };
                            for &j in bucket {
                                let j = j as usize;
                                if j <= i {
                                    continue;
                                }
                                let d = pos[j].sub(pos[i]);
                                let dist = d.len();
                                let min = radii[i] + radii[j];
                                if dist >= min {
                                    continue;
                                }
                                // Coincident points: separate along an id-derived direction.
                                let n = if dist < 1e-5 {
                                    let id = index.nodes[j].id;
                                    cone_dir(
                                        Vec3::new(0.0, 1.0, 0.0),
                                        std::f32::consts::PI,
                                        id.unit(11) as f32,
                                        id.unit(12) as f32,
                                    )
                                } else {
                                    d.scale(1.0 / dist)
                                };
                                let push = (min - dist) * 0.5;
                                match (fixed[i], fixed[j]) {
                                    (true, true) => {}
                                    (true, false) => delta[j] = delta[j].add(n.scale(push * 2.0)),
                                    (false, true) => delta[i] = delta[i].sub(n.scale(push * 2.0)),
                                    (false, false) => {
                                        delta[i] = delta[i].sub(n.scale(push));
                                        delta[j] = delta[j].add(n.scale(push));
                                    }
                                }
                            }
                        }
                    }
                }
            }
            // Apply in index order so parents move before children read them.
            for i in 1..count {
                if fixed[i] {
                    continue;
                }
                let parent = index.nodes[i].parent.unwrap() as usize;
                let desired = pos[parent].add(target[i]);
                let spring = desired.sub(pos[i]).scale(self.params.spring);
                pos[i] = pos[i].add(delta[i]).add(spring);
            }
        }
    }
}

/// Axis-aligned bounds and bounding radius around the root.
pub fn bounds(pos: &[Vec3]) -> (Vec3, Vec3, f32) {
    let mut min = Vec3([f32::MAX; 3]);
    let mut max = Vec3([f32::MIN; 3]);
    let mut r: f32 = 0.0;
    for p in pos {
        for k in 0..3 {
            min.0[k] = min.0[k].min(p.0[k]);
            max.0[k] = max.0[k].max(p.0[k]);
        }
        r = r.max(p.len());
    }
    if pos.is_empty() {
        return (Vec3::ZERO, Vec3::ZERO, 0.0);
    }
    (min, max, r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::IndexOptions;
    use std::fs;

    fn repo(paths: &[String]) -> (tempfile::TempDir, RepoIndex) {
        let d = tempfile::tempdir().unwrap();
        for p in paths {
            let full = d.path().join(p);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(&full, b"x").unwrap();
        }
        let idx = RepoIndex::build(d.path(), &IndexOptions::default()).unwrap();
        (d, idx)
    }

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    fn generated(n_dirs: usize, files_per: usize) -> Vec<String> {
        let mut v = vec![];
        for d in 0..n_dirs {
            for f in 0..files_per {
                v.push(format!("pkg{}/mod{}/file{}.rs", d % 7, d, f));
            }
        }
        v
    }

    #[test]
    fn deterministic_across_runs() {
        let (_d, idx) = repo(&generated(12, 5));
        let e = LayoutEngine::default();
        assert_eq!(e.layout(&idx), e.layout(&idx));
    }

    #[test]
    fn positions_are_finite_and_separated() {
        let (_d, idx) = repo(&generated(40, 8));
        let e = LayoutEngine::default();
        let pos = e.layout(&idx);
        assert!(pos.iter().all(|p| p.0.iter().all(|c| c.is_finite())));
        // Collision avoidance: few pairs should remain substantially overlapping.
        let mut overlaps = 0;
        for i in 0..pos.len() {
            for j in (i + 1)..pos.len() {
                if pos[i].sub(pos[j]).len() < 0.5 * (e.params.file_radius * 2.0) {
                    overlaps += 1;
                }
            }
        }
        assert!(
            overlaps * 100 < pos.len(),
            "too many overlaps: {overlaps} of {}",
            pos.len()
        );
    }

    #[test]
    fn larger_repositories_produce_larger_environments() {
        let (_a, small) = repo(&s(&["src/a.rs", "src/b.rs", "README.md"]));
        let (_b, large) = repo(&generated(120, 10));
        let e = LayoutEngine::default();
        let (_, _, rs) = bounds(&e.layout(&small));
        let (_, _, rl) = bounds(&e.layout(&large));
        assert!(rl > rs * 3.0, "small radius {rs}, large radius {rl}");
    }

    #[test]
    fn different_trees_produce_different_geometry() {
        let (_a, a) = repo(&s(&["app/main.ts", "app/ui/view.ts", "lib/util.ts"]));
        let (_b, b) = repo(&s(&[
            "server/api.go",
            "server/db/store.go",
            "cmd/cli.go",
            "docs/readme.md",
        ]));
        let e = LayoutEngine::default();
        assert_ne!(e.layout(&a), e.layout(&b));
    }

    #[test]
    fn existing_nodes_do_not_move_when_files_are_added() {
        let base = generated(10, 4);
        let (_a, before) = repo(&base);
        let e = LayoutEngine::default();
        let pos_before = e.layout(&before);
        let known: HashMap<NodeId, Vec3> = before
            .nodes
            .iter()
            .zip(pos_before.iter())
            .map(|(n, p)| (n.id, *p))
            .collect();

        let mut grown = base.clone();
        grown.push("pkg1/mod1/new_file.rs".into());
        grown.push("brand_new/dir/x.rs".into());
        let (_b, after) = repo(&grown);
        let pos_after = e.layout_incremental(&after, &known);
        for (n, p) in after.nodes.iter().zip(pos_after.iter()) {
            if let Some(k) = known.get(&n.id) {
                assert_eq!(k, p, "{} moved", n.path);
            }
        }
        let new = after.find("brand_new/dir/x.rs").unwrap();
        let i = after.nodes.iter().position(|n| n.id == new.id).unwrap();
        assert!(pos_after[i].0.iter().all(|c| c.is_finite()));
    }

    #[test]
    fn sibling_insertion_keeps_full_layout_local() {
        // Even a full (non-incremental) relayout keeps unrelated subtrees in
        // place because direction and distance derive from node identity.
        let base = s(&["alpha/a.rs", "alpha/b.rs", "beta/c.rs", "beta/d.rs"]);
        let (_a, before) = repo(&base);
        let mut more = base.clone();
        more.push("alpha/e.rs".into());
        let (_b, after) = repo(&more);
        let e = LayoutEngine::default();
        let (pb, pa) = (e.layout(&before), e.layout(&after));
        let find = |idx: &RepoIndex, pos: &[Vec3], p: &str| {
            pos[idx.nodes.iter().position(|n| n.path == p).unwrap()]
        };
        let moved = find(&before, &pb, "beta/c.rs")
            .sub(find(&after, &pa, "beta/c.rs"))
            .len();
        assert!(moved < 0.5, "unrelated star moved by {moved}");
    }
}
