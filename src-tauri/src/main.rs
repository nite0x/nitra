#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
#[cfg(target_os = "macos")]
mod window_buttons;

use backend::{Options, Service};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    webview::{NewWindowResponse, PermissionKind, PermissionResponse},
    Manager, WebviewUrl, WebviewWindowBuilder,
};

struct Host {
    options: Options,
    binary: PathBuf,
    agent: Option<PathBuf>,
    service: Mutex<Option<Service>>,
    origin: Mutex<Option<String>>,
    working: AtomicBool,
    chinese: AtomicBool,
    backend_detached: AtomicBool,
    scheme: Mutex<Option<String>>,
}

fn detach_backend_once(app: &tauri::AppHandle) -> Result<(), String> {
    let host = app.state::<Host>();
    // Closing a startup error window must never stop an unrelated service.
    let Some(service) = host.service.lock().unwrap().clone() else {
        return Ok(());
    };
    if host.backend_detached.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let result = backend::stop(&host.binary, &host.options, Some(&service));
    if result.is_err() {
        host.backend_detached.store(false, Ordering::SeqCst);
    }
    result
}

#[cfg(any(target_os = "macos", windows))]
fn window_capability(identifier: impl Into<String>) -> tauri::ipc::CapabilityBuilder {
    let capability = tauri::ipc::CapabilityBuilder::new(identifier)
        .window("main")
        .permission("core:window:allow-start-dragging")
        .permission("core:window:allow-internal-toggle-maximize");
    #[cfg(windows)]
    let capability = capability
        .permission("core:window:allow-minimize")
        .permission("core:window:allow-is-maximized")
        .permission("core:window:allow-close")
        .permission("allow-show-app-menu");
    capability
}

fn status_url(app: &tauri::AppHandle, message: &str) -> tauri::Url {
    // Use the same bundled origin on Windows/Linux and macOS. There is no
    // general filesystem or process command on either page.
    let mut url = tauri::Url::parse(if cfg!(windows) || cfg!(target_os = "linux") {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    })
    .unwrap();
    if let Some(scheme) = app.state::<Host>().scheme.lock().unwrap().as_deref() {
        url.query_pairs_mut().append_pair("scheme", scheme);
    }
    url.query_pairs_mut().append_pair("error", message);
    url
}

fn show_notice(app: &tauri::AppHandle, message: &str) {
    if let Some(window) = app.get_webview_window("notice") {
        let _ = window.close();
    }
    let _ = WebviewWindowBuilder::new(
        app,
        "notice",
        WebviewUrl::External(status_url(app, message)),
    )
    .title(if app.state::<Host>().chinese.load(Ordering::SeqCst) { "Nitra · 提示" } else { "Nitra · Notice" })
    .inner_size(720.0, 420.0)
    .build();
}

fn show_error(app: &tauri::AppHandle, message: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.navigate(status_url(app, message));
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn connect(app: tauri::AppHandle, stop: bool) {
    let host = app.state::<Host>();
    if host.working.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let host = app.state::<Host>();
        if stop {
            match detach_backend_once(&app) {
                Ok(()) => app.exit(0),
                Err(message) => show_notice(&app, &message),
            }
        } else {
            match backend::start(&host.binary, &host.options, host.agent.as_ref()) {
                Ok(service) => {
                    let mut url = tauri::Url::parse(&service.url).unwrap();
                    if let Err(error) = app.add_capability(
                        tauri::ipc::CapabilityBuilder::new(format!("ui-language-{}", service.pid))
                            .window("main")
                            .remote(format!("{}/*", url.origin().ascii_serialization()))
                            .permission("allow-set-ui-language")
                            .permission("allow-set-appearance")
                            .permission("allow-close-after-stop"),
                    ) {
                        show_error(&app, &error.to_string());
                        host.working.store(false, Ordering::SeqCst);
                        return;
                    }
                    // Only the verified local backend can control the main window.
                    #[cfg(any(target_os = "macos", windows))]
                    let controls = window_capability(format!("window-controls-{}", service.pid))
                        .remote(format!("{}/*", url.origin().ascii_serialization()));
                    #[cfg(target_os = "macos")]
                    let controls = controls.permission("allow-paste-bitmap");
                    #[cfg(any(target_os = "macos", windows))]
                    if let Err(error) = app.add_capability(controls) {
                        show_error(&app, &error.to_string());
                        host.working.store(false, Ordering::SeqCst);
                        return;
                    }
                    *host.origin.lock().unwrap() = Some(url.origin().ascii_serialization());
                    if let Some(window) = app.get_webview_window("main") {
                        // Keep the selected conversation/environment when reconnecting to a new port.
                        if let Ok(old) = window.url() {
                            if old.host_str() == Some("127.0.0.1") {
                                url.set_query(old.query());
                                url.set_fragment(old.fragment());
                            }
                        }
                        if let Err(error) = window.navigate(url) {
                            show_error(&app, &error.to_string());
                        } else {
                            *host.service.lock().unwrap() = Some(service);
                        }
                    }
                }
                Err(message) => show_error(&app, &message),
            }
        }
        host.working.store(false, Ordering::SeqCst);
    });
}

// The local settings page has already requested and confirmed shutdown.
#[tauri::command]
fn close_after_stop(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    if window.label() == "main" {
        app.state::<Host>().backend_detached.store(true, Ordering::SeqCst);
        app.exit(0);
    }
}

#[tauri::command]
fn set_appearance(window: tauri::WebviewWindow, mode: &str, scheme: &str) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unsupported window".into());
    }
    let theme = match mode {
        "system" => None,
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => return Err("Unsupported appearance".into()),
    };
    let background = match scheme {
        "light" => tauri::window::Color(255, 255, 255, 255),
        "dark" => tauri::window::Color(32, 33, 38, 255),
        _ => return Err("Unsupported scheme".into()),
    };
    window.state::<Host>().scheme.lock().unwrap().replace(scheme.to_owned());
    if let Some(notice) = window.app_handle().get_webview_window("notice") {
        let _ = notice.eval(format!("document.documentElement.style.colorScheme = '{scheme}'"));
    }
    window.set_theme(theme).map_err(|e| e.to_string())?;
    window.set_background_color(Some(background)).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_ui_language(app: tauri::AppHandle, window: tauri::WebviewWindow, language: String) -> Result<(), String> {
    if window.label() != "main" || (language != "en" && language != "zh-CN") {
        return Err("Unsupported interface language".into());
    }
    let chinese = language == "zh-CN";
    app.set_menu(menu(&app, chinese).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    window.hide_menu().map_err(|e| e.to_string())?;
    app.state::<Host>().chinese.store(chinese, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
fn show_app_menu(app: tauri::AppHandle, window: tauri::WebviewWindow, ready: bool, x: f64, y: f64) -> Result<(), String> {
    if !cfg!(windows) || window.label() != "main" {
        return Err("Application popup menu is only available in the main Windows window".into());
    }
    let menu = app.menu().ok_or("Application menu is unavailable")?;
    if let Some(item) = menu.get("home").and_then(|item| item.as_menuitem().cloned()) {
        item.set_enabled(ready).map_err(|e| e.to_string())?;
    }
    window.popup_menu_at(&menu, tauri::LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn paste_bitmap(window: tauri::WebviewWindow) -> Result<tauri::ipc::Response, String> {
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSPasteboard};
    use objc2_foundation::{ns_string, NSDictionary};

    if window.label() != "main" || !window.is_focused().unwrap_or(false) {
        return Err("Bitmap paste requires the active main window".into());
    }
    // Deskflow publishes BMP. WebKit advertises Files but omits the bitmap.
    let board = NSPasteboard::generalPasteboard();
    let Some(data) = board.dataForType(ns_string!("com.microsoft.bmp")) else {
        return Ok(tauri::ipc::Response::new(Vec::<u8>::new()));
    };
    let image = NSBitmapImageRep::imageRepWithData(&data).ok_or("Invalid bitmap")?;
    // SAFETY: An empty dictionary contains no incorrectly typed properties.
    let png = unsafe {
        image.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }.ok_or("Cannot encode pasted bitmap")?;
    Ok(tauri::ipc::Response::new(png.to_vec()))
}

fn menu(app: &tauri::AppHandle, chinese: bool) -> tauri::Result<Menu<tauri::Wry>> {
    let label = |zh, en| if chinese { zh } else { en };
    let quit = PredefinedMenuItem::quit(app, Some(label("退出 Nitra", "Quit Nitra")))?;
    let edit = Submenu::with_items(
        app,
        label("编辑", "Edit"),
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(label("撤销", "Undo")))?,
            &PredefinedMenuItem::redo(app, Some(label("重做", "Redo")))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(label("剪切", "Cut")))?,
            &PredefinedMenuItem::copy(app, Some(label("复制", "Copy")))?,
            &PredefinedMenuItem::paste(app, Some(label("粘贴", "Paste")))?,
            &PredefinedMenuItem::select_all(app, Some(label("全选", "Select all")))?,
        ],
    )?;
    if cfg!(windows) {
        let home = MenuItem::with_id(app, "home", label("对话首页", "Conversations"), false, None::<&str>)?;
        Menu::with_items(app, &[
            &home,
            &PredefinedMenuItem::separator(app)?,
            &edit,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ])
    } else {
        let work = Submenu::with_items(app, "Nitra", true, &[&quit])?;
        Menu::with_items(app, &[&work, &edit])
    }
}

fn is_preview_identifier(identifier: &str) -> bool {
    identifier == "dev.nitra.desktop.preview"
        || identifier.starts_with("dev.nitra.desktop.preview.")
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "linux")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mcp")) {
        use std::os::unix::process::CommandExt;
        // Relaunch from an AppImage while preserving the agent's stdio.
        let error = std::process::Command::new(backend::binary_path()?)
            .args(std::env::args_os().skip(1))
            .exec();
        return Err(error.into());
    }
    let context = tauri::generate_context!();
    let options = Options::parse(std::env::args_os().skip(1))?;
    if is_preview_identifier(&context.config().identifier)
        && (options.stop || options.backend_info) && options.data.is_none()
    {
        return Err("测试版命令行操作必须显式指定 --data，避免操作正式版后台".into());
    }
    let binary = backend::binary_path()?;
    if options.stop {
        backend::stop(&binary, &options, None)?;
        return Ok(());
    }
    if options.backend_info {
        let service = backend::start(&binary, &options, None)?;
        println!("{}", serde_json::to_string(&service)?);
        return Ok(());
    }
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            set_ui_language, set_appearance, show_app_menu, close_after_stop,
            #[cfg(target_os = "macos")]
            paste_bitmap
        ])
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            // Refuse to silently switch an existing window to another profile.
            let host = app.state::<Host>();
            let incoming = Options::parse_at(args.into_iter().skip(1).map(Into::into), cwd.into());
            if let Err(message) = &incoming { show_notice(app, message); return; }
            if let Ok(incoming) = incoming {
                let service = host.service.lock().unwrap();
                if let Some(service) = service.as_ref() {
                    let same = |requested: &Option<PathBuf>, active: &PathBuf| requested.as_ref()
                        .is_none_or(|p| p.canonicalize().unwrap_or_else(|_| p.clone()) == *active);
                    if !same(&incoming.data, &service.data_dir) || !same(&incoming.root, &service.root) {
                        // Keep the current window intact; report the conflict in a separate window.
                        show_notice(app, "另一个数据目录或 Worktree 根目录的桌面窗口已经打开。请先关闭该窗口，再使用新的启动参数。");
                        return;
                    }
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize(); let _ = window.show(); let _ = window.set_focus();
            }
        }))
        .setup(move |app| {
            let mut options = options;
            // Finder launches of the preview use their own backend and worktree directory.
            if is_preview_identifier(&app.config().identifier) {
                let preview = app.path().app_data_dir()?;
                options.data.get_or_insert_with(|| preview.join("data"));
                options.root.get_or_insert_with(|| preview.join("workspaces"));
            }
            let agent = app.path().resource_dir()?.join("agents").join(format!("nitra-linux-{}", if cfg!(target_arch = "aarch64") { "arm64" } else { "amd64" }));
            app.manage(Host { options, binary, agent: agent.is_file().then_some(agent),
                service: Mutex::new(None), origin: Mutex::new(None), working: AtomicBool::new(false), chinese: AtomicBool::new(false),
                scheme: Mutex::new(None), backend_detached: AtomicBool::new(false) });
            app.add_capability(tauri::ipc::CapabilityBuilder::new("startup-ui-language")
                .window("main").permission("allow-set-ui-language"))?;
            #[cfg(any(target_os = "macos", windows))]
            app.add_capability(window_capability("startup-window-controls"))?;
            app.set_menu(menu(app.handle(), false)?)?;
            let handle = app.handle().clone();
            #[cfg(target_os = "macos")]
            let always_scrollbars = {
                use objc2_foundation::{ns_string, NSUserDefaults};
                NSUserDefaults::standardUserDefaults()
                    .stringForKey(ns_string!("AppleShowScrollBars"))
                    .is_some_and(|value| value.to_string() == "Always")
            };
            #[cfg(not(target_os = "macos"))]
            let always_scrollbars = false;
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                // Let the shared HTML composer receive file drops in every frame.
                .disable_drag_drop_handler()
                // Keep the system-colored startup document out of a fast launch.
                .visible(false)
                .on_page_load(|view, payload| {
                    if payload.event() == tauri::webview::PageLoadEvent::Finished
                        && payload.url().host_str() == Some("127.0.0.1")
                    {
                        let _ = view.show();
                    }
                })
                .title(app.config().product_name.as_deref().unwrap_or("Nitra")).inner_size(1380.0, 900.0).min_inner_size(900.0, 600.0).center()
                .initialization_script_for_all_frames(format!("{}({:?}, {always_scrollbars});", include_str!("window-chrome.js"), std::env::consts::OS));
            #[cfg(windows)]
            let builder = builder.decorations(false);
            #[cfg(target_os = "macos")]
            let builder = {
                // Match panels.css: canvas inset + panel border + half the header.
                let header_center = window_buttons::HEADER_CENTER;
                let lights_x = window_buttons::LIGHTS_X;
                // The overlay's button centers sit 2pt below the Tao inset.
                let lights_y = header_center - 2.0;
                builder.title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true)
                    .traffic_light_position(tauri::LogicalPosition::new(lights_x, lights_y))
            };
            let window = builder
                .on_permission_request(|view, kind| {
                    let trusted = view.url().ok().is_some_and(|url| {
                        view.state::<Host>().origin.lock().unwrap().as_ref()
                            .is_some_and(|origin| *origin == url.origin().ascii_serialization())
                    });
                    if trusted && matches!(kind, PermissionKind::Microphone) {
                        PermissionResponse::Allow
                    } else {
                        PermissionResponse::Default
                    }
                })
                .on_navigation(move |url| {
                    let bundled = url.scheme() == "tauri" && url.host_str() == Some("localhost")
                        || url.scheme() == "http" && url.host_str() == Some("tauri.localhost");
                    bundled || handle.state::<Host>().origin.lock().unwrap().as_ref()
                        .is_some_and(|origin| *origin == url.origin().ascii_serialization())
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            #[cfg(target_os = "macos")]
            window_buttons::keep_aligned(&window)?;
            #[cfg(windows)]
            {
                // Hiding retains native menu accelerators and popup handling.
                window.hide_menu()?;
            }
            // Still surface progress if the backend takes time to start.
            let startup = window.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(900));
                if startup.state::<Host>().scheme.lock().unwrap().is_none() {
                    let _ = startup.show();
                }
            });
            let handle = app.handle().clone();
            window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    handle.exit(0);
                }
            });
            connect(app.handle().clone(), false);
            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "home" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval("window.dispatchEvent(new Event('workhub:desktop-home'))");
                }
            }
        })
        .build(context)?
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let _ = detach_backend_once(app);
            }
        });
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("Nitra: {error}");
        std::process::exit(1);
    }
}
