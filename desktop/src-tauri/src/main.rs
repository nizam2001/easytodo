#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter, Manager,
};
use tauri_plugin_autostart::MacosLauncher;

struct PendingDeepLink(Mutex<Option<String>>);

#[tauri::command]
fn take_pending_deep_link(state: tauri::State<PendingDeepLink>) -> Option<String> {
    state.0.lock().ok().and_then(|mut guard| guard.take())
}

fn find_easytodo_url<'a, I>(args: I) -> Option<String>
where
    I: IntoIterator<Item = &'a String>,
{
    args.into_iter()
        .find(|arg| arg.starts_with("easytodo://"))
        .cloned()
}

fn main() {
    let initial_url = std::env::args().find(|arg| arg.starts_with("easytodo://"));

    tauri::Builder::default()
        .manage(PendingDeepLink(Mutex::new(initial_url)))
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(url) = find_easytodo_url(argv.iter()) {
                if let Some(state) = app.try_state::<PendingDeepLink>() {
                    if let Ok(mut guard) = state.0.lock() {
                        *guard = Some(url.clone());
                    }
                }
                let _ = app.emit("easytodo-deep-link", url);
            }
            if let Some(win) = app.get_webview_window("overlay") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .invoke_handler(tauri::generate_handler![take_pending_deep_link])
        .setup(|app| {
            let toggle = MenuItem::with_id(app, "toggle", "Show / Hide Overlay", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit EasyToDo", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&toggle, &quit])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("EasyFIE To-Do Overlay")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => {
                        if let Some(win) = app.get_webview_window("overlay") {
                            if win.is_visible().unwrap_or(false) {
                                let _ = win.hide();
                            } else {
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder.build(app)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running EasyToDo overlay");
}
