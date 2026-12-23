//! Editor Genesis in the desktop app: one background walker per watched
//! repository (see `spectra_core::genesis`). Each walk's changes go to the
//! main window as `genesis-changes`. Nothing is written to disk.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use spectra_core::genesis::{Genesis, Record};
use tauri::{AppHandle, Emitter};

/// The quickest a repository is walked again.
const INTERVAL: Duration = Duration::from_millis(1500);
/// Walks stop at this many entries; the overview says so.
const MAX_NODES: usize = 20_000;
/// Repositories watched at once; the one watched longest ago stops first.
const MAX_WATCHED: usize = 4;
/// Records sent when a view first asks.
const RECENT: usize = 2000;

struct Watch {
    genesis: Arc<Mutex<Genesis>>,
    stop: Arc<AtomicBool>,
    started: Instant,
    error: Arc<Mutex<Option<String>>>,
}

#[derive(Default)]
pub struct Watchers {
    map: Mutex<HashMap<String, Watch>>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub records: Vec<Record>,
    /// Entries in the last walk.
    pub watched: usize,
    pub truncated: bool,
    pub max_entries: usize,
    pub interval_ms: u64,
    /// Why the last walk failed, if it did (for example, the folder is gone).
    pub error: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Batch {
    repo_id: String,
    records: Vec<Record>,
    watched: usize,
    truncated: bool,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Start watching `root` (once) and return what has been recorded so far.
pub fn watch(app: &AppHandle, watchers: &Watchers, key: &str, root: PathBuf) -> Overview {
    // The first walk is where watching starts; take it before answering, so a
    // change made right after this call is seen as a change. It can take
    // seconds on a large repository, so it is taken without holding the map:
    // other repositories' walks, versions and the OS watcher's wake-ups go on.
    let started = !watchers
        .map
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(key);
    let first = started.then(|| {
        let mut g = Genesis::new(MAX_NODES);
        let r = g.tick(&root, now_ms());
        (g, r)
    });
    let mut map = watchers.map.lock().unwrap_or_else(|e| e.into_inner());
    if !map.contains_key(key) {
        if map.len() >= MAX_WATCHED {
            if let Some(oldest) = map
                .iter()
                .min_by_key(|(_, w)| w.started)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest);
            }
        }
        // Rarely the repository stopped being watched between the two looks:
        // then the walk is taken here.
        let (genesis, first) = first.unwrap_or_else(|| {
            let mut g = Genesis::new(MAX_NODES);
            let r = g.tick(&root, now_ms());
            (g, r)
        });
        let watch = Watch {
            genesis: Arc::new(Mutex::new(genesis)),
            stop: Arc::new(AtomicBool::new(false)),
            started: Instant::now(),
            error: Arc::new(Mutex::new(None)),
        };
        if let Err(e) = first {
            *watch.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
        }
        let (genesis, stop, error, app, key2) = (
            watch.genesis.clone(),
            watch.stop.clone(),
            watch.error.clone(),
            app.clone(),
            key.to_owned(),
        );
        std::thread::spawn(move || {
            let mut pause = INTERVAL;
            loop {
                std::thread::sleep(pause);
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                let started = Instant::now();
                let (result, watched, truncated) = {
                    let mut g = genesis.lock().unwrap_or_else(|e| e.into_inner());
                    let r = g.tick(&root, now_ms());
                    (r, g.watched(), g.truncated())
                };
                // A slow walk (a large repository, a slow disk) is not repeated back to back.
                pause = INTERVAL.max(started.elapsed() * 4);
                match result {
                    Ok(records) => {
                        *error.lock().unwrap_or_else(|e| e.into_inner()) = None;
                        if !records.is_empty() {
                            let _ = app.emit_to(
                                "main",
                                "genesis-changes",
                                Batch {
                                    repo_id: key2.clone(),
                                    records,
                                    watched,
                                    truncated,
                                },
                            );
                        }
                    }
                    Err(e) => {
                        *error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string())
                    }
                }
            }
        });
        map.insert(key.to_owned(), watch);
    }
    let w = &map[key];
    let error = w.error.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let g = w.genesis.lock().unwrap_or_else(|e| e.into_inner());
    Overview {
        records: g.recent(RECENT),
        watched: g.watched(),
        truncated: g.truncated(),
        max_entries: MAX_NODES,
        interval_ms: INTERVAL.as_millis() as u64,
        error,
    }
}

/// A kept version's text, if the repository is watched and the version kept.
pub fn version(watchers: &Watchers, key: &str, id: u64) -> Option<String> {
    let map = watchers.map.lock().unwrap_or_else(|e| e.into_inner());
    let g = map
        .get(key)?
        .genesis
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    g.version(id).map(|t| t.to_string())
}
