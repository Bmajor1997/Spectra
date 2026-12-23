//! Debugging through Debug Adapter Protocol adapters already on this computer:
//!
//! - **Python**: `python -m debugpy.adapter` from the Python on PATH, for a
//!   `.py` file of the repository.
//! - **GDB** (14 or later, `gdb -i dap`) and **LLDB** (`lldb-dap`), for a native
//!   executable built inside the repository (C, C++, Rust and other compiled
//!   languages). Breakpoints are set in its source files.
//! - **Delve** (`dlv dap`), for a Go main package of the repository: Delve
//!   builds it into a scratch folder and dials in to a port Spectra listens on
//!   (127.0.0.1 only).
//! - **js-debug** (`dapDebugServer.js`, run by the Node.js on PATH), for a
//!   JavaScript file. js-debug listens on 127.0.0.1 and runs the program in a
//!   second session, which Spectra opens itself (`startDebugging`, once).
//!
//! Spectra installs nothing and is not a debugger itself: it starts the
//! adapter once Guardian's native dialog approves running the chosen program,
//! and relays a subset of the protocol between the adapter and the editor:
//!
//! - The launch configuration is built here: the program is inside the
//!   repository, the working directory is the repository root, output goes
//!   to the debug console, and no arguments, environment, interpreter or
//!   debugger commands come from the web view.
//! - The native debuggers read no init files or scripts: GDB runs with `-nx`,
//!   with auto-loaded scripts and debuginfod downloads off; lldb-dap runs from
//!   an empty home folder, so no `.lldbinit` is read (the program still gets
//!   the real `HOME`).
//! - Only stepping and inspection requests reach the adapter. Expressions are
//!   not evaluated (no `evaluate`, `setVariable`, or breakpoint conditions and
//!   log messages), so the web view cannot run code through the debugger.
//! - Requests the adapter sends back (`runInTerminal`, `startDebugging`) are
//!   refused here, apart from js-debug's first `startDebugging`.
//! - Source paths are repository-relative in the web view. Breakpoint paths are
//!   confined to the repository; frames outside it (the standard library,
//!   installed packages) keep their name and lose their path.
//!
//! The program runs unsandboxed with the user's privileges, as it would from a
//! terminal; the approval dialog says so.

use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    path::{Component, Path, PathBuf},
    process::{Child, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};

use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::lsp::{read_frame, write_frame};

/// Requests the editor may send.
const CLIENT_COMMANDS: &[&str] = &[
    "initialize",
    "launch",
    "setBreakpoints",
    "setExceptionBreakpoints",
    "configurationDone",
    "threads",
    "stackTrace",
    "scopes",
    "variables",
    "continue",
    "next",
    "stepIn",
    "stepOut",
    "pause",
    "disconnect",
    "terminate",
];
/// Events relayed to the editor; debugpy's own events are dropped.
const EVENTS: &[&str] = &[
    "initialized",
    "stopped",
    "continued",
    "exited",
    "terminated",
    "output",
    "thread",
    "breakpoint",
];
/// Which adapter debugs a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Python,
    Gdb,
    Lldb,
    /// Go, through Delve (`dlv dap`).
    Delve,
    /// JavaScript under Node.js, through js-debug's DAP server.
    Node,
}

impl Kind {
    fn exception_filters(self) -> &'static [&'static str] {
        match self {
            Kind::Python => &["raised", "uncaught", "userUnhandled"],
            Kind::Gdb => &["throw", "rethrow", "catch"],
            Kind::Lldb => &["cpp_throw", "cpp_catch"],
            Kind::Delve => &[],
            Kind::Node => &["all", "uncaught"],
        }
    }
    fn name(self) -> &'static str {
        match self {
            Kind::Python => "debugpy",
            Kind::Gdb => "GDB",
            Kind::Lldb => "LLDB",
            Kind::Delve => "Delve",
            Kind::Node => "js-debug",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebuggerInfo {
    /// A Python interpreter was found on PATH (looked up only; nothing is executed).
    python: Option<String>,
    /// GDB on PATH (its version is checked only when a session starts).
    gdb: Option<String>,
    /// lldb-dap on PATH or in Xcode's tools.
    lldb: Option<String>,
    /// Delve (`dlv`) on PATH or in Go's default install folder.
    delve: Option<String>,
    /// js-debug's DAP server script, with Node.js on PATH.
    node: Option<String>,
}

/// Where requests to the adapter are written: its stdin, or a socket. For
/// js-debug it is switched to the program's own session once that exists.
type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

struct Session {
    kind: Kind,
    /// A scratch folder removed with the session: lldb-dap's and js-debug's
    /// empty home and working folder, Delve's build output.
    _scratch: Option<tempfile::TempDir>,
    /// Delve's build output path; js-debug's Node.js.
    extra: Option<PathBuf>,
    repo_id: String,
    /// The repository root as registered (sent to the adapter).
    root: PathBuf,
    /// The program's absolute path.
    program: PathBuf,
    writer: Writer,
    /// GDB's launch, held until the editor's configuration is done.
    held: Arc<Mutex<Option<Value>>>,
    child: Arc<Mutex<Child>>,
    /// The program's process id, from the adapter's `process` event. debugpy starts the
    /// program in a process of its own, outside the adapter's process tree.
    debuggee: Arc<Mutex<Option<u32>>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        // Ask the adapter to end the program, give it a moment, then make sure.
        if let Ok(mut w) = self.writer.lock() {
            let _ = write_frame(
                &mut *w,
                &json!({"seq": 0, "type": "request", "command": "disconnect", "arguments": {"terminateDebuggee": true}}),
            );
        }
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        let until = std::time::Instant::now() + std::time::Duration::from_millis(1500);
        while matches!(child.try_wait(), Ok(None)) && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        crate::proc::kill_tree(&mut child);
        let _ = child.wait();
        crate::proc::reaped(child.id());
        if let Some(pid) = *self.debuggee.lock().unwrap_or_else(|e| e.into_inner()) {
            kill_pid(pid);
        }
    }
}

/// End a program debugpy started (and what it started), if it is still running.
fn kill_pid(pid: u32) {
    #[cfg(unix)]
    let _ = std::process::Command::new("/bin/kill")
        .args(["-KILL", &pid.to_string()])
        .stderr(Stdio::null())
        .status();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new(r"C:\Windows\System32\taskkill.exe")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(any(unix, windows)))]
    let _ = pid;
}

#[derive(Default)]
pub struct Sessions {
    next: AtomicU64,
    map: Mutex<HashMap<u64, Session>>,
}

/// On Windows only real executables are started (no `.cmd` shims, which would go through cmd.exe).
fn python() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["python"]
    } else {
        &["python3", "python"]
    };
    names.iter().find_map(|n| {
        crate::agents::locate(n).filter(|p| {
            !cfg!(windows) || p.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        })
    })
}

fn executable(name: &str) -> Option<PathBuf> {
    crate::agents::locate(name)
        .filter(|p| !cfg!(windows) || p.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")))
}

fn gdb() -> Option<PathBuf> {
    executable("gdb")
}

/// lldb-dap (older releases: lldb-vscode), unversioned or versioned as Linux
/// distributions install it, or Xcode's on macOS.
fn lldb_dap() -> Option<PathBuf> {
    let versioned = (14..=24).rev().map(|v| format!("lldb-dap-{v}"));
    std::iter::once("lldb-dap".to_owned())
        .chain(versioned)
        .chain(std::iter::once("lldb-vscode".to_owned()))
        .find_map(|n| executable(&n))
        .or_else(|| {
            cfg!(target_os = "macos")
                .then(|| {
                    [
                        "/Applications/Xcode.app/Contents/Developer/usr/bin/lldb-dap",
                        "/Library/Developer/CommandLineTools/usr/bin/lldb-dap",
                    ]
                    .into_iter()
                    .map(PathBuf::from)
                    .find(|p| p.is_file())
                })
                .flatten()
        })
}

/// The user's home folder.
fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

/// Delve on PATH, or where `go install` puts it by default (`GOPATH/bin`, `~/go/bin`).
fn dlv() -> Option<PathBuf> {
    let file = if cfg!(windows) { "dlv.exe" } else { "dlv" };
    executable("dlv").or_else(|| {
        std::env::var_os("GOPATH")
            .map(PathBuf::from)
            .into_iter()
            .chain(home().map(|h| h.join("go")))
            .map(|g| g.join("bin").join(file))
            .find(|p| p.is_file())
    })
}

/// js-debug's DAP server (`dapDebugServer.js` from the `js-debug-dap` release),
/// unpacked into the user's local data folder, or installed by Mason; and the
/// Node.js on PATH that runs it.
fn js_debug() -> Option<(PathBuf, PathBuf)> {
    let node = executable("node")?;
    let data = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        home().map(|h| h.join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| home().map(|h| h.join(".local/share")))
    }?;
    let mason = if cfg!(windows) { "nvim-data" } else { "nvim" };
    let script = [
        data.join("js-debug"),
        data.join(mason)
            .join("mason/packages/js-debug-adapter/js-debug"),
    ]
    .into_iter()
    .map(|d| d.join("src").join("dapDebugServer.js"))
    .find(|p| p.is_file())?;
    Some((node, script))
}

pub fn available() -> DebuggerInfo {
    let show = |p: Option<PathBuf>| p.map(|p| p.display().to_string());
    DebuggerInfo {
        python: show(python()),
        gdb: show(gdb()),
        lldb: show(lldb_dap()),
        delve: show(dlv()),
        node: show(js_debug().map(|(_, s)| s)),
    }
}

/// Folders skipped when looking for Go programs.
const GO_SKIP: &[&str] = &["vendor", "testdata", "node_modules"];

/// Whether a folder holds a Go `main` package (a non-test `.go` file that
/// declares `package main`).
fn go_main_package(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    entries.flatten().take(500).any(|e| {
        let name = e.file_name().to_string_lossy().into_owned();
        name.ends_with(".go")
            && !name.ends_with("_test.go")
            && e.file_type().is_ok_and(|t| t.is_file())
            && std::fs::File::open(e.path()).is_ok_and(|f| {
                BufReader::new(f.take(64 * 1024))
                    .lines()
                    .map_while(Result::ok)
                    .map(|l| l.trim().to_owned())
                    .find(|l| l.starts_with("package "))
                    .is_some_and(|l| l.split_whitespace().nth(1) == Some("main"))
            })
    })
}

/// Go `main` packages in the repository (repository-relative folders, `.` for
/// the root), four levels deep at most, for Delve to build and run.
pub fn go_programs(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = 0usize;
    let mut queue = std::collections::VecDeque::from([(root.to_path_buf(), String::new(), 0usize)]);
    while let Some((dir, rel, depth)) = queue.pop_front() {
        if out.len() >= MAX_PROGRAMS || seen > 2000 {
            break;
        }
        if go_main_package(&dir) {
            out.push(if rel.is_empty() {
                ".".to_owned()
            } else {
                rel.clone()
            });
        }
        if depth >= 4 {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut subs: Vec<(PathBuf, String)> = entries
            .flatten()
            .inspect(|_| seen += 1)
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| (e.path(), e.file_name().to_string_lossy().into_owned()))
            .filter(|(_, n)| {
                !n.starts_with('.') && !n.starts_with('_') && !GO_SKIP.contains(&n.as_str())
            })
            .collect();
        subs.sort();
        for (p, n) in subs {
            let r = if rel.is_empty() {
                n
            } else {
                format!("{rel}/{n}")
            };
            queue.push_back((p, r, depth + 1));
        }
    }
    out
}

/// Whether the file starts like a native executable: ELF, PE (`MZ`) or Mach-O
/// (thin, or universal on macOS); on Unix it must also be executable.
fn native_executable(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 4];
    let read = std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head));
    if read.is_err() {
        return false;
    }
    let magic = head == *b"\x7fELF"
        || head[..2] == *b"MZ"
        || matches!(head, [0xcf, 0xfa, 0xed, 0xfe] | [0xce, 0xfa, 0xed, 0xfe])
        || (cfg!(target_os = "macos") && head == [0xca, 0xfe, 0xba, 0xbe]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        magic
            && std::fs::metadata(path)
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        magic
            && path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
    }
}

/// Folders where builds usually put executables, searched two levels deep.
const BUILD_DIRS: &[&str] = &[
    "target/debug",
    "target/release",
    "build",
    "out",
    "bin",
    "cmake-build-debug",
    "cmake-build-release",
    "Debug",
    "Release",
    "x64/Debug",
    "zig-out/bin",
];
/// Build-system internals that hold no program to run.
const SKIP_DIRS: &[&str] = &["deps", "incremental", ".fingerprint", "CMakeFiles", "obj"];
const LIBRARIES: &[&str] = &["so", "dylib", "dll", "o", "a", "rlib", "d", "lib", "pdb"];
/// Most programs listed.
pub const MAX_PROGRAMS: usize = 50;

/// Native executables built inside the repository, repository-relative.
/// Symbolic links are not followed.
pub fn programs(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut looked = 0;
    let mut visit = |dir: &Path, depth: u8, out: &mut Vec<String>| {
        fn walk(root: &Path, dir: &Path, depth: u8, out: &mut Vec<String>, looked: &mut usize) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return;
            };
            let mut entries: Vec<_> = entries.flatten().collect();
            entries.sort_by_key(|e| e.file_name());
            for e in entries {
                if out.len() >= MAX_PROGRAMS || *looked >= 2000 {
                    return;
                }
                *looked += 1;
                let Ok(t) = e.file_type() else { continue };
                let path = e.path();
                let name = e.file_name().to_string_lossy().into_owned();
                if t.is_dir()
                    && depth > 0
                    && !SKIP_DIRS.contains(&name.as_str())
                    && !name.starts_with('.')
                {
                    walk(root, &path, depth - 1, out, looked);
                } else if t.is_file()
                    && !path
                        .extension()
                        .and_then(|x| x.to_str())
                        .is_some_and(|x| LIBRARIES.contains(&x) || x.starts_with("so"))
                    && !name.contains(".so.")
                    && native_executable(&path)
                {
                    if let Some(rel) = relative(root, &path.to_string_lossy()) {
                        if !out.contains(&rel) {
                            out.push(rel);
                        }
                    }
                }
            }
        }
        walk(root, dir, depth, out, &mut looked);
    };
    visit(root, 0, &mut out);
    // Build folders at the root, then in each top-level project folder
    // (a workspace such as `src-tauri/target/debug`).
    let mut bases = vec![root.to_path_buf()];
    if let Ok(entries) = std::fs::read_dir(root) {
        let mut subs: Vec<PathBuf> = entries
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .filter(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                !n.starts_with('.')
                    && n != "node_modules"
                    && !BUILD_DIRS
                        .iter()
                        .any(|b| b.split('/').next() == Some(n.as_str()))
            })
            .map(|e| e.path())
            .collect();
        subs.sort();
        bases.extend(subs);
    }
    for base in bases {
        for d in BUILD_DIRS {
            let dir = d.split('/').fold(base.clone(), |p, c| p.join(c));
            if std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
                visit(&dir, 2, &mut out);
            }
        }
    }
    out
}

/// A repository-relative path as plain components (no `..`, roots, drives or separators other than `/`).
fn components(rel: &str) -> Option<Vec<&str>> {
    let parts: Vec<&str> = rel.split('/').collect();
    let plain = parts.iter().all(|p| {
        !p.is_empty()
            && !p.contains(['\\', ':', '\0'])
            && matches!(Path::new(p).components().next(), Some(Component::Normal(_)))
            && Path::new(p).components().count() == 1
    });
    plain.then_some(parts)
}

/// The absolute path of a file inside the repository, or an error when it is not one.
fn confine(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let parts = components(rel).ok_or("Invalid path")?;
    let path = parts.iter().fold(root.to_path_buf(), |p, c| p.join(c));
    let real = path.canonicalize().map_err(|_| "File not found")?;
    let real_root = root.canonicalize().map_err(|_| "Repository not found")?;
    if !real.starts_with(&real_root) || !real.is_file() {
        return Err("File is outside this repository".into());
    }
    Ok(path)
}

/// The absolute path of a Go package folder inside the repository (`.` is the root).
fn confine_dir(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let path = if rel == "." {
        root.to_path_buf()
    } else {
        let parts = components(rel).ok_or("Invalid path")?;
        parts.iter().fold(root.to_path_buf(), |p, c| p.join(c))
    };
    let real = path.canonicalize().map_err(|_| "Folder not found")?;
    let real_root = root.canonicalize().map_err(|_| "Repository not found")?;
    if !real.starts_with(&real_root) || !real.is_dir() {
        return Err("Folder is outside this repository".into());
    }
    Ok(path)
}

/// A path the adapter reported, relative to the repository with `/` separators; None outside it.
fn relative(root: &Path, path: &str) -> Option<String> {
    let p = Path::new(path);
    let inside = |r: &Path| -> Option<String> {
        let rest = p.strip_prefix(r).ok()?;
        let parts: Option<Vec<&str>> = rest
            .components()
            .map(|c| match c {
                Component::Normal(s) => s.to_str(),
                _ => None,
            })
            .collect();
        parts.filter(|v| !v.is_empty()).map(|v| v.join("/"))
    };
    inside(root)
        .or_else(|| inside(&root.canonicalize().ok()?))
        .or_else(|| {
            if !cfg!(windows) {
                return None;
            }
            windows_relative(root.to_str()?, path)
        })
}

/// One Windows path in the form Windows itself would resolve it to: `\\` separators, no `.`
/// segments and no verbatim `\\?\` prefix. Canonical roots are verbatim, and inside a verbatim
/// path `/` is not a separator, so `\\?\C:\r/src/a.c` would otherwise never be under `\\?\C:\r`.
fn plain_windows(path: &str) -> String {
    let path = path.replace('/', "\\");
    let path = match path.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned(),
    };
    let (lead, rest) = path.split_at(if path.starts_with(r"\\") { 2 } else { 0 });
    let parts: Vec<&str> = rest
        .split('\\')
        .filter(|p| !p.is_empty() && *p != ".")
        .collect();
    format!("{lead}{}", parts.join("\\"))
}

/// `path` under `root` compared as Windows does: any case (ASCII), either separator, with or
/// without the verbatim prefix. None outside the root or through a `..` segment.
fn windows_relative(root: &str, path: &str) -> Option<String> {
    let (r, s) = (plain_windows(root), plain_windows(path));
    let head = s.get(..r.len())?;
    if r.is_empty() || !head.eq_ignore_ascii_case(&r) {
        return None;
    }
    let rest = s[r.len()..].strip_prefix('\\')?;
    Some(rest.replace('\\', "/")).filter(|x| components(x).is_some())
}

/// Rewrite every `path` the adapter reports: repository-relative inside it, removed outside it.
fn incoming(root: &Path, v: &mut Value) {
    match v {
        Value::Array(a) => a.iter_mut().for_each(|x| incoming(root, x)),
        Value::Object(o) => {
            for (k, x) in o.iter_mut() {
                if k == "path" {
                    if let Value::String(s) = x {
                        *x = relative(root, s).map_or(Value::Null, Value::String);
                        continue;
                    }
                }
                incoming(root, x);
            }
            // js-debug names a source by its absolute path: keep the file name.
            if o.contains_key("path") {
                if let Some(Value::String(n)) = o.get_mut("name") {
                    if Path::new(n.as_str()).is_absolute() {
                        if let Some(f) = Path::new(n.as_str()).file_name() {
                            *n = f.to_string_lossy().into_owned();
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

fn args(msg: &mut Value) -> Result<&mut Map<String, Value>, String> {
    let m = msg.as_object_mut().ok_or("Invalid message")?;
    let a = m
        .entry("arguments")
        .or_insert_with(|| Value::Object(Map::new()));
    a.as_object_mut().ok_or_else(|| "Invalid arguments".into())
}

#[cfg(test)]
fn prepare(root: &Path, program: &Path, msg: Value) -> Result<Value, String> {
    prepare_for(Kind::Python, root, program, None, msg)
}

/// Check one request from the editor and rewrite it for the adapter.
fn prepare_for(
    kind: Kind,
    root: &Path,
    program: &Path,
    extra: Option<&Path>,
    mut msg: Value,
) -> Result<Value, String> {
    if msg.get("type").and_then(Value::as_str) != Some("request") {
        return Err("Only requests can be sent".into());
    }
    let command = msg
        .get("command")
        .and_then(Value::as_str)
        .ok_or("Missing command")?
        .to_owned();
    if !CLIENT_COMMANDS.contains(&command.as_str()) {
        return Err(format!("{command} is not allowed"));
    }
    match command.as_str() {
        "initialize" => {
            let a = args(&mut msg)?;
            a.insert(
                "adapterID".into(),
                json!(match kind {
                    Kind::Python => "python",
                    Kind::Gdb => "gdb",
                    Kind::Lldb => "lldb-dap",
                    Kind::Delve => "go",
                    Kind::Node => "pwa-node",
                }),
            );
            a.insert("clientID".into(), json!("spectra"));
            a.insert("pathFormat".into(), json!("path"));
            a.insert("supportsRunInTerminalRequest".into(), json!(false));
            // js-debug runs the program in a session of its own, which it asks
            // for with `startDebugging`; Spectra opens it (and only that one).
            a.insert(
                "supportsStartDebuggingRequest".into(),
                json!(kind == Kind::Node),
            );
        }
        "launch" => {
            // Decided here, not by the web view.
            *args(&mut msg)? = launch_for(kind, root, program, extra);
        }
        "setBreakpoints" => {
            let a = args(&mut msg)?;
            let rel = a
                .get("source")
                .and_then(|x| x.get("path"))
                .and_then(Value::as_str)
                .ok_or("Missing source path")?;
            let path = confine(root, rel)?;
            // GDB cannot resolve an absolute path with spaces in it; it matches a
            // relative one against the end of each compiled file's full name,
            // which also covers builds run from a subfolder.
            let given = match kind {
                Kind::Gdb => rel.to_owned(),
                _ => path.to_string_lossy().into_owned(),
            };
            a.insert(
                "source".into(),
                json!({ "path": given, "name": path.file_name().map(|n| n.to_string_lossy()) }),
            );
            // Conditions and log messages are expressions: they are not sent.
            let lines: Vec<u64> = a
                .get("breakpoints")
                .and_then(Value::as_array)
                .map(|b| {
                    b.iter()
                        .filter_map(|x| x.get("line").and_then(Value::as_u64))
                        .collect()
                })
                .unwrap_or_default();
            a.insert(
                "breakpoints".into(),
                lines.iter().map(|l| json!({ "line": l })).collect(),
            );
            a.remove("lines");
        }
        "setExceptionBreakpoints" => {
            let a = args(&mut msg)?;
            let filters: Vec<Value> = a
                .get("filters")
                .and_then(Value::as_array)
                .map(|f| {
                    f.iter()
                        .filter(|x| {
                            x.as_str()
                                .is_some_and(|s| kind.exception_filters().contains(&s))
                        })
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            *a = Map::new();
            a.insert("filters".into(), Value::Array(filters));
        }
        _ => {}
    }
    Ok(msg)
}

/// The variables that name the user's home folder: lldb-dap runs with an
/// empty one, the program gets the real one.
const HOME_VARS: &[&str] = &["HOME", "USERPROFILE"];

fn launch_for(kind: Kind, root: &Path, program: &Path, extra: Option<&Path>) -> Map<String, Value> {
    let v = match kind {
        // Delve builds the package (`go build`) into Spectra's scratch folder,
        // not the repository, and relays the program's output.
        Kind::Delve => json!({
            "name": "Spectra",
            "type": "go",
            "request": "launch",
            "mode": "debug",
            "program": program.to_string_lossy(),
            "cwd": root.to_string_lossy(),
            "output": extra.map(|p| p.to_string_lossy().into_owned()),
            "args": [],
            "buildFlags": "",
            "stopOnEntry": false,
            "outputMode": "remote",
        }),
        Kind::Node => json!({
            "name": "Spectra",
            "type": "pwa-node",
            "request": "launch",
            "program": program.to_string_lossy(),
            "cwd": root.to_string_lossy(),
            "args": [],
            "runtimeExecutable": extra.map(|p| p.to_string_lossy().into_owned()),
            "runtimeArgs": [],
            "console": "internalConsole",
            "outputCapture": "std",
            "autoAttachChildProcesses": false,
            "skipFiles": ["<node_internals>/**"],
            "stopOnEntry": false,
        }),
        Kind::Gdb => json!({
            "name": "Spectra",
            "type": "gdb",
            "request": "launch",
            // GDB 15 cannot launch a program whose absolute path has a space:
            // it starts in the repository root, so the relative path is given
            // (with `./`, so PATH is never searched). `start` refuses a
            // relative path with a space.
            "program": relative(root, &program.to_string_lossy())
                .map_or_else(|| program.to_string_lossy().into_owned(), |r| format!("./{r}")),
            "cwd": root.to_string_lossy(),
            "args": [],
            "stopAtBeginningOfMainSubprogram": false,
        }),
        Kind::Lldb => json!({
            "name": "Spectra",
            "type": "lldb-dap",
            "request": "launch",
            "program": program.to_string_lossy(),
            "cwd": root.to_string_lossy(),
            "args": [],
            "env": HOME_VARS
                .iter()
                .filter_map(|k| Some(format!("{k}={}", std::env::var(k).ok()?)))
                .collect::<Vec<_>>(),
            "stopOnEntry": false,
            "runInTerminal": false,
        }),
        Kind::Python => json!({
            "name": "Spectra",
            "type": "python",
            "request": "launch",
            "program": program.to_string_lossy(),
            "cwd": root.to_string_lossy(),
            "args": [],
            "console": "internalConsole",
            "redirectOutput": true,
            "justMyCode": true,
            "stopOnEntry": false,
            "subProcess": false,
        }),
    };
    match v {
        Value::Object(m) => m,
        _ => Map::new(),
    }
}

/// What to do with one message from the adapter.
enum Route {
    /// Answer the adapter (a request it sent).
    Reply(Value),
    /// Relay to the editor.
    Editor(Value),
    Drop,
}

fn route(root: &Path, mut msg: Value) -> Route {
    match msg.get("type").and_then(Value::as_str) {
        Some("request") => Route::Reply(json!({
            "seq": 0,
            "type": "response",
            "request_seq": msg.get("seq").cloned().unwrap_or(Value::Null),
            "command": msg.get("command").cloned().unwrap_or(Value::Null),
            "success": false,
            "message": "Not supported by Spectra",
        })),
        Some("response") => {
            // Delve and js-debug put the reason for a failure in the body.
            if msg.get("success") == Some(&Value::Bool(false)) {
                if let Some(detail) = msg
                    .pointer("/body/error/format")
                    .and_then(Value::as_str)
                    .filter(|f| !f.contains('{'))
                    .map(str::to_owned)
                {
                    msg["message"] = json!(detail);
                }
            }
            incoming(root, &mut msg);
            Route::Editor(msg)
        }
        Some("event")
            if msg
                .get("event")
                .and_then(Value::as_str)
                .is_some_and(|e| EVENTS.contains(&e))
                && msg.pointer("/body/category").and_then(Value::as_str) != Some("telemetry") =>
        {
            incoming(root, &mut msg);
            Route::Editor(msg)
        }
        _ => Route::Drop,
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Incoming {
    session: u64,
    message: Value,
}

/// Interpreter flags that keep the current directory off `sys.path` (`-P`, Python 3.11+;
/// otherwise isolated mode), chosen by which one can import debugpy.
fn flags_for(python: &Path, root: &Path) -> Option<&'static str> {
    ["-P", "-I"].into_iter().find(|flag| {
        crate::proc::command(python)
            .args([flag, "-c", "import debugpy"])
            .current_dir(root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    })
}

/// GDB with no init files, auto-loaded scripts or symbol downloads, speaking DAP.
const GDB_ARGS: &[&str] = &[
    "-nx",
    "-q",
    "-iex",
    "set auto-load gdb-scripts off",
    "-iex",
    "set auto-load python-scripts off",
    "-iex",
    "set auto-load local-gdbinit off",
    "-iex",
    "set debuginfod enabled off",
    "-i",
    "dap",
];

/// GDB's major version, from `gdb --version` ("GNU gdb (…) 15.1").
fn gdb_major(version: &str) -> Option<u32> {
    let first = version.lines().next()?;
    let v = first.rsplit(' ').next()?;
    v.split('.').next()?.parse().ok()
}

/// A started adapter and its connection.
struct Spawned {
    child: Child,
    scratch: Option<tempfile::TempDir>,
    extra: Option<PathBuf>,
    reader: Box<dyn Read + Send>,
    /// Answers the adapter's own requests.
    adapter: Writer,
    /// Carries the editor's requests (for js-debug, moved to the program's session later).
    editor: Writer,
    /// js-debug's port.
    port: u16,
    /// The end of the adapter's error output.
    stderr: Arc<Mutex<Vec<u8>>>,
}

/// Start the adapter for `kind` and connect to it.
fn spawn_adapter(kind: Kind, adapter: &Path, root: &Path) -> Result<Spawned, String> {
    let mut scratch = None;
    let mut extra = None;
    let mut cmd = crate::proc::command(adapter);
    // Delve dials in to this listener; it is closed once Delve is connected.
    let mut listener = None;
    match kind {
        Kind::Python => {
            let flag = flags_for(adapter, root).ok_or_else(|| {
                format!(
                    "debugpy is not installed for {}. Spectra does not install it (pip install debugpy).",
                    adapter.display()
                )
            })?;
            cmd.args([flag, "-m", "debugpy.adapter"]).current_dir(root);
        }
        Kind::Gdb => {
            let version = crate::proc::command(adapter)
                .args(["-nx", "--version"])
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
                .unwrap_or_default();
            match gdb_major(&version) {
                Some(v) if v >= 14 => {}
                _ => {
                    return Err(format!(
                    "GDB 14 or later is needed (it speaks the Debug Adapter Protocol); found {}.",
                    version.lines().next().unwrap_or("an unknown version")
                ))
                }
            }
            cmd.args(GDB_ARGS)
                .env_remove("DEBUGINFOD_URLS")
                .current_dir(root);
        }
        Kind::Lldb => {
            let home = tempfile::tempdir().map_err(|e| format!("No scratch folder: {e}"))?;
            for k in HOME_VARS {
                cmd.env(k, home.path());
            }
            cmd.current_dir(home.path());
            scratch = Some(home);
        }
        Kind::Delve => {
            let out = tempfile::tempdir().map_err(|e| format!("No scratch folder: {e}"))?;
            extra = Some(out.path().join(if cfg!(windows) {
                "spectra-debug.exe"
            } else {
                "spectra-debug"
            }));
            scratch = Some(out);
            let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
                .map_err(|e| format!("Could not listen for Delve: {e}"))?;
            let port = l.local_addr().map_err(|e| e.to_string())?.port();
            // go build runs in the repository (go.mod); no toolchain is downloaded.
            cmd.args(["dap", "--client-addr", &format!("127.0.0.1:{port}")])
                .env("GOTOOLCHAIN", "local")
                .current_dir(root);
            listener = Some(l);
        }
        Kind::Node => {
            let (_, script) = js_debug().ok_or("js-debug was not found")?;
            let dir = tempfile::tempdir().map_err(|e| format!("No scratch folder: {e}"))?;
            cmd.arg(script)
                .args(["0", "127.0.0.1"])
                .current_dir(dir.path());
            extra = Some(adapter.to_path_buf());
            scratch = Some(dir);
        }
    }
    let stdio = kind == Kind::Python || kind == Kind::Gdb || kind == Kind::Lldb;
    let mut child = cmd
        .stdin(if stdio { Stdio::piped() } else { Stdio::null() })
        .stdout(if stdio || kind == Kind::Node {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::piped())
        .spawn()
        .inspect(crate::proc::guard)
        .map_err(|e| format!("Could not start {}: {e}", kind.name()))?;
    let stderr = keep_tail(child.stderr.take().ok_or("No stderr")?);
    let connected = match connect(kind, &mut child, listener) {
        Ok(c) => c,
        Err(e) => {
            crate::proc::kill_tree(&mut child);
            let _ = child.wait();
            crate::proc::reaped(child.id());
            return Err(e);
        }
    };
    let clone = |s: &TcpStream| {
        s.try_clone()
            .map_err(|e| format!("Debugger connection failed: {e}"))
    };
    // `adapter` answers the adapter's own requests; `editor` carries the
    // editor's requests (for js-debug, moved to the program's session later).
    let (reader, writer, editor, port): (Box<dyn Read + Send>, Writer, Writer, u16) =
        match connected {
            Some((stream, port)) => {
                let reader = Box::new(clone(&stream)?);
                let writer: Writer = Arc::new(Mutex::new(Box::new(clone(&stream)?)));
                let editor: Writer = if kind == Kind::Node {
                    Arc::new(Mutex::new(Box::new(stream)))
                } else {
                    writer.clone()
                };
                (reader, writer, editor, port)
            }
            None => {
                let w: Writer =
                    Arc::new(Mutex::new(Box::new(child.stdin.take().ok_or("No stdin")?)));
                let r = Box::new(child.stdout.take().ok_or("No stdout")?);
                (r, w.clone(), w, 0)
            }
        };
    Ok(Spawned {
        child,
        stderr,
        scratch,
        extra,
        reader,
        adapter: writer,
        editor,
        port,
    })
}

pub fn start(
    app: &AppHandle,
    sessions: &Sessions,
    repo_id: &str,
    root: &Path,
    program: &str,
    kind: Kind,
) -> Result<u64, String> {
    let adapter = match kind {
        Kind::Python => python().ok_or("Python was not found on PATH.")?,
        Kind::Gdb => gdb().ok_or("GDB was not found on PATH. Spectra does not install it.")?,
        Kind::Lldb => lldb_dap().ok_or("lldb-dap was not found. Spectra does not install it.")?,
        Kind::Delve => dlv().ok_or("Delve (dlv) was not found. Spectra does not install it.")?,
        Kind::Node => js_debug()
            .map(|(node, _)| node)
            .ok_or("js-debug or Node.js was not found. Spectra does not install them.")?,
    };
    let path = match kind {
        Kind::Delve => confine_dir(root, program)?,
        _ => confine(root, program)?,
    };
    match kind {
        Kind::Python if !program.ends_with(".py") => {
            return Err("Only Python files can be debugged with debugpy".into())
        }
        Kind::Node if ![".js", ".mjs", ".cjs"].iter().any(|e| program.ends_with(e)) => {
            return Err("Only JavaScript files (.js, .mjs, .cjs) can be debugged with js-debug".into())
        }
        Kind::Delve if !go_main_package(&path) => {
            return Err(format!("{program} is not a Go main package"))
        }
        Kind::Gdb | Kind::Lldb if !native_executable(&path) => {
            return Err(format!(
            "{program} is not a native executable. Build it first, then choose the built program."
        ))
        }
        Kind::Gdb if program.contains(char::is_whitespace) => {
            return Err("GDB cannot start a program whose path contains a space. Use LLDB, or build it to a path without spaces.".into())
        }
        _ => {}
    }
    if sessions
        .map
        .lock()
        .map_err(|_| "Lock unavailable")?
        .values()
        .any(|s| s.repo_id == repo_id)
    {
        return Err(
            "A debug session is already running for this repository. Stop it first.".into(),
        );
    }
    let name = program.rsplit('/').next().unwrap_or(program);
    let (summary, action, adapter_line) = match kind {
        Kind::Python => (
            format!("Spectra is requesting permission to debug \u{201c}{name}\u{201d} using the local Python environment."),
            format!("Run {program} under debugpy and stop at your breakpoints"),
            "python -m debugpy.adapter".to_owned(),
        ),
        Kind::Gdb => (
            format!("Spectra is requesting permission to run the program \u{201c}{name}\u{201d} under GDB."),
            format!("Run {program} under GDB and stop at your breakpoints"),
            "gdb -nx -i dap (no init files, auto-loaded scripts or debuginfod)".to_owned(),
        ),
        Kind::Lldb => (
            format!("Spectra is requesting permission to run the program \u{201c}{name}\u{201d} under LLDB."),
            format!("Run {program} under LLDB and stop at your breakpoints"),
            "lldb-dap from an empty home folder (no .lldbinit)".to_owned(),
        ),
        Kind::Delve => (
            format!("Spectra is requesting permission to build and run the Go program \u{201c}{program}\u{201d} under Delve."),
            format!("Build {program} with go build, then run it under Delve and stop at your breakpoints"),
            "dlv dap, connecting to Spectra on this computer only (GOTOOLCHAIN=local: no toolchain downloads)".to_owned(),
        ),
        Kind::Node => (
            format!("Spectra is requesting permission to run \u{201c}{name}\u{201d} with Node.js under js-debug."),
            format!("Run {program} with Node.js and stop at your breakpoints"),
            "js-debug's DAP server on 127.0.0.1, from an empty folder".to_owned(),
        ),
    };
    let ask = crate::authorization::Ask {
        title: "Debugger authorization required".into(),
        summary,
        initiator: "You, from the editor".into(),
        action,
        why: "Debugging runs the program, and running repository code needs your approval.".into(),
        resources: vec![
            match kind {
                Kind::Python | Kind::Node => format!("{program} and the code it imports"),
                Kind::Delve => format!("The package {program}, its dependencies and any build steps go build runs (cgo)"),
                _ => format!("{program}, built from this repository, and the libraries it loads"),
            },
            "Anything the program itself reads, writes or connects to".into(),
        ],
        risk: crate::authorization::Risk::High,
        execution: "Outside the sandbox, as it would run from a terminal, in the repository root.".into(),
        privileges: "Your account's existing privileges. No elevation is requested.".into(),
        approve: "The program starts under the debugger; Stop ends it.".into(),
        deny: "Nothing runs.".into(),
        policy: "Guardian C1: running repository code needs explicit authorization. The debugger cannot evaluate expressions from Spectra.".into(),
        quote: None,
        session: None,
        technical: vec![
            (
                match kind {
                    Kind::Python | Kind::Node => "Interpreter",
                    _ => "Debugger",
                }
                .into(),
                adapter.display().to_string(),
            ),
            ("Adapter".into(), adapter_line),
            ("Program".into(), path.display().to_string()),
        ],
    };
    // Session approval covers exactly this program with this debugger.
    let argument = match kind {
        Kind::Python => program.to_owned(),
        _ => format!("{program} under {}", kind.name()),
    };
    crate::guardian::authorize_ask(app, root, "debugger", &argument, ask)?;
    let Spawned {
        child,
        stderr,
        scratch,
        extra,
        reader,
        adapter,
        editor,
        port,
    } = spawn_adapter(kind, &adapter, root)?;
    let sid = sessions.next.fetch_add(1, Ordering::Relaxed) + 1;
    let debuggee = Arc::new(Mutex::new(None));
    // Registered before the reader starts, so an adapter that exits at once is removed too.
    sessions.map.lock().map_err(|_| "Lock unavailable")?.insert(
        sid,
        Session {
            kind,
            _scratch: scratch,
            extra,
            repo_id: repo_id.to_owned(),
            root: root.to_path_buf(),
            program: path,
            writer: editor.clone(),
            held: Arc::default(),
            child: Arc::new(Mutex::new(child)),
            debuggee: debuggee.clone(),
        },
    );
    let app1 = app.clone();
    let link = Arc::new(Link {
        sink: Box::new(move |message| {
            let _ = app1.emit(
                "dap-message",
                Incoming {
                    session: sid,
                    message,
                },
            );
        }),
        root: root.to_path_buf(),
        debuggee,
        node: (kind == Kind::Node).then(|| NodeLink {
            port,
            editor,
            state: Mutex::new(NodeState::default()),
        }),
    });
    let app2 = app.clone();
    std::thread::spawn(move || {
        let answered = pump(&link, reader, &adapter, Side::Adapter);
        let ended = app2
            .state::<Sessions>()
            .map
            .lock()
            .ok()
            .and_then(|mut m| m.remove(&sid));
        // An adapter that stops before its first message failed to start: say why.
        let detail = match (&ended, answered) {
            (Some(e), false) => Some(early_exit(
                kind,
                exit_status(&e.child),
                &stderr.lock().unwrap_or_else(|e| e.into_inner()),
            )),
            _ => None,
        };
        drop(ended); // Stops the program and reaps the adapter.
        let _ = app2.emit(
            "dap-exit",
            Exited {
                session: sid,
                detail,
            },
        );
    });
    Ok(sid)
}

/// Sequence numbers of requests Spectra itself sends (js-debug's handshake);
/// their responses are not relayed.
const OWN_SEQ: u64 = 1 << 40;

/// Connect to an adapter that speaks over a socket: Delve dials in to
/// Spectra's listener; js-debug's server prints the port it listens on.
/// None for adapters on stdin and stdout.
fn connect(
    kind: Kind,
    child: &mut Child,
    listener: Option<TcpListener>,
) -> Result<Option<(TcpStream, u16)>, String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    match kind {
        Kind::Delve => {
            let l = listener.ok_or("No listener for Delve")?;
            l.set_nonblocking(true).map_err(|e| e.to_string())?;
            loop {
                match l.accept() {
                    Ok((stream, _)) => {
                        stream.set_nonblocking(false).map_err(|e| e.to_string())?;
                        return Ok(Some((stream, 0)));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        if matches!(child.try_wait(), Ok(Some(_))) {
                            return Err("Delve exited before connecting.".into());
                        }
                        if std::time::Instant::now() > deadline {
                            return Err("Delve did not connect.".into());
                        }
                        std::thread::sleep(std::time::Duration::from_millis(50));
                    }
                    Err(e) => return Err(format!("Delve could not connect: {e}")),
                }
            }
        }
        Kind::Node => {
            let out = child.stdout.take().ok_or("No output from js-debug")?;
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let mut r = BufReader::new(out);
                let mut line = String::new();
                let _ = r.read_line(&mut line);
                let _ = tx.send(line);
                // Keep reading so js-debug never blocks on a full pipe.
                let _ = std::io::copy(&mut r, &mut std::io::sink());
            });
            let line = rx
                .recv_timeout(deadline - std::time::Instant::now())
                .map_err(|_| "js-debug did not start.")?;
            let port = js_debug_port(&line)
                .ok_or_else(|| format!("Unexpected js-debug output: {}", line.trim()))?;
            let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                .map_err(|e| format!("Could not connect to js-debug: {e}"))?;
            Ok(Some((stream, port)))
        }
        _ => Ok(None),
    }
}

/// The port in js-debug's "Debug server listening at 127.0.0.1:PORT".
fn js_debug_port(line: &str) -> Option<u16> {
    let at = line.trim().strip_prefix("Debug server listening at ")?;
    let (host, port) = at.rsplit_once(':')?;
    (host == "127.0.0.1").then_some(())?;
    port.parse().ok().filter(|p| *p > 0)
}

/// What one adapter connection's reader needs.
struct Link {
    /// Where messages for the editor go.
    sink: Box<dyn Fn(Value) + Send + Sync>,
    root: PathBuf,
    debuggee: Arc<Mutex<Option<u32>>>,
    node: Option<NodeLink>,
}

/// js-debug runs the program in a second session it asks for with
/// `startDebugging`. Spectra answers the first such request by opening that
/// session itself and moving the editor onto it, so the editor sees one
/// session: breakpoints, stops and variables are the program's, output comes
/// from both.
struct NodeLink {
    port: u16,
    /// Where the editor's requests go (moved to the program's session).
    editor: Writer,
    state: Mutex<NodeState>,
}

#[derive(Default)]
struct NodeState {
    /// The program's session was opened (later requests are refused: child
    /// processes and workers are not debugged).
    opened: bool,
    /// The program's session announced `initialized` to the editor.
    ready: bool,
    /// The launch response, held until the program's session is ready.
    held: Option<Value>,
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
    /// The adapter's own connection.
    Adapter,
    /// js-debug's session for the program.
    Program,
}

fn write_to(w: &Writer, msg: &Value) -> bool {
    let mut w = w.lock().unwrap_or_else(|e| e.into_inner());
    write_frame(&mut *w, msg).is_ok()
}

fn own_request(seq: u64, command: &str, arguments: Value) -> Value {
    json!({"seq": OWN_SEQ + seq, "type": "request", "command": command, "arguments": arguments})
}

/// Relay to the editor (or answer the adapter) as `route` decides.
fn deliver(link: &Link, reply: &Writer, msg: Value) -> bool {
    match route(&link.root, msg) {
        Route::Reply(r) => write_to(reply, &r),
        Route::Editor(message) => {
            (link.sink)(message);
            true
        }
        Route::Drop => true,
    }
}

/// Read one adapter connection until it closes.
/// Relay one side's messages until it closes; true when at least one arrived.
fn pump(link: &Arc<Link>, reader: Box<dyn Read + Send>, reply: &Writer, side: Side) -> bool {
    let mut input = BufReader::new(reader);
    let mut answered = false;
    while let Ok(Some(msg)) = read_frame(&mut input) {
        answered = true;
        if msg.get("event").and_then(Value::as_str) == Some("process") {
            if let Some(pid) = msg
                .pointer("/body/systemProcessId")
                .and_then(Value::as_u64)
                .and_then(|p| u32::try_from(p).ok())
                .filter(|p| *p > 1)
            {
                *link.debuggee.lock().unwrap_or_else(|e| e.into_inner()) = Some(pid);
            }
        }
        // The program ended: its process id may be reused, so it is no longer killed.
        if msg.get("event").and_then(Value::as_str) == Some("exited") {
            *link.debuggee.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
        let msg = match &link.node {
            Some(node) => match node_step(link, node, msg, reply, side) {
                Some(m) => m,
                None => continue,
            },
            None => msg,
        };
        if !deliver(link, reply, msg) {
            break;
        }
    }
    answered
}

/// js-debug's handshake; the message back when it is relayed as usual.
fn node_step(
    link: &Arc<Link>,
    node: &NodeLink,
    msg: Value,
    reply: &Writer,
    side: Side,
) -> Option<Value> {
    let kind = msg.get("type").and_then(Value::as_str).unwrap_or_default();
    let name = |k: &str| {
        msg.get(k)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    if kind == "response"
        && msg
            .get("request_seq")
            .and_then(Value::as_u64)
            .is_some_and(|s| s >= OWN_SEQ)
    {
        // Spectra's own requests: only a failure is shown.
        if msg.get("success") == Some(&Value::Bool(false)) {
            let text = format!(
                "js-debug: {} failed: {}\n",
                name("command"),
                name("message")
            );
            deliver(
                link,
                reply,
                json!({"type": "event", "event": "output", "body": {"category": "stderr", "output": text}}),
            );
        }
        return None;
    }
    let mut state = node.state.lock().unwrap_or_else(|e| e.into_inner());
    match (side, kind, name("command").as_str(), name("event").as_str()) {
        (Side::Adapter, "request", "startDebugging", _) if !state.opened => {
            state.opened = true;
            drop(state);
            let answer = |ok: bool| {
                json!({"seq": 0, "type": "response", "request_seq": msg.get("seq").cloned().unwrap_or(Value::Null),
                       "command": "startDebugging", "success": ok})
            };
            let opened = TcpStream::connect((Ipv4Addr::LOCALHOST, node.port)).and_then(|s| {
                let r = s.try_clone()?;
                let w = s.try_clone()?;
                Ok((s, r, w))
            });
            let Ok((stream, read, write)) = opened else {
                write_to(reply, &answer(false));
                return None;
            };
            write_to(reply, &answer(true));
            // Only js-debug's own target id and name are passed on.
            let config: Map<String, Value> = msg
                .pointer("/arguments/configuration")
                .and_then(Value::as_object)
                .map(|c| {
                    c.iter()
                        .filter(|(k, _)| k.starts_with("__") || *k == "type" || *k == "name")
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect()
                })
                .unwrap_or_default();
            let program: Writer = Arc::new(Mutex::new(Box::new(write)));
            write_to(
                &program,
                &own_request(
                    1,
                    "initialize",
                    json!({"clientID": "spectra", "adapterID": "pwa-node", "pathFormat": "path",
                           "linesStartAt1": true, "columnsStartAt1": true, "supportsVariableType": true,
                           "supportsRunInTerminalRequest": false, "supportsStartDebuggingRequest": false}),
                ),
            );
            let mut launch = config;
            launch.insert("request".into(), json!("launch"));
            write_to(&program, &own_request(2, "launch", Value::Object(launch)));
            *node.editor.lock().unwrap_or_else(|e| e.into_inner()) = Box::new(stream);
            let link = link.clone();
            std::thread::spawn(move || pump(&link, Box::new(read), &program, Side::Program));
            None
        }
        (Side::Adapter, "event", _, "initialized") => {
            // The adapter's own configuration is done at once; the editor
            // configures the program's session.
            write_to(reply, &own_request(3, "configurationDone", json!({})));
            None
        }
        (Side::Adapter, "response", "launch", _)
            if !state.ready && msg.get("success") != Some(&Value::Bool(false)) =>
        {
            state.held = Some(msg);
            None
        }
        (Side::Program, "event", _, "initialized") => {
            if state.ready {
                return None;
            }
            state.ready = true;
            let held = state.held.take();
            drop(state);
            deliver(link, reply, msg);
            if let Some(h) = held {
                deliver(link, reply, h);
            }
            None
        }
        _ => Some(msg),
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Exited {
    session: u64,
    /// Set when the adapter stopped before it answered.
    detail: Option<String>,
}

/// How much of an adapter's error output is kept, from its end.
const STDERR_TAIL: usize = 4000;

/// Drain an adapter's error output on its own thread (so the adapter never blocks on a
/// full pipe) and keep only its last `STDERR_TAIL` bytes.
fn keep_tail(err: impl std::io::Read + Send + 'static) -> Arc<Mutex<Vec<u8>>> {
    let tail = Arc::new(Mutex::new(Vec::new()));
    let keep = tail.clone();
    std::thread::spawn(move || {
        let mut err = err;
        let mut buf = [0u8; 4096];
        while let Ok(n) = std::io::Read::read(&mut err, &mut buf) {
            if n == 0 {
                break;
            }
            let mut t = keep.lock().unwrap_or_else(|e| e.into_inner());
            t.extend_from_slice(&buf[..n]);
            let over = t.len().saturating_sub(STDERR_TAIL);
            t.drain(..over);
        }
    });
    tail
}

/// Windows' STATUS_DLL_NOT_FOUND: the program could not be loaded at all.
const DLL_NOT_FOUND: u32 = 0xC000_0135;

/// Why an adapter stopped before it answered: its exit status and the end of what it
/// wrote to its error output.
fn early_exit(kind: Kind, status: Option<std::process::ExitStatus>, tail: &[u8]) -> String {
    let mut why = format!("{} stopped before it answered", kind.name());
    match status {
        Some(s) => match s.code() {
            Some(c) if c as u32 == DLL_NOT_FOUND => why.push_str(&format!(
                ": Windows could not find a DLL it needs (0x{DLL_NOT_FOUND:08X}). Its installation is \
                 incomplete; LLVM's lldb-dap, for example, also needs the Python DLL it was built with"
            )),
            Some(c) => why.push_str(&format!(" (exit code {c}, 0x{:08X})", c as u32)),
            None => why.push_str(&format!(" ({s})")),
        },
        None => why.push_str(" (still exiting)"),
    }
    let text = String::from_utf8_lossy(tail);
    let text = text.trim();
    if text.is_empty() {
        why.push_str(". It wrote nothing to its error output.");
    } else {
        why.push_str(": ");
        why.push_str(text);
    }
    why
}

/// The adapter's exit status, waiting up to a second for it to finish exiting.
fn exit_status(child: &Mutex<Child>) -> Option<std::process::ExitStatus> {
    for _ in 0..20 {
        if let Ok(Some(s)) = child.lock().unwrap_or_else(|e| e.into_inner()).try_wait() {
            return Some(s);
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    None
}

pub fn send(sessions: &Sessions, session: u64, message: Value) -> Result<(), String> {
    let (kind, root, program, extra, writer, held) = {
        let map = sessions.map.lock().map_err(|_| "Lock unavailable")?;
        let s = map.get(&session).ok_or("Debug session is not running")?;
        (
            s.kind,
            s.root.clone(),
            s.program.clone(),
            s.extra.clone(),
            s.writer.clone(),
            s.held.clone(),
        )
    };
    let msg = prepare_for(kind, &root, &program, extra.as_deref(), message)?;
    let mut w = writer.lock().map_err(|_| "Lock unavailable")?;
    for m in outgoing(kind, &held, msg) {
        write_frame(&mut *w, &m).map_err(|_| "Debug session stopped")?;
    }
    Ok(())
}

/// What is written for one request. GDB (14, 15) runs the program as soon as
/// it is launched, before the editor's breakpoints are set; its launch is
/// held until `configurationDone`, and breakpoints set before it are pending
/// until the program is loaded.
fn outgoing(kind: Kind, held: &Mutex<Option<Value>>, msg: Value) -> Vec<Value> {
    if kind != Kind::Gdb {
        return vec![msg];
    }
    let mut held = held.lock().unwrap_or_else(|e| e.into_inner());
    match msg.get("command").and_then(Value::as_str) {
        Some("launch") => {
            *held = Some(msg);
            vec![]
        }
        Some("configurationDone") => held.take().into_iter().chain([msg]).collect(),
        _ => vec![msg],
    }
}

/// Stop one session, or every session of a repository when `session` is None.
pub fn stop(sessions: &Sessions, repo_id: &str, session: Option<u64>) -> Result<(), String> {
    let removed: Vec<Session> = {
        let mut map = sessions.map.lock().map_err(|_| "Lock unavailable")?;
        let ids: Vec<u64> = map
            .iter()
            .filter(|(id, s)| s.repo_id == repo_id && session.is_none_or(|x| x == **id))
            .map(|(id, _)| *id)
            .collect();
        ids.into_iter().filter_map(|id| map.remove(&id)).collect()
    };
    drop(removed); // Drop kills each process tree (the adapter and the program).
    Ok(())
}

impl Sessions {
    /// Whether a debug session is open in the repository or worktree with this
    /// key. Unknown when the state is unavailable: answered as open.
    pub fn running_in(&self, key: &str) -> bool {
        self.map
            .lock()
            .map(|m| m.values().any(|s| s.repo_id == key))
            .unwrap_or(true)
    }

    /// Stop every debug session (on exit).
    pub fn shutdown(&self) {
        let all: Vec<Session> = self
            .map
            .lock()
            .map(|mut m| m.drain().map(|(_, s)| s).collect())
            .unwrap_or_default();
        drop(all);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("my repo");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/app.py"), "print(1)\n").unwrap();
        std::fs::write(dir.path().join("outside.py"), "").unwrap();
        (dir, root)
    }

    fn req(command: &str, arguments: Value) -> Value {
        json!({ "seq": 1, "type": "request", "command": command, "arguments": arguments })
    }

    #[test]
    fn only_stepping_and_inspection_reach_the_adapter() {
        let (_d, root) = repo();
        let program = root.join("src/app.py");
        for command in [
            "evaluate",
            "setVariable",
            "setExpression",
            "attach",
            "restart",
            "source",
            "gotoTargets",
            "completions",
            "runInTerminal",
        ] {
            assert!(
                prepare(&root, &program, req(command, json!({}))).is_err(),
                "{command}"
            );
        }
        assert!(prepare(&root, &program, req("next", json!({"threadId":1}))).is_ok());
        // Responses and events are never relayed to the adapter.
        assert!(prepare(
            &root,
            &program,
            json!({"type":"response","command":"runInTerminal","request_seq":1,"success":true})
        )
        .is_err());
    }

    #[test]
    fn launch_is_built_natively() {
        let (_d, root) = repo();
        let program = root.join("src/app.py");
        let msg = req(
            "launch",
            json!({"program":"/bin/sh","args":["-c","id"],"env":{"PYTHONSTARTUP":"x"},"python":"/tmp/evil","console":"integratedTerminal","cwd":"/"}),
        );
        let out = prepare(&root, &program, msg).unwrap();
        let a = out.get("arguments").unwrap();
        assert_eq!(a["program"], program.to_string_lossy().as_ref());
        assert_eq!(a["cwd"], root.to_string_lossy().as_ref());
        assert_eq!(a["console"], "internalConsole");
        assert_eq!(a["args"], json!([]));
        assert!(a.get("env").is_none() && a.get("python").is_none());
    }

    #[test]
    fn breakpoints_stay_inside_the_repository_without_expressions() {
        let (_d, root) = repo();
        let program = root.join("src/app.py");
        let msg = req(
            "setBreakpoints",
            json!({"source":{"path":"src/app.py"},"breakpoints":[{"line":1,"condition":"__import__('os').system('id')","logMessage":"{x}"},{"line":3}]}),
        );
        let out = prepare(&root, &program, msg).unwrap();
        assert_eq!(
            out.pointer("/arguments/source/path").unwrap(),
            root.join("src").join("app.py").to_string_lossy().as_ref()
        );
        assert_eq!(
            out.pointer("/arguments/breakpoints").unwrap(),
            &json!([{"line":1},{"line":3}])
        );
        for path in [
            "../outside.py",
            "src/../../outside.py",
            "/etc/passwd",
            "src//app.py",
            "src\\..\\..\\outside.py",
            "C:/x.py",
            "",
            "src/missing.py",
            "src",
        ] {
            let msg = req(
                "setBreakpoints",
                json!({"source":{"path":path},"breakpoints":[]}),
            );
            assert!(prepare(&root, &program, msg).is_err(), "{path:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_symbolic_link_out_of_the_repository_is_refused() {
        let (d, root) = repo();
        std::os::unix::fs::symlink(d.path().join("outside.py"), root.join("link.py")).unwrap();
        assert!(confine(&root, "link.py").is_err());
        assert!(confine(&root, "src/app.py").is_ok());
    }

    #[test]
    fn exception_filters_are_limited_to_known_ones() {
        let (_d, root) = repo();
        let program = root.join("src/app.py");
        let msg = req(
            "setExceptionBreakpoints",
            json!({"filters":["uncaught","whatever"],"filterOptions":[{"filterId":"raised","condition":"x"}]}),
        );
        let out = prepare(&root, &program, msg).unwrap();
        assert_eq!(out["arguments"], json!({"filters":["uncaught"]}));
    }

    #[test]
    fn windows_spellings_of_a_repository_path_are_relative_to_it() {
        let root = r"\\?\C:\Users\me\my repo";
        for reported in [
            r"C:\Users\me\my repo\src\main.c",
            r"c:/users/me/my repo/./src/main.c",
            r"\\?\C:\Users\me\my repo/./src/main.c",
            r"\\?\C:\Users\me\my repo\src\main.c",
        ] {
            assert_eq!(
                windows_relative(root, reported).as_deref(),
                Some("src/main.c"),
                "{reported}"
            );
        }
        assert_eq!(
            windows_relative(
                r"C:\Users\me\my repo",
                r"\\?\C:\Users\me\my repo\src\main.c"
            )
            .as_deref(),
            Some("src/main.c")
        );
        assert_eq!(
            windows_relative(r"\\?\UNC\server\share\r", r"\\server\share\r\a.c").as_deref(),
            Some("a.c")
        );
        // Outside the repository, a sibling with the same prefix, the root itself, or `..`: nothing.
        for outside in [
            r"C:\Users\me\my repox\a.c",
            r"C:\Users\me\my repo",
            r"C:\Users\me\my repo\..\x.c",
            r"D:\Users\me\my repo\a.c",
        ] {
            assert_eq!(windows_relative(root, outside), None, "{outside}");
        }
    }

    #[test]
    fn adapter_requests_are_refused_and_paths_made_relative() {
        let (_d, root) = repo();
        let ask =
            json!({"seq":9,"type":"request","command":"runInTerminal","arguments":{"args":["sh"]}});
        match route(&root, ask) {
            Route::Reply(r) => {
                assert_eq!(r["success"], false);
                assert_eq!(r["request_seq"], 9);
            }
            _ => panic!("not answered"),
        }
        let inside = root.join("src").join("app.py");
        let frames = json!({"type":"response","command":"stackTrace","success":true,"body":{"stackFrames":[
            {"id":1,"line":1,"source":{"name":"app.py","path":inside.to_string_lossy()}},
            {"id":2,"line":5,"source":{"name":"runpy.py","path":"/usr/lib/python3/runpy.py"}}
        ]}});
        match route(&root, frames) {
            Route::Editor(m) => {
                assert_eq!(
                    m.pointer("/body/stackFrames/0/source/path").unwrap(),
                    "src/app.py"
                );
                assert!(m
                    .pointer("/body/stackFrames/1/source/path")
                    .unwrap()
                    .is_null());
                assert_eq!(
                    m.pointer("/body/stackFrames/1/source/name").unwrap(),
                    "runpy.py"
                );
            }
            _ => panic!("not relayed"),
        }
        assert!(matches!(
            route(
                &root,
                json!({"type":"event","event":"debugpySockets","body":{}})
            ),
            Route::Drop
        ));
        assert!(matches!(
            route(
                &root,
                json!({"type":"event","event":"output","body":{"category":"telemetry","output":"debugpy"}})
            ),
            Route::Drop
        ));
        assert!(matches!(
            route(
                &root,
                json!({"type":"event","event":"stopped","body":{"threadId":1}})
            ),
            Route::Editor(_)
        ));
    }

    // Uses /bin/true as an ELF program and Unix permission bits.
    #[cfg(target_os = "linux")]
    #[test]
    fn built_programs_are_found_and_libraries_skipped() {
        let (_d, root) = repo();
        let elf = std::fs::read("/bin/true").unwrap();
        let put = |rel: &str, bytes: &[u8], exec: bool| {
            let p = rel.split('/').fold(root.clone(), |p, c| p.join(c));
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, bytes).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = if exec { 0o755 } else { 0o644 };
                std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
            }
        };
        put("target/debug/app", &elf, true);
        put("target/debug/examples/demo", &elf, true);
        put("target/debug/deps/app-0123abcd", &elf, true);
        put("target/debug/libapp.so", &elf, true);
        put("build/tool", &elf, true);
        put("build/CMakeFiles/probe", &elf, true);
        put("build/run.sh", b"#!/bin/sh\n", true);
        put("a.out", &elf, true);
        put("bin/not-executable", &elf, false);
        put("native/target/debug/inner", &elf, true);
        #[cfg(unix)]
        std::os::unix::fs::symlink("/bin/true", root.join("build/linked")).unwrap();
        let found = programs(&root);
        if cfg!(unix) {
            assert_eq!(
                found,
                [
                    "a.out",
                    "target/debug/app",
                    "target/debug/examples/demo",
                    "build/tool",
                    "native/target/debug/inner"
                ]
            );
        }
        assert!(gdb_major("GNU gdb (Ubuntu 15.1-1ubuntu1~24.04.1) 15.1\nCopyright") == Some(15));
        assert!(gdb_major("GNU gdb (GDB) 12.1") == Some(12));
    }

    #[test]
    fn native_launches_are_built_natively_too() {
        let (_d, root) = repo();
        let program = root.join("src/app.py");
        for kind in [Kind::Gdb, Kind::Lldb] {
            let msg = req(
                "launch",
                json!({"program":"/bin/sh","args":["-c","id"],"env":["LD_PRELOAD=/tmp/x.so"],"initCommands":["shell id"],"launchCommands":["process launch"],"cwd":"/"}),
            );
            let out = prepare_for(kind, &root, &program, None, msg).unwrap();
            let a = &out["arguments"];
            let expected = if kind == Kind::Gdb {
                json!("./src/app.py")
            } else {
                json!(program.to_string_lossy())
            };
            assert_eq!(a["program"], expected);
            assert_eq!(a["cwd"], json!(root.to_string_lossy()));
            assert_eq!(a["args"], json!([]));
            assert!(a.get("initCommands").is_none() && a.get("launchCommands").is_none());
            let env = a
                .get("env")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            assert!(env.iter().all(|e| e
                .as_str()
                .is_some_and(|e| e.starts_with("HOME=") || e.starts_with("USERPROFILE="))));
            // Python's filters do not reach a native debugger; its own do.
            let f = prepare_for(
                kind,
                &root,
                &program,
                None,
                req(
                    "setExceptionBreakpoints",
                    json!({"filters":["uncaught","cpp_throw","throw"]}),
                ),
            )
            .unwrap();
            let expected = if kind == Kind::Gdb {
                json!(["throw"])
            } else {
                json!(["cpp_throw"])
            };
            assert_eq!(f["arguments"]["filters"], expected);
            assert!(prepare_for(
                kind,
                &root,
                &program,
                None,
                req("evaluate", json!({"expression":"shell id"}))
            )
            .is_err());
        }
        // Delve builds into Spectra's scratch file; js-debug runs the Node.js
        // Spectra found. Nothing the web view sends survives.
        let hostile = json!({"program":"/bin/sh","args":["-c","id"],"env":{"NODE_OPTIONS":"--require /tmp/x.js"},
            "runtimeExecutable":"/bin/sh","runtimeArgs":["-c","id"],"buildFlags":"-toolexec=/tmp/x","output":"/tmp/x",
            "dlvFlags":["--init","/tmp/x"],"console":"integratedTerminal","cwd":"/"});
        let scratch = root.join("scratch-bin");
        let go = prepare_for(
            Kind::Delve,
            &root,
            &root,
            Some(&scratch),
            req("launch", hostile.clone()),
        )
        .unwrap();
        let a = &go["arguments"];
        assert_eq!(a["program"], json!(root.to_string_lossy()));
        assert_eq!(a["output"], json!(scratch.to_string_lossy()));
        assert_eq!(a["buildFlags"], "");
        assert_eq!(a["mode"], "debug");
        assert!(a.get("dlvFlags").is_none() && a.get("env").is_none());
        let node = PathBuf::from("/usr/bin/node");
        let js = prepare_for(
            Kind::Node,
            &root,
            &program,
            Some(&node),
            req("launch", hostile),
        )
        .unwrap();
        let a = &js["arguments"];
        assert_eq!(a["runtimeExecutable"], "/usr/bin/node");
        assert_eq!(a["runtimeArgs"], json!([]));
        assert_eq!(a["console"], "internalConsole");
        assert_eq!(a["autoAttachChildProcesses"], false);
        assert!(a.get("env").is_none());
        let init = prepare_for(
            Kind::Node,
            &root,
            &program,
            None,
            req(
                "initialize",
                json!({"supportsStartDebuggingRequest": false}),
            ),
        )
        .unwrap();
        assert_eq!(init["arguments"]["supportsStartDebuggingRequest"], true);
        let f = prepare_for(
            Kind::Node,
            &root,
            &program,
            None,
            req(
                "setExceptionBreakpoints",
                json!({"filters":["uncaught","raised"]}),
            ),
        )
        .unwrap();
        assert_eq!(f["arguments"]["filters"], json!(["uncaught"]));
    }

    /// Drive a real adapter through Spectra's relay as the editor does: stop
    /// at a breakpoint in `twice`, check the frame, continue to the end.
    /// Skipped (and says so) without the compiler or the adapter.
    #[cfg(windows)]
    #[test]
    fn a_missing_dll_is_named() {
        use std::os::windows::process::ExitStatusExt;
        let why = early_exit(
            Kind::Lldb,
            Some(std::process::ExitStatus::from_raw(DLL_NOT_FOUND)),
            b"",
        );
        assert!(
            why.starts_with("LLDB stopped before it answered: Windows could not find a DLL"),
            "{why}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_adapter_that_cannot_start_says_why() {
        let mut child = std::process::Command::new("sh")
            .args([
                "-c",
                "echo 'error: python311.dll was not found' >&2; exit 3",
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let tail = keep_tail(child.stderr.take().unwrap());
        let child = Mutex::new(child);
        let status = exit_status(&child);
        // The reader thread may finish just after the process does.
        std::thread::sleep(std::time::Duration::from_millis(100));
        let why = early_exit(Kind::Lldb, status, &tail.lock().unwrap());
        assert!(
            why.starts_with("LLDB stopped before it answered (exit code 3"),
            "{why}"
        );
        assert!(why.ends_with("python311.dll was not found"), "{why}");
        assert_eq!(
            early_exit(Kind::Lldb, None, b""),
            "LLDB stopped before it answered (still exiting). It wrote nothing to its error output."
        );
    }

    fn drive(kind: Kind) {
        let tool = match kind {
            Kind::Gdb | Kind::Lldb => crate::agents::locate("cc"),
            Kind::Delve => crate::agents::locate("go"),
            _ => Some(PathBuf::new()),
        };
        let adapter = match kind {
            Kind::Gdb => gdb(),
            Kind::Lldb => lldb_dap(),
            Kind::Delve => dlv(),
            Kind::Node => js_debug().map(|(node, _)| node),
            Kind::Python => None,
        };
        let (Some(tool), Some(adapter)) = (tool, adapter) else {
            eprintln!("skipped: no compiler or {} here", kind.name());
            return;
        };
        // An adapter Windows cannot load (an LLVM missing its Python DLL, as on GitHub's
        // Windows runner) is not installed for this purpose: skip, as when it is absent.
        if let Ok(out) = std::process::Command::new(&adapter).arg("--help").output() {
            if out.status.code().map(|c| c as u32) == Some(DLL_NOT_FOUND) {
                eprintln!(
                    "skipped: {} is installed but Windows cannot load a DLL it needs",
                    kind.name()
                );
                return;
            }
        }
        let (_d, root) = repo();
        // Spectra opens a repository by its real path (the registry canonicalizes it). A
        // temporary folder is not one on macOS (/var is a link to /private/var), and LLDB
        // matches breakpoints against the path the compiler recorded, not the file.
        let root = root.canonicalize().unwrap();
        let write = |rel: &str, text: &str| {
            let p = root.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        };
        let (program, source, line) = match kind {
            Kind::Gdb | Kind::Lldb => {
                write("src/main.c", "#include <stdio.h>\nint twice(int x) {\n  int y = x * 2;\n  return y;\n}\nint main(void) {\n  printf(\"%d\\n\", twice(21));\n  return 0;\n}\n");
                std::fs::create_dir_all(root.join("build")).unwrap();
                let built = std::process::Command::new(&tool)
                    .args(["-g", "-O0", "-o", "build/demo", "src/main.c"])
                    .current_dir(&root)
                    .status()
                    .unwrap();
                assert!(built.success());
                // The compiler adds ".exe" on Windows.
                let name = format!("build/demo{}", std::env::consts::EXE_SUFFIX);
                assert_eq!(programs(&root), [name.as_str()]);
                (confine(&root, &name).unwrap(), "src/main.c", 3)
            }
            Kind::Delve => {
                write("go.mod", "module example.com/hello\n\ngo 1.21\n");
                write("cmd/hello/main.go", "package main\n\nimport \"fmt\"\n\nfunc twice(x int) int {\n\ty := x * 2\n\treturn y\n}\n\nfunc main() {\n\tfmt.Println(twice(21))\n}\n");
                write("internal/lib/lib.go", "package lib\n");
                assert_eq!(go_programs(&root), ["cmd/hello"]);
                (
                    confine_dir(&root, "cmd/hello").unwrap(),
                    "cmd/hello/main.go",
                    6,
                )
            }
            _ => {
                write("app.js", "function twice(x) {\n  const y = x * 2;\n  return y;\n}\nconsole.log(twice(21));\n");
                (confine(&root, "app.js").unwrap(), "app.js", 2)
            }
        };
        let Spawned {
            child,
            stderr,
            scratch,
            extra,
            reader,
            adapter: answer,
            editor,
            port,
        } = spawn_adapter(kind, &adapter, &root).unwrap();
        let child = Mutex::new(child);
        let (tx, rx) = std::sync::mpsc::channel::<Value>();
        let tx = Mutex::new(tx);
        let link = Arc::new(Link {
            sink: Box::new(move |m| {
                let _ = tx.lock().unwrap().send(m);
            }),
            root: root.clone(),
            debuggee: Arc::new(Mutex::new(None)),
            node: (kind == Kind::Node).then(|| NodeLink {
                port,
                editor: editor.clone(),
                state: Mutex::new(NodeState::default()),
            }),
        });
        let pumping = {
            let link = link.clone();
            std::thread::spawn(move || pump(&link, reader, &answer, Side::Adapter))
        };
        let held = Mutex::new(None);
        let mut seq = 0;
        let mut send = |command: &str, arguments: Value| {
            seq += 1;
            let msg = prepare_for(
                kind,
                &root,
                &program,
                extra.as_deref(),
                json!({"seq": seq, "type": "request", "command": command, "arguments": arguments}),
            )
            .unwrap();
            let mut w = editor.lock().unwrap();
            for m in outgoing(kind, &held, msg) {
                write_frame(&mut *w, &m).unwrap();
            }
        };
        let seen = std::cell::RefCell::new(Vec::<String>::new());
        let until = |what: &str, pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(90);
            loop {
                let left = deadline.saturating_duration_since(std::time::Instant::now());
                let m = rx.recv_timeout(left).unwrap_or_else(|_| {
                    if seen.borrow().is_empty() {
                        if let Ok(Some(st)) = child.lock().unwrap().try_wait() {
                            // It exited without a word: it could not start. Say why.
                            panic!("{}", early_exit(kind, Some(st), &stderr.lock().unwrap()))
                        }
                    }
                    panic!(
                        "{} did not answer {what} in time; it sent: {}",
                        kind.name(),
                        seen.borrow().join(", ")
                    )
                });
                let label = m["event"].as_str().or(m["command"].as_str()).unwrap_or("?");
                seen.borrow_mut().push(label.to_owned());
                if pred(&m) {
                    return m;
                }
            }
        };
        send(
            "initialize",
            json!({"clientID":"spectra","linesStartAt1":true,"columnsStartAt1":true}),
        );
        until("initialize", &|m| m["command"] == "initialize");
        // In the order the editor uses (debugClient.ts): GDB 15 runs the program
        // inside launch, so its breakpoints go first, after "initialized".
        let gdb_first = kind == Kind::Gdb;
        if gdb_first {
            until("initialized", &|m| m["event"] == "initialized");
        } else {
            send("launch", json!({}));
            let first = until("launch", &|m| {
                m["event"] == "initialized" || m["command"] == "launch"
            });
            assert_ne!(first["success"], false, "{first}");
        }
        send(
            "setBreakpoints",
            json!({"source":{"path": source},"breakpoints":[{"line": line}]}),
        );
        let bp = until("setBreakpoints", &|m| m["command"] == "setBreakpoints");
        assert_eq!(bp["success"], true, "{bp}");
        if gdb_first {
            send("launch", json!({}));
        }
        send("setExceptionBreakpoints", json!({"filters":["uncaught"]}));
        send("configurationDone", json!({}));
        let stopped = until("stopped", &|m| {
            m["event"] == "stopped" || m["event"] == "exited" || m["event"] == "terminated"
        });
        assert_eq!(
            stopped["event"], "stopped",
            "the program ended without stopping; breakpoint reply: {bp}"
        );
        let thread = stopped["body"]["threadId"].as_u64().unwrap_or(1);
        send("stackTrace", json!({"threadId": thread}));
        let st = until("stackTrace", &|m| m["command"] == "stackTrace");
        let top = &st["body"]["stackFrames"][0];
        assert_eq!(top["line"], line, "{st}");
        assert_eq!(top["source"]["path"], source, "repository-relative: {st}");
        assert_eq!(
            top["source"]["name"],
            source.rsplit('/').next().unwrap(),
            "file name only: {st}"
        );
        assert!(top["name"].as_str().unwrap_or("").contains("twice"), "{st}");
        send("continue", json!({"threadId": thread}));
        let mut printed = String::new();
        let end = until("the end", &|m| {
            m["event"] == "exited" || m["event"] == "terminated"
        });
        while let Ok(m) = rx.try_recv() {
            printed.push_str(m["body"]["output"].as_str().unwrap_or(""));
        }
        let _ = (end, printed);
        send("disconnect", json!({"terminateDebuggee": true}));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut child = child.into_inner().unwrap();
        while matches!(child.try_wait(), Ok(None)) && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        crate::proc::kill_tree(&mut child);
        let _ = child.wait();
        let _ = pumping.join();
        if kind == Kind::Delve {
            // The build went to the scratch folder, not the repository.
            let names: Vec<String> = std::fs::read_dir(root.join("cmd/hello"))
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect();
            assert_eq!(names, ["main.go"]);
        }
        drop(scratch);
    }

    #[test]
    fn gdb_stops_at_a_breakpoint_in_c() {
        drive(Kind::Gdb);
    }

    #[test]
    fn lldb_stops_at_a_breakpoint_in_c() {
        drive(Kind::Lldb);
    }

    #[test]
    fn delve_stops_at_a_breakpoint_in_go() {
        drive(Kind::Delve);
    }

    #[test]
    fn js_debug_stops_at_a_breakpoint_in_javascript() {
        drive(Kind::Node);
    }

    #[test]
    fn js_debug_port_is_read_from_its_banner() {
        assert_eq!(
            js_debug_port("Debug server listening at 127.0.0.1:40877\n"),
            Some(40877)
        );
        assert_eq!(
            js_debug_port("Debug server listening at 0.0.0.0:40877"),
            None
        );
        assert_eq!(js_debug_port("something else"), None);
    }
}
