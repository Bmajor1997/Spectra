//! One supervised transfer. Only the OS HTTP client runs locally.
use crate::{
    agents::Runs,
    guardian::{confirm, record},
    proc::{command, ManagedChild},
    registry::RepoId,
    root_of, AppState, CommandError,
};
use spectra_core::guardian::{
    controlled::{Proposal, Provider, LIMIT},
    digest, Assignment, Session,
};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{atomic::Ordering, Arc, Mutex},
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn controlled_review(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    provider: Provider,
    excerpt: String,
) -> Result<String, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        review(&app, &root, repo_id.key(), provider, &excerpt)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

fn review(
    app: &AppHandle,
    root: &Path,
    repo: &str,
    provider: Provider,
    text: &str,
) -> Result<String, String> {
    let marker = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Missing local directory")?
        .join("controlled.enabled");
    let enabled = || -> Result<(), String> {
        if marker.is_symlink()
            || !marker.is_file()
            || std::fs::metadata(&marker)
                .map_err(|_| "Missing opt-in")?
                .len()
                != 0
        {
            return Err("Disabled. See docs/CONTROLLED.md for the local opt-in.".into());
        }
        Ok(())
    };
    enabled()?;
    let runs = app.state::<Runs>();
    let dialog = runs
        .cloud_dialog
        .try_lock()
        .map_err(|_| "Another cloud confirmation is pending")?;
    let request = Proposal::new(provider, text).inspect_err(|_| {
        let _ = record(app, "sharing-blocked", repo);
    })?;
    let assignment = Assignment {
        session: Session {
            provider: request.identity().into(),
            repo: repo.into(),
            slot: 1,
        },
        parent: None,
        isolated: true,
        revision: digest(request.payload()),
    };
    let id = runs.next.fetch_add(1, Ordering::Relaxed) + 1;
    let subject = format!("{id}/{assignment:?}");
    record(app, "controlled-request", &subject)?;
    let (ticket, permit) = {
        let gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
        (
            gate.ticket()?,
            gate.guardian
                .request(assignment, request.payload(), false)?,
        )
    };
    let mut notice = crate::authorization::notice(
        "Paid API request authorization required",
        "Spectra is requesting permission to send the quoted excerpt to a paid AI API for one review.",
        crate::authorization::Risk::High,
        format!(
            "Request #{id} · endpoint {} · workspace (not sent) {} · at most 1024 output tokens · no tools",
            request.endpoint(),
            root.display()
        ),
    );
    notice.resources = vec!["The quoted excerpt below, sent to the provider".into()];
    notice.execution =
        "The provider's servers; it may retain the content. Billed to your API key.".into();
    notice.privileges = "The API key file you choose next.".into();
    notice.approve =
        "The excerpt is sent once and the reply shown. Cancel if the excerpt is clipped.".into();
    notice.deny = "Nothing is sent.".into();
    notice.policy = "Guardian: paid services and outbound data need explicit authorization.".into();
    notice.quote = Some(request.preview().to_string());
    if !confirm(app, notice) {
        record(app, "controlled-denied", &subject)?;
        return Err("Cancelled".into());
    }
    let key = pick_key(app, root, request.identity())?;
    let mut cmd = http_client()?;
    let config = request.configure(&mut cmd, key.trim_end())?;
    if root.canonicalize().ok().as_deref() != Some(root) {
        return Err("Worktree changed".into());
    }
    enabled()?;
    record(app, "controlled-consent", &subject)?;
    drop(dialog);
    let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
    gate.check(ticket)?;
    let mut children = runs
        .children
        .lock()
        .map_err(|_| "Process registry unavailable")?;
    let g = &mut gate.guardian;
    g.admit(id, permit, request.payload(), false)?;
    let launched = g
        .journal
        .append("controlled-approved", &subject)
        .and_then(|_| {
            cmd.spawn()
                .map_err(|_| "System curl unavailable".to_string())
        });
    let mut process = match launched {
        Ok(c) => c,
        Err(e) => {
            g.finish(id, false, vec![]);
            return Err(e);
        }
    };
    let pipes = process.stdin.take().zip(process.stdout.take());
    let child = Arc::new(Mutex::new(ManagedChild::new(process)));
    children.insert(id, child.clone());
    drop(children);
    drop(gate);
    let mut data = Vec::new();
    let transferred = pipes.is_some_and(|(mut input, output)| {
        let sent = input.write_all(&config).is_ok();
        drop(input);
        sent && output.take(LIMIT + 1).read_to_end(&mut data).is_ok() && data.len() as u64 <= LIMIT
    });
    if !transferred {
        runs.stop(id);
    }
    let (status, stopped) = loop {
        if let Some(done) = child.lock().unwrap_or_else(|e| e.into_inner()).poll() {
            break done;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    };
    let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
    runs.children
        .lock()
        .map_err(|_| "Process registry unavailable")?
        .remove(&id);
    let cancelled = stopped || gate.check(ticket).is_err() || gate.guardian.paused(repo);
    let g = &mut gate.guardian;
    let result = if cancelled {
        Err("Review interrupted".into())
    } else if !transferred || !status.is_some_and(|s| s.success()) {
        Err("Transfer failed. Check API access and budgets before retrying.".into())
    } else {
        request.parse(&data)
    };
    let incident = !cancelled
        && (data.len() as u64 > LIMIT || (status.is_some_and(|s| s.success()) && result.is_err()));
    if incident {
        g.incident(id, "Unsafe or invalid cloud reply. Verify before release.");
    }
    g.finish(id, false, vec![]);
    if incident {
        let ids = g.active(repo);
        let saved = g.journal.append("hold-high", repo);
        drop(gate);
        for other in ids {
            runs.stop(other);
        }
        saved?;
    } else {
        g.journal.append(
            if result.is_ok() {
                "controlled-report"
            } else {
                "controlled-incomplete"
            },
            &subject,
        )?;
    }
    result
}

pub(crate) fn pick_key(app: &AppHandle, root: &Path, identity: &str) -> Result<String, String> {
    let key_path = app
        .dialog()
        .file()
        .set_title(format!(
            "Select a private {} API key file outside your workspace",
            identity
        ))
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok())
        .ok_or("No credential selected")?;
    let meta = key_path
        .symlink_metadata()
        .map_err(|_| "Key file unavailable")?;
    if !meta.is_file()
        || meta.len() > 260
        || key_path
            .canonicalize()
            .map_err(|_| "Invalid key path")?
            .starts_with(root)
    {
        return Err("Use an external regular key file".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err("Restrict credential file permissions to owner only".into());
        }
    }
    let mut key = String::new();
    std::fs::File::open(key_path)
        .and_then(|file| file.take(261).read_to_string(&mut key))
        .map_err(|_| "Cannot load credential")?;
    Ok(key)
}
pub(crate) fn http_client() -> Result<std::process::Command, String> {
    let exe = PathBuf::from(if cfg!(windows) {
        r"C:\Windows\System32\curl.exe"
    } else {
        "/usr/bin/curl"
    });
    let mut cmd = command(&exe);
    cmd.current_dir(exe.parent().ok_or("System client unavailable")?);
    Ok(cmd)
}
