//! Disposable coding workspace. Docker receives bytes on stdin, never a host mount.
use super::{controlled::suspicious, protected, sensitive};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::process::{Command, Stdio};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Codex,
    Claude,
}
impl Agent {
    pub fn identity(self) -> &'static str {
        match self {
            Self::Codex => "codex-cell",
            Self::Claude => "claude-cell",
        }
    }
    pub fn endpoint(self) -> &'static str {
        match self {
            Self::Codex => "https://api.openai.com/v1/responses",
            Self::Claude => "https://api.anthropic.com/v1/messages",
        }
    }
}

pub fn validate(path: &str, source: &str, goal: &str) -> Result<(), String> {
    if protected(path)
        || !path.ends_with(".py")
        || path.len() > 220
        || path.split('/').any(|s| {
            s.is_empty()
                || s.starts_with('.')
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        })
        || source.len() > 16384
        || source.trim().is_empty()
        || goal.trim().is_empty()
        || goal.len() > 320
        || [source, goal].iter().any(|s| sensitive(s) || suspicious(s))
    {
        return Err("Use a plain, cleared Python file up to 16 KiB and a short objective. Protected paths and suspicious content are blocked.".into());
    }
    Ok(())
}

pub fn configure(cmd: &mut Command, image: &str, cid: &std::path::Path) -> Result<(), String> {
    if !image
        .strip_prefix("sha256:")
        .is_some_and(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Expected an immutable local image ID".into());
    }
    cmd.args([
        "create",
        "--rm",
        "--pull=never",
        "--network=none",
        "--read-only",
        "--user=10001:10001",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--memory=768m",
        "--memory-swap=768m",
        "--cpus=1",
        "--pids-limit=48",
        "--ulimit",
        "nofile=128:128",
        "--ulimit",
        "fsize=16777216:16777216",
        "--tmpfs",
        "/work:rw,noexec,nosuid,nodev,size=32m,mode=1777",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777",
        "--log-driver=none",
        "--cidfile",
    ])
    .arg(cid)
    .args([
        "-i",
        "--entrypoint",
        "python3",
        image,
        "-I",
        "-B",
        "-c",
        include_str!("worker.py"),
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Frame {
    Call(Value),
    Candidate(String),
}

pub fn body(agent: Agent, mut input: Value) -> Result<String, String> {
    let denied = "Unsupported provider request";
    let obj = input.as_object_mut().ok_or(denied)?;
    let model = match agent {
        Agent::Codex => "gpt-5.2-codex",
        Agent::Claude => "claude-sonnet-4-6",
    };
    if obj.get("model").and_then(Value::as_str) != Some(model) {
        return Err(denied.into());
    }
    // Codex 0.179 advertises a user channel. Never delegate approvals to it.
    if agent == Agent::Codex {
        if let Some(tools) = obj.get_mut("tools").and_then(Value::as_array_mut) {
            tools.retain(|t| t["type"] != "namespace" || t["name"] != "message_user");
        }
    }
    if let Some(tools) = obj.get("tools") {
        for tool in tools.as_array().ok_or(denied)? {
            match agent {
                Agent::Codex
                    if matches!(
                        tool["type"].as_str(),
                        Some("function" | "custom" | "local_shell")
                    ) => {}
                Agent::Claude
                    if tool.get("type").is_none()
                        && matches!(tool["name"].as_str(), Some("Read" | "Edit")) => {}
                _ => return Err(denied.into()),
            }
        }
    }
    if agent == Agent::Codex {
        obj.remove("tools");
    }
    // Only forward ordinary model input. Never pass provider-side session,
    // hosted tool, callback, attachment or remote resource capabilities.
    obj.retain(|key, _| match agent {
        Agent::Codex => matches!(
            key.as_str(),
            "model" | "tools" | "instructions" | "input" | "stream" | "parallel_tool_calls"
        ),
        Agent::Claude => matches!(
            key.as_str(),
            "model" | "tools" | "system" | "messages" | "stream"
        ),
    });
    if !local_content(&Value::Object(obj.clone())) {
        return Err(denied.into());
    }
    match agent {
        Agent::Codex => {
            obj.insert("store".into(), json!(false));
            obj.insert("max_output_tokens".into(), json!(2048));
        }
        Agent::Claude => {
            obj.insert("max_tokens".into(), json!(2048));
        }
    }
    let encoded = input.to_string();
    if encoded.len() > 131072
        || [
            "sk-proj-",
            "ghp_",
            "sk-ant-",
            "github_pat_",
            "-----BEGIN PRIVATE KEY",
        ]
        .iter()
        .any(|m| encoded.contains(m))
    {
        return Err(denied.into());
    }
    Ok(encoded)
}

/// Reject aliases through any ancestor, including directory junctions.
pub fn verify_path(root: &std::path::Path, relative: &str) -> Result<(), String> {
    validate(relative, "pass", "inspect")?;
    let mut path = root.to_path_buf();
    for part in relative.split('/') {
        path.push(part);
        let meta = path
            .symlink_metadata()
            .map_err(|_| "Unavailable task file")?;
        if meta.is_symlink() {
            return Err("No links in controlled paths".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("No reparse points in controlled paths".into());
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.is_file() && meta.nlink() != 1 {
                return Err("No hardlinks in controlled paths".into());
            }
        }
    }
    if path.canonicalize().ok().as_ref() != Some(&path) {
        return Err("Noncanonical task path".into());
    }
    Ok(())
}

fn local_content(v: &Value) -> bool {
    match v {
        Value::Array(a) => a.iter().all(local_content),
        Value::Object(o) => o.iter().all(|(k, v)| {
            !matches!(
                k.as_str(),
                "file_id"
                    | "image_url"
                    | "file_url"
                    | "container_id"
                    | "server_url"
                    | "item_reference"
            ) && !(k == "type"
                && matches!(
                    v.as_str(),
                    Some(
                        "item_reference"
                            | "document"
                            | "image"
                            | "input_file"
                            | "input_image"
                            | "file"
                            | "url"
                    )
                ))
                && local_content(v)
        }),
        _ => true,
    }
}
