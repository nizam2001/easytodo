#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter, LogicalSize, Manager, PhysicalPosition,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartExt};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

struct PendingDeepLink(Mutex<Option<String>>);
struct GhostState(AtomicBool);

#[tauri::command]
fn take_pending_deep_link(state: tauri::State<PendingDeepLink>) -> Option<String> {
    state.0.lock().ok().and_then(|mut guard| guard.take())
}

#[tauri::command]
fn set_pin_mode(window: tauri::WebviewWindow, mode: String) -> Result<(), String> {
    if mode == "top" {
        let _ = window.set_always_on_bottom(false);
        window.set_always_on_top(true).map_err(|e| e.to_string())?;
    } else {
        let _ = window.set_always_on_top(false);
        let _ = window.set_always_on_bottom(true);
    }
    Ok(())
}

#[tauri::command]
fn set_compact_mode(window: tauri::WebviewWindow, compact: bool) -> Result<(), String> {
    if compact {
        window
            .set_size(LogicalSize::new(340.0, 54.0))
            .map_err(|e| e.to_string())?;
    } else {
        window
            .set_size(LogicalSize::new(360.0, 520.0))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_ghost_mode(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<GhostState>,
    enabled: bool,
) -> Result<bool, String> {
    state.0.store(enabled, Ordering::SeqCst);
    window
        .set_ignore_cursor_events(enabled)
        .map_err(|e| e.to_string())?;
    let _ = app.emit("easytodo-ghost-changed", enabled);
    Ok(enabled)
}

#[tauri::command]
fn get_window_position(window: tauri::WebviewWindow) -> Result<(i32, i32), String> {
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    Ok((pos.x, pos.y))
}

#[tauri::command]
fn set_window_position(window: tauri::WebviewWindow, x: i32, y: i32) -> Result<(), String> {
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_autostart(app: tauri::AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    if enabled {
        app.autolaunch().enable().map_err(|e| e.to_string())?;
    } else {
        app.autolaunch().disable().map_err(|e| e.to_string())?;
    }
    Ok(app.autolaunch().is_enabled().unwrap_or(enabled))
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Invalid URL".into());
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn find_easytodo_url<'a, I>(args: I) -> Option<String>
where
    I: IntoIterator<Item = &'a String>,
{
    args.into_iter()
        .find(|arg| arg.starts_with("easytodo://"))
        .cloned()
}

fn toggle_ghost(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<GhostState>() {
        let next = !state.0.load(Ordering::SeqCst);
        state.0.store(next, Ordering::SeqCst);
        if let Some(win) = app.get_webview_window("overlay") {
            let _ = win.set_ignore_cursor_events(next);
        }
        let _ = app.emit("easytodo-ghost-changed", next);
    }
}

fn main() {
    let initial_url = std::env::args().find(|arg| arg.starts_with("easytodo://"));
    let quick_add_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space);
    let ghost_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyG);

    tauri::Builder::default()
        .manage(PendingDeepLink(Mutex::new(initial_url)))
        .manage(GhostState(AtomicBool::new(false)))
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
            None,
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if *shortcut == ghost_shortcut {
                        toggle_ghost(app);
                    } else if *shortcut == quick_add_shortcut {
                        if let Some(win) = app.get_webview_window("overlay") {
                            let _ = win.show();
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                            let _ = app.emit("easytodo-quick-add", ());
                        }
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            take_pending_deep_link,
            set_pin_mode,
            set_compact_mode,
            set_ghost_mode,
            get_window_position,
            set_window_position,
            get_autostart,
            set_autostart,
            open_external_url
        ])
        .setup(move |app| {
            if !app.autolaunch().is_enabled().unwrap_or(false) {
                let _ = app.autolaunch().enable();
            }

            let _ = app.deep_link().register_all();

            let _ = app.global_shortcut().register(quick_add_shortcut);
            let _ = app.global_shortcut().register(ghost_shortcut);

            let toggle = MenuItem::with_id(app, "toggle", "Show / Hide Overlay", true, None::<&str>)?;
            let ghost = MenuItem::with_id(app, "ghost", "Toggle Ghost Mode (Ctrl+Shift+G)", true, None::<&str>)?;
            let privacy = MenuItem::with_id(app, "privacy", "Toggle Privacy Mode", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit EasyToDo", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&toggle, &ghost, &privacy, &quit])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("EasyFIE To-Do Overlay (Ctrl+Shift+Space)")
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
                    "ghost" => toggle_ghost(app),
                    "privacy" => {
                        let _ = app.emit("easytodo-toggle-privacy", ());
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
