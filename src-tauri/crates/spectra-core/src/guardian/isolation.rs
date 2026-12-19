//! Offline Linux execution. No home, worktree mount, host sockets or inherited environment.
use std::{path::Path, process::Command};

pub fn offline(exe: &Path) -> Result<Command, String> {
    #[cfg(target_os = "linux")]
    {
        let bin = exe.canonicalize().map_err(|_| "Executable missing")?;
        if !bin.starts_with("/usr/bin") || !bin.is_file() {
            return Err("Offline mode requires a system binary under /usr/bin".into());
        }
        let mut c = crate_command();
        c.env_clear()
            .current_dir("/")
            .args([
                "--cpu=120:120",
                "--as=2147483648:2147483648",
                "--nofile=128:128",
                "--nproc=256:256",
                "--fsize=16777216:16777216",
                "--",
                "/usr/bin/bwrap",
                "--unshare-all",
                "--die-with-parent",
                "--clearenv",
                "--setenv",
                "PATH",
                "/usr/bin",
                "--setenv",
                "HOME",
                "/tmp",
                "--ro-bind",
                "/usr/bin",
                "/usr/bin",
                "--ro-bind",
                "/usr/lib",
                "/usr/lib",
                "--ro-bind-try",
                "/usr/lib64",
                "/usr/lib64",
                "--symlink",
                "usr/bin",
                "/bin",
                "--symlink",
                "usr/lib",
                "/lib",
                "--symlink",
                "usr/lib64",
                "/lib64",
                "--dev",
                "/dev",
                "--proc",
                "/proc",
                "--size",
                "16777216",
                "--tmpfs",
                "/tmp",
                "--dir",
                "/work",
                "--chdir",
                "/work",
                "--remount-ro",
                "/",
                "--",
            ])
            .arg(bin);
        Ok(c)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = exe;
        Err("Verified offline containment unavailable on this OS".into())
    }
}
#[cfg(target_os = "linux")]
fn crate_command() -> Command {
    use std::os::unix::process::CommandExt;
    let mut c = Command::new("/usr/bin/prlimit");
    c.process_group(0);
    c
}
