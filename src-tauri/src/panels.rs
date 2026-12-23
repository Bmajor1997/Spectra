//! Detached panels and displays (master brief §34): read-only views that open
//! in their own windows, so they can sit on another monitor, and commands that
//! move Spectra's windows between the connected displays.
//!
//! A panel window loads Spectra's own `panel.html`. It is a separate webview,
//! so it shares no memory with the main window: it reads what it shows from
//! the native side, through the few commands `may_call` grants it, and asks
//! the main window to act (reveal a file) through an event. It never sends to
//! agents, approves anything or changes files, so detaching or closing it
//! cannot touch drafts, sessions or runs. Where each panel was, and which were
//! open, is remembered in `panels.json`.

use crate::window_geometry::{restore_within, Display, Rect, SavedWindow};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Panel {
    /// The repository's activity timeline (read-only).
    Timeline,
    /// Guardian's live security activity (read-only).
    Security,
}

pub const ALL: [Panel; 2] = [Panel::Timeline, Panel::Security];

impl Panel {
    pub fn label(self) -> &'static str {
        match self {
            Panel::Timeline => "panel-timeline",
            Panel::Security => "panel-security",
        }
    }
    pub fn from_label(label: &str) -> Option<Panel> {
        ALL.into_iter().find(|p| p.label() == label)
    }
    pub fn title(self) -> &'static str {
        match self {
            Panel::Timeline => "Spectra · Activity Timeline",
            Panel::Security => "Spectra · Security activity",
        }
    }
}

/// The Spectra commands a panel window may call. Everything else, including
/// any command added later, is refused (see `window_may_call` in lib.rs).
pub fn may_call(panel: Panel, command: &str) -> bool {
    match command {
        "panel_context" | "panel_dock" | "displays_now" | "window_to_display" => true,
        "panel_timeline" | "panel_reveal" => panel == Panel::Timeline,
        "guardian_activity" => panel == Panel::Security,
        _ => false,
    }
}

/// A panel's preferred and minimum size, logical pixels.
const PREFERRED: (f64, f64) = (560.0, 720.0);
pub const MINIMUM: (f64, f64) = (360.0, 320.0);
const MARGIN: f64 = 24.0;

pub fn minimum(d: &Display) -> (u32, u32) {
    (
        ((MINIMUM.0 * d.scale).round() as u32).min(d.work.w),
        ((MINIMUM.1 * d.scale).round() as u32).min(d.work.h),
    )
}

/// A panel opened for the first time: the preferred size, fitted to the work
/// area, against its right edge.
pub fn fresh_rect(d: &Display) -> Rect {
    let work = d.work;
    let margin = (MARGIN * d.scale).round() as u32;
    let (min_w, min_h) = minimum(d);
    let fit = |pref: f64, avail: u32, min: u32| {
        ((pref * d.scale).round() as u32)
            .min(avail.saturating_sub(2 * margin))
            .max(min)
            .min(avail)
    };
    let w = fit(PREFERRED.0, work.w, min_w);
    let h = fit(PREFERRED.1, work.h, min_h);
    let right = margin.min(work.w - w);
    Rect {
        x: (work.x as i64 + work.w as i64 - w as i64 - right as i64) as i32,
        y: work.y + ((work.h - h) / 2) as i32,
        w,
        h,
    }
}

/// Where a panel opens: where it last was, if that is still on a connected
/// display, else a fresh placement on `current`.
pub fn placement(saved: Option<&SavedWindow>, displays: &[Display], current: &Display) -> Rect {
    saved
        .and_then(|s| restore_within(s, displays, minimum))
        .unwrap_or_else(|| fresh_rect(current))
}

/// A window moved to another display keeps its size (shrunk to fit the work
/// area, never below `min`) and is centred there.
pub fn moved_to(r: Rect, to: &Display, min: (u32, u32)) -> Rect {
    let work = to.work;
    let w = r.w.min(work.w).max(min.0.min(work.w));
    let h = r.h.min(work.h).max(min.1.min(work.h));
    Rect {
        x: work.x + ((work.w - w) / 2) as i32,
        y: work.y + ((work.h - h) / 2) as i32,
        w,
        h,
    }
}

/// Which display a window is on: the one its rectangle overlaps most; of
/// displays it overlaps equally (one display inside another, as some virtual
/// and mirrored set-ups report), the smallest, then the first.
pub fn display_of(r: &Rect, displays: &[Rect]) -> Option<usize> {
    let overlap = |d: &Rect| {
        let w = (r.x as i64 + r.w as i64).min(d.x as i64 + d.w as i64) - (r.x.max(d.x) as i64);
        let h = (r.y as i64 + r.h as i64).min(d.y as i64 + d.h as i64) - (r.y.max(d.y) as i64);
        w.max(0) * h.max(0)
    };
    displays
        .iter()
        .enumerate()
        .map(|(i, d)| (i, overlap(d), d.w as i64 * d.h as i64))
        .filter(|(_, o, _)| *o > 0)
        .max_by_key(|(i, o, area)| (*o, -area, -(*i as i64)))
        .map(|(i, _, _)| i)
}

/// What `panels.json` keeps.
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
pub struct Store {
    #[serde(default)]
    pub windows: BTreeMap<Panel, SavedWindow>,
    /// Panels that were open when Spectra last closed; reopened next time.
    #[serde(default)]
    pub open: Vec<Panel>,
}

/// Read the saved panels. A missing file is an empty store. A file that cannot
/// be parsed is moved aside first, so saving never overwrites the saved
/// layouts in it. A file that cannot be read at all, or moved aside, gives
/// `None`: the store starts empty and is not saved this session.
pub fn load_store(file: &std::path::Path) -> Option<Store> {
    let bytes = match std::fs::read(file) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Store::default()),
        Err(e) => {
            eprintln!(
                "spectra: {} could not be read ({e}); panels and layouts will not be saved this session",
                file.display()
            );
            return None;
        }
    };
    if let Ok(store) = serde_json::from_slice(&bytes) {
        return Some(store);
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let aside = file.with_extension(format!("unreadable-{now}.json"));
    match std::fs::rename(file, &aside) {
        Ok(()) => {
            eprintln!(
                "spectra: {} was unreadable and was moved to {}",
                file.display(),
                aside.display()
            );
            Some(Store::default())
        }
        Err(e) => {
            eprintln!(
                "spectra: {} is unreadable and could not be moved aside ({e}); panels and layouts will not be saved this session",
                file.display()
            );
            None
        }
    }
}

pub mod glue {
    use super::*;
    use crate::registry::RepoId;
    use crate::window_geometry::{display, place};
    use crate::{AppState, CommandError};
    use std::path::PathBuf;
    use std::sync::Mutex;
    use tauri::{
        AppHandle, Emitter, Manager, Runtime, State, WebviewUrl, WebviewWindow,
        WebviewWindowBuilder, Window, WindowEvent,
    };

    #[derive(Default)]
    struct Inner {
        loaded: bool,
        store: Store,
        bound: BTreeMap<Panel, RepoId>,
        /// The main window is gone: panels closing now are not being closed
        /// by the developer, so they stay in `open` for the next run.
        main_gone: bool,
        /// The saved file could not be read or moved aside: never write over it.
        frozen: bool,
    }

    #[derive(Default)]
    pub struct Panels(Mutex<Inner>);

    fn path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
        app.path()
            .app_config_dir()
            .ok()
            .map(|d| d.join("panels.json"))
    }

    fn with<R: Runtime, T>(app: &AppHandle<R>, f: impl FnOnce(&mut Inner) -> T) -> Option<T> {
        let panels = app.state::<Panels>();
        let mut inner = panels.0.lock().ok()?;
        if !inner.loaded {
            inner.loaded = true;
            match path(app).map(|p| load_store(&p)) {
                Some(Some(store)) => inner.store = store,
                Some(None) => inner.frozen = true,
                None => {}
            }
        }
        Some(f(&mut inner))
    }

    fn save<R: Runtime>(app: &AppHandle<R>, inner: &Inner) {
        if inner.frozen {
            return;
        }
        let store = &inner.store;
        if let Some(p) = path(app) {
            if let Some(dir) = p.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            if let Ok(json) = serde_json::to_vec_pretty(store) {
                let _ = std::fs::write(p, json);
            }
        }
    }

    fn displays<R: Runtime>(w: &WebviewWindow<R>) -> Vec<(tauri::Monitor, Display)> {
        w.available_monitors()
            .unwrap_or_default()
            .into_iter()
            .map(|m| {
                let d = display(&m);
                (m, d)
            })
            .collect()
    }

    fn open_now<R: Runtime>(app: &AppHandle<R>) -> Vec<Panel> {
        ALL.into_iter()
            .filter(|p| app.get_webview_window(p.label()).is_some())
            .collect()
    }

    fn changed<R: Runtime>(app: &AppHandle<R>) {
        let _ = app.emit_to("main", "panels-changed", open_now(app));
    }

    fn panel_of(window: &WebviewWindow) -> Result<Panel, CommandError> {
        Panel::from_label(window.label()).ok_or(CommandError::Internal)
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct PanelState {
        open: Vec<Panel>,
        /// Open when Spectra last closed.
        remembered: Vec<Panel>,
    }

    /// Which panels are open now and which were open last time (main window).
    #[tauri::command]
    pub fn panel_state(app: AppHandle) -> PanelState {
        PanelState {
            open: open_now(&app),
            remembered: with(&app, |i| i.store.open.clone()).unwrap_or_default(),
        }
    }

    /// Open a panel in its own window, or bind it to `repo_id` and bring it
    /// forward (main window). With `focus` false (following the main window
    /// to another repository, reopening at start), focus stays where it is.
    #[tauri::command]
    pub fn panel_open(
        app: AppHandle,
        state: State<'_, AppState>,
        panel: Panel,
        repo_id: RepoId,
        focus: Option<bool>,
    ) -> Result<(), CommandError> {
        let focus = focus.unwrap_or(true);
        // Bound only to a repository the main window has open.
        crate::root_of(&state, &repo_id)?;
        with(&app, |i| i.bound.insert(panel, repo_id)).ok_or(CommandError::Internal)?;
        if let Some(w) = app.get_webview_window(panel.label()) {
            let _ = w.emit("panel-rebound", ());
            if focus {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            return Ok(());
        }
        let window =
            WebviewWindowBuilder::new(&app, panel.label(), WebviewUrl::App("panel.html".into()))
                .title(panel.title())
                .visible(false)
                .background_color(tauri::window::Color(8, 10, 14, 255))
                .build()
                .map_err(|e| CommandError::Agent(format!("Could not open the window: {e}")))?;
        let all = displays(&window);
        let ds: Vec<Display> = all.iter().map(|(_, d)| *d).collect();
        let current = app
            .get_webview_window("main")
            .and_then(|m| m.current_monitor().ok().flatten())
            .map(|m| display(&m))
            .or_else(|| ds.first().copied());
        if let Some(current) = current {
            let saved = with(&app, |i| i.store.windows.get(&panel).copied()).flatten();
            let rect = placement(saved.as_ref(), &ds, &current);
            place(&window, rect, minimum(&current));
        }
        let _ = window.show();
        if focus {
            let _ = window.set_focus();
        }
        with(&app, |i| {
            if !i.store.open.contains(&panel) {
                i.store.open.push(panel);
            }
            save(&app, i);
        });
        changed(&app);
        Ok(())
    }

    /// Close a panel's window: the view returns to the main window (main window).
    #[tauri::command]
    pub fn panel_close(app: AppHandle, panel: Panel) {
        if let Some(w) = app.get_webview_window(panel.label()) {
            let _ = w.close();
        }
    }

    /// A panel closes itself, returning its view to the main window.
    #[tauri::command]
    pub fn panel_dock(window: WebviewWindow) -> Result<(), CommandError> {
        panel_of(&window)?;
        if let Some(main) = window.app_handle().get_webview_window("main") {
            let _ = main.set_focus();
        }
        window.close().map_err(|_| CommandError::Internal)
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct PanelContext {
        panel: Panel,
        repo_id: Option<RepoId>,
        repo_name: Option<String>,
    }

    /// What this panel shows (panel windows).
    #[tauri::command]
    pub fn panel_context(
        window: WebviewWindow,
        state: State<'_, AppState>,
    ) -> Result<PanelContext, CommandError> {
        let panel = panel_of(&window)?;
        let repo_id = with(window.app_handle(), |i| i.bound.get(&panel).cloned()).flatten();
        let repo_name = repo_id.as_ref().and_then(|id| {
            crate::root_of(&state, id)
                .ok()
                .and_then(|r| r.file_name().map(|n| n.to_string_lossy().into_owned()))
        });
        Ok(PanelContext {
            panel,
            repo_id,
            repo_name,
        })
    }

    /// The timeline of the repository this panel is bound to (timeline panel).
    #[tauri::command]
    pub async fn panel_timeline(
        window: WebviewWindow,
        runs: State<'_, crate::agents::Runs>,
    ) -> Result<spectra_core::timeline::Read, CommandError> {
        let panel = panel_of(&window)?;
        let repo = with(window.app_handle(), |i| i.bound.get(&panel).cloned())
            .flatten()
            .ok_or(CommandError::UnknownRepository)?;
        crate::timeline::read(window.app_handle(), &runs, &repo)
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Reveal {
        repo_id: RepoId,
        path: String,
    }

    /// Ask the main window to show a file from the timeline (timeline panel).
    /// The main window decides; it shows only a path its own model has.
    #[tauri::command]
    pub fn panel_reveal(window: WebviewWindow, path: String) -> Result<(), CommandError> {
        let panel = panel_of(&window)?;
        let app = window.app_handle();
        let repo_id = with(app, |i| i.bound.get(&panel).cloned())
            .flatten()
            .ok_or(CommandError::UnknownRepository)?;
        let main = app
            .get_webview_window("main")
            .ok_or(CommandError::Internal)?;
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
        main.emit("panel-reveal", Reveal { repo_id, path })
            .map_err(|_| CommandError::Internal)
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct DisplayInfo {
        name: String,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        scale: f64,
        primary: bool,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct WindowInfo {
        label: String,
        title: String,
        display: Option<usize>,
    }

    #[derive(Serialize)]
    pub struct Displays {
        displays: Vec<DisplayInfo>,
        windows: Vec<WindowInfo>,
    }

    fn outer<R: Runtime>(w: &WebviewWindow<R>) -> Option<Rect> {
        let p = w.outer_position().ok()?;
        let s = w.outer_size().ok()?;
        Some(Rect {
            x: p.x,
            y: p.y,
            w: s.width,
            h: s.height,
        })
    }

    /// The connected displays, and which one each Spectra window is on.
    #[tauri::command]
    pub fn displays_now(window: WebviewWindow) -> Displays {
        let app = window.app_handle();
        let primary = window.primary_monitor().ok().flatten();
        let monitors = window.available_monitors().unwrap_or_default();
        let bounds: Vec<Rect> = monitors
            .iter()
            .map(|m| Rect {
                x: m.position().x,
                y: m.position().y,
                w: m.size().width,
                h: m.size().height,
            })
            .collect();
        let displays = monitors
            .iter()
            .enumerate()
            .map(|(i, m)| DisplayInfo {
                name: m
                    .name()
                    .cloned()
                    .unwrap_or_else(|| format!("Display {}", i + 1)),
                x: m.position().x,
                y: m.position().y,
                width: m.size().width,
                height: m.size().height,
                scale: m.scale_factor(),
                primary: primary
                    .as_ref()
                    .is_some_and(|p| p.position() == m.position() && p.size() == m.size()),
            })
            .collect();
        let mut windows = vec![];
        let mut labels = vec![("main".to_string(), "Spectra".to_string())];
        labels.extend(
            ALL.into_iter()
                .map(|p| (p.label().to_string(), p.title().to_string())),
        );
        for (label, title) in labels {
            if let Some(w) = app.get_webview_window(&label) {
                if !w.is_visible().unwrap_or(false) {
                    continue;
                }
                windows.push(WindowInfo {
                    display: outer(&w).and_then(|r| display_of(&r, &bounds)),
                    label,
                    title,
                });
            }
        }
        Displays { displays, windows }
    }

    /// Move a Spectra window to display `index`. The main window may move any
    /// Spectra window; a panel only itself.
    #[tauri::command]
    pub fn window_to_display(
        window: WebviewWindow,
        target: String,
        index: usize,
    ) -> Result<(), CommandError> {
        if window.label() != "main" && window.label() != target {
            return Err(CommandError::Internal);
        }
        if target != "main" && Panel::from_label(&target).is_none() {
            return Err(CommandError::Internal);
        }
        let app = window.app_handle();
        let w = app
            .get_webview_window(&target)
            .ok_or(CommandError::Internal)?;
        let all = displays(&w);
        let (_, to) = all
            .get(index)
            .ok_or_else(|| CommandError::Agent("That display is no longer connected".into()))?;
        let maximized = w.is_maximized().unwrap_or(false);
        if maximized {
            let _ = w.unmaximize();
        }
        let current = outer(&w).unwrap_or(to.work);
        let min = if target == "main" {
            crate::window_geometry::minimum_size(to)
        } else {
            minimum(to)
        };
        place(&w, moved_to(current, to, min), min);
        if maximized {
            let _ = w.maximize();
        }
        let _ = w.set_focus();
        Ok(())
    }

    /// Track panel geometry; when the main window goes, close the panels.
    pub fn on_event<R: Runtime>(win: &Window<R>, event: &WindowEvent) {
        let app = win.app_handle();
        if win.label() == "main" {
            if matches!(event, WindowEvent::Destroyed) {
                with(app, |i| i.main_gone = true);
                for p in ALL {
                    if let Some(w) = app.get_webview_window(p.label()) {
                        let _ = w.destroy();
                    }
                }
            }
            return;
        }
        let Some(panel) = Panel::from_label(win.label()) else {
            return;
        };
        match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                let Some(w) = app.get_webview_window(win.label()) else {
                    return;
                };
                if w.is_minimized().unwrap_or(false)
                    || w.is_maximized().unwrap_or(false)
                    || !w.is_visible().unwrap_or(true)
                {
                    return;
                }
                if let Some(rect) = outer(&w) {
                    with(app, |i| {
                        i.store.windows.insert(
                            panel,
                            SavedWindow {
                                rect,
                                maximized: false,
                                scale: w.scale_factor().ok(),
                            },
                        )
                    });
                }
            }
            WindowEvent::Destroyed => {
                with(app, |i| {
                    if !i.main_gone {
                        i.store.open.retain(|p| *p != panel);
                    }
                    save(app, i);
                });
                changed(app);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_damaged_panels_file_is_moved_aside_never_overwritten() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("panels.json");
        assert_eq!(load_store(&file), Some(Store::default()), "missing: empty");
        std::fs::write(&file, "{damaged").unwrap();
        assert_eq!(load_store(&file), Some(Store::default()));
        let aside: Vec<_> = std::fs::read_dir(d.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("unreadable-"))
            .collect();
        assert_eq!(aside.len(), 1);
        assert_eq!(
            std::fs::read_to_string(aside[0].path()).unwrap(),
            "{damaged"
        );
        assert!(!file.exists(), "moved, so the next save writes a new file");
    }

    #[cfg(unix)]
    #[test]
    fn a_panels_file_that_cannot_be_read_is_left_alone() {
        // A directory in the file's place fails to read with an error other than NotFound.
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("panels.json");
        std::fs::create_dir(&file).unwrap();
        assert_eq!(load_store(&file), None, "not saved this session");
        assert!(file.is_dir());
    }

    fn d(x: i32, y: i32, w: u32, h: u32, scale: f64) -> Display {
        Display {
            work: Rect { x, y, w, h },
            scale,
        }
    }

    #[test]
    fn panels_call_only_their_own_commands() {
        assert!(may_call(Panel::Timeline, "panel_timeline"));
        assert!(may_call(Panel::Timeline, "panel_reveal"));
        assert!(!may_call(Panel::Timeline, "guardian_activity"));
        assert!(may_call(Panel::Security, "guardian_activity"));
        assert!(!may_call(Panel::Security, "panel_timeline"));
        for p in ALL {
            assert!(may_call(p, "panel_dock"));
            for refused in [
                "timeline_read",
                "timeline_clear",
                "start_agent_run",
                "guardian_control",
                "guardian_decide",
                "panel_open",
                "write_source",
            ] {
                assert!(!may_call(p, refused), "{p:?} {refused}");
            }
        }
        assert_eq!(Panel::from_label("panel-timeline"), Some(Panel::Timeline));
        assert_eq!(Panel::from_label("panel-other"), None);
    }

    #[test]
    fn a_fresh_panel_fits_against_the_right_edge() {
        let big = d(0, 0, 2560, 1400, 1.0);
        let r = fresh_rect(&big);
        assert_eq!((r.w, r.h), (560, 720));
        assert_eq!(r.x as u32 + r.w, 2560 - 24);
        let small = d(100, 50, 500, 400, 1.0);
        let r = fresh_rect(&small);
        assert!(r.w <= 500 && r.h <= 400 && r.w >= 360 && r.h >= 320);
        assert!(r.x >= 100 && r.x as u32 + r.w <= 600);
        let hidpi = d(0, 0, 3840, 2100, 2.0);
        assert_eq!(fresh_rect(&hidpi).w, 1120);
    }

    #[test]
    fn a_panel_returns_to_its_display_or_opens_fresh_when_that_display_is_gone() {
        let left = d(0, 0, 1920, 1040, 1.0);
        let right = d(1920, 0, 2560, 1400, 1.0);
        let saved = SavedWindow {
            rect: Rect {
                x: 2200,
                y: 100,
                w: 600,
                h: 800,
            },
            maximized: false,
            scale: None,
        };
        assert_eq!(placement(Some(&saved), &[left, right], &left), saved.rect);
        let alone = placement(Some(&saved), &[left], &left);
        assert_eq!(alone, fresh_rect(&left));
    }

    #[test]
    fn moving_to_a_display_keeps_the_size_that_fits_and_centres() {
        let r = Rect {
            x: 10,
            y: 10,
            w: 1600,
            h: 900,
        };
        let small = d(1920, 0, 1280, 700, 1.0);
        let m = moved_to(r, &small, (640, 440));
        assert_eq!((m.w, m.h), (1280, 700));
        assert_eq!((m.x, m.y), (1920, 0));
        let big = d(-2560, 0, 2560, 1400, 1.0);
        let m = moved_to(r, &big, (640, 440));
        assert_eq!((m.w, m.h), (1600, 900));
        assert_eq!((m.x, m.y), (-2560 + 480, 250));
    }

    #[test]
    fn a_window_is_on_the_display_it_overlaps_most() {
        let ds = [
            Rect {
                x: 0,
                y: 0,
                w: 1920,
                h: 1080,
            },
            Rect {
                x: 1920,
                y: 0,
                w: 1920,
                h: 1080,
            },
        ];
        let r = |x| Rect {
            x,
            y: 100,
            w: 800,
            h: 600,
        };
        assert_eq!(display_of(&r(100), &ds), Some(0));
        assert_eq!(display_of(&r(1700), &ds), Some(1));
        assert_eq!(display_of(&r(5000), &ds), None);
        let whole = Rect {
            x: 0,
            y: 0,
            w: 3840,
            h: 1080,
        };
        assert_eq!(display_of(&r(100), &[whole, ds[0], ds[1]]), Some(1));
        assert_eq!(display_of(&r(100), &[ds[0], ds[0]]), Some(0));
    }

    #[test]
    fn the_store_survives_a_round_trip_and_tolerates_old_files() {
        let mut s = Store::default();
        s.open.push(Panel::Security);
        let json = serde_json::to_string(&s).unwrap();
        assert_eq!(serde_json::from_str::<Store>(&json).unwrap(), s);
        assert_eq!(
            serde_json::from_str::<Store>("{}").unwrap(),
            Store::default()
        );
    }
}
