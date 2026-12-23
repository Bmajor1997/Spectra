//! Organization policy (master brief §36): an administrator-managed file that can
//! only make Guardian stricter.
//!
//! Every rule the file can express removes something (an agent, monitored runs,
//! session approvals, remote writes, agent settings changes, capacity). There
//! is no rule that adds a permission, so a policy cannot weaken a local
//! safeguard. A file that is present but cannot be trusted or understood
//! (unknown keys, wrong types, writable by non-administrators) does not fall
//! back to "no policy": it locks agent runs and the listed operations until an
//! administrator fixes it.
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value};

/// The agents a policy may name.
const AGENTS: [&str; 2] = ["claude-code", "codex"];

/// The agent family a run provider belongs to, for `allowedAgents`.
fn agent_of(provider: &str) -> Option<&'static str> {
    match provider {
        "claude-code" | "claude-cell" | "anthropic-api" => Some("claude-code"),
        "codex" | "codex-cell" | "openai-api" => Some("codex"),
        _ => None,
    }
}
/// Operations that write to a remote (Git push, GitHub pull request, reviewer).
pub const REMOTE_WRITES: [&str; 3] = ["push", "create-pr", "reviewer"];
const CAPACITIES: [usize; 4] = [1, 2, 3, 6];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgPolicy {
    /// "none", "active" or "locked" (present but not usable: everything below is denied).
    pub state: &'static str,
    /// Where it was read from.
    pub path: Option<String>,
    pub organization: Option<String>,
    /// Why a present policy could not be used.
    pub problem: Option<String>,
    pub max_concurrent_agents: Option<usize>,
    /// None: every supported agent.
    pub allowed_agents: Option<Vec<String>>,
    pub allow_monitored_runs: bool,
    pub allow_session_approvals: bool,
    pub allow_remote_writes: bool,
    pub allow_agent_settings_changes: bool,
}

impl Default for OrgPolicy {
    fn default() -> Self {
        OrgPolicy {
            state: "none",
            path: None,
            organization: None,
            problem: None,
            max_concurrent_agents: None,
            allowed_agents: None,
            allow_monitored_runs: true,
            allow_session_approvals: true,
            allow_remote_writes: true,
            allow_agent_settings_changes: true,
        }
    }
}

impl OrgPolicy {
    /// A present policy that cannot be used: deny everything it could restrict.
    pub fn locked(path: &Path, problem: String) -> Self {
        OrgPolicy {
            state: "locked",
            path: Some(path.display().to_string()),
            organization: None,
            problem: Some(problem),
            max_concurrent_agents: Some(1),
            allowed_agents: Some(Vec::new()),
            allow_monitored_runs: false,
            allow_session_approvals: false,
            allow_remote_writes: false,
            allow_agent_settings_changes: false,
        }
    }

    /// Parse a policy file's text. Unknown keys and wrong types are errors, so a
    /// misspelt restriction is never silently ignored.
    pub fn parse(text: &str) -> Result<Self, String> {
        let value: Value =
            serde_json::from_str(text).map_err(|e| format!("not valid JSON ({e})"))?;
        let Value::Object(map) = value else {
            return Err("not a JSON object".into());
        };
        let mut p = OrgPolicy {
            state: "active",
            ..OrgPolicy::default()
        };
        for (key, v) in &map {
            match key.as_str() {
                "version" => {
                    if v.as_u64() != Some(1) {
                        return Err("\"version\" must be 1".into());
                    }
                }
                "organization" => {
                    let name = v.as_str().ok_or("\"organization\" must be text")?;
                    if name.chars().count() > 80 || name.chars().any(char::is_control) {
                        return Err("\"organization\" must be at most 80 plain characters".into());
                    }
                    p.organization = Some(name.to_owned());
                }
                "maxConcurrentAgents" => {
                    let n = v
                        .as_u64()
                        .map(|n| n as usize)
                        .filter(|n| CAPACITIES.contains(n))
                        .ok_or("\"maxConcurrentAgents\" must be 1, 2, 3 or 6")?;
                    p.max_concurrent_agents = Some(n);
                }
                "allowedAgents" => {
                    let list = v.as_array().ok_or("\"allowedAgents\" must be a list")?;
                    let mut agents = Vec::new();
                    for a in list {
                        match a.as_str() {
                            Some(a) if AGENTS.contains(&a) => {
                                if !agents.iter().any(|x| x == a) {
                                    agents.push(a.to_owned());
                                }
                            }
                            _ => {
                                return Err(
                                    "\"allowedAgents\" may list only \"claude-code\" and \"codex\""
                                        .into(),
                                )
                            }
                        }
                    }
                    p.allowed_agents = Some(agents);
                }
                "allowMonitoredRuns" => p.allow_monitored_runs = flag(&map, key)?,
                "allowSessionApprovals" => p.allow_session_approvals = flag(&map, key)?,
                "allowRemoteWrites" => p.allow_remote_writes = flag(&map, key)?,
                "allowAgentSettingsChanges" => p.allow_agent_settings_changes = flag(&map, key)?,
                other => return Err(format!("unknown setting \"{other}\"")),
            }
        }
        if !map.contains_key("version") {
            return Err("\"version\": 1 is required".into());
        }
        Ok(p)
    }

    /// Read the policy at `path`. A missing file is "no policy"; anything else
    /// that goes wrong locks.
    pub fn load(path: &Path) -> Self {
        match std::fs::symlink_metadata(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return OrgPolicy::default(),
            Err(e) => return OrgPolicy::locked(path, format!("could not be read ({e})")),
            Ok(m) if !m.is_file() => {
                return OrgPolicy::locked(path, "is not a regular file".into())
            }
            Ok(_) => {}
        }
        if let Err(problem) = administrator_only(path) {
            return OrgPolicy::locked(path, problem);
        }
        let text = match std::fs::read(path) {
            Ok(b) if b.len() <= 64 * 1024 => String::from_utf8_lossy(&b).into_owned(),
            Ok(_) => return OrgPolicy::locked(path, "is larger than 64 KiB".into()),
            Err(e) => return OrgPolicy::locked(path, format!("could not be read ({e})")),
        };
        match OrgPolicy::parse(&text) {
            Ok(mut p) => {
                p.path = Some(path.display().to_string());
                p
            }
            Err(problem) => OrgPolicy::locked(path, problem),
        }
    }

    /// The concurrent-run ceiling after the policy: never above `local`.
    pub fn capacity(&self, local: usize) -> usize {
        self.max_concurrent_agents.map_or(local, |m| local.min(m))
    }

    /// Why the policy refuses a run of `provider` (isolated or monitored), if it does.
    pub fn refuses_run(&self, provider: &str, isolated: bool) -> Option<String> {
        if let Some(problem) = &self.problem {
            return Some(format!(
                "Organization policy cannot be used ({problem}); agent runs are locked"
            ));
        }
        if let Some(allowed) = &self.allowed_agents {
            // Every way Spectra runs an agent counts as that agent: a
            // controlled task (`*-cell`) and a cloud review (`*-api`) too.
            let Some(agent) = agent_of(provider) else {
                return Some(format!(
                    "Organization policy lists allowed agents; {provider} is not one Spectra knows"
                ));
            };
            if !allowed.iter().any(|a| a == agent) {
                let name = if agent == "codex" {
                    "Codex"
                } else {
                    "Claude Code"
                };
                return Some(format!("Organization policy does not allow {name} runs"));
            }
        }
        if !isolated && !self.allow_monitored_runs {
            return Some(
                "Organization policy allows only isolated runs, not monitored ones".into(),
            );
        }
        None
    }

    /// Why the policy refuses a Guardian operation, if it does.
    pub fn refuses_operation(&self, op: &str) -> Option<String> {
        let locked = self.problem.is_some();
        if REMOTE_WRITES.contains(&op) && !self.allow_remote_writes {
            return Some(if locked {
                "Organization policy cannot be used; remote writes are locked".into()
            } else {
                "Organization policy does not allow remote writes".into()
            });
        }
        if op == "integration" && !self.allow_agent_settings_changes {
            return Some(if locked {
                "Organization policy cannot be used; agent settings changes are locked".into()
            } else {
                "Organization policy does not allow changing agent settings".into()
            });
        }
        None
    }

    /// The rules in plain words, for the Security Policies view.
    pub fn rules(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(n) = self.max_concurrent_agents {
            out.push(format!(
                "At most {n} concurrent agent run{}",
                if n == 1 { "" } else { "s" }
            ));
        }
        match self.allowed_agents.as_deref() {
            Some([]) => out.push("No agent may run".into()),
            Some(list) => out.push(format!("Only {} may run", list.join(" and "))),
            None => {}
        }
        if !self.allow_monitored_runs {
            out.push("Only isolated runs: monitored (unsandboxed) runs are refused".into());
        }
        if !self.allow_session_approvals {
            out.push(
                "Guardian asks every time: \"Approve for this session\" is not offered".into(),
            );
        }
        if !self.allow_remote_writes {
            out.push("No remote writes (push, pull requests, reviewers)".into());
        }
        if !self.allow_agent_settings_changes {
            out.push("Agent settings (hooks) cannot be changed from Spectra".into());
        }
        out
    }
}

fn flag(map: &Map<String, Value>, key: &str) -> Result<bool, String> {
    map[key]
        .as_bool()
        .ok_or_else(|| format!("\"{key}\" must be true or false"))
}

/// Where administrators put the policy on this operating system.
pub fn system_path() -> Option<PathBuf> {
    if cfg!(windows) {
        std::env::var_os("ProgramData")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .map(|p| p.join("Spectra").join("policy.json"))
    } else if cfg!(target_os = "macos") {
        Some(PathBuf::from(
            "/Library/Application Support/Spectra/policy.json",
        ))
    } else {
        Some(PathBuf::from("/etc/spectra/policy.json"))
    }
}

/// On Unix, the file and its folder must belong to root and be writable by
/// root only, so a user (or an agent running as that user) cannot replace or
/// remove the policy. On Windows the default ProgramData permissions are relied
/// on and not checked.
fn administrator_only(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let check = |p: &Path, what: &str| -> Result<(), String> {
            let m = std::fs::metadata(p).map_err(|e| format!("{what} could not be read ({e})"))?;
            if m.uid() != 0 || m.mode() & 0o022 != 0 {
                return Err(format!(
                    "{what} must belong to root and be writable by root only"
                ));
            }
            Ok(())
        };
        check(path, "the file")?;
        check(path.parent().ok_or("no folder")?, "its folder")?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_policy_restricts_everything_it_names() {
        let p = OrgPolicy::parse(
            r#"{"version":1,"organization":"Acme","maxConcurrentAgents":2,"allowedAgents":["codex"],
                "allowMonitoredRuns":false,"allowSessionApprovals":false,"allowRemoteWrites":false,
                "allowAgentSettingsChanges":false}"#,
        )
        .unwrap();
        assert_eq!(p.state, "active");
        assert_eq!(p.capacity(6), 2);
        assert_eq!(p.capacity(1), 1);
        assert!(p.refuses_run("claude-code", true).is_some());
        assert!(p.refuses_run("codex", false).is_some());
        assert!(p.refuses_run("codex", true).is_none());
        assert!(p.refuses_operation("push").is_some());
        assert!(p.refuses_operation("integration").is_some());
        assert!(p.refuses_operation("save").is_none());
        assert_eq!(p.rules().len(), 6);
    }

    #[test]
    fn no_setting_can_loosen_anything() {
        // Every setting at its most permissive value equals having no policy,
        // apart from naming the organization.
        let p = OrgPolicy::parse(
            r#"{"version":1,"maxConcurrentAgents":6,"allowedAgents":["claude-code","codex"],
                "allowMonitoredRuns":true,"allowSessionApprovals":true,"allowRemoteWrites":true,
                "allowAgentSettingsChanges":true}"#,
        )
        .unwrap();
        for local in [1, 2, 3, 6] {
            assert_eq!(p.capacity(local), local);
            assert!(p.capacity(local) <= OrgPolicy::default().capacity(local));
        }
        for (provider, isolated) in [("claude-code", true), ("codex", false)] {
            assert!(p.refuses_run(provider, isolated).is_none());
        }
        for provider in ["claude-cell", "anthropic-api", "codex-cell", "openai-api"] {
            assert!(p.refuses_run(provider, true).is_none());
        }
        for op in ["push", "integration", "save", "commit"] {
            assert!(p.refuses_operation(op).is_none());
        }
        // Operations Guardian refuses on its own stay refused: the policy is
        // consulted in addition to Guardian, never instead of it.
        assert!(p.refuses_operation("unknown-op").is_none());
    }

    #[test]
    fn misspelt_or_malformed_policies_are_errors() {
        for bad in [
            "{}",
            r#"{"version":2}"#,
            r#"{"version":1,"allowRemoteWrite":false}"#,
            r#"{"version":1,"maxConcurrentAgents":4}"#,
            r#"{"version":1,"maxConcurrentAgents":"2"}"#,
            r#"{"version":1,"allowedAgents":["claude"]}"#,
            r#"{"version":1,"allowMonitoredRuns":"no"}"#,
            "[]",
            "not json",
        ] {
            assert!(OrgPolicy::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_policy_that_cannot_be_used_locks() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("policy.json");
        assert_eq!(OrgPolicy::load(&f).state, "none");
        std::fs::write(&f, r#"{"version":1,"allowRemoteWrite":false}"#).unwrap();
        let p = OrgPolicy::load(&f);
        assert_eq!(p.state, "locked");
        assert!(p.refuses_run("claude-code", true).is_some());
        assert!(p.refuses_operation("push").is_some());
        assert!(p.refuses_operation("integration").is_some());
        assert!(!p.allow_session_approvals);
        assert_eq!(p.capacity(6), 1);
    }

    /// A temporary file belongs to the test's user, so on Unix (unless the
    /// test runs as root) even a valid policy there is not trusted.
    #[cfg(unix)]
    #[test]
    fn a_policy_users_could_change_is_not_trusted() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("policy.json");
        std::fs::write(&f, r#"{"version":1,"allowRemoteWrites":false}"#).unwrap();
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o666)).unwrap();
        let p = OrgPolicy::load(&f);
        assert_eq!(p.state, "locked");
        assert!(p.problem.unwrap().contains("writable by root only"));
    }

    #[test]
    fn allowed_agents_covers_controlled_tasks_and_cloud_reviews() {
        let only_codex = OrgPolicy::parse(r#"{"version":1,"allowedAgents":["codex"]}"#).unwrap();
        for provider in [
            "claude-code",
            "claude-cell",
            "anthropic-api",
            "someone-else",
        ] {
            assert!(
                only_codex.refuses_run(provider, true).is_some(),
                "{provider}"
            );
        }
        for provider in ["codex", "codex-cell", "openai-api"] {
            assert!(
                only_codex.refuses_run(provider, true).is_none(),
                "{provider}"
            );
        }
        let none = OrgPolicy::parse(r#"{"version":1,"allowedAgents":[]}"#).unwrap();
        for provider in ["claude-cell", "codex-cell", "anthropic-api", "openai-api"] {
            assert!(none.refuses_run(provider, true).is_some(), "{provider}");
        }
    }
}
