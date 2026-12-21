//! Agent connection centre (master brief §32): what Spectra can tell about each
//! supported CLI without running it or reading its credentials.
//!
//! Discovery never executes a program found on PATH, so the version is read
//! only from the install layout (an npm package's `package.json`, or the
//! native Claude Code installer's `versions/<version>` file). Anything else is
//! reported as not determined rather than guessed.
use std::path::{Path, PathBuf};

use serde::Serialize;
use spectra_agents::AgentKind;

use crate::agents;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    agent: AgentKind,
    found: bool,
    /// Where the CLI was found, with the home folder shortened to `~`.
    location: Option<String>,
    version: Option<String>,
    /// How the version was read: "npm package" or "install folder".
    version_source: Option<&'static str>,
    /// Whether Guardian's offline profile would accept this executable.
    offline_ready: bool,
    offline_reason: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connections {
    agents: Vec<Connection>,
    /// The offline profile exists here (Linux with bubblewrap).
    offline_available: bool,
    os: &'static str,
}

fn package(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::ClaudeCode => "@anthropic-ai/claude-code",
        AgentKind::Codex => "@openai/codex",
    }
}

/// The version of a CLI from its install layout, without running it.
fn installed_version(located: &Path, pkg: &str) -> Option<(String, &'static str)> {
    let real = located.canonicalize().ok()?;
    // npm: the bin link resolves into the package (`…/<pkg>/cli.js`, `…/<pkg>/bin/codex.js`).
    for dir in real.ancestors().skip(1).take(3) {
        if let Some(v) = package_version(&dir.join("package.json"), pkg) {
            return Some((v, "npm package"));
        }
    }
    // npm on Windows: a `.cmd` shim next to `node_modules/<pkg>`.
    if let Some(dir) = located.parent() {
        let mut p = dir.join("node_modules");
        p.extend(pkg.split('/'));
        if let Some(v) = package_version(&p.join("package.json"), pkg) {
            return Some((v, "npm package"));
        }
    }
    // Claude Code's native installer: `…/claude/versions/<version>`.
    let parent = real.parent()?;
    if parent.file_name()? == "versions" {
        let name = real.file_name()?.to_str()?;
        let name = name.strip_suffix(".exe").unwrap_or(name);
        if is_version(name) {
            return Some((name.to_string(), "install folder"));
        }
    }
    None
}

fn package_version(file: &Path, pkg: &str) -> Option<String> {
    let meta = std::fs::metadata(file).ok()?;
    if !meta.is_file() || meta.len() > 256 * 1024 {
        return None;
    }
    let json: serde_json::Value = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    if json.get("name")?.as_str()? != pkg {
        return None;
    }
    let v = json.get("version")?.as_str()?;
    is_version(v).then(|| v.to_string())
}

fn is_version(s: &str) -> bool {
    let core = s.split(['-', '+']).next().unwrap_or("");
    let parts: Vec<_> = core.split('.').collect();
    s.len() <= 64
        && parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
}

fn shorten(p: &Path) -> String {
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        if let Ok(rest) = p.strip_prefix(PathBuf::from(home)) {
            return Path::new("~").join(rest).display().to_string();
        }
    }
    p.display().to_string()
}

/// Mirrors the check in `spectra_core::guardian::isolation::offline`.
fn offline_check(located: &Path, available: bool) -> (bool, String) {
    if !available {
        return (
            false,
            if cfg!(target_os = "linux") {
                "The offline profile needs bubblewrap at /usr/bin/bwrap, which is not installed."
                    .into()
            } else {
                "The offline profile runs only on Linux.".into()
            },
        );
    }
    match located.canonicalize() {
        Ok(real) if real.starts_with("/usr/bin") => (true, "Installed under /usr/bin, so the offline profile can start it.".into()),
        Ok(real) => (
            false,
            format!(
                "Installed at {}. The offline profile starts only system binaries under /usr/bin, so this CLI can run in monitored mode only.",
                shorten(&real)
            ),
        ),
        Err(_) => (false, "The executable could not be resolved.".into()),
    }
}

pub fn offline_available() -> bool {
    cfg!(target_os = "linux") && Path::new("/usr/bin/bwrap").is_file()
}

pub fn read() -> Connections {
    let available = offline_available();
    let agents = [AgentKind::ClaudeCode, AgentKind::Codex]
        .into_iter()
        .map(|agent| {
            let located = agents::locate(agents::program(agent));
            let (version, version_source) = located
                .as_deref()
                .and_then(|p| installed_version(p, package(agent)))
                .map_or((None, None), |(v, s)| (Some(v), Some(s)));
            let (offline_ready, offline_reason) = match &located {
                Some(p) => offline_check(p, available),
                None => (false, "Not installed.".into()),
            };
            Connection {
                agent,
                found: located.is_some(),
                location: located.as_deref().map(shorten),
                version,
                version_source,
                offline_ready,
                offline_reason,
            }
        })
        .collect();
    Connections {
        agents,
        offline_available: available,
        os: std::env::consts::OS,
    }
}

#[tauri::command]
pub async fn agent_connections() -> Result<Connections, String> {
    tauri::async_runtime::spawn_blocking(read)
        .await
        .map_err(|_| "Agent connections could not be read".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("spectra-conn-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn version_comes_from_the_npm_package_the_bin_resolves_into() {
        let root = temp("npm");
        let pkg = root.join("lib/node_modules/@anthropic-ai/claude-code");
        std::fs::create_dir_all(&pkg).unwrap();
        std::fs::write(pkg.join("cli.js"), "").unwrap();
        std::fs::write(
            pkg.join("package.json"),
            r#"{"name":"@anthropic-ai/claude-code","version":"2.1.4"}"#,
        )
        .unwrap();
        let got = installed_version(&pkg.join("cli.js"), "@anthropic-ai/claude-code");
        assert_eq!(got, Some(("2.1.4".into(), "npm package")));
        // Another package's manifest is never taken for the CLI's.
        assert_eq!(
            installed_version(&pkg.join("cli.js"), "@openai/codex"),
            None
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn version_comes_from_the_native_installer_folder_or_not_at_all() {
        let root = temp("native");
        let versions = root.join("claude/versions");
        std::fs::create_dir_all(&versions).unwrap();
        std::fs::write(versions.join("2.1.353"), "").unwrap();
        std::fs::write(versions.join("latest"), "").unwrap();
        let pkg = "@anthropic-ai/claude-code";
        assert_eq!(
            installed_version(&versions.join("2.1.353"), pkg),
            Some(("2.1.353".into(), "install folder"))
        );
        assert_eq!(installed_version(&versions.join("latest"), pkg), None);
        std::fs::write(root.join("claude-bin"), "").unwrap();
        assert_eq!(installed_version(&root.join("claude-bin"), pkg), None);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn versions_are_plain_semver() {
        assert!(is_version("0.46.0"));
        assert!(is_version("1.0.0-alpha.3"));
        assert!(!is_version("1.2"));
        assert!(!is_version("1.2.x"));
        assert!(!is_version("1.2.3; rm -rf"));
    }

    #[test]
    fn offline_needs_the_profile_and_a_system_binary() {
        let (ok, why) = offline_check(Path::new("/nonexistent/claude"), false);
        assert!(!ok && !why.is_empty());
        let dir = temp("offline");
        std::fs::write(dir.join("claude"), "").unwrap();
        let (ok, why) = offline_check(&dir.join("claude"), true);
        assert!(!ok);
        assert!(why.contains("monitored mode only"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
