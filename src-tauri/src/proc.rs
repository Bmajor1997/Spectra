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

pub(crate) fn finish_run(
    child: &std::sync::Mutex<ManagedChild>,
    err_tail: std::thread::JoinHandle<String>,
) -> (Option<std::process::ExitStatus>, bool, String) {
    // A tool can inherit stderr after its parent exits. Leave the group
    // interruptible and the leader unreaped until both pipes close. Joining
    // outside the lock lets Stop, Stop all and shutdown signal the group.
    let tail = err_tail.join().unwrap_or_default();
    let (status, stopped) = loop {
        let result = child.lock().unwrap_or_else(|err| err.into_inner()).poll();
        if let Some(done) = result {
            break done;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    };
    (status, stopped, tail)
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
    let tree = Command::new("/bin/kill")
        .args(["-KILL", "--", &format!("-{pid}")])
        .status()
        .is_ok_and(|s| s.success());
    #[cfg(windows)]
    let tree = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new(r"C:\Windows\System32\taskkill.exe")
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
    fn interrupt_after_parent_exit_releases_inherited_stderr() {
        let mut process = command(std::path::Path::new("/bin/sh"))
            .args(["-c", "sleep 15 >/dev/null & exit 0"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stderr = process.stderr.take().unwrap();
        let reader = std::thread::spawn(move || {
            let mut text = String::new();
            stderr.read_to_string(&mut text).unwrap();
            text
        });
        // The background tool holds only stderr. The shell closes stdout on exit.
        process
            .stdout
            .take()
            .unwrap()
            .read_to_end(&mut Vec::new())
            .unwrap();
        let child = std::sync::Mutex::new(ManagedChild::new(process));
        std::thread::scope(|scope| {
            let waiter = scope.spawn(|| finish_run(&child, reader));
            std::thread::sleep(Duration::from_millis(250));
            assert!(!waiter.is_finished());
            let start = Instant::now();
            assert!(child.lock().unwrap().interrupt());
            let (_, stopped, _) = waiter.join().unwrap();
            assert!(stopped);
            assert!(start.elapsed() < Duration::from_secs(10));
        });
    }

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

#[cfg(test)]
mod cross_platform {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        process::Stdio,
        time::{Duration, Instant},
    };

    // The leaf inherits the pipe. EOF after interruption proves both fixture
    // writers closed, independently of taskkill/kill's return code.
    #[test]
    fn registered_tree_closes_inherited_pipe() {
        const ROLE: &str = "SPECTRA_GUARDIAN_TEST_PROCESS";
        let exe = std::env::current_exe().unwrap();
        let args = [
            "cross_platform::registered_tree_closes_inherited_pipe",
            "--nocapture",
        ];
        match std::env::var(ROLE).as_deref() {
            Ok("leaf") => {
                println!("LEAF_READY");
                std::io::stdout().flush().unwrap();
                std::thread::sleep(Duration::from_secs(20));
                return;
            }
            Ok("leader") => {
                let status = Command::new(exe)
                    .args(args)
                    .env(ROLE, "leaf")
                    .status()
                    .unwrap();
                assert!(status.success());
                return;
            }
            _ => {}
        }
        let mut leader = command(&exe)
            .args(args)
            .env(ROLE, "leader")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut reader = BufReader::new(leader.stdout.take().unwrap());
        let mut line = String::new();
        while !line.contains("LEAF_READY") {
            line.clear();
            assert_ne!(reader.read_line(&mut line).unwrap(), 0);
        }
        let mut registered = ManagedChild::new(leader);
        let start = Instant::now();
        assert!(registered.interrupt());
        assert!(!registered.wait().unwrap().success());
        std::io::copy(&mut reader, &mut std::io::sink()).unwrap();
        assert!(start.elapsed() < Duration::from_secs(12));
    }
}
