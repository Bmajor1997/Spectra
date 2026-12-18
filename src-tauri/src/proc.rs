//! Child processes Spectra starts (agent runs, checks) and how they are
//! stopped: the whole process tree, so a descendant cannot outlive Stop or a
//! timeout and keep the output pipes open.

use std::process::{Child, Command};

pub type Children =
    std::sync::Mutex<std::collections::HashMap<u64, std::sync::Arc<std::sync::Mutex<Child>>>>;

/// Both stop paths and the reader serialize on the same process lock.
/// Attach the signal result to the exit event even if IPC returns later.
pub(crate) struct ManagedChild {
    process: std::process::Child,
    stopped: bool,
    finished: bool,
}

impl ManagedChild {
    pub(crate) fn new(process: Child) -> Self {
        Self {
            process,
            stopped: false,
            finished: false,
        }
    }
    pub(crate) fn wait(&mut self) -> std::io::Result<std::process::ExitStatus> {
        self.finished = true;
        self.process.wait()
    }

    pub(crate) fn interrupt(&mut self) -> bool {
        if self.finished || self.stopped {
            return self.stopped;
        }
        self.stopped = kill_tree(&mut self.process);
        self.stopped
    }

    pub(crate) fn poll(&mut self) -> Option<(Option<std::process::ExitStatus>, bool)> {
        match self.process.try_wait() {
            Ok(None) => None,
            result => {
                self.finished = true;
                Some((result.ok().flatten(), self.stopped))
            }
        }
    }
}

/// Drain the registry before killing processes so workers can finish cleanup.
pub fn shutdown(children: &Children) {
    let active = std::mem::take(&mut *children.lock().unwrap_or_else(|e| e.into_inner()));
    for child in active.into_values() {
        let mut process = child.lock().unwrap_or_else(|e| e.into_inner());
        kill_tree(&mut process);
    }
}

/// A command for a process Spectra may later need to stop with its
/// descendants: its own process group on Unix, no console window on Windows.
pub fn command(program: &std::path::Path) -> Command {
    #[cfg_attr(not(any(unix, windows)), allow(unused_mut))]
    let mut c = Command::new(program);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

/// Kill a process started with [`command`] and every process below it.
/// Returns whether the kill was delivered.
pub fn kill_tree(child: &mut Child) -> bool {
    let pid = child.id();
    #[cfg(unix)]
    let tree = Command::new("kill")
        .args(["-KILL", "--", &format!("-{pid}")])
        .status()
        .is_ok_and(|s| s.success());
    #[cfg(windows)]
    let tree = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .is_ok_and(|s| s.success())
    };
    #[cfg(not(any(unix, windows)))]
    let tree = false;
    // The direct child, in case the tree kill was unavailable.
    child.kill().is_ok() || tree
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Read;
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    #[test]
    fn interrupted_exit_carries_signal_result() {
        let mut child = ManagedChild::new(
            command(std::path::Path::new("/bin/sleep"))
                .arg("30")
                .spawn()
                .unwrap(),
        );
        assert!(child.interrupt());
        child.wait().unwrap();
        let (status, stopped) = child.poll().unwrap();
        assert!(stopped);
        assert!(!status.unwrap().success());

        let mut natural = ManagedChild::new(
            command(std::path::Path::new("/bin/sh"))
                .args(["-c", "exit 1"])
                .spawn()
                .unwrap(),
        );
        natural.wait().unwrap();
        assert!(!natural.interrupt());
        assert!(!natural.poll().unwrap().1);
    }

    #[test]
    fn stopping_ends_descendants_that_hold_the_output_pipe() {
        // The shell starts a long-lived grandchild that inherits stdout.
        let mut child = command(std::path::Path::new("/bin/sh"))
            .args(["-c", "sleep 30 & sleep 30"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut out = child.stdout.take().unwrap();
        let reader = std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = out.read_to_end(&mut buf);
        });
        std::thread::sleep(Duration::from_millis(200));
        let started = Instant::now();
        let registry = Children::default();
        let child = std::sync::Arc::new(std::sync::Mutex::new(child));
        registry.lock().unwrap().insert(1, child.clone());
        shutdown(&registry);
        assert!(registry.lock().unwrap().is_empty());
        let _ = child.lock().unwrap().wait();
        reader.join().unwrap();
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "pipe closed once the tree was killed"
        );
    }
}
