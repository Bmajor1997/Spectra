//! Supervised coding. Only source bytes cross into the workspace. No host mounts.
use crate::{
    agents::Runs,
    controlled::{http_client, pick_key},
    guardian::{confirm, record},
    proc::{command, ManagedChild},
    registry::RepoId,
    root_of, AppState, CommandError,
};
use serde_json::json;
use spectra_core::{
    guardian::{
        cell::{self, Agent, Frame},
        controlled::{Proposal, LIMIT},
        digest, Assignment, Session,
    },
    source::read_source,
};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, State};

type ResultOf<T> = Result<T, String>;
#[derive(Default)]
pub(crate) struct Flight {
    cancelled: AtomicBool,
    lease: Mutex<Option<(tempfile::TempDir, String)>>,
    live: Mutex<Vec<Arc<Mutex<ManagedChild>>>>,
}
impl Flight {
    pub fn cancel(&self) -> bool {
        self.cancelled.store(true, Ordering::SeqCst);
        let mut sent = false;
        for c in self.live.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            sent |= c.lock().unwrap_or_else(|e| e.into_inner()).interrupt();
        }
        sent
    }
    fn check(&self) -> ResultOf<()> {
        if self.cancelled.load(Ordering::SeqCst) {
            Err("Controlled task stopped".into())
        } else {
            Ok(())
        }
    }
    fn run<T>(
        &self,
        cmd: &mut Command,
        io: impl FnOnce(std::process::ChildStdin, std::process::ChildStdout) -> ResultOf<T>,
    ) -> ResultOf<T> {
        let mut live = self.live.lock().map_err(|_| "Registry unavailable")?;
        self.check()?;
        let mut p = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Cannot launch controlled process")?;
        let pipes = p.stdin.take().zip(p.stdout.take());
        let managed = Arc::new(Mutex::new(ManagedChild::new(p)));
        live.push(managed.clone());
        drop(live);
        let value = pipes
            .ok_or("Missing pipes".to_string())
            .and_then(|(i, o)| io(i, o));
        if value.is_err() {
            managed
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .interrupt();
        }
        loop {
            if let Some((exit, stopped)) = managed.lock().unwrap_or_else(|e| e.into_inner()).poll()
            {
                self.check()?;
                let value = value?;
                if stopped || !exit.is_some_and(|s| s.success()) {
                    return Err(
                        "Controlled process failed. Check image, CLI access and tests.".into(),
                    );
                }
                return Ok(value);
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }
}

fn docker(dir: &Path) -> Command {
    let exe = if cfg!(windows) {
        r"C:\Program Files\Docker\Docker\resources\bin\docker.exe"
    } else if Path::new("/usr/bin/docker").is_file() {
        "/usr/bin/docker"
    } else {
        "/usr/local/bin/docker"
    };
    let mut cmd = command(Path::new(exe));
    cmd.current_dir(dir)
        .env_clear()
        .arg("--config")
        .arg(dir)
        .arg("--host")
        .arg(if cfg!(windows) {
            "npipe:////./pipe/dockerDesktopLinuxEngine"
        } else {
            "unix:///var/run/docker.sock"
        });
    cmd
}

// Lifecycle calls have tiny output (one full container ID or nothing).
// Redirect to a private file so even a blocked pipe cannot defeat the deadline.
fn lifecycle(cmd: &mut Command, cancel: Option<&AtomicBool>, limit: Duration) -> ResultOf<Vec<u8>> {
    let mut output = tempfile::tempfile().map_err(|_| "No lifecycle storage")?;
    let writer = output
        .try_clone()
        .map_err(|_| "Cannot capture lifecycle output")?;
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(writer)
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Docker Desktop is unavailable")?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(exit)) if exit.success() => break,
            Ok(Some(_)) => return Err("Docker operation failed".into()),
            Ok(None)
                if started.elapsed() < limit
                    && !cancel.is_some_and(|c| c.load(Ordering::SeqCst)) =>
            {
                std::thread::sleep(Duration::from_millis(40))
            }
            _ => {
                let _ = child.kill();
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
                return Err("Docker operation interrupted or timed out".into());
            }
        }
    }
    use std::io::Seek;
    output
        .rewind()
        .map_err(|_| "Cannot inspect lifecycle output")?;
    let mut data = vec![];
    output
        .take(256)
        .read_to_end(&mut data)
        .map_err(|_| "Unreadable lifecycle output")?;
    Ok(data)
}

impl Flight {
    pub(crate) fn pending(&self) -> bool {
        self.lease
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }
    pub(crate) fn cleanup(&self) -> ResultOf<()> {
        let mut lease = self.lease.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((tmp, id)) = lease.as_ref() {
            let dir = tmp.path();
            let _ = lifecycle(
                docker(dir).args(["rm", "-f", id]),
                None,
                Duration::from_secs(8),
            );
            let check = lifecycle(
                docker(dir).args(["ps", "-aq", "--no-trunc", "--filter", &format!("id={id}")]),
                None,
                Duration::from_secs(6),
            );
            if !check.is_ok_and(|v| v.is_empty()) {
                return Err(format!(
                    "Unconfirmed cleanup. Check Docker container {id} and retry exit."
                ));
            }
            *lease = None;
        }
        Ok(())
    }
}

fn workspace<T>(
    flight: &Flight,
    image: &str,
    io: impl FnOnce(std::process::ChildStdin, std::process::ChildStdout) -> ResultOf<T>,
) -> ResultOf<T> {
    let mut lease = flight.lease.lock().unwrap_or_else(|e| e.into_inner());
    flight.check()?;
    let tmp = tempfile::tempdir().map_err(|_| "Missing private storage")?;
    let dir = tmp.path();
    let cid = dir.join("id");
    let mut create = docker(dir);
    cell::configure(&mut create, image, &cid)?;
    let output = lifecycle(
        &mut create,
        Some(&flight.cancelled),
        Duration::from_secs(15),
    )?;
    let id = String::from_utf8(output).map_err(|_| "Invalid container identity")?;
    let id = id.trim().to_owned();
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid container identity".into());
    }
    let mut start = docker(dir);
    start.args(["start", "-ai", &id]);
    *lease = Some((tmp, id));
    drop(lease);
    let result = flight.run(&mut start, io);
    flight.cleanup()?;
    result
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Task {
    path: String,
    version: String,
    goal: String,
    agent: Agent,
    slot: u16,
}
#[tauri::command]
pub async fn execute_task(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    task: Task,
) -> Result<String, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || execute(&app, &root, repo_id.key(), task))
        .await
        .map_err(|_| CommandError::Internal)?
        .map_err(CommandError::Agent)
}

fn execute(app: &AppHandle, root: &Path, repo: &str, task: Task) -> ResultOf<String> {
    let runs = app.state::<Runs>();
    let dialog = runs
        .cloud_dialog
        .try_lock()
        .map_err(|_| "A confirmation is already pending")?;
    let marker = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "No local storage")?
        .join("guardian.image");
    if marker.is_symlink() || !marker.is_file() {
        return Err("Disabled. Provision a reviewed local image first.".into());
    }
    let image = fs::read_to_string(&marker).map_err(|_| "Cannot read image ID")?;
    let image = image.trim();
    let read = || -> ResultOf<String> {
        if root.canonicalize().ok().as_deref() != Some(root) {
            return Err("Workspace moved".into());
        }
        cell::verify_path(root, &task.path)?;
        let file = read_source(root, &task.path).map_err(|_| "Cannot read source")?;
        if !file.editable || file.version != task.version {
            return Err("Stale or non-editable source".into());
        }
        cell::validate(&task.path, &file.text, &task.goal)?;
        Ok(file.text)
    };
    let source = read()?;
    let id = runs.next.fetch_add(1, Ordering::Relaxed) + 1;
    let revision = spectra_core::git::revision(root);
    let session = Session {
        provider: task.agent.identity().into(),
        repo: repo.into(),
        slot: task.slot,
    };
    let binding = digest(format!(
        "{session:?}/{id}/{image}/{revision:?}/{:?}/{:?}/{source:?}",
        task.path, task.goal
    ));
    let assignment = Assignment {
        session,
        revision: binding.clone(),
        parent: None,
        isolated: true,
    };
    record(app, "cell-request", &binding)?;
    let (ticket, permit) = {
        let gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
        (
            gate.ticket()?,
            gate.guardian.request(assignment, &binding, false)?,
        )
    };
    let mut notice = crate::authorization::notice(
        "Paid coding task authorization required",
        "Spectra is requesting permission to send this saved file and your objective to a paid AI API for a controlled coding task.",
        crate::authorization::Risk::High,
        format!(
            "Task #{id} · {:?} slot {} · endpoint {} · {} / {:?} · version {} · {} bytes",
            task.agent,
            task.slot,
            task.agent.endpoint(),
            root.display(),
            task.path,
            task.version,
            source.len()
        ),
    );
    notice.resources = vec![format!("{} (whole file, sent to the provider)", task.path)];
    notice.execution = "Edits and Python tests run in an isolated container; nothing is written to your files automatically.".into();
    notice.privileges = "The API key file you choose. Up to six model calls of 2048 output tokens; tool context may also be sent.".into();
    notice.approve = "The file and objective are sent and the task runs in isolation.".into();
    notice.deny = "Nothing is sent.".into();
    notice.policy = "Guardian: paid services and outbound data need explicit authorization.".into();
    notice.quote = Some(task.goal.clone());
    if !confirm(app, notice) {
        record(app, "cell-denied", &binding)?;
        return Err("Cancelled".into());
    }
    let key = pick_key(app, root, task.agent.identity())?;
    drop(dialog);
    let current = || {
        read().is_ok_and(|s| s == source)
            && spectra_core::git::revision(root) == revision
            && fs::read_to_string(&marker).is_ok_and(|m| m.trim() == image)
    };
    if !current() {
        return Err("Stale assignment".into());
    }
    record(app, "cell-consent", &binding)?;
    let flight = Arc::new(Flight::default());
    {
        let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
        gate.check(ticket)?;
        let mut cells = runs.cells.lock().map_err(|_| "Registry unavailable")?;
        gate.guardian.admit(id, permit, &binding, false)?;
        cells.insert(id, flight.clone());
    }
    let weak = Arc::downgrade(&flight);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(200));
        if let Some(f) = weak.upgrade() {
            f.cancel();
        }
    });
    let result = run_task(&flight, image, &task, &source, key.trim_end(), || {
        record(app, "cell-provider-call", &binding)
    });
    let unchanged = current();
    let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
    if !flight.pending() {
        runs.cells
            .lock()
            .map_err(|_| "Registry unavailable")?
            .remove(&id);
    }
    let cancelled =
        flight.check().is_err() || gate.check(ticket).is_err() || gate.guardian.paused(repo);
    let g = &mut gate.guardian;
    if result.is_err() {
        g.incident(
            id,
            "Controlled execution incomplete. Inspect Docker, usage and workspace before release.",
        );
    }
    if !flight.pending() {
        g.finish(id, false, vec![]);
    }
    if result.is_err() {
        g.journal.append("hold-high", repo)?;
    }
    if cancelled || !unchanged {
        g.journal.append("cell-invalidated", &binding)?;
        return Err("Cancelled or stale. No changes applied.".into());
    }
    let candidate = result?;
    g.journal.append(
        "cell-tested-draft",
        &format!("{binding}/{}", digest(&candidate)),
    )?;
    drop(gate);
    let key = crate::guardian::draft_key(repo, &task.path, &task.version, &candidate);
    let recovery = app.state::<crate::guardian::Recovery>();
    let mut drafts = recovery
        .drafts
        .lock()
        .map_err(|_| "Checkpoint storage unavailable")?;
    if drafts.len() == 32 {
        drafts.pop_front();
    }
    drafts.push_back((
        key,
        format!(
            "{} slot {} run #{id} · {binding}",
            task.agent.identity(),
            task.slot
        ),
    ));
    Ok(candidate)
}

fn run_task(
    flight: &Flight,
    image: &str,
    task: &Task,
    source: &str,
    key: &str,
    mut record_call: impl FnMut() -> ResultOf<()>,
) -> ResultOf<String> {
    let candidate = workspace(flight, image, |mut input, output| {
        let broken = "Agent channel closed";
        writeln!(
            input,
            "{}",
            json!({"mode":task.agent,"source":source,"goal":task.goal})
        )
        .map_err(|_| broken)?;
        let mut output = BufReader::new(output);
        for count in 0..=6 {
            let mut line = String::new();
            (&mut output)
                .take(262145)
                .read_line(&mut line)
                .map_err(|_| broken)?;
            if !line.ends_with('\n') || line.len() > 262144 {
                return Err("Invalid agent frame".into());
            }
            let frame: Frame =
                serde_json::from_str(&line).map_err(|_| "Unknown agent operation")?;
            match frame {
                Frame::Candidate(text) if count > 0 && text != source => {
                    cell::validate(&task.path, &text, &task.goal)?;
                    return Ok(text);
                }
                Frame::Call(call) if count < 6 => {
                    let mut cmd = http_client()?;
                    let config = Proposal::agent_transfer(task.agent, &mut cmd, key, call)?;
                    record_call()?;
                    let response = flight.run(&mut cmd, |mut writer, reader| {
                        writer.write_all(&config).map_err(|_| broken)?;
                        drop(writer);
                        let mut data = String::new();
                        reader
                            .take(LIMIT + 1)
                            .read_to_string(&mut data)
                            .map_err(|_| broken)?;
                        if data.len() as u64 > LIMIT {
                            return Err("Provider response budget exceeded".into());
                        }
                        Ok(data
                            .strip_suffix("200")
                            .ok_or("Provider rejected request")?
                            .to_owned())
                    })?;
                    writeln!(input, "{}", json!({"response":response})).map_err(|_| broken)?;
                }
                _ => return Err("No eligible change or call budget exhausted".into()),
            }
        }
        Err("Missing draft".into())
    })?;
    workspace(flight, image, |mut writer, _| {
        writeln!(writer, "{}", json!({"mode":"test","source":candidate}))
            .map_err(|_| "Cannot start tests".to_string())
    })?;
    Ok(candidate)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn lifecycle_deadlines_and_cancel_do_not_block_cleanup() {
        let aborted = AtomicBool::new(true);
        for state in [Some(&aborted), None] {
            let started = std::time::Instant::now();
            assert!(lifecycle(
                Command::new("/bin/sleep").arg("20"),
                state,
                Duration::from_millis(150)
            )
            .is_err());
            assert!(started.elapsed() < Duration::from_secs(5));
        }
        assert_eq!(
            lifecycle(
                Command::new("/bin/echo").arg("id"),
                None,
                Duration::from_secs(5)
            )
            .unwrap(),
            b"id\n"
        );
    }
}
