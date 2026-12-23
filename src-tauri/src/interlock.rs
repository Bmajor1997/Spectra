//! Hold the enclosing mutex from admission through child registration.
#[derive(Default)]
pub struct Interlock {
    pub guardian: spectra_core::guardian::Guardian,
    epoch: u64,
    paused: bool,
    /// Worktrees whose folder is being removed: no agent is admitted there.
    removing: std::collections::HashSet<String>,
}
impl Interlock {
    /// Mark a worktree as being removed; false if it already is.
    pub fn begin_removal(&mut self, key: &str) -> bool {
        self.removing.insert(key.to_owned())
    }
    pub fn end_removal(&mut self, key: &str) {
        self.removing.remove(key);
    }
    pub fn being_removed(&self, key: &str) -> bool {
        self.removing.contains(key)
    }
    pub fn is_paused(&self) -> bool {
        self.paused
    }
    pub fn human_epoch(&self) -> u64 {
        self.epoch
    }
    /// The Guardian and stop epochs a session approval is bound to.
    pub fn epochs(&self) -> (u64, u64) {
        (self.guardian.epoch(), self.epoch)
    }
    pub fn ticket(&self) -> Result<u64, String> {
        if self.paused {
            Err("Managed agents are paused".into())
        } else {
            Ok(self.epoch)
        }
    }
    pub fn check(&self, ticket: u64) -> Result<(), String> {
        if self.ticket()? != ticket {
            return Err("Expired assignment".into());
        }
        Ok(())
    }
    pub fn pause(&mut self) -> u64 {
        self.guardian.invalidate();
        self.paused = true;
        self.epoch += 1;
        self.epoch
    }
    pub fn resume(&mut self, epoch: u64) -> Result<(), String> {
        if !self.paused || self.epoch != epoch {
            return Err("Stop state changed".into());
        }
        self.paused = false;
        Ok(())
    }
    pub fn state(&self) -> Option<u64> {
        self.paused.then_some(self.epoch)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_worktree_being_removed_is_marked_once_until_the_removal_ends() {
        let mut g = Interlock::default();
        assert!(!g.being_removed("r1"));
        assert!(g.begin_removal("r1"));
        assert!(
            !g.begin_removal("r1"),
            "a second removal waits for the first"
        );
        assert!(g.being_removed("r1"));
        assert!(!g.being_removed("r2"));
        g.end_removal("r1");
        assert!(!g.being_removed("r1"));
    }
    #[test]
    fn stop_invalidates_pending_approvals_and_old_resumes() {
        let mut gate = Interlock::default();
        let old = gate.ticket().unwrap();
        let first = gate.pause();
        let recovery = gate.human_epoch();
        assert_ne!(recovery, old);
        assert!(gate.ticket().is_err());
        let second = gate.pause();
        assert_eq!(gate.state(), Some(second));
        assert_ne!(recovery, gate.human_epoch());
        assert!(gate.resume(first).is_err());
        gate.resume(second).unwrap();
        assert!(gate.check(old).is_err());
        assert!(gate.check(gate.ticket().unwrap()).is_ok());
    }
}
