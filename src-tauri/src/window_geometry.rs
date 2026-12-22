//! Desktop window geometry: fit the first window inside the monitor's work
//! area (respecting DPI scaling), and restore a remembered window only when
//! it is still visibly on a connected monitor.
//!
//! The geometry rules are pure functions over physical pixels so they can be
//! unit-tested for the display configurations Spectra targets; the Tauri glue
//! at the bottom only reads monitors, applies the result and persists it.

use serde::{Deserialize, Serialize};

/// A rectangle in physical (device) pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

impl Rect {
    fn right(&self) -> i64 {
        self.x as i64 + self.w as i64
    }
    fn bottom(&self) -> i64 {
        self.y as i64 + self.h as i64
    }
    fn area(&self) -> i64 {
        self.w as i64 * self.h as i64
    }
    fn intersection(&self, o: &Rect) -> i64 {
        let w = (self.right().min(o.right()) - (self.x as i64).max(o.x as i64)).max(0);
        let h = (self.bottom().min(o.bottom()) - (self.y as i64).max(o.y as i64)).max(0);
        w * h
    }
}

/// A connected monitor: its work area (excluding taskbars/docks) and scale.
#[derive(Debug, Clone, Copy)]
pub struct Display {
    pub work: Rect,
    pub scale: f64,
}

/// What Spectra remembers about the window between runs.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SavedWindow {
    /// Last non-maximized outer rectangle, physical pixels.
    pub rect: Rect,
    pub maximized: bool,
    /// The display scale when it was saved. A window saved at 100 % and
    /// reopened at 200 % keeps its size on screen instead of halving.
    /// Absent in files written before it was recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<f64>,
}

/// Preferred first-run size in logical pixels (scaled by the monitor's DPI).
pub const PREFERRED: (f64, f64) = (1440.0, 900.0);
/// Smallest useful layout in logical pixels; reduced further on tiny work areas.
pub const MINIMUM: (f64, f64) = (640.0, 440.0);
/// Fraction of the work area a first-run window may occupy.
const MAX_FRACTION: f64 = 0.92;
/// A restored window must have at least this fraction of its area on screen…
const MIN_VISIBLE_FRACTION: f64 = 0.5;
/// …and this many logical pixels of its title bar on a work area, so it can be grabbed.
const TITLE_BAR: f64 = 32.0;

/// The minimum window size (physical) usable on `display`: the design
/// minimum, but never larger than the work area itself.
pub fn minimum_size(display: &Display) -> (u32, u32) {
    let w = (MINIMUM.0 * display.scale).round() as u32;
    let h = (MINIMUM.1 * display.scale).round() as u32;
    (w.min(display.work.w), h.min(display.work.h))
}

/// First-run placement: the preferred size, shrunk to fit the work area,
/// never below the (clamped) minimum, centred in the work area.
pub fn initial_rect(display: &Display) -> Rect {
    let work = display.work;
    let (min_w, min_h) = minimum_size(display);
    let fit = |preferred: f64, avail: u32, min: u32| -> u32 {
        let preferred = (preferred * display.scale).round() as u32;
        let cap = ((avail as f64) * MAX_FRACTION).floor() as u32;
        preferred.min(cap).max(min).min(avail)
    };
    let w = fit(PREFERRED.0, work.w, min_w);
    let h = fit(PREFERRED.1, work.h, min_h);
    Rect {
        x: work.x + ((work.w - w) / 2) as i32,
        y: work.y + ((work.h - h) / 2) as i32,
        w,
        h,
    }
}

/// Restore a remembered window if it is still meaningfully visible; its size
/// is clamped to the work area of the monitor it mostly lies on and it is
/// moved fully inside that work area. Returns `None` when the window would be
/// off-screen or unreachable (e.g. its monitor was disconnected).
pub fn restore_rect(saved: &SavedWindow, displays: &[Display]) -> Option<Rect> {
    restore_within(saved, displays, minimum_size)
}

/// `restore_rect` for a window with its own minimum size.
pub fn restore_within(
    saved: &SavedWindow,
    displays: &[Display],
    minimum: impl Fn(&Display) -> (u32, u32),
) -> Option<Rect> {
    let r = saved.rect;
    if r.w == 0 || r.h == 0 {
        return None;
    }
    let (best, overlap) = displays
        .iter()
        .map(|d| (d, d.work.intersection(&r)))
        .max_by_key(|(_, o)| *o)?;
    if (overlap as f64) < r.area() as f64 * MIN_VISIBLE_FRACTION {
        return None;
    }
    let title = Rect {
        x: r.x,
        y: r.y,
        w: r.w,
        h: (TITLE_BAR * best.scale).round() as u32,
    };
    if displays.iter().all(|d| d.work.intersection(&title) == 0) {
        return None;
    }
    let work = best.work;
    let (min_w, min_h) = minimum(best);
    let factor = match saved.scale {
        Some(then) if then > 0.0 && (then - best.scale).abs() > 0.01 => best.scale / then,
        _ => 1.0,
    };
    let w = ((r.w as f64 * factor).round() as u32).clamp(min_w, work.w);
    let h = ((r.h as f64 * factor).round() as u32).clamp(min_h, work.h);
    let x = (r.x as i64).clamp(work.x as i64, work.right() - w as i64) as i32;
    let y = (r.y as i64).clamp(work.y as i64, work.bottom() - h as i64) as i32;
    Some(Rect { x, y, w, h })
}

/// Compact activity monitor size and its minimum, in logical pixels.
pub const COMPACT: (f64, f64) = (420.0, 560.0);
pub const COMPACT_MINIMUM: (f64, f64) = (300.0, 320.0);
/// Gap between a compact window and the edge of the work area (logical).
const COMPACT_MARGIN: f64 = 16.0;

/// The compact window: a small monitor in the top-right corner of the work
/// area, never larger than the work area.
pub fn compact_rect(display: &Display) -> Rect {
    let work = display.work;
    let margin = (COMPACT_MARGIN * display.scale).round() as u32;
    let w =
        ((COMPACT.0 * display.scale).round() as u32).min(work.w.saturating_sub(2 * margin).max(1));
    let h =
        ((COMPACT.1 * display.scale).round() as u32).min(work.h.saturating_sub(2 * margin).max(1));
    Rect {
        x: (work.right() - (w + margin.min(work.w - w)) as i64) as i32,
        y: work.y + margin.min(work.h - h) as i32,
        w,
        h,
    }
}

/// Placement for this run: a valid remembered window, else a fitted first-run
/// window on `current` (the monitor the window would open on).
pub fn placement(
    saved: Option<&SavedWindow>,
    displays: &[Display],
    current: &Display,
) -> (Rect, bool) {
    if let Some(s) = saved {
        if let Some(r) = restore_rect(s, displays) {
            return (r, s.maximized);
        }
    }
    (initial_rect(current), false)
}

// ---------------------------------------------------------------- Tauri glue

fn client_extent(target: u32, outer: u32, inner: u32) -> u32 {
    target.saturating_sub(outer.saturating_sub(inner)).max(1)
}

mod glue {
    use super::*;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use tauri::{Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow, WindowEvent};

    /// Last known non-maximized geometry, updated on move/resize, written on
    /// close; plus, while the compact monitor is shown, the geometry to return to.
    #[derive(Default)]
    pub struct WindowMemory(Mutex<Option<SavedWindow>>, Mutex<Option<SavedWindow>>);

    fn client_size<R: Runtime>(w: &WebviewWindow<R>, width: u32, height: u32) -> PhysicalSize<u32> {
        match (w.outer_size(), w.inner_size()) {
            (Ok(outer), Ok(inner)) => PhysicalSize::new(
                client_extent(width, outer.width, inner.width),
                client_extent(height, outer.height, inner.height),
            ),
            _ => PhysicalSize::new(width, height),
        }
    }

    fn current_display<R: Runtime>(w: &WebviewWindow<R>) -> Option<Display> {
        w.current_monitor()
            .ok()
            .flatten()
            .or_else(|| w.primary_monitor().ok().flatten())
            .map(|m| display(&m))
    }

    /// Enter or leave the compact activity monitor. While compact, the normal
    /// geometry is kept (and is what is saved on close); leaving restores it.
    /// Always-on-top applies only in compact mode and only when the user
    /// turned it on.
    pub fn set_compact<R: Runtime>(w: &WebviewWindow<R>, compact: bool, always_on_top: bool) {
        let mem = w.state::<WindowMemory>();
        let Some(d) = current_display(w) else { return };
        let mut normal = match mem.1.lock() {
            Ok(n) => n,
            Err(_) => return,
        };
        if compact {
            if normal.is_none() {
                *normal = mem.0.lock().ok().and_then(|m| *m).or(Some(SavedWindow {
                    rect: initial_rect(&d),
                    maximized: false,
                    scale: Some(d.scale),
                }));
                drop(normal);
                let _ = w.unmaximize();
                let r = compact_rect(&d);
                let min = (
                    ((COMPACT_MINIMUM.0 * d.scale).round() as u32).min(r.w),
                    ((COMPACT_MINIMUM.1 * d.scale).round() as u32).min(r.h),
                );
                let _ = w.set_min_size(Some(client_size(w, min.0, min.1)));
                let _ = w.set_size(client_size(w, r.w, r.h));
                let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
            }
            let _ = w.set_always_on_top(always_on_top);
        } else if let Some(saved) = normal.take() {
            drop(normal);
            let _ = w.set_always_on_top(false);
            let (min_w, min_h) = minimum_size(&d);
            let _ = w.set_min_size(Some(client_size(w, min_w, min_h)));
            let displays: Vec<Display> = w
                .available_monitors()
                .unwrap_or_default()
                .iter()
                .map(display)
                .collect();
            let (rect, maximized) = placement(Some(&saved), &displays, &d);
            let _ = w.set_size(client_size(w, rect.w, rect.h));
            let _ = w.set_position(PhysicalPosition::new(rect.x, rect.y));
            if maximized {
                let _ = w.maximize();
            }
        }
    }

    fn store_path<R: Runtime>(w: &WebviewWindow<R>) -> Option<PathBuf> {
        w.app_handle()
            .path()
            .app_config_dir()
            .ok()
            .map(|d| d.join("window.json"))
    }

    pub fn display(m: &tauri::Monitor) -> Display {
        let a = m.work_area();
        Display {
            work: Rect {
                x: a.position.x,
                y: a.position.y,
                w: a.size.width,
                h: a.size.height,
            },
            scale: m.scale_factor(),
        }
    }

    /// Size and position a window at `rect` (outer, physical pixels), never
    /// smaller than `min` (physical).
    pub fn place<R: Runtime>(w: &WebviewWindow<R>, rect: Rect, min: (u32, u32)) {
        let _ = w.set_min_size(Some(client_size(w, min.0.min(rect.w), min.1.min(rect.h))));
        let _ = w.set_size(client_size(w, rect.w, rect.h));
        let _ = w.set_position(PhysicalPosition::new(rect.x, rect.y));
    }

    /// Size and place the (hidden) main window, then show it.
    pub fn apply<R: Runtime>(w: &WebviewWindow<R>) {
        let displays: Vec<Display> = w
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(display)
            .collect();
        let current = w
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| w.primary_monitor().ok().flatten())
            .map(|m| display(&m))
            .or_else(|| displays.first().copied());
        if let Some(current) = current {
            let saved = store_path(w)
                .and_then(|p| std::fs::read(p).ok())
                .and_then(|b| serde_json::from_slice::<SavedWindow>(&b).ok());
            let (rect, maximized) = placement(saved.as_ref(), &displays, &current);
            let (min_w, min_h) = minimum_size(&current);
            let _ = w.set_min_size(Some(client_size(w, min_w, min_h)));
            let _ = w.set_size(client_size(w, rect.w, rect.h));
            let _ = w.set_position(PhysicalPosition::new(rect.x, rect.y));
            w.state::<WindowMemory>()
                .0
                .lock()
                .map(|mut m| {
                    *m = Some(SavedWindow {
                        rect,
                        maximized,
                        scale: Some(current.scale),
                    })
                })
                .ok();
            if maximized {
                let _ = w.maximize();
            }
        }
        let _ = w.show();
        let _ = w.set_focus();
    }

    /// Track the main window's geometry and persist it when it closes. Other
    /// windows (Guardian's, detached panels) keep their own placement.
    pub fn on_event<R: Runtime>(w: &tauri::Window<R>, event: &WindowEvent) {
        if w.label() != "main" {
            return;
        }
        let Some(win) = w.get_webview_window(w.label()) else {
            return;
        };
        match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                let maximized = win.is_maximized().unwrap_or(false);
                let minimized = win.is_minimized().unwrap_or(false);
                // Hidden in the tray, the window reports a placeholder size
                // (640×640 under GTK); that is not the placement to restore.
                if minimized || !win.is_visible().unwrap_or(true) {
                    return;
                }
                let mem = win.state::<WindowMemory>();
                // The compact monitor's geometry is not the window to restore.
                if mem.1.lock().map(|n| n.is_some()).unwrap_or(false) {
                    return;
                }
                let Ok(mut m) = mem.0.lock() else { return };
                if maximized {
                    if let Some(s) = m.as_mut() {
                        s.maximized = true;
                    }
                } else if let (Ok(p), Ok(s)) = (win.outer_position(), win.outer_size()) {
                    *m = Some(SavedWindow {
                        rect: Rect {
                            x: p.x,
                            y: p.y,
                            w: s.width,
                            h: s.height,
                        },
                        maximized: false,
                        scale: win.scale_factor().ok(),
                    });
                }
            }
            WindowEvent::CloseRequested { .. } => persist(&win),
            _ => {}
        }
    }

    /// Write the main window's last placement to disk.
    fn persist<R: Runtime>(win: &WebviewWindow<R>) {
        let saved = win.state::<WindowMemory>().0.lock().ok().and_then(|m| *m);
        if let (Some(saved), Some(path)) = (saved, store_path(win)) {
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            if let Ok(json) = serde_json::to_vec(&saved) {
                let _ = std::fs::write(path, json);
            }
        }
    }

    /// Persist the main window's placement now: quitting from the tray ends
    /// Spectra without a close request on the window.
    pub fn save_now<R: Runtime>(app: &tauri::AppHandle<R>) {
        if let Some(win) = app.get_webview_window("main") {
            persist(&win);
        }
    }
}

pub use glue::{apply, display, on_event, place, save_now, set_compact, WindowMemory};

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(w: u32, h: u32, scale: f64) -> Display {
        // Windows-style work area: a 48-logical-pixel taskbar at the bottom.
        let taskbar = (48.0 * scale).round() as u32;
        Display {
            work: Rect {
                x: 0,
                y: 0,
                w,
                h: h - taskbar,
            },
            scale,
        }
    }

    fn inside(r: &Rect, d: &Display) -> bool {
        r.x >= d.work.x
            && r.y >= d.work.y
            && r.right() <= d.work.right()
            && r.bottom() <= d.work.bottom()
    }

    #[test]
    fn a_window_saved_at_one_scale_keeps_its_size_on_screen_at_another() {
        let hidpi = monitor(3840, 2160, 2.0);
        let saved = SavedWindow {
            rect: Rect {
                x: 200,
                y: 100,
                w: 1440,
                h: 900,
            },
            maximized: false,
            scale: Some(1.0),
        };
        let r = restore_rect(&saved, &[hidpi]).unwrap();
        assert_eq!((r.w, r.h), (2880, 1800));
        // Files from before the scale was recorded restore as they are.
        let old = SavedWindow {
            scale: None,
            ..saved
        };
        assert_eq!(restore_rect(&old, &[hidpi]).unwrap().w, 1440);
    }

    #[test]
    fn restoring_a_decorated_window_does_not_grow_it() {
        assert_eq!(client_extent(900, 740, 700), 860);
        assert_eq!(client_extent(900, 900, 860), 860);
        assert_eq!(client_extent(900, 740, 740), 900);
        assert_eq!(client_extent(10, 740, 700), 1);
    }

    #[test]
    fn compact_window_fits_in_the_top_right_corner() {
        for (w, h) in [(1280, 720), (1920, 1080), (3840, 2160)] {
            for scale in [1.0, 1.5, 2.0] {
                let d = monitor(w, h, scale);
                let r = compact_rect(&d);
                assert!(inside(&r, &d), "{w}x{h}@{scale}: {r:?}");
                assert_eq!(r.right(), d.work.right() - (16.0 * scale).round() as i64);
            }
        }
        // A tiny work area: still inside.
        let tiny = Display {
            work: Rect {
                x: 0,
                y: 0,
                w: 300,
                h: 200,
            },
            scale: 1.0,
        };
        assert!(inside(&compact_rect(&tiny), &tiny));
    }

    /// The target matrix from the stabilization brief: resolutions × Windows scaling.
    #[test]
    fn first_window_fits_every_target_display() {
        let resolutions = [
            (1280, 720),
            (1366, 768),
            (1920, 1080),
            (2560, 1440),
            (3840, 2160),
            (3440, 1440),
            (5120, 1440),
        ];
        for (w, h) in resolutions {
            for scale in [1.0, 1.25, 1.5, 2.0] {
                let d = monitor(w, h, scale);
                let r = initial_rect(&d);
                assert!(
                    inside(&r, &d),
                    "{w}x{h}@{scale}: {r:?} outside {:?}",
                    d.work
                );
                let (min_w, min_h) = minimum_size(&d);
                assert!(
                    r.w >= min_w && r.h >= min_h,
                    "{w}x{h}@{scale}: below minimum"
                );
                // Never the full work area on first run, unless the minimum forces it.
                assert!(r.w < d.work.w || min_w == d.work.w);
            }
        }
    }

    #[test]
    fn preferred_size_is_used_when_it_fits_and_scales_with_dpi() {
        let r = initial_rect(&monitor(3840, 2160, 1.5));
        assert_eq!((r.w, r.h), (2160, 1350)); // 1440×900 logical at 150 %
                                              // 1920×1080 at 150 % is 1280×720 logical: preferred size must shrink.
        let d = monitor(1920, 1080, 1.5);
        let r = initial_rect(&d);
        assert!(r.w < 2160 && r.h < 1350 && inside(&r, &d));
    }

    #[test]
    fn minimum_never_exceeds_a_small_work_area() {
        // 1280×720 at 200 % is 640×360 logical, smaller than the design minimum.
        let d = monitor(1280, 720, 2.0);
        let (min_w, min_h) = minimum_size(&d);
        assert!(min_w <= d.work.w && min_h <= d.work.h);
        assert!(inside(&initial_rect(&d), &d));
    }

    #[test]
    fn remembered_window_is_restored_when_visible() {
        let d = monitor(1920, 1080, 1.0);
        let saved = SavedWindow {
            rect: Rect {
                x: 100,
                y: 80,
                w: 1200,
                h: 800,
            },
            maximized: true,
            scale: None,
        };
        assert_eq!(placement(Some(&saved), &[d], &d), (saved.rect, true));
    }

    #[test]
    fn window_on_a_disconnected_monitor_falls_back_to_a_fitted_window() {
        let laptop = monitor(1920, 1080, 1.25);
        // Saved on a second monitor to the right that is no longer connected.
        let saved = SavedWindow {
            rect: Rect {
                x: 2200,
                y: 100,
                w: 1600,
                h: 1000,
            },
            maximized: false,
            scale: None,
        };
        let (r, maximized) = placement(Some(&saved), &[laptop], &laptop);
        assert_eq!(r, initial_rect(&laptop));
        assert!(!maximized);
    }

    #[test]
    fn partially_offscreen_window_is_pulled_inside_and_shrunk() {
        let small = monitor(1366, 768, 1.0);
        // Saved on a large monitor at 1920×1080, now shown on a 1366×768 laptop.
        let saved = SavedWindow {
            rect: Rect {
                x: 0,
                y: 0,
                w: 1900,
                h: 1000,
            },
            maximized: false,
            scale: None,
        };
        let r = restore_rect(&saved, &[small]).expect("mostly visible");
        assert!(inside(&r, &small));
    }

    #[test]
    fn title_bar_above_every_screen_is_rejected() {
        let d = monitor(1920, 1080, 1.0);
        let saved = SavedWindow {
            rect: Rect {
                x: 200,
                y: -60,
                w: 1000,
                h: 900,
            },
            maximized: false,
            scale: None,
        };
        assert!(restore_rect(&saved, &[d]).is_none());
    }

    #[test]
    fn multi_monitor_restore_uses_the_monitor_the_window_is_on() {
        let left = monitor(1920, 1080, 1.0);
        let mut right = monitor(2560, 1440, 1.5);
        right.work.x = 1920;
        let saved = SavedWindow {
            rect: Rect {
                x: 2100,
                y: 100,
                w: 2000,
                h: 1200,
            },
            maximized: false,
            scale: None,
        };
        let r = restore_rect(&saved, &[left, right]).unwrap();
        assert!(inside(&r, &right));
        // Monitors to the left of the primary have negative coordinates.
        let mut neg = monitor(1920, 1080, 1.0);
        neg.work.x = -1920;
        let saved = SavedWindow {
            rect: Rect {
                x: -1800,
                y: 50,
                w: 1200,
                h: 800,
            },
            maximized: false,
            scale: None,
        };
        assert_eq!(restore_rect(&saved, &[neg, left]), Some(saved.rect));
    }

    #[test]
    fn degenerate_saved_state_is_ignored() {
        let d = monitor(1920, 1080, 1.0);
        let saved = SavedWindow {
            rect: Rect {
                x: 0,
                y: 0,
                w: 0,
                h: 0,
            },
            maximized: false,
            scale: None,
        };
        assert!(restore_rect(&saved, &[d]).is_none());
        assert!(restore_rect(&saved, &[]).is_none());
    }
}
