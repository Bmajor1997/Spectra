//! Agent adapters for Spectra.
//!
//! Each adapter converts an agent's *documented* event surface into the
//! normalised [`AgentEvent`] model. Adapters are versioned against the schema
//! they were verified with (see `docs/INTEGRATIONS.md`).
//!
//! Principles enforced here:
//! * Every event carries a [`Provenance`] so the UI can distinguish verified
//!   agent events from filesystem observations and inferred activity.
//! * Reasoning content is never surfaced: Codex `reasoning` items are dropped
//!   and Claude Code exposes none through hooks.
//! * Turn completion is not task completion: adapters emit `TurnCompleted`.

pub mod claude;
pub mod claude_stream;
pub mod codex;
pub mod event;
pub mod session;

pub use event::{AgentEvent, AgentKind, EventKind, FileOp, Provenance};
pub use session::{SessionState, SessionTracker};
