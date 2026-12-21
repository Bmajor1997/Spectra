//! Debugging Python programs through debugpy's Debug Adapter Protocol adapter.
//!
//! Spectra installs nothing and is not a debugger itself: it starts
//! `python -m debugpy.adapter` from the Python on PATH, once Guardian's native
//! dialog approves running the chosen program, and relays a subset of the
//! protocol between the adapter and the editor:
//!
//! - The launch configuration is built here: the program is a `.py` file inside
//!   the repository, the working directory is the repository root, output goes
//!   to the debug console, and no arguments, environment or interpreter come
//!   from the web view.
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
const EXCEPTION_FILTERS: &[&str] = &["raised", "uncaught", "userUnhandled"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebuggerInfo {
    /// A Python interpreter was found on PATH (looked up only; nothing is executed).
    python: Option<String>,
}

struct Session {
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

pub fn available() -> DebuggerInfo {
    DebuggerInfo {
        python: python().map(|p| p.display().to_string()),
    }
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
            // Windows paths may differ only in case (drive letters especially).
            if !cfg!(windows) {
                return None;
            }
            let (r, s) = (root.to_str()?.to_lowercase(), path.to_lowercase());
            let rest = s
                .strip_prefix(r.trim_end_matches('\\'))?
                .strip_prefix('\\')?;
            let at = path.len() - rest.len();
            Some(path[at..].replace('\\', "/")).filter(|x| components(x).is_some())
        })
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

/// Check one request from the editor and rewrite it for the adapter.
fn prepare(root: &Path, program: &Path, mut msg: Value) -> Result<Value, String> {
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
            a.insert("adapterID".into(), json!("python"));
            a.insert("clientID".into(), json!("spectra"));
            a.insert("pathFormat".into(), json!("path"));
            a.insert("supportsRunInTerminalRequest".into(), json!(false));
            a.insert("supportsStartDebuggingRequest".into(), json!(false));
        }
        "launch" => {
            // Decided here, not by the web view.
            *args(&mut msg)? = launch(root, program);
        }
        "setBreakpoints" => {
            let a = args(&mut msg)?;
            let rel = a
                .get("source")
                .and_then(|x| x.get("path"))
                .and_then(Value::as_str)
                .ok_or("Missing source path")?;
            let path = confine(root, rel)?;
            a.insert(
                "source".into(),
                json!({ "path": path.to_string_lossy(), "name": path.file_name().map(|n| n.to_string_lossy()) }),
            );
            // Conditions and log messages are Python expressions: they are not sent.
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
                        .filter(|x| x.as_str().is_some_and(|s| EXCEPTION_FILTERS.contains(&s)))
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

fn launch(root: &Path, program: &Path) -> Map<String, Value> {
    let v = json!({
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
    });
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

pub fn start(
    app: &AppHandle,
    sessions: &Sessions,
    repo_id: &str,
    root: &Path,
    program: &str,
) -> Result<u64, String> {
    let python = python().ok_or("Python was not found on PATH.")?;
    if !program.ends_with(".py") {
        return Err("Only Python files can be debugged".into());
    }
    let path = confine(root, program)?;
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
    let ask = crate::authorization::Ask {
        title: "Debugger authorization required".into(),
        summary: format!("Spectra is requesting permission to debug \u{201c}{name}\u{201d} using the local Python environment."),
        initiator: "You, from the editor".into(),
        action: format!("Run {program} under debugpy and stop at your breakpoints"),
        why: "Debugging runs the program, and running repository code needs your approval.".into(),
        resources: vec![
            format!("{program} and the code it imports"),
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
            ("Interpreter".into(), python.display().to_string()),
            ("Adapter".into(), "python -m debugpy.adapter".into()),
            ("Program".into(), path.display().to_string()),
        ],
    };
    crate::guardian::authorize_ask(app, root, "debugger", program, ask)?;
    let flag = flags_for(&python, root).ok_or_else(|| {
        format!(
            "debugpy is not installed for {}. Spectra does not install it (pip install debugpy).",
            python.display()
        )
    })?;
    let mut child = crate::proc::command(&python)
        .args([flag, "-m", "debugpy.adapter"])
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .inspect(crate::proc::guard)
        .map_err(|e| format!("Could not start debugpy: {e}"))?;
    let stdin = Arc::new(Mutex::new(child.stdin.take().ok_or("No stdin")?));
    let stdout = child.stdout.take().ok_or("No stdout")?;
    let sid = sessions.next.fetch_add(1, Ordering::Relaxed) + 1;
    let debuggee = Arc::new(Mutex::new(None));
    // Registered before the reader starts, so an adapter that exits at once is removed too.
    sessions.map.lock().map_err(|_| "Lock unavailable")?.insert(
        sid,
        Session {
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
        while let Ok(Some(msg)) = read_frame(&mut input) {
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
        drop(ended); // Stops the program and reaps the adapter.
        let _ = app2.emit("dap-exit", sid);
    });
    Ok(sid)
}

pub fn send(sessions: &Sessions, session: u64, message: Value) -> Result<(), String> {
    let (root, program, stdin) = {
        let map = sessions.map.lock().map_err(|_| "Lock unavailable")?;
        let s = map.get(&session).ok_or("Debug session is not running")?;
        (s.root.clone(), s.program.clone(), s.stdin.clone())
    };
    let msg = prepare(&root, &program, message)?;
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
}
