//! Spatial memory: where each star was, kept between sessions (master brief
//! §11, "persistent spatial positions across repository changes").
//!
//! A rescan in one session keeps existing stars in place by passing their
//! positions to the layout as `known`. This module keeps those positions on
//! disk too, so a repository reopened later (after a restart, or after its
//! tree changed while Spectra was closed) shows its stars where they were.
//! Positions of files that disappear are kept for [`KEEP_DAYS`], so a file
//! that comes back (a branch switch, an undone delete) returns to its place.
//!
//! The file is local data, but it is still checked like input: a wrong
//! header, size, layout version or a non-finite or implausible coordinate
//! makes the whole file ignored, and the layout starts fresh.
use std::collections::HashMap;

use crate::id::{fnv1a64, NodeId};
use crate::layout::{LayoutParams, Vec3};
use crate::scene::Positions;

const MAGIC: &[u8; 4] = b"SPOS";
const VERSION: u8 = 1;
const HEADER: usize = 4 + 1 + 8 + 4;
const ENTRY: usize = 8 + 12 + 4;
/// Most positions kept for one repository.
pub const MAX_ENTRIES: usize = 300_000;
/// Days a position is kept after its file was last seen.
pub const KEEP_DAYS: u32 = 30;
/// Larger coordinates are not something the layout produces.
const LIMIT: f32 = 1.0e6;

/// Identifies the layout that produced the positions. Positions from a
/// different layout (changed parameters in a later release) are not reused.
pub fn fingerprint(params: &LayoutParams) -> u64 {
    fnv1a64(format!("{params:?}").as_bytes())
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Memory {
    /// Position and the day (days since 1970) the node was last present.
    entries: HashMap<NodeId, (Vec3, u32)>,
}

impl Memory {
    /// Read a saved memory. Anything unexpected gives an empty memory.
    pub fn decode(bytes: &[u8], layout: u64) -> Memory {
        Self::try_decode(bytes, layout).unwrap_or_default()
    }

    fn try_decode(bytes: &[u8], layout: u64) -> Option<Memory> {
        if bytes.len() < HEADER || &bytes[..4] != MAGIC || bytes[4] != VERSION {
            return None;
        }
        let u64_at = |at: usize| Some(u64::from_le_bytes(bytes.get(at..at + 8)?.try_into().ok()?));
        let u32_at = |at: usize| Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
        let f32_at = |at: usize| Some(f32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
        if u64_at(5)? != layout {
            return None;
        }
        let count = u32_at(13)? as usize;
        if count > MAX_ENTRIES || bytes.len() != HEADER + count * ENTRY {
            return None;
        }
        let mut entries = HashMap::with_capacity(count);
        for i in 0..count {
            let at = HEADER + i * ENTRY;
            let id = NodeId(u64_at(at)?);
            let p = [f32_at(at + 8)?, f32_at(at + 12)?, f32_at(at + 16)?];
            if p.iter().any(|c| !c.is_finite() || c.abs() > LIMIT) {
                return None;
            }
            entries.insert(id, (Vec3(p), u32_at(at + 20)?));
        }
        Some(Memory { entries })
    }

    pub fn encode(&self, layout: u64) -> Vec<u8> {
        let mut ids: Vec<_> = self.entries.keys().copied().collect();
        ids.sort();
        let mut out = Vec::with_capacity(HEADER + ids.len() * ENTRY);
        out.extend_from_slice(MAGIC);
        out.push(VERSION);
        out.extend_from_slice(&layout.to_le_bytes());
        out.extend_from_slice(&(ids.len() as u32).to_le_bytes());
        for id in ids {
            let (p, day) = self.entries[&id];
            out.extend_from_slice(&id.0.to_le_bytes());
            for c in p.0 {
                out.extend_from_slice(&c.to_le_bytes());
            }
            out.extend_from_slice(&day.to_le_bytes());
        }
        out
    }

    /// Positions to pass to the layout as `known`.
    pub fn known(&self) -> Positions {
        self.entries.iter().map(|(id, (p, _))| (*id, *p)).collect()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Take in the positions of the current scene, seen `today`. Positions of
    /// nodes no longer present stay until they are [`KEEP_DAYS`] old; past
    /// [`MAX_ENTRIES`] the longest unseen go first, never a present node.
    /// Returns whether anything a saved copy holds changed.
    pub fn record(&mut self, current: &Positions, today: u32) -> bool {
        let before = self.entries.len();
        let mut changed = false;
        for (id, p) in current {
            match self.entries.insert(*id, (*p, today)) {
                Some((old, day)) if old == *p && day == today => {}
                _ => changed = true,
            }
        }
        self.entries.retain(|id, (_, day)| {
            current.contains_key(id) || today.saturating_sub(*day) <= KEEP_DAYS
        });
        if self.entries.len() > MAX_ENTRIES {
            let mut gone: Vec<_> = self
                .entries
                .iter()
                .filter(|(id, _)| !current.contains_key(id))
                .map(|(id, (_, day))| (*day, *id))
                .collect();
            gone.sort();
            let excess = self.entries.len() - MAX_ENTRIES;
            for (_, id) in gone.into_iter().take(excess) {
                self.entries.remove(&id);
            }
        }
        changed || self.entries.len() != before
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn positions(items: &[(u64, f32)]) -> Positions {
        items
            .iter()
            .map(|&(id, x)| (NodeId(id), Vec3([x, x + 1.0, -x])))
            .collect()
    }

    #[test]
    fn round_trips_and_rejects_anything_unexpected() {
        let layout = fingerprint(&LayoutParams::default());
        let mut m = Memory::default();
        assert!(m.record(&positions(&[(1, 0.5), (2, -3.0), (u64::MAX, 7.25)]), 100));
        let bytes = m.encode(layout);
        assert_eq!(Memory::decode(&bytes, layout), m);
        assert_eq!(m.known().len(), 3);

        assert!(
            Memory::decode(&bytes, layout ^ 1).is_empty(),
            "other layout"
        );
        assert!(
            Memory::decode(&bytes[..bytes.len() - 1], layout).is_empty(),
            "truncated"
        );
        assert!(Memory::decode(b"", layout).is_empty());
        let mut bad = bytes.clone();
        bad[0] = b'X';
        assert!(Memory::decode(&bad, layout).is_empty(), "magic");
        let mut nan = bytes.clone();
        nan[HEADER + 8..HEADER + 12].copy_from_slice(&f32::NAN.to_le_bytes());
        assert!(Memory::decode(&nan, layout).is_empty(), "NaN");
        let mut far = bytes.clone();
        far[HEADER + 8..HEADER + 12].copy_from_slice(&1.0e9f32.to_le_bytes());
        assert!(Memory::decode(&far, layout).is_empty(), "implausible");
        let mut huge = bytes;
        huge[13..17].copy_from_slice(&(MAX_ENTRIES as u32 + 1).to_le_bytes());
        assert!(Memory::decode(&huge, layout).is_empty(), "count");
    }

    #[test]
    fn removed_files_are_remembered_for_a_while() {
        let mut m = Memory::default();
        m.record(&positions(&[(1, 1.0), (2, 2.0)]), 100);
        // File 2 is gone (another branch); its place is kept.
        assert!(m.record(&positions(&[(1, 1.0)]), 110));
        assert_eq!(m.known()[&NodeId(2)], Vec3([2.0, 3.0, -2.0]));
        // Nothing new on the same day: nothing to save.
        assert!(!m.record(&positions(&[(1, 1.0)]), 110));
        // Past KEEP_DAYS since it was last seen, it goes; a present node never does.
        assert!(m.record(&positions(&[(1, 1.0)]), 100 + KEEP_DAYS + 1));
        assert_eq!(m.len(), 1);
        assert!(m.known().contains_key(&NodeId(1)));
    }

    #[test]
    fn a_reopened_repository_keeps_every_star_where_it_was() {
        use crate::index::IndexOptions;
        use crate::layout::LayoutEngine;
        use crate::scene::build_scene_with;
        let d = tempfile::tempdir().unwrap();
        let write = |f: &str| {
            let p = d.path().join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        };
        for f in ["src/a.rs", "src/b.rs", "docs/readme.md"] {
            write(f);
        }
        let (opts, engine) = (IndexOptions::default(), LayoutEngine::default());
        let layout = fingerprint(&engine.params);
        // Session one: open, then files are added and placed around the existing stars.
        let (_, first) = build_scene_with(d.path(), &opts, &engine, &Positions::new()).unwrap();
        for f in ["src/c.rs", "src/deep/d.rs", "tools/e.py"] {
            write(f);
        }
        let (session, grown) = build_scene_with(d.path(), &opts, &engine, &first).unwrap();
        let mut memory = Memory::default();
        memory.record(&grown, 200);
        let saved = memory.encode(layout);
        // Session two, after a restart and one more file: from the saved bytes.
        write("src/f.rs");
        let known = Memory::decode(&saved, layout).known();
        let (reopened, _) = build_scene_with(d.path(), &opts, &engine, &known).unwrap();
        for n in &session.nodes {
            let again = reopened.nodes.iter().find(|m| m.id == n.id).unwrap();
            assert_eq!(again.pos, n.pos, "{}", n.path);
        }
        assert_eq!(reopened.nodes.len(), session.nodes.len() + 1);
        // Without the saved positions, a fresh layout would have moved stars.
        let (fresh, _) = build_scene_with(d.path(), &opts, &engine, &Positions::new()).unwrap();
        assert!(session
            .nodes
            .iter()
            .any(|n| { fresh.nodes.iter().find(|m| m.id == n.id).unwrap().pos != n.pos }));
    }

    #[test]
    fn the_cap_drops_the_longest_unseen_first() {
        let mut m = Memory::default();
        let old: Positions = (0..MAX_ENTRIES as u64)
            .map(|i| (NodeId(i), Vec3([1.0, 1.0, 1.0])))
            .collect();
        m.record(&old, 10);
        m.record(&positions(&[(0, 0.0)]), 20); // id 0 seen again later
        let current: Positions = (0..10u64)
            .map(|i| (NodeId(u64::MAX - i), Vec3([2.0, 2.0, 2.0])))
            .collect();
        m.record(&current, 30);
        assert_eq!(m.len(), MAX_ENTRIES);
        assert!(current.keys().all(|id| m.known().contains_key(id)));
        assert!(m.known().contains_key(&NodeId(0)), "seen most recently");
    }
}
