//! Resource usage of agent runs (master brief §18, H2): measured by Spectra
//! from the operating system, and reported by the CLIs. Shown in Mission
//! Control; the optional memory ceiling is enforced from these measurements.
//!
//! - Linux: `/proc` for the run's process group and every descendant of its
//!   leader (resident memory, summed per process).
//! - Windows: a job object per run, nested in Spectra's own job (CPU time,
//!   active processes; memory is the working set summed over the job's
//!   processes, as on Linux).
//! - Elsewhere: not measured; only output bytes and reported usage.
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use serde::Serialize;
use spectra_agents::AgentKind;
use spectra_core::usage::{Meter, Reported};
use tauri::{AppHandle, Manager, State};

use crate::registry::RepoId;
use crate::CommandError;

/// Ended runs kept for Mission Control.
const KEPT: usize = 30;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    run_id: u64,
    #[serde(skip)]
    repo: String,
    /// CL-01, CX-02, …
    who: String,
    agent: AgentKind,
    started_ms: u128,
    ended_ms: Option<u128>,
    /// completed, failed or stopped, once ended.
    outcome: Option<&'static str>,
    meter: Meter,
}

/// How a run's processes are found again for the next measurement.
struct Probe {
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    leader: u32,
    #[cfg(windows)]
    job: Option<crate::proc::RunJob>,
}

#[derive(Default)]
pub struct Usage {
    runs: Mutex<HashMap<u64, (Entry, Probe)>>,
    ended: Mutex<VecDeque<Entry>>,
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default()
}

/// What this platform measures, for the page.
const fn method() -> (&'static str, &'static str) {
    if cfg!(target_os = "linux") {
        (
            "linux",
            "Measured every two seconds from /proc: the run's process group and every process below it. Memory is resident memory summed per process, so pages shared between them are counted more than once.",
        )
    } else if cfg!(windows) {
        (
            "windows",
            "Measured every two seconds from a job object holding the run's processes. Memory is the working set summed per process, so pages shared between them are counted more than once.",
        )
    } else {
        (
            "other",
            "CPU, memory and processes are not measured on this platform yet; output and reported usage are.",
        )
    }
}

#[cfg(target_os = "linux")]
fn measure(probe: &Probe) -> Option<spectra_core::usage::Sample> {
    use spectra_core::usage::{parse_stat, Sample};
    // SAFETY: sysconf has no preconditions.
    let (ticks, page) = unsafe {
        (
            libc::sysconf(libc::_SC_CLK_TCK),
            libc::sysconf(libc::_SC_PAGESIZE),
        )
    };
    let procs: Vec<_> = std::fs::read_dir("/proc")
        .ok()?
        .flatten()
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .bytes()
                .all(|b| b.is_ascii_digit())
        })
        .filter_map(|e| std::fs::read_to_string(e.path().join("stat")).ok())
        .filter_map(|t| parse_stat(&t))
        .collect();
    Some(Sample::of(
        &procs,
        probe.leader,
        u64::try_from(ticks).unwrap_or(100),
        u64::try_from(page).unwrap_or(4096),
    ))
}

#[cfg(windows)]
fn measure(probe: &Probe) -> Option<spectra_core::usage::Sample> {
    probe.job.as_ref()?.sample()
}

#[cfg(not(any(target_os = "linux", windows)))]
fn measure(_: &Probe) -> Option<spectra_core::usage::Sample> {
    None
}

fn usage(app: &AppHandle) -> Option<State<'_, Usage>> {
    app.try_state::<Usage>()
}

/// A run's process started.
pub fn started(
    app: &AppHandle,
    run_id: u64,
    repo: &str,
    who: String,
    agent: AgentKind,
    child: &std::process::Child,
) {
    let Some(u) = usage(app) else { return };
    let probe = Probe {
        leader: child.id(),
        #[cfg(windows)]
        job: crate::proc::RunJob::assign(child),
    };
    let entry = Entry {
        run_id,
        repo: repo.to_owned(),
        who,
        agent,
        started_ms: now_ms(),
        ended_ms: None,
        outcome: None,
        meter: Meter {
            measured: method().0 != "other",
            ..Meter::default()
        },
    };
    if let Ok(mut runs) = u.runs.lock() {
        runs.insert(run_id, (entry, probe));
    };
}

/// Measure a run now. Returns whether it is over `ceiling_mib` (0: off).
pub fn sample(app: &AppHandle, run_id: u64, ceiling_mib: u64) -> bool {
    let Some(u) = usage(app) else { return false };
    let Ok(mut runs) = u.runs.lock() else {
        return false;
    };
    let Some((entry, probe)) = runs.get_mut(&run_id) else {
        return false;
    };
    match measure(probe) {
        Some(s) => {
            entry.meter.record(s);
            entry.meter.over(ceiling_mib)
        }
        None => false,
    }
}

/// Bytes the run has written to its output so far.
pub fn output(app: &AppHandle, run_id: u64, bytes: u64) {
    if let Some(Ok(mut runs)) = usage(app).as_ref().map(|u| u.runs.lock()) {
        if let Some((e, _)) = runs.get_mut(&run_id) {
            e.meter.stdout_bytes = bytes;
        }
    }
}

/// A usage report from the CLI's own output.
pub fn reported(app: &AppHandle, run_id: u64, r: Reported) {
    if let Some(Ok(mut runs)) = usage(app).as_ref().map(|u| u.runs.lock()) {
        if let Some((e, _)) = runs.get_mut(&run_id) {
            e.meter.add_reported(r);
        }
    }
}

/// The run ended; keep its totals for Mission Control.
pub fn ended(app: &AppHandle, run_id: u64, outcome: &'static str) {
    let Some(u) = usage(app) else { return };
    let Some((mut entry, _)) = u.runs.lock().ok().and_then(|mut r| r.remove(&run_id)) else {
        return;
    };
    entry.ended_ms = Some(now_ms());
    entry.outcome = Some(outcome);
    // Current values no longer apply once the processes are gone.
    entry.meter.memory_bytes = 0;
    entry.meter.processes = 0;
    if let Ok(mut ended) = u.ended.lock() {
        if ended.len() == KEPT {
            ended.pop_back();
        }
        ended.push_front(entry);
    };
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    platform: &'static str,
    method: &'static str,
    memory_ceiling_mib: u64,
    capacity: usize,
    active_everywhere: usize,
    run_minutes: u64,
    stdout_limit_bytes: u64,
    stderr_limit_bytes: u64,
    running: Vec<Entry>,
    recent: Vec<Entry>,
}

/// This worktree's runs: running ones and the latest that ended, with the
/// limits that apply to them.
/// Async: it takes Guardian's gate (see center.rs).
#[tauri::command]
pub async fn resource_usage(
    usage: State<'_, Usage>,
    runs: State<'_, crate::agents::Runs>,
    repo_id: RepoId,
) -> Result<Report, CommandError> {
    let (ceiling, capacity) = {
        let gate = runs.gate.lock().map_err(|_| CommandError::Internal)?;
        (gate.guardian.memory_ceiling_mib(), gate.guardian.capacity())
    };
    let all = usage.runs.lock().map_err(|_| CommandError::Internal)?;
    let mut running: Vec<Entry> = all
        .values()
        .filter(|(e, _)| e.repo == repo_id.key())
        .map(|(e, _)| e.clone())
        .collect();
    running.sort_by_key(|e| e.run_id);
    let recent = usage
        .ended
        .lock()
        .map_err(|_| CommandError::Internal)?
        .iter()
        .filter(|e| e.repo == repo_id.key())
        .take(10)
        .cloned()
        .collect();
    let (platform, method) = method();
    Ok(Report {
        platform,
        method,
        memory_ceiling_mib: ceiling,
        capacity,
        active_everywhere: all.len(),
        run_minutes: crate::agents::RUN_MINUTES,
        stdout_limit_bytes: crate::agents::STDOUT_LIMIT,
        stderr_limit_bytes: crate::agents::STDERR_LIMIT,
        running,
        recent,
    })
}
