//! Editor Genesis in the desktop app: one background walker per watched
//! repository (see `spectra_core::genesis`). Each walk's changes go to the
//! main window as `genesis-changes`.
//!
//! Each repository's changes and part of their text are saved on this device
//! (`spectra_core::genesis_store`): at most every 10 s while there are new
//! changes, when its walker stops and when Spectra exits. They are restored
//! the next time the repository is watched.
//!
//! The open repository is also watched through the operating system
//! (`watcher.rs`). Its reports wake that repository's walker at once, and while
//! it covers a repository the walker's own schedule slows to a safety net.
//! Other repositories, or one the OS refused to watch, are walked every 1.5 s.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use spectra_core::genesis::{Genesis, Record};
use spectra_core::genesis_store::Store;
use tauri::{AppHandle, Emitter};

/// How often a repository the OS does not watch for Spectra is walked.
const INTERVAL: Duration = Duration::from_millis(1500);
/// How often a repository the OS watches is walked anyway, in case a change was missed.
const FALLBACK: Duration = Duration::from_secs(15);
/// Walks stop at this many entries; the overview says so.
const MAX_NODES: usize = 20_000;
/// Repositories watched at once; the one watched longest ago stops first.
const MAX_WATCHED: usize = 4;
/// Records sent when a view first asks.
const RECENT: usize = 2000;
/// New changes are saved at most this often.
const SAVE_EVERY: Duration = Duration::from_secs(10);

/// A repository's saved copy.
struct Saving {
    /// Why its saved history could not be read: nothing is saved over it.
    blocked: Option<String>,
    /// Changes not yet saved.
    dirty: bool,
    last: Instant,
    /// Why the last save failed.
    error: Option<String>,
}

/// Set when the OS reports a change; the walker clears it as it wakes.
#[derive(Default)]
struct Wake {
    woken: Mutex<bool>,
    ring: Condvar,
}

impl Wake {
    fn ring(&self) {
        *self.woken.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.ring.notify_all();
    }

    /// Until rung or `timeout` passes. A ring during a walk is kept for the next wait.
    fn wait(&self, timeout: Duration) {
        let woken = self.woken.lock().unwrap_or_else(|e| e.into_inner());
        let (mut woken, _) = self
            .ring
            .wait_timeout_while(woken, timeout, |w| !*w)
            .unwrap_or_else(|e| e.into_inner());
        *woken = false;
    }
}

struct Watch {
    genesis: Arc<Mutex<Genesis>>,
    stop: Arc<AtomicBool>,
    wake: Arc<Wake>,
    /// The OS watcher covers this repository.
    os: Arc<AtomicBool>,
    started: Instant,
    error: Arc<Mutex<Option<String>>>,
    saving: Arc<Mutex<Saving>>,
}

#[derive(Default)]
pub struct Watchers {
    map: Mutex<HashMap<String, Watch>>,
    /// The repository the OS watcher covers, if any.
    covered: Mutex<Option<String>>,
    /// Where history is saved; unset, nothing is saved (tests).
    dir: OnceLock<PathBuf>,
}

/// Save `key`'s new changes, unless its saved copy could not be read.
fn save(dir: Option<&Path>, key: &str, genesis: &Mutex<Genesis>, saving: &Mutex<Saving>) {
    let Some(dir) = dir else {
        return;
    };
    let mut s = saving.lock().unwrap_or_else(|e| e.into_inner());
    if s.blocked.is_some() || !s.dirty {
        return;
    }
    let saved = genesis.lock().unwrap_or_else(|e| e.into_inner()).saved();
    s.last = Instant::now();
    s.error = Store::new(dir.to_path_buf()).save(key, saved).err();
    // A failed save (another window holds the file, say) is tried again.
    s.dirty = s.error.is_some();
}

/// `key` stops being watched: save it now, before the map lets a new watch
/// of `key` load the file, and keep its walker from saving an older copy later.
fn retire(dir: Option<&Path>, key: &str, w: &Watch) {
    save(dir, key, &w.genesis, &w.saving);
    w.saving.lock().unwrap_or_else(|e| e.into_inner()).blocked = Some("No longer watched".into());
}

impl Watchers {
    /// Save history under `dir` from now on.
    pub fn save_in(&self, dir: PathBuf) {
        let _ = self.dir.set(dir);
    }

    /// Save every repository's new changes now (Spectra is exiting).
    pub fn save_all(&self) {
        let map = self.map.lock().unwrap_or_else(|e| e.into_inner());
        for (key, w) in map.iter() {
            save(
                self.dir.get().map(PathBuf::as_path),
                key,
                &w.genesis,
                &w.saving,
            );
        }
    }

    /// Delete `key`'s saved history and forget its changes; watching goes on.
    pub fn clear(&self, key: &str) -> Result<(), String> {
        let map = self.map.lock().unwrap_or_else(|e| e.into_inner());
        let watch = map.get(key);
        // Held while the file is deleted, so a save cannot run in between.
        let saving = watch.map(|w| w.saving.lock().unwrap_or_else(|e| e.into_inner()));
        if let Some(dir) = self.dir.get() {
            Store::new(dir.clone()).clear(key)?;
        }
        if let (Some(w), Some(mut s)) = (watch, saving) {
            w.genesis.lock().unwrap_or_else(|e| e.into_inner()).clear();
            s.blocked = None;
            s.dirty = false;
            s.error = None;
        }
        Ok(())
    }

    /// The OS watcher now covers `key` (or nothing): its walker slows to the safety net,
    /// and every other walker goes back to its own schedule.
    pub fn cover(&self, key: Option<&str>) {
        *self.covered.lock().unwrap_or_else(|e| e.into_inner()) = key.map(str::to_owned);
        for (k, w) in self.map.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            w.os.store(key == Some(k.as_str()), Ordering::Relaxed);
            w.wake.ring();
        }
    }

    /// The OS watcher stopped watching `key` (if it still covered it).
    pub fn uncover(&self, key: &str) {
        let covered = self
            .covered
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if covered.as_deref() == Some(key) {
            self.cover(None);
        }
    }

    /// Stop watching `key` (a removed worktree): its walker saves and ends.
    pub fn forget(&self, key: &str) {
        let mut map = self.map.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(w) = map.get(key) {
            retire(self.dir.get().map(PathBuf::as_path), key, w);
        }
        map.remove(key);
    }

    /// Files changed in `key`: walk it now.
    pub fn wake(&self, key: &str) {
        if let Some(w) = self.map.lock().unwrap_or_else(|e| e.into_inner()).get(key) {
            w.wake.ring();
        }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        self.wake.ring();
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
    /// Records up to this seq were saved by an earlier launch (0: none).
    pub restored_through: u64,
    /// History is saved on this device.
    pub saving: bool,
    /// Why saved history could not be read or saved, if so.
    pub saved_error: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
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
    let app = app.clone();
    watch_with(watchers, key, root, move |batch| {
        let _ = app.emit_to("main", "genesis-changes", batch);
    })
}

/// [`watch`], with each walk's changes handed to `send`.
fn watch_with(
    watchers: &Watchers,
    key: &str,
    root: PathBuf,
    send: impl Fn(Batch) + Send + 'static,
) -> Overview {
    // The first walk is where watching starts; take it before answering, so a
    // change made right after this call is seen as a change. It can take
    // seconds on a large repository, so it is taken without holding the map:
    // other repositories' walks, versions and the OS watcher's wake-ups go on.
    let started = !watchers
        .map
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(key);
    let dir = watchers.dir.get().cloned();
    let begin = || {
        // Continue from the saved history, if there is one that can be read.
        let (mut g, blocked) = match dir.as_ref().map(|d| Store::new(d.clone()).load(key)) {
            Some(Ok(Some(saved))) => (Genesis::restore(saved, MAX_NODES), None),
            Some(Err(e)) => (Genesis::new(MAX_NODES), Some(e)),
            _ => (Genesis::new(MAX_NODES), None),
        };
        let r = g.tick(&root, now_ms());
        (g, r, blocked)
    };
    let first = started.then(begin);
    let mut map = watchers.map.lock().unwrap_or_else(|e| e.into_inner());
    if !map.contains_key(key) {
        if map.len() >= MAX_WATCHED {
            if let Some(oldest) = map
                .iter()
                .min_by_key(|(_, w)| w.started)
                .map(|(k, _)| k.clone())
            {
                if let Some(w) = map.get(&oldest) {
                    retire(dir.as_deref(), &oldest, w);
                }
                map.remove(&oldest);
            }
        }
        // Rarely the repository stopped being watched between the two looks:
        // then the walk is taken here.
        let (genesis, first, blocked) = first.unwrap_or_else(begin);
        let covered = watchers
            .covered
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_deref()
            == Some(key);
        let watch = Watch {
            genesis: Arc::new(Mutex::new(genesis)),
            stop: Arc::new(AtomicBool::new(false)),
            wake: Arc::new(Wake::default()),
            os: Arc::new(AtomicBool::new(covered)),
            started: Instant::now(),
            error: Arc::new(Mutex::new(None)),
            saving: Arc::new(Mutex::new(Saving {
                blocked,
                dirty: false,
                last: Instant::now(),
                error: None,
            })),
        };
        if let Err(e) = first {
            *watch.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
        }
        let (genesis, stop, error, key2, wake, os, saving) = (
            watch.genesis.clone(),
            watch.stop.clone(),
            watch.error.clone(),
            key.to_owned(),
            watch.wake.clone(),
            watch.os.clone(),
            watch.saving.clone(),
        );
        std::thread::spawn(move || {
            let mut rest = Duration::ZERO;
            loop {
                // A slow walk (a large repository, a slow disk) is not repeated back to back,
                // even when the OS reports changes all the time.
                std::thread::sleep(rest);
                let every = if os.load(Ordering::Relaxed) {
                    FALLBACK
                } else {
                    INTERVAL
                };
                wake.wait(every.saturating_sub(rest));
                if stop.load(Ordering::Relaxed) {
                    save(dir.as_deref(), &key2, &genesis, &saving);
                    break;
                }
                let started = Instant::now();
                let (result, watched, truncated) = {
                    let mut g = genesis.lock().unwrap_or_else(|e| e.into_inner());
                    let r = g.tick(&root, now_ms());
                    (r, g.watched(), g.truncated())
                };
                rest = started.elapsed() * 4;
                match result {
                    Ok(records) => {
                        *error.lock().unwrap_or_else(|e| e.into_inner()) = None;
                        if !records.is_empty() {
                            saving.lock().unwrap_or_else(|e| e.into_inner()).dirty = true;
                            send(Batch {
                                repo_id: key2.clone(),
                                records,
                                watched,
                                truncated,
                            });
                        }
                    }
                    Err(e) => {
                        *error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string())
                    }
                }
                let due = saving
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .last
                    .elapsed()
                    >= SAVE_EVERY;
                if due {
                    save(dir.as_deref(), &key2, &genesis, &saving);
                }
            }
        });
        map.insert(key.to_owned(), watch);
    }
    let w = &map[key];
    let error = w.error.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let saved_error = {
        let s = w.saving.lock().unwrap_or_else(|e| e.into_inner());
        s.blocked.clone().or_else(|| s.error.clone())
    };
    let g = w.genesis.lock().unwrap_or_else(|e| e.into_inner());
    Overview {
        restored_through: g.restored_through(),
        saving: watchers.dir.get().is_some(),
        saved_error,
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{channel, Receiver};

    const WAIT: Duration = Duration::from_secs(10);

    fn repo(files: &[&str]) -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        for f in files {
            let p = d.path().join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "first\n").unwrap();
        }
        d
    }

    fn start(w: &Watchers, key: &str, root: &std::path::Path) -> (Overview, Receiver<Batch>) {
        let (tx, rx) = channel();
        let tx = Mutex::new(tx);
        let o = watch_with(w, key, root.to_path_buf(), move |b| {
            let _ = tx.lock().unwrap().send(b);
        });
        (o, rx)
    }

    #[test]
    fn a_change_made_after_watching_starts_reaches_the_window_once() {
        let d = repo(&["src/a.rs"]);
        let w = Watchers::default();
        let (first, rx) = start(&w, "r", d.path());
        // The first walk is the baseline: nothing recorded, the entries counted.
        assert!(first.records.is_empty());
        assert!(first.watched >= 2, "{}", first.watched);
        assert_eq!(first.error, None);
        std::fs::write(d.path().join("src/a.rs"), "second\n").unwrap();
        std::fs::write(d.path().join("src/b.rs"), "new\n").unwrap();
        let mut seen = Vec::new();
        let deadline = Instant::now() + WAIT;
        while seen.len() < 2 && Instant::now() < deadline {
            if let Ok(b) = rx.recv_timeout(Duration::from_millis(200)) {
                assert_eq!(b.repo_id, "r");
                seen.extend(b.records.into_iter().map(|r| r.path));
            }
        }
        seen.sort();
        assert_eq!(seen, ["src/a.rs", "src/b.rs"]);
        // A second view asking again joins the same walker: the records are there once.
        let (again, rx2) = start(&w, "r", d.path());
        assert_eq!(again.records.len(), 2);
        std::fs::write(d.path().join("src/c.rs"), "x\n").unwrap();
        let b = rx
            .recv_timeout(WAIT)
            .expect("the first walker still reports");
        assert_eq!(b.records.len(), 1);
        assert!(
            rx2.recv_timeout(INTERVAL * 2).is_err(),
            "no second walker was started"
        );
    }

    #[test]
    fn the_os_watcher_wakes_a_walk_and_covered_repositories_are_walked_less() {
        let d = repo(&["a.txt"]);
        let w = Watchers::default();
        w.cover(Some("r"));
        let (_, rx) = start(&w, "r", d.path());
        std::fs::write(d.path().join("a.txt"), "changed\n").unwrap();
        // Covered: no walk on the 1.5 s schedule.
        assert!(rx.recv_timeout(INTERVAL * 2).is_err());
        // The OS reports the change: a walk at once.
        let woke = Instant::now();
        w.wake("r");
        let b = rx.recv_timeout(WAIT).expect("a woken walk reports");
        assert!(woke.elapsed() < INTERVAL, "{:?}", woke.elapsed());
        assert_eq!(b.records[0].path, "a.txt");
        // The OS watcher stops (another repository, or it failed): back to 1.5 s walks.
        w.cover(Some("other"));
        std::fs::write(d.path().join("b.txt"), "new\n").unwrap();
        let b = rx
            .recv_timeout(WAIT)
            .expect("walked on its own schedule again");
        assert_eq!(b.records[0].path, "b.txt");
        w.uncover("r");
        assert_eq!(w.covered.lock().unwrap().as_deref(), Some("other"));
        w.wake("not watched");
    }

    #[test]
    fn a_fifth_repository_stops_the_walker_watched_longest() {
        let w = Watchers::default();
        let dirs: Vec<_> = (0..5).map(|_| repo(&["a.txt"])).collect();
        let mut rxs = Vec::new();
        for (i, d) in dirs.iter().enumerate() {
            rxs.push(start(&w, &format!("r{i}"), d.path()).1);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(w.map.lock().unwrap().len(), MAX_WATCHED);
        assert!(!w.map.lock().unwrap().contains_key("r0"));
        for d in &dirs {
            std::fs::write(d.path().join("a.txt"), "changed\n").unwrap();
        }
        // The still-watched repositories report; the stopped one never does.
        for rx in &rxs[1..] {
            assert!(rx.recv_timeout(WAIT).is_ok());
        }
        assert!(rxs[0].recv_timeout(INTERVAL * 2).is_err());
        assert_eq!(version(&w, "r0", 1), None);
    }

    #[test]
    fn history_is_saved_restored_after_a_restart_and_cleared() {
        let d = repo(&["a.txt"]);
        let store = tempfile::tempdir().unwrap();
        let key = "r00000000000000aa";
        let w = Watchers::default();
        w.save_in(store.path().join("genesis"));
        let (first, rx) = start(&w, key, d.path());
        assert!(first.saving && first.saved_error.is_none());
        std::fs::write(d.path().join("a.txt"), "second\n").unwrap();
        rx.recv_timeout(WAIT).expect("the change is reported");
        // Spectra exits: what is not yet saved is saved.
        w.save_all();
        drop(w);
        // The next launch starts from the saved history.
        let w = Watchers::default();
        w.save_in(store.path().join("genesis"));
        let (again, _rx) = start(&w, key, d.path());
        assert_eq!(again.records.len(), 1);
        assert_eq!(again.restored_through, again.records[0].seq);
        let v = again.records[0].version.unwrap();
        assert_eq!(version(&w, key, v).as_deref(), Some("second\n"));
        w.clear(key).unwrap();
        assert!(start(&w, key, d.path()).0.records.is_empty());
        assert!(!store
            .path()
            .join("genesis")
            .join(format!("{key}.json"))
            .exists());
    }

    #[test]
    fn a_repository_reopened_right_after_it_stops_keeps_its_changes() {
        let d = repo(&["a.txt"]);
        let store = tempfile::tempdir().unwrap();
        let key = "r00000000000000cc";
        let w = Watchers::default();
        w.save_in(store.path().join("genesis"));
        let (_, rx) = start(&w, key, d.path());
        std::fs::write(d.path().join("a.txt"), "second\n").unwrap();
        rx.recv_timeout(WAIT).expect("the change is reported");
        // Stopped and watched again at once, before its walker wakes to save.
        w.forget(key);
        let (again, _rx) = start(&w, key, d.path());
        assert_eq!(again.records.len(), 1, "the change was saved on stopping");
        assert_eq!(again.restored_through, again.records[0].seq);
    }

    #[test]
    fn a_failed_save_is_tried_again() {
        let d = repo(&["a.txt"]);
        let store = tempfile::tempdir().unwrap();
        let key = "r00000000000000dd";
        let dir = store.path().join("genesis");
        let w = Watchers::default();
        w.save_in(dir.clone());
        let (_, rx) = start(&w, key, d.path());
        // Then a file where the folder should be: saving fails.
        std::fs::write(&dir, "in the way").unwrap();
        std::fs::write(d.path().join("a.txt"), "second\n").unwrap();
        rx.recv_timeout(WAIT).expect("the change is reported");
        w.save_all();
        {
            let map = w.map.lock().unwrap();
            let s = map[key].saving.lock().unwrap();
            assert!(s.error.is_some() && s.dirty, "still to be saved");
        }
        std::fs::remove_file(&dir).unwrap();
        w.save_all();
        assert!(dir.join(format!("{key}.json")).exists());
    }

    #[test]
    fn unreadable_saved_history_is_reported_and_never_overwritten() {
        let d = repo(&["a.txt"]);
        let store = tempfile::tempdir().unwrap();
        let key = "r00000000000000bb";
        let file = store.path().join("genesis").join(format!("{key}.json"));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "damaged").unwrap();
        let w = Watchers::default();
        w.save_in(store.path().join("genesis"));
        let (o, rx) = start(&w, key, d.path());
        assert!(o.saved_error.is_some());
        std::fs::write(d.path().join("a.txt"), "second\n").unwrap();
        rx.recv_timeout(WAIT).expect("watching goes on");
        w.save_all();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "damaged");
    }

    #[test]
    fn a_folder_that_goes_away_is_reported_and_watching_resumes_when_it_returns() {
        let d = repo(&["a.txt"]);
        let root = d.path().join("repo");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        let w = Watchers::default();
        let (_, rx) = start(&w, "r", &root);
        let aside = d.path().join("aside");
        std::fs::rename(&root, &aside).unwrap();
        let deadline = Instant::now() + WAIT;
        let mut error = None;
        while error.is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(200));
            error = start(&w, "r", &root).0.error;
        }
        assert!(error.is_some(), "the overview says the walk failed");
        std::fs::rename(&aside, &root).unwrap();
        std::fs::write(root.join("a.txt"), "two\n").unwrap();
        let b = rx.recv_timeout(WAIT).expect("changes are reported again");
        assert_eq!(b.records[0].path, "a.txt");
        assert_eq!(start(&w, "r", &root).0.error, None);
    }
}
