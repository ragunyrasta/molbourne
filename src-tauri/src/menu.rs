//! The menu bar, in each platform's usual layout: on macOS an app menu holds Settings and Quit and
//! there is a Window menu; on Windows and Linux, File holds Settings and Quit and Help holds About.
//! Items that act on the viewer are forwarded to the focused window's frontend (src/menu.ts) as a
//! "menu" event; window, recent-file and help items are handled here. It also opens each viewer's
//! assistant window (popout.html), which holds the command bar on its own.

use std::{
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
};

use serde::Serialize;
use tauri::{
    menu::{AboutMetadata, Menu, MenuEvent, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder},
    AppHandle, Emitter, EventTarget, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent, Wry,
};
use tauri_plugin_opener::OpenerExt;

use crate::files::{self, FileAccess};

const RECENT_ITEM_PREFIX: &str = "recent:";
const CLEAR_RECENT: &str = "clear-recent";
const NEW_WINDOW: &str = "new-window";
const HELP_DOCS: &str = "help-docs";
const DOCS_URL: &str = "https://molstar.org/viewer-docs/";
// Windows and Linux only: the built-in items for these are macOS-only (or unsupported on Linux).
const CLOSE_WINDOW: &str = "close-window";
const QUIT: &str = "quit";
const TOGGLE_FULLSCREEN: &str = "toggle-fullscreen";
const ASSISTANT_WINDOW: &str = "assistant-window";
/// An assistant window's label is this plus its viewer's label; capabilities/default.json matches it.
const ASSISTANT_PREFIX: &str = "assistant-";

/// Menu ids the frontend handles; keep in sync with src/menu.ts.
const FRONTEND_ITEMS: [&str; 8] = [
    "settings",
    "open",
    "load-pdb",
    "load-alphafold",
    "save-session",
    "save-session-as",
    "export-image",
    "print",
];

static NEXT_WINDOW: AtomicUsize = AtomicUsize::new(1);

/// File > Open Recent, kept so it can be rebuilt when the list changes.
struct RecentMenu(Submenu<Wry>);

#[derive(Clone, Serialize)]
struct MenuPayload {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

/// Builds this platform's menu bar and installs it as the app menu.
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let recent = SubmenuBuilder::new(app, "Open Recent").build()?;
    // Both layouts compile everywhere, so building on macOS also checks the Windows/Linux one.
    if cfg!(target_os = "macos") {
        install_mac_menu(app, &recent)?;
    } else {
        install_standard_menu(app, &recent)?;
    }
    app.manage(RecentMenu(recent));
    refresh_recent(app);
    Ok(())
}

/// App menu (About, Settings, Services, Hide, Quit), File, Edit, View, Window and Help.
fn install_mac_menu(app: &AppHandle, recent: &Submenu<Wry>) -> tauri::Result<()> {
    let app_menu = SubmenuBuilder::new(app, &app.package_info().name)
        .about(Some(about_metadata(app)))
        .separator()
        .item(&item(app, "settings", "Settings…", "CmdOrCtrl+,")?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, NEW_WINDOW, "New Window", "CmdOrCtrl+N")?)
        .item(&item(app, "open", "Open…", "CmdOrCtrl+O")?)
        .item(recent)
        .item(&item(app, "load-pdb", "Load from PDB…", "CmdOrCtrl+L")?)
        .item(&item(app, "load-alphafold", "Load from AlphaFold DB…", "CmdOrCtrl+Shift+L")?)
        .separator()
        .close_window()
        .item(&item(app, "save-session", "Save Session", "CmdOrCtrl+S")?)
        .item(&item(app, "save-session-as", "Save Session As…", "CmdOrCtrl+Shift+S")?)
        .item(&item(app, "export-image", "Export Image…", "CmdOrCtrl+Shift+E")?)
        .separator()
        .item(&item(app, "print", "Print…", "CmdOrCtrl+P")?)
        .build()?;

    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item(app, ASSISTANT_WINDOW, "Assistant Window", "CmdOrCtrl+Shift+A")?)
        .separator()
        .fullscreen()
        .build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().separator().bring_all_to_front().build()?;
    let help = SubmenuBuilder::new(app, "Help").text(HELP_DOCS, "Mol* Documentation").build()?;

    app.set_menu(Menu::with_items(app, &[&app_menu, &file, &edit, &view, &window, &help])?)?;
    // macOS only finds these once the menu is attached: the Window menu then lists open windows
    // and the Help menu gets a search field.
    #[cfg(target_os = "macos")]
    {
        window.set_as_windows_menu_for_nsapp()?;
        help.set_as_help_menu_for_nsapp()?;
    }
    Ok(())
}

/// File (ending with Settings, Close Window and Quit), Edit (Windows only), View and Help (with About).
fn install_standard_menu(app: &AppHandle, recent: &Submenu<Wry>) -> tauri::Result<()> {
    // Windows says Exit, with no shortcut of its own (Alt+F4 closes the window); Linux says Quit.
    let quit = if cfg!(windows) {
        MenuItemBuilder::with_id(QUIT, "Exit").build(app)?
    } else {
        item(app, QUIT, "Quit", "CmdOrCtrl+Q")?
    };
    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, NEW_WINDOW, "New Window", "CmdOrCtrl+N")?)
        .item(&item(app, "open", "Open…", "CmdOrCtrl+O")?)
        .item(recent)
        .item(&item(app, "load-pdb", "Load from PDB…", "CmdOrCtrl+L")?)
        .item(&item(app, "load-alphafold", "Load from AlphaFold DB…", "CmdOrCtrl+Shift+L")?)
        .separator()
        .item(&item(app, "save-session", "Save Session", "CmdOrCtrl+S")?)
        .item(&item(app, "save-session-as", "Save Session As…", "CmdOrCtrl+Shift+S")?)
        .item(&item(app, "export-image", "Export Image…", "CmdOrCtrl+Shift+E")?)
        .separator()
        .item(&item(app, "print", "Print…", "CmdOrCtrl+P")?)
        .separator()
        .item(&item(app, "settings", "Settings…", "CmdOrCtrl+,")?)
        .separator()
        .item(&item(app, CLOSE_WINDOW, "Close Window", "CmdOrCtrl+W")?)
        .item(&quit)
        .build()?;

    let view = SubmenuBuilder::new(app, "View")
        .item(&item(app, ASSISTANT_WINDOW, "Assistant Window", "CmdOrCtrl+Shift+A")?)
        .separator()
        .item(&item(app, TOGGLE_FULLSCREEN, "Full Screen", "F11")?)
        .build()?;
    let help = SubmenuBuilder::new(app, "Help")
        .text(HELP_DOCS, "Mol* Documentation")
        .separator()
        .about_with_text(format!("About {}", app.package_info().name), Some(about_metadata(app)))
        .build()?;

    // Linux has no working built-in Edit items (they need libxdo, which this build leaves out);
    // the usual shortcuts still work inside the page.
    let menu = if cfg!(windows) {
        let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
        Menu::with_items(app, &[&file, &edit, &view, &help])?
    } else {
        Menu::with_items(app, &[&file, &view, &help])?
    };
    app.set_menu(menu)?;
    Ok(())
}

fn item(app: &AppHandle, id: &str, text: &str, accelerator: &str) -> tauri::Result<MenuItem<Wry>> {
    MenuItemBuilder::with_id(id, text).accelerator(accelerator).build(app)
}

fn about_metadata(app: &AppHandle) -> AboutMetadata<'static> {
    let info = app.package_info();
    AboutMetadata {
        name: Some(info.name.clone()),
        version: Some(info.version.to_string()),
        ..Default::default()
    }
}

pub fn handle_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    match id {
        NEW_WINDOW => {
            if let Err(e) = new_window(app) {
                eprintln!("Could not open a new window: {e}");
            }
        }
        CLEAR_RECENT => files::clear_recent(app),
        HELP_DOCS => {
            if let Err(e) = app.opener().open_url(DOCS_URL, None::<&str>) {
                eprintln!("Could not open {DOCS_URL}: {e}");
            }
        }
        CLOSE_WINDOW => {
            if let Some(Err(e)) = focused_window(app).map(|window| window.close()) {
                eprintln!("Could not close the window: {e}");
            }
        }
        QUIT => app.exit(0),
        ASSISTANT_WINDOW => {
            if let Some(viewer) = focused_window(app).map(|window| viewer_label(window.label())) {
                if let Err(e) = open_assistant(app, &viewer) {
                    eprintln!("Could not open the assistant window: {e}");
                }
            }
        }
        TOGGLE_FULLSCREEN => {
            let toggled = focused_window(app).map(|window| window.is_fullscreen().and_then(|full| window.set_fullscreen(!full)));
            if let Some(Err(e)) = toggled {
                eprintln!("Could not toggle full screen: {e}");
            }
        }
        _ if id.starts_with(RECENT_ITEM_PREFIX) => {
            let path = id[RECENT_ITEM_PREFIX.len()..]
                .parse::<usize>()
                .ok()
                .and_then(|index| app.state::<FileAccess>().recent().get(index).cloned());
            if let Some(path) = path {
                forward(app, "open-recent", Some(path.to_string_lossy().into_owned()));
            }
        }
        _ if FRONTEND_ITEMS.contains(&id) => forward(app, id, None),
        _ => {}
    }
}

/// The focused window, or any window if none reports focus.
fn focused_window(app: &AppHandle) -> Option<WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| windows.values().next())
        .cloned()
}

/// The viewer a window belongs to: an assistant window's viewer, or the window itself.
fn viewer_label(label: &str) -> String {
    label.strip_prefix(ASSISTANT_PREFIX).unwrap_or(label).to_string()
}

/// Sends a menu action to the focused viewer's frontend (the viewer's, when its assistant window has focus).
fn forward(app: &AppHandle, id: &str, path: Option<String>) {
    if let Some(window) = focused_window(app) {
        let payload = MenuPayload { id: id.to_string(), path };
        if let Err(e) = app.emit_to(EventTarget::webview_window(viewer_label(window.label())), "menu", payload) {
            eprintln!("Could not forward menu action '{id}': {e}");
        }
    }
}

/// Opens another viewer window configured like the main one.
fn new_window(app: &AppHandle) -> tauri::Result<()> {
    let mut config = app.config().app.windows.first().cloned().unwrap_or_default();
    config.label = format!("viewer-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
    WebviewWindowBuilder::from_config(app, &config)?.build()?;
    Ok(())
}

#[derive(Clone, Serialize)]
struct AssistantWindowPayload {
    open: bool,
}

/// Opens the viewer's assistant window, or brings it to the front. The viewer hides its own
/// command bar while the assistant window is open (src/popout-bridge.ts).
fn open_assistant(app: &AppHandle, viewer: &str) -> tauri::Result<()> {
    let label = format!("{ASSISTANT_PREFIX}{viewer}");
    if let Some(window) = app.get_webview_window(&label) {
        return window.set_focus();
    }
    let title = match viewer.strip_prefix("viewer-") {
        Some(number) => format!("Molbourne Assistant (window {number})"),
        None => "Molbourne Assistant".to_string(),
    };
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("popout.html".into()))
        .title(title)
        .inner_size(520.0, 640.0)
        .min_inner_size(320.0, 240.0)
        .build()?;
    let (handle, viewer_target) = (app.clone(), viewer.to_string());
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            notify_viewer(&handle, &viewer_target, false);
        }
    });
    notify_viewer(app, viewer, true);
    Ok(())
}

fn notify_viewer(app: &AppHandle, viewer: &str, open: bool) {
    if let Err(e) = app.emit_to(EventTarget::webview_window(viewer), "assistant-window", AssistantWindowPayload { open }) {
        eprintln!("Could not tell {viewer} about its assistant window: {e}");
    }
}

/// Opens the calling viewer's assistant window (the button at the end of its command bar).
#[tauri::command]
pub fn open_assistant_window(window: WebviewWindow) -> Result<(), String> {
    open_assistant(window.app_handle(), &viewer_label(window.label())).map_err(|e| e.to_string())
}

/// Closes a viewer's assistant window along with it.
pub fn handle_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::Destroyed = event {
        if window.label().starts_with(ASSISTANT_PREFIX) {
            return;
        }
        if let Some(assistant) = window.app_handle().get_webview_window(&format!("{ASSISTANT_PREFIX}{}", window.label())) {
            if let Err(e) = assistant.close() {
                eprintln!("Could not close the assistant window: {e}");
            }
        }
    }
}

/// Rebuilds File > Open Recent from the current recent-files list.
pub fn refresh_recent(app: &AppHandle) {
    let Some(recent_menu) = app.try_state::<RecentMenu>() else { return };
    let paths = app.state::<FileAccess>().recent();
    let rebuild = || -> tauri::Result<()> {
        let submenu = &recent_menu.0;
        for _ in 0..submenu.items()?.len() {
            submenu.remove_at(0)?;
        }
        for (index, path) in paths.iter().enumerate() {
            let id = format!("{RECENT_ITEM_PREFIX}{index}");
            submenu.append(&MenuItem::with_id(app, id, recent_label(path, &paths), true, None::<&str>)?)?;
        }
        if !paths.is_empty() {
            submenu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        submenu.append(&MenuItem::with_id(app, CLEAR_RECENT, "Clear Menu", !paths.is_empty(), None::<&str>)?)?;
        Ok(())
    };
    if let Err(e) = rebuild() {
        eprintln!("Could not update Open Recent: {e}");
    }
}

/// File name, plus the parent folder when another entry has the same name (as Finder-style menus do).
fn recent_label(path: &PathBuf, all: &[PathBuf]) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.display().to_string());
    let duplicate = all.iter().filter(|p| p.file_name() == path.file_name()).count() > 1;
    match path.parent().and_then(|p| p.file_name()) {
        Some(parent) if duplicate => format!("{name} — {}", parent.to_string_lossy()),
        _ => name,
    }
}

/// Prints the window's page; the frontend first swaps in a snapshot of the 3D view (see src/menu.ts).
#[tauri::command]
pub fn print_window(window: WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| e.to_string())
}
