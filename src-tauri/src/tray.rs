use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, Manager,
};

pub fn setup_tray(app: &App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "打开仪表盘", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;

    TrayIconBuilder::new()
        .icon(tauri::include_image!("./icons/tray.png"))
        .tooltip("全局软件计时器")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "quit" => crate::app_state::exit_app(app, crate::app_state::ExitReason::TrayQuit),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

fn show_main_window(app: &tauri::AppHandle) {
    let window = match app.get_webview_window("main") {
        Some(window) => window,
        // The window went away without an exit and GST kept recording (v0.5.1):
        // build it again from the app's own window config.
        None => match rebuild_main_window(app) {
            Ok(window) => window,
            Err(error) => {
                eprintln!("could not rebuild the main window: {error}");
                return;
            }
        },
    };
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// Builds the main window again, hidden, with the taskbar icon and 文字大小
/// start-up gives it; the caller shows it when the user asks for it.
pub fn rebuild_main_window(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or(tauri::Error::WindowNotFound)?;
    let window = tauri::WebviewWindowBuilder::from_config(app, config)?
        .visible(false)
        .build()?;
    #[cfg(windows)]
    if let Err(error) = crate::window_icon::apply(&window) {
        eprintln!("could not set the taskbar icon: {error}");
    }
    crate::commands::apply_stored_text_size(app);
    Ok(window)
}
