//! An operating-system lock on a `*.lock` file, held while one process reads,
//! merges and rewrites a saved file. The system releases it when the holder
//! closes the file or exits, even after a crash, so a lock is never judged
//! stale and removed (which two processes could otherwise both do, one
//! removing the other's new lock). The lock file itself stays, empty.
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

/// How long to wait for another Spectra process to finish its write.
const LOCK_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Eq)]
pub enum LockError {
    /// Another process held the lock for longer than the wait.
    Busy,
    /// The lock file could not be opened or locked.
    Failed,
}

pub struct FileLock {
    _held: fs::File,
}

impl FileLock {
    pub fn acquire(path: &Path) -> Result<Self, LockError> {
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
        }
        let file = options.open(path).map_err(|_| LockError::Failed)?;
        let start = Instant::now();
        loop {
            match try_lock(&file) {
                Ok(true) => return Ok(Self { _held: file }),
                Ok(false) if start.elapsed() < LOCK_WAIT => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                Ok(false) => return Err(LockError::Busy),
                Err(_) => return Err(LockError::Failed),
            }
        }
    }
}

/// Take an exclusive lock on the whole file without waiting: false while another holds it.
#[cfg(unix)]
fn try_lock(file: &fs::File) -> std::io::Result<bool> {
    use std::os::unix::io::AsRawFd;
    // SAFETY: `flock` only reads the descriptor, which `file` keeps open for the call.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
        return Ok(true);
    }
    let e = std::io::Error::last_os_error();
    if e.raw_os_error() == Some(libc::EWOULDBLOCK) {
        Ok(false)
    } else {
        Err(e)
    }
}

/// Take an exclusive lock on the whole file without waiting: false while another holds it.
#[cfg(windows)]
fn try_lock(file: &fs::File) -> std::io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::ERROR_LOCK_VIOLATION;
    use windows_sys::Win32::Storage::FileSystem::{
        LockFileEx, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY,
    };
    use windows_sys::Win32::System::IO::OVERLAPPED;
    // SAFETY: an all-zero OVERLAPPED is valid (offset 0, no event), and the
    // handle stays open for the call; the lock covers the whole file.
    let ok = unsafe {
        let mut overlapped: OVERLAPPED = std::mem::zeroed();
        LockFileEx(
            file.as_raw_handle(),
            LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
            0,
            u32::MAX,
            u32::MAX,
            &mut overlapped,
        )
    };
    if ok != 0 {
        return Ok(true);
    }
    let e = std::io::Error::last_os_error();
    if e.raw_os_error() == Some(ERROR_LOCK_VIOLATION as i32) {
        Ok(false)
    } else {
        Err(e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_holder_waits_and_the_lock_is_released_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.json.lock");
        let first = FileLock::acquire(&path).unwrap();
        // flock and LockFileEx are per open file, so a second open in the same
        // process stands in for another process.
        let started = Instant::now();
        let (tx, rx) = std::sync::mpsc::channel();
        let p = path.clone();
        std::thread::spawn(move || tx.send(FileLock::acquire(&p).map(|_| started.elapsed())));
        std::thread::sleep(Duration::from_millis(200));
        drop(first);
        let waited = rx.recv().unwrap().unwrap();
        assert!(waited >= Duration::from_millis(150));
    }
}
