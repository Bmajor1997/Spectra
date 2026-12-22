//! Debugging through Debug Adapter Protocol adapters already on this computer:
//!
//! - **Python**: `python -m debugpy.adapter` from the Python on PATH, for a
//!   `.py` file of the repository.
//! - **GDB** (14 or later, `gdb -i dap`) and **LLDB** (`lldb-dap`), for a native
//!   executable built inside the repository (C, C++, Rust and other compiled
//!   languages). Breakpoints are set in its source files.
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
//!   refused here.
//! - Source paths are repository-relative in the web view. Breakpoint paths are
//!   confined to the repository; frames outside it (the standard library,
//!   installed packages) keep their name and lose their path.
//!
//! The program runs unsandboxed with the user's privileges, as it would from a
//! terminal; the approval dialog says so.

use std::{
    collections::HashMap,
    io::BufReader,
    path::{Component, Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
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
}

impl Kind {
    fn exception_filters(self) -> &'static [&'static str] {
        match self {
            Kind::Python => &["raised", "uncaught", "userUnhandled"],
            Kind::Gdb => &["throw", "rethrow", "catch"],
            Kind::Lldb => &["cpp_throw", "cpp_catch"],
        }
    }
    fn name(self) -> &'static str {
        match self {
            Kind::Python => "debugpy",
            Kind::Gdb => "GDB",
            Kind::Lldb => "LLDB",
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
}

struct Session {
    kind: Kind,
    /// lldb-dap's empty home and working folder, removed with the session.
    _scratch: Option<tempfile::TempDir>,
    repo_id: String,
    /// The repository root as registered (sent to the adapter).
    root: PathBuf,
    /// The program's absolute path.
    program: PathBuf,
    stdin: Arc<Mutex<ChildStdin>>,
    child: Arc<Mutex<Child>>,
    /// The program's process id, from the adapter's `process` event. debugpy starts the
    /// program in a process of its own, outside the adapter's process tree.
    debuggee: Arc<Mutex<Option<u32>>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        // Ask debugpy to end the program, give it a moment, then make sure.
        if let Ok(mut w) = self.stdin.lock() {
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

pub fn available() -> DebuggerInfo {
    let show = |p: Option<PathBuf>| p.map(|p| p.display().to_string());
    DebuggerInfo {
        python: show(python()),
        gdb: show(gdb()),
        lldb: show(lldb_dap()),
    }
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
    prepare_for(Kind::Python, root, program, msg)
}

/// Check one request from the editor and rewrite it for the adapter.
fn prepare_for(kind: Kind, root: &Path, program: &Path, mut msg: Value) -> Result<Value, String> {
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
                }),
            );
            a.insert("clientID".into(), json!("spectra"));
            a.insert("pathFormat".into(), json!("path"));
            a.insert("supportsRunInTerminalRequest".into(), json!(false));
            a.insert("supportsStartDebuggingRequest".into(), json!(false));
        }
        "launch" => {
            // Decided here, not by the web view.
            *args(&mut msg)? = launch_for(kind, root, program);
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

fn launch_for(kind: Kind, root: &Path, program: &Path) -> Map<String, Value> {
    let v = match kind {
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
    };
    let path = confine(root, program)?;
    match kind {
        Kind::Python if !program.ends_with(".py") => {
            return Err("Only Python files can be debugged with debugpy".into())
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
    };
    let ask = crate::authorization::Ask {
        title: "Debugger authorization required".into(),
        summary,
        initiator: "You, from the editor".into(),
        action,
        why: "Debugging runs the program, and running repository code needs your approval.".into(),
        resources: vec![
            match kind {
                Kind::Python => format!("{program} and the code it imports"),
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
                    Kind::Python => "Interpreter",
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
    let mut scratch = None;
    let mut cmd = crate::proc::command(&adapter);
    match kind {
        Kind::Python => {
            let flag = flags_for(&adapter, root).ok_or_else(|| {
                format!(
                    "debugpy is not installed for {}. Spectra does not install it (pip install debugpy).",
                    adapter.display()
                )
            })?;
            cmd.args([flag, "-m", "debugpy.adapter"]).current_dir(root);
        }
        Kind::Gdb => {
            let version = crate::proc::command(&adapter)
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
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .inspect(crate::proc::guard)
        .map_err(|e| format!("Could not start {}: {e}", kind.name()))?;
    let stdin = Arc::new(Mutex::new(child.stdin.take().ok_or("No stdin")?));
    let stdout = child.stdout.take().ok_or("No stdout")?;
    let tail = keep_tail(child.stderr.take().ok_or("No stderr")?);
    let sid = sessions.next.fetch_add(1, Ordering::Relaxed) + 1;
    let debuggee = Arc::new(Mutex::new(None));
    // Registered before the reader starts, so an adapter that exits at once is removed too.
    sessions.map.lock().map_err(|_| "Lock unavailable")?.insert(
        sid,
        Session {
            kind,
            _scratch: scratch,
            repo_id: repo_id.to_owned(),
            root: root.to_path_buf(),
            program: path,
            stdin: stdin.clone(),
            child: Arc::new(Mutex::new(child)),
            debuggee: debuggee.clone(),
        },
    );
    let (reply, app2, root2) = (stdin, app.clone(), root.to_path_buf());
    std::thread::spawn(move || {
        let mut input = BufReader::new(stdout);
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
                    *debuggee.lock().unwrap_or_else(|e| e.into_inner()) = Some(pid);
                }
            }
            // The program ended: its process id may be reused, so it is no longer killed.
            if msg.get("event").and_then(Value::as_str) == Some("exited") {
                *debuggee.lock().unwrap_or_else(|e| e.into_inner()) = None;
            }
            match route(&root2, msg) {
                Route::Reply(r) => {
                    let mut w = reply.lock().unwrap_or_else(|e| e.into_inner());
                    if write_frame(&mut *w, &r).is_err() {
                        break;
                    }
                }
                Route::Editor(message) => {
                    let _ = app2.emit(
                        "dap-message",
                        Incoming {
                            session: sid,
                            message,
                        },
                    );
                }
                Route::Drop => {}
            }
        }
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
                &tail.lock().unwrap_or_else(|e| e.into_inner()),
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
    let (kind, root, program, stdin) = {
        let map = sessions.map.lock().map_err(|_| "Lock unavailable")?;
        let s = map.get(&session).ok_or("Debug session is not running")?;
        (s.kind, s.root.clone(), s.program.clone(), s.stdin.clone())
    };
    let msg = prepare_for(kind, &root, &program, message)?;
    let mut w = stdin.lock().map_err(|_| "Lock unavailable")?;
    write_frame(&mut *w, &msg).map_err(|_| "Debug session stopped".into())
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
            let out = prepare_for(kind, &root, &program, msg).unwrap();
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
                req("evaluate", json!({"expression":"shell id"}))
            )
            .is_err());
        }
    }

    /// Drive a real adapter: stop at a breakpoint in a small C program, read the
    /// stack, then let it finish. Skipped (and says so) without cc or the adapter.
    fn drive(kind: Kind) {
        let (Some(cc), Some(adapter)) = (
            crate::agents::locate("cc"),
            match kind {
                Kind::Gdb => gdb(),
                _ => lldb_dap(),
            },
        ) else {
            eprintln!("skipped: no C compiler or {} here", kind.name());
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
        std::fs::write(
            root.join("src/main.c"),
            "#include <stdio.h>\nint twice(int x) {\n  int y = x * 2;\n  return y;\n}\nint main(void) {\n  printf(\"%d\\n\", twice(21));\n  return 0;\n}\n",
        )
        .unwrap();
        std::fs::create_dir_all(root.join("build")).unwrap();
        let built = std::process::Command::new(cc)
            .args(["-g", "-O0", "-o", "build/demo", "src/main.c"])
            .current_dir(&root)
            .status()
            .unwrap();
        assert!(built.success());
        // The compiler adds ".exe" on Windows.
        let name = format!("build/demo{}", std::env::consts::EXE_SUFFIX);
        assert_eq!(programs(&root), [name.as_str()]);
        let program = confine(&root, &name).unwrap();
        let home = tempfile::tempdir().unwrap();
        let mut cmd = std::process::Command::new(&adapter);
        match kind {
            Kind::Gdb => {
                cmd.args(GDB_ARGS)
                    .env_remove("DEBUGINFOD_URLS")
                    .current_dir(&root);
            }
            _ => {
                for k in HOME_VARS {
                    cmd.env(k, home.path());
                }
                cmd.current_dir(home.path());
            }
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let tail = keep_tail(child.stderr.take().unwrap());
        let child = Mutex::new(child);
        let mut w = child.lock().unwrap().stdin.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let out = child.lock().unwrap().stdout.take().unwrap();
        let reader = std::thread::spawn(move || {
            let mut input = BufReader::new(out);
            while let Ok(Some(m)) = read_frame(&mut input) {
                if tx.send(m).is_err() {
                    break;
                }
            }
        });
        let mut seq = 0;
        let mut send = |w: &mut ChildStdin, command: &str, arguments: Value| {
            seq += 1;
            let msg = prepare_for(
                kind,
                &root,
                &program,
                json!({"seq": seq, "type": "request", "command": command, "arguments": arguments}),
            )
            .unwrap();
            write_frame(w, &msg).unwrap();
        };
        let seen = std::cell::RefCell::new(Vec::<String>::new());
        let until = |pred: &dyn Fn(&Value) -> bool| -> Value {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
            loop {
                let left = deadline.saturating_duration_since(std::time::Instant::now());
                let m = rx.recv_timeout(left).unwrap_or_else(|e| {
                    if seen.borrow().is_empty() {
                        // Disconnected at once: the adapter could not start. Say why.
                        panic!(
                            "{}",
                            early_exit(kind, exit_status(&child), &tail.lock().unwrap())
                        )
                    }
                    panic!(
                        "{} did not answer in time ({e}); it sent: {}",
                        kind.name(),
                        seen.borrow().join(", ")
                    )
                });
                if let Route::Editor(m) = route(&root, m) {
                    let label = m["event"].as_str().or(m["command"].as_str()).unwrap_or("?");
                    seen.borrow_mut().push(label.to_owned());
                    if pred(&m) {
                        return m;
                    }
                }
            }
        };
        send(
            &mut w,
            "initialize",
            json!({"clientID":"spectra","linesStartAt1":true,"columnsStartAt1":true}),
        );
        until(&|m| m["command"] == "initialize");
        // In the order the editor uses (debugClient.ts): GDB 15 runs the program
        // inside launch, so its breakpoints go first, after "initialized".
        let gdb_first = kind == Kind::Gdb;
        if gdb_first {
            until(&|m| m["event"] == "initialized");
        } else {
            send(&mut w, "launch", json!({}));
            until(&|m| {
                m["event"] == "initialized" || (m["command"] == "launch" && m["success"] == true)
            });
        }
        send(
            &mut w,
            "setBreakpoints",
            json!({"source":{"path":"src/main.c"},"breakpoints":[{"line":3}]}),
        );
        let bp = until(&|m| m["command"] == "setBreakpoints");
        assert_eq!(bp["success"], true, "{bp}");
        if gdb_first {
            send(&mut w, "launch", json!({}));
        }
        send(
            &mut w,
            "setExceptionBreakpoints",
            json!({"filters":["uncaught"]}),
        );
        send(&mut w, "configurationDone", json!({}));
        let stopped = until(&|m| {
            m["event"] == "stopped" || m["event"] == "exited" || m["event"] == "terminated"
        });
        assert_eq!(
            stopped["event"], "stopped",
            "the program ended without stopping; breakpoint reply: {bp}"
        );
        let thread = stopped["body"]["threadId"].as_u64().unwrap_or(1);
        send(&mut w, "stackTrace", json!({"threadId": thread}));
        let st = until(&|m| m["command"] == "stackTrace");
        let top = &st["body"]["stackFrames"][0];
        assert_eq!(top["line"], 3, "{st}");
        assert_eq!(
            top["source"]["path"], "src/main.c",
            "repository-relative: {st}"
        );
        assert!(top["name"].as_str().unwrap_or("").contains("twice"), "{st}");
        send(&mut w, "continue", json!({"threadId": thread}));
        until(&|m| m["event"] == "exited" || m["event"] == "terminated");
        send(&mut w, "disconnect", json!({"terminateDebuggee": true}));
        drop(w);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut child = child.into_inner().unwrap();
        while matches!(child.try_wait(), Ok(None)) && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
        let _ = reader.join();
    }

    #[test]
    fn gdb_stops_at_a_breakpoint_in_c() {
        drive(Kind::Gdb);
    }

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

    #[test]
    fn lldb_stops_at_a_breakpoint_in_c() {
        drive(Kind::Lldb);
    }
}
