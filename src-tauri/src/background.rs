//! System tray, background status and what the window's close and minimize
//! buttons do (master brief §34).
//!
//! By default nothing changes: closing the main window quits Spectra (and
//! stops its agent runs, as before) and minimizing goes to the taskbar. The
//! user can choose to keep Spectra running in the tray instead. That choice is
//! only offered when the tray icon was actually created: hiding the window
//! with no tray to bring it back would strand it.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OnClose {
    #[default]
    Quit,
    Tray,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OnMinimize {
    #[default]
    Taskbar,
    Tray,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Behavior {
    pub on_close: OnClose,
    pub on_minimize: OnMinimize,
}

impl Behavior {
    /// Read a saved choice; anything unreadable is the default.
    pub fn parse(bytes: &[u8]) -> Self {
        serde_json::from_slice(bytes).unwrap_or_default()
    }

    /// What applies now: without a tray, everything falls back to the default.
    pub fn effective(self, tray: bool) -> Self {
        if tray {
            self
        } else {
            Self::default()
        }
    }

    /// A choice the user may make: tray choices need a tray.
    pub fn allowed(self, tray: bool) -> Result<Self, String> {
        if !tray && self != Self::default() {
            return Err(
                "The system tray is not available here, so Spectra cannot keep running in it"
                    .into(),
            );
        }
        Ok(self)
    }
}

/// The tray's status line.
pub fn status_line(running: usize, capacity: usize, paused: bool) -> String {
    let runs = match running {
        0 => "No agent runs active".to_string(),
        1 => format!("1 of {capacity} agent runs active"),
        n => format!("{n} of {capacity} agent runs active"),
    };
    if paused {
        format!("{runs} · launches paused")
    } else {
        runs
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_keep_close_quitting() {
        assert_eq!(Behavior::parse(b""), Behavior::default());
        assert_eq!(
            Behavior::parse(b"{\"onClose\":\"nonsense\"}"),
            Behavior::default()
        );
        let b = Behavior::parse(b"{\"onClose\":\"tray\"}");
        assert_eq!(b.on_close, OnClose::Tray);
        assert_eq!(b.on_minimize, OnMinimize::Taskbar);
    }

    #[test]
    fn tray_choices_need_a_tray() {
        let tray = Behavior {
            on_close: OnClose::Tray,
            on_minimize: OnMinimize::Tray,
        };
        assert_eq!(tray.effective(false), Behavior::default());
        assert_eq!(tray.effective(true), tray);
        assert!(tray.allowed(false).is_err());
        assert!(Behavior::default().allowed(false).is_ok());
        assert!(tray.allowed(true).is_ok());
    }

    #[test]
    fn status_counts_runs() {
        assert_eq!(status_line(0, 1, false), "No agent runs active");
        assert_eq!(
            status_line(2, 3, true),
            "2 of 3 agent runs active · launches paused"
        );
    }
}

pub use glue::{hides_on_close, on_event, setup, Background};

pub mod glue {
    use super::*;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{AppHandle, Manager, Runtime, Window, WindowEvent};

    #[derive(Default)]
    pub struct Background {
        behavior: Mutex<Behavior>,
        /// Why there is no tray, when there is none.
        tray_error: Mutex<Option<String>>,
        tray: Mutex<bool>,
    }

    impl Background {
        fn tray(&self) -> bool {
            self.tray.lock().map(|t| *t).unwrap_or(false)
        }
        fn now(&self) -> Behavior {
            self.behavior
                .lock()
                .map(|b| *b)
                .unwrap_or_default()
                .effective(self.tray())
        }
    }

    fn store_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
        app.path()
            .app_config_dir()
            .ok()
            .map(|d| d.join("window-behavior.json"))
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct View {
        on_close: OnClose,
        on_minimize: OnMinimize,
        tray_available: bool,
        tray_error: Option<String>,
    }

    fn view(bg: &Background) -> View {
        let b = bg.now();
        View {
            on_close: b.on_close,
            on_minimize: b.on_minimize,
            tray_available: bg.tray(),
            tray_error: bg.tray_error.lock().ok().and_then(|e| e.clone()),
        }
    }

    #[tauri::command]
    pub fn get_window_behavior(state: tauri::State<Background>) -> View {
        view(&state)
    }

    #[tauri::command]
    pub fn set_window_behavior(
        app: AppHandle,
        state: tauri::State<Background>,
        behavior: Behavior,
    ) -> Result<View, String> {
        let b = behavior.allowed(state.tray())?;
        let path = store_path(&app).ok_or("No configuration folder")?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_vec(&b).map_err(|e| e.to_string())?;
        std::fs::write(&path, json).map_err(|e| format!("Could not save: {e}"))?;
        *state.behavior.lock().map_err(|_| "Unavailable")? = b;
        Ok(view(&state))
    }

    fn show_main<R: Runtime>(app: &AppHandle<R>) {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }

    /// Create the tray. A missing tray (some Linux desktops have none) is
    /// recorded, not fatal: tray choices are then not offered.
    pub fn setup(app: &tauri::App) {
        let bg = app.state::<Background>();
        if let Some(path) = store_path(app.handle()) {
            if let Ok(bytes) = std::fs::read(path) {
                if let Ok(mut b) = bg.behavior.lock() {
                    *b = Behavior::parse(&bytes);
                }
            }
        }
        // Linux: an indicator icon only appears when the desktop runs a tray
        // host; without one, hiding the window would leave no way back.
        if let Err(e) = linux_tray_host() {
            if let Ok(mut t) = bg.tray_error.lock() {
                *t = Some(e);
            }
            return;
        }
        let handle = app.handle().clone();
        // On Linux the tray library panics when no indicator library is
        // installed; that must only cost the tray, never the app.
        let built = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| build(&handle)));
        let outcome = match built {
            Ok(r) => r,
            Err(_) => Err("No system tray library was found".to_string()),
        };
        match outcome {
            Ok(()) => {
                if let Ok(mut t) = bg.tray.lock() {
                    *t = true;
                }
            }
            Err(e) => {
                if let Ok(mut t) = bg.tray_error.lock() {
                    *t = Some(e);
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    fn linux_tray_host() -> Result<(), String> {
        use gio::prelude::*;
        let none = || "the desktop shows no tray icons".to_string();
        let bus =
            gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).map_err(|_| none())?;
        let reply = bus
            .call_sync(
                Some("org.freedesktop.DBus"),
                "/org/freedesktop/DBus",
                "org.freedesktop.DBus",
                "NameHasOwner",
                Some(&("org.kde.StatusNotifierWatcher",).to_variant()),
                Some(gio::glib::VariantTy::new("(b)").expect("valid type")),
                gio::DBusCallFlags::NONE,
                1000,
                gio::Cancellable::NONE,
            )
            .map_err(|_| none())?;
        match reply.get::<(bool,)>() {
            Some((true,)) => Ok(()),
            _ => Err(none()),
        }
    }
    #[cfg(not(target_os = "linux"))]
    fn linux_tray_host() -> Result<(), String> {
        Ok(())
    }

    fn build(app: &AppHandle) -> Result<(), String> {
        let e = |e: tauri::Error| e.to_string();
        let status =
            MenuItem::with_id(app, "status", status_now(app), false, None::<&str>).map_err(e)?;
        let show = MenuItem::with_id(app, "show", "Show Spectra", true, None::<&str>).map_err(e)?;
        let quit = MenuItem::with_id(app, "quit", "Quit Spectra", true, None::<&str>).map_err(e)?;
        let sep = PredefinedMenuItem::separator(app).map_err(e)?;
        let menu = Menu::with_items(app, &[&status, &sep, &show, &quit]).map_err(e)?;
        let mut builder = TrayIconBuilder::with_id("spectra")
            .menu(&menu)
            .tooltip(format!("Spectra · {}", status_now(app)))
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id.as_ref() {
                "show" => show_main(app),
                // Quit as Spectra always does: the exit path (lib.rs) stops agent
                // runs and pauses the exit with an explanation if one could not
                // be cleaned up.
                "quit" => {
                    // Unsaved editor edits are asked about first (a blocking
                    // question, so off the main thread).
                    let app = app.clone();
                    std::thread::spawn(move || {
                        if crate::unsaved::may_discard(&app, "Quit Spectra", "Discard and quit") {
                            // No close request reaches the window this way: keep its placement.
                            crate::window_geometry::save_now(&app);
                            // Pending saves in the page (conversation history, Relay
                            // decisions) get the same short wait as closing the window.
                            crate::closing::quit(&app)
                        }
                    });
                }
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                // Windows and macOS: a left click brings the window back (Linux
                // trays only offer the menu).
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_main(tray.app_handle());
                }
            });
        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
        let tray = builder.build(app).map_err(e)?;
        // Keep the status current while Spectra runs, in or out of the tray.
        let app = app.clone();
        std::thread::spawn(move || {
            let mut last = String::new();
            loop {
                std::thread::sleep(Duration::from_secs(2));
                let now = status_now(&app);
                if now != last {
                    let _ = status.set_text(&now);
                    let _ = tray.set_tooltip(Some(format!("Spectra · {now}")));
                    last = now;
                }
            }
        });
        Ok(())
    }

    fn status_now<R: Runtime>(app: &AppHandle<R>) -> String {
        let runs = app.state::<crate::agents::Runs>();
        let gate = runs.gate.lock().unwrap_or_else(|e| e.into_inner());
        status_line(
            gate.guardian.running(),
            gate.guardian.capacity(),
            gate.is_paused(),
        )
    }

    /// The main window's close and minimize buttons.
    /// Whether closing the main window only hides it to the tray.
    pub fn hides_on_close<R: Runtime>(win: &Window<R>) -> bool {
        win.label() == "main" && win.state::<Background>().now().on_close == OnClose::Tray
    }

    pub fn on_event<R: Runtime>(win: &Window<R>, event: &WindowEvent) {
        if win.label() != "main" {
            return;
        }
        let b = win.state::<Background>().now();
        match event {
            WindowEvent::CloseRequested { api, .. } if b.on_close == OnClose::Tray => {
                api.prevent_close();
                let _ = win.hide();
            }
            WindowEvent::Resized(_)
                if b.on_minimize == OnMinimize::Tray && win.is_minimized().unwrap_or(false) =>
            {
                let _ = win.hide();
            }
            _ => {}
        }
    }
}
