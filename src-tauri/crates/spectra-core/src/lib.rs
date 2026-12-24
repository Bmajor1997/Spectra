//! Spectra core: repository discovery, indexing, path security and the
//! deterministic spatial layout engine.
//!
//! Everything in this crate is pure Rust with no GUI dependency so it can be
//! unit-tested and reused by the desktop shell, the CLI and future platforms.

pub mod assignments;
pub mod ci;
pub mod diagnostics;
pub mod file_lock;
pub mod findings;
pub mod genesis;
pub mod genesis_store;
pub mod git;
pub mod guardian;
pub mod history;
pub mod id;
pub mod ignored;
pub mod index;
pub mod layout;
pub mod notices;
pub mod relay_log;
pub mod rules;
pub mod scanners;
pub mod scene;
pub mod security;
pub mod source;
pub mod spatial;
pub mod timeline;
pub mod usage;

pub use id::NodeId;
pub use index::{IndexOptions, NodeKind, RepoIndex, RepoNode};
pub use layout::{LayoutEngine, LayoutParams, Vec3};
pub use scene::{build_scene, Scene};
