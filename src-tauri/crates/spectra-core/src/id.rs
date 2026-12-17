//! Stable node identity.
//!
//! A node's identity is derived from its repository-relative path, normalised
//! to forward slashes, so the same file has the same id on every platform and
//! in every session. Renames are handled above this layer (the event engine
//! re-keys a node while preserving its spatial position).

use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct NodeId(pub u64);

impl fmt::Debug for NodeId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "NodeId({:016x})", self.0)
    }
}

/// FNV-1a 64-bit. Small, dependency-free and stable across releases, which is
/// what persistent spatial identity needs (std's `DefaultHasher` is not
/// guaranteed stable between Rust versions).
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

/// SplitMix64 finaliser: spreads low-entropy hashes into well-mixed bits.
pub fn mix64(mut z: u64) -> u64 {
    z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

impl NodeId {
    /// `rel_path` is repository-relative with `/` separators; `""` is the root.
    pub fn from_rel_path(rel_path: &str) -> Self {
        NodeId(mix64(fnv1a64(rel_path.as_bytes())))
    }

    /// Deterministic unit float in [0, 1) derived from this id and a salt.
    pub fn unit(&self, salt: u64) -> f64 {
        let v = mix64(self.0 ^ mix64(salt));
        (v >> 11) as f64 / (1u64 << 53) as f64
    }

    pub fn to_hex(&self) -> String {
        format!("{:016x}", self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_stable_and_distinct() {
        // Pinned values: if these change, persisted layouts would be invalidated.
        assert_eq!(
            NodeId::from_rel_path("src/main.rs"),
            NodeId::from_rel_path("src/main.rs")
        );
        assert_ne!(
            NodeId::from_rel_path("src/main.rs"),
            NodeId::from_rel_path("src/lib.rs")
        );
        assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(fnv1a64(b"a"), 0xaf63_dc4c_8601_ec8c);
    }

    #[test]
    fn unit_is_in_range() {
        let id = NodeId::from_rel_path("x");
        for s in 0..1000 {
            let u = id.unit(s);
            assert!((0.0..1.0).contains(&u));
        }
    }
}
