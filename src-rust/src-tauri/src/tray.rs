use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;

const MENU_OPEN_STUDIO: &str = "open-studio";
const MENU_OPEN_BROWSER: &str = "open-browser";
const MENU_QUIT: &str = "quit";

pub fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_studio = MenuItem::with_id(app, MENU_OPEN_STUDIO, "Open Slipdex Studio", true, None::<&str>)?;
    let open_browser = MenuItem::with_id(app, MENU_OPEN_BROWSER, "Open in Browser", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_studio, &open_browser, &separator, &quit])?;

    TrayIconBuilder::with_id("slipdex-tray")
        .icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
        .tooltip("Slipdex Studio")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            MENU_OPEN_STUDIO => crate::show_main_window(app),
            // Studio mints a fresh one-time link and opens it itself, so no URL passes through here.
            MENU_OPEN_BROWSER => crate::open_in_browser(app),
            MENU_QUIT => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                crate::show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}
