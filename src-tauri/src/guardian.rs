//! Native shell adapters. The webview can ask for a decision but cannot submit one.
use crate::{agents::Runs, registry::RepoId, root_of, AppState, CommandError};
use spectra_core::guardian::{
    classify, digest, Assignment, Decision, Permit, Session, CEILING_REACHED,
};
use std::{path::Path, time::Instant};
use tauri::{AppHandle, Manager, State};

use crate::authorization::{self, Ask, Outcome, Risk};

/// Ask in Guardian's authorization window. Anything but an approval is a refusal.
pub(crate) fn confirm(app: &AppHandle, ask: Ask) -> bool {
    authorization::ask(app, ask) == Outcome::Approved
}

const UNSANDBOXED: &str = "Outside any sandbox, on this computer.";
const YOUR_ACCOUNT: &str = "Your account's: it can read and change what you can, use your credentials and reach the network.";

/// The plain-language request for an operation Guardian confirms. `argument` is
/// the caller's raw detail; it is shown under technical details.
pub(crate) fn describe(op: &str, argument: &str) -> Ask {
    let git = |title: &str, action: &str, risk: Risk, remote: bool| {
        Ask {
        title: title.into(),
        summary: format!("Spectra is requesting permission to {action}."),
        initiator: "You, from Source Control".into(),
        action: action.into(),
        why: "Git changes go through Guardian so each one is deliberate and recorded.".into(),
        resources: vec![if remote {
            "This repository and its remote on GitHub".into()
        } else {
            "This repository".into()
        }],
        risk,
        execution: "Runs Git or the GitHub CLI on this computer. Repository hooks and Git configuration may run.".into(),
        privileges: YOUR_ACCOUNT.into(),
        approve: format!("Spectra will {action} once."),
        deny: "Nothing is changed.".into(),
        policy: "Guardian C1: Git operations need explicit authorization.".into(),
        quote: None,
        session: None,
        technical: vec![],
    }
    };
    let github = |action: &str| git("GitHub request authorization", action, Risk::Moderate, true);
    let mut ask = match op {
        "save" => Ask {
            title: "Save authorization required".into(),
            summary: "Spectra is requesting permission to write your edits to the file on disk.".into(),
            initiator: "You, from the editor".into(),
            action: "Overwrite the file with the editor's text".into(),
            why: "Writes to repository files go through Guardian so agents' drafts cannot be saved silently.".into(),
            resources: vec!["One file in this repository".into()],
            risk: Risk::Moderate,
            execution: "Spectra writes the file itself.".into(),
            privileges: "Spectra's file access, limited to the repository.".into(),
            approve: "The file is replaced; the previous version is kept for comparison.".into(),
            deny: "The file is left as it is; your edits stay in the editor.".into(),
            policy: "Guardian C1: repository writes need explicit authorization.".into(),
            quote: None,
            session: None,
            technical: vec![],
        },
        "check" => Ask {
            title: "Verification command authorization required".into(),
            summary: "Spectra is requesting permission to run the command you typed in Problems.".into(),
            initiator: "You, from Problems".into(),
            action: format!("Run {} in the repository root", visible(argument, WHOLE_PATH)),
            why: "Commands run programs on this computer, so each run is approved.".into(),
            resources: vec!["This repository and anything the program can reach".into()],
            risk: Risk::High,
            execution: format!("{UNSANDBOXED} One program, no shell; stopped after 15 minutes."),
            privileges: YOUR_ACCOUNT.into(),
            approve: "The program runs once and its output is checked for problems.".into(),
            deny: "Nothing runs.".into(),
            policy: "Guardian C1: running programs needs explicit authorization.".into(),
            quote: None,
            session: None,
            technical: vec![],
        },
        "stage" => git("Stage authorization required", "stage a change", Risk::Moderate, false),
        "stage-all" => git("Stage authorization required", "stage every change", Risk::Moderate, false),
        "unstage" => git("Unstage authorization required", "unstage a change", Risk::Moderate, false),
        "hunk-stage" => git("Stage authorization required", "stage part of a file", Risk::Moderate, false),
        "hunk-unstage" => git("Unstage authorization required", "unstage part of a file", Risk::Moderate, false),
        "commit" => git("Commit authorization required", "create a commit", Risk::Moderate, false),
        "create" => git("File creation authorization required", "create a file", Risk::Moderate, false),
        "branch" => git("Branch authorization required", "create a branch", Risk::Moderate, false),
        "switch" => git("Branch switch authorization required", "switch branches", Risk::Moderate, false),
        "worktree" => git("Worktree authorization required", "change a worktree", Risk::Moderate, false),
        "worktree-remove" => Ask {
            resources: vec!["A linked worktree's folder (named in Technical details)".into()],
            approve: "Git removes the worktree's folder, only if it has no uncommitted or untracked files. Its branch and commits are kept.".into(),
            deny: "The worktree is left as it is.".into(),
            ..git("Worktree removal authorization required", "remove a worktree", Risk::High, false)
        },
        "fetch" => git("Fetch authorization required", "fetch from the remote", Risk::Moderate, true),
        "pull" => git("Pull authorization required", "pull from the remote into this branch", Risk::High, true),
        "push" => git("Push authorization required", "push this branch to the remote", Risk::High, true),
        "create-pr" => git("Pull request authorization required", "open a pull request on GitHub", Risk::High, true),
        "reviewer" => git("Review request authorization required", "request a review on GitHub", Risk::High, true),
        "rules" | "protection" => github("read the repository's branch rules on GitHub"),
        "comments" => github("read pull request comments on GitHub"),
        "prs" | "pr" => github("read pull requests on GitHub"),
        "runs" | "checks" => github("read CI runs on GitHub"),
        "patch" => github("read a pull request's changes on GitHub"),
        "code" => Ask {
            title: "Open in editor authorization required".into(),
            summary: "Spectra is requesting permission to open a file in your external editor.".into(),
            initiator: "You".into(),
            action: "Start your editor with this file".into(),
            why: "Starting another program goes through Guardian.".into(),
            resources: vec!["One file in this repository".into()],
            risk: Risk::Moderate,
            execution: format!("{UNSANDBOXED} The editor is not tracked by Spectra afterwards."),
            privileges: YOUR_ACCOUNT.into(),
            approve: "The editor opens.".into(),
            deny: "Nothing opens.".into(),
            policy: "Guardian C1: starting programs needs explicit authorization.".into(),
            quote: None,
            session: None,
            technical: vec![],
        },
        _ => Ask {
            title: "Authorization required".into(),
            summary: format!("Spectra is requesting permission for the operation \"{op}\"."),
            initiator: "You".into(),
            action: op.into(),
            why: "This operation needs explicit authorization.".into(),
            resources: vec!["This repository".into()],
            risk: Risk::High,
            execution: UNSANDBOXED.into(),
            privileges: YOUR_ACCOUNT.into(),
            approve: "It runs once.".into(),
            deny: "Nothing happens.".into(),
            policy: "Guardian C1: centralized native authorization.".into(),
            quote: None,
            session: None,
            technical: vec![],
        },
    };
    ask.technical.push(("Operation".into(), op.into()));
    // A command is shown as it will run: nothing in it can hide or reorder the rest.
    let details = if op == "check" {
        visible(argument, WHOLE_PATH)
    } else {
        argument.into()
    };
    ask.technical.push(("Details".into(), details));
    ask
}
/// Characters that show as nothing or change the order of the text around them.
fn hides(c: char) -> bool {
    c.is_control()
        || matches!(c,
            '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
            | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}' | '\u{2800}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}'
            | '\u{feff}' | '\u{ffa0}' | '\u{fff9}'..='\u{fffb}' | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0000}'..='\u{e0fff}')
}

/// A file name, branch or address, safe to read in an approval: characters that could
/// hide or reorder it, or pass for a plain space, are written out. A long one is cut in
/// the middle and says so, because a path's end is what tells it from its neighbours.
fn visible(text: &str, max: usize) -> String {
    let write = |part: &[char]| {
        let mut out = String::new();
        for &c in part {
            if hides(c) || (c.is_whitespace() && c != ' ') {
                out.extend(c.escape_unicode());
            } else {
                out.push(c);
            }
        }
        out
    };
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max {
        return write(&chars);
    }
    let head = max / 3;
    format!(
        "{} … (shortened) … {}",
        write(&chars[..head]),
        write(&chars[chars.len() - (max - head)..])
    )
}

/// [`visible`] for quoted text of several lines, which keeps its tabs and is cut at the end.
fn visible_lines(text: &str, max: usize) -> String {
    let short: String = text.chars().take(max).collect();
    let mut out = String::new();
    for (i, line) in short.lines().enumerate() {
        if i > 0 {
            out.push('\n');
        }
        for c in line.chars() {
            if hides(c) && c != '\t' {
                out.extend(c.escape_unicode());
            } else {
                out.push(c);
            }
        }
    }
    if short.len() < text.len() {
        out.push_str("\n… (shortened)");
    }
    out
}

/// Longest path shown whole where an approval lists what it affects.
const WHOLE_PATH: usize = 8192;

/// How many files an approval names before it counts the rest.
const NAMED_FILES: usize = 12;

/// How much of a list of files "Technical details" holds, in characters.
const LISTED: usize = 20_000;

/// Whether one approval can name all of these. If not, "Stage all" is not asked.
pub(crate) fn nameable(files: &[String]) -> bool {
    files.iter().map(|f| f.chars().count() + 1).sum::<usize>() <= LISTED
}

/// The request for a Source Control operation, naming the exact files, branch,
/// remote or message. `proof` comes from the webview, so it is only shown for
/// operations that compare it with the repository again after the approval
/// (`interop::run`): a false one can be displayed but never carried out.
pub(crate) fn describe_git(
    root: &Path,
    op: &str,
    value: &str,
    proof: &str,
    argument: &str,
    files: &[String],
    change: Option<String>,
) -> Ask {
    let mut ask = describe(op, argument);
    let v = visible(value, 200);
    let folder = root
        .file_name()
        .map(|n| visible(&n.to_string_lossy(), 80))
        .unwrap_or_default();
    let mut lines = proof.lines().map(|l| visible(l, 200));
    let mut next = || lines.next().unwrap_or_else(|| "(unknown)".into());
    let mut affects: Vec<String> = vec![];
    let action = match op {
        "stage" | "unstage" | "hunk-stage" | "hunk-unstage" | "code" | "create" => {
            affects.push(visible(value, WHOLE_PATH));
            match op {
                "stage" => format!("stage {v}"),
                "unstage" => format!("unstage {v}"),
                "hunk-stage" => format!("stage one change in {v}"),
                "hunk-unstage" => format!("unstage one change in {v}"),
                "create" => format!("create the empty file {v}"),
                _ => format!("open {v} in your external editor"),
            }
        }
        "commit" | "stage-all" => {
            affects.extend(
                files
                    .iter()
                    .take(NAMED_FILES)
                    .map(|f| visible(f, WHOLE_PATH)),
            );
            if files.len() > NAMED_FILES {
                affects.push(format!(
                    "and {} more, listed under Technical details",
                    files.len() - NAMED_FILES
                ));
                ask.technical.push((
                    if op == "commit" {
                        "All staged files".into()
                    } else {
                        "All files to stage".into()
                    },
                    visible_lines(&files.join("\n"), LISTED),
                ));
            }
            let noun = if files.len() == 1 { "file" } else { "files" };
            if op == "commit" {
                format!("commit {} staged {noun}", files.len())
            } else {
                format!("stage {} {noun}", files.len())
            }
        }
        "branch" => format!("create the branch {v}"),
        "switch" => format!("switch to the branch {v}"),
        "worktree" => {
            affects.push(format!("New folder ../spectra-{v}"));
            format!("create the branch {v} in a new worktree")
        }
        "worktree-remove" => {
            affects.push(format!("Folder ../spectra-{v}"));
            format!("remove the worktree folder spectra-{v}")
        }
        "fetch" => format!("fetch from {}", next()),
        "pull" | "push" => {
            let (url, branch, head) = (next(), next(), next());
            let head: String = head.chars().take(12).collect();
            affects.push(format!("Branch {branch} at {head}"));
            affects.push(format!("Remote {url}"));
            if op == "push" {
                format!("push {branch} ({head}) to {url}")
            } else {
                format!("pull {branch} from {url}")
            }
        }
        "create-pr" => {
            affects.push(next());
            format!("open the pull request \u{201c}{v}\u{201d} on GitHub")
        }
        "reviewer" => {
            affects.push(next());
            format!("request a review from {v} on GitHub")
        }
        "pr" | "patch" | "comments" | "checks" if !v.is_empty() => format!(
            "read {} pull request {v} on GitHub",
            match op {
                "patch" => "the changes in",
                "comments" => "the comments on",
                "checks" => "the CI checks of",
                _ => "",
            }
        )
        .replace("  ", " "),
        _ => ask.action.clone(),
    };
    affects.push(format!("Repository {folder}"));
    ask.summary = format!("Spectra is requesting permission to {action}.");
    if op != "worktree-remove" {
        ask.approve = format!("Spectra will {action} once.");
    }
    ask.action = action;
    ask.resources = affects;
    ask.quote = match op {
        "commit" => Some(visible_lines(value, 2000)),
        _ => change.map(|c| visible_lines(&c, 6500)),
    };
    ask
}

/// [`authorize`] for a save, naming the file. `each_time`: always asked, with
/// no session approval used or offered. For content that came from an agent, so
/// receiving it never stands in for approving it.
pub fn authorize_save(
    app: &AppHandle,
    root: &Path,
    path: &str,
    argument: &str,
    each_time: bool,
) -> Result<(), String> {
    authorize_scoped(
        app,
        root,
        "save",
        argument,
        describe_save(path, argument),
        Some(!each_time),
    )
}

fn describe_save(path: &str, argument: &str) -> Ask {
    let mut ask = describe("save", argument);
    let file = visible(path, 300);
    ask.summary = format!("Spectra is requesting permission to write your edits to {file}.");
    ask.action = format!("Overwrite {file} with the editor's text");
    ask.resources = vec![visible(path, WHOLE_PATH)];
    ask
}

pub fn record(app: &AppHandle, event: &'static str, subject: &str) -> Result<(), String> {
    let runs = app.state::<Runs>();
    let mut lock = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
    let log = &mut lock.guardian.journal;
    log.open(
        &app.path()
            .app_local_data_dir()
            .map_err(|_| "No local audit directory")?,
    )?;
    log.append(event, subject)
}
pub fn authorize(app: &AppHandle, root: &Path, op: &str, argument: &str) -> Result<(), String> {
    authorize_ask(app, root, op, argument, describe(op, argument))
}

/// [`authorize`] with a request the caller describes itself.
/// What "Approve for this session" would cover, from Guardian's fixed scope table.
fn session_offer(op: &str, argument: &str) -> Option<String> {
    let what = match op {
        "save" => "Saving files",
        "stage" => "Staging changes",
        "unstage" => "Unstaging changes",
        "hunk-stage" => "Staging parts of files",
        "hunk-unstage" => "Unstaging parts of files",
        "commit" => "Local commits",
        "create" => "Creating files",
        "branch" => "Creating local branches",
        "switch" => "Switching branches",
        "fetch" => "Fetching from the remote",
        "code" => "Opening files in your external editor",
        "rules" | "protection" | "comments" | "prs" | "pr" | "runs" | "checks" | "patch" => {
            "Reading this kind of GitHub information"
        }
        _ => "",
    };
    match spectra_core::guardian::scope(op) {
        spectra_core::guardian::Scope::Once => None,
        spectra_core::guardian::Scope::Operation => Some(format!(
            "{what} in this repository, without asking again until Spectra closes or Guardian stops, pauses or quarantines anything."
        )),
        spectra_core::guardian::Scope::Exact => {
            let short = visible(argument, 160);
            Some(format!(
                "Exactly this {} ({short}) in this repository, until Spectra closes or Guardian stops, pauses or quarantines anything. Anything different asks again.",
                match op {
                    "check" => "check command",
                    "debugger" => "debugger program",
                    _ => "language server",
                }
            ))
        }
    }
}

pub fn authorize_ask(
    app: &AppHandle,
    root: &Path,
    op: &str,
    argument: &str,
    ask: Ask,
) -> Result<(), String> {
    authorize_scoped(app, root, op, argument, ask, Some(true))
}

pub fn checks_granted(app: &AppHandle, root: &Path, argument: &str) -> bool {
    let gate = app.state::<Runs>();
    let Ok(g) = gate.gate.lock() else {
        return false;
    };
    g.guardian.org.allow_session_approvals
        && g.guardian.org.refuses_operation("checks").is_none()
        && g.guardian
            .grants
            .covers(&root.display().to_string(), "checks", argument, g.epochs())
}

/// Background reads cannot raise a new confirmation.
pub fn poll_checks(app: &AppHandle, root: &Path, argument: &str, ask: Ask) -> Result<(), String> {
    authorize_scoped(app, root, "checks", argument, ask, None)
}

fn authorize_scoped(
    app: &AppHandle,
    root: &Path,
    op: &str,
    argument: &str,
    mut ask: Ask,
    prompt: Option<bool>,
) -> Result<(), String> {
    let decision = classify(op);
    let subject = format!("{root:?} {op} {argument}");
    if decision == Decision::Deny {
        return Err("Unknown or unsupported operation".into());
    }
    if decision == Decision::Allow {
        return Ok(());
    }
    if argument.len() > 12000 {
        return Err("Operation exceeds safe confirmation size".into());
    }
    let gate = app.state::<Runs>();
    // Human recovery remains available during a pause. A new stop invalidates pending confirmations.
    let root_key = root.display().to_string();
    let (ticket, sessions, asked) = {
        let g = gate.gate.lock().map_err(|_| "Lock unavailable")?;
        // An organization policy can forbid an operation outright; it is never asked.
        if let Some(reason) = g.guardian.org.refuses_operation(op) {
            drop(g);
            record(app, "operation-refused-by-policy", &subject)?;
            crate::timeline::approval(app, root, "operation-refused-by-policy", op, argument);
            return Err(reason);
        }
        let sessions = prompt.unwrap_or(true) && g.guardian.org.allow_session_approvals;
        // An earlier "Approve for this session" covers this use if nothing has been
        // stopped, paused or quarantined since. Every use is still journaled.
        if sessions
            && g.guardian
                .grants
                .covers(&root_key, op, argument, g.epochs())
        {
            drop(g);
            if root.canonicalize().ok().as_deref() != Some(root) {
                return Err("Workspace changed. Confirm again.".into());
            }
            record(app, "operation-granted-use", &subject)?;
            crate::timeline::approval(app, root, "operation-granted-use", op, argument);
            return Ok(());
        }
        if prompt.is_none() {
            return Err("Automatic refresh requires session approval. Refresh manually.".into());
        }
        (g.human_epoch(), sessions, g.epochs())
    };
    ask.session = sessions.then(|| session_offer(op, argument)).flatten();
    let revision = spectra_core::git::revision(root);
    let started = Instant::now();
    record(app, "operation-request", &subject)?;
    crate::timeline::approval(app, root, "operation-request", op, argument);
    ask.technical
        .push(("Repository root".into(), format!("{}", root.display())));
    ask.technical
        .push(("Revision".into(), format!("{revision:?}")));
    let offered = ask.session.is_some();
    let outcome = authorization::ask(app, ask);
    match outcome {
        Outcome::Approved | Outcome::ApprovedForSession => {}
        Outcome::Expired => {
            record(app, "operation-expired", &subject)?;
            crate::timeline::approval(app, root, "operation-expired", op, argument);
            return Err("Authorization expired".into());
        }
        Outcome::Denied | Outcome::Unavailable => {
            record(app, "operation-denied", &subject)?;
            crate::timeline::approval(app, root, "operation-denied", op, argument);
            return Err("Cancelled".into());
        }
    }
    if root.canonicalize().ok().as_deref() != Some(root)
        || revision != spectra_core::git::revision(root)
        || started.elapsed().as_secs() >= 120
    {
        return Err("Workspace changed or approval expired".into());
    }
    record(app, "operation-approved", &subject)?;
    crate::timeline::approval(app, root, "operation-approved", op, argument);
    let mut g = gate.gate.lock().map_err(|_| "Lock unavailable")?;
    if g.human_epoch() != ticket {
        return Err("Stop state changed. Confirm again.".into());
    }
    if outcome == Outcome::ApprovedForSession && offered {
        // A pause or quarantine while the dialog was open ends session approvals:
        // this one is used once and not kept.
        let now = g.epochs();
        if g.guardian
            .grants
            .grant_if_unchanged(&root_key, op, argument, asked, now)
        {
            drop(g);
            record(app, "operation-session-grant", &subject)?;
            crate::timeline::approval(app, root, "operation-session-grant", op, argument);
        } else if asked != now {
            drop(g);
            record(app, "operation-session-grant-dropped", &subject)?;
        }
    }
    Ok(())
}
pub fn request(
    app: &AppHandle,
    mut assignment: Assignment,
    prompt: &str,
    resume: bool,
) -> Result<Permit, String> {
    let runs = app.state::<Runs>();
    let subject = format!("{:?}", assignment.session);
    record(
        app,
        if assignment.parent.is_some() {
            "relay-request"
        } else {
            "launch-request"
        },
        &subject,
    )?;
    let mut gate = runs.gate.lock().map_err(|_| "Lock unavailable")?;
    if gate.being_removed(&assignment.session.repo) {
        return Err("This worktree is being removed".into());
    }
    let g = &mut gate.guardian;
    assignment.isolated = !g.monitored(&assignment.session.repo);
    let session = assignment.session.clone();
    let relay = assignment.parent.is_some();
    let result = g.request(assignment, prompt, resume);
    if result.is_err() {
        // A prompt the developer typed is only refused: nothing has run, and
        // the other agents did nothing wrong. A rejected handoff is contained.
        if relay {
            g.quarantine(&session, "Rejected handoff. Review before release.");
            let ids = g.active(&session.repo);
            let saved = g
                .journal
                .append("hold-high", &session.repo)
                .and_then(|_| g.journal.append("quarantine", &subject));
            drop(gate);
            for id in ids {
                runs.stop(id);
            }
            saved?;
        } else {
            // The limit on agents running at once is recorded apart from a policy refusal.
            let event = match &result {
                Err(why) if why.starts_with(CEILING_REACHED) => "launch-over-ceiling",
                _ => "blocked",
            };
            g.journal.append(event, &subject)?
        }
    }
    result
}

#[tauri::command]
pub async fn guardian_control(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    action: String,
    epoch: u64,
    capacity: usize,
) -> Result<serde_json::Value, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        apply_control(&app, &root, &repo_id, &action, epoch, capacity)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// The request for a policy change, naming the exact new value and what it covers.
fn policy_ask(root: &Path, action: &str, value: usize, current: usize) -> Option<Ask> {
    let worktree = visible(&root.display().to_string(), 300);
    let (title, action_text, approve, resource) = match action {
        "release" => (
            "Release holds",
            "Release this worktree and its quarantined sessions, after you have checked their processes and changes".to_owned(),
            "New agent runs can start here again. Nothing restarts by itself.".to_owned(),
            worktree,
        ),
        "offline" => (
            "Require offline runs",
            "Allow only isolated offline agent runs in this worktree".to_owned(),
            "Agents here get no provider network and no access to the worktree on this computer.".to_owned(),
            worktree,
        ),
        "monitored" => (
            "Enable monitored mode",
            "Allow agent CLIs to run in this worktree WITHOUT A SANDBOX".to_owned(),
            "CLI tools can access files, credentials and the network with your permissions and incur charges. Only use trusted agents and worktrees.".to_owned(),
            worktree,
        ),
        "capacity" => (
            "Change how many agents can run at once",
            format!("Change the limit on agents running at once from {current} to {value}"),
            format!(
                "Up to {value} {} at the same time. Each start is still approved separately. Running agents continue; other open approvals, session approvals and Relay conversations end and must be approved again.",
                if value == 1 { "agent can run" } else { "agents can run" }
            ),
            "Every repository open in Spectra on this computer".to_owned(),
        ),
        "memory" if value == 0 => (
            "Turn off the memory ceiling",
            "Turn off the memory ceiling for each agent run".to_owned(),
            "Runs are still measured but no longer stopped for their memory use.".to_owned(),
            "Every agent run in Spectra on this computer".to_owned(),
        ),
        "memory" => (
            "Set the memory ceiling",
            format!("Set the memory ceiling for each agent run to {value} MiB"),
            format!("A run measured above {value} MiB is stopped and its session quarantined. Spectra measures every two seconds; use between measurements is not caught."),
            "Every agent run in Spectra on this computer".to_owned(),
        ),
        _ => return None,
    };
    let mut ask = authorization::notice(
        title,
        &format!("{action_text}?"),
        if action == "monitored" {
            Risk::Critical
        } else {
            Risk::High
        },
        format!("{action} {value} · requested in {}", root.display()),
    );
    ask.action = action_text;
    ask.approve = approve;
    ask.resources = vec![resource];
    Some(ask)
}

fn apply_control(
    app: &AppHandle,
    root: &Path,
    repo_id: &RepoId,
    action: &str,
    epoch: u64,
    capacity: usize,
) -> Result<serde_json::Value, String> {
    let repo = repo_id.key();
    let runs = app.state::<Runs>();
    if action == "pause" {
        let ids = {
            let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            gate.guardian.pause(repo.to_owned());
            gate.guardian.active(repo)
        };
        for id in ids {
            let sent = runs.stop(id);
            let _ = record(
                app,
                if sent {
                    "signal-sent"
                } else {
                    "signal-unconfirmed"
                },
                &format!("{repo}/{id}"),
            );
        }
        let _ = record(app, "worktree-paused", repo);
    } else if action == "revoke-grants" {
        // Only reduces what is allowed, so it needs no confirmation.
        let n = runs
            .gate
            .lock()
            .map_err(|_| "Guardian unavailable")?
            .guardian
            .grants
            .revoke(&root.display().to_string());
        record(app, "session-grants-revoked", &format!("{repo}/{n}"))?;
    } else if action != "status" {
        let current = {
            let gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            gate.guardian.check_change(repo, action, epoch, capacity)?;
            gate.guardian.capacity()
        };
        let ask = policy_ask(root, action, capacity, current).ok_or("Unknown policy action")?;
        if !confirm(app, ask) {
            return Err("Cancelled".into());
        }
        record(
            app,
            "policy-consent",
            &format!("{action}/{repo}/{capacity}"),
        )?;
        let mut lock = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
        let g = &mut lock.guardian;
        if epoch != g.epoch() {
            return Err("Stale control. Refresh.".into());
        }
        match action {
            "release" => g.release(repo, epoch)?,
            "capacity" => g.configure(capacity)?,
            "memory" => g.set_memory_ceiling(capacity as u64)?,
            _ => g.set_mode(repo.to_owned(), action == "monitored")?,
        }
        g.journal
            .append("policy-changed", &format!("{repo}/{action}/{capacity}"))?;
    }
    let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
    let epochs = gate.epochs();
    let g = &mut gate.guardian;
    g.journal.open(
        &app.path()
            .app_local_data_dir()
            .map_err(|_| "No local audit directory")?,
    )?;
    let mut report = g.report(repo);
    if let Some(o) = report.as_object_mut() {
        o.insert(
            "grants".into(),
            serde_json::to_value(g.grants.list(&root.display().to_string(), epochs))
                .unwrap_or_default(),
        );
        let held = g
            .talks(repo)
            .iter()
            .filter(|t| t.state == spectra_core::guardian::talk::State::Held)
            .count();
        o.insert("heldTalks".into(), held.into());
        o.insert(
            "auditMismatch".into(),
            crate::audit_anchor::mismatched(app).into(),
        );
    }
    Ok(report)
}

pub fn assignment(
    repo: &RepoId,
    agent: spectra_agents::AgentKind,
    slot: u16,
    revision: &impl std::fmt::Debug,
    parent: Option<u64>,
) -> Assignment {
    let provider = match agent {
        spectra_agents::AgentKind::Codex => "codex",
        spectra_agents::AgentKind::ClaudeCode => "claude-code",
    };
    Assignment {
        session: Session {
            repo: repo.key().to_owned(),
            provider: provider.into(),
            slot,
        },
        revision: digest(format!("{revision:?}")),
        parent,
        isolated: true,
    }
}

pub struct Backup {
    pub repo: RepoId,
    pub path: String,
    pub version: String,
    pub text: String,
    pub assignment: Option<String>,
}

#[derive(Default)]
pub struct Recovery {
    pub backups: std::sync::Mutex<std::collections::VecDeque<Backup>>,
    pub drafts: std::sync::Mutex<std::collections::VecDeque<(String, String)>>,
}
pub fn draft_key(repo: &str, path: &str, base: &str, text: &str) -> String {
    digest(format!("{repo:?}/{path:?}/{base:?}/{}", digest(text)))
}

#[tauri::command]
pub async fn checkpoint(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    path: String,
    version: String,
) -> Result<String, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        if !confirm(
            &app,
            authorization::notice(
                "Load previous save",
                "Load the previous local save into an unsaved comparison?",
                Risk::Moderate,
                format!("{} / {path}", root.display()),
            ),
        ) {
            return Err("Cancelled".into());
        }
        if spectra_core::source::source_version(&root, &path).map_err(|e| e.to_string())? != version
        {
            return Err("File changed on disk".into());
        }
        let (prior, assignment) = app
            .state::<Recovery>()
            .backups
            .lock()
            .map_err(|_| "Recovery unavailable")?
            .iter()
            .rev()
            .find(|b| b.repo == repo_id && b.path == path && b.version == version)
            .map(|b| (b.text.clone(), b.assignment.clone()))
            .ok_or("No matching local checkpoint")?;
        record(
            &app,
            "checkpoint-preview",
            assignment.as_deref().unwrap_or(repo_id.key()),
        )?;
        Ok(prior)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Source)
}

/// Read the administrator's organization policy into Guardian (at start-up),
/// and journal that one is in effect or locked.
pub fn load_org_policy(app: &AppHandle) {
    #[cfg(debug_assertions)]
    let path = std::env::var_os("SPECTRA_DEV_ORG_POLICY")
        .map(std::path::PathBuf::from)
        .or_else(spectra_core::guardian::org::system_path);
    #[cfg(not(debug_assertions))]
    let path = spectra_core::guardian::org::system_path();
    let policy = match path {
        Some(path) => spectra_core::guardian::org::OrgPolicy::load(&path),
        None => spectra_core::guardian::org::OrgPolicy::default(),
    };
    let event = match policy.state {
        "active" => Some("org-policy-active"),
        "locked" => Some("org-policy-locked"),
        _ => None,
    };
    let subject = policy.path.clone().unwrap_or_default();
    if let Ok(mut gate) = app.state::<Runs>().gate.lock() {
        gate.guardian.org = policy;
    }
    if let Some(event) = event {
        let _ = record(app, event, &subject);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(op: &str, value: &str, proof: &str, files: &[String]) -> Ask {
        describe_git(
            Path::new("/work/atlas"),
            op,
            value,
            proof,
            "raw",
            files,
            None,
        )
    }

    #[test]
    fn approvals_name_the_exact_files_and_values() {
        let stage = git("stage", "src/cache.ts", "", &[]);
        assert!(stage.action.contains("src/cache.ts") && stage.approve.contains("src/cache.ts"));
        assert_eq!(stage.resources, ["src/cache.ts", "Repository atlas"]);

        let files = ["a.ts".to_owned(), "b.ts".to_owned()];
        let commit = git("commit", "Fix the cache\n\nBody", "review", &files);
        assert_eq!(commit.action, "commit 2 staged files");
        assert_eq!(commit.resources, ["a.ts", "b.ts", "Repository atlas"]);
        assert_eq!(commit.quote.as_deref(), Some("Fix the cache\n\nBody"));

        let push = git(
            "push",
            "",
            "https://github.com/o/r.git\nfeature/x\n0123456789abcdef0123\n",
            &[],
        );
        assert_eq!(
            push.action,
            "push feature/x (0123456789ab) to https://github.com/o/r.git"
        );
        assert_eq!(describe_save("src/a.ts", "raw").resources, ["src/a.ts"]);
        let limit = policy_ask(Path::new("/work/atlas"), "capacity", 3, 1).unwrap();
        assert!(limit.action.ends_with("from 1 to 3"));
        assert!(policy_ask(Path::new("/w"), "anything", 1, 1).is_none());
    }

    #[test]
    fn staging_everything_names_every_file_and_is_always_asked() {
        let files: Vec<_> = (0..20).map(|i| format!("f{i}.ts")).collect();
        let ask = git("stage-all", "", "", &files);
        assert_eq!(ask.action, "stage 20 files");
        assert_eq!(ask.resources[0], "f0.ts");
        let (_, all) = ask
            .technical
            .iter()
            .find(|(k, _)| k == "All files to stage")
            .unwrap();
        assert!(files.iter().all(|f| all.lines().any(|l| l == f)));
        assert_eq!(session_offer("stage-all", ""), None);
        assert!(nameable(&files));
        assert!(!nameable(&vec!["a".repeat(200); 100]));
    }

    #[test]
    fn a_long_commit_counts_what_it_does_not_name() {
        let files: Vec<_> = (0..20).map(|i| format!("f{i}.ts")).collect();
        let ask = git("commit", "m", "p", &files);
        assert!(ask.resources.iter().any(|r| r.starts_with("and 8 more")));
        assert!(ask
            .technical
            .iter()
            .any(|(k, v)| k == "All staged files" && v.contains("f19.ts")));
    }

    #[test]
    fn names_cannot_hide_or_reorder_themselves() {
        let ask = git("stage", "a\u{202e}st.exe\nb", "", &[]);
        assert_eq!(ask.resources[0], "a\\u{202e}st.exe\\u{a}b");
        for hidden in [
            '\u{3164}',
            '\u{115f}',
            '\u{180e}',
            '\u{fe0f}',
            '\u{e0041}',
            '\u{a0}',
        ] {
            let ask = git("stage", &format!("src/a.ts{hidden}"), "", &[]);
            assert!(ask.resources[0].contains("\\u{"), "{hidden:?}");
            assert!(ask.action.contains("\\u{"), "{hidden:?}");
        }
        assert_eq!(visible("docs/日本語 é.md", 200), "docs/日本語 é.md");
    }

    #[test]
    fn a_check_command_cannot_hide_or_reorder_itself() {
        let ask = describe("check", "npm test\u{202e}x\u{200b}y");
        let safe = "npm test\\u{202e}x\\u{200b}y";
        assert_eq!(ask.action, format!("Run {safe} in the repository root"));
        assert!(ask
            .technical
            .iter()
            .any(|(k, v)| k == "Details" && v == safe));
        let offer = session_offer("check", "npm test\u{202e}x\u{200b}y").unwrap();
        assert!(offer.contains(safe));
        // The longest command allowed is shown whole.
        let long = "a".repeat(crate::checks::MAX_COMMAND);
        assert!(describe("check", &long).action.contains(&long));
    }

    #[test]
    fn a_long_path_keeps_its_file_name() {
        let deep = format!("{}/", "folder".repeat(60));
        for name in ["one.ts", "two.ts"] {
            let path = format!("{deep}{name}");
            let ask = git("stage", &path, "", &[]);
            assert!(ask.action.contains("(shortened)") && ask.action.ends_with(name));
            assert_eq!(ask.resources[0], path);
            assert_eq!(
                describe_save(&path, "raw").resources,
                std::slice::from_ref(&path)
            );
            assert!(describe_save(&path, "raw").action.contains(name));
        }
    }

    #[test]
    fn quoted_changes_keep_their_tabs() {
        let quote = |text: &str| {
            describe_git(
                Path::new("/work/atlas"),
                "hunk-stage",
                "a.go",
                "0:1",
                "raw",
                &[],
                Some(text.into()),
            )
            .quote
            .unwrap()
        };
        assert_eq!(quote("+\t\treturn err\n-\tx"), "+\t\treturn err\n-\tx");
        assert_eq!(quote("+a\u{202e}b"), "+a\\u{202e}b");
    }
}
