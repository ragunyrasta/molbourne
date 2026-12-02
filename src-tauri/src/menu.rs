//! macOS-style menu bar. Items that act on the viewer are forwarded to the focused window's
//! frontend (src/menu.ts) as a "menu" event; window, recent-file and help items are handled here.

use std::{
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
};

use serde::Serialize;
use tauri::{
    menu::{AboutMetadata, Menu, MenuEvent, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder},
    AppHandle, Emitter, EventTarget, Manager, WebviewWindow, WebviewWindowBuilder, Wry,
};
use tauri_plugin_opener::OpenerExt;

use crate::files::{self, FileAccess};

const RECENT_ITEM_PREFIX: &str = "recent:";
const CLEAR_RECENT: &str = "clear-recent";
const NEW_WINDOW: &str = "new-window";
const HELP_DOCS: &str = "help-docs";
const DOCS_URL: &str = "https://molstar.org/viewer-docs/";

/// Menu ids the frontend handles; keep in sync with src/menu.ts.
const FRONTEND_ITEMS: [&str; 7] = ["settings", "open", "load-pdb", "save-session", "save-session-as", "export-image", "print"];

static NEXT_WINDOW: AtomicUsize = AtomicUsize::new(1);

/// File > Open Recent, kept so it can be rebuilt when the list changes.
struct RecentMenu(Submenu<Wry>);

#[derive(Clone, Serialize)]
struct MenuPayload {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

/// Builds the menu bar and installs it as the app menu.
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let info = app.package_info();
    let item = |id: &str, text: &str, accelerator: &str| MenuItemBuilder::with_id(id, text).accelerator(accelerator).build(app);

    let app_menu = SubmenuBuilder::new(app, &info.name)
        .about(Some(AboutMetadata {
            name: Some(info.name.clone()),
            version: Some(info.version.to_string()),
            ..Default::default()
        }))
        .separator()
        .item(&item("settings", "Settings…", "CmdOrCtrl+,")?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let recent = SubmenuBuilder::new(app, "Open Recent").build()?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&item(NEW_WINDOW, "New Window", "CmdOrCtrl+N")?)
        .item(&item("open", "Open…", "CmdOrCtrl+O")?)
        .item(&recent)
        .item(&item("load-pdb", "Load from PDB…", "CmdOrCtrl+L")?)
        .separator()
        .close_window()
        .item(&item("save-session", "Save Session", "CmdOrCtrl+S")?)
        .item(&item("save-session-as", "Save Session As…", "CmdOrCtrl+Shift+S")?)
        .item(&item("export-image", "Export Image…", "CmdOrCtrl+Shift+E")?)
        .separator()
        .item(&item("print", "Print…", "CmdOrCtrl+P")?)
        .build()?;

    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let view = SubmenuBuilder::new(app, "View").fullscreen().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().separator().bring_all_to_front().build()?;
    let help = SubmenuBuilder::new(app, "Help").text(HELP_DOCS, "Mol* Documentation").build()?;

    let menu = Menu::with_items(app, &[&app_menu, &file, &edit, &view, &window, &help])?;
    app.set_menu(menu)?;
    // macOS only finds these once the menu is attached: the Window menu then lists open windows
    // and the Help menu gets a search field.
    #[cfg(target_os = "macos")]
    {
        window.set_as_windows_menu_for_nsapp()?;
        help.set_as_help_menu_for_nsapp()?;
    }
    app.manage(RecentMenu(recent));
    refresh_recent(app);
    Ok(())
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

/// Sends a menu action to the focused window (or any window if none reports focus).
fn forward(app: &AppHandle, id: &str, path: Option<String>) {
    let windows = app.webview_windows();
    let target = windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| windows.values().next());
    if let Some(window) = target {
        let payload = MenuPayload { id: id.to_string(), path };
        if let Err(e) = app.emit_to(EventTarget::webview_window(window.label()), "menu", payload) {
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
