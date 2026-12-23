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
        let status = self.process.wait();
        reaped(self.process.id());
        status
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
                reaped(self.process.id());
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

/// Ends the process groups Spectra started if Spectra itself ends without
/// stopping them (killed, crashed). A small `/bin/sh` program in its own process
/// group reads group ids from a pipe (`+id` started, `-id` reaped) and, when
/// the pipe closes because Spectra's process is gone, kills the groups still
/// listed. Normal exit stops children first, so nothing is left for it.
/// On Windows the same is done by a job object (see `job` below).
#[cfg(unix)]
mod watchdog {
    use std::io::Write;
    use std::process::{Child, ChildStdin, Command, Stdio};

    const SCRIPT: &str = r#"set -f
live=' '
while IFS= read -r line; do
  id=${line#?}
  case $id in ''|*[!0-9]*) continue ;; esac
  case $line in
    +*) live="$live$id " ;;
    -*) case $live in *" $id "*) live="${live%%" $id "*} ${live#*" $id "}" ;; esac ;;
  esac
done
for id in $live; do kill -s KILL -- "-$id" 2>/dev/null; done
exit 0
"#;

    pub(super) struct Watchdog {
        pub(super) process: Child,
        pub(super) input: Option<ChildStdin>,
    }

    impl Watchdog {
        pub(super) fn start() -> std::io::Result<Self> {
            use std::os::unix::process::CommandExt;
            let mut process = Command::new("/bin/sh")
                .args(["-c", SCRIPT])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .process_group(0)
                .spawn()?;
            // The pipe is close-on-exec, so other children do not hold it open.
            let input = process.stdin.take();
            Ok(Self { process, input })
        }
        pub(super) fn tell(&mut self, line: &str) -> bool {
            self.input
                .as_mut()
                .is_some_and(|w| writeln!(w, "{line}").and_then(|_| w.flush()).is_ok())
        }
    }

    struct Guarded {
        dog: Option<Watchdog>,
        /// The groups still guarded, so a watchdog that ended can be replaced
        /// with all of them, not only the groups started after it.
        live: std::collections::BTreeSet<u32>,
    }

    static WATCHDOG: std::sync::Mutex<Guarded> = std::sync::Mutex::new(Guarded {
        dog: None,
        live: std::collections::BTreeSet::new(),
    });

    pub(super) fn tell(line: &str) {
        let mut g = WATCHDOG.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(id) = line.get(1..).and_then(|i| i.parse::<u32>().ok()) {
            if line.starts_with('+') {
                g.live.insert(id);
            } else {
                g.live.remove(&id);
            }
        }
        if g.dog.as_mut().is_some_and(|d| d.tell(line)) {
            return;
        }
        // None yet, or it ended (killed from outside): end and reap it, without
        // letting it act on its list, then start one with every group still guarded.
        if let Some(mut d) = g.dog.take() {
            let _ = d.process.kill();
            let _ = d.process.wait();
        }
        if g.live.is_empty() {
            return;
        }
        let Ok(mut d) = Watchdog::start() else {
            return;
        };
        if g.live.iter().all(|id| d.tell(&format!("+{id}"))) {
            g.dog = Some(d);
        } else {
            let _ = d.process.kill();
            let _ = d.process.wait();
        }
    }
}

/// Windows: one job object for the life of Spectra's process, created with
/// "kill on job close". Guarded children are assigned to it (their own children
/// join it when they are created), and when Spectra's process ends its handle
/// closes and Windows ends every process still in the job. A process that a
/// child starts in the moment before it is assigned is not included.
#[cfg(windows)]
mod job {
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// A new job that ends its processes when its last handle closes.
    pub(super) fn kill_on_close() -> Option<HANDLE> {
        // SAFETY: plain Win32 calls with valid arguments; the handle is checked.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let set = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&info).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            (set != 0).then_some(job)
        }
    }

    pub(super) fn assign(job: HANDLE, child: &std::process::Child) -> bool {
        use std::os::windows::io::AsRawHandle;
        // SAFETY: both handles are valid for the duration of the call.
        unsafe { AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) != 0 }
    }

    /// The handle is kept open for as long as Spectra's process lives.
    struct Job(HANDLE);
    // SAFETY: a job handle can be used from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}
    static JOB: std::sync::OnceLock<Option<Job>> = std::sync::OnceLock::new();

    pub(super) fn guard(child: &std::process::Child) {
        if let Some(Job(job)) = JOB.get_or_init(|| kill_on_close().map(Job)) {
            assign(*job, child);
        }
    }
}

/// Windows: a job object for one agent run, nested in Spectra's own job, so
/// the run's CPU time, processes and memory can be read back (usage.rs). The
/// handle closes without ending anything; Spectra's own job does that.
#[cfg(windows)]
pub struct RunJob(windows_sys::Win32::Foundation::HANDLE);
// SAFETY: a job handle can be used from any thread.
#[cfg(windows)]
unsafe impl Send for RunJob {}
#[cfg(windows)]
unsafe impl Sync for RunJob {}

#[cfg(windows)]
impl RunJob {
    /// A new job holding `child` (and the processes it starts from now on).
    pub fn assign(child: &Child) -> Option<Self> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::CreateJobObjectW;
        // SAFETY: plain Win32 calls; the handle is checked and closed on failure.
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return None;
            }
            if job::assign(handle, child) {
                Some(Self(handle))
            } else {
                CloseHandle(handle);
                None
            }
        }
    }

    /// CPU time, active processes and current memory of the job.
    pub fn sample(&self) -> Option<spectra_core::usage::Sample> {
        use windows_sys::Win32::System::JobObjects::{
            JobObjectBasicAccountingInformation, QueryInformationJobObject,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        };
        let mut account = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: the buffer is the documented structure with its size.
        let read = unsafe {
            QueryInformationJobObject(
                self.0,
                JobObjectBasicAccountingInformation,
                std::ptr::from_mut(&mut account).cast(),
                std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                std::ptr::null_mut(),
            ) != 0
        };
        let memory_bytes = self.memory_now()?;
        read.then(|| spectra_core::usage::Sample {
            // 100-nanosecond units.
            cpu_ms: (account.TotalUserTime.max(0) as u64 + account.TotalKernelTime.max(0) as u64)
                / 10_000,
            memory_bytes,
            processes: account.ActiveProcesses,
        })
    }

    /// Resident memory (working set) summed over the job's processes now, as
    /// on Unix. Not the job's peak: a run whose memory went down again must not
    /// be stopped for what it used earlier.
    fn memory_now(&self) -> Option<u64> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{
            JobObjectBasicProcessIdList, QueryInformationJobObject,
        };
        use windows_sys::Win32::System::ProcessStatus::{
            K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        const MAX: usize = 4096;
        // JOBOBJECT_BASIC_PROCESS_ID_LIST with room for MAX ids.
        #[repr(C)]
        struct IdList {
            assigned: u32,
            listed: u32,
            ids: [usize; MAX],
        }
        let mut list = Box::new(IdList {
            assigned: 0,
            listed: 0,
            ids: [0; MAX],
        });
        // SAFETY: the buffer has the documented layout and its true size.
        let ok = unsafe {
            QueryInformationJobObject(
                self.0,
                JobObjectBasicProcessIdList,
                std::ptr::from_mut(&mut *list).cast(),
                std::mem::size_of::<IdList>() as u32,
                std::ptr::null_mut(),
            ) != 0
        };
        if !ok {
            return None;
        }
        let mut total = 0u64;
        for &pid in &list.ids[..(list.listed as usize).min(MAX)] {
            // SAFETY: plain Win32 calls; each handle is checked and closed once.
            unsafe {
                let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid as u32);
                if process.is_null() {
                    // Ended since the list was read.
                    continue;
                }
                let mut counters = PROCESS_MEMORY_COUNTERS {
                    cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
                    ..Default::default()
                };
                if K32GetProcessMemoryInfo(process, &mut counters, counters.cb) != 0 {
                    total += counters.WorkingSetSize as u64;
                }
                CloseHandle(process);
            }
        }
        Some(total)
    }
}

#[cfg(windows)]
impl Drop for RunJob {
    fn drop(&mut self) {
        // SAFETY: the handle is owned and closed once.
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

/// Record a child started with [`command`] (its process group on Unix, its job
/// on Windows), so it is ended if Spectra's process ends without stopping it.
pub fn guard(child: &Child) {
    #[cfg(unix)]
    watchdog::tell(&format!("+{}", child.id()));
    #[cfg(windows)]
    job::guard(child);
    #[cfg(not(any(unix, windows)))]
    let _ = child;
}

/// The group's leader was reaped: its id may be reused, so it is no longer guarded.
pub fn reaped(pid: u32) {
    #[cfg(unix)]
    watchdog::tell(&format!("-{pid}"));
    #[cfg(not(unix))]
    let _ = pid;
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

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn a_run_job_reports_its_current_memory_and_processes() {
        let mut child = command(std::path::Path::new(r"C:\Windows\System32\PING.EXE"))
            .args(["-n", "30", "127.0.0.1"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let job = RunJob::assign(&child).expect("run job");
        let sample = job.sample().expect("sample");
        let _ = child.kill();
        let _ = child.wait();
        assert!(sample.processes >= 1, "{}", sample.processes);
        // A working set, not zero and not an implausible peak sum.
        assert!(sample.memory_bytes > 0);
        assert!(sample.memory_bytes < 1 << 30, "{}", sample.memory_bytes);
    }

    #[test]
    fn closing_the_job_ends_its_processes() {
        let job = job::kill_on_close().expect("job object");
        let mut child = command(std::path::Path::new(r"C:\Windows\System32\PING.EXE"))
            .args(["-n", "30", "127.0.0.1"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        assert!(job::assign(job, &child));
        assert!(child.try_wait().unwrap().is_none());
        // SAFETY: the handle came from kill_on_close and is closed once.
        unsafe { windows_sys::Win32::Foundation::CloseHandle(job) };
        let deadline = Instant::now() + Duration::from_secs(10);
        while child.try_wait().unwrap().is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        let ended = child.try_wait().unwrap().is_some();
        if !ended {
            let _ = child.kill();
        }
        assert!(ended, "closing the job ended the process");
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn watchdog_ends_listed_groups_when_its_input_closes() {
        let mut dog = watchdog::Watchdog::start().unwrap();
        let start = || {
            command(std::path::Path::new("/bin/sleep"))
                .arg("30")
                .spawn()
                .unwrap()
        };
        let (mut kept, mut released) = (start(), start());
        assert!(dog.tell(&format!("+{}", kept.id())));
        assert!(dog.tell(&format!("+{}", released.id())));
        assert!(dog.tell(&format!("-{}", released.id())));
        assert!(dog.tell("+not-a-number"));
        dog.input = None; // As when Spectra's process ends.
        assert!(dog.process.wait().unwrap().success());
        let deadline = Instant::now() + Duration::from_secs(5);
        while kept.try_wait().unwrap().is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        use std::os::unix::process::ExitStatusExt;
        assert_eq!(kept.try_wait().unwrap().and_then(|s| s.signal()), Some(9));
        assert!(
            released.try_wait().unwrap().is_none(),
            "a released group is left alone"
        );
        kill_tree(&mut released);
        let _ = released.wait();
    }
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
