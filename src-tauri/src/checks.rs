//! Verification checks: a command the user typed (a type checker, linter,
//! build or test runner), run in the repository root when the user presses
//! Run, with its output parsed into located diagnostics.
//!
//! * Commands never come from repository content: the user types them, and
//!   Spectra stores them per repository in its own settings.
//! * One program runs, without a shell: arguments are split like a shell
//!   would split words, but pipes, redirection, `;`, `&&` and substitutions
//!   are refused, so nothing in the command is interpreted twice.
//! * A run is stopped by the user's Stop or after `TIMEOUT`, with every
//!   process it started (see `proc.rs`).

use crate::agents::locate;
use crate::registry::RepoId;
use serde::Serialize;
use spectra_core::diagnostics::{parse_output, Diagnostic};

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const MAX_COMMAND: usize = 1000;
const TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// How long output pipes may stay open after the check exits (a leftover
/// background process) before its process group is ended.
const LINGER: Duration = Duration::from_secs(10);
/// Output kept per stream for parsing.
const MAX_OUTPUT: usize = 8 * 1024 * 1024;
/// Output returned to the interface as evidence (characters, from the end).
const MAX_EVIDENCE: usize = 20_000;

#[derive(Default)]
pub struct Checks {
    next: AtomicU64,
    pub(crate) children: crate::proc::Children,
    cancelled: Mutex<std::collections::HashSet<u64>>,
    /// The repository (worktree) key each running check works in.
    places: Mutex<std::collections::HashMap<u64, String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CheckEnded {
    run_id: u64,
    repo_id: RepoId,
    command: String,
    /// `None` when the process was killed (stopped or timed out).
    exit_code: Option<i32>,
    timed_out: bool,
    duration_ms: u64,
    diagnostics: Vec<Diagnostic>,
    diagnostics_incomplete: bool,
    /// The end of the combined output (stdout, then stderr).
    output: String,
    output_truncated: bool,
    /// When the output was a security scanner's report: which scanner.
    scanner: Option<ScannerReport>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ScannerReport {
    tool: String,
    findings: usize,
    /// Findings the report placed outside the repository or nowhere.
    unplaced: usize,
}

/// Split a command line into words. Quotes group words; shell operators are
/// refused because there is no shell to interpret them.
pub fn split_command(cmd: &str) -> Result<Vec<String>, String> {
    let cmd = cmd.trim();
    if cmd.is_empty() {
        return Err("type a command to run".into());
    }
    if cmd.chars().count() > MAX_COMMAND {
        return Err(format!(
            "the command is longer than {MAX_COMMAND} characters"
        ));
    }
    let mut words = Vec::new();
    let mut cur = String::new();
    let mut in_word = false;
    let mut quote: Option<char> = None;
    let mut chars = cmd.chars().peekable();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), c) => cur.push(c),
            (None, '"' | '\'') => {
                quote = Some(c);
                in_word = true;
            }
            (None, c) if c.is_whitespace() => {
                if in_word {
                    words.push(std::mem::take(&mut cur));
                    in_word = false;
                }
            }
            (None, '|' | '&' | ';' | '<' | '>' | '`') => {
                return Err("Spectra runs one program without a shell: pipes, redirection, `;` and `&&` are not available. Put several steps in a script and run that.".into())
            }
            (None, '$') if chars.peek() == Some(&'(') => {
                return Err("command substitution is not available: Spectra runs one program without a shell".into())
            }
            (None, c) => {
                cur.push(c);
                in_word = true;
            }
        }
    }
    if quote.is_some() {
        return Err("a quote is not closed".into());
    }
    if in_word {
        words.push(cur);
    }
    Ok(words)
}

/// The program to run: a path relative to the repository (`./scripts/x`), or
/// a name found on PATH (`npm` → `npm.cmd` on Windows).
fn program(root: &Path, name: &str) -> Result<PathBuf, String> {
    if name.contains('/') || name.contains('\\') {
        let p = Path::new(name);
        let p = if p.is_absolute() {
            p.to_path_buf()
        } else {
            root.join(p)
        };
        return p
            .is_file()
            .then_some(p)
            .ok_or_else(|| format!("{name} was not found"));
    }
    locate(name).ok_or_else(|| format!("{name} was not found on PATH"))
}

#[derive(Default)]
struct Capture {
    incomplete: bool,
    prefix: Vec<u8>,
    end: std::collections::VecDeque<u8>,
}

fn read_capped(mut r: impl Read + Send + 'static) -> std::thread::JoinHandle<Capture> {
    std::thread::spawn(move || {
        let mut capture = Capture::default();
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = match r.read(&mut buf) {
                Ok(n) => n,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    capture.incomplete = true;
                    break;
                }
            };
            if n == 0 {
                break;
            }
            let keep = n.min(MAX_OUTPUT - capture.prefix.len());
            capture.incomplete |= keep < n;
            capture.prefix.extend_from_slice(&buf[..keep]);
            capture.end.extend(&buf[..n]);
            // Keep enough bytes for MAX_EVIDENCE four-byte UTF-8 characters.
            let excess = capture.end.len().saturating_sub(4 * MAX_EVIDENCE);
            capture.end.drain(..excess);
        }
        capture
    })
}

fn tail(s: &str, max: usize) -> (String, bool) {
    let n = s.chars().count();
    if n <= max {
        return (s.to_string(), false);
    }
    (s.chars().skip(n - max).collect(), true)
}

impl Checks {
    /// Whether a check is running in the repository or worktree with this key
    /// (a worktree is not removed from under it). Unknown when the state is
    /// unavailable: answered as running.
    pub fn running_in(&self, key: &str) -> bool {
        self.places
            .lock()
            .map(|p| p.values().any(|k| k == key))
            .unwrap_or(true)
    }

    pub fn start(
        &self,
        app: AppHandle,
        repo_id: RepoId,
        root: PathBuf,
        command: String,
    ) -> Result<u64, String> {
        let words = split_command(&command)?;
        let exe = program(&root, &words[0])?;
        // Its own process group / tree, so Stop and the timeout end everything it started.
        let mut child = crate::proc::command(&exe)
            .args(&words[1..])
            .current_dir(&root)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .inspect(crate::proc::guard)
            .map_err(|e| format!("could not start {}: {e}", words[0]))?;
        let out = read_capped(child.stdout.take().ok_or("no stdout")?);
        let err = read_capped(child.stderr.take().ok_or("no stderr")?);

        let run_id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut places) = self.places.lock() {
            places.insert(run_id, RepoId::for_root(&root).key().to_owned());
        }
        let child = Arc::new(Mutex::new(child));
        self.children
            .lock()
            .map_err(|_| "internal error")?
            .insert(run_id, child.clone());

        let started = Instant::now();
        std::thread::spawn(move || {
            let mut timed_out = false;
            let status = loop {
                let polled = child
                    .lock()
                    .ok()
                    .and_then(|mut c| c.try_wait().transpose().map(|r| (r, c.id())));
                match polled {
                    Some((r, pid)) => {
                        crate::proc::reaped(pid);
                        break r.ok();
                    }
                    None if started.elapsed() > TIMEOUT && !timed_out => {
                        timed_out = true;
                        if let Ok(mut c) = child.lock() {
                            crate::proc::kill_tree(&mut c);
                        }
                    }
                    None => std::thread::sleep(Duration::from_millis(100)),
                }
            };
            // A descendant left running can hold the output pipes open after
            // the check itself exits: give it a grace period, then end it.
            let exited = Instant::now();
            while !(out.is_finished() && err.is_finished()) {
                if exited.elapsed() > LINGER {
                    if let Ok(mut c) = child.lock() {
                        crate::proc::kill_tree(&mut c);
                    }
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            let mut stdout = out.join().unwrap_or_default();
            let mut stderr = err.join().unwrap_or_default();
            let out = String::from_utf8_lossy(&stdout.prefix);
            let err = String::from_utf8_lossy(&stderr.prefix);
            let map = |p: &str| crate::agents::rel_path(&root, p.trim());
            // A complete scanner report on stdout (SARIF, npm audit) is read as
            // one; its findings are the diagnostics.
            let report = (!stdout.incomplete)
                .then(|| spectra_core::scanners::parse(&out, &map))
                .flatten();
            let mut diagnostics = match &report {
                Some(r) => r.findings.clone(),
                None => parse_output(&out, &map),
            };
            let errors = parse_output(&err, &map);
            // Conservatively treat an exactly full parser as incomplete too.
            let diagnostics_incomplete = stdout.incomplete
                || stderr.incomplete
                || diagnostics.len().max(errors.len())
                    >= spectra_core::diagnostics::MAX_DIAGNOSTICS;
            for d in errors {
                if !diagnostics.contains(&d) {
                    diagnostics.push(d);
                }
            }
            let out_cut = stdout.prefix.len() > stdout.end.len();
            let err_cut = stderr.prefix.len() > stderr.end.len();
            let out = String::from_utf8_lossy(stdout.end.make_contiguous());
            let err = String::from_utf8_lossy(stderr.end.make_contiguous());
            let combined = format!(
                "{out}{}{err}",
                if out.is_empty() || err.is_empty() {
                    ""
                } else {
                    "\n"
                }
            );
            let (mut output, mut cut) = tail(
                &spectra_core::diagnostics::strip_ansi(&combined),
                MAX_EVIDENCE,
            );
            // The raw report can quote what a secret scanner found: show a
            // summary instead, and the scanner's own messages (stderr) only
            // if they hold nothing that looks sensitive.
            let mut unplaced = vec![];
            let mut failed = false;
            let scanner = report.map(|r| {
                let err = spectra_core::diagnostics::strip_ansi(&err);
                let err = err.trim();
                output = format!(
                    "{} report: {} finding(s) in the repository{}. The full report is not shown here; run the scanner in a terminal or write its report to a file to read it.{}",
                    r.tool,
                    r.findings.len(),
                    if !r.unplaced.is_empty() {
                        format!(", {} elsewhere or without a location", r.unplaced.len())
                    } else {
                        String::new()
                    },
                    if err.is_empty() {
                        String::new()
                    } else if spectra_core::guardian::sensitive(err) {
                        "\n(Scanner messages withheld: they may contain a credential.)".to_owned()
                    } else {
                        format!("\n{}", tail(err, 4000).0)
                    }
                );
                cut = false;
                failed = r.failed;
                unplaced = r.unplaced;
                ScannerReport {
                    tool: r.tool,
                    findings: r.findings.len(),
                    unplaced: unplaced.len(),
                }
            });
            // Stop records its intent under the registry lock before killing.
            // Windows may report a numeric exit status even for terminated checks.
            use tauri::Manager;
            let cancelled = match app.try_state::<Checks>() {
                None => true,
                Some(checks) => {
                    checks
                        .children
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .remove(&run_id);
                    checks
                        .places
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .remove(&run_id);
                    let mut stopped = checks.cancelled.lock().unwrap_or_else(|e| e.into_inner());
                    stopped.remove(&run_id)
                }
            };
            let exit = if cancelled || timed_out {
                None
            } else {
                status.and_then(|s| s.code())
            };
            crate::timeline::check_ended(
                &app,
                repo_id.key(),
                &command,
                exit,
                timed_out,
                started.elapsed().as_millis() as u64,
            );
            if let Some((r, partial)) =
                scanner
                    .as_ref()
                    .zip(crate::findings::partial(exit, failed, &diagnostics))
            {
                crate::findings::ended(
                    &app,
                    repo_id.key(),
                    &spectra_core::findings::Ended {
                        command: &command,
                        tool: &r.tool,
                        at_ms: crate::timeline::now(),
                        findings: &diagnostics,
                        unplaced: &unplaced,
                        incomplete: diagnostics_incomplete || partial,
                    },
                );
            }
            let _ = app.emit(
                "check-ended",
                CheckEnded {
                    run_id,
                    repo_id,
                    command,
                    exit_code: exit,
                    timed_out,
                    duration_ms: started.elapsed().as_millis() as u64,
                    diagnostics,
                    diagnostics_incomplete,
                    output_truncated: cut || (scanner.is_none() && (out_cut || err_cut)),
                    output,
                    scanner,
                },
            );
        });
        Ok(run_id)
    }

    pub fn stop(&self, run_id: u64) -> bool {
        let child = self.children.lock().ok().and_then(|m| {
            let child = m.get(&run_id)?.clone();
            self.cancelled
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(run_id);
            Some(child)
        });
        child.is_some_and(|c| {
            c.lock()
                .map(|mut c| crate::proc::kill_tree(&mut c))
                .unwrap_or(false)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_running_check_is_known_by_its_worktree() {
        let checks = Checks::default();
        assert!(!checks.running_in("r1"));
        checks.places.lock().unwrap().insert(7, "r1".into());
        assert!(checks.running_in("r1"));
        assert!(!checks.running_in("r2"));
        checks.places.lock().unwrap().remove(&7);
        assert!(!checks.running_in("r1"));
    }

    #[test]
    fn splits_words_and_quotes() {
        assert_eq!(
            split_command("npx tsc --noEmit").unwrap(),
            ["npx", "tsc", "--noEmit"]
        );
        assert_eq!(
            split_command(r#"npx eslint -f unix "src dir" '' x"#).unwrap(),
            ["npx", "eslint", "-f", "unix", "src dir", "", "x"]
        );
        // operators inside quotes are plain characters
        assert_eq!(split_command(r#"echo "a | b""#).unwrap(), ["echo", "a | b"]);
    }

    #[test]
    fn refuses_shell_syntax() {
        for bad in [
            "",
            "   ",
            "npm test && rm -rf /",
            "a | b",
            "a; b",
            "a > out",
            "echo `id`",
            "echo $(id)",
            "echo \"open",
        ] {
            assert!(split_command(bad).is_err(), "{bad}");
        }
        assert!(split_command(&"x".repeat(MAX_COMMAND + 1)).is_err());
    }

    #[test]
    fn programs_resolve_inside_the_repository_or_on_path() {
        let dir = tempfile::tempdir().unwrap();
        assert!(program(dir.path(), "./missing.sh").is_err());
        std::fs::write(dir.path().join("check.sh"), "").unwrap();
        assert_eq!(
            program(dir.path(), "./check.sh").unwrap(),
            dir.path().join("./check.sh")
        );
        assert!(program(dir.path(), "surely-not-a-real-program-xyz").is_err());
    }

    #[test]
    fn evidence_keeps_the_end() {
        let mut bytes = vec![b'x'; MAX_OUTPUT + 1024];
        bytes.extend_from_slice(b"final failure");
        let mut capture = read_capped(std::io::Cursor::new(bytes)).join().unwrap();
        assert!(capture.incomplete);
        assert_eq!(capture.prefix.len(), MAX_OUTPUT);
        assert!(capture.end.make_contiguous().ends_with(b"final failure"));
        assert_eq!(tail("abcdef", 3), ("def".to_string(), true));
        assert_eq!(tail("ab", 3), ("ab".to_string(), false));
    }
}
