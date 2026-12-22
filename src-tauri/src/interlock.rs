//! Hold the enclosing mutex from admission through child registration.
#[derive(Default)]
pub struct Interlock {
    pub guardian: spectra_core::guardian::Guardian,
    epoch: u64,
    paused: bool,
}
impl Interlock {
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
