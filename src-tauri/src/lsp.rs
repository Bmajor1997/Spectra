//! Language servers for code intelligence beyond TypeScript and JavaScript.
//!
//! Spectra installs nothing. It can start a known language server that the
//! user already has on PATH, once Guardian's native dialog approves it for a
//! repository. The server speaks JSON-RPC over stdio; this module frames the
//! messages and relays a read-only subset between the server and the editor:
//!
//! - Only requests for reading code (hover, definition, references, symbols,
//!   signature help, completion) and document sync reach the server.
//! - Requests from the server are answered here, never by the editor: edits
//!   are refused (`workspace/applyEdit` returns `applied: false`), documents
//!   are not opened on its behalf, and configuration comes from this module.
//! - The editor's model URIs (`file:///<repoId>/<path>`) are rewritten to the
//!   repository's real location on the way out and back on the way in, so the
//!   web view never handles host paths. A document URI outside the repository
//!   is refused.
//! - Settings that would run project code (rust-analyzer build scripts,
//!   procedural macros and `cargo check` on save) are turned off.

use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Url};

/// A language server Spectra knows how to configure safely.
pub struct Server {
    pub id: &'static str,
    pub name: &'static str,
    program: &'static str,
    args: &'static [&'static str],
    /// Monaco language ids this server handles.
    pub languages: &'static [&'static str],
    /// What starting it may do, shown in the approval dialog and the editor.
    pub note: &'static str,
}

pub const SERVERS: &[Server] = &[
    Server {
        id: "pyright",
        name: "Pyright",
        program: "pyright-langserver",
        args: &["--stdio"],
        languages: &["python"],
        note: "Reads Python files in this repository and installed packages. It does not run project code.",
    },
    Server {
        id: "rust-analyzer",
        name: "rust-analyzer",
        program: "rust-analyzer",
        args: &[],
        languages: &["rust"],
        note: "Runs `cargo metadata` to load the workspace (which can download crates). Build scripts, procedural macros and check-on-save are turned off, so project code is not run.",
    },
    Server {
        id: "gopls",
        name: "gopls",
        program: "gopls",
        args: &[],
        languages: &["go"],
        note: "Runs the `go` command to load packages (which can download modules). It does not run project code.",
    },
    Server {
        id: "clangd",
        name: "clangd",
        program: "clangd",
        args: &[],
        languages: &["c", "cpp"],
        note: "Reads compile_commands.json if the repository has one. It does not run project code.",
    },
];

/// Methods the editor may send to a server: document sync and read-only queries.
const CLIENT_METHODS: &[&str] = &[
    "initialize",
    "initialized",
    "shutdown",
    "exit",
    "$/cancelRequest",
    "textDocument/didOpen",
    "textDocument/didChange",
    "textDocument/didClose",
    "textDocument/hover",
    "textDocument/definition",
    "textDocument/typeDefinition",
    "textDocument/references",
    "textDocument/documentHighlight",
    "textDocument/documentSymbol",
    "textDocument/signatureHelp",
    "textDocument/completion",
];
const MAX_FRAME: usize = 16 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    id: &'static str,
    name: &'static str,
    languages: &'static [&'static str],
    note: &'static str,
    /// Found on PATH (looked up only; nothing is executed).
    found: bool,
}

struct Session {
    repo_id: String,
    server: &'static str,
    stdin: Arc<Mutex<ChildStdin>>,
    child: Arc<Mutex<Child>>,
    map: UriMap,
}

impl Drop for Session {
    fn drop(&mut self) {
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        crate::proc::kill_tree(&mut child);
        let _ = child.wait();
        crate::proc::reaped(child.id());
    }
}

#[derive(Default)]
pub struct Sessions {
    next: AtomicU64,
    map: Mutex<HashMap<u64, Session>>,
}

/// Rewrites between the editor's model URIs and the repository's file URIs.
#[derive(Clone)]
struct UriMap {
    /// `file:///<repoId>/`
    model: String,
    /// `file:///real/root/` (with a trailing slash)
    host: String,
}

impl UriMap {
    fn new(repo_id: &str, root: &Path) -> Result<Self, String> {
        let host = Url::from_directory_path(root)
            .map_err(|_| "Repository path cannot be used by a language server")?;
        Ok(Self {
            model: format!("file:///{repo_id}/"),
            host: drive_letter(host.as_str()).into_owned(),
        })
    }
    fn outgoing(&self, v: &mut Value) {
        rewrite(v, &self.model, &self.host);
    }
    fn incoming(&self, v: &mut Value) {
        match v {
            Value::String(s) => {
                let norm = drive_letter(s);
                if let Some(rest) = norm.strip_prefix(&self.host) {
                    *s = format!("{}{rest}", self.model);
                }
            }
            Value::Array(a) => a.iter_mut().for_each(|x| self.incoming(x)),
            Value::Object(o) => o.values_mut().for_each(|x| self.incoming(x)),
            _ => {}
        }
    }
}

/// A Windows file URI in one spelling: servers built on vscode-uri (pyright,
/// typescript-language-server) send `file:///c%3A/Users/...`, while the host
/// root is `file:///C:/Users/...`. The drive letter is upper-cased and its
/// colon decoded; any other text is returned unchanged.
fn drive_letter(uri: &str) -> std::borrow::Cow<'_, str> {
    let Some(rest) = uri.strip_prefix("file:///") else {
        return uri.into();
    };
    let mut chars = rest.chars();
    let Some(letter) = chars.next().filter(char::is_ascii_alphabetic) else {
        return uri.into();
    };
    let after = &rest[1..];
    let tail = after
        .strip_prefix("%3A")
        .or_else(|| after.strip_prefix("%3a"))
        .or_else(|| after.strip_prefix(':'));
    match tail {
        Some(tail) if tail.is_empty() || tail.starts_with('/') => {
            format!("file:///{}:{tail}", letter.to_ascii_uppercase()).into()
        }
        _ => uri.into(),
    }
}

fn rewrite(v: &mut Value, from: &str, to: &str) {
    match v {
        Value::String(s) if s.starts_with(from) => *s = format!("{to}{}", &s[from.len()..]),
        Value::Array(a) => a.iter_mut().for_each(|x| rewrite(x, from, to)),
        Value::Object(o) => o.values_mut().for_each(|x| rewrite(x, from, to)),
        _ => {}
    }
}

fn server(id: &str) -> Result<&'static Server, String> {
    SERVERS
        .iter()
        .find(|s| s.id == id)
        .ok_or_else(|| "Unknown language server".into())
}

/// On Windows only real executables are started (no `.cmd` shims, which would go through cmd.exe).
fn locate(s: &Server) -> Option<PathBuf> {
    crate::agents::locate(s.program)
        .filter(|p| !cfg!(windows) || p.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")))
}

pub fn available() -> Vec<ServerInfo> {
    SERVERS
        .iter()
        .map(|s| ServerInfo {
            id: s.id,
            name: s.name,
            languages: s.languages,
            note: s.note,
            found: locate(s).is_some(),
        })
        .collect()
}

/// Settings each server is given, both at initialize and for `workspace/configuration`.
fn settings(server: &str) -> Value {
    match server {
        "rust-analyzer" => json!({
            "cargo": { "buildScripts": { "enable": false } },
            "procMacro": { "enable": false },
            "checkOnSave": false,
            "check": { "enable": false },
            "files": { "watcher": "server" }
        }),
        "pyright" => {
            json!({ "python": { "analysis": { "autoSearchPaths": true, "diagnosticMode": "openFilesOnly" } } })
        }
        _ => json!({}),
    }
}

/// Check one message from the editor and rewrite it for the server.
fn prepare(server: &str, map: &UriMap, mut msg: Value) -> Result<Value, String> {
    let method = msg
        .get("method")
        .and_then(Value::as_str)
        .ok_or("Only requests and notifications can be sent")?;
    if !CLIENT_METHODS.contains(&method) {
        return Err(format!("{method} is not allowed"));
    }
    if method == "initialize" {
        // The root and settings are decided here, not by the web view.
        let params = msg
            .get_mut("params")
            .and_then(Value::as_object_mut)
            .ok_or("Missing params")?;
        // Servers that support it exit when Spectra's process ends, even if it is killed
        // without closing their input.
        params.insert("processId".into(), json!(std::process::id()));
        params.insert("rootUri".into(), Value::String(map.host.clone()));
        params.insert("rootPath".into(), Value::Null);
        params.insert(
            "workspaceFolders".into(),
            json!([{ "uri": map.host, "name": "repository" }]),
        );
        params.insert("initializationOptions".into(), settings(server));
        return Ok(msg);
    }
    if let Some(uri) = msg
        .pointer("/params/textDocument/uri")
        .and_then(Value::as_str)
    {
        let rest = uri
            .strip_prefix(&map.model)
            .ok_or("Document is outside this repository")?;
        // Checked as decoded, as a URL parser reads it: `%2e%2e` is `..` and `%2f` is `/`.
        if !rest.split('/').all(|p| {
            decoded(p).is_some_and(|d| {
                !d.is_empty()
                    && d != b"."
                    && d != b".."
                    && !d.iter().any(|b| matches!(b, b'/' | b'\\' | b'\0'))
            })
        }) {
            return Err("Invalid document path".into());
        }
    }
    map.outgoing(&mut msg);
    Ok(msg)
}

/// A percent-encoded URI path segment as bytes; None when an escape is malformed.
fn decoded(segment: &str) -> Option<Vec<u8>> {
    let bytes = segment.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    Some(out)
}

/// Answer a request the server sent. None: it is a response or notification for the editor.
fn answer(server: &str, msg: &Value) -> Option<Value> {
    let id = msg.get("id")?.clone();
    let method = msg.get("method")?.as_str()?;
    let result = match method {
        "workspace/applyEdit" => {
            json!({ "applied": false, "failureReason": "Spectra does not apply language-server edits" })
        }
        "workspace/configuration" => {
            let all = settings(server);
            let items = msg
                .pointer("/params/items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            Value::Array(
                items
                    .iter()
                    .map(|item| {
                        let section = item.get("section").and_then(Value::as_str).unwrap_or("");
                        section
                            .split('.')
                            .filter(|p| !p.is_empty())
                            .try_fold(&all, |v, p| v.get(p))
                            .cloned()
                            .unwrap_or(Value::Null)
                    })
                    .collect(),
            )
        }
        "window/showDocument" => json!({ "success": false }),
        "window/workDoneProgress/create"
        | "client/registerCapability"
        | "client/unregisterCapability" => Value::Null,
        "workspace/workspaceFolders" => Value::Null,
        _ => {
            return Some(
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Not supported by Spectra" } }),
            )
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

pub(crate) fn write_frame(out: &mut impl Write, msg: &Value) -> std::io::Result<()> {
    let body = serde_json::to_vec(msg)?;
    write!(out, "Content-Length: {}\r\n\r\n", body.len())?;
    out.write_all(&body)?;
    out.flush()
}

/// Read one framed message. Ok(None) at end of stream.
pub(crate) fn read_frame(input: &mut impl BufRead) -> std::io::Result<Option<Value>> {
    let mut len: Option<usize> = None;
    loop {
        let mut line = String::new();
        if input.read_line(&mut line)? == 0 {
            return Ok(None);
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some(v) = line.strip_prefix("Content-Length:") {
            len = v.trim().parse().ok();
        }
    }
    let len = len
        .filter(|l| *l <= MAX_FRAME)
        .ok_or_else(|| std::io::Error::other("bad frame"))?;
    let mut body = vec![0; len];
    input.read_exact(&mut body)?;
    Ok(Some(serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Incoming {
    session: u64,
    message: Value,
}

pub fn start(
    app: &AppHandle,
    sessions: &Sessions,
    repo_id: &str,
    root: &Path,
    id: &str,
) -> Result<u64, String> {
    let s = server(id)?;
    let exe = locate(s).ok_or_else(|| {
        format!(
            "{} was not found on PATH. Spectra does not install language servers.",
            s.name
        )
    })?;
    {
        let map = sessions.map.lock().map_err(|_| "Lock unavailable")?;
        if let Some((sid, _)) = map
            .iter()
            .find(|(_, x)| x.repo_id == repo_id && x.server == s.id)
        {
            return Ok(*sid);
        }
    }
    let ask = crate::authorization::Ask {
        title: "Language server authorization required".into(),
        summary: format!("Spectra is requesting permission to start {} for code intelligence in this repository.", s.name),
        initiator: "You, from the editor".into(),
        action: format!("Start {} from PATH", s.name),
        why: "A language server is a program on your computer, so starting it needs your approval.".into(),
        resources: vec!["This repository's files".into(), "Installed packages and toolchains it reads".into()],
        risk: crate::authorization::Risk::High,
        execution: format!("Outside the sandbox. {}", s.note),
        privileges: "Your account's existing privileges. Spectra refuses its edits and relays only read-only requests.".into(),
        approve: "The server runs until you stop it or close Spectra.".into(),
        deny: "Nothing starts.".into(),
        policy: "Guardian C1: starting programs needs explicit authorization.".into(),
        quote: None,
        session: None,
        technical: vec![("Executable".into(), exe.display().to_string())],
    };
    crate::guardian::authorize_ask(app, root, "language-server", s.id, ask)?;
    let uris = UriMap::new(repo_id, root)?;
    let mut child = crate::proc::command(&exe)
        .args(s.args)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .inspect(crate::proc::guard)
        .map_err(|e| format!("Could not start {}: {e}", s.name))?;
    let stdin = Arc::new(Mutex::new(child.stdin.take().ok_or("No stdin")?));
    let stdout = child.stdout.take().ok_or("No stdout")?;
    let sid = sessions.next.fetch_add(1, Ordering::Relaxed) + 1;
    let child = Arc::new(Mutex::new(child));
    // Registered before the reader starts, so a server that exits at once is removed too.
    sessions.map.lock().map_err(|_| "Lock unavailable")?.insert(
        sid,
        Session {
            repo_id: repo_id.to_owned(),
            server: s.id,
            stdin: stdin.clone(),
            child,
            map: uris.clone(),
        },
    );
    let (reply, app2, server_id, map2) = (stdin.clone(), app.clone(), s.id, uris.clone());
    std::thread::spawn(move || {
        let mut input = BufReader::new(stdout);
        while let Ok(Some(mut msg)) = read_frame(&mut input) {
            if let Some(response) = answer(server_id, &msg) {
                let mut w = reply.lock().unwrap_or_else(|e| e.into_inner());
                if write_frame(&mut *w, &response).is_err() {
                    break;
                }
                continue;
            }
            map2.incoming(&mut msg);
            let _ = app2.emit(
                "lsp-message",
                Incoming {
                    session: sid,
                    message: msg,
                },
            );
        }
        // The server ended (stopped, crashed or exited): forget it so it can be started again.
        let ended = app2
            .state::<Sessions>()
            .map
            .lock()
            .ok()
            .and_then(|mut m| m.remove(&sid));
        drop(ended); // Reaps the process.
        let _ = app2.emit("lsp-exit", sid);
    });
    Ok(sid)
}

pub fn send(sessions: &Sessions, session: u64, message: Value) -> Result<(), String> {
    let (server, stdin, map) = {
        let map = sessions.map.lock().map_err(|_| "Lock unavailable")?;
        let s = map.get(&session).ok_or("Language server is not running")?;
        (s.server, s.stdin.clone(), s.map.clone())
    };
    let msg = prepare(server, &map, message)?;
    let mut w = stdin.lock().map_err(|_| "Lock unavailable")?;
    write_frame(&mut *w, &msg).map_err(|_| "Language server stopped".into())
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
    drop(removed); // Drop kills each process tree.
    Ok(())
}

impl Sessions {
    /// Stop every language server (on exit).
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

    fn map() -> UriMap {
        UriMap {
            model: "file:///r1/".into(),
            host: "file:///home/u/my%20repo/".into(),
        }
    }

    #[test]
    fn only_read_only_methods_reach_the_server() {
        let m = map();
        let ok = json!({"jsonrpc":"2.0","id":1,"method":"textDocument/hover","params":{"textDocument":{"uri":"file:///r1/src/a.py"},"position":{"line":0,"character":0}}});
        let out = prepare("pyright", &m, ok).unwrap();
        assert_eq!(
            out.pointer("/params/textDocument/uri").unwrap(),
            "file:///home/u/my%20repo/src/a.py"
        );
        for method in [
            "workspace/executeCommand",
            "textDocument/rename",
            "textDocument/formatting",
            "workspace/applyEdit",
        ] {
            assert!(
                prepare(
                    "pyright",
                    &m,
                    json!({"jsonrpc":"2.0","id":2,"method":method,"params":{}})
                )
                .is_err(),
                "{method}"
            );
        }
        // A response from the editor is never relayed (server requests are answered natively).
        assert!(prepare("pyright", &m, json!({"jsonrpc":"2.0","id":3,"result":null})).is_err());
    }

    #[test]
    fn documents_must_be_inside_the_repository() {
        let m = map();
        for uri in [
            "file:///etc/passwd",
            "file:///r2/a.py",
            "file:///r1/../x.py",
            "file:///r1//x.py",
            "file:///r1/%2e%2e/private.py",
            "file:///r1/%2E./private.py",
            "file:///r1/src/%2e/x.py",
            "file:///r1/a%2f..%2f..%2fx.py",
            "file:///r1/a%5c..%5cx.py",
            "file:///r1/a%00.py",
            "file:///r1/a%zz.py",
            "file:///r1/a%2",
        ] {
            let msg = json!({"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":uri,"languageId":"python","version":1,"text":""}}});
            assert!(prepare("pyright", &m, msg).is_err(), "{uri}");
        }
        let ok = json!({"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"file:///r1/my%20dir/a%2Bb.py","languageId":"python","version":1,"text":""}}});
        assert!(prepare("pyright", &m, ok).is_ok());
    }

    #[test]
    fn initialize_uses_native_root_and_safe_settings() {
        let m = map();
        let msg = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"rootUri":"file:///elsewhere/","initializationOptions":{"procMacro":{"enable":true}}}});
        let out = prepare("rust-analyzer", &m, msg).unwrap();
        assert_eq!(
            out.pointer("/params/rootUri").unwrap(),
            "file:///home/u/my%20repo/"
        );
        assert_eq!(
            out.pointer("/params/processId").unwrap(),
            &json!(std::process::id())
        );
        assert_eq!(
            out.pointer("/params/initializationOptions/procMacro/enable")
                .unwrap(),
            false
        );
        assert_eq!(
            out.pointer("/params/initializationOptions/cargo/buildScripts/enable")
                .unwrap(),
            false
        );
        assert_eq!(
            out.pointer("/params/initializationOptions/checkOnSave")
                .unwrap(),
            false
        );
    }

    #[test]
    fn server_requests_are_answered_without_edits() {
        let edit =
            json!({"jsonrpc":"2.0","id":7,"method":"workspace/applyEdit","params":{"edit":{}}});
        assert_eq!(
            answer("pyright", &edit)
                .unwrap()
                .pointer("/result/applied")
                .unwrap(),
            false
        );
        let show = json!({"jsonrpc":"2.0","id":8,"method":"window/showDocument","params":{"uri":"https://example.com"}});
        assert_eq!(
            answer("pyright", &show)
                .unwrap()
                .pointer("/result/success")
                .unwrap(),
            false
        );
        let config = json!({"jsonrpc":"2.0","id":9,"method":"workspace/configuration","params":{"items":[{"section":"procMacro"},{"section":"unknown"}]}});
        let reply = answer("rust-analyzer", &config).unwrap();
        assert_eq!(reply.pointer("/result/0/enable").unwrap(), false);
        assert!(reply.pointer("/result/1").unwrap().is_null());
        let unknown = json!({"jsonrpc":"2.0","id":10,"method":"workspace/somethingElse"});
        assert!(answer("pyright", &unknown).unwrap().get("error").is_some());
        // Notifications and responses go on to the editor.
        assert!(answer(
            "pyright",
            &json!({"jsonrpc":"2.0","method":"textDocument/publishDiagnostics","params":{}})
        )
        .is_none());
        assert!(answer("pyright", &json!({"jsonrpc":"2.0","id":1,"result":{}})).is_none());
    }

    #[test]
    fn incoming_uris_map_back_to_model_uris() {
        let mut msg = json!({"result":[{"uri":"file:///home/u/my%20repo/b.py"},{"uri":"file:///usr/lib/python3/os.py"}]});
        map().incoming(&mut msg);
        assert_eq!(msg.pointer("/result/0/uri").unwrap(), "file:///r1/b.py");
        assert_eq!(
            msg.pointer("/result/1/uri").unwrap(),
            "file:///usr/lib/python3/os.py"
        );
    }

    #[test]
    fn windows_drive_spellings_map_back_to_model_uris() {
        let map = UriMap {
            model: "file:///r1/".into(),
            host: drive_letter("file:///C:/Users/u/repo/").into_owned(),
        };
        let mut msg = json!({"result":[
            {"uri":"file:///c%3A/Users/u/repo/pkg/mod.py"},
            {"uri":"file:///C:/Users/u/repo/a.py"},
            {"uri":"file:///c:/Users/u/repo/b.py"},
            {"uri":"file:///d%3A/other/c.py"}
        ]});
        map.incoming(&mut msg);
        assert_eq!(
            msg.pointer("/result/0/uri").unwrap(),
            "file:///r1/pkg/mod.py"
        );
        assert_eq!(msg.pointer("/result/1/uri").unwrap(), "file:///r1/a.py");
        assert_eq!(msg.pointer("/result/2/uri").unwrap(), "file:///r1/b.py");
        assert_eq!(
            msg.pointer("/result/3/uri").unwrap(),
            "file:///d%3A/other/c.py"
        );
        // Unix paths and text that only looks like a drive are left alone.
        assert_eq!(drive_letter("file:///home/u/a.py"), "file:///home/u/a.py");
        assert_eq!(drive_letter("file:///ab:/x"), "file:///ab:/x");
    }

    #[test]
    fn frames_round_trip_and_refuse_oversized_lengths() {
        let mut buf = Vec::new();
        write_frame(&mut buf, &json!({"a":1})).unwrap();
        let mut r = std::io::Cursor::new(buf);
        assert_eq!(read_frame(&mut r).unwrap().unwrap(), json!({"a":1}));
        assert!(read_frame(&mut r).unwrap().is_none());
        let mut big =
            std::io::Cursor::new(format!("Content-Length: {}\r\n\r\n", MAX_FRAME + 1).into_bytes());
        assert!(read_frame(&mut big).is_err());
    }
}
