mod sidecar;
mod tray;

use serde::Serialize;
use sidecar::{StartupError, StudioProcess};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const MAIN_WINDOW: &str = "main";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StartupStatus {
    /// `starting`, `ready`, or `failed`.
    state: &'static str,
    error: Option<StartupError>,
    install_command: &'static str,
    node_download_url: &'static str,
}

impl StartupStatus {
    fn new(state: &'static str, error: Option<StartupError>) -> Self {
        Self {
            state,
            error,
            install_command: sidecar::INSTALL_COMMAND,
            node_download_url: sidecar::NODE_DOWNLOAD_URL,
        }
    }
}

struct AppState {
    studio: Mutex<Option<StudioProcess>>,
    status: Mutex<StartupStatus>,
    launching: AtomicBool,
    /// Port of the Studio server this shell spawned, or 0 while none is running. The window's
    /// navigation guard reads it, so only that exact server can load.
    studio_port: Arc<AtomicU16>,
}

fn set_status(app: &AppHandle, status: StartupStatus) {
    if let Ok(mut current) = app.state::<AppState>().status.lock() {
        *current = status;
    }
}

fn navigate_main(app: &AppHandle, url: Url) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.navigate(url);
    }
}

fn splash_url() -> Url {
    let raw = if cfg!(windows) { "http://tauri.localhost/index.html" } else { "tauri://localhost/index.html" };
    Url::parse(raw).expect("static splash URL is valid")
}

/// Starts (or restarts) the Studio child on a worker thread, then points the window at it.
fn start_studio(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.launching.swap(true, Ordering::SeqCst) {
        return;
    }
    set_status(app, StartupStatus::new("starting", None));
    state.studio_port.store(0, Ordering::SeqCst);
    let previous = state.studio.lock().ok().and_then(|mut slot| slot.take());
    let app = app.clone();
    thread::spawn(move || {
        drop(previous);
        match sidecar::launch_studio() {
            Ok(studio) => {
                let url = studio.launch_url.clone();
                app.state::<AppState>().studio_port.store(studio.port, Ordering::SeqCst);
                if let Ok(mut slot) = app.state::<AppState>().studio.lock() {
                    *slot = Some(studio);
                }
                set_status(&app, StartupStatus::new("ready", None));
                navigate_main(&app, url);
            }
            Err(error) => {
                set_status(&app, StartupStatus::new("failed", Some(error)));
                let on_splash = app
                    .get_webview_window(MAIN_WINDOW)
                    .and_then(|window| window.url().ok())
                    .is_some_and(|url| sidecar::is_bundled_app_url(&url));
                if !on_splash {
                    navigate_main(&app, splash_url());
                }
            }
        }
        app.state::<AppState>().launching.store(false, Ordering::SeqCst);
    });
}

fn studio_running(app: &AppHandle) -> bool {
    app.state::<AppState>()
        .studio
        .lock()
        .ok()
        .is_some_and(|mut slot| slot.as_mut().is_some_and(StudioProcess::is_running))
}

/// Brings the main window forward and restarts Studio if its server has stopped.
pub(crate) fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    let state = app.state::<AppState>();
    let failed = state.status.lock().is_ok_and(|status| status.state == "failed");
    if !failed && !state.launching.load(Ordering::SeqCst) && !studio_running(app) {
        start_studio(app);
    }
}

pub(crate) fn open_in_browser(app: &AppHandle) {
    let opened = app
        .state::<AppState>()
        .studio
        .lock()
        .ok()
        .and_then(|mut slot| {
            let studio = slot.as_mut()?;
            studio.is_running().then(|| studio.open_in_browser())
        });
    if !matches!(opened, Some(Ok(()))) {
        show_main_window(app);
    }
}

#[tauri::command]
fn get_startup_status(state: tauri::State<'_, AppState>) -> StartupStatus {
    state
        .status
        .lock()
        .map(|status| status.clone())
        .unwrap_or_else(|_| StartupStatus::new("starting", None))
}

#[tauri::command]
fn retry_startup(app: AppHandle) {
    start_studio(&app);
}

pub fn run() {
    let studio_port = Arc::new(AtomicU16::new(0));
    let guard_port = Arc::clone(&studio_port);
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)))
        .manage(AppState {
            studio: Mutex::new(None),
            status: Mutex::new(StartupStatus::new("starting", None)),
            launching: AtomicBool::new(false),
            studio_port,
        })
        .setup(move |app| {
            WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::App("index.html".into()))
                .title("Slipdex Studio")
                .inner_size(1380.0, 880.0)
                .min_inner_size(960.0, 640.0)
                .center()
                .resizable(true)
                // Only the bundled splash and the Studio server this shell spawned may load here.
                .on_navigation(move |url| sidecar::is_allowed_navigation(url, guard_port.load(Ordering::SeqCst)))
                .build()?;
            tray::build_tray(app.handle())?;
            start_studio(app.handle());
            Ok(())
        })
        // The tray icon would otherwise keep the app (and its Studio server) alive after the
        // window closes. Closing the Studio window quits Slipdex.
        .on_window_event(|window, event| {
            if window.label() == MAIN_WINDOW && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![get_startup_status, retry_startup])
        .build(tauri::generate_context!())
        .expect("failed to build the Slipdex desktop shell");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            let studio = app.state::<AppState>().studio.lock().ok().and_then(|mut slot| slot.take());
            drop(studio);
        }
    });
}
